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

import type { Catalog, DefenceState, LonLat, Scenario } from '../../game';
import type { Hit } from './actions';
import { aboveHorizon } from './geometry';
import { Pool, toCartesian } from './kit';
import type { Kit } from './kit';
import type { PickCandidate } from './pick';
import { PlanPlaces, STAND_TAP_BIAS, nameFade, showDistance, standOpacity } from './standPlaces';
import type { NameBox } from './standPlaces';

/** An empty launcher is grey and this solid. */
const EMPTY_OPACITY = 0.6;
/** A battery's symbol and name reach less far than this, CSS px. */
const BESIDE_PX = 120;
/** Heights of launchers read again in one frame, in turn. */
const HEIGHTS_PER_FRAME = 10;
/** Batteries that get their symbols in one frame: many come near at the same moment, still invisible. */
const RAISED_PER_FRAME = 6;

interface Mark {
  readonly pos: LonLat;
  /** On the drawn ground, for where it is on the screen. The billboard follows the ground by itself. */
  readonly foot: Cartesian3;
  readonly billboard: Billboard;
  opacity: number;
  empty: boolean;
}

interface Battery {
  readonly id: string;
  readonly pos: LonLat;
  /** On the ellipsoid, for distances and the horizon. */
  readonly base: Cartesian3;
  readonly count: number;
  dead: boolean;
  /** Its state in the run, or null while planning. */
  live: DefenceState | null;
  places: readonly LonLat[] | null;
  marks: Mark[];
}

export class StandsLayer {
  private readonly billboards: BillboardCollection;
  private readonly pool: Pool<Billboard>;
  private readonly plan: PlanPlaces;
  private readonly removeTerrainListener: () => void;
  private batteries: Battery[] = [];
  /** The unit the camera sits on: with its symbol not drawn, nothing is in the way. */
  private hidden: string | null = null;
  private waiting = false;
  /** Which launcher's height is read next. */
  private turn = 0;
  private readonly world = new Cartesian3();
  private readonly middle = new Cartesian2();
  private readonly screen = new Cartesian2();

  /** `nameOf` gives the name written under a unit, null when there is none now. */
  constructor(
    private readonly kit: Kit,
    private readonly nameOf: (id: string) => NameBox | null,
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
    this.plan = new PlanPlaces({
      height: (lon, lat) => kit.ground.now(lon, lat),
      settled: () => scene.globe.tilesLoaded,
    });
    this.removeTerrainListener = scene.globe.terrainProviderChanged.addEventListener(() => this.plan.forget());
  }

  /** Some launchers are not up yet; more pictures are needed. */
  get building(): boolean {
    return this.waiting;
  }

  /** `run` is the run's defences, null while planning. */
  sync(scenario: Scenario, catalog: Catalog, run: readonly DefenceState[] | null): void {
    const before = new Map(this.batteries.map((b) => [b.id, b]));
    const next: Battery[] = [];
    for (const { id, kind, pos } of scenario.defences) {
      const weapon = catalog.defences[kind]?.weapon;
      const live = run?.find((d) => d.id === id) ?? null;
      const count = live ? live.stands.length : weapon?.type === 'missile' ? weapon.launchers : 0;
      if (count === 0) continue;
      if (live) this.plan.learn(id, pos, live.stands.map((s) => s.pos));
      let battery = before.get(id);
      if (battery?.count === count && battery.pos.lon === pos.lon && battery.pos.lat === pos.lat) before.delete(id);
      else battery = { id, pos, base: toCartesian(pos.lon, pos.lat, 0), count, dead: false, live, places: null, marks: [] };
      battery.live = live;
      battery.dead = live ? !live.alive : false;
      next.push(battery);
    }
    for (const gone of before.values()) this.lower(gone);
    this.batteries = next;
    this.plan.keepOnly(new Set(next.map((b) => b.id)));
  }

  hideUnit(id: string | null): void {
    this.hidden = id;
  }

