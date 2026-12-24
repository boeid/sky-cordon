/** The run: threats, interceptors and debris, with their trails and drop-lines. */
import {
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  Color,
  HeightReference,
  PointPrimitiveCollection,
  PolylineCollection,
  SceneTransforms,
} from 'cesium';
import type { Billboard, PointPrimitive, Polyline } from 'cesium';

import type { FlyingState, InterceptorState, Simulation, ThreatKind, ThreatState } from '../../game';
import type { Selection } from '../../state/types';
import type { Hit } from './actions';
import { aboveHorizon, drawHeight, screenRotation, travelDirection } from './geometry';
import { COLOURS, ICON_SCALE, Pool, billboardPool, linePool, toCartesian } from './kit';
import type { Kit } from './kit';
import type { PickCandidate } from './pick';
import { TrailBuffer } from './trail';

/** Above this nothing can touch the ground, so it is not looked up. */
const GROUND_CHECK_BELOW_M = 9500;
const DROP_LINE_ABOVE_M = 500;
/** Lines are rewritten at most this often (icons move every frame), less often when there are very many. */
const LINE_INTERVAL_MS = 50;
const BUSY_LINE_INTERVAL_MS = 100;
const BUSY_COUNT = 150;
/** While the run stands still only the ground under the lines can change, as map tiles load. */
const PAUSED_LINE_INTERVAL_MS = 1000;
const THREAT_SAMPLES = 32;
const INTERCEPTOR_SAMPLES = 20;
/** Simulated seconds between trail samples, so that each trail is some kilometres long. */
const SAMPLE_S: Readonly<Record<ThreatKind | 'interceptor', number>> = {
  ballistic: 2,
  cruise: 5,
  drone: 12,
  rocket: 0.8,
  interceptor: 0.4,
};

type TrailStyle = 'seen' | 'faint' | 'interceptor';

interface Flyer {
  id: number;
  type: 'threat' | 'interceptor';
  billboard: Billboard;
  trail: Polyline;
  style: TrailStyle;
  drop: Polyline;
  buffer: TrailBuffer;
  points: Cartesian3[];
  ends: Cartesian3[];
  position: Cartesian3;
  velocity: Cartesian3;
  visible: boolean;
  alpha: number;
  stamp: number;
}

/** What the camera needs to know about a threat in the air. */
export interface Tracked {
  position: Cartesian3;
  headingDeg: number;
  kind: ThreatKind;
}

export class FlyingLayer {
  private readonly billboards: BillboardCollection;
  private readonly marks: BillboardCollection;
  private readonly debrisPoints: PointPrimitiveCollection;
  private readonly lines: PolylineCollection[];
  private readonly icons: Pool<Billboard>;
  private readonly trails: Readonly<Record<TrailStyle, Pool<Polyline>>>;
  private readonly drops: Pool<Polyline>;
  private readonly dots: Pool<PointPrimitive>;
  private readonly highlight: Billboard;
  private readonly reticle: Billboard;
  private readonly flyers = new Map<string, Flyer>();
  private readonly debris = new Map<number, { point: PointPrimitive; stamp: number }>();
  private run: Simulation | null = null;
  private stamp = 0;
  private lastLines = 0;
  /** Simulated time the lines were last drawn for. */
  private linesTime = -1;
  private selectedThreat: number | null = null;
  private reticleBase: Cartesian3 | null = null;
  private readonly screen = new Cartesian2();
  private readonly scratch = new Cartesian3();

