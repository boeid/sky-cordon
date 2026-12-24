/** What the panels and the palette say about each unit, and the speeds in km/h. */
import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, getCatalogValue, toDisplayValue, toKmh, withCatalogValue } from '../../src/game';
import type { Catalog, CatalogField } from '../../src/game';
import { createStore } from '../../src/state';
import { closeTopLayer } from '../../src/ui/backButton';
import { canHit, capabilityLine, fanText, speedText, turnedFacing } from '../../src/ui/capabilities';
import { PANEL_SPEED_STEP_KMH, speedField, stepEntry, typedEntry } from '../../src/ui/editorValues';

const field = (kind: string, key: string): CatalogField =>
  CATALOG_FIELDS.find((f) => f.kind === kind && f.key === key)!;

const edit = (edits: [kind: string, key: string, value: number][], from: Catalog = DEFAULT_CATALOG): Catalog =>
  edits.reduce((catalog, [kind, key, value]) => withCatalogValue(catalog, field(kind, key), value), from);

const speedFields = CATALOG_FIELDS.filter((f) => f.displayUnit === 'km/h');

function makeStore() {
  const data = new Map<string, string>();
  return createStore({
    loadHeightField: async () => ({ heightAt: () => 0 }),
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    },
  });
}

describe('can hit', () => {
  it('lists every kind of threat with its chance, or "no"', () => {
    expect(canHit(DEFAULT_CATALOG.defences.longRange.weapon!).map((c) => `${c.name} ${c.text}`)).toEqual([
      'Ballistic 95%',
      'Cruise no',
      'Drone no',
      'Rocket no',
    ]);
  });

  it('follows edited numbers', () => {
    const catalog = edit([
      ['longRange', 'weapon.hitChance.ballistic', 0],
      ['longRange', 'weapon.hitChance.drone', 0.3],
      ['longRange', 'weapon.hitChance.rocket', 0.001],
    ]);
    const rows = canHit(catalog.defences.longRange.weapon!);
    expect(rows.map((c) => c.text)).toEqual(['no', 'no', '30%', '<1%']);
    expect(rows.map((c) => c.hits)).toEqual([false, false, true, true]);
  });
});

describe('the capability line of the palette', () => {
  const line = (group: 'site' | 'defence' | 'launcher', kind: never | string, catalog = DEFAULT_CATALOG): string =>
    capabilityLine(catalog, group, kind as never);

  it('says what each Blue unit hits, and what a battery is loaded with', () => {
    expect(line('defence', 'longRange')).toBe('hits ballistic, 4 \u00d7 4 missiles');
    expect(line('defence', 'highAltitude')).toBe('hits ballistic, 4 \u00d7 4 missiles');
    expect(line('defence', 'shortRange')).toBe('hits cruise, drone, rocket, 4 \u00d7 4 missiles');
    expect(line('defence', 'gun')).toBe('hits cruise, drone, rocket');
    expect(line('defence', 'radar')).toBe('no weapon, sees 300 km');
    expect(line('site', 'city')).toBe('100 hit points');
  });

  it('gives a Red launcher its speed in km/h and its reach', () => {
    expect(line('launcher', 'drone')).toBe('315 km/h, up to 1000 km');
    expect(line('launcher', 'cruise')).toBe('805 km/h, up to 1500 km');
    expect(line('launcher', 'ballistic')).toBe('5500 km/h, up to 2000 km');
    expect(line('launcher', 'rocket')).toBe('1980 km/h, up to 60 km');
  });

  it('follows edited numbers', () => {
    const catalog = edit([
      ['gun', 'weapon.hitChance.drone', 0],
      ['gun', 'weapon.hitChance.cruise', 0],
      ['gun', 'weapon.hitChance.rocket', 0],
      ['drone', 'speed', 100],
      ['drone', 'maxReachKm', 400],
      ['city', 'hp', 7],
      ['radar', 'sensorKm', 120],
    ]);
    expect(line('defence', 'gun', catalog)).toBe('hits nothing');
    const loaded = (launchers: number, ammo: number): string =>
      line('defence', 'longRange', edit([['longRange', 'weapon.launchers', launchers], ['longRange', 'weapon.ammo', ammo]]));
    expect(loaded(1, 12)).toBe('hits ballistic, 12 missiles');
    expect(loaded(8, 1)).toBe('hits ballistic, 8 \u00d7 1 missile');
    expect(line('launcher', 'drone', catalog)).toBe('360 km/h, up to 400 km');
    expect(line('site', 'city', catalog)).toBe('7 hit points');
    expect(line('defence', 'radar', catalog)).toBe('no weapon, sees 120 km');
  });
});

