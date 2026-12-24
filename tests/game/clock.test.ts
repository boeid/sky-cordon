import { describe, expect, it } from 'vitest';
import { CATALOG, createSimulation, flatTerrain } from '../../src/game';
import type { Scenario, SimEvent, Simulation } from '../../src/game';
import { HOME, at, defence, launcher, ofType, run, scenario, site, withHitChance } from './helpers';

const hills = { heightAt: (lon: number, lat: number): number => 80 + 80 * Math.sin(lon * 60) * Math.cos(lat * 50) };

function busy(): Scenario {
  return scenario({
    seed: 4242,
    sites: [site('s'), site('t', at(8, 0), 'power')],
    defences: [
      defence('r', 'radar'),
      defence('a', 'mediumRange', at(2, 0)),
      defence('l', 'longRange', at(3, 90)),
      defence('b', 'shortRange', at(1)),
      defence('c', 'gun', at(0.5)),
    ],
    launchers: [
      launcher('v', 'rocket', at(30, 45), 's', { count: 12, interval: 2.03, startTime: 1.234 }),
      launcher('w', 'cruise', at(90, 180), 't', { count: 4, interval: 6 }),
      launcher('x', 'drone', at(15, 300), 's', { count: 8, interval: 3, startTime: 300 }),
      launcher('y', 'ballistic', at(250, 10), 'b', { count: 3, interval: 0, startTime: 60 }),
    ],
  });
}

/** Everything a host can see, as plain data. */
function snapshot(sim: Simulation): unknown {
  const fly = (o: { id: number; pos: unknown; headingDeg: number; pitchDeg: number; speed: number }): unknown =>
    [o.id, o.pos, o.headingDeg, o.pitchDeg, o.speed];
  return {
    time: sim.time,
    finished: sim.finished,
    threats: sim.threats.map((t) => [fly(t), t.seen, t.assigned, t.priority, t.timeToImpact]),
    interceptors: sim.interceptors.map((i) => [fly(i), i.threatId, i.defenceId]),
    debris: sim.debris.map(fly),
    sites: sim.sites.map((s) => [s.id, s.hp, s.alive]),
    defences: sim.defences.map((d) => [d.id, d.hp, d.alive, d.mode, d.ammo, d.reload, d.busyChannels, d.stands.map((s) => [s.ammo, s.reload])]),
    launchers: sim.launchers.map((l) => [l.id, l.launched, l.remaining]),
    next: sim.nextScheduledLaunch(),
    report: sim.report(),
  };
}

function play(total: number, chunks: readonly number[]): { events: SimEvent[]; state: unknown } {
  const sim = createSimulation(busy(), hills);
  const events: SimEvent[] = [];
  let left = Math.round(total * 100);
  for (let i = 0; left > 0; i++) {
    const c = Math.min(left, Math.round(chunks[i % chunks.length]! * 100));
    events.push(...sim.advance(c / 100));
    left -= c;
  }
  return { events, state: snapshot(sim) };
}

describe('chunking', () => {
  it.each([400, 600])('gives the same events and state for %d s however it is cut', (total) => {
    const whole = play(total, [total]);
    expect(whole.events.length).toBeGreaterThan(50);
    for (const chunks of [[0.05], [0.37, 3.1, 60], [0.01, 0.02, 59.99], [0.03, 0.01], [1]]) {
      const cut = play(total, chunks);
      expect(cut.events).toEqual(whole.events);
      expect(cut.state).toEqual(whole.state);
    }
  });

  it('returns events in time order with strictly rising ids', () => {
    const { events } = play(600, [600]);
    for (let i = 1; i < events.length; i++) expect(events[i]!.time).toBeGreaterThanOrEqual(events[i - 1]!.time);
    const ids = ofType(events, 'launch').map((e) => e.threatId);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });
});

describe('orders', () => {
  it('launches two orders due in the same step, in scenario order', () => {
    const s = scenario({
      sites: [site('s')],
      launchers: [
        launcher('a', 'drone', at(20), 's', { startTime: 5 }),
        launcher('b', 'cruise', at(60, 10), 's', { startTime: 5, count: 2, interval: 0 }),
      ],
    });
    const sim = createSimulation(s, flatTerrain());
    const launches = ofType(sim.advance(5), 'launch');
    expect(launches.map((e) => [e.launcherId, e.time])).toEqual([['a', 5], ['b', 5], ['b', 5]]);
    expect(new Set(sim.threats.map((t) => t.id)).size).toBe(3);
  });

  it('reaches the next launch when advanced by nextScheduledLaunch() - time, also off the step grid', () => {
    const s = scenario({
      sites: [site('s')],
      launchers: [launcher('a', 'drone', at(20), 's', { startTime: 1.02, count: 5, interval: 0.33 })],
    });
    const sim = createSimulation(s, flatTerrain());
    for (let n = 0; n < 5; n++) {
      const next = sim.nextScheduledLaunch()!;
      expect(ofType(sim.advance(next - sim.time), 'launch')).toHaveLength(1);
    }
    expect(sim.nextScheduledLaunch()).toBeNull();
  });

  it('is not affected by later edits to the scenario object', () => {
    const s = scenario({
      sites: [site('s', at(0))],
      launchers: [launcher('a', 'ballistic', at(200), 's', { startTime: 10 })],
    });
    const sim = createSimulation(s, flatTerrain());
    s.sites[0]!.pos.lon += 1;
    sim.advance(20);
    s.sites[0]!.pos.lon += 1;
    const events = sim.advance(1000);
    expect(ofType(events, 'impact')[0]?.damage).toHaveLength(1);
  });

  it('still flies at a target that is already destroyed, without damaging it again', () => {
    const s = scenario({
      sites: [site('s', HOME, 'power')],
      launchers: [launcher('a', 'ballistic', at(200), 's', { count: 4, interval: 3 })],
    });
    const { sim, events } = run(s);
    const hits = ofType(events, 'impact');
    expect(hits.map((e) => e.damage.map((d) => d.hp))).toEqual([[20], [0], [], []]);
    expect(ofType(events, 'siteDestroyed')).toHaveLength(1);
    expect(sim.sites[0]).toMatchObject({ hp: 0, alive: false });
    expect(sim.report()).toMatchObject({ score: 0, stars: 0 });
  });
});