  constructor(private readonly kit: Kit) {
    const { primitives } = kit.viewer.scene;
    const collection = (): PolylineCollection => primitives.add(new PolylineCollection()) as PolylineCollection;
    const drops = collection();
    const seen = collection();
    const faint = collection();
    const interceptor = collection();
    this.lines = [drops, seen, faint, interceptor];
    this.drops = linePool(drops, 1, Color.WHITE.withAlpha(0.45));
    this.trails = {
      seen: linePool(seen, 2.5, COLOURS.red.withAlpha(0.85)),
      faint: linePool(faint, 1.5, COLOURS.red.withAlpha(0.3)),
      interceptor: linePool(interceptor, 2, COLOURS.blue.withAlpha(0.85)),
    };
    this.debrisPoints = primitives.add(new PointPrimitiveCollection()) as PointPrimitiveCollection;
    this.marks = primitives.add(new BillboardCollection({ scene: kit.viewer.scene })) as BillboardCollection;
    this.billboards = primitives.add(new BillboardCollection()) as BillboardCollection;
    this.icons = billboardPool(this.billboards);
    this.dots = new Pool(
      () =>
        this.debrisPoints.add({
          pixelSize: 4,
          color: Color.fromCssColorString('#ffb066'),
          outlineColor: Color.BLACK,
          outlineWidth: 1,
        }),
      () => this.debrisPoints.removeAll(),
    );
    this.highlight = this.marks.add({ position: toCartesian(0, 0, 0), show: false, disableDepthTestDistance: Number.POSITIVE_INFINITY });
    this.reticle = this.marks.add({
      position: toCartesian(0, 0, 0),
      show: false,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    kit.setIcon(this.highlight, { type: 'mark', mark: 'highlight' });
    kit.setIcon(this.reticle, { type: 'mark', mark: 'reticle' });
  }

  /** Moves everything to where the run has it now, and drops what has left it. */
  update(run: Simulation | null, selection: Selection, now: number): void {
    if (run !== this.run) {
      this.clear();
      this.run = run;
    }
    this.selectedThreat = selection?.type === 'threat' ? Number(selection.id) : null;
    this.reticleBase = null;
    this.highlight.show = false;
    if (!run) {
      this.reticle.show = false;
      return;
    }
    this.stamp++;
    const moving = this.flyers.size > BUSY_COUNT ? BUSY_LINE_INTERVAL_MS : LINE_INTERVAL_MS;
    const redraw = now - this.lastLines >= (run.time === this.linesTime ? PAUSED_LINE_INTERVAL_MS : moving);
    if (redraw) {
      this.lastLines = now;
      this.linesTime = run.time;
    }
    for (const threat of run.threats) this.place(run, 'threat', threat, redraw);
    for (const interceptor of run.interceptors) this.place(run, 'interceptor', interceptor, redraw);
    for (const [key, flyer] of this.flyers) {
      if (flyer.stamp !== this.stamp) {
        this.release(flyer);
        this.flyers.delete(key);
      }
    }
    this.placeDebris(run);
    this.markTarget(run);
  }

  /** Turns the arrows along their travel and culls the far side. Call after the camera has moved. */
  orient(): void {
    const camera = this.kit.viewer.camera;
    const view = {
      position: camera.positionWC,
      direction: camera.directionWC,
      right: camera.rightWC,
      up: camera.upWC,
    };
    for (const flyer of this.flyers.values()) {
      flyer.visible = aboveHorizon(view.position, flyer.position);
      flyer.billboard.show = flyer.visible;
      if (!flyer.visible) continue;
      const rotation = screenRotation(view, flyer.position, flyer.velocity);
      if (rotation !== null && Math.abs(rotation - flyer.billboard.rotation) > 0.01) {
        flyer.billboard.rotation = rotation;
      }
    }
    if (this.highlight.show) this.highlight.show = aboveHorizon(view.position, this.highlight.position);
    this.reticle.show = this.reticleBase !== null && aboveHorizon(view.position, this.reticleBase);
  }

  tracked(threatId: number): Tracked | null {
    const flyer = this.flyers.get(`threat${threatId}`);
    const threat = this.run?.threats.find((t) => t.id === threatId);
    return flyer && threat ? { position: flyer.position, headingDeg: threat.headingDeg, kind: threat.kind } : null;
  }

  *candidates(): Generator<PickCandidate<Hit>> {
    for (const flyer of this.flyers.values()) {
      if (flyer.type !== 'threat' || !flyer.visible) continue;
      const at = SceneTransforms.worldToWindowCoordinates(this.kit.viewer.scene, flyer.position, this.screen);
      // A moving threat over a unit is the harder of the two to hit, so it wins a near tie.
      if (at) yield { item: { type: 'threat', id: flyer.id }, x: at.x, y: at.y, bias: 8 };
    }
  }

  /**
   * The clock jumped: trails are of another moment, and an id may now stand for
   * another object. Everything is taken down, to be made again by `update`.
   */
  reset(): void {
    for (const flyer of this.flyers.values()) this.release(flyer);
    this.flyers.clear();
    for (const entry of this.debris.values()) this.dots.give(entry.point);
    this.debris.clear();
    this.highlight.show = false;
    this.reticle.show = false;
    this.lastLines = 0;
  }

  clear(): void {
    this.flyers.clear();
    this.debris.clear();
    this.icons.clear();
    this.drops.clear();
    for (const pool of Object.values(this.trails)) pool.clear();
    this.dots.clear();
    this.highlight.show = false;
    this.reticle.show = false;
  }

  destroy(): void {
    const { primitives } = this.kit.viewer.scene;
    this.flyers.clear();
    this.debris.clear();
    for (const collection of [...this.lines, this.billboards, this.marks, this.debrisPoints]) {
      primitives.remove(collection);
    }
  }

  private drawn(object: FlyingState, result: Cartesian3): { height: number; ground: number | undefined } {
    const { lon, lat, h } = object.pos;
    const ground = h < GROUND_CHECK_BELOW_M ? this.kit.ground.height(lon, lat) : undefined;
    const height = drawHeight(h, ground);
    toCartesian(lon, lat, height, result);
    return { height, ground };
  }

  private create(type: Flyer['type'], id: number, kind: ThreatKind | 'interceptor', style: TrailStyle): Flyer {
    const billboard = this.icons.take();
    billboard.scaleByDistance = ICON_SCALE;
    // A pooled arrow still points where its last owner flew.
    billboard.rotation = 0;
    this.kit.setIcon(billboard, { type: 'flyer', kind });
    const trail = this.trails[style].take();
    trail.show = false;
    const drop = this.drops.take();
    drop.show = false;
    const samples = type === 'threat' ? THREAT_SAMPLES : INTERCEPTOR_SAMPLES;
    return {
      id,
      type,
      billboard,
      trail,
      style,
      drop,
      buffer: new TrailBuffer(samples, SAMPLE_S[kind]),
      points: Array.from({ length: samples + 1 }, () => new Cartesian3()),
      ends: [new Cartesian3(), new Cartesian3()],
      position: new Cartesian3(),
      velocity: new Cartesian3(),
      visible: true,
      alpha: 1,
      stamp: 0,
    };
  }

  private release(flyer: Flyer): void {
    this.icons.give(flyer.billboard);
    this.trails[flyer.style].give(flyer.trail);
    this.drops.give(flyer.drop);
  }

  private place(
    run: Simulation,
    type: Flyer['type'],
    object: ThreatState | InterceptorState,
    redraw: boolean,
  ): void {
    const threat = type === 'threat' ? (object as ThreatState) : null;
    const style: TrailStyle = threat ? (threat.seen ? 'seen' : 'faint') : 'interceptor';
    const key = `${type}${object.id}`;
    let flyer = this.flyers.get(key);
    let fresh = false;
    if (!flyer) {
      flyer = this.create(type, object.id, threat ? threat.kind : 'interceptor', style);
      this.flyers.set(key, flyer);
      fresh = true;
    } else if (flyer.style !== style) {
      this.trails[flyer.style].give(flyer.trail);
      flyer.trail = this.trails[style].take();
      flyer.trail.show = false;
      flyer.style = style;
      redraw = true;
    }
    flyer.stamp = this.stamp;
    const { height, ground } = this.drawn(object, flyer.position);
    travelDirection(object.pos.lon, object.pos.lat, object.headingDeg, object.pitchDeg, flyer.velocity);
    flyer.billboard.position = flyer.position;
    const alpha = threat && !threat.seen ? 0.55 : 1;
    if (fresh || alpha !== flyer.alpha) {
      flyer.alpha = alpha;
      flyer.billboard.color = Color.WHITE.withAlpha(alpha);
    }
    flyer.buffer.add(flyer.position, run.time);
    if (redraw || fresh) {
      if (flyer.buffer.resample(flyer.position, flyer.points)) {
        flyer.trail.positions = flyer.points;
        flyer.trail.show = true;
      } else {
        flyer.trail.show = false;
      }
      const floor = ground ?? 0;
      if (height - floor > DROP_LINE_ABOVE_M) {
        toCartesian(object.pos.lon, object.pos.lat, floor, flyer.ends[0]);
        Cartesian3.clone(flyer.position, flyer.ends[1]);
        flyer.drop.positions = flyer.ends;
        flyer.drop.show = true;
      } else {
        flyer.drop.show = false;
      }
    }
    if (threat && threat.id === this.selectedThreat) {
      this.highlight.position = flyer.position;
      this.highlight.show = true;
    }
  }

  private placeDebris(run: Simulation): void {
    for (const piece of run.debris) {
      let entry = this.debris.get(piece.id);
      if (!entry) {
        entry = { point: this.dots.take(), stamp: 0 };
        this.debris.set(piece.id, entry);
      }
      entry.stamp = this.stamp;
      this.drawn(piece, this.scratch);
      entry.point.position = this.scratch;
    }
    for (const [id, entry] of this.debris) {
      if (entry.stamp !== this.stamp) {
        this.dots.give(entry.point);
        this.debris.delete(id);
      }
    }
  }

  /** The ring on what the selected threat is flying at. */
  private markTarget(run: Simulation): void {
    if (this.selectedThreat === null) return;
    const threat = run.threats.find((t) => t.id === this.selectedThreat);
    if (!threat) return;
    const target =
      run.sites.find((s) => s.id === threat.targetId) ?? run.defences.find((d) => d.id === threat.targetId);
    if (!target) return;
    this.reticleBase = toCartesian(target.pos.lon, target.pos.lat, 0);
    // A clamped billboard is clamped afresh whenever its position is set, so set it only when it moves.
    if (!Cartesian3.equals(this.reticle.position, this.reticleBase)) this.reticle.position = this.reticleBase;
  }
}
