/** Descriptions of the terrarium tile sets the app can draw on. Pure data: no DOM, no Cesium. */

import { rangeContains, tileRange, type Bounds } from './mercator';

export interface TileSetSpec {
  /** Tile URL template with {z}, {x}, {y} (XYZ scheme, Web Mercator, terrarium-encoded PNG). */
  urlTemplate: string;
  /** Tile edge length in pixels. */
  tileSize: number;
  minZoom: number;
  maxZoom: number;
}

/** A bundled high-resolution DEM: it has every tile, at minZoom..maxZoom, that intersects its box. */
export interface TheaterDemSpec extends TileSetSpec {
  bounds: Bounds;
}

/**
 * Mapzen / Tilezen terrain tiles on the AWS Open Data registry (public bucket, open CORS).
 * Zoom 12 is about 38 m per pixel at the equator, which is as fine as the global SRTM source data.
 */
export const AWS_TERRARIUM: Readonly<TileSetSpec> = {
  urlTemplate: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 12,
};

/** Required attribution for the Mapzen terrain tiles, which the bundled terrain is also made from. */
export const TERRAIN_ATTRIBUTION =
  'Terrain: Mapzen terrain tiles (AWS Open Data). Includes data from ArcticDEM (NSF), Geoscience Australia, ' +
  'data.gv.at (Austria), Open Government Licence Canada, Copernicus EU-DEM, NOAA ETOPO1, INEGI (Mexico), ' +
  'LINZ (New Zealand), Kartverket (Norway), UK Environment Agency, and USGS 3DEP, GMTED2010 and SRTM.';

export function theaterHasTile(dem: Readonly<TheaterDemSpec>, z: number, x: number, y: number): boolean {
  return z >= dem.minZoom && z <= dem.maxZoom && rangeContains(tileRange(dem.bounds, z), x, y);
}
