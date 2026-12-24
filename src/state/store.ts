/** The game state: everything the scene draws and the UI shows, and the actions that change it. */
import { batch, effect, signal } from '@preact/signals';

import {
  CATALOG_FIELDS,
  DEFAULT_CATALOG,
  DT,
  catalogText,
  coverageOutline,
  createSimulation,
  defaultFacing,
  facingOf,
  generateAttack as makeAttack,
  normalDegrees,
  quickStart as makeQuickStart,
  readCatalog,
  sanitizeCatalog,
  sectorOf,
  stampCatalog,
  validateScenario,
  withCatalogValue,
} from '../game';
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
  ScenarioDefence,
  ScenarioLauncher,
  SimEvent,
  Simulation,
  StrikeOrder,
} from '../game';
import { StandBook } from './standBook';
import {
  DEFAULT_SETTINGS,
  MAX_INTERVAL_S,
  MAX_ORDERS_PER_LAUNCHER,
  MAX_START_S,
  MAX_UNITS_PER_GROUP,
  PREVIOUS_PLAN,
  UNNAMED_PLAN,
  bounded,
  isPlain,
  parseJson,
  planKey,
  readPos,
  readWaypoints,
  sanitizeScenario,
  sanitizeSettings,
  tidyName,
} from './stored';
import { boundsAround, loadTerrain } from './terrain';
import { STEPS_PER_S, Timeline } from './timeline';
import type { PlayerInput } from './timeline';
import { TIME_SCALES, isFlying } from './types';
import type {
  Bounds,
  CameraCommand,
  CameraMode,
  CameraRequest,
  Coverage,
  Notice,
  OrderPatch,
  Phase,
  PlanCounts,
  Selection,
  Settings,
  Store,
  StoreDeps,
  TimeScale,
  Tool,
  UnitGroup,
  UnitKind,
} from './types';

export const STORAGE_KEYS = {
  catalog: 'skycordon.catalog',
  settings: 'skycordon.settings',
  saves: 'skycordon.saves',
  savePrefix: 'skycordon.save:',
  plan: 'skycordon.plan',
} as const;

export const EVENT_LIMIT = 60;
/** Wall time one `tick` may spend advancing the run, up to 16x: most of a frame is left for drawing. */
export const TICK_BUDGET_MS = 8;
/** The same from 60x on, where the clock matters more than a smooth picture: a phone needs it to keep up. */
export const FAST_TICK_BUDGET_MS = 20;
/** Wall time one `tick` may spend while skipping to the next action. */
export const SKIP_BUDGET_MS = 20;
/** The run is advanced in pieces of this much simulated time, checking the clock between them. */
const CHUNK_S = 0.25;
/** A skip goes step by step, to stop on the very step of the action, and looks at the clock this often. */
const SKIP_STEPS_PER_LOOK = 5;
/** `advance` works in longer pieces, so as to stop soon after everything is over. */
const ADVANCE_CHUNK_S = 10;
/** Simulated time still owed is never more than this many real seconds' worth. */
const MAX_BACKLOG_REAL_S = 10;

const MAX_SAVES = 100;
const MAX_IMPORT_CHARS = 200_000;
/** Around the units of a run. */
const RUN_MARGIN_M = 50_000;
/** Around a defended area: how far an attack may be launched from. */
const ATTACK_MARGIN_M = 650_000;
const DEFENDED_MARGIN_M = 30_000;
const MAX_COVERAGE_KM = 1000;
const MAX_COVERAGE_LOAD_KM = 600;
const MAX_TARGET_HEIGHT_M = 200_000;
/** After this long a run starts without the finer heights around its batteries, and places their launchers by its own. */
const PLACES_WAIT_MS = 3000;

const TABLES = { site: 'sites', defence: 'defences', launcher: 'launchers' } as const;
const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];
/** Ids of launchers made by `generateAttack` and `quickStart` start with this. */
export const GENERATED_PREFIX = 'r';

export function tickBudgetMs(scale: number): number {
  return scale >= 60 ? FAST_TICK_BUDGET_MS : TICK_BUDGET_MS;
}

/** What `skipToAction` stops at. A gun burst that hits is reported as an intercept by the gun. */
function isAction(event: SimEvent): boolean {
  return (
    event.type === 'interceptorLaunched' ||
    event.type === 'gunBurst' ||
    event.type === 'impact' ||
    (event.type === 'intercept' && event.by === 'gun')
  );
}

/** A stored plan with a mark on it when it is a quick start the player has not changed. */
const marked = (plan: Scenario, readyMade: boolean): object => (readyMade ? { ...plan, readyMade } : plan);
const isReadyMade = (data: unknown): boolean => isPlain(data) && data['readyMade'] === true;

const emptyScenario = (seed: number): Scenario => ({
  version: 1,
  name: UNNAMED_PLAN,
  seed,
  sites: [],
  defences: [],
  launchers: [],
});

/** Every unit and order id of a scenario. */
function allIds(s: Scenario): Set<string> {
  const ids = new Set<string>([...s.sites, ...s.defences, ...s.launchers].map((x) => x.id));
  for (const l of s.launchers) for (const o of l.orders) ids.add(o.id);
  return ids;
}

