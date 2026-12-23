import { render } from 'preact';

import { hudState } from './hudState';

function formatHeight(metres: number): string {
  const abs = Math.abs(metres);
  if (abs >= 100_000) {
    return `${(metres / 1000).toFixed(0)} km`;
  }
  if (abs >= 1000) {
    return `${(metres / 1000).toFixed(2)} km`;
  }
  return `${metres.toFixed(0)} m`;
}

function formatAngle(degrees: number, positive: string, negative: string): string {
  return `${Math.abs(degrees).toFixed(4)}\u00b0${degrees >= 0 ? positive : negative}`;
}

/** Tiny developer overlay: frame rate, camera position and tile loading state. Hidden with ?hud=off. */
export function DebugHud() {
  const state = hudState.value;
  return (
    <div class="debug-hud" data-testid="debug-hud">
      <div>
        <b>{state.fps.toFixed(1)}</b> fps
      </div>
      <div>
        {formatAngle(state.lat, 'N', 'S')} {formatAngle(state.lon, 'E', 'W')}
      </div>
      <div>alt {formatHeight(state.height)}</div>
      <div class={state.tilesLoaded ? 'debug-hud-ok' : 'debug-hud-busy'}>
        {state.tilesLoaded ? 'tiles loaded' : `tiles loading (${state.tilesPending})`}
      </div>
      <div class="debug-hud-dim">{state.status}</div>
    </div>
  );
}

export function mountDebugHud(parent: HTMLElement): void {
  const host = document.createElement('div');
  host.className = 'debug-hud-host';
  parent.appendChild(host);
  render(<DebugHud />, host);
}
