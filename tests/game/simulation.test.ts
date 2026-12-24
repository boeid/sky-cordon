import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  createSimulation,
  flatTerrain,
  generateAttack,
  groundDistance,
  ridgeTerrain,
} from '../../src/game';
import type { Catalog, MissileSpec, Scenario, SimEvent } from '../../src/game';
import { HOME, at, defence, launcher, ofType, run, runToEnd, scenario, site, withHitChance } from './helpers';

/** Engages as usual but no roll ever succeeds. */
const NEVER_KILLS = withHitChance(1e-12);
const ALWAYS = withHitChance(1);
const flat = flatTerrain();

function ballisticOnCity(extra: Partial<Scenario> = {}): Scenario {
  return scenario({
    sites: [site('s')],
    launchers: [launcher('l', 'ballistic', at(200), 's')],
    ...extra,
  });
}

/** Six drones close together, coming at a battery that stands on the site. */
function drones(kind: 'shortRange' | 'gun' | 'mediumRange', count = 6): Scenario {
  return scenario({
    sites: [site('s')],
    defences: [defence('d', kind)],
    launchers: [launcher('l', 'drone', at(12), 's', { count, interval: 0.5 })],
  });
}

describe('arrival and damage', () => {
  it('lets a lone threat hit and damage its target by the catalogue amount', () => {
    const { sim, events } = run(ballisticOnCity());
    const [hit] = ofType(events, 'impact');
    expect(hit?.damage).toEqual([{ id: 's', type: 'site', amount: 60, hp: 40 }]);
    expect(sim.sites[0]?.hp).toBe(40);
    // T = (D + 2A) / speed with D = 200 km, A = 44 km and 5500 km/h.
    expect(hit?.time).toBeCloseTo(188.5, 0);
    expect(events[0]?.type).toBe('launch');
    expect(events.at(-1)?.type).toBe('finished');
    expect(ofType(events, 'finished')).toHaveLength(1);
    expect(sim.finished).toBe(true);
    expect(sim.advance(100)).toEqual([]);
    expect(sim.report()).toEqual({
      threats: {
        ballistic: { launched: 1, destroyed: 0, impacted: 1, crashed: 0 },
        cruise: { launched: 0, destroyed: 0, impacted: 0, crashed: 0 },
        drone: { launched: 0, destroyed: 0, impacted: 0, crashed: 0 },
        rocket: { launched: 0, destroyed: 0, impacted: 0, crashed: 0 },
      },
      interceptors: { fired: 0, hits: 0, misses: 0 },
      gun: { bursts: 0, hits: 0 },
      sites: [{ id: 's', kind: 'city', hp: 40, maxHp: 100 }],
      score: 40,
      stars: 2,
    });
  });

  it('gives half damage to everything else inside the blast', () => {
    const s = ballisticOnCity({
      sites: [site('s'), site('near', at(0.1), 'airfield'), site('far', at(0.4), 'power')],
      defences: [defence('d', 'radar', at(0.1, 270))],
    });
    const { sim } = run(s);
    expect(sim.sites.map((x) => x.hp)).toEqual([40, 120, 80]);
    expect(sim.defences[0]?.hp).toBe(30);
  });

  it('destroys sites and defences at zero hit points', () => {
    const s = scenario({
      sites: [site('s'), site('other', at(50, 0))],
      defences: [defence('d', 'radar', at(30, 0))],
      launchers: [
        launcher('a', 'ballistic', at(200), 's', { count: 2 }),
        launcher('b', 'ballistic', at(200), 'd'),
      ],
    });
    const { sim, events } = run(s);
    expect(ofType(events, 'siteDestroyed').map((e) => e.siteId)).toEqual(['s']);
    expect(ofType(events, 'defenceDestroyed').map((e) => e.defenceId)).toEqual(['d']);
    expect(sim.sites[0]).toMatchObject({ hp: 0, alive: false });
    expect(sim.defences[0]).toMatchObject({ hp: 0, alive: false });
    expect(sim.report().stars).toBe(1);
    expect(sim.report().score).toBe(50);
    expect(run(ballisticOnCity({ launchers: [launcher('a', 'ballistic', at(200), 's', { count: 2 })] })).sim.report().stars).toBe(0);
  });

  it('scatters rockets around the aim point', () => {
    const s = scenario({
      sites: [site('s')],
      launchers: [launcher('l', 'rocket', at(20), 's', { count: 24, interval: 0.1 })],
    });
    const hits = ofType(run(s).events, 'impact').map((e) => groundDistance(e.pos, HOME));
    expect(hits).toHaveLength(24);
    expect(Math.max(...hits)).toBeLessThanOrEqual(150.01);
    expect(Math.max(...hits)).toBeGreaterThan(60);
  });

  it('reports a threat that flies into a hillside', () => {
    const terrain = ridgeTerrain({ lon: at(20).lon, heightM: 4000, halfWidthM: 3000 });
    const s = scenario({ sites: [site('s')], launchers: [launcher('l', 'cruise', at(60), 's')] });
    const { sim, events } = run(s, CATALOG, terrain);
    expect(ofType(events, 'crashed')).toHaveLength(1);
    expect(ofType(events, 'impact')).toHaveLength(0);
    expect(sim.report().threats.cruise.crashed).toBe(1);
    expect(sim.report().stars).toBe(3);
  });
});

