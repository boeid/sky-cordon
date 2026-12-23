/**
 * Works around a deadlock in CesiumJS (seen in 1.148). Where the terrain has no
 * data of its own, the globe upsamples the parent tile, and it asks the parent's
 * `canUpsample` whether that is possible yet or the parent has to be pushed on
 * first. `HeightmapTerrainData` can only upsample once its mesh exists, but does
 * not say so (`QuantizedMeshTerrainData` does): a parent that has its heights but
 * no mesh counts as ready, is never given a mesh, and the tile below waits for
 * ever, without its detail and with `tilesLoaded` stuck at false.
 */
import { HeightmapTerrainData } from 'cesium';

export function fixHeightmapUpsampling(): void {
  const { prototype } = HeightmapTerrainData;
  if ('canUpsample' in prototype) return;
  Object.defineProperty(prototype, 'canUpsample', {
    configurable: true,
    get(this: { _mesh?: unknown }): boolean {
      return this._mesh !== undefined;
    },
  });
}
