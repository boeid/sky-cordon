import { describe, expect, it } from 'vitest';

import { DEFAULT_CATALOG } from '../../src/game';
import type { Scenario, SimEvent } from '../../src/game';
import { effectsFor, effectsOfBatch, spotOf, spriteAt } from '../../src/scene/game/effectSpecs';
import { unitNames } from '../../src/scene/game/names';
import { MAX_RING_M, ringKey, ringSpecs } from '../../src/scene/game/rings';

const pos = { lon: 10, lat: 45 };
const scenario: Scenario = {
  version: 1,
  name: 'test',
  seed: 1,
  sites: [{ id: 's1', kind: 'city', pos, name: 'Harbor Town' }],
  defences: [
    { id: 'd1', kind: 'radar', pos, mode: 'auto' },
    { id: 'd2', kind: 'gun', pos, mode: 'auto' },
    { id: 'd3', kind: 'gun', pos, mode: 'auto' },
  ],
  launchers: [{ id: 'l1', kind: 'drone', pos, orders: [] }],
};

describe('range rings', () => {
  it('are drawn for the selected unit only, unless all are wanted', () => {
    expect(ringSpecs(scenario, DEFAULT_CATALOG, null, 'selected')).toEqual([]);
    expect(ringSpecs(scenario, DEFAULT_CATALOG, 's1', 'selected')).toEqual([]);
    expect(ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected').map((r) => r.role)).toEqual(['sensor']);
    expect(ringSpecs(scenario, DEFAULT_CATALOG, 'd2', 'selected').map((r) => r.role)).toEqual(['sensor', 'weapon']);
    expect(ringSpecs(scenario, DEFAULT_CATALOG, 'l1', 'selected').map((r) => r.role)).toEqual(['min', 'max']);
    const all = ringSpecs(scenario, DEFAULT_CATALOG, 'l1', 'all');
    expect(all).toHaveLength(7);
    expect(all.filter((r) => r.selected)).toHaveLength(2);
  });

  it('change their key when what they draw changes, and not otherwise', () => {
    const key = ringKey(ringSpecs(scenario, DEFAULT_CATALOG, 'd2', 'selected'));
    expect(ringKey(ringSpecs({ ...scenario }, DEFAULT_CATALOG, 'd2', 'selected'))).toBe(key);
    expect(ringKey(ringSpecs(scenario, DEFAULT_CATALOG, 'd3', 'selected'))).not.toBe(key);
  });

  it('stay within what a globe can show', () => {
    const huge = {
      ...DEFAULT_CATALOG,
      defences: { ...DEFAULT_CATALOG.defences, radar: { ...DEFAULT_CATALOG.defences.radar, sensorKm: 1e9 } },
    };
    expect(ringSpecs(scenario, huge, 'd1', 'selected')[0]!.radiusM).toBe(MAX_RING_M);
  });
});

describe('unit names', () => {
  it('uses a given name, else the kind, numbered when there are several', () => {
    const names = unitNames(scenario, DEFAULT_CATALOG);
    expect(names.get('s1')).toBe('Harbor Town');
    expect(names.get('d1')).toBe('Radar station');
    expect(names.get('d2')).toBe('Gun battery 1');
    expect(names.get('d3')).toBe('Gun battery 2');
  });
});

describe('effects', () => {
  const at = { lon: 1, lat: 2, h: 3 };
  const ref = { time: 0, pos: at, threatId: 1, kind: 'drone' } as const;
  const launch: SimEvent = { ...ref, type: 'launch', launcherId: 'l1', orderId: 'o1', targetId: 's1' };
  const impact: SimEvent = { ...ref, type: 'impact', launcherId: 'l1', targetId: 's1', damage: [] };

  it('follow the events of the run', () => {
    expect(effectsFor(launch).map((e) => e.type)).toEqual(['sprite']);
    expect(effectsFor(impact).map((e) => e.type)).toEqual(['sprite', 'sprite', 'ring', 'scorch']);
    expect(effectsFor({ type: 'finished', time: 1 })).toEqual([]);
  });

  it('limits a long batch but keeps every scorch mark', () => {
    const batch = [...Array<SimEvent>(50).fill(impact), ...Array<SimEvent>(500).fill(launch)];
    const effects = effectsOfBatch(batch, 20);
    expect(effects.filter((e) => e.type === 'scorch')).toHaveLength(50);
    expect(effects.filter((e) => e.type !== 'scorch')).toHaveLength(20);
  });

  it('show one launch flash at a place, however many launch from there', () => {
    const [flash] = effectsFor(launch);
    // Another missile from the same spot, to another target and so at another height.
    const again: SimEvent = { ...launch, threatId: 2, orderId: 'o2', pos: { ...at, h: 200 } };
    const elsewhere: SimEvent = { ...launch, threatId: 3, launcherId: 'l2', pos: { lon: 1.01, lat: 2, h: 3 } };
    expect(spotOf(effectsFor(again)[0]!)).toBe(spotOf(flash!));
    expect(spotOf(effectsFor(elsewhere)[0]!)).not.toBe(spotOf(flash!));
    // Of a batch, the newest at each place.
    expect(effectsOfBatch([launch, elsewhere, launch, again], 20)).toEqual([...effectsFor(elsewhere), ...effectsFor(again)]);
    // Bursts may lie on each other.
    expect(effectsOfBatch([impact, impact], 20).filter((e) => e.type === 'sprite')).toHaveLength(4);
  });

  it('grow, fade and end', () => {
    const spec = { durationMs: 1000, from: 1, to: 3 };
    expect(spriteAt(spec, 0)).toEqual({ scale: 1, alpha: 1 });
    expect(spriteAt(spec, 700)!.scale).toBeGreaterThan(2);
    expect(spriteAt(spec, 700)!.alpha).toBeCloseTo(0.5);
    expect(spriteAt(spec, 1000)).toBeNull();
  });
});
