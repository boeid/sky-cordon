import { GeographicTilingScheme, HeightmapTerrainData } from 'cesium';
import { expect, it } from 'vitest';

import { fixHeightmapUpsampling } from '../src/scene/heightmapUpsampling';

interface Internals {
  canUpsample?: boolean;
  _createMeshSync(options: object): unknown;
}

it('height data says that it can only be upsampled once it has a mesh', () => {
  const heights = () =>
    new HeightmapTerrainData({ buffer: new Float32Array(25), width: 5, height: 5 }) as unknown as Internals;
  // If this fails, CesiumJS has fixed it itself and the workaround can go.
  expect(heights().canUpsample).toBeUndefined();

  fixHeightmapUpsampling();
  fixHeightmapUpsampling();
  const data = heights();
  expect(data.canUpsample).toBe(false);
  data._createMeshSync({ tilingScheme: new GeographicTilingScheme(), x: 0, y: 0, level: 3 });
  expect(data.canUpsample).toBe(true);
});
