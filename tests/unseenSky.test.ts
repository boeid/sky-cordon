import { Cartesian2, Cartesian3, Event, Globe, Math as CesiumMath, PerspectiveFrustum, Ray, SkyBox, type Viewer } from 'cesium';
import { describe, expect, it } from 'vitest';

import { globeFillsView, skipUnseenHaze, skipUnseenSky } from '../src/scene/unseenSky';

const WIDTH = 915;
const HEIGHT = 412;

/** A camera above 0 N 0 E looking down by `pitch` degrees, with Cesium's usual 60 degree view. */
function fills(height: number, pitch: number): boolean {
  const down = CesiumMath.toRadians(-pitch);
  const direction = new Cartesian3(-Math.sin(down), 0, Math.cos(down));
  const up = new Cartesian3(Math.cos(down), 0, Math.sin(down));
  const right = Cartesian3.cross(direction, up, new Cartesian3());
  const position = new Cartesian3(6_378_137 + height, 0, 0);
  const frustum = new PerspectiveFrustum({ fov: Math.PI / 3, aspectRatio: WIDTH / HEIGHT });
  const tanY = Math.tan((frustum.fovy as number) / 2);
  const ray = (at: Cartesian2): Ray => {
    const x = ((2 * at.x) / WIDTH - 1) * tanY * (WIDTH / HEIGHT);
    const y = (1 - (2 * at.y) / HEIGHT) * tanY;
    const towards = Cartesian3.clone(direction);
    Cartesian3.add(towards, Cartesian3.multiplyByScalar(right, x, new Cartesian3()), towards);
    Cartesian3.add(towards, Cartesian3.multiplyByScalar(up, y, new Cartesian3()), towards);
    return new Ray(position, Cartesian3.normalize(towards, towards));
  };
  return globeFillsView(ray, WIDTH, HEIGHT);
}

describe('sky that cannot be seen', () => {
  it('is recognised when looking down from game heights', () => {
    expect(fills(60_000, -60)).toBe(true);
    expect(fills(60_000, -90)).toBe(true);
    expect(fills(700_000, -90)).toBe(true);
  });

  it('is never taken for hidden when any of it shows', () => {
    // Along the ground, the whole globe, and only the upper corners just over the horizon.
    expect(fills(5000, -10)).toBe(false);
    expect(fills(15_000_000, -90)).toBe(false);
    const horizon = CesiumMath.toDegrees(Math.acos(6_378_137 / (6_378_137 + 60_000)));
    const halfHeight = 14.6;
    expect(fills(60_000, -(horizon + halfHeight - 1))).toBe(false);
    expect(fills(60_000, -(horizon + halfHeight + 6))).toBe(true);
  });

  it('leaves the stars out only once their pictures are there: Cesium asks for them while they are shown', () => {
    const face = 'stars.jpg';
    const sources = { positiveX: face, negativeX: face, positiveY: face, negativeY: face, positiveZ: face, negativeZ: face };
    const skyBox = new SkyBox({ sources });
    const scene = { preRender: new Event(), canvas: { clientWidth: WIDTH, clientHeight: HEIGHT }, skyBox, skyAtmosphere: { show: true } };
    const straightDown = new Ray(new Cartesian3(6_438_137, 0, 0), new Cartesian3(-1, 0, 0));
    skipUnseenSky({ scene, camera: { getPickRay: () => straightDown } } as unknown as Viewer);
    scene.preRender.raiseEvent();
    expect(scene.skyAtmosphere.show).toBe(false);
    expect(skyBox.show).toBe(true);
    (skyBox as unknown as { _panorama: { _cubeMap: unknown } })._panorama._cubeMap = {};
    scene.preRender.raiseEvent();
    expect(skyBox.show).toBe(false);
  });
});

describe('haze over the ground', () => {
  it('is left out below the height at which Cesium starts to show it, and only there', () => {
    const camera = { positionWC: new Cartesian3() };
    const scene = { preRender: new Event(), globe: new Globe() };
    skipUnseenHaze({ scene, camera } as unknown as Viewer);
    const shownAt = (heightKm: number): boolean => {
      camera.positionWC.x = 6_378_137 + heightKm * 1000;
      scene.preRender.raiseEvent();
      return scene.globe.showGroundAtmosphere;
    };
    expect([1, 700, 3500].map(shownAt)).toEqual([false, false, false]);
    expect([3700, 20_000, 60_000].map(shownAt)).toEqual([true, true, true]);
    expect(shownAt(300)).toBe(false);
  });
});
