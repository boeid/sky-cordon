/** Sites, defences and launchers: icons on the ground, name labels and the selection ring. */
import {
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  Color,
  HeightReference,
  LabelCollection,
  LabelStyle,
  HorizontalOrigin,
  SceneTransforms,
  VerticalOrigin,
} from 'cesium';
import type { Billboard, Label } from 'cesium';

import type { Catalog, LonLat, Scenario } from '../../game';
import { isFlying } from '../../state/types';
import type { Selection } from '../../state/types';
import type { Hit } from './actions';
import { declutter } from './declutter';
import type { LabelBox, Obstacle } from './declutter';
import { aboveHorizon, labelDrop, screenRotation, travelDirection } from './geometry';
import type { IconId } from './iconKeys';
import { iconSize } from './iconKeys';
import { ICON_SCALE, toCartesian } from './kit';
import type { Kit } from './kit';
import { unitNames } from './names';
import type { UnitGroupName } from './names';
import type { PickCandidate } from './pick';
import { pointerDeg } from './rings';
import type { FanNow } from './rings';
import type { NameBox } from './standPlaces';

interface Unit {
  id: string;
  group: UnitGroupName;
  kind: string;
  pos: LonLat;
  dead: boolean;
  billboard: Billboard;
  label: Label;
  /** For a defence whose sensor sees a fan: a wedge on the side of the fan that is on, and that bearing. */
  facing: { mark: Billboard; deg: number } | null;
  /** On the ellipsoid, for the horizon test. */
  base: Cartesian3;
  visible: boolean;
}

const DECLUTTER_MS = 150;
/** About how wide a name is written, CSS px. */
const nameWidth = (text: string): number => text.length * 6.6 + 6;
const PRIORITY: Readonly<Record<UnitGroupName, number>> = { site: 3, defence: 2, launcher: 1 };

export interface UnitState {
  scenario: Scenario;
  catalog: Catalog;
  selection: Selection;
  labels: boolean;
  /** Ids of sites and defences destroyed in the run. */
  dead: ReadonlySet<string>;
  /** The defences of the run, for the fan each has on; null while planning. */
  fans: readonly FanNow[] | null;
}

export class UnitsLayer {
  private readonly billboards: BillboardCollection;
  private readonly labels: LabelCollection;
  private readonly highlight: Billboard;
  private readonly units = new Map<string, Unit>();
  private showLabels = true;
  private selectedId: string | null = null;
  private lastDeclutter = 0;
  /** A unit not to draw: the camera sits on it. */
  private hidden: string | null = null;
  private readonly screen = new Cartesian2();
  private readonly world = new Cartesian3();
  private readonly direction = new Cartesian3();

