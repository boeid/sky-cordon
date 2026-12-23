/** Small Cesium helpers shared by the layers of the game scene. */
import { Cartesian3, Cartographic, Color, Ellipsoid, Material, Math as CesiumMath, NearFarScalar } from 'cesium';
import type { Billboard, BillboardCollection, Polyline, PolylineCollection, Viewer } from 'cesium';

import { GroundSampler } from './groundSampler';
import { IconCache } from './iconKeys';
import type { IconId } from './iconKeys';
import { BLUE, RED, makeIcon } from './icons';

export const COLOURS = {
  blue: Color.fromCssColorString(BLUE),
  red: Color.fromCssColorString(RED),
  white: Color.WHITE,
  gunfire: Color.fromCssColorString('#ffe27a'),
  coverage: Color.fromCssColorString('#5dffc4'),
  ring: Color.fromCssColorString('#ffb35c'),
  /** The name of the fan that is not on. */
  otherFan: Color.fromCssColorString('#bcd6f0'),
} as const;

/** Icons stay readable close up and do not swamp the map from far away. */
export const ICON_SCALE = new NearFarScalar(1.0e5, 1, 8.0e6, 0.65);

export interface Kit {
  readonly viewer: Viewer;
  readonly icons: IconCache<HTMLCanvasElement>;
  readonly ground: GroundSampler;
  /** Gives a billboard its picture and size, if it has not got them already. */
  setIcon(billboard: Billboard, id: IconId): void;
}

export function createKit(viewer: Viewer): Kit {
  const icons = new IconCache(makeIcon);
  const place = new Cartographic();
  const ground = new GroundSampler(
    (lon, lat) => {
      place.longitude = CesiumMath.toRadians(lon);
      place.latitude = CesiumMath.toRadians(lat);
      place.height = 0;
      return viewer.scene.globe.getHeight(place);
    },
    () => performance.now(),
  );
  const current = new WeakMap<Billboard, string>();
  return {
    viewer,
    icons,
    ground,
    setIcon(billboard, id) {
      const { key, image, size } = icons.get(id);
      if (current.get(billboard) === key) return;
      current.set(billboard, key);
      billboard.setImage(key, image);
      billboard.width = size;
      billboard.height = size;
    },
  };
}

export function toCartesian(lon: number, lat: number, h: number, result?: Cartesian3): Cartesian3 {
  return Cartesian3.fromDegrees(lon, lat, h, Ellipsoid.WGS84, result);
}

/**
 * Hidden things are kept and used again: taking one out of a Cesium collection
 * makes it rebuild all its buffers. The pool never exceeds the most that were in
 * use at one time, and `clear` frees it.
 */
export class Pool<T extends { show: boolean }> {
  private free: T[] = [];

  constructor(
    private readonly create: () => T,
    private readonly removeAll: () => void,
  ) {}

  take(): T {
    const item = this.free.pop() ?? this.create();
    item.show = true;
    return item;
  }

  give(item: T): void {
    item.show = false;
    this.free.push(item);
  }

  clear(): void {
    this.free = [];
    this.removeAll();
  }
}

export function billboardPool(collection: BillboardCollection): Pool<Billboard> {
  return new Pool(
    () => collection.add({ position: toCartesian(0, 0, 0), disableDepthTestDistance: Number.POSITIVE_INFINITY }),
    () => collection.removeAll(),
  );
}

/**
 * Lines of one look. Keep one collection per look: it is then one draw call.
 * Each line needs a material of its own, because removing a line destroys it.
 */
export function linePool(collection: PolylineCollection, width: number, colour: Color): Pool<Polyline> {
  return new Pool(
    () => collection.add({ width, material: Material.fromType('Color', { color: colour }) }),
    () => collection.removeAll(),
  );
}
