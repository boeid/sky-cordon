import { ImageryLayer } from 'cesium';

import { getCameraView, setCameraView } from '../scene/camera';
import { createViewer, setSceneTime } from '../scene/createViewer';
import { createDetailImagery } from '../scene/detailImagery';
import { startDrawing } from '../scene/drawLoop';
import { createHillshadeLayer } from '../scene/hillshade';
import { startHudFeed } from '../scene/hudFeed';
import { brightenWithHeight, createBaseImagery, createPolarCapLayers, createTheaterLayer } from '../scene/imagery';
import { createTerrain } from '../scene/terrainProvider';
import { whenTilesLoaded } from '../scene/tilesLoaded';
import { creditList, detailPreference } from '../terrain/detailImagery';
import { loadTheaters } from '../terrain/theaters';
import { attributions, theaters as theaterList } from '../terrain/worldData';
import { mountDebugHud } from '../ui/DebugHud';
import { describeError, showFatalError } from '../ui/fatalError';
import { installInputGuards } from './inputGuards';
import { parseParams, type Quality } from './params';
import { QUALITY_PRESETS } from './quality';
import type { ActiveSources, SkyTestHook } from './testHook';

export function requireElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`index.html is missing the #${id} element`);
  }
  return element;
}

/**
 * Boots the app: viewer first (synchronously, so the globe and sky appear at
 * once), then base imagery and terrain. Publishes the test hook as `window.__sky`.
 * `preferredQuality` and `onlineImagery` (the player's settings) apply unless
 * the URL asks for something else.
 * Throws if the viewer cannot be created (for example when WebGL is unavailable).
 */
export function startApp(preferredQuality: Quality = 'medium', onlineImagery = true): SkyTestHook {
  const params = parseParams(window.location.search);
  const qualityName = params.quality ?? preferredQuality;
  const quality = QUALITY_PRESETS[qualityName];

  installInputGuards();

  const viewer = createViewer(requireElement('globe'), quality);
  const { scene, camera } = viewer;
  setSceneTime(viewer, params.time);
  setCameraView(camera, params.camera);
  const drawing = startDrawing(viewer);

  // A render error stops the drawing; make that visible instead of leaving a frozen picture.
  scene.renderError.addEventListener((_scene: unknown, error: unknown) => {
    console.error('Rendering stopped:', error);
    showFatalError('Rendering stopped', describeError(error));
  });

  const sources: ActiveSources = { imagery: 'pending', terrain: 'pending', quality: qualityName };

  // The credits of the bundled data are known once it has loaded; the streamed imagery's comes and goes.
  let bundledCredits: readonly string[] = [];
  let detailCredit = false;
  const publishCredits = (): void => {
    attributions.value = creditList(bundledCredits, detailCredit);
  };
  const detail = createDetailImagery(viewer, (inUse) => {
    detailCredit = inUse;
    publishCredits();
  });
  const wantsDetail = detailPreference(params.detail);
  const setOnlineImagery = (setting: boolean): void => detail.setWanted(wantsDetail(setting));
  setOnlineImagery(onlineImagery);

  const ready = (async (): Promise<void> => {
    const theatersLoading = loadTheaters();

    // Imagery, bottom to top: base map, polar caps, theaters. The base goes up first, without waiting for the rest.
    const imageryReady = (async () => {
      const [imagery, caps] = await Promise.all([createBaseImagery(), createPolarCapLayers()]);
      const lower = [new ImageryLayer(imagery.provider), ...caps];
      lower.forEach((layer, index) => viewer.imageryLayers.add(layer, index));
      brightenWithHeight(viewer, lower);
      const theaters = await theatersLoading;
      const upper = await Promise.all(theaters.map((theater) => createTheaterLayer(theater, imagery.meta)));
      upper.forEach((layer, index) => viewer.imageryLayers.add(layer, lower.length + index));
      return { ...imagery, lowerCount: lower.length, demoAreas: upper };
    })();
    const terrainReady = (async () => {
      const terrain = await createTerrain(params.terrain, { theaters: await theatersLoading });
      viewer.terrainProvider = terrain.provider;
      return terrain;
    })();
    const shadeReady = Promise.all([imageryReady, terrainReady]).then(([{ lowerCount }, { pyramid }]) => {
      // Above the blurry base map, under the theaters, whose pictures have shadows of their own.
      if (!pyramid) return undefined;
      const shading = createHillshadeLayer(pyramid);
      viewer.imageryLayers.add(shading, lowerCount);
      return shading;
    });
    const [imagery, terrain, theaters, shading] = await Promise.all([imageryReady, terrainReady, theatersLoading, shadeReady]);

    theaterList.value = theaters.map(({ id, name, bbox, center, suggestedCamera, attribution }) => ({
      id,
      name,
      bbox,
      center,
      suggestedCamera,
      attribution,
    }));
    bundledCredits = [imagery.attribution, ...theaters.map((theater) => theater.attribution), ...terrain.attributions];
    publishCredits();
    detail.attach(imagery.demoAreas, shading);
    sources.imagery = imagery.source;
    sources.terrain = terrain.mode;
    scene.requestRender();
  })();

  const hook: SkyTestHook = {
    ready,
    viewer,
    drawing,
    setCamera: (view) => {
      setCameraView(camera, { ...getCameraView(camera), ...view });
      scene.requestRender();
    },
    whenTilesLoaded: (timeoutMs) => whenTilesLoaded(scene, timeoutMs),
    sources,
    setOnlineImagery,
    detailState: () => detail.state(),
  };
  window.__sky = hook;

  if (params.hud) {
    mountDebugHud(requireElement('ui'));
    startHudFeed(viewer, () => `terrain ${sources.terrain} \u00b7 imagery ${sources.imagery} \u00b7 ${sources.quality}`);
  }

  ready.catch((error: unknown) => {
    console.error('Start-up failed:', error);
    showFatalError('Could not start', describeError(error));
  });

  return hook;
}
