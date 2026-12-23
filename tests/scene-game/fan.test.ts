/** The drawing and the tap of a radar that sees a fan. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_CATALOG, bearing, destination, groundDistance } from '../../src/game';
import type { Catalog, Scenario } from '../../src/game';
import { facingTowards, hitFilter, tapAction } from '../../src/scene/game/actions';
import { fanPoints, labelDrop } from '../../src/scene/game/geometry';
import { iconKey, iconSize } from '../../src/scene/game/iconKeys';
import { fanNames, ringLines } from '../../src/scene/game/overlays';
import { fanKey, pointerDeg, ringKey, ringSpecs } from '../../src/scene/game/rings';
import type { FanNow } from '../../src/scene/game/rings';
import { toolMessage } from '../../src/ui/ToolBanner';

const pos = { lon: 10, lat: 45 };
const scenario: Scenario = {
  version: 1,
  name: 'test',
  seed: 1,
  sites: [],
  defences: [
    { id: 'd1', kind: 'longRange', pos, mode: 'auto', facingDeg: 90 },
    { id: 'd2', kind: 'highAltitude', pos, mode: 'auto' },
    { id: 'd3', kind: 'mediumRange', pos, mode: 'auto', facingDeg: 90 },
  ],
  launchers: [],
};

const withSector = (sectorDeg: number): Catalog => ({
  ...DEFAULT_CATALOG,
  defences: { ...DEFAULT_CATALOG.defences, longRange: { ...DEFAULT_CATALOG.defences.longRange, sectorDeg } },
});

const sensorOf = (id: string, catalog = DEFAULT_CATALOG, s = scenario) =>
  ringSpecs(s, catalog, id, 'selected').find((r) => r.role === 'sensor')!;

describe('the rings of a fan', () => {
  it('draw both fans of a selected fan unit and leave its weapon ring a circle', () => {
    const rings = ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected');
    expect(rings.map((r) => [r.role, r.fan])).toEqual([
      ['sensor', { facingDeg: 90, sectorDeg: 120, number: 1, look: 'on' }],
      ['sensor', { facingDeg: 270, sectorDeg: 120, number: 2, look: 'off' }],
      ['weapon', undefined],
    ]);
    // No facing yet means north.
    expect(sensorOf('d2').fan).toMatchObject({ facingDeg: 0, sectorDeg: 120 });
  });

  it('draw the chosen fan as the one that is on', () => {
    const second = { ...scenario, defences: [{ ...scenario.defences[0]!, facing2Deg: 200, fan: 2 as const }] };
    expect(ringSpecs(second, DEFAULT_CATALOG, 'd1', 'selected').slice(0, 2).map((r) => r.fan)).toMatchObject([
      { number: 2, look: 'on', facingDeg: 200 },
      { number: 1, look: 'off', facingDeg: 90 },
    ]);
  });

  it('draw a unit that sees all round as a circle, whatever it faces', () => {
    expect(sensorOf('d3').fan).toBeUndefined();
    expect(sensorOf('d1', withSector(360)).fan).toBeUndefined();
    expect(sensorOf('d1', withSector(200)).fan).toMatchObject({ facingDeg: 90, sectorDeg: 200 });
  });

  it('are redrawn when the fan turns or changes its width', () => {
    const key = ringKey([sensorOf('d1')]);
    const turned = { ...scenario, defences: [{ ...scenario.defences[0]!, facingDeg: 105 }] };
    expect(ringKey([sensorOf('d1', DEFAULT_CATALOG, turned)])).not.toBe(key);
    expect(ringKey([sensorOf('d1', withSector(100))])).not.toBe(key);
    expect(ringKey([sensorOf('d1')])).toBe(key);
  });

  it('run from the unit along the arc from one edge to the other', () => {
    const [center, ...arc] = fanPoints(pos, 100_000, 90, 120);
    expect(center).toEqual(pos);
    expect(bearing(pos, arc[0]!)).toBeCloseTo(30, 6);
    expect(bearing(pos, arc[arc.length - 1]!)).toBeCloseTo(150, 6);
    for (const p of arc) expect(groundDistance(pos, p)).toBeCloseTo(100_000, 0);
  });

  const now = (patch: Partial<FanNow> = {}): FanNow[] => [
    { id: 'd1', fan: 1, switching: 0, alive: true, ...patch },
    { id: 'd2', fan: 1, switching: 0, alive: true },
    { id: 'd3', fan: null, switching: 0, alive: true },
  ];
  const looks = (selected: string | null, ranges: 'selected' | 'all', defences: FanNow[], watch = true) =>
    ringSpecs(scenario, DEFAULT_CATALOG, selected, ranges, { defences, watch })
      .filter((r) => r.fan)
      .map((r) => `${r.id} ${r.fan!.number} ${r.fan!.look}`);

  it('show quietly, during a run, where every unit nobody asked about looks', () => {
    expect(looks(null, 'selected', now())).toEqual(['d1 1 watch', 'd2 1 watch']);
    expect(looks('d1', 'selected', now())).toEqual(['d1 1 on', 'd1 2 off', 'd2 1 watch']);
    expect(looks(null, 'all', now())).toEqual(['d1 1 on', 'd1 2 off', 'd2 1 on', 'd2 2 off']);
    // Not on the report, and no weapon circles for units nobody asked about.
    expect(looks(null, 'selected', now(), false)).toEqual([]);
    const run = { defences: now(), watch: true };
    expect(ringSpecs(scenario, DEFAULT_CATALOG, null, 'selected', run).every((r) => r.role === 'sensor')).toBe(true);
  });

  it('show neither fan as on while the unit changes, and none for a destroyed one not asked about', () => {
    expect(looks('d1', 'selected', now({ fan: 2, switching: 4 }), false)).toEqual(['d1 2 off', 'd1 1 off']);
    expect(looks(null, 'selected', now({ fan: 2, switching: 4 }))).toEqual(['d1 2 off', 'd2 1 watch']);
    expect(looks(null, 'selected', now({ alive: false }))).toEqual(['d2 1 watch']);
    expect(looks('d1', 'selected', now({ alive: false }), false)).toEqual(['d1 1 off', 'd1 2 off']);
  });

  it('are redrawn when the fan changes, but not as its seconds run down', () => {
    expect(fanKey(now({ switching: 9 }))).toBe(fanKey(now({ switching: 2 })));
    for (const patch of [{ fan: 2 as const }, { switching: 2 }, { alive: false }]) {
      expect(fanKey(now(patch))).not.toBe(fanKey(now()));
    }
    const lit = ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected');
    const dark = ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected', { defences: now({ switching: 2 }), watch: false });
    expect(ringKey(dark)).not.toBe(ringKey(lit));
  });

  it('point the wedge at the icon where the fan that is on looks, and nowhere during a change', () => {
    const pointer = (id: string, defences: FanNow[] | null) => pointerDeg(scenario, DEFAULT_CATALOG, defences, id);
    expect(pointer('d1', null)).toBe(90);
    expect(pointer('d1', now({ fan: 2 }))).toBe(270);
    expect(pointer('d1', now({ fan: 2, switching: 1 }))).toBeNull();
    expect(pointer('d3', null)).toBeNull();
  });

  it('draw the fan that is not on thin and dashed, and name both fans of the selected unit', () => {
    const rings = ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected');
    const [on, off] = [ringLines([rings[0]!]), ringLines([rings[1]!])];
    expect(on.some((line) => line.dashed)).toBe(false);
    expect(off).toHaveLength(1);
    expect(off[0]!.dashed).toBe(true);
    expect(off[0]!.width).toBeLessThan(on[1]!.width);
    const names = fanNames(rings);
    expect(names.map((n) => [n.text, n.on])).toEqual([['Fan 1', true], ['Fan 2', false]]);
    expect(bearing(pos, names[0]!.pos)).toBeCloseTo(90, 6);
    expect(bearing(pos, names[1]!.pos)).toBeCloseTo(270, 6);
    expect(fanNames(ringSpecs(scenario, DEFAULT_CATALOG, null, 'all'))).toEqual([]);
  });

  it('say which fan the face tool points', () => {
    const second = { ...scenario, defences: [{ ...scenario.defences[0]!, fan: 2 as const }] };
    const signals = (s: Scenario) => ({ scenario: { value: s }, catalog: { value: DEFAULT_CATALOG } });
    const say = (s: Scenario) => toolMessage(signals(s) as never, { type: 'face', id: 'd1' });
    expect(say(scenario)).toBe('Tap the map where fan 1 should point');
    expect(say(second)).toBe('Tap the map where fan 2 should point');
  });

  it('are one line, edged in dark, and bolder than a plain sensor ring', () => {
    const fan = ringLines([sensorOf('d1')]);
    expect(fan).toHaveLength(2);
    expect(fan[0]!.points).toBe(fan[1]!.points);
    expect(fan[0]!.width).toBeGreaterThan(fan[1]!.width);
    expect(fan.every((line) => line.closed)).toBe(true);
    const circle = ringLines([sensorOf('d3')]);
    expect(circle).toHaveLength(1);
    expect(fan[1]!.width).toBeGreaterThan(circle[0]!.width);
  });
});

describe('the face tool', () => {
  const tool = { type: 'face', id: 'd1' } as const;

  it('takes the next tap as a place on the map, whatever stands there', () => {
    const ground = destination(pos, 250, 40_000);
    expect(hitFilter(tool)).toBeNull();
    expect(tapAction(tool, null, ground)).toEqual({ type: 'face', id: 'd1', pos: ground });
    // A tap on the sky leaves the tool armed.
    expect(tapAction(tool, null, null)).toEqual({ type: 'none' });
  });

  it('turns the unit towards that place', () => {
    for (const deg of [0, 90, 250]) {
      expect(facingTowards(scenario, 'd1', destination(pos, deg, 40_000))).toBeCloseTo(deg, 6);
    }
    expect(facingTowards(scenario, 'gone', pos)).toBeNull();
  });
});

describe('the facing mark', () => {
  it('has a picture of its own around the icon', () => {
    const id = { type: 'mark', mark: 'facing' } as const;
    expect(iconKey(id)).toBe('sc:mark:facing');
    expect(iconSize(id)).toBeGreaterThan(iconSize({ type: 'unit', group: 'defence', kind: 'longRange' }));
  });

  it('pushes the name down only while it points down the screen', () => {
    expect(labelDrop(28, null)).toBe(14);
    for (const up of [0, 1, -1.5]) expect(labelDrop(28, up)).toBe(14);
    for (const down of [Math.PI, -Math.PI, 2.5, -2.5]) expect(labelDrop(28, down)).toBeGreaterThan(14);
  });
});
