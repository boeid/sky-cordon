/**
 * The theaters shipped with the app: detailed imagery and terrain for a small
 * area. Data driven: everything comes from theaters/index.json and each
 * theater's meta.json, and all of it may be absent. No Cesium import.
 */

import { fetchOptionalJson } from '../app/optionalJson';
import { parseTheaterIndex, parseTheaterMeta, type TheaterMeta } from '../app/tileMeta';
import type { TheaterDemSpec } from './sources';

/** Page-relative location of the optional theater list. */
export const THEATER_INDEX_URL = 'theaters/index.json';

export type Theater = TheaterMeta;

export function theaterDem(theater: Readonly<Theater>): TheaterDemSpec {
  const [west, south, east, north] = theater.bbox;
  return { ...theater.terrain, bounds: { west, south, east, north } };
}

/**
 * Reads the theater list. Never rejects: a missing index gives an empty list,
 * and a broken theater is reported on the console and left out.
 */
export async function fetchTheaters(
  indexUrl: string = THEATER_INDEX_URL,
  fetchJson: (url: string) => Promise<unknown> = fetchOptionalJson,
): Promise<readonly Theater[]> {
  let metaUrls: string[];
  try {
    const index = await fetchJson(indexUrl);
    if (index === undefined) {
      return [];
    }
    metaUrls = parseTheaterIndex(index);
  } catch (error) {
    console.error(`Ignoring ${indexUrl}:`, error);
    return [];
  }
  const theaters = await Promise.all(
    metaUrls.map(async (url) => {
      try {
        const meta = await fetchJson(url);
        if (meta === undefined) {
          console.warn(`Theater skipped: ${url} is missing`);
          return undefined;
        }
        return parseTheaterMeta(meta);
      } catch (error) {
        console.error(`Ignoring ${url}:`, error);
        return undefined;
      }
    }),
  );
  return theaters.filter((theater) => theater !== undefined);
}

let cached: Promise<readonly Theater[]> | undefined;

/** The theater list of this app, fetched once. */
export function loadTheaters(): Promise<readonly Theater[]> {
  cached ??= fetchTheaters();
  return cached;
}
