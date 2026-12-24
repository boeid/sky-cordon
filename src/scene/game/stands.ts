/** The launchers around the missile batteries: small symbols on the ground, once the camera is near enough. */
import {
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  Color,
  HeightReference,
  PerspectiveFrustum,
  SceneTransforms,
} from 'cesium';
import type { Billboard } from 'cesium';

import type { DefenceState, LonLat, ScenarioDefence, StandPlaces } from '../../game';
import type { Hit } from './actions';
import { aboveHorizon } from './geometry';
import { Pool, toCartesian } from './kit';
import type { Kit } from './kit';
import type { PickCandidate } from './pick';
import { STAND_TAP_BIAS, nameFade, showDistance, standOpacity } from './standPlaces';
import type { NameBox } from './standPlaces';

/** An empty launcher is grey and this solid. */
const EMPTY_OPACITY = 0.6;
/** Heights of launchers read again in one frame, in turn. */
const HEIGHTS_PER_FRAME = 10;
/** Batteries that get their symbols in one frame: many come near at the same moment, still invisible. */
const RAISED_PER_FRAME = 6;

interface Mark {
  readonly pos: LonLat;
  /** On the drawn ground, for where it is on the screen. The billboard follows the ground by itself. */
  readonly foot: Cartesian3;
  /** From the battery, metres. */
  readonly away: number;
  readonly billboard: Billboard;
  opacity: number;
}

interface Battery {
  readonly pos: LonLat;
  /** On the ellipsoid, for distances and the horizon. */
  readonly base: Cartesian3;
  readonly places: readonly LonLat[];
  /** Selected: its launchers are outlined. */
  chosen: boolean;
  /** Its state in the run, or null while planning. */
  live: DefenceState | null;
  /** Empty while the camera is too far away. */
  marks: Mark[];
}

const samePlace = (a: LonLat, b: LonLat): boolean => a.lon === b.lon && a.lat === b.lat;

export class StandsLayer {
  private readonly billboards: BillboardCollection;
  private readonly pool: Pool<Billboard>;
  private batteries = new Map<string, Battery>();
  /** The unit the camera sits on: with its symbol not drawn, nothing is in the way. */
  private hidden: string | null = null;
  private waiting = false;
  /** Which launcher's height is read next. */
  private turn = 0;
  private readonly world = new Cartesian3();
  private readonly middle = new Cartesian2();
  private readonly screen = new Cartesian2();