  constructor(private readonly kit: Kit) {
    const { scene } = kit.viewer;
    this.billboards = scene.primitives.add(new BillboardCollection({ scene })) as BillboardCollection;
    this.labels = scene.primitives.add(new LabelCollection({ scene })) as LabelCollection;
    this.highlight = this.billboards.add({
      position: toCartesian(0, 0, 0),
      show: false,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    kit.setIcon(this.highlight, { type: 'mark', mark: 'highlight' });
  }

  /** Brings the graphics in line with the scenario. */
  sync(state: UnitState): void {
    const { scenario, catalog, dead } = state;
    const names = unitNames(scenario, catalog);
    const gone = new Set(this.units.keys());
    const groups = [
      ['site', scenario.sites],
      ['defence', scenario.defences],
      ['launcher', scenario.launchers],
    ] as const;
    for (const [group, list] of groups) {
      for (const source of list) {
        gone.delete(source.id);
        let unit = this.units.get(source.id);
        if (unit && (unit.group !== group || unit.kind !== source.kind)) {
          this.drop(unit);
          unit = undefined;
        }
        unit ??= this.create(source.id, group, source.kind, source.pos);
        if (unit.pos.lon !== source.pos.lon || unit.pos.lat !== source.pos.lat) {
          unit.pos = source.pos;
          unit.base = toCartesian(source.pos.lon, source.pos.lat, 0);
          unit.billboard.position = unit.base;
          unit.label.position = unit.base;
          if (unit.facing) unit.facing.mark.position = unit.base;
        }
        unit.dead = dead.has(source.id);
        this.kit.setIcon(unit.billboard, { type: 'unit', group, kind: unit.kind, dead: unit.dead } as IconId);
        const name = names.get(source.id) ?? source.kind;
        if (unit.label.text !== name) unit.label.text = name;
        this.setFacing(unit, group === 'defence' ? pointerDeg(scenario, catalog, state.fans, source.id) : null);
      }
    }
    for (const id of gone) {
      const unit = this.units.get(id);
      if (unit) this.drop(unit);
    }
    this.showLabels = state.labels;
    const selection = state.selection;
    this.selectedId = selection && !isFlying(selection) ? String(selection.id) : null;
    const chosen = this.selectedId === null ? undefined : this.units.get(this.selectedId);
    if (chosen) this.highlight.position = chosen.base;
    this.lastDeclutter = 0;
  }

  hideUnit(id: string | null): void {
    if (this.hidden === id) return;
    this.hidden = id;
    this.lastDeclutter = 0;
  }

  /** Per frame: hide what is beyond the horizon, and labels that would overlap. */
  update(now: number): void {
    const camera = this.kit.viewer.camera.positionWC;
    for (const unit of this.units.values()) {
      const visible = unit.id !== this.hidden && aboveHorizon(camera, unit.base);
      if (visible !== unit.visible) this.lastDeclutter = 0;
      unit.visible = visible;
      unit.billboard.show = visible;
      if (unit.facing) {
        unit.facing.mark.show = visible && !unit.dead;
        if (unit.facing.mark.show) this.turnMark(unit, unit.facing);
      }
    }
    const chosen = this.selectedId === null ? undefined : this.units.get(this.selectedId);
    this.highlight.show = chosen?.visible ?? false;
    if (now - this.lastDeclutter >= DECLUTTER_MS) {
      this.lastDeclutter = now;
      this.placeLabels();
    }
  }

  /** Where the names on the screen are. */
  nameBoxes(): NameBox[] {
    const boxes: NameBox[] = [];
    for (const unit of this.units.values()) {
      const { label } = unit;
      const at = label.show ? this.onScreen(unit) : undefined;
      if (at) boxes.push({ x: at.x, top: at.y + label.pixelOffset.y, half: nameWidth(label.text) / 2 });
    }
    return boxes;
  }

  /** Where each unit is on the screen, for taps. */
  *candidates(): Generator<PickCandidate<Hit>> {
    for (const unit of this.units.values()) {
      if (!unit.visible) continue;
      const at = this.onScreen(unit);
      if (at) yield { item: { type: unit.group, id: unit.id }, x: at.x, y: at.y };
    }
  }

  destroy(): void {
    const { scene } = this.kit.viewer;
    this.units.clear();
    scene.primitives.remove(this.billboards);
    scene.primitives.remove(this.labels);
  }

  private create(id: string, group: UnitGroupName, kind: string, pos: LonLat): Unit {
    const base = toCartesian(pos.lon, pos.lat, 0);
    const billboard = this.billboards.add({
      position: base,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      scaleByDistance: ICON_SCALE,
    });
    const label = this.labels.add({
      position: base,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      font: '600 12px system-ui, sans-serif',
      style: LabelStyle.FILL_AND_OUTLINE,
      fillColor: Color.WHITE,
      outlineColor: Color.BLACK,
      outlineWidth: 3,
      horizontalOrigin: HorizontalOrigin.CENTER,
      verticalOrigin: VerticalOrigin.TOP,
      pixelOffset: new Cartesian2(0, iconSize({ type: 'unit', group, kind } as IconId) / 2),
      show: false,
    });
    const unit: Unit = { id, group, kind, pos, dead: false, billboard, label, facing: null, base, visible: true };
    this.units.set(id, unit);
    return unit;
  }

  private setFacing(unit: Unit, deg: number | null): void {
    if (deg === null) {
      if (unit.facing) {
        this.billboards.remove(unit.facing.mark);
        this.dropLabel(unit, null);
      }
      unit.facing = null;
      return;
    }
    if (!unit.facing) {
      const mark = this.billboards.add({
        position: unit.base,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance: ICON_SCALE,
      });
      this.kit.setIcon(mark, { type: 'mark', mark: 'facing' });
      unit.facing = { mark, deg };
    }
    unit.facing.deg = deg;
  }

  /** Turns the wedge to where its bearing runs on the screen, however the camera is held. */
  private turnMark(unit: Unit, facing: NonNullable<Unit['facing']>): void {
    const camera = this.kit.viewer.camera;
    const height = this.kit.ground.height(unit.pos.lon, unit.pos.lat) ?? 0;
    toCartesian(unit.pos.lon, unit.pos.lat, height, this.world);
    travelDirection(unit.pos.lon, unit.pos.lat, facing.deg, 0, this.direction);
    const view = {
      position: camera.positionWC,
      direction: camera.directionWC,
      right: camera.rightWC,
      up: camera.upWC,
    };
    const rotation = screenRotation(view, this.world, this.direction);
    if (rotation !== null && Math.abs(rotation - facing.mark.rotation) > 0.01) facing.mark.rotation = rotation;
    this.dropLabel(unit, unit.dead ? null : facing.mark.rotation);
  }

  private dropLabel(unit: Unit, rotation: number | null): void {
    const drop = labelDrop(unit.billboard.height!, rotation);
    if (unit.label.pixelOffset.y === drop) return;
    unit.label.pixelOffset = new Cartesian2(0, drop);
    this.lastDeclutter = 0;
  }

  private drop(unit: Unit): void {
    if (unit.facing) this.billboards.remove(unit.facing.mark);
    this.billboards.remove(unit.billboard);
    this.labels.remove(unit.label);
    this.units.delete(unit.id);
  }

  private onScreen(unit: Unit): Cartesian2 | undefined {
    const height = this.kit.ground.height(unit.pos.lon, unit.pos.lat) ?? 0;
    toCartesian(unit.pos.lon, unit.pos.lat, height, this.world);
    return SceneTransforms.worldToWindowCoordinates(this.kit.viewer.scene, this.world, this.screen);
  }

  private placeLabels(): void {
    const boxes: LabelBox[] = [];
    const owners: Unit[] = [];
    const icons: Obstacle[] = [];
    const { clientWidth, clientHeight } = this.kit.viewer.scene.canvas;
    for (const unit of this.units.values()) {
      const at = this.showLabels && unit.visible ? this.onScreen(unit) : undefined;
      if (!at || at.x < -60 || at.y < -30 || at.x > clientWidth + 60 || at.y > clientHeight + 30) {
        unit.label.show = false;
        continue;
      }
      // The corners of an icon are empty, so labels may come a little closer than its box.
      icons.push({ x: at.x, y: at.y, half: unit.billboard.height! * 0.36, owner: boxes.length });
      boxes.push({
        x: at.x,
        y: at.y + unit.label.pixelOffset.y,
        width: nameWidth(unit.label.text),
        height: 15,
        priority: unit.id === this.selectedId ? 10 : PRIORITY[unit.group],
      });
      owners.push(unit);
    }
    declutter(boxes, icons).forEach((show, i) => {
      (owners[i] as Unit).label.show = show;
    });
  }
}
