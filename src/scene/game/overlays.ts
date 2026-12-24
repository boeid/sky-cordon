/**
 * Lines and shapes of the plan: range rings and low strike routes draped on the
 * ground, arc strikes in the air, and the coverage shape.
 */
import {
  ArcType,
  Cartesian3,
  ClassificationType,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  GroundPolylineGeometry,
  GroundPolylinePrimitive,
  GroundPrimitive,
  HeightReference,
  LabelCollection,
  LabelStyle,
  HorizontalOrigin,
  Material,
  PerInstanceColorAppearance,
  PolygonGeometry,
  PolygonHierarchy,
  PolylineColorAppearance,
  PolylineCollection,
  PolylineMaterialAppearance,
  VerticalOrigin,
} from 'cesium';
import type { Appearance } from 'cesium';

import { destination, previewPath } from '../../game';
import type { Catalog, LonLat, Scenario } from '../../game';
import type { Coverage } from '../../state/types';
import { aboveHorizon, circlePoints, distinctPoints, fanPoints } from './geometry';
import { COLOURS, toCartesian } from './kit';
import type { Kit } from './kit';
import type { RingRole, RingSpec } from './rings';
import { ringKey } from './rings';

interface Drawable {
  readonly ready: boolean;
}

/**
 * One batched ground primitive. A new one is built in the background and takes
 * the old one's place only when it can be drawn, so that nothing blinks.
 */
class Swapped {
  private current: Drawable | null = null;
  private next: Drawable | null = null;

  constructor(private readonly kit: Kit) {}

  set(primitive: Drawable | null): void {
    this.discard(this.next);
    this.next = null;
    if (primitive) {
      this.next = this.kit.viewer.scene.groundPrimitives.add(primitive) as Drawable;
    } else {
      this.discard(this.current);
      this.current = null;
    }
  }

  /** The next shape is not ready yet. */
  get building(): boolean {
    return this.next !== null;
  }

  update(): void {
    if (!this.next?.ready) return;
    this.discard(this.current);
    this.current = this.next;
    this.next = null;
  }

  private discard(primitive: Drawable | null): void {
    if (primitive) this.kit.viewer.scene.groundPrimitives.remove(primitive);
  }
}

export interface Line {
  points: readonly LonLat[];
  width: number;
  colour: Color;
  closed: boolean;
  /** Drawn with the dashed lines, which have one colour for all. */
  dashed?: boolean;
}

function positions(points: readonly LonLat[]): Cartesian3[] {
  return points.map((p) => toCartesian(p.lon, p.lat, 0));
}

function groundLines(lines: readonly Line[], appearance: Appearance): GroundPolylinePrimitive | null {
  const instances: GeometryInstance[] = [];
  for (const line of lines) {
    const points = distinctPoints(line.points, line.closed, 5);
    if (points.length < (line.closed ? 3 : 2)) continue;
    instances.push(
      new GeometryInstance({
        geometry: new GroundPolylineGeometry({ positions: positions(points), width: line.width, loop: line.closed }),
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(line.colour) },
      }),
    );
  }
  if (instances.length === 0) return null;
  return new GroundPolylinePrimitive({ geometryInstances: instances, appearance, allowPicking: false });
}

const RING_STYLE: Readonly<Record<RingRole, { width: number; colour: Color; alpha: number }>> = {
  sensor: { width: 1.5, colour: COLOURS.blue, alpha: 0.6 },
  weapon: { width: 3, colour: COLOURS.blue, alpha: 0.9 },
  min: { width: 1.5, colour: COLOURS.red, alpha: 0.65 },
  max: { width: 2.5, colour: COLOURS.red, alpha: 0.85 },
};

/** A fan is drawn bolder than a plain sensor ring, and edged in dark to stand out on bright ground. */
const FAN_STYLE = { width: 2.5, alpha: 0.9, edge: 2.5, edgeColour: Color.BLACK.withAlpha(0.55) };
/** Where a unit nobody asked about looks: there, but quiet. */
const WATCH_STYLE = { width: 2, alpha: 0.7, edge: 2, edgeColour: Color.BLACK.withAlpha(0.35) };
/** A fan the radar does not look through: thin and dashed, so that it is never taken for the one that is on. */
const OFF_STYLE = { width: 2, alpha: 0.85, dashPx: 14 };

