import { describe, expect, it } from 'vitest';

import { CATALOG_FIELDS, DEFAULT_CATALOG, getCatalogValue, toDisplayValue } from '../../src/game';
import { createStore } from '../../src/state';
import { resetUnit } from '../../src/ui/UnitEditor';
import {
  clampToField,
  holdMultiplier,
  parseEntry,
  speedField,
  stepValue,
  typedEntry,
} from '../../src/ui/editorValues';

const chance = { min: 0, max: 1, step: 0.01, key: 'weapon.hitChance.drone' };
const ammo = { min: 0, max: 9999, step: 1, key: 'weapon.ammo' };

describe('editor values', () => {
  it('keeps a value inside the bounds of its field', () => {
    expect(clampToField(chance, 3)).toBe(1);
    expect(clampToField(chance, -1)).toBe(0);
    expect(clampToField(ammo, 2.6)).toBe(3);
  });

  it('steps without binary noise', () => {
    expect(stepValue(chance, 0.29, 1)).toBe(0.3);
    expect(stepValue(chance, 0, -1)).toBe(0);
    expect(stepValue(ammo, 10, 1, 10)).toBe(20);
  });

  it('reads typed text, with a comma or a point', () => {
    expect(parseEntry(chance, ' 0,5 ')).toBe(0.5);
    expect(parseEntry(chance, '7')).toBe(1);
    expect(parseEntry(chance, '')).toBeNull();
    expect(parseEntry(chance, 'abc')).toBeNull();
    expect(parseEntry(chance, 'Infinity')).toBeNull();
  });

  it('goes faster the longer a button is held', () => {
    expect(holdMultiplier(0)).toBe(1);
    expect(holdMultiplier(20)).toBe(10);
    expect(holdMultiplier(100)).toBe(50);
  });

  it('accepts the default of every catalogue field unchanged, as the player sees it', () => {
    for (const field of CATALOG_FIELDS) {
      const value = getCatalogValue(DEFAULT_CATALOG, field);
      // Typing the number on screen gives the stored number back, speeds in km/h included.
      const typed = typedEntry(field, String(toDisplayValue(field, value)));
      expect(typed, `${field.kind} ${field.key}`).toBeCloseTo(value, 9);
      expect(toDisplayValue(field, typed!)).toBe(toDisplayValue(field, value));
    }
  });

  it('resets one kind and leaves the others edited', () => {
    const data = new Map<string, string>();
    const store = createStore({
      loadHeightField: async () => ({ heightAt: () => 0 }),
      storage: {
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
        removeItem: (k) => void data.delete(k),
      },
    });
    for (const field of CATALOG_FIELDS) {
      if (field.key === 'hp') store.setCatalogValue(field, 7);
    }
    store.setCatalogName('defence', 'gun', 'Pea shooter');
    resetUnit(store, { group: 'defence', kind: 'gun' });
    expect(store.catalog.value.defences.gun).toEqual(DEFAULT_CATALOG.defences.gun);
    expect(store.catalog.value.defences.radar.hp).toBe(7);
  });
});

describe('the speed in a unit panel', () => {
  it("is a launcher's own speed, or the speed of a battery's interceptors", () => {
    for (const kind of Object.keys(DEFAULT_CATALOG.launchers)) {
      expect(speedField('launcher', kind)).toMatchObject({ group: 'launcher', kind, key: 'speed' });
    }
    for (const [kind, spec] of Object.entries(DEFAULT_CATALOG.defences)) {
      const field = speedField('defence', kind);
      if (spec.weapon && spec.weapon.type !== 'gun') expect(field).toMatchObject({ kind, key: 'weapon.speed' });
      else expect(field).toBeNull();
    }
    expect(speedField('site', 'city')).toBeNull();
  });
});