  /** Per frame, once the camera is where it will be. */
  update(now: number): void {
    const { camera, scene } = this.kit.viewer;
    const fovY = camera.frustum instanceof PerspectiveFrustum ? camera.frustum.fovy : undefined;
    const near = showDistance(scene.canvas.clientHeight / 2 / Math.tan((fovY ?? 1) / 2));
    let raises = RAISED_PER_FRAME;
    this.waiting = false;
    this.plan.beginFrame();
    for (const battery of this.batteries) {
      const away = Cartesian3.distance(camera.positionWC, battery.base);
      if (away > near || battery.dead || !aboveHorizon(camera.positionWC, battery.base)) {
        this.lower(battery);
        if (away > near) this.plan.leave(battery.id);
        continue;
      }
      const places = this.plan.get(battery.id, battery.pos, battery.count, away, now);
      if (!places) {
        this.lower(battery);
        this.waiting = true;
        continue;
      }
      if (places !== battery.places) {
        // Until its turn comes a battery keeps what it shows: nothing blinks when places change.
        if (raises <= 0) this.waiting = true;
        else {
          raises--;
          this.lower(battery);
          this.raise(battery, places);
        }
      }
      this.fade(battery);
    }
    this.readHeights();
  }

  /** The launchers on the screen, for taps: each stands for its battery. */
  *candidates(): Generator<PickCandidate<Hit>> {
    for (const { id, marks } of this.batteries) {
      for (const mark of marks) {
        if (mark.opacity < 0.5) continue;
        this.settle(mark);
        const at = this.onScreen(mark.foot, this.screen);
        if (at) yield { item: { type: 'defence', id }, x: at.x, y: at.y, bias: STAND_TAP_BIAS };
      }
    }
  }

  destroy(): void {
    this.removeTerrainListener();
    this.batteries = [];
    this.kit.viewer.scene.primitives.remove(this.billboards);
  }

  private raise(battery: Battery, places: readonly LonLat[]): void {
    battery.places = places;
    battery.marks = places.map((pos) => {
      const billboard = this.pool.take();
      billboard.show = false;
      billboard.position = toCartesian(pos.lon, pos.lat, 0);
      this.kit.setIcon(billboard, { type: 'mark', mark: 'stand' });
      const mark = { pos, foot: toCartesian(pos.lon, pos.lat, 0), billboard, opacity: 0, empty: false };
      this.settle(mark);
      return mark;
    });
  }

  private lower(battery: Battery): void {
    for (const mark of battery.marks) this.pool.give(mark.billboard);
    battery.marks = [];
    battery.places = null;
  }

  /** The globe gets finer, or coarser, under them. */
  private readHeights(): void {
    const marks = this.batteries.flatMap((b) => b.marks);
    for (let i = 0; i < Math.min(HEIGHTS_PER_FRAME, marks.length); i++) {
      this.settle(marks[this.turn++ % marks.length] as Mark);
    }
  }

  /** Puts its foot on the ground as it is drawn now. */
  private settle({ pos, foot }: Mark): void {
    const height = this.kit.ground.now(pos.lon, pos.lat);
    if (height !== undefined) toCartesian(pos.lon, pos.lat, height, foot);
  }

  /** Each as solid as it is clear of the battery's symbol. */
  private fade(battery: Battery): void {
    const { lon, lat } = battery.pos;
    const { clientWidth, clientHeight } = this.kit.viewer.scene.canvas;
    toCartesian(lon, lat, this.kit.ground.height(lon, lat) ?? 0, this.world);
    let middle = battery.id === this.hidden ? undefined : this.onScreen(this.world, this.middle);
    // Behind the camera or beside the picture: none of its launchers in the picture is near it.
    if (middle && Math.max(-middle.x, -middle.y, middle.x - clientWidth, middle.y - clientHeight) > BESIDE_PX) middle = undefined;
    const name = middle ? this.nameOf(battery.id) : null;
    battery.marks.forEach((mark, i) => {
      const at = middle && this.onScreen(mark.foot, this.screen);
      mark.opacity = middle && at ? standOpacity(Cartesian2.distance(middle, at)) : 1;
      let alpha = mark.opacity;
      if (middle && at) alpha *= nameFade(at.x - middle.x, at.y - middle.y, name);
      const empty = battery.live?.stands[i]?.ammo === 0;
      if (empty !== mark.empty) {
        mark.empty = empty;
        this.kit.setIcon(mark.billboard, { type: 'mark', mark: empty ? 'standEmpty' : 'stand' });
      }
      if (empty) alpha *= EMPTY_OPACITY;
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
