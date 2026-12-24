import { Cartesian2, Cartesian3, Ellipsoid, IntersectionTests, Ray, type SkyBox, type Viewer } from 'cesium';

/** A little inside the real globe, for land below sea level at the horizon. */
const SOLID = Ellipsoid.fromCartesian3(Cartesian3.subtract(Ellipsoid.WGS84.radii, new Cartesian3(2000, 2000, 2000), new Cartesian3()));

/**
 * Whether no sky can be in view: the globe is behind all four corners. Its outline is
 * convex, so it is then behind everything between them too.
 */
export function globeFillsView(pickRay: (at: Cartesian2) => Ray | undefined, width: number, height: number): boolean {
  return [0, width].every((x) =>
    [0, height].every((y) => {
      const ray = pickRay(new Cartesian2(x, y));
      return ray !== undefined && IntersectionTests.rayEllipsoid(ray, SOLID) !== undefined;
    }),
  );
}

/**
 * Whether the pictures of the stars are there. Cesium asks for them only while the stars are
 * shown, and stops drawing for good when one cannot be had: put off until the player first looks
 * up, that would end a game whose connection has gone. Not in Cesium's type declarations.
 */
function starsLoaded(stars: SkyBox): boolean {
  return (stars as SkyBox & { _panorama?: { _cubeMap?: unknown } })._panorama?._cubeMap !== undefined;
}

/**
 * Leaves out the sky while the globe hides all of it, which looks the same. Cesium draws it
 * regardless, and the glow of the air alone is 65,000 corners with a long sum at each: more
 * work than the rest of the picture. Call it after whatever moves the camera at the start of
 * a frame, or the sky comes a frame late.
 */
export function skipUnseenSky(viewer: Viewer): void {
  const { scene, camera } = viewer;
  scene.preRender.addEventListener(() => {
    const show = !globeFillsView((at) => camera.getPickRay(at), scene.canvas.clientWidth, scene.canvas.clientHeight);
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = show;
    if (scene.skyBox) scene.skyBox.show = show || !starsLoaded(scene.skyBox);
  });
}

/** Farther than the camera ever is. */
const NEVER_M = 1e12;

/**
 * Leaves out the haze over the ground where none of it shows. Cesium only mixes it in from
 * `lightingFadeOutDistance` on, some 3600 km up, but works it out for the whole map all the
 * same: a quarter of a picture's cost, looking down from game heights. From there on it would
 * do so for every pixel; for every corner of the map's mesh looks the same and costs far less.
 */
export function skipUnseenHaze(viewer: Viewer): void {
  const { scene, camera } = viewer;
  const { globe } = scene;
  // The globe has no night side (`enableLighting` is off), so this chooses between pixels and corners, and nothing else.
  globe.nightFadeOutDistance = NEVER_M;
  scene.preRender.addEventListener(() => {
    globe.showGroundAtmosphere = Cartesian3.magnitude(camera.positionWC) > globe.lightingFadeOutDistance;
  });
}