/** The ground lines of the range rings and fans, in drawing order. */
export function ringLines(specs: readonly RingSpec[]): Line[] {
  return specs.flatMap((r): Line[] => {
    const points = r.fan
      ? fanPoints(r.center, r.radiusM, r.fan.facingDeg, r.fan.sectorDeg)
      : circlePoints(r.center, r.radiusM);
    if (r.fan?.look === 'off') {
      const colour = COLOURS.blue.withAlpha(OFF_STYLE.alpha);
      return [{ points, width: OFF_STYLE.width, colour, closed: true, dashed: true }];
    }
    const watch = r.fan?.look === 'watch';
    const style = !r.fan ? RING_STYLE[r.role] : { ...RING_STYLE[r.role], ...(watch ? WATCH_STYLE : FAN_STYLE) };
    // The selected unit's lines are stronger; a quiet fan stays quiet.
    const strong = r.selected && !watch;
    const line: Line = {
      points,
      width: strong ? style.width + 0.5 : style.width,
      colour: style.colour.withAlpha(strong ? 1 : style.alpha),
      closed: true,
    };
    if (!r.fan) return [line];
    const edge = watch ? WATCH_STYLE : FAN_STYLE;
    return [{ ...line, width: line.width + edge.edge, colour: edge.edgeColour }, line];
  });
}

export interface FanName {
  text: string;
  pos: LonLat;
  on: boolean;
}

/** "Fan 1" and "Fan 2", each in its own fan of the selected unit. */
export function fanNames(specs: readonly RingSpec[]): FanName[] {
  return specs.flatMap((r) => {
    if (!r.selected || !r.fan) return [];
    const on = r.fan.look === 'on';
    // Not the same way out for both, so that two fans pointed alike keep both names readable.
    const out = r.fan.number === 1 ? 0.68 : 0.52;
    return [{ text: `Fan ${r.fan.number}`, pos: destination(r.center, r.fan.facingDeg, r.radiusM * out), on }];
  });
}

interface Arc {
  launcherId: string;
  from: LonLat;
  to: LonLat;
  kind: Scenario['launchers'][number]['kind'];
  selected: boolean;
}

export class PlanOverlays {
  private readonly rings: Swapped;
  private readonly dashes: Swapped;
  private readonly names: LabelCollection;
  private readonly routes: Swapped;
  private readonly fill: Swapped;
  private readonly edge: Swapped;
  private readonly arcLines: PolylineCollection;
  private ringsDrawn = '';
  private routesDrawn = '';
  private coverageDrawn: Coverage | null = null;
  private arcs: Arc[] = [];
  private arcsDrawn = '';
  private catalog: Catalog | null = null;
  private lastArcCheck = 0;

  constructor(private readonly kit: Kit) {
    this.rings = new Swapped(kit);
    this.dashes = new Swapped(kit);
    this.names = kit.viewer.scene.primitives.add(new LabelCollection({ scene: kit.viewer.scene })) as LabelCollection;
    this.fill = new Swapped(kit);
    this.edge = new Swapped(kit);
    this.routes = new Swapped(kit);
    this.arcLines = kit.viewer.scene.primitives.add(new PolylineCollection()) as PolylineCollection;
  }

  /** Some shape is being made, which takes frames. */
  get building(): boolean {
    return [this.rings, this.dashes, this.routes, this.fill, this.edge].some((shape) => shape.building);
  }

  /** `names` writes "Fan 1" and "Fan 2" into the selected unit's fans. */
  setRings(specs: readonly RingSpec[], names: boolean): void {
    const key = `${names ? 1 : 0}${ringKey(specs)}`;
    if (key === this.ringsDrawn) return;
    this.ringsDrawn = key;
    const lines = ringLines(specs);
    this.rings.set(groundLines(lines.filter((l) => !l.dashed), new PolylineColorAppearance()));
    const dashed = new PolylineMaterialAppearance({
      material: Material.fromType('PolylineDash', {
        color: COLOURS.blue.withAlpha(OFF_STYLE.alpha),
        dashLength: OFF_STYLE.dashPx,
      }),
    });
    this.dashes.set(groundLines(lines.filter((l) => l.dashed), dashed));
    this.names.removeAll();
    for (const name of names ? fanNames(specs) : []) {
      this.names.add({
        position: toCartesian(name.pos.lon, name.pos.lat, 0),
        text: name.text,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        font: name.on ? '700 13px system-ui, sans-serif' : '500 12px system-ui, sans-serif',
        style: LabelStyle.FILL_AND_OUTLINE,
        fillColor: name.on ? Color.WHITE : COLOURS.otherFan,
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.CENTER,
      });
    }
  }

