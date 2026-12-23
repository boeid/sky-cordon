import { EARTH_RADIUS_M, groundDistance, normaliseLon } from './geo';
import type { GeoPos, LonLat } from './types';

export interface HeightField {
  /** Metres above sea level, synchronous. Sea is 0 or below. */
  heightAt(lonDeg: number, latDeg: number): number;
}

/** Height of the solid surface: the terrain, or sea level where the terrain is below it. */
export function surfaceAt(terrain: HeightField, lon: number, lat: number): number {
  const h = terrain.heightAt(lon, lat);
  return h > 0 ? h : 0;
}

export function onSurface(terrain: HeightField, p: LonLat): GeoPos {
  return { lon: p.lon, lat: p.lat, h: surfaceAt(terrain, p.lon, p.lat) };
}

export function flatTerrain(heightM = 0): HeightField {
  return { heightAt: () => heightM };
}

export interface RidgeOptions {
  /** Meridian the north-south ridge runs along. */
  lon: number;
  heightM: number;
  /** Distance from the crest to the foot, each side. */
  halfWidthM: number;
}

/** A north-south ridge with a triangular cross-section. */
export function ridgeTerrain(options: RidgeOptions): HeightField {
  return {
    heightAt(lon, lat) {
      const dLon = (normaliseLon(lon - options.lon) * Math.PI) / 180;
      const away = Math.abs(dLon) * Math.cos((lat * Math.PI) / 180) * EARTH_RADIUS_M;
      return options.heightM * Math.max(0, 1 - away / options.halfWidthM);
    },
  };
}

export interface ConeOptions {
  center: LonLat;
  radiusM: number;
  peakM: number;
}

export function coneTerrain(options: ConeOptions): HeightField {
  return {
    heightAt(lon, lat) {
      const away = groundDistance(options.center, { lon, lat });
      return options.peakM * Math.max(0, 1 - away / options.radiusM);
    },
  };
}
