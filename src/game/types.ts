export type SiteKind = 'city' | 'airfield' | 'power' | 'harbour' | 'refinery';
export type DefenceKind = 'radar' | 'longRange' | 'highAltitude' | 'mediumRange' | 'shortRange' | 'gun';
export type ThreatKind = 'ballistic' | 'cruise' | 'drone' | 'rocket';
export type DefenceMode = 'auto' | 'hold';
export type Difficulty = 'easy' | 'medium' | 'hard';

export interface LonLat {
  lon: number;
  lat: number;
}

/** Position with height in metres above sea level. */
export interface GeoPos extends LonLat {
  h: number;
}

/** Earth-centred cartesian vector in metres. */
export type Vec3 = [number, number, number];

export interface StrikeOrder {
  id: string;
  /** A site id or a defence id. */
  targetId: string;
  count: number;
  /** Seconds after Run starts. */
  startTime: number;
  /** Seconds between launches. */
  interval: number;
  /** Cruise and drone only. */
  waypoints?: LonLat[];
}

export interface ScenarioSite {
  id: string;
  kind: SiteKind;
  pos: LonLat;
  name?: string;
}

/** A sensor that does not see all round has two fans, and uses one at a time. */
export type FanNumber = 1 | 2;

/** The fans matter only when the kind's `sectorDeg` is under 360. */
export interface ScenarioDefence {
  id: string;
  kind: DefenceKind;
  pos: LonLat;
  mode: DefenceMode;
  /** Compass bearing of the middle of fan 1, degrees (0 north, 90 east). Missing means 0. */
  facingDeg?: number;
  /** The same for fan 2. Missing means opposite to fan 1. */
  facing2Deg?: number;
  /** The fan that is on when a run starts. Missing means 1. */
  fan?: FanNumber;
}

export interface ScenarioLauncher {
  id: string;
  kind: ThreatKind;
  pos: LonLat;
  orders: StrikeOrder[];
}

export interface Scenario {
  version: 1;
  name: string;
  seed: number;
  sites: ScenarioSite[];
  defences: ScenarioDefence[];
  launchers: ScenarioLauncher[];
  /** The numbers this scenario was made with. Pass it through `readCatalog` when loading untrusted data. */
  catalog?: Catalog;
}

// ---------------------------------------------------------------- catalogue

export interface SiteSpec {
  readonly name: string;
  readonly hp: number;
}

export type HitChances = Readonly<Record<ThreatKind, number>>;

export interface WeaponBase {
  readonly rangeKm: number;
  readonly minTargetKm: number;
  readonly maxTargetKm: number;
  /** Between two shots: of the same launcher, or of the gun. */
  readonly reloadS: number;
  /** Missiles on each launcher, or bursts for a gun. */
  readonly ammo: number;
  /** The most interceptors in the air at the same time, from all launchers together. */
  readonly channels: number;
  /** Per interceptor, or per burst for a gun. 0 means never engaged. */
  readonly hitChance: HitChances;
}

export interface MissileSpec extends WeaponBase {
  readonly type: 'missile';
  /** How many launchers stand around the battery, 1 to 8. */
  readonly launchers: number;
  readonly speed: number;
  readonly turnDegS: number;
}

export interface GunSpec extends WeaponBase {
  readonly type: 'gun';
}

export interface DefenceSpec {
  readonly name: string;
  readonly hp: number;
  readonly mastM: number;
  readonly sensorKm: number;
  /** Width of each of the sensor's two fans in degrees, 10 to 360; 360 sees all round and has no fans. */
  readonly sectorDeg: number;
  /** Seconds it takes to change from one fan to the other. */
  readonly fanSwitchS: number;
  readonly cost: number;
  readonly weapon: MissileSpec | GunSpec | null;
}

export interface ArcProfile {
  readonly type: 'arc';
  /** Apex height as a fraction of the ground distance. */
  readonly apexRatio: number;
  readonly maxApexKm: number;
  /** Radius of the random aim offset. */
  readonly scatterM: number;
}

export interface LowProfile {
  readonly type: 'low';
  readonly clearanceM: number;
  /** Largest height change in metres per second. */
  readonly climbRate: number;
}

export interface LauncherSpec {
  readonly name: string;
  readonly minReachKm: number;
  readonly maxReachKm: number;
  readonly flight: ArcProfile | LowProfile;
  readonly speed: number;
  readonly damage: number;
  readonly blastM: number;
  readonly maxPerOrder: number;
}

export interface Catalog {
  readonly sites: Readonly<Record<SiteKind, SiteSpec>>;
  readonly defences: Readonly<Record<DefenceKind, DefenceSpec>>;
  readonly launchers: Readonly<Record<ThreatKind, LauncherSpec>>;
}

export type CatalogGroup = 'site' | 'defence' | 'launcher';