describe('the sector and facing in a panel', () => {
  const spec = DEFAULT_CATALOG.defences.longRange;

  it('are whole degrees', () => {
    expect(fanText(spec, {})).toEqual({ sector: '120\u00b0', facing: '0\u00b0' });
    expect(fanText(spec, { facingDeg: 89.9 })).toEqual({ sector: '120\u00b0', facing: '90\u00b0' });
    // Never "360": that is north.
    expect(fanText(spec, { facingDeg: 359.8 })!.facing).toBe('0\u00b0');
  });

  it('are left out for a unit that sees all round', () => {
    expect(fanText(DEFAULT_CATALOG.defences.gun, { facingDeg: 90 })).toBeNull();
  });

  it('turn left and right round north', () => {
    expect(turnedFacing({}, -15)).toBe(345);
    expect(turnedFacing({ facingDeg: 350 }, 15)).toBe(5);
  });

  it('are those of the chosen fan, and so are the turns', () => {
    const unit = { facingDeg: 10, facing2Deg: 200, fan: 2 } as const;
    expect(fanText(spec, unit)!.facing).toBe('200\u00b0');
    expect(turnedFacing(unit, 15)).toBe(215);
    // A second fan with no bearing of its own looks the other way.
    expect(turnedFacing({ facingDeg: 10, fan: 2 }, -15)).toBe(175);
  });
});

describe('speeds on screen', () => {
  it('are whole km/h, by the shared conversion', () => {
    expect(speedText(315 / 3.6)).toBe('315 km/h');
    expect(speedText(1700)).toBe('6120 km/h');
    expect(speedFields.map((f) => f.key)).toContain('weapon.speed');
    for (const f of speedFields) {
      const stored = getCatalogValue(DEFAULT_CATALOG, f);
      expect(speedText(stored)).toBe(`${toDisplayValue(f, stored)} km/h`);
    }
  });

  it('step by 10 km/h in a unit panel and by 1 in the unit editor', () => {
    const drone = speedField('launcher', 'drone')!;
    const stored = getCatalogValue(DEFAULT_CATALOG, drone);
    expect(toKmh(stepEntry(drone, stored, 1, 1, PANEL_SPEED_STEP_KMH))).toBe(325);
    expect(toKmh(stepEntry(drone, stored, -1, 10, PANEL_SPEED_STEP_KMH))).toBe(215);
    expect(toKmh(stepEntry(drone, stored, 1))).toBe(316);
  });

  it('read back as typed after being stored and loaded again', () => {
    for (const f of speedFields) {
      for (const kmh of [4, 100, 315, 805, 1001, 5500, 35_999]) {
        const catalog = withCatalogValue(DEFAULT_CATALOG, f, typedEntry(f, String(kmh))!);
        const loaded = JSON.parse(JSON.stringify(catalog)) as Catalog;
        expect(toKmh(getCatalogValue(loaded, f)), `${f.kind} ${f.key} ${kmh}`).toBe(kmh);
      }
    }
  });

  it('keep typed entries whole and inside the bounds', () => {
    const cruise = speedField('launcher', 'cruise')!;
    expect(toKmh(typedEntry(cruise, '900,4')!)).toBe(900);
    expect(typedEntry(cruise, '900.4')).toBe(900 / 3.6);
    expect(toKmh(typedEntry(cruise, '0')!)).toBe(4);
    expect(toKmh(typedEntry(cruise, '999999')!)).toBe(36_000);
    expect(typedEntry(cruise, 'fast')).toBeNull();
  });

  it('leave other numbers as they are stored', () => {
    const climb = field('cruise', 'flight.climbRate');
    expect(climb.displayUnit).toBeUndefined();
    expect(stepEntry(climb, 60, 1)).toBe(61);
    expect(typedEntry(climb, '12.5')).toBe(12.5);
    expect(typedEntry(field('gun', 'weapon.ammo'), '2.6')).toBe(3);
  });
});

describe('the back button with the face tool armed', () => {
  const overlay = {
    editor: false,
    menu: false,
    timeline: false,
    closeEditor: () => undefined,
    closeMenu: () => undefined,
    closeTimeline: () => undefined,
  };

  it('puts the tool away first and keeps the unit selected', () => {
    const store = makeStore();
    const id = store.place('defence', 'longRange', { lon: 10, lat: 45 })!;
    store.setTool({ type: 'face', id });
    expect(closeTopLayer(store, overlay)).toBe(true);
    expect(store.tool.value).toEqual({ type: 'none' });
    expect(store.selection.value).toEqual({ type: 'defence', id });
    expect(closeTopLayer(store, overlay)).toBe(true);
    expect(store.selection.value).toBeNull();
    expect(closeTopLayer(store, overlay)).toBe(false);
  });
});