  /** `only` limits the lines to one launcher; null draws every order. */
  setOrders(scenario: Scenario, catalog: Catalog, selectedId: string | null, only: string | null | undefined): void {
    const targets = new Map<string, LonLat>();
    for (const unit of [...scenario.defences, ...scenario.sites]) targets.set(unit.id, unit.pos);
    const routes: Line[] = [];
    const arcs: Arc[] = [];
    for (const launcher of scenario.launchers) {
      if (only !== undefined && launcher.id !== only) continue;
      const spec = catalog.launchers[launcher.kind];
      const selected = launcher.id === selectedId;
      const done = new Set<string>();
      for (const order of launcher.orders) {
        const to = targets.get(order.targetId);
        if (!spec || !to) continue;
        const via = spec.flight.type === 'low' ? (order.waypoints ?? []) : [];
        // Several orders over the same route are one line.
        const route = `${order.targetId}|${via.map((p) => `${p.lon},${p.lat}`).join()}`;
        if (done.has(route)) continue;
        done.add(route);
        if (spec.flight.type === 'arc') {
          arcs.push({ launcherId: launcher.id, from: launcher.pos, to, kind: launcher.kind, selected });
        } else {
          routes.push({
            points: [launcher.pos, ...via, to],
            width: selected ? 3.5 : 2,
            colour: COLOURS.red.withAlpha(selected ? 1 : 0.75),
            closed: false,
          });
        }
      }
    }
    const routesKey = JSON.stringify(routes.map((r) => [r.points, r.width]));
    if (routesKey !== this.routesDrawn) {
      this.routesDrawn = routesKey;
      const dashed = new PolylineMaterialAppearance({
        material: Material.fromType('PolylineDash', { color: COLOURS.red.withAlpha(0.9), dashLength: 18 }),
      });
      this.routes.set(groundLines(routes, dashed));
    }
    this.arcs = arcs;
    this.catalog = catalog;
    this.lastArcCheck = 0;
  }

  setCoverage(coverage: Coverage | null): void {
    if (coverage === this.coverageDrawn) return;
    this.coverageDrawn = coverage;
    const outline = coverage ? distinctPoints(coverage.outline, true, 5) : [];
    if (outline.length < 3) {
      this.fill.set(null);
      this.edge.set(null);
      return;
    }
    this.fill.set(
      new GroundPrimitive({
        geometryInstances: new GeometryInstance({
          geometry: new PolygonGeometry({
            polygonHierarchy: new PolygonHierarchy(positions(outline)),
            arcType: ArcType.GEODESIC,
            vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          attributes: { color: ColorGeometryInstanceAttribute.fromColor(COLOURS.coverage.withAlpha(0.22)) },
        }),
        appearance: new PerInstanceColorAppearance({ flat: true, translucent: true }),
        classificationType: ClassificationType.TERRAIN,
        allowPicking: false,
      }),
    );
    this.edge.set(
      groundLines(
        [{ points: outline, width: 2, colour: COLOURS.coverage, closed: true }],
        new PolylineColorAppearance(),
      ),
    );
  }

  update(now: number): void {
    const camera = this.kit.viewer.camera.positionWC;
    // Without a depth test a name would show through the globe.
    for (let i = 0; i < this.names.length; i++) {
      const name = this.names.get(i);
      name.show = aboveHorizon(camera, name.position);
    }
    this.rings.update();
    this.dashes.update();
    this.routes.update();
    this.fill.update();
    this.edge.update();
    // The ground under the ends of an arc becomes known as terrain tiles load.
    if (now - this.lastArcCheck >= 1000) {
      this.lastArcCheck = now;
      this.drawArcs();
    }
  }

  destroy(): void {
    this.rings.set(null);
    this.dashes.set(null);
    this.kit.viewer.scene.primitives.remove(this.names);
    this.routes.set(null);
    this.fill.set(null);
    this.edge.set(null);
    this.kit.viewer.scene.primitives.remove(this.arcLines);
  }

  private drawArcs(): void {
    const { catalog } = this;
    if (!catalog) return;
    const ground = (p: LonLat): number => Math.round(this.kit.ground.height(p.lon, p.lat) ?? 0);
    const arcs = this.arcs.map((arc) => ({ ...arc, h0: ground(arc.from), h1: ground(arc.to) }));
    const key = JSON.stringify([arcs, catalog.launchers.ballistic.flight, catalog.launchers.rocket.flight]);
    if (key === this.arcsDrawn) return;
    this.arcsDrawn = key;
    this.arcLines.removeAll();
    for (const arc of arcs) {
      // Only the ends of an arc take their height from the ground.
      const terrain = {
        heightAt: (lon: number, lat: number) =>
          Math.hypot(lon - arc.from.lon, lat - arc.from.lat) < Math.hypot(lon - arc.to.lon, lat - arc.to.lat)
            ? arc.h0
            : arc.h1,
      };
      const path = previewPath(arc.kind, arc.from, arc.to, [], terrain, 64, catalog);
      this.arcLines.add({
        positions: path.map((p) => toCartesian(p.lon, p.lat, p.h)),
        width: arc.selected ? 3.5 : 2,
        material: Material.fromType('PolylineDash', {
          color: COLOURS.red.withAlpha(arc.selected ? 1 : 0.8),
          dashLength: 18,
        }),
      });
    }
  }
}
