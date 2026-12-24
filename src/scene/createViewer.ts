import { Color, Credit, CreditDisplay, JulianDate, Math as CesiumMath, ScreenSpaceEventType, Viewer } from 'cesium';

import { resolutionScaleFor, screenSpaceErrorFor, type QualityPreset } from '../app/quality';

/** Globe colour where no imagery has been drawn yet. */
const GLOBE_BASE_COLOR = '#0b1626';

/**
 * Creates the full-screen Cesium viewer with every stock widget switched off
 * and phone-friendly rendering defaults.
 *
 * No imagery or terrain is attached here (and nothing is requested from the
 * network): the caller adds a base layer and a terrain provider.
 * Throws if WebGL cannot be initialised.
 */
export function createViewer(container: HTMLElement, quality: Readonly<QualityPreset>): Viewer {
  // The app uses no Cesium ion service, so it shows no ion logo. Data credits of the layers are unaffected.
  // Must be set before the viewer (and with it the credit display) is created.
  CreditDisplay.cesiumCredit = new Credit('', false);

  const viewer = new Viewer(container, {
    // Stock widgets: all off. The game draws its own UI in the HTML overlay.
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    vrButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    navigationHelpButton: false,
    navigationInstructionsInitiallyVisible: false,
    projectionPicker: false,

    // `false` stops Cesium from creating its default base layer, which would call the Cesium ion service.
    baseLayer: false,

    scene3DOnly: true,
    shouldAnimate: false,
    shadows: false,
    orderIndependentTranslucency: false,
    // Cesium would draw as often as the screen shows a picture: see drawLoop.ts.
    useDefaultRenderLoop: false,
    requestRenderMode: false,
    msaaSamples: quality.msaaSamples,
    // We size the drawing buffer ourselves, see applyQuality().
    useBrowserRecommendedResolution: false,
    // Errors are reported by the app (see main.ts) instead of Cesium's HTML panel, which links to external sites.
    showRenderLoopErrors: false,
    contextOptions: {
      allowTextureFilterAnisotropic: quality.anisotropicFiltering,
      webgl: {
        alpha: false,
        antialias: false,
        // Not 'high-performance': keeping a phone's graphics chip at full speed is what heats it.
        powerPreference: 'default',
        preserveDrawingBuffer: false,
      },
    },
  });

  const { scene } = viewer;
  const { globe } = scene;

  scene.backgroundColor = Color.BLACK;
  scene.highDynamicRange = false;
  scene.fog.enabled = true;
  if (scene.skyAtmosphere) {
    scene.skyAtmosphere.show = true;
  }

  globe.baseColor = Color.fromCssColorString(GLOBE_BASE_COLOR);
  // The haze over the ground; the game leaves it out while it would not show, see unseenSky.ts.
  globe.showGroundAtmosphere = true;
  // Lighting is off by default: the globe is evenly lit whatever the scene time is.
  globe.enableLighting = false;
  // Units and effects must be hidden by mountains, not drawn through them.
  globe.depthTestAgainstTerrain = true;

  const controller = scene.screenSpaceCameraController;
  controller.enableCollisionDetection = true;
  controller.minimumZoomDistance = 50;
  controller.maximumZoomDistance = 60_000_000;

  // The stock viewer selects and tracks entities on click / double click. The game handles picking itself.
  viewer.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_CLICK);
  viewer.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

  applyQuality(viewer, quality);
  return viewer;
}

/** The preset each viewer draws with: the level of detail follows the camera, frame by frame. */
const presetInUse = new WeakMap<Viewer, Readonly<QualityPreset>>();

/** Sharpest looking down at the map, coarser towards the horizon (see screenSpaceErrorFor). */
function followCamera(viewer: Viewer): void {
  const preset = presetInUse.get(viewer);
  if (!preset) return;
  viewer.scene.globe.maximumScreenSpaceError = screenSpaceErrorFor(preset, CesiumMath.toDegrees(viewer.camera.pitch));
}

/** Applies the parts of a quality preset that can change at run time. */
export function applyQuality(viewer: Viewer, quality: Readonly<QualityPreset>): void {
  const { scene } = viewer;
  viewer.useBrowserRecommendedResolution = false;
  viewer.resolutionScale = resolutionScaleFor(quality, window.devicePixelRatio);
  scene.msaaSamples = quality.msaaSamples;
  scene.postProcessStages.fxaa.enabled = quality.fxaa;
  scene.sunBloom = quality.sunBloom;
  if (!presetInUse.has(viewer)) scene.preRender.addEventListener(() => followCamera(viewer));
  presetInUse.set(viewer, quality);
  followCamera(viewer);
  scene.globe.tileCacheSize = quality.tileCacheSize;
}

/**
 * Sets the scene clock, which positions the sun, moon and stars.
 * @param time An ISO 8601 instant, or "now".
 */
export function setSceneTime(viewer: Viewer, time: string): void {
  const julian = time === 'now' ? JulianDate.now() : JulianDate.fromIso8601(time);
  viewer.clock.shouldAnimate = false;
  viewer.clock.currentTime = julian;
}