describe('bookkeeping', () => {
  it.each([0.3, 1, 1e-12])('keeps every count consistent at every step (hit chance %d)', (chance) => {
    const catalog = withHitChance(chance);
    const sim = createSimulation(busy(), hills, catalog);
    const events: SimEvent[] = [];
    let sawZeroAfterMiss = false;
    const missed = new Set<number>();
    while (!sim.finished) {
      const now = sim.advance(0.05);
      events.push(...now);
      for (const e of ofType(now, 'miss')) missed.add(e.threatId);
      for (const d of sim.defences) {
        expect(d.ammo).toBeGreaterThanOrEqual(0);
        expect(d.busyChannels).toBe(sim.interceptors.filter((i) => i.defenceId === d.id).length);
        expect(d.busyChannels).toBeLessThanOrEqual(CATALOG.defences[d.kind].weapon?.channels ?? 0);
      }
      for (const t of sim.threats) {
        expect(t.assigned).toBe(sim.interceptors.filter((i) => i.threatId === t.id).length);
        expect(t.assigned).toBeLessThanOrEqual(1);
        if (missed.has(t.id) && t.assigned === 0) sawZeroAfterMiss = true;
      }
      const r = sim.report();
      const all = Object.values(r.threats);
      const sum = (k: 'launched' | 'destroyed' | 'impacted' | 'crashed'): number => all.reduce((n, t) => n + t[k], 0);
      expect(sum('launched')).toBe(sum('destroyed') + sum('impacted') + sum('crashed') + sim.threats.length);
    }
    const r = sim.report();
    expect(ofType(events, 'finished')).toHaveLength(1);
    expect(r.interceptors.fired).toBe(ofType(events, 'interceptorLaunched').length);
    expect(r.interceptors.hits + r.gun.hits).toBe(ofType(events, 'intercept').length);
    expect(r.interceptors.fired).toBe(
      r.interceptors.hits + r.interceptors.misses + ofType(events, 'selfDestruct').length,
    );
    expect(r.gun.bursts).toBe(ofType(events, 'gunBurst').length + r.gun.hits);
    for (const d of sim.defences) {
      const shots = ofType(events, 'interceptorLaunched').filter((e) => e.defenceId === d.id).length;
      const weapon = CATALOG.defences[d.kind].weapon;
      if (weapon?.type === 'missile') expect(d.ammo).toBe(weapon.launchers * weapon.ammo - shots);
    }
    if (chance < 1) {
      expect(sawZeroAfterMiss).toBe(true);
      const shots = ofType(events, 'interceptorLaunched').map((e) => e.threatId);
      expect(shots.length).toBeGreaterThan(new Set(shots).size); // some were engaged again
    }
    const left = sim.sites.reduce((n, s) => n + s.hp, 0);
    expect(r.score).toBe(Math.round((100 * left) / 180));
    const untouched = sim.sites.every((s) => s.hp === s.maxHp);
    expect(r.stars).toBe(untouched ? 3 : sim.sites.every((s) => s.hp > 0) ? 2 : left > 0 ? 1 : 0);
  });

  it('lets interceptors finish after their battery is destroyed', () => {
    const s = scenario({
      sites: [site('s', at(30, 180))],
      defences: [defence('m', 'mediumRange')],
      launchers: [
        launcher('k', 'ballistic', at(150, 0), 'm'),
        launcher('c', 'cruise', at(37, 90), 's'),
      ],
    });
    // The first shot must be in the air when the battery goes, so time the run from its own events.
    const catalog = withHitChance(1);
    const w = catalog.defences.mediumRange.weapon!;
    const only = {
      ...catalog,
      defences: {
        ...catalog.defences,
        mediumRange: {
          ...catalog.defences.mediumRange,
          weapon: { ...w, speed: 60, hitChance: { ballistic: 0, cruise: 1, drone: 0, rocket: 0 } },
        },
      },
    } as typeof catalog;
    const { sim, events } = run(s, only);
    const gone = ofType(events, 'defenceDestroyed')[0]!;
    const shots = ofType(events, 'interceptorLaunched');
    expect(shots.length).toBeGreaterThan(0);
    expect(shots[0]!.time).toBeLessThan(gone.time);
    expect(shots.every((e) => e.time <= gone.time)).toBe(true);
    const ends = [...ofType(events, 'miss'), ...ofType(events, 'selfDestruct'), ...ofType(events, 'intercept')];
    expect(ends).toHaveLength(shots.length);
    expect(Math.max(...ends.map((e) => e.time))).toBeGreaterThan(gone.time);
    expect(sim.defences[0]).toMatchObject({ alive: false, busyChannels: 0 });
    expect(sim.finished).toBe(true);
  });
});