/** Describes one editable number of the catalogue, for building a settings form. */
export interface CatalogField {
  readonly group: CatalogGroup;
  readonly kind: SiteKind | DefenceKind | ThreatKind;
  /** Path inside the kind's entry, such as `hp` or `weapon.hitChance.drone`. */
  readonly key: string;
  readonly label: string;
  /** The unit of the stored number; `min`, `max` and `step` are in it too. */
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** The unit the player reads and types, where it is not `unit`: speeds are shown in km/h. */
  readonly displayUnit?: string;
  /** Stored value times this is the value in `displayUnit`. */
  readonly factor?: number;
}

// ---------------------------------------------------------------- run state

export interface FlyingState {
  readonly id: number;
  /** A new object every time it changes, so it is safe to keep for trails. */
  readonly pos: Readonly<GeoPos>;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly speed: number;
}

export interface ThreatState extends FlyingState {
  readonly kind: ThreatKind;
  readonly launcherId: string;
  readonly orderId: string;
  readonly targetId: string;
  readonly seen: boolean;
  readonly priority: boolean;
  /** Interceptors in flight towards it. */
  readonly assigned: number;
  readonly timeToImpact: number;
}

export interface InterceptorState extends FlyingState {
  /** The kind of battery that fired it. */
  readonly kind: DefenceKind;
  readonly defenceId: string;
  /** Which of that battery's launchers it came from: 1 for the first. */
  readonly stand: number;
  readonly threatId: number;
  /** The kind of that threat, which stays known for the moment between its end and this one's. */
  readonly threatKind: ThreatKind;
  /** The hit chance it was fired with: the run's number, whatever the unit editor says by now. */
  readonly hitChance: number;
  /**
   * About how many seconds until it gets there, as if it already flew at full speed
   * straight at its threat. For the display only: no rule may depend on it.
   */
  readonly timeToTarget: number;
}

export interface DebrisState extends FlyingState {
  /** The kind of threat it came from. */
  readonly kind: ThreatKind;
}

export interface SiteState {
  readonly id: string;
  readonly kind: SiteKind;
  readonly name?: string;
  readonly pos: Readonly<GeoPos>;
  readonly hp: number;
  readonly maxHp: number;
  readonly alive: boolean;
}

/** One launcher of a missile battery. Red's launchers are `LauncherState`. */
export interface StandState {
  readonly pos: Readonly<GeoPos>;
  readonly ammo: number;
  /** Seconds until it can fire again. */
  readonly reload: number;
}

export interface DefenceState {
  readonly id: string;
  readonly kind: DefenceKind;
  readonly pos: Readonly<GeoPos>;
  readonly hp: number;
  readonly alive: boolean;
  readonly mode: DefenceMode;
  /** The launchers of a missile battery in the order of their numbers; none for a gun or a radar. */
  readonly stands: readonly StandState[];
  /** All that is left: on every launcher together, or bursts of a gun. */
  readonly ammo: number;
  /** Seconds until it can fire again: for a battery, until the next launcher that has missiles left can. */
  readonly reload: number;
  readonly busyChannels: number;
  /** The fan that is on or, during a switch, the one coming on; null when the sensor sees all round. */
  readonly fan: FanNumber | null;
  /** Seconds until that fan is on. Above 0 the unit's own sensor sees nothing and the unit does not fire. */
  readonly switching: number;
  /** Seconds a change of fan takes in this run, whatever the unit editor says by now. */
  readonly switchS: number;
}

export interface LauncherState {
  readonly id: string;
  readonly kind: ThreatKind;
  readonly pos: Readonly<GeoPos>;
  readonly launched: number;
  readonly remaining: number;
}

// ---------------------------------------------------------------- events

export type SkipReason = 'missingTarget' | 'outOfReach';
export type SelfDestructReason = 'threatGone' | 'outOfRange' | 'ground';

export interface DamageEntry {
  id: string;
  type: 'site' | 'defence';
  amount: number;
  /** Hit points left afterwards. */
  hp: number;
}

interface At {
  time: number;
  pos: GeoPos;
}

interface ThreatRef extends At {
  threatId: number;
  kind: ThreatKind;
}