export function createStore(deps: StoreDeps): Store {
  const clock = deps.now ?? (() => performance.now());
  const random = deps.random ?? Math.random;
  const newSeed = (): number => Math.floor(random() * 0x7fff_ffff);

  // ---------------------------------------------------------- storage

  const read = (key: string): string | null => {
    try {
      return deps.storage.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string | null): boolean => {
    try {
      if (value === null) deps.storage.removeItem(key);
      else deps.storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };

  // Untouched defaults are not stored, so that a newer version of the app can bring new numbers.
  const defaultText = JSON.stringify(DEFAULT_CATALOG);
  const storeCatalog = (value: Catalog): boolean =>
    write(STORAGE_KEYS.catalog, JSON.stringify(value) === defaultText ? null : JSON.stringify(stampCatalog(value)));

  const storedCatalog = read(STORAGE_KEYS.catalog);
  const kept = storedCatalog === null ? null : readCatalog(storedCatalog);
  // One from an older version is written again, with only the player's own left different.
  if (kept?.older) storeCatalog(kept.catalog);
  const firstCatalog = kept?.catalog ?? DEFAULT_CATALOG;

  const readNames = (): string[] => {
    const list = parseJson(read(STORAGE_KEYS.saves));
    if (!Array.isArray(list)) return [];
    const names = (list as unknown[]).map(tidyName).filter((n) => n !== '' && read(STORAGE_KEYS.savePrefix + n) !== null);
    // The previous plan has a place of its own, on top of those the player filled.
    return [...new Set(names)].slice(0, MAX_SAVES + 1);
  };

  // ---------------------------------------------------------- signals

  const phase = signal<Phase>('plan');
  // The plan as it was left; what cannot be read gives an empty one.
  const keptData = parseJson(read(STORAGE_KEYS.plan));
  const keptPlan = sanitizeScenario(keptData)?.scenario;
  const scenario = signal<Scenario>(keptPlan ?? emptyScenario(newSeed()));
  /** The quick start on screen while the player has changed nothing in it: there is no work of theirs to lose. */
  let untouched: Scenario | null = isReadyMade(keptData) ? scenario.peek() : null;
  const catalog = signal<Catalog>(firstCatalog);
  const tool = signal<Tool>({ type: 'none' });
  const selection = signal<Selection>(null);
  const cameraMode = signal<CameraMode>('free');
  const cameraCommand = signal<CameraCommand>(null);
  const timeScale = signal<TimeScale>(1);
  const sim = signal<Simulation | null>(null);
  const frame = signal(0);
  const events = signal<readonly SimEvent[]>([]);
  const report = signal<Report | null>(null);
  const coverage = signal<Coverage | null>(null);
  const busy = signal<string | null>(null);
  const notice = signal<Notice>(null);
  const settings = signal<Settings>(sanitizeSettings(parseJson(read(STORAGE_KEYS.settings))));
  const savedNames = signal<string[]>(readNames());
  const reached = signal(0);
  const jumped = signal(0);
  const skipping = signal(false);

  let noticeSeq = 0;
  function notify(text: string): void {
    notice.value = { text, seq: ++noticeSeq };
  }

  // Said once, not at every tap, when the device does not keep what is stored by itself.
  let toldNotKept = false;
  function notKept(): void {
    if (toldNotKept) return;
    toldNotKept = true;
    notify('Could not save on this device');
  }

  // Persist edits, however they are made.
  const persist = <T>(source: { subscribe(fn: (value: T) => void): () => void; peek(): T }, save: (v: T) => boolean) => {
    let last = source.peek();
    source.subscribe((value) => {
      if (value === last) return;
      last = value;
      if (!save(value)) notKept();
    });
  };
  persist(catalog, storeCatalog);
  persist(settings, (value) => write(STORAGE_KEYS.settings, JSON.stringify(value)));
  persist(
    scenario,
    (value) => write(STORAGE_KEYS.plan, JSON.stringify(marked(value, value === untouched))) && !deps.storage.temporary,
  );

  const standBook = new StandBook(deps.loadHeightField);
  effect(() => standBook.follow(scenario.value, catalog.value));

  // ---------------------------------------------------------- shared helpers

  /** Cancels whatever scenario-changing load is still waiting. */
  let operation = 0;
  let coverageRequest = 0;
  /** The coverage last asked for, on display or still being worked out. */
  let coverageWanted: { defenceId: string; heightM: number; fan: FanNumber } | null = null;

  const tasks = new Map<number, string>();
  let taskCount = 0;
  /** Shows `busy` until the returned function is called. */
  function working(label: string): () => void {
    const id = ++taskCount;
    tasks.set(id, label);
    busy.value = label;
    return () => {
      tasks.delete(id);
      busy.value = [...tasks.values()].at(-1) ?? null;
    };
  }

  let lastId = 0;
  /** A short id never handed out before by this store. */
  function newId(prefix: string, taken: ReadonlySet<string>): string {
    do lastId++;
    while (taken.has(`${prefix}${lastId}`));
    return `${prefix}${lastId}`;
  }

  function planning(): boolean {
    if (phase.peek() === 'plan') return true;
    notify('Stop the run before editing');
    return false;
  }

  function findLauncher(id: string): ScenarioLauncher | undefined {
    return scenario.peek().launchers.find((l) => l.id === id);
  }

  function replaceLauncher(next: ScenarioLauncher): void {
    const s = scenario.peek();
    scenario.value = { ...s, launchers: s.launchers.map((l) => (l.id === next.id ? next : l)) };
  }

  function hideCoverage(): void {
    coverageRequest++;
    coverageWanted = null;
    coverage.value = null;
  }

  // ---------------------------------------------------------- planning

  /** A new unit's fans look opposite ways until the player points them. */
  function twoFacings(facingDeg: number): Pick<ScenarioDefence, 'facingDeg' | 'facing2Deg'> {
    return { facingDeg, facing2Deg: normalDegrees(facingDeg + 180) };
  }

  function place(group: UnitGroup, kind: UnitKind, pos: LonLat): string | null {
    if (!planning()) return null;
    const at = readPos(pos);
    const table = TABLES[group] as string | undefined;
    if (!at || !table || !Object.hasOwn(DEFAULT_CATALOG[TABLES[group]], kind)) return null;
    const s = scenario.peek();
    if (s[TABLES[group]].length >= MAX_UNITS_PER_GROUP) {
      notify(`No room for more than ${MAX_UNITS_PER_GROUP} of these`);
      return null;
    }
    const id = newId(group.charAt(0), allIds(s));
    const fan = group === 'defence' && catalog.peek().defences[kind as DefenceKind].sectorDeg < 360;
    const unit = {
      id,
      kind,
      pos: at,
      ...(group === 'defence' && { mode: 'auto' }),
      ...(fan && twoFacings(defaultFacing(at, s))),
      ...(group === 'launcher' && { orders: [] }),
    };
    batch(() => {
      // The kind was checked against the group's table above.
      scenario.value = { ...s, [TABLES[group]]: [...s[TABLES[group]], unit] } as Scenario;
      selection.value = { type: group, id };
    });
    return id;
  }

  function moveUnit(id: string, pos: LonLat): boolean {
    if (!planning()) return false;
    const at = readPos(pos);
    const s = scenario.peek();
    if (!at || ![...s.sites, ...s.defences, ...s.launchers].some((x) => x.id === id)) return false;
    const move = <T extends { id: string; pos: LonLat }>(list: T[]): T[] =>
      list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? { ...x, pos: at } : x)) : list;
    batch(() => {
      scenario.value = { ...s, sites: move(s.sites), defences: move(s.defences), launchers: move(s.launchers) };
      if (coverage.peek()?.defenceId === id) hideCoverage();
    });
    return true;
  }

  function setFacing(id: string, facingDeg: number): boolean {
    if (!planning()) return false;
    const s = scenario.peek();
    if (!Number.isFinite(facingDeg) || !s.defences.some((d) => d.id === id)) return false;
    const turned = normalDegrees(facingDeg);
    const turn = (d: ScenarioDefence): ScenarioDefence =>
      // Fan 2 of an old save has no bearing of its own; it stays where it was when fan 1 turns.
      d.fan === 2 ? { ...d, facing2Deg: turned } : { ...d, facingDeg: turned, facing2Deg: facingOf(d, 2) };
    scenario.value = { ...s, defences: s.defences.map((d) => (d.id === id ? turn(d) : d)) };
    if (coverageWanted?.defenceId === id) void showCoverage(id, coverageWanted.heightM);
    return true;
  }

  function setFan(id: string, fan: FanNumber): void {
    if (fan !== 1 && fan !== 2) return;
    if (phase.peek() === 'run') {
      playerInput({ type: 'fan', id, fan });
      return;
    }
    if (phase.peek() !== 'plan') return;
    const s = scenario.peek();
    if (!s.defences.some((d) => d.id === id && (d.fan ?? 1) !== fan && sectorOf(catalog.peek().defences[d.kind], d))) return;
    scenario.value = { ...s, defences: s.defences.map((d) => (d.id === id ? { ...d, fan } : d)) };
  }

  function removeUnit(id: string): boolean {
    if (!planning()) return false;
    const s = scenario.peek();
    if (![...s.sites, ...s.defences, ...s.launchers].some((x) => x.id === id)) return false;
    const keep = <T extends { id: string }>(list: T[]): T[] => list.filter((x) => x.id !== id);
    batch(() => {
      scenario.value = {
        ...s,
        sites: keep(s.sites),
        defences: keep(s.defences),
        launchers: keep(s.launchers).map((l) =>
          l.orders.some((o) => o.targetId === id) ? { ...l, orders: l.orders.filter((o) => o.targetId !== id) } : l,
        ),
      };
      if (selection.peek()?.id === id) selection.value = null;
      const t = tool.peek();
      if (((t.type === 'move' || t.type === 'face') && t.id === id) || (t.type === 'pickTarget' && t.launcherId === id)) {
        tool.value = { type: 'none' };
      }
      if (coverage.peek()?.defenceId === id) hideCoverage();
    });
    return true;
  }

  function setDefenceMode(id: string, mode: DefenceMode): void {
    if (mode !== 'auto' && mode !== 'hold') return;
    if (phase.peek() === 'run') {
      playerInput({ type: 'mode', id, mode });
      return;
    }
    if (phase.peek() !== 'plan') return;
    const s = scenario.peek();
    if (!s.defences.some((d) => d.id === id && d.mode !== mode)) return;
    scenario.value = { ...s, defences: s.defences.map((d) => (d.id === id ? { ...d, mode } : d)) };
  }

  /** Why the order cannot be flown from where the launcher stands, or null. */
  function reachProblem(launcher: ScenarioLauncher, order: StrikeOrder): string | null {
    const probe: Scenario = { ...scenario.peek(), launchers: [{ ...launcher, orders: [order] }] };
    const codes = validateScenario(probe, catalog.peek()).map((p) => p.code);
    if (codes.includes('missingTarget')) return 'Pick a site or a defence as the target';
    if (!codes.includes('outOfReach')) return null;
    const spec = catalog.peek().launchers[launcher.kind];
    return `Out of reach: ${spec.name} hits targets ${spec.minReachKm} to ${spec.maxReachKm} km away`;
  }

  function addOrder(launcherId: string, targetId: string): string | null {
    if (!planning()) return null;
    const launcher = findLauncher(launcherId);
    if (!launcher) return null;
    if (launcher.orders.length >= MAX_ORDERS_PER_LAUNCHER) {
      notify('This launcher has no room for more orders');
      return null;
    }
    const order: StrikeOrder = {
      id: newId('o', allIds(scenario.peek())),
      targetId,
      count: Math.max(1, Math.min(2, catalog.peek().launchers[launcher.kind].maxPerOrder)),
      startTime: 0,
      interval: 5,
    };
    const problem = reachProblem(launcher, order);
    if (problem) {
      notify(problem);
      return null;
    }
    replaceLauncher({ ...launcher, orders: [...launcher.orders, order] });
    return order.id;
  }

  function updateOrder(launcherId: string, orderId: string, patch: OrderPatch): boolean {
    if (!planning()) return false;
    const launcher = findLauncher(launcherId);
    const old = launcher?.orders.find((o) => o.id === orderId);
    if (!launcher || !old) return false;
    const spec = catalog.peek().launchers[launcher.kind];
    const next: StrikeOrder = {
      ...old,
      targetId: patch.targetId ?? old.targetId,
      count: Math.round(bounded(patch.count, 1, spec.maxPerOrder, old.count)),
      startTime: bounded(patch.startTime, 0, MAX_START_S, old.startTime),
      interval: bounded(patch.interval, 0, MAX_INTERVAL_S, old.interval),
    };
    if ('waypoints' in patch) {
      const points = spec.flight.type === 'low' ? readWaypoints(patch.waypoints) : [];
      if (points.length > 0) next.waypoints = points;
      else delete next.waypoints;
    }
    // Only a change of route is checked: an order left behind by a moved unit can still be edited.
    if (next.targetId !== old.targetId || 'waypoints' in patch) {
      const problem = reachProblem(launcher, next);
      if (problem) {
        notify(problem);
        return false;
      }
    }
    replaceLauncher({ ...launcher, orders: launcher.orders.map((o) => (o.id === orderId ? next : o)) });
    return true;
  }

  function removeOrder(launcherId: string, orderId: string): void {
    if (!planning()) return;
    const launcher = findLauncher(launcherId);
    if (!launcher?.orders.some((o) => o.id === orderId)) return;
    replaceLauncher({ ...launcher, orders: launcher.orders.filter((o) => o.id !== orderId) });
  }

  /** Puts a different scenario in place, with nothing left selected from the old one. */
  function show(next: Scenario): void {
    scenario.value = next;
    selection.value = null;
    tool.value = { type: 'none' };
    cameraMode.value = 'free';
    hideCoverage();
  }

  function newScenario(): void {
    batch(() => {
      endRun();
      setAside();
      show(emptyScenario(newSeed()));
    });
  }

  /** Gives a generated scenario's units ids of this store's own. */
  function renumber(made: Scenario, keep: ReadonlySet<string>): Scenario {
    const taken = allIds(made);
    const ids = new Map<string, string>();
    const rename = (id: string, prefix: string): string => {
      if (keep.has(id)) return id;
      const next = newId(prefix, taken);
      ids.set(id, next);
      return next;
    };
    const sites = made.sites.map((x) => ({ ...x, id: rename(x.id, 's') }));
    const defences = made.defences.map((x) => ({ ...x, id: rename(x.id, 'd') }));
    const launchers = made.launchers.map((l) => ({
      ...l,
      id: rename(l.id, GENERATED_PREFIX),
      orders: l.orders.map((o) => ({ ...o, id: rename(o.id, 'o'), targetId: ids.get(o.targetId) ?? o.targetId })),
    }));
    return { ...made, sites, defences, launchers };
  }

  /**
   * Loads terrain and hands it to `use`, unless another scenario action has
   * overtaken this one in the meantime. `also` is waited for too. False when nothing was done.
   */
  async function withTerrain(
    wide: Bounds,
    near: Bounds | null,
    use: (terrain: HeightField) => boolean,
    also?: Promise<void>,
  ): Promise<boolean> {
    const mine = ++operation;
    const done = working('Loading terrain');
    try {
      let terrain: HeightField;
      try {
        [terrain] = await Promise.all([loadTerrain(deps.loadHeightField, wide, near), also]);
      } catch {
        if (mine === operation) notify('Could not load the terrain');
        return false;
      }
      if (mine !== operation) return false;
      try {
        return use(terrain);
      } catch (error) {
        console.error(error);
        notify('Something went wrong; nothing was changed');
        return false;
      }
    } finally {
      done();
    }
  }

  async function quickStart(center: LonLat, difficulty: Difficulty, seed?: number): Promise<boolean> {
    const at = readPos(center);
    if (!at || !DIFFICULTIES.includes(difficulty)) return false;
    endRun();
    const wide = boundsAround([at], ATTACK_MARGIN_M);
    const near = boundsAround([at], DEFENDED_MARGIN_M);
    return withTerrain(wide, near, (terrain) => {
      const chosen = seed !== undefined && Number.isFinite(seed) ? Math.trunc(seed) : newSeed();
      const { enemy } = settings.peek();
      const made = renumber(makeQuickStart(at, difficulty, chosen, terrain, catalog.peek(), enemy), new Set());
      batch(() => {
        endRun();
        setAside();
        untouched = made;
        show(made);
        fitScenario();
        if (made.launchers.length === 0) notify('No enemy weapon can reach these sites with the current numbers');
      });
      return true;
    });
  }

  async function generateAttack(difficulty: Difficulty): Promise<boolean> {
    if (!DIFFICULTIES.includes(difficulty)) return false;
    endRun();
    const s = scenario.peek();
    if (s.sites.length === 0) {
      notify('Place a site to attack first');
      return false;
    }
    const defended = [...s.sites, ...s.defences].map((x) => x.pos);
    const wide = boundsAround(s.sites.map((x) => x.pos), ATTACK_MARGIN_M);
    return withTerrain(wide, boundsAround(defended, DEFENDED_MARGIN_M), (terrain) => {
      const now = scenario.peek();
      const own = now.launchers.filter((l) => !l.id.startsWith(GENERATED_PREFIX));
      const base: Scenario = { ...now, seed: newSeed(), launchers: own };
      const made = makeAttack(base, difficulty, terrain, catalog.peek(), settings.peek().enemy);
      const added = made.launchers.slice(own.length);
      if (added.length === 0) {
        notify('No launcher can reach these sites with the current numbers');
        return false;
      }
      // More than that would be gone when the plan is read again.
      if (made.launchers.length > MAX_UNITS_PER_GROUP) {
        notify(`No room for more than ${MAX_UNITS_PER_GROUP} launchers: delete some first`);
        return false;
      }
      const keep = allIds(base);
      batch(() => {
        endRun();
        const next = renumber({ ...made, launchers: [...own, ...added] }, keep);
        // Another attack on an unchanged quick start: still nothing of the player's in it.
        if (now === untouched) untouched = next;
        scenario.value = next;
        const chosen = selection.peek();
        if (chosen?.type === 'launcher' && !findLauncher(String(chosen.id))) selection.value = null;
        tool.value = { type: 'none' };
      });
      return true;
    });
  }

  // ---------------------------------------------------------- running

  const listeners = new Set<(batch: readonly SimEvent[]) => void>();
  /** Simulated time asked for by `tick` and not yet run. */
  let owed = 0;
  let owedScale: TimeScale = 1;
  /** The history of the current run; null exactly when `sim` is. */
  let timeline: Timeline | null = null;

  /** Ends a skip, leaving the run going at normal speed. */
  function stopSkip(): void {
    skipping.value = false;
    timeScale.value = 1;
    owed = 0;
    owedScale = 1;
  }

  /** Makes what the run just did visible. `also` changes signals in the same batch. */
  function publish(run: Simulation, before: number, fresh: SimEvent[], also?: () => void): void {
    batch(() => {
      if (fresh.length > 0) events.value = events.peek().concat(fresh.slice(-EVENT_LIMIT)).slice(-EVENT_LIMIT);
      if (run.finished && phase.peek() === 'run') {
        report.value = run.report();
        phase.value = 'report';
        owed = 0;
        // The report has no panel for what flies: back would have to close something nobody can see.
        if (isFlying(selection.peek())) selection.value = null;
      }
      if (run.time !== before || fresh.length > 0) frame.value = frame.peek() + 1;
      if (timeline) reached.value = timeline.reached;
      also?.();
    });
    if (fresh.length === 0) return;
    for (const listener of listeners) {
      try {
        listener(fresh);
      } catch (error) {
        console.error(error);
      }
    }
  }

  /** The run, while there is still something moving in it. */
  function moving(): Simulation | null {
    const run = sim.peek();
    if (!run) return null;
    // After the report the wreckage may still be falling.
    return phase.peek() === 'run' || (phase.peek() === 'report' && run.debris.length > 0) ? run : null;
  }

  /** True once nothing at all is left to happen. A run sought back to its end is like that. */
  const over = (run: Simulation): boolean => run.finished && run.debris.length === 0;

  /** One frame's work on `skipToAction`. */
  function skipSome(run: Simulation, history: Timeline): void {
    const before = run.time;
    const fresh: SimEvent[] = [];
    let found = false;
    const start = clock();
    while (!found && !run.finished) {
      const idle = run.threats.length === 0 && run.interceptors.length === 0 && run.debris.length === 0;
      const next = idle ? run.nextScheduledLaunch() : null;
      if (next !== null && next - run.time > 1.5 * DT) {
        // Nothing is in the air: go straight to the next launch.
        for (const event of history.advance(next - run.time)) fresh.push(event);
      } else {
        for (let i = 0; i < SKIP_STEPS_PER_LOOK && !found && !run.finished; i++) {
          for (const event of history.advance(DT)) {
            fresh.push(event);
            found ||= isAction(event);
          }
        }
      }
      if (clock() - start >= SKIP_BUDGET_MS) break;
    }
    publish(run, before, fresh, found || run.finished ? stopSkip : undefined);
  }

  function tick(realSeconds: number): void {
    const run = moving();
    if (!run || !timeline) return;
    if (skipping.peek()) {
      skipSome(run, timeline);
      return;
    }
    const scale = timeScale.peek();
    if (scale !== owedScale) {
      owed = 0;
      owedScale = scale;
    }
    if (!(scale > 0)) return;
    if (Number.isFinite(realSeconds) && realSeconds > 0) {
      owed = Math.min(owed + realSeconds * scale, scale * MAX_BACKLOG_REAL_S);
    }
    if (owed <= 1e-9) return;
    const before = run.time;
    const fresh: SimEvent[] = [];
    const budget = tickBudgetMs(scale);
    const start = clock();
    while (owed > 1e-9 && !over(run)) {
      const chunk = Math.min(CHUNK_S, owed);
      owed -= chunk;
      for (const event of timeline.advance(chunk)) fresh.push(event);
      if (clock() - start >= budget) break;
    }
    publish(run, before, fresh);
  }

  function advance(simSeconds: number): SimEvent[] {
    const run = moving();
    if (!run || !timeline) return [];
    if (!Number.isFinite(simSeconds)) return [];
    cancelSkip();
    const before = run.time;
    const fresh: SimEvent[] = [];
    for (let left = simSeconds; left > 1e-9 && !over(run); left -= ADVANCE_CHUNK_S) {
      for (const event of timeline.advance(Math.min(left, ADVANCE_CHUNK_S))) fresh.push(event);
    }
    publish(run, before, fresh);
    return fresh;
  }

  function skipToNextLaunch(): void {
    const run = sim.peek();
    if (phase.peek() !== 'run' || !run) return;
    const next = run.nextScheduledLaunch();
    if (next === null) {
      notify('Nothing more is going to be launched');
      return;
    }
    owed = 0;
    advance(Math.max(next - run.time, DT));
  }

  /*
   * Seeking. The edges:
   * - `time` is clamped to 0..reached and cut down to a whole step; NaN is ignored.
   * - To the time the run is at, or past `reached` when it is at `reached`: the
   *   clock does not move, so `jumped` stays; the run is paused and `frame` goes up.
   * - While skipping: the skip is cancelled, and the run is paused like any other.
   * - In 'report': the report is dropped and the phase is 'run' again, also for a
   *   time at or after the end. The report comes back as soon as the run is played
   *   (`tick` or `advance`) at or past its end; `finished` is only sent to
   *   listeners again if the end itself is played again.
   * - The history lives until `endRun` (which `startRun` and every new scenario
   *   call), then it is dropped and `reached` is 0.
   * - Wreckage that falls under the report is part of the run: `reached` grows
   *   with it, and seeking into it shows it falling.
   */
  function seek(time: number): void {
    const run = sim.peek();
    if (!run || !timeline || phase.peek() === 'plan' || Number.isNaN(time)) return;
    const history = timeline;
    const target = Math.floor(Math.min(Math.max(time, 0), history.reached) * STEPS_PER_S + 1e-6);
    const moved = target !== history.step;
    if (moved) history.seek(target);
    owed = 0;
    batch(() => {
      skipping.value = false;
      timeScale.value = 0;
      if (phase.peek() === 'report') {
        report.value = null;
        phase.value = 'run';
      }
      if (moved) {
        events.value = history.eventsThrough(target, EVENT_LIMIT);
        jumped.value = jumped.peek() + 1;
      }
      frame.value = frame.peek() + 1;
    });
  }

  function rewind(seconds: number): void {
    const run = sim.peek();
    if (run) seek(run.time - seconds);
  }

  function skipToAction(): void {
    if (phase.peek() !== 'run' || !sim.peek() || skipping.peek()) return;
    owed = 0;
    skipping.value = true;
  }

  function cancelSkip(): void {
    if (skipping.peek()) batch(stopSkip);
  }

  /** A change the player makes during the run, remembered so that a replay makes it too. */
  function playerInput(input: PlayerInput): void {
    const history = timeline;
    if (!history) return;
    const before = history.reached;
    history.input(input);
    batch(() => {
      // An order that cuts off a later course frees its numbers: a threat or an interceptor that is
      // not up yet may come to be another one under the same number.
      const chosen = selection.peek();
      const run = sim.peek();
      if (run && history.reached < before && isFlying(chosen)) {
        const flying = chosen?.type === 'threat' ? run.threats : run.interceptors;
        if (!flying.some((x) => x.id === chosen?.id)) selection.value = null;
      }
      reached.value = history.reached;
      frame.value = frame.peek() + 1;
    });
  }

  function setPriority(threatId: number, on: boolean): void {
    if (phase.peek() !== 'run') return;
    playerInput({ type: 'priority', threatId, on });
  }

  /** Whether a run would do anything, with a message for the player. */
  function checkRunnable(s: Scenario): { ok: boolean; message: string | null } {
    const problems = validateScenario(s, catalog.peek());
    if (problems.some((p) => p.code === 'duplicateId' || p.code === 'badValue')) {
      return { ok: false, message: 'This plan has damaged entries and cannot be run' };
    }
    const orders = s.launchers.flatMap((l) => l.orders);
    if (orders.length === 0) {
      return { ok: false, message: 'Nothing to launch: give a launcher a target, or generate an attack' };
    }
    const skipped = new Set(
      problems.filter((p) => p.code === 'outOfReach' || p.code === 'missingTarget').map((p) => p.id),
    ).size;
    if (skipped === 0) return { ok: true, message: null };
    if (skipped >= orders.length) return { ok: false, message: 'Every order is out of reach' };
    return { ok: true, message: `${skipped} of ${orders.length} orders are out of reach and will be skipped` };
  }

  async function startRun(): Promise<boolean> {
    if (phase.peek() === 'run') return false;
    endRun();
    const s = scenario.peek();
    const first = checkRunnable(s);
    if (!first.ok) {
      notify(first.message ?? '');
      return false;
    }
    const units = [...s.sites, ...s.defences, ...s.launchers].map((x) => x.pos);
    const routes = s.launchers.flatMap((l) => l.orders.flatMap((o) => o.waypoints ?? []));
    const defended = [...s.sites, ...s.defences].map((x) => x.pos);
    const wide = boundsAround([...defended, ...units, ...routes], RUN_MARGIN_M);
    return withTerrain(wide, boundsAround(defended, DEFENDED_MARGIN_M), (terrain) => {
      const current = scenario.peek();
      const check = checkRunnable(current);
      if (check.message) notify(check.message);
      if (!check.ok) return false;
      standBook.fill(terrain);
      const run = createSimulation(current, terrain, catalog.peek(), standBook.places.peek());
      batch(() => {
        owed = 0;
        owedScale = 1;
        timeline = new Timeline(run);
        sim.value = run;
        events.value = [];
        report.value = null;
        tool.value = { type: 'none' };
        timeScale.value = 1;
        phase.value = 'run';
        frame.value = frame.peek() + 1;
      });
      return true;
    }, standBook.ready(PLACES_WAIT_MS));
  }

  function endRun(): void {
    operation++;
    if (!sim.peek()) return;
    batch(() => {
      owed = 0;
      timeline = null;
      reached.value = 0;
      skipping.value = false;
      sim.value = null;
      events.value = [];
      report.value = null;
      phase.value = 'plan';
      if (isFlying(selection.peek())) {
        selection.value = null;
        cameraMode.value = 'free';
      }
      frame.value = frame.peek() + 1;
    });
  }

  // ---------------------------------------------------------- coverage

  /** The fan a unit looks with: the run's, while there is one, else the one chosen in the plan. */
  function fanOn(unit: ScenarioDefence): FanNumber {
    return sim.peek()?.defences.find((d) => d.id === unit.id)?.fan ?? unit.fan ?? 1;
  }

  async function showCoverage(defenceId: string, heightM: number): Promise<void> {
    const unit = scenario.peek().defences.find((d) => d.id === defenceId);
    if (!unit || !Number.isFinite(heightM)) return;
    const mine = ++coverageRequest;
    const height = bounded(heightM, 0, MAX_TARGET_HEIGHT_M, 0);
    coverageWanted = { defenceId, heightM: height, fan: fanOn(unit) };
    const spec = catalog.peek().defences[unit.kind];
    const done = working('Computing coverage');
    try {
      const reachKm = Math.min(spec.sensorKm, MAX_COVERAGE_LOAD_KM);
      const terrain = await deps.loadHeightField(boundsAround([unit.pos], reachKm * 1000 + 10_000));
      // The unit may have been moved or removed while the terrain was loading.
      // It may have been turned too: the shape is drawn the way it faces now.
      const current = scenario.peek().defences.find((d) => d.id === defenceId && d.pos === unit.pos);
      if (mine !== coverageRequest) return;
      if (!current) {
        coverageWanted = null;
        return;
      }
      const sensorKm = Math.min(spec.sensorKm, MAX_COVERAGE_KM);
      const sector = sectorOf(spec, current, fanOn(current));
      const outline = coverageOutline(unit.pos, sensorKm, height, terrain, 120, spec.mastM, sector);
      coverage.value = { defenceId, heightM: height, outline };
    } catch {
      if (mine === coverageRequest) {
        coverageWanted = null;
        notify('Could not work out the coverage');
      }
    } finally {
      done();
    }
  }

  // The coverage on display follows its unit to the other fan, also when the run is taken back.
  effect(() => {
    void frame.value;
    void scenario.value;
    const wanted = coverageWanted;
    const unit = wanted && scenario.peek().defences.find((d) => d.id === wanted.defenceId);
    if (wanted && unit && fanOn(unit) !== wanted.fan) void showCoverage(wanted.defenceId, wanted.heightM);
  });

  // ---------------------------------------------------------- catalogue

  function setCatalogValue(field: CatalogField, value: number): void {
    const known = CATALOG_FIELDS.find((f) => f.group === field.group && f.kind === field.kind && f.key === field.key);
    if (!known || !Number.isFinite(value)) return;
    catalog.value = withCatalogValue(catalog.peek(), known, value);
  }

  function setCatalogName(group: CatalogGroup, kind: UnitKind, name: string): void {
    const table = TABLES[group];
    const current = catalog.peek();
    if (!table || !Object.hasOwn(current[table], kind)) return;
    const entries = current[table] as unknown as Record<string, object>;
    const changed = { ...current, [table]: { ...entries, [kind]: { ...entries[kind], name } } };
    catalog.value = sanitizeCatalog(changed).catalog;
  }

  function importCatalog(text: string): string[] {
    if (text.length > MAX_IMPORT_CHARS) return ['The text is too long to be a unit catalogue; nothing was changed'];
    const data = parseJson(text);
    if (data === undefined) return ['The text is not valid JSON; nothing was changed'];
    if (!isPlain(data) || !Object.values(TABLES).some((table) => isPlain(data[table]))) {
      return ['This is not a unit catalogue; nothing was changed'];
    }
    const result = readCatalog(data);
    catalog.value = result.catalog;
    return result.problems;
  }

  // ---------------------------------------------------------- saves

  function storeNames(names: string[]): boolean {
    savedNames.value = names;
    return write(STORAGE_KEYS.saves, JSON.stringify(names));
  }

  /** Writes a plan into its place in the list, with the unit numbers of now. */
  function writeSave(plan: Scenario, names: string[], readyMade = false): boolean {
    const saved = { ...marked(plan, readyMade), catalog: stampCatalog(catalog.peek()) };
    return write(STORAGE_KEYS.savePrefix + plan.name, JSON.stringify(saved)) && storeNames(names);
  }

  const savedData = (name: string): unknown => parseJson(read(STORAGE_KEYS.savePrefix + name));
  const readSave = (name: string) => sanitizeScenario(savedData(name));

  /**
   * Keeps a plan that is about to be replaced, as "Previous plan", unless it has no units or one
   * of the saved plans is the same. When the unit numbers are replaced too, that one must also have
   * those of now, or the player's changes to them would be gone.
   */
  function setAside(withNumbers = false): void {
    const plan = scenario.peek();
    if (plan.sites.length + plan.defences.length + plan.launchers.length === 0) return;
    const key = planKey(plan);
    const names = savedNames.peek();
    const numbers = JSON.stringify(catalog.peek());
    const isKept = (name: string): boolean => {
      const data = savedData(name);
      if (planKey(sanitizeScenario(data)?.scenario ?? emptyScenario(0)) !== key) return false;
      if (!withNumbers || numbers === defaultText || !isPlain(data) || !isPlain(data['catalog'])) return true;
      return JSON.stringify(readCatalog(data['catalog']).catalog) === numbers;
    };
    if (names.some(isKept)) return;
    // One quick start after another must not push out the plan the player had made before them.
    const readyMade = plan === untouched;
    if (readyMade && names.includes(PREVIOUS_PLAN) && !isReadyMade(savedData(PREVIOUS_PLAN))) return;
    const others = names.filter((n) => n !== PREVIOUS_PLAN);
    if (!writeSave({ ...plan, name: PREVIOUS_PLAN }, [PREVIOUS_PLAN, ...others], readyMade)) notKept();
  }

  function saveScenario(name: string): boolean {
    const clean = tidyName(name);
    if (!clean) {
      notify('Give the plan a name');
      return false;
    }
    const names = savedNames.peek();
    if (!names.includes(clean) && names.filter((n) => n !== PREVIOUS_PLAN).length >= MAX_SAVES) {
      notify('Too many saved plans: delete one first');
      return false;
    }
    const next: Scenario = { ...scenario.peek(), name: clean };
    if (!writeSave(next, names.includes(clean) ? names : [...names, clean])) {
      notify('Could not save on this device');
      return false;
    }
    scenario.value = next;
    notify(deps.storage.temporary ? `"${clean}" is kept only until the game closes` : `Saved "${clean}"`);
    return true;
  }

  function loadSaved(name: string): boolean {
    const data = savedData(name);
    const loaded = sanitizeScenario(data);
    if (!loaded) {
      notify('That saved plan cannot be read');
      return false;
    }
    const embedded = isPlain(data) && isPlain(data['catalog']) ? readCatalog(data['catalog']).catalog : null;
    const changed = embedded !== null && JSON.stringify(embedded) !== JSON.stringify(catalog.peek());
    const plan: Scenario = { ...loaded.scenario, name };
    batch(() => {
      endRun();
      // Before the numbers change, so that the old plan is kept with its own.
      setAside(changed);
      if (changed) catalog.value = embedded;
      untouched = isReadyMade(data) ? plan : null;
      show(plan);
      fitScenario();
      if (loaded.dropped > 0) notify(`Loaded, but ${loaded.dropped} damaged entries were left out`);
      else if (changed) notify('Loaded, with the unit numbers it was saved with');
    });
    return true;
  }

  function deleteSaved(name: string): void {
    const names = savedNames.peek();
    if (!names.includes(name)) return;
    write(STORAGE_KEYS.savePrefix + name, null);
    storeNames(names.filter((n) => n !== name));
  }

  function savedCounts(name: string): PlanCounts | null {
    const plan = readSave(name)?.scenario;
    return plan
      ? { sites: plan.sites.length, defences: plan.defences.length, launchers: plan.launchers.length }
      : null;
  }

  // ---------------------------------------------------------- view

  let cameraSeq = 0;
  function command(request: CameraRequest): void {
    cameraCommand.value = { ...request, seq: ++cameraSeq };
  }
  function fitScenario(groundM?: number): void {
    command(groundM === undefined ? { type: 'fitScenario' } : { type: 'fitScenario', groundM });
  }

  return {
    phase,
    scenario,
    catalog,
    tool,
    selection,
    cameraMode,
    cameraCommand,
    timeScale,
    sim,
    frame,
    events,
    report,
    coverage,
    busy,
    notice,
    settings,
    savedNames,
    reached,
    jumped,
    skipping,
    stands: standBook.places,

    place,
    moveUnit,
    setFacing,
    setFan,
    removeUnit,
    setDefenceMode,
    addOrder,
    updateOrder,
    removeOrder,
    newScenario,
    quickStart,
    generateAttack,

    startRun,
    tick,
    advance,
    skipToNextLaunch,
    setPriority,
    endRun,
    seek,
    rewind,
    skipToAction,
    cancelSkip,
    onEvents(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    showCoverage,
    hideCoverage,

    setCatalogValue,
    setCatalogName,
    resetCatalog() {
      catalog.value = DEFAULT_CATALOG;
    },
    exportCatalog: () => catalogText(catalog.peek()),
    importCatalog,

    saveScenario,
    loadSaved,
    deleteSaved,
    savedCounts,

    setTool(next) {
      tool.value = next;
    },
    select(next) {
      selection.value = next;
    },
    setCameraMode(mode) {
      cameraMode.value = mode;
    },
    setTimeScale(scale) {
      if (!TIME_SCALES.includes(scale)) return;
      // Choosing a speed (or pausing, as leaving the screen does) ends a skip.
      batch(() => {
        skipping.value = false;
        timeScale.value = scale;
      });
    },
    updateSettings(patch) {
      settings.value = sanitizeSettings({ ...DEFAULT_SETTINGS, ...settings.peek(), ...patch });
    },
    flyTo(lon, lat, height) {
      if ([lon, lat, height].every(Number.isFinite)) command({ type: 'flyTo', lon, lat, height });
    },
    fitScenario,
    notify,
  };
}