describe('seeing', () => {
  it('detects only once the threat is over the horizon', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('r', 'radar')],
      launchers: [launcher('l', 'cruise', at(100), 's')],
    });
    const { events } = run(s);
    const [seen] = ofType(events, 'detected');
    expect(ofType(events, 'detected')).toHaveLength(1);
    expect(seen?.defenceId).toBe('r');
    // Horizon for a 20 m mast and a 60 m high target is about 44 km.
    expect(groundDistance(seen!.pos, HOME)).toBeGreaterThan(42_000);
    expect(groundDistance(seen!.pos, HOME)).toBeLessThan(45_000);
  });

  it('loses the track three seconds after the last sensor goes', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('r', 'radar', at(5, 0))],
      launchers: [
        launcher('k', 'ballistic', at(100, 0), 'r'),
        launcher('l', 'drone', at(30), 's'),
      ],
    });
    const { events } = run(s);
    const gone = ofType(events, 'defenceDestroyed')[0]!.time;
    const lost = ofType(events, 'trackLost').find((e) => e.kind === 'drone')!;
    expect(lost.time - gone).toBeGreaterThan(2.4);
    expect(lost.time - gone).toBeLessThan(3.6);
  });
});

describe('shooting', () => {
  it('destroys the threat when the hit chance is 1, and leaves falling debris', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('d', 'mediumRange')],
      launchers: [launcher('l', 'cruise', at(100), 's')],
    });
    const sim = createSimulation(s, flat, ALWAYS);
    const events: SimEvent[] = [];
    while (ofType(events, 'intercept').length === 0) events.push(...sim.advance(0.05));
    const [kill] = ofType(events, 'intercept');
    expect(kill).toMatchObject({ by: 'interceptor', defenceId: 'd', kind: 'cruise' });
    expect(sim.threats).toHaveLength(0);
    expect(sim.debris).toHaveLength(8);
    const first = sim.debris[0]!;
    const startSpeed = first.speed;
    events.push(...sim.advance(200));
    expect(first.speed).toBeLessThan(startSpeed);
    expect(sim.debris).toHaveLength(0);
    expect(ofType(events, 'debrisLanded').length).toBeGreaterThan(0);
    expect(ofType(events, 'impact')).toHaveLength(0);
    expect(sim.sites[0]?.hp).toBe(100);
    expect(sim.report()).toMatchObject({ interceptors: { fired: 1, hits: 1, misses: 0 }, score: 100, stars: 3 });
  });

  it('never fires when the hit chance is 0', () => {
    const s = drones('shortRange');
    const { sim, events } = run(s, withHitChance(0));
    expect(ofType(events, 'interceptorLaunched')).toHaveLength(0);
    expect(ofType(events, 'impact')).toHaveLength(6);
    expect(sim.defences[0]?.ammo).toBe(16);
  });

  it('counts misses when the roll fails', () => {
    const { sim, events } = run(drones('shortRange', 1), NEVER_KILLS);
    expect(ofType(events, 'miss').length).toBeGreaterThan(0);
    expect(sim.report().interceptors.misses).toBe(ofType(events, 'miss').length);
    expect(sim.report().interceptors.hits).toBe(0);
    expect(ofType(events, 'impact')).toHaveLength(1);
  });

  it('respects channels, reload time and ammunition with a single launcher', () => {
    const w = CATALOG.defences.shortRange.weapon as MissileSpec;
    const short = NEVER_KILLS.defences.shortRange;
    const catalog: Catalog = {
      ...NEVER_KILLS,
      defences: {
        ...NEVER_KILLS.defences,
        shortRange: { ...short, weapon: { ...w, launchers: 1, ammo: 5, channels: 2, hitChance: short.weapon!.hitChance } },
      },
    };
    const sim = createSimulation(drones('shortRange'), flat, catalog);
    const events: SimEvent[] = [];
    let mostBusy = 0;
    while (!sim.finished) {
      events.push(...sim.advance(0.05));
      const d = sim.defences[0]!;
      mostBusy = Math.max(mostBusy, d.busyChannels);
      expect(d.busyChannels).toBe(sim.interceptors.length);
      expect(d.reload).toBeGreaterThanOrEqual(0);
      expect(d.reload).toBeLessThanOrEqual(2);
    }
    const shots = ofType(events, 'interceptorLaunched').map((e) => e.time);
    expect(shots).toHaveLength(5);
    expect(mostBusy).toBe(2);
    for (let i = 1; i < shots.length; i++) expect(shots[i]! - shots[i - 1]!).toBeGreaterThanOrEqual(2 - 1e-9);
    expect(sim.defences[0]?.ammo).toBe(0);
  });

  it('holds fire in hold mode until told otherwise', () => {
    const s = drones('shortRange', 1);
    s.defences[0]!.mode = 'hold';
    const sim = createSimulation(s, flat, ALWAYS);
    expect(ofType(sim.advance(60), 'interceptorLaunched')).toHaveLength(0);
    expect(sim.threats[0]?.seen).toBe(true);
    sim.setDefenceMode('d', 'auto');
    expect(sim.defences[0]?.mode).toBe('auto');
    expect(ofType(sim.advance(1), 'interceptorLaunched')).toHaveLength(1);
  });

  it('sends two interceptors at a priority threat', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('a', 'mediumRange'), defence('b', 'mediumRange', at(1, 0))],
      launchers: [launcher('l', 'cruise', at(100), 's')],
    });
    const shotsBefore = (priority: boolean): { assigned: number; batteries: number } => {
      const sim = createSimulation(s, flat, ALWAYS);
      sim.advance(1);
      sim.setPriority(sim.threats[0]!.id, priority);
      while (sim.interceptors.length === 0) sim.advance(0.05);
      sim.advance(0.3);
      return { assigned: sim.threats[0]!.assigned, batteries: new Set(sim.interceptors.map((i) => i.defenceId)).size };
    };
    expect(shotsBefore(false)).toEqual({ assigned: 1, batteries: 1 });
    expect(shotsBefore(true)).toEqual({ assigned: 2, batteries: 2 });
  });

  it('shoots the priority threat first', () => {
    const s = drones('shortRange', 3);
    s.defences[0]!.mode = 'hold';
    const sim = createSimulation(s, flat, ALWAYS);
    sim.advance(60); // all three are inside the 10 km range
    const last = sim.threats[2]!;
    sim.setPriority(last.id, true);
    expect(last.priority).toBe(true);
    sim.setDefenceMode('d', 'auto');
    expect(ofType(sim.advance(1), 'interceptorLaunched')[0]?.threatId).toBe(last.id);
  });

  it('destroys the second interceptor once its threat is gone', () => {
    const s = drones('shortRange', 1);
    const sim = createSimulation(s, flat, ALWAYS);
    sim.advance(0.01);
    sim.advance(1);
    sim.setPriority(sim.threats[0]!.id, true);
    const events = runToEnd(sim);
    expect(ofType(events, 'selfDestruct').map((e) => e.reason)).toEqual(['threatGone']);
    expect(sim.defences[0]?.busyChannels).toBe(0);
  });

  it('fires one gun burst a second', () => {
    const { sim, events } = run(drones('gun', 1), NEVER_KILLS);
    const bursts = ofType(events, 'gunBurst');
    expect(bursts.length).toBeGreaterThan(20);
    for (let i = 1; i < bursts.length; i++) expect(bursts[i]!.time - bursts[i - 1]!.time).toBeCloseTo(1, 6);
    expect(groundDistance(bursts[0]!.pos, HOME)).toBeLessThanOrEqual(3_000);
    expect(sim.defences[0]?.ammo).toBe(80 - bursts.length);
    expect(sim.report().gun).toEqual({ bursts: bursts.length, hits: 0 });
  });

  it('can kill with the gun', () => {
    const sim = createSimulation(drones('gun', 3), flat, ALWAYS);
    const events: SimEvent[] = [];
    while (!sim.finished) {
      events.push(...sim.advance(0.05));
      expect(sim.threats.every((t) => ofType(events, 'intercept').every((e) => e.threatId !== t.id))).toBe(true);
    }
    expect(ofType(events, 'intercept').map((e) => e.by)).toEqual(['gun', 'gun', 'gun']);
    expect(sim.report().gun).toEqual({ bursts: 3, hits: 3 });
    expect(sim.report().threats.drone.destroyed).toBe(3);
  });

  it('only shoots inside its target height band', () => {
    const s = scenario({
      sites: [site('s')],
      // The threat comes from the east: the fan has to look that way.
      defences: [{ ...defence('h', 'highAltitude'), facingDeg: 90 }],
      launchers: [launcher('l', 'ballistic', at(400), 's')],
    });
    const [shot] = ofType(run(s, ALWAYS).events, 'interceptorLaunched');
    expect(shot).toBeDefined();
    const sim = createSimulation(s, flat, ALWAYS);
    sim.advance(shot!.time);
    const h = sim.threats[0]!.pos.h;
    expect(h).toBeGreaterThan(19_000);
    expect(h).toBeLessThanOrEqual(150_000);
  });

  it('measures the height band above high ground', () => {
    const s = drones('gun', 1);
    const { events } = run(s, ALWAYS, flatTerrain(4000));
    expect(ofType(events, 'intercept')).toHaveLength(1);
  });

  // Aiming with the momentary closing speed would send the interceptor away down the track.
  it.each(['mediumRange', 'shortRange'] as const)('%s catches a crossing cruise missile', (kind) => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('d', kind, at(5, 90))],
      launchers: [launcher('l', 'cruise', at(100, 0), 's')],
    });
    const { events } = run(s, ALWAYS);
    expect(ofType(events, 'intercept')).toHaveLength(1);
    expect(ofType(events, 'interceptorLaunched')).toHaveLength(1);
  });

  it.each(['cruise', 'drone', 'rocket'] as const)('a long-range battery never fires at a %s threat', (kind) => {
    const from = at(kind === 'rocket' ? 30 : 100);
    const s = scenario({
      sites: [site('s')],
      // Looking straight at it, with a radar beside it that sees all round.
      defences: [{ ...defence('d', 'longRange'), facingDeg: 90 }, defence('r', 'radar', at(2, 0))],
      launchers: [launcher('l', kind, from, 's', { count: 3, interval: 5 })],
    });
    const { sim, events } = run(s, ALWAYS);
    expect(ofType(events, 'detected').length).toBeGreaterThan(0);
    expect(ofType(events, 'interceptorLaunched')).toEqual([]);
    expect(sim.defences[0]?.ammo).toBe(16);
    // The same with the untouched numbers.
    expect(ofType(run(s).events, 'interceptorLaunched')).toEqual([]);
  });

  it('a long-range battery still fires at a ballistic missile', () => {
    const s = scenario({
      sites: [site('s')],
      defences: [{ ...defence('d', 'longRange'), facingDeg: 90 }],
      launchers: [launcher('l', 'ballistic', at(300), 's')],
    });
    expect(CATALOG.defences.longRange.weapon?.hitChance).toEqual({ ballistic: 0.95, cruise: 0, drone: 0, rocket: 0 });
    expect(ofType(run(s).events, 'interceptorLaunched').length).toBeGreaterThan(0);
    expect(ofType(run(s, ALWAYS).events, 'intercept')).toHaveLength(1);
  });

  it.each(['ballistic', 'rocket'] as const)('a medium battery catches a %s threat', (kind) => {
    const s = scenario({
      sites: [site('s')],
      defences: [defence('m', 'mediumRange'), defence('r', 'radar', at(2, 0))],
      launchers: [launcher('l', kind, at(kind === 'rocket' ? 30 : 300), 's', { count: 4, interval: 5 })],
    });
    expect(ofType(run(s, ALWAYS).events, 'intercept')).toHaveLength(4);
  });
});

