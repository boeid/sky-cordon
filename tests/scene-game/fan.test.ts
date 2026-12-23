/** The drawing and the tap of a radar that sees a fan. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_CATALOG, bearing, destination, groundDistance } from '../../src/game';
import type { Catalog, Scenario } from '../../src/game';
import { facingTowards, hitFilter, tapAction } from '../../src/scene/game/actions';
import { fanPoints, labelDrop } from '../../src/scene/game/geometry';
import { iconKey, iconSize } from '../../src/scene/game/iconKeys';
import { ringLines } from '../../src/scene/game/overlays';
import { ringKey, ringSpecs } from '../../src/scene/game/rings';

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
  it('draw the sensor of a fan unit as a fan and leave its weapon ring a circle', () => {
    const rings = ringSpecs(scenario, DEFAULT_CATALOG, 'd1', 'selected');
    expect(rings.map((r) => [r.role, r.fan])).toEqual([
      ['sensor', { facingDeg: 90, sectorDeg: 120 }],
      ['weapon', undefined],
    ]);
    // No facing yet means north.
    expect(sensorOf('d2').fan).toEqual({ facingDeg: 0, sectorDeg: 120 });
  });

  it('draw a unit that sees all round as a circle, whatever it faces', () => {
    expect(sensorOf('d3').fan).toBeUndefined();
    expect(sensorOf('d1', withSector(360)).fan).toBeUndefined();
    expect(sensorOf('d1', withSector(200)).fan).toEqual({ facingDeg: 90, sectorDeg: 200 });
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
