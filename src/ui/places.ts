/** The city list: loading and searching. */
import type { PlaceRow } from './types';

/** Characters that NFKD does not reduce to ASCII (see places.meta.json). */
const FOLD: Readonly<Record<string, string>> = {
  ß: 'ss', ẞ: 'ss', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ø: 'o', Ø: 'o', đ: 'd', Đ: 'd', ð: 'd', Ð: 'd',
  þ: 'th', Þ: 'th', ł: 'l', Ł: 'l', ı: 'i', ħ: 'h', Ħ: 'h', ŧ: 't', Ŧ: 't',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-',
  '‘': "'", '’': "'", 'ʻ': "'", 'ʼ': "'", 'ʹ': "'", '′': "'", '“': '"', '”': '"',
};

export function foldName(text: string): string {
  return Array.from(text.normalize('NFKD').replace(/\p{M}/gu, ''), (c) => FOLD[c] ?? c)
    .join('')
    .toLowerCase()
    .trim();
}

/**
 * Names that start with the query, then names with a word that does, then names
 * that only contain it. Each group keeps the file's order (largest first).
 */
export function searchPlaces(rows: readonly PlaceRow[], query: string, limit = 20): PlaceRow[] {
  const q = foldName(query);
  if (!q) return rows.slice(0, limit);
  const start: PlaceRow[] = [];
  const word: PlaceRow[] = [];
  const inside: PlaceRow[] = [];
  for (const row of rows) {
    const name = row[1].toLowerCase();
    const at = name.indexOf(q);
    if (at < 0) continue;
    if (at === 0) start.push(row);
    else if (/[ \-'(]/.test(name.charAt(at - 1))) word.push(row);
    else inside.push(row);
    if (start.length >= limit) break;
  }
  return [...start, ...word, ...inside].slice(0, limit);
}

let cached: Promise<readonly PlaceRow[]> | undefined;

/** Fetches the shipped list once. A failed load is tried again next time. */
export function loadPlaces(url = 'data/places.json'): Promise<readonly PlaceRow[]> {
  cached ??= fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return response.json() as Promise<readonly PlaceRow[]>;
    })
    .catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
  return cached;
}