export type SimEvent =
  | (ThreatRef & { type: 'launch'; launcherId: string; orderId: string; targetId: string })
  | (At & { type: 'orderSkipped'; launcherId: string; orderId: string; targetId: string; kind: ThreatKind; reason: SkipReason })
  | (ThreatRef & { type: 'detected'; defenceId: string })
  | (ThreatRef & { type: 'trackLost' })
  /** `helps` is the better placed battery that has its hands full and that this one stands in for. */
  | (ThreatRef & {
      type: 'interceptorLaunched';
      interceptorId: number;
      defenceId: string;
      defenceKind: DefenceKind;
      helps: string | null;
    })
  | (ThreatRef & { type: 'intercept'; by: 'interceptor' | 'gun'; defenceId: string; interceptorId: number | null })
  | (ThreatRef & { type: 'miss'; defenceId: string; interceptorId: number })
  /** `pos` is the threat aimed at, `from` is the gun (for tracers). */
  | (ThreatRef & { type: 'gunBurst'; defenceId: string; from: GeoPos })
  | (At & { type: 'selfDestruct'; interceptorId: number; defenceId: string; threatId: number; reason: SelfDestructReason })
  | (ThreatRef & { type: 'crashed'; targetId: string })
  | (ThreatRef & { type: 'impact'; launcherId: string; targetId: string; damage: DamageEntry[] })
  | (At & { type: 'siteDestroyed'; siteId: string; kind: SiteKind })
  | (At & { type: 'defenceDestroyed'; defenceId: string; kind: DefenceKind })
  | (At & { type: 'debrisLanded'; debrisId: number; kind: ThreatKind })
  | { type: 'finished'; time: number };

export type SimEventType = SimEvent['type'];

// ---------------------------------------------------------------- report

export interface ThreatTally {
  launched: number;
  destroyed: number;
  impacted: number;
  crashed: number;
}

export interface SiteReport {
  id: string;
  kind: SiteKind;
  hp: number;
  maxHp: number;
}

export interface Report {
  threats: Record<ThreatKind, ThreatTally>;
  interceptors: { fired: number; hits: number; misses: number };
  gun: { bursts: number; hits: number };
  sites: SiteReport[];
  score: number;
  stars: 0 | 1 | 2 | 3;
}

declare const SIM_SNAPSHOT: unique symbol;

/**
 * A saved moment of a run, from `Simulation.snapshot`. Opaque: all a host can do
 * with it is give it back to `restore` of the simulation that made it.
 */
export interface SimSnapshot {
  readonly [SIM_SNAPSHOT]: true;
}

/**
 * What a battery or gun is doing about the threats now, for the screen. Where it names a
 * threat, that is the one nearest to being shot at, and `is` the first thing in the way.
 */
export type FiringState =
  /** `noThreat`: nothing flying that it can hit. `engaging`: all of those have its own interceptor on the way. */
  | { is: 'destroyed' | 'holding' | 'empty' | 'noThreat' | 'engaging' }
  | { is: 'switching'; seconds: number }
  | ({ threatId: number; kind: ThreatKind } & (
      /** `firing`: it shoots at its next look, within a quarter of a second. */
      | { is: 'taken' | 'unseen' | 'channels' | 'firing' }
      /** The height above the ground or sea, and the limit it is past. */
      | { is: 'high' | 'low'; heightKm: number; limitKm: number }
      /** In a straight line from the battery. */
      | { is: 'far'; distanceKm: number; rangeKm: number }
      | { is: 'fan'; fan: FanNumber }
      | { is: 'reloading'; seconds: number }
    ));

export interface Simulation {
  readonly time: number;
  readonly finished: boolean;
  /** Flying only. */
  readonly threats: readonly ThreatState[];
  readonly interceptors: readonly InterceptorState[];
  readonly debris: readonly DebrisState[];
  readonly sites: readonly SiteState[];
  readonly defences: readonly DefenceState[];
  readonly launchers: readonly LauncherState[];
  advance(seconds: number): SimEvent[];
  nextScheduledLaunch(): number | null;
  setDefenceMode(id: string, mode: DefenceMode): void;
  /** Starts the change to the other fan. A change of mind at the same moment costs nothing. */
  switchFan(id: string, fan: FanNumber): void;
  setPriority(threatId: number, on: boolean): void;
  /**
   * Null for a unit without a weapon, or not there. `keepThreatId` is the threat of the last
   * answer: it is named again while no other is nearer to being shot at. Changes nothing.
   */
  firingState(defenceId: string, keepThreatId?: number): FiringState | null;
  /** Metres above the ground or sea, as the weapons measure it; null when it is not flying. */
  threatHeight(threatId: number): number | null;
  report(): Report;
  /** Everything about the run that can change, as it is now. Later steps do not change it. */
  snapshot(): SimSnapshot;
  /**
   * Puts the run back as it was at `snapshot()`, as often as wanted. The arrays
   * above stay the same arrays, and `sites`, `defences` and `launchers` keep their
   * objects; the flying objects are new ones with the same ids.
   */
  restore(snapshot: SimSnapshot): void;
}

// ---------------------------------------------------------------- planning

export type ProblemCode = 'missingTarget' | 'outOfReach' | 'overMaximum' | 'duplicateId' | 'badValue';

export interface Problem {
  code: ProblemCode;
  message: string;
  /** The id the problem is about: an order id, or the duplicated id. */
  id: string;
  launcherId?: string;
}
