/** The shapes of the game store that the scene and the UI code against. No DOM, no Cesium. */
import type {
  Catalog,
  CatalogField,
  CatalogGroup,
  DefenceKind,
  DefenceMode,
  Difficulty,
  FanNumber,
  HeightField,
  LonLat,
  Report,
  Scenario,
  SimEvent,
  Simulation,
  SiteKind,
  StandPlaces,
  StrikeOrder,
  ThreatKind,
} from '../game';
import type { ReadonlySignal, Signal } from '@preact/signals';

/**
 * A lon/lat box in degrees. `west` and `east` are in [-180, 180]; `west > east`
 * means the box crosses the antimeridian.
 */
export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  /** True when what is stored is gone once the app closes. */
  readonly temporary?: boolean;
}

export interface StoreDeps {
  loadHeightField: (bounds: Bounds) => Promise<HeightField>;
  storage: StorageLike;
  /** Wall clock in milliseconds, for the time budget of `tick`. Default `performance.now`. */
  now?: () => number;
  /** A number in [0, 1), for new scenario seeds. Default `Math.random`. */
  random?: () => number;
}

export type Phase = 'plan' | 'run' | 'report';
export type UnitGroup = CatalogGroup;
export type UnitKind = SiteKind | DefenceKind | ThreatKind;

export type Tool =
  | { type: 'none' }
  | { type: 'place'; group: UnitGroup; kind: UnitKind }
  | { type: 'move'; id: string }
  | { type: 'pickTarget'; launcherId: string }
  /** The next tap on the map points this defence's sensor fan there (`setFacing`). */
  | { type: 'face'; id: string };

/** `id` is a string for placed units and a number for what flies: threats and interceptors. */
export type Selection = { type: UnitGroup | 'threat' | 'interceptor'; id: string | number } | null;

/** Whether what is selected is in the air: only a run has such things, and they come and go. */
export function isFlying(selection: Selection): boolean {
  return selection?.type === 'threat' || selection?.type === 'interceptor';
}

export type CameraMode = 'free' | 'follow' | 'topDown' | 'unitView';

export type CameraRequest = { type: 'flyTo'; lon: number; lat: number; height: number } | { type: 'fitScenario'; groundM?: number };
/** `seq` goes up with every request, so a repeat of the same request is noticed. */
export type CameraCommand = (CameraRequest & { seq: number }) | null;

export const TIME_SCALES = [0, 1, 4, 16, 60, 240] as const;
export type TimeScale = (typeof TIME_SCALES)[number];

export interface Coverage {
  defenceId: string;
  /** Height of the imagined target above the ground, metres. */
  heightM: number;
  outline: LonLat[];
}

export type Notice = { text: string; seq: number } | null;

export interface Settings {
  quality: 'low' | 'medium' | 'high';
  sound: boolean;
  labels: boolean;
  ranges: 'selected' | 'all';
  /** Streamed sharp imagery when the device is online. */
  onlineImagery: boolean;
  /** The kinds of weapon that generated attacks use. Never empty. */
  enemy: readonly ThreatKind[];
  /**
   * The page about the selection, and the units to place: open, or made small by the player.
   * Only the player's own taps on a panel change them.
   */
  inspectorOpen: boolean;
  paletteOpen: boolean;
  /** The first steps were read or skipped. */
  coachDone: boolean;
}

export interface PlanCounts {
  sites: number;
  defences: number;
  launchers: number;
}

export type OrderPatch = {
  [K in keyof Omit<StrikeOrder, 'id'>]?: StrikeOrder[K] | undefined;
};

export interface Store {
  // ------------------------------------------------------------ signals
  readonly phase: Signal<Phase>;
  /** Replaced, never changed in place, on every edit. Has no `catalog` of its own: see `catalog`. */
  readonly scenario: Signal<Scenario>;
  readonly catalog: Signal<Catalog>;
  readonly tool: Signal<Tool>;
  readonly selection: Signal<Selection>;
  readonly cameraMode: Signal<CameraMode>;
  readonly cameraCommand: Signal<CameraCommand>;
  readonly timeScale: Signal<TimeScale>;
  /** Changed in place by the run; subscribe to `frame` to follow it. Null while planning. */
  readonly sim: Signal<Simulation | null>;
  /** Goes up every time the simulation advanced or was changed. */
  readonly frame: Signal<number>;
  /** The most recent 60 events, oldest first. */
  readonly events: Signal<readonly SimEvent[]>;
  readonly report: Signal<Report | null>;
  readonly coverage: Signal<Coverage | null>;
  readonly busy: Signal<string | null>;
  readonly notice: Signal<Notice>;
  readonly settings: Signal<Settings>;
  readonly savedNames: Signal<string[]>;
  /** Furthest simulated time this run has reached, seconds: the right end of the timeline. 0 when there is no run. */
  readonly reached: Signal<number>;
  /** Goes up by one each time seek or rewind moved the run's clock, so time may have gone backwards. */
  readonly jumped: Signal<number>;
  /** True while skipToAction is working. */
  readonly skipping: Signal<boolean>;
  /**
   * Where the launchers of the plan's missile batteries stand; a run takes them over. A battery is
   * missing here until the heights around it have been loaded.
   */
  readonly stands: ReadonlySignal<StandPlaces>;

