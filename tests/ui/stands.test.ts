import { expect, it } from 'vitest';

import { DEFAULT_CATALOG } from '../../src/game';
import { loadText, missilesLeft, standBoxes } from '../../src/ui/stands';

const pos = { lon: 0, lat: 0, h: 0 };

it('says of each launcher what is left on it and whether it can fire', () => {
  const boxes = standBoxes([
    { pos, ammo: 4, reload: 0 },
    { pos, ammo: 1, reload: 3.2 },
    { pos, ammo: 0, reload: 2 },
    { pos, ammo: 2, reload: 0.05 },
  ]);
  expect(boxes.map((b) => [b.state, b.left, b.text, b.short])).toEqual([
    ['ready', 4, 'Ready', 'OK'],
    ['reloading', 1, '4 s', '4 s'],
    ['empty', 0, 'Empty', '-'],
    ['reloading', 2, '1 s', '1 s'],
  ]);
  expect(boxes.map((b) => b.label)).toEqual([
    'Launcher 1: 4 missiles left, ready',
    'Launcher 2: 1 missile left, reloading, 4 s',
    'Launcher 3: empty',
    'Launcher 4: 2 missiles left, reloading, 1 s',
  ]);
});

it('counts the missiles of all launchers together', () => {
  expect([16, 1, 0].map(missilesLeft)).toEqual([
    'Launchers: 16 missiles left',
    'Launchers: 1 missile left',
    'Launchers: 0 missiles left',
  ]);
});

it('says what a battery has in one line, for any number of launchers and missiles', () => {
  const weapon = DEFAULT_CATALOG.defences.longRange.weapon;
  expect(weapon?.type === 'missile' && loadText(weapon.launchers, weapon.ammo)).toBe('4 launchers, 4 missiles on each');
  expect(loadText(1, 12)).toBe('1 launcher, 12 missiles on it');
  expect(loadText(8, 1)).toBe('8 launchers, 1 missile on each');
  expect(loadText(1, 1)).toBe('1 launcher, 1 missile on it');
  expect(loadText(2, 0)).toBe('2 launchers, 0 missiles on each');
});
