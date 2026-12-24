/** Puts the game on the running globe: rules and state, the 3D scene, the overlay UI and the loop. */
import { effect } from '@preact/signals';

import { applyQuality } from '../scene/createViewer';
import { attachGameScene } from '../scene/game';
import { enclosingCircle } from '../scene/game/geometry';
import { pickGround } from '../scene/game/input';
import { skipUnseenHaze, skipUnseenSky } from '../scene/unseenSky';
import { createGameClock } from '../state';
import type { Store } from '../state';
import { boundsAround } from '../state/terrain';
import { loadHeightField } from '../terrain/heightField';
import { attributions, theaters } from '../terrain/worldData';
import { loadPlaces, mountGameUi } from '../ui';
import { viewCenterFromApp } from '../ui/viewCenter';
import { installGameHook } from './gameHook';
import { saysWhere } from './params';
import { QUALITY_PRESETS } from './quality';
import type { SkyTestHook } from './testHook';

/** Call right after `startApp()`; it does not wait for imagery or terrain. */
export function startGame(app: SkyTestHook, store: Store, ui: HTMLElement): void {
  const { viewer, drawing } = app;
  attachGameScene(viewer, store);
  // A kept plan is brought into view, as after loading one, unless the address says where to look.
  const { sites, defences, launchers } = store.scenario.peek();
  const circle = enclosingCircle([...sites, ...defences, ...launchers].map((u) => u.pos));
  if (circle && !saysWhere(window.location.search)) {
    // The globe has no heights yet: take the one to aim at from the bundled terrain.
    const { lon, lat } = circle.center;
    const { camera } = viewer;
    const from = camera.position.clone();
    // A few tiles: near a pole the box goes all round the earth.
    void loadHeightField(boundsAround([circle.center], 1000), { remote: null, maxTiles: 4 })
      .then((ground) => ground.heightAt(lon, lat), () => 0)
      .then((groundM) => {
        // Unless the player has already gone somewhere else.
        const waits = store.cameraCommand.peek() === null && store.cameraMode.peek() === 'free';
        if (waits && camera.position.equals(from)) store.fitScenario(groundM);
      });
  }
  // After the scene, which moves the camera in the follow and unit views.
  skipUnseenSky(viewer);
  skipUnseenHaze(viewer);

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

  // A picture costs far more than a step of the run, so 30 a second do, unless the player asked for the best.
  effect(() => {
    const plays = store.phase.value === 'run' && (store.timeScale.value > 0 || store.skipping.value);
    drawing.rhythm.playing = !plays ? 0 : store.settings.value.quality === 'high' ? 60 : 30;
    drawing.steered = store.cameraMode.value === 'unitView';
    drawing.rhythm.changed();
  });
  drawing.setClient(createGameClock(store));
  installGameHook(store);
}
