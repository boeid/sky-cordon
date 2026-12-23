/** Puts the game on the running globe: rules and state, the 3D scene, the overlay UI and the loop. */
import { effect } from '@preact/signals';

import { applyQuality } from '../scene/createViewer';
import { attachGameScene } from '../scene/game';
import { pickGround } from '../scene/game/input';
import { startGameLoop } from '../state';
import type { Store } from '../state';
import { attributions, theaters } from '../terrain/worldData';
import { loadPlaces, mountGameUi } from '../ui';
import { viewCenterFromApp } from '../ui/viewCenter';
import { installGameHook } from './gameHook';
import { QUALITY_PRESETS } from './quality';
import type { SkyTestHook } from './testHook';

/** Call right after `startApp()`; it does not wait for imagery or terrain. */
export function startGame(app: SkyTestHook, store: Store, ui: HTMLElement): void {
  const { viewer } = app;
  attachGameScene(viewer, store);

  // The theaters and credits are known a little later than the first frame; the UI follows.
  effect(() => {
    mountGameUi(ui, store, {
      theaters: theaters.value,
      attributions: attributions.value,
      places: () => loadPlaces(),
      viewCenter: () => {
        const { clientWidth, clientHeight } = viewer.scene.canvas;
        return pickGround(viewer, clientWidth / 2, clientHeight / 2) ?? viewCenterFromApp();
      },
    });
  });

  // The viewer already has its starting quality (which a URL parameter may have set); only follow changes.
  let quality = store.settings.peek().quality;
  store.settings.subscribe((settings) => {
    app.setOnlineImagery(settings.onlineImagery);
    if (settings.quality === quality) return;
    quality = settings.quality;
    applyQuality(viewer, QUALITY_PRESETS[quality]);
    app.sources.quality = quality;
  });

  // The Android shell sends this when the app leaves the screen: hold the run so nothing is missed.
  window.addEventListener('skypause', () => {
    if (store.phase.peek() === 'run') store.setTimeScale(0);
  });

  startGameLoop(store);
  installGameHook(store);
}
