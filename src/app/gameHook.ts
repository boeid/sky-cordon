/**
 * The game part of the test hook, `window.__sky.game`, for automated tests:
 *
 *   await window.__sky.ready;
 *   await window.__sky.game.quickStart(10, 46.5, 'medium', 1);
 *   await window.__sky.game.start();
 *   window.__sky.game.advance(600);
 *   window.__sky.game.report();   // null until the run has finished
 *
 * Install it after `startApp()`, which creates `window.__sky`.
 */
import type { Difficulty, Report, SimEvent } from '../game';
import type { Store } from '../state';
import type { SkyTestHook } from './testHook';

export interface GameHook {
  store: Store;
  /** Builds a game around the point. Rejects when that was not possible. Give a seed to repeat it. */
  quickStart(lon: number, lat: number, difficulty: Difficulty, seed?: number): Promise<void>;
  /** Starts the run. Rejects, with the player's notice as the message, when it cannot start. */
  start(): Promise<void>;
  /** Advances the run directly by simulated seconds, whatever the time scale. Returns the events. */
  advance(simSeconds: number): SimEvent[];
  report(): Report | null;
}

declare module './testHook' {
  interface SkyTestHook {
    game?: GameHook;
  }
}

export function installGameHook(store: Store): GameHook {
  const failed = (what: string): Error => new Error(`${what}: ${store.notice.peek()?.text ?? 'cancelled'}`);
  const game: GameHook = {
    store,
    async quickStart(lon, lat, difficulty, seed) {
      if (!(await store.quickStart({ lon, lat }, difficulty, seed))) throw failed('quickStart failed');
    },
    async start() {
      if (!(await store.startRun())) throw failed('start failed');
    },
    advance: (simSeconds) => store.advance(simSeconds),
    report: () => store.report.peek(),
  };
  window.__sky ??= {} as SkyTestHook;
  window.__sky.game = game;
  return game;
}