describe('orders and clock', () => {
  it('skips orders that cannot be flown, once each', () => {
    const s = scenario({
      sites: [site('s')],
      launchers: [
        launcher('gone', 'drone', at(20), 'nothing'),
        launcher('far', 'rocket', at(100), 's'),
        launcher('near', 'ballistic', at(20), 's', { startTime: 500 }),
      ],
    });
    const sim = createSimulation(s, flat);
    expect(sim.nextScheduledLaunch()).toBeNull();
    const events = sim.advance(1000);
    expect(ofType(events, 'orderSkipped').map((e) => [e.orderId, e.reason])).toEqual([
      ['gone-o', 'missingTarget'],
      ['far-o', 'outOfReach'],
      ['near-o', 'outOfReach'],
    ]);
    expect(events.map((e) => e.type)).toEqual(['orderSkipped', 'orderSkipped', 'orderSkipped', 'finished']);
    expect(sim.launchers.map((l) => l.remaining)).toEqual([0, 0, 0]);
  });

  it('launches on schedule and tracks what is left', () => {
    const s = scenario({
      sites: [site('s')],
      launchers: [launcher('l', 'drone', at(20), 's', { count: 30, startTime: 10, interval: 4 })],
    });
    const sim = createSimulation(s, flat);
    expect(sim.launchers[0]).toMatchObject({ launched: 0, remaining: 16 });
    expect(sim.nextScheduledLaunch()).toBe(10);
    expect(sim.advance(9.95)).toEqual([]);
    expect(ofType(sim.advance(sim.nextScheduledLaunch()! - sim.time), 'launch')[0]?.time).toBe(10);
    expect(sim.nextScheduledLaunch()).toBe(14);
    sim.advance(8);
    expect(sim.launchers[0]).toMatchObject({ launched: 3, remaining: 13 });
  });

  it('copes with very large and very small advances', () => {
    const late = scenario({
      sites: [site('s')],
      launchers: [launcher('l', 'ballistic', at(200), 's', { startTime: 1_000_000 })],
    });
    const sim = createSimulation(late, flat);
    expect(ofType(sim.advance(1_000_000), 'launch')).toHaveLength(1);
    const events = sim.advance(1_000_000);
    expect(events.map((e) => e.type)).toEqual(['impact', 'finished']);
    expect(sim.time).toBe(2_000_000);
    const tiny = createSimulation(ballisticOnCity(), flat);
    for (let i = 0; i < 100; i++) tiny.advance(0.01);
    expect(tiny.time).toBeCloseTo(1, 9);
    expect(tiny.advance(-5)).toEqual([]);
    expect(tiny.advance(Number.NaN)).toEqual([]);
  });

  it('keeps the same object for a threat while it flies', () => {
    const sim = createSimulation(ballisticOnCity(), flat);
    sim.advance(1);
    const threat = sim.threats[0]!;
    const list = sim.threats;
    const before = threat.pos;
    sim.advance(10);
    expect(sim.threats).toBe(list);
    expect(sim.threats[0]).toBe(threat);
    expect(threat.pos).not.toBe(before);
    expect(threat.timeToImpact).toBeCloseTo(188.5 - 11, 0);
    expect(threat.pitchDeg).toBeGreaterThan(0);
    expect(threat.headingDeg).toBeCloseTo(270, 0);
    expect(threat.speed).toBeGreaterThan(1000);
  });

  it('is deterministic, however the time is sliced', () => {
    const base = scenario({
      seed: 99,
      sites: [site('s'), site('t', at(8, 0), 'power')],
      defences: [
        defence('r', 'radar'),
        defence('a', 'mediumRange', at(2, 0)),
        defence('b', 'shortRange', at(1)),
        defence('c', 'gun', at(0.5)),
      ],
      launchers: [
        launcher('v', 'rocket', at(30, 45), 's', { count: 12, interval: 2 }),
        launcher('w', 'cruise', at(90, 180), 't', { count: 4, interval: 6 }),
        launcher('x', 'drone', at(15, 300), 's', { count: 8, interval: 3 }),
      ],
    });
    const play = (chunk: number): { events: SimEvent[]; report: unknown } => {
      const sim = createSimulation(base, flat);
      const events: SimEvent[] = [];
      while (!sim.finished) events.push(...sim.advance(chunk));
      return { events, report: sim.report() };
    };
    const one = play(1);
    expect(play(1)).toEqual(one);
    for (const chunk of [0.05, 0.37, 7.3, 1000]) {
      const other = play(chunk);
      const upToEnd = (list: SimEvent[]): SimEvent[] => list.slice(0, list.findIndex((e) => e.type === 'finished') + 1);
      expect(upToEnd(other.events)).toEqual(upToEnd(one.events));
      expect(other.report).toEqual(one.report);
    }
    expect(ofType(one.events, 'intercept').length).toBeGreaterThan(0);
    expect(ofType(one.events, 'miss').length).toBeGreaterThan(0);
    const reseeded = createSimulation({ ...base, seed: 100 }, flat);
    expect(runToEnd(reseeded)).not.toEqual(one.events);
  });

  it('plays a generated attack to the end with consistent totals', () => {
    const base = scenario({
      seed: 3,
      sites: [site('s'), site('t', at(6, 0), 'airfield')],
      defences: [
        defence('r', 'radar'),
        defence('a', 'longRange', at(2, 0)),
        defence('h', 'highAltitude', at(3, 200)),
        defence('b', 'shortRange', at(1)),
        defence('c', 'gun', at(0.3)),
      ],
    });
    const { sim, events } = run(generateAttack(base, 'medium', flat));
    expect(sim.finished).toBe(true);
    const r = sim.report();
    let launched = 0;
    for (const t of Object.values(r.threats)) {
      expect(t.destroyed + t.impacted + t.crashed).toBe(t.launched);
      launched += t.launched;
    }
    expect(launched).toBe(50);
    expect(r.interceptors.fired).toBe(ofType(events, 'interceptorLaunched').length);
    const resolved = ofType(events, 'miss').length + r.interceptors.hits + ofType(events, 'selfDestruct').length;
    expect(resolved).toBe(r.interceptors.fired);
  });
});
