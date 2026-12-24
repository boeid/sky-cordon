// Keep this import first: it sets window.CESIUM_BASE_URL before any Cesium module runs.
import './app/cesiumBase';

import 'cesium/Build/Cesium/Widgets/widgets.css';
import './styles/app.css';

import { keptStorage } from './app/keptStorage';
import { safeStorage } from './app/safeStorage';
import { requireElement, startApp } from './app/startApp';
import { startGame } from './app/startGame';
import { createStore } from './state';
import { loadHeightField } from './terrain/heightField';
import { describeError, showFatalError } from './ui/fatalError';

try {
  const store = createStore({ loadHeightField, storage: await keptStorage(safeStorage()) });
  const { quality, onlineImagery } = store.settings.peek();
  startGame(startApp(quality, onlineImagery), store, requireElement('ui'));
} catch (error) {
  // Typically: WebGL is unavailable or the GPU is blocked.
  showFatalError('Could not start the 3D view', describeError(error));
  throw error;
}
