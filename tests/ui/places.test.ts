import { describe, expect, it } from 'vitest';

import { foldName, searchPlaces } from '../../src/ui/places';
import type { PlaceRow } from '../../src/ui/types';

const row = (name: string, ascii = name): PlaceRow => [name, ascii, 'Land', 0, 0, 0, 0];
const rows = [row('New San Town'), row('Busan'), row('San Town'), row('São Paulo', 'Sao Paulo')];

describe('city search', () => {
  it('folds accents and special letters', () => {
    expect(foldName(' Łódź ')).toBe('lodz');
    expect(foldName('São')).toBe('sao');
  });

  it('ranks a start of the name before a start of a word, then the rest', () => {
    expect(searchPlaces(rows, 'san').map((r) => r[0])).toEqual(['San Town', 'New San Town', 'Busan']);
    expect(searchPlaces(rows, 'SÃO')[0]?.[0]).toBe('São Paulo');
  });

  it('keeps the file order and the limit without a query', () => {
    expect(searchPlaces(rows, '', 2).map((r) => r[0])).toEqual(['New San Town', 'Busan']);
    expect(searchPlaces(rows, 'zzz')).toEqual([]);
  });
});
