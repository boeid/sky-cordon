/**
 * Flashes, bursts, rings, gunfire and scorch marks. The short-lived ones are
 * timed by the wall clock, so they show at any time scale; scorch marks belong
 * to a moment of the run, and follow its clock when it is rewound.
 */
import { BillboardCollection, Cartesian3, Color, HeightReference, PolylineCollection } from 'cesium';
import type { Billboard, Polyline } from 'cesium';

import type { GeoPos, SimEvent, Simulation } from '../../game';
import { effectsOfBatch, spotOf, spriteAt } from './effectSpecs';
import type { EffectSpec } from './effectSpecs';
import { aboveHorizon, circlePoints, drawHeight } from './geometry';
import { COLOURS, Pool, billboardPool, linePool, toCartesian } from './kit';
import type { Kit } from './kit';
import { TimedMarks } from './marks';

const MAX_ACTIVE = 120;
const MAX_SCORCH = 200;
const RING_POINTS = 48;

type Timed = Exclude<EffectSpec, { type: 'scorch' }>;

interface Active {
  spec: Timed;
  born: number;
  billboard?: Billboard;
  line?: Polyline;
  points?: Cartesian3[];
}

export class EffectsLayer {
  private readonly scorches: BillboardCollection;
  private readonly sprites: BillboardCollection;
  private readonly rings: PolylineCollection;
  private readonly tracers: PolylineCollection;
  private readonly spritePool: Pool<Billboard>;
  private readonly ringPool: Pool<Polyline>;
  private readonly tracerPool: Pool<Polyline>;
  private active: Active[] = [];
  private run: Simulation | null = null;
  private readonly marks = new TimedMarks<Billboard>(MAX_SCORCH, (mark) => this.scorches.remove(mark));

  constructor(private readonly kit: Kit) {
    const { scene } = kit.viewer;
    // Added before the unit icons, so that scorch marks lie under them.
    this.scorches = scene.primitives.add(new BillboardCollection({ scene })) as BillboardCollection;
    this.rings = scene.primitives.add(new PolylineCollection()) as PolylineCollection;
    this.tracers = scene.primitives.add(new PolylineCollection()) as PolylineCollection;
    this.sprites = new BillboardCollection();
    this.spritePool = billboardPool(this.sprites);
    this.ringPool = linePool(this.rings, 3, COLOURS.ring);
    this.tracerPool = linePool(this.tracers, 2, COLOURS.gunfire);
  }

  /** Called once the other layers exist, so that bursts are drawn over their icons. */
  addSprites(): void {
    this.kit.viewer.scene.primitives.add(this.sprites);
  }

  /** Something short-lived is on the screen. */
  get running(): boolean {
    return this.active.length > 0;
  }

  /** Forgets everything when another run (or none) takes over. */
  follow(run: Simulation | null): void {
    if (run === this.run) return;
    this.run = run;
    this.clear();
  }

  spawn(events: readonly SimEvent[], now: number): void {
    for (const spec of effectsOfBatch(events, MAX_ACTIVE)) {
      if (spec.type === 'scorch') this.scorch(spec.at, spec.time);
      else this.start(spec, now);
    }
  }

  update(now: number): void {
    const camera = this.kit.viewer.camera.positionWC;
    let kept = 0;
    for (const effect of this.active) {
      if (this.step(effect, now, camera)) this.active[kept++] = effect;
      else this.release(effect);
    }
    this.active.length = kept;
    if (this.run) {
      this.marks.at(this.run.time, (mark, happened) => {
        mark.show = happened;
      });
    }
  }

  /** The clock jumped: whatever is in mid-air belongs to another moment. */
  stopShortLived(): void {
    for (const effect of this.active) this.release(effect);
    this.active.length = 0;
  }

  /** The run is known up to `reached` seconds; marks from later than that are of a course not taken. */
  forgetAfter(reached: number): void {
    this.marks.forgetAfter(reached);
  }

  clear(): void {
    this.active = [];
    this.spritePool.clear();
    this.ringPool.clear();
    this.tracerPool.clear();
    this.marks.clear();
  }

  destroy(): void {
    this.active = [];
    const { primitives } = this.kit.viewer.scene;
    for (const collection of [this.scorches, this.sprites, this.rings, this.tracers]) primitives.remove(collection);
  }

  private position(at: GeoPos, result = new Cartesian3()): Cartesian3 {
    return toCartesian(at.lon, at.lat, drawHeight(at.h, this.kit.ground.height(at.lon, at.lat)), result);
  }

  private scorch(at: GeoPos, time: number): void {
    this.marks.add(`${time.toFixed(2)} ${at.lon.toFixed(5)} ${at.lat.toFixed(5)}`, time, () => {
      const billboard = this.scorches.add({
        position: toCartesian(at.lon, at.lat, 0),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      this.kit.setIcon(billboard, { type: 'mark', mark: 'scorch' });
      return billboard;
    });
  }

  private start(spec: Timed, now: number): void {
    // The glow that is at this spot starts afresh.
    const spot = spotOf(spec);
    const old = spot === undefined ? -1 : this.active.findIndex((effect) => spotOf(effect.spec) === spot);
    if (old >= 0) this.release(this.active.splice(old, 1)[0]!);
    if (this.active.length >= MAX_ACTIVE) this.release(this.active.shift() as Active);
    const effect: Active = { spec, born: now };
    if (spec.type === 'sprite') {
      effect.billboard = this.spritePool.take();
      effect.billboard.position = this.position(spec.at);
      this.kit.setIcon(effect.billboard, { type: 'mark', mark: spec.mark });
    } else if (spec.type === 'ring') {
      effect.line = this.ringPool.take();
      effect.points = Array.from({ length: RING_POINTS + 1 }, () => new Cartesian3());
    } else {
      effect.line = this.tracerPool.take();
      effect.line.positions = [this.position(spec.from), this.position(spec.to)];
    }
    this.active.push(effect);
    this.step(effect, now, this.kit.viewer.camera.positionWC);
  }

  /** False when the effect is over. */
  private step(effect: Active, now: number, camera: Cartesian3): boolean {
    const { spec, billboard, line, points } = effect;
    const age = now - effect.born;
    if (age >= spec.durationMs) return false;
    if (spec.type === 'sprite' && billboard) {
      const look = spriteAt(spec, age);
      if (!look) return false;
      billboard.scale = look.scale;
      billboard.color = Color.WHITE.withAlpha(look.alpha);
      billboard.show = aboveHorizon(camera, billboard.position);
    } else if (spec.type === 'ring' && line && points) {
      const { at } = spec;
      const centre = this.position(at);
      // Wide enough to be noticed from wherever the camera is.
      const full = Math.max(spec.radiusM, Cartesian3.distance(camera, centre) * 0.03);
      const radius = full * (0.15 + 0.85 * (age / spec.durationMs));
      const circle = circlePoints(at, radius, RING_POINTS);
      const height = drawHeight(at.h, this.kit.ground.height(at.lon, at.lat), 30);
      for (let i = 0; i <= RING_POINTS; i++) {
        const p = circle[i % RING_POINTS]!;
        toCartesian(p.lon, p.lat, height, points[i]);
      }
      line.positions = points;
    }
    return true;
  }

  private release(effect: Active): void {
    if (effect.billboard) this.spritePool.give(effect.billboard);
    if (effect.line) (effect.spec.type === 'ring' ? this.ringPool : this.tracerPool).give(effect.line);
  }
}