  /** `names` gives the names of units that are on the screen now. */
  constructor(
    private readonly kit: Kit,
    private readonly names: () => readonly NameBox[],
  ) {
    const { scene } = kit.viewer;
    this.billboards = scene.primitives.add(new BillboardCollection({ scene })) as BillboardCollection;
    this.pool = new Pool(
      () => {
        const billboard = this.billboards.add({
          position: toCartesian(0, 0, 0),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        return billboard;
      },
      () => this.billboards.removeAll(),
    );
  }

  /** Some launchers are not up yet; more pictures are needed. */
  get building(): boolean {
    return this.waiting;
  }

  /** `run` is the run's defences, null while planning: then `stands` says where the launchers are. */
  sync(defences: readonly ScenarioDefence[], run: readonly DefenceState[] | null, stands: StandPlaces, chosenId: string | null): void {
    const before = this.batteries;
    this.batteries = new Map();
    for (const { id, pos } of defences) {
      const live = run?.find((d) => d.id === id) ?? null;
      const places = live ? live.stands.map((s) => s.pos) : (stands.get(id) ?? []);
      // One alone is at the battery itself, whose symbol stands for it.
      if (places.length < 2) continue;
      let battery = before.get(id);
      const same =
        battery !== undefined &&
        samePlace(battery.pos, pos) &&
        battery.places.length === places.length &&
        battery.places.every((p, i) => samePlace(p, places[i] as LonLat));
      // Kept as it is when nothing moves, as when a run starts: no symbol is made afresh.
      if (battery && same) before.delete(id);
      else battery = { pos, base: toCartesian(pos.lon, pos.lat, 0), places, chosen: false, live, marks: [] };
      battery.live = live;
      battery.chosen = id === chosenId;
      this.batteries.set(id, battery);
    }
    for (const gone of before.values()) this.lower(gone);
  }

  hideUnit(id: string | null): void {
    this.hidden = id;
  }

  /** Per frame, once the camera is where it will be. */
  update(): void {
    const { camera, scene } = this.kit.viewer;
    const fovY = camera.frustum instanceof PerspectiveFrustum ? camera.frustum.fovy : undefined;
    const near = showDistance(scene.canvas.clientHeight / 2 / Math.tan((fovY ?? 1) / 2));
    let raises = RAISED_PER_FRAME;
    let names: readonly NameBox[] | null = null;
    this.waiting = false;
    for (const [id, battery] of this.batteries) {
      const { base, live } = battery;
      const dead = live !== null && !live.alive;
      if (dead || Cartesian3.distance(camera.positionWC, base) > near || !aboveHorizon(camera.positionWC, base)) {
        this.lower(battery);
        continue;
      }
      if (battery.marks.length === 0) {
        if (raises <= 0) {
          this.waiting = true;
          continue;
        }
        raises--;
        this.raise(battery);
      }
      this.fade(battery, id === this.hidden, (names ??= this.names()));
    }
    this.readHeights();
  }

  /** The launchers on the screen, for taps: each stands for its battery. */
  *candidates(): Generator<PickCandidate<Hit>> {
    for (const [id, { marks }] of this.batteries) {
      for (const mark of marks) {
        if (mark.opacity < 0.5) continue;
        this.settle(mark);
        const at = this.onScreen(mark.foot, this.screen);
        if (at) yield { item: { type: 'defence', id }, x: at.x, y: at.y, bias: STAND_TAP_BIAS };
      }
    }
  }

  destroy(): void {
    this.batteries.clear();
    this.kit.viewer.scene.primitives.remove(this.billboards);
  }

  private raise(battery: Battery): void {
    battery.marks = battery.places.map((pos) => {
      const billboard = this.pool.take();
      billboard.show = false;
      billboard.position = toCartesian(pos.lon, pos.lat, 0);
      const foot = toCartesian(pos.lon, pos.lat, 0);
      const mark = { pos, foot, away: Cartesian3.distance(battery.base, foot), billboard, opacity: 0 };
      this.settle(mark);
      return mark;
    });
  }

  private lower(battery: Battery): void {
    for (const mark of battery.marks) this.pool.give(mark.billboard);
    battery.marks = [];
  }

  /** The globe gets finer, or coarser, under them. */
  private readHeights(): void {
    const marks = [...this.batteries.values()].flatMap((b) => b.marks);
    for (let i = 0; i < Math.min(HEIGHTS_PER_FRAME, marks.length); i++) {
      this.settle(marks[this.turn++ % marks.length] as Mark);
    }
  }

  /** Puts its foot on the ground as it is drawn now. */
  private settle({ pos, foot }: Mark): void {
    const height = this.kit.ground.now(pos.lon, pos.lat);
    if (height !== undefined) toCartesian(pos.lon, pos.lat, height, foot);
  }

  /** Each as solid as it is clear of the battery's symbol and of every name. */
  private fade(battery: Battery, hidden: boolean, names: readonly NameBox[]): void {
    const { lon, lat } = battery.pos;
    toCartesian(lon, lat, this.kit.ground.height(lon, lat) ?? 0, this.world);
    const middle = hidden ? undefined : this.onScreen(this.world, this.middle);
    battery.marks.forEach((mark, i) => {
      const at = this.onScreen(mark.foot, this.screen);
      mark.opacity = middle && at ? standOpacity(Cartesian2.distance(middle, at), mark.away) : 1;
      let alpha = mark.opacity;
      if (at) alpha *= nameFade(at.x, at.y, names);
      const empty = battery.live?.stands[i]?.ammo === 0;
      if (empty) alpha *= EMPTY_OPACITY;
      this.kit.setIcon(mark.billboard, { type: 'mark', mark: `stand${battery.chosen ? 'Chosen' : ''}${empty ? 'Empty' : ''}` });
      // In steps: writing a colour costs more than the difference is worth.
      alpha = Math.round(alpha * 20) / 20;
      const { billboard } = mark;
      if (billboard.show !== alpha > 0) billboard.show = alpha > 0;
      if (Math.abs(billboard.color.alpha - alpha) > 1e-3) billboard.color = Color.WHITE.withAlpha(alpha);
    });
  }

  private onScreen(place: Cartesian3, result: Cartesian2): Cartesian2 | undefined {
    return SceneTransforms.worldToWindowCoordinates(this.kit.viewer.scene, place, result);
  }
}