  // ------------------------------------------------------------ planning
  /** Returns the new unit's id and selects it, or null when refused. */
  place(group: UnitGroup, kind: UnitKind, pos: LonLat): string | null;
  moveUnit(id: string, pos: LonLat): boolean;
  /**
   * Points a defence's fan at the compass bearing `facingDeg` (brought into 0..360): the fan
   * that is chosen, see `setFan`. The other one stays as it is. Only while planning
   * (otherwise a notice). Redraws the unit's coverage if it is shown.
   */
  setFacing(id: string, facingDeg: number): boolean;
  /**
   * Chooses the fan a defence looks with. While planning at once: it is the one `setFacing`
   * points and the one that is on when the run starts. During a run it starts the switch,
   * which takes the catalogue's `fanSwitchS`. Does nothing for a unit that sees all round.
   */
  setFan(id: string, fan: FanNumber): void;
  /** Also removes the orders that target it. */
  removeUnit(id: string): boolean;
  /** While planning it edits the scenario; during a run it changes the run only. */
  setDefenceMode(id: string, mode: DefenceMode): void;
  /** Returns the order's id, or null (with a notice) when refused. */
  addOrder(launcherId: string, targetId: string): string | null;
  updateOrder(launcherId: string, orderId: string, patch: OrderPatch): boolean;
  removeOrder(launcherId: string, orderId: string): void;
  newScenario(): void;
  quickStart(center: LonLat, difficulty: Difficulty, seed?: number): Promise<boolean>;
  /** Replaces the launchers made by earlier calls; keeps the ones the player placed. */
  generateAttack(difficulty: Difficulty): Promise<boolean>;

  // ------------------------------------------------------------ running
  startRun(): Promise<boolean>;
  /**
   * Advances by `realSeconds` x `timeScale`, spending at most about 8 ms up to 16x and about
   * 20 ms from 60x; the rest is carried over. While `skipping` it works on the skip instead
   * (about 20 ms a call), whatever `realSeconds` and `timeScale` are.
   */
  tick(realSeconds: number): void;
  /** Advances the run by exactly this much simulated time, whatever `timeScale` is. */
  advance(simSeconds: number): SimEvent[];
  skipToNextLaunch(): void;
  setPriority(threatId: number, on: boolean): void;
  endRun(): void;
  /**
   * Moves the run to simulated time `time` (clamped to 0..`reached`, cut to a whole step)
   * and pauses it (time scale 0). Allowed in 'run' and in 'report'; from 'report' the phase
   * goes back to 'run' and the report is cleared. Does nothing while planning. Cancels a
   * skip. `onEvents` listeners are not told of anything passed over silently; playing on
   * from there tells them again. `jumped` only goes up when the clock really moved.
   *
   * `setDefenceMode`, `setFan` and `setPriority` given during a run are remembered and repeated when
   * their time is played again. A new one (that changes something) forgets those later than
   * now and sets `reached` to now.
   */
  seek(time: number): void;
  /** `seek(current time - seconds)`. */
  rewind(seconds: number): void;
  /**
   * Runs the simulation as fast as the device allows without freezing the screen (`tick`
   * drives it) until the next interceptor launch, gun burst or impact, or the end of the
   * run; then sets time scale 1 and `skipping` false. Only in 'run'. A gun burst that hits
   * (an intercept by a gun) counts too. `setTimeScale`, `advance`, `skipToNextLaunch`,
   * `seek` and `endRun` also end the skip.
   */
  skipToAction(): void;
  /** Stops a `skipToAction` in progress: `skipping` false, time scale 1. */
  cancelSkip(): void;
  /** Every event of the run, batch by batch (`events` only holds the last 60). Returns the unsubscriber. */
  onEvents(listener: (events: readonly SimEvent[]) => void): () => void;

  // ------------------------------------------------------------ coverage
  showCoverage(defenceId: string, heightM: number): Promise<void>;
  hideCoverage(): void;

  // ------------------------------------------------------------ catalogue
  setCatalogValue(field: CatalogField, value: number): void;
  setCatalogName(group: CatalogGroup, kind: UnitKind, name: string): void;
  resetCatalog(): void;
  exportCatalog(): string;
  /** Returns what was changed or dropped. Text that is not a catalogue changes nothing. */
  importCatalog(text: string): string[];

  // ------------------------------------------------------------ saves
  saveScenario(name: string): boolean;
  loadSaved(name: string): boolean;
  deleteSaved(name: string): void;
  /** How much is in a saved plan, or null when it cannot be read. */
  savedCounts(name: string): PlanCounts | null;

  // ------------------------------------------------------------ view
  setTool(tool: Tool): void;
  select(selection: Selection): void;
  setCameraMode(mode: CameraMode): void;
  setTimeScale(scale: TimeScale): void;
  updateSettings(patch: Partial<Settings>): void;
  flyTo(lon: number, lat: number, height: number): void;
  fitScenario(groundM?: number): void;
  notify(text: string): void;
}
