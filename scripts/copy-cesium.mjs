#!/usr/bin/env node
// Copies CesiumJS's static runtime assets (Workers, Assets, ThirdParty, Widgets)
// from node_modules/cesium/Build/Cesium into public/cesium/, which is what
// window.CESIUM_BASE_URL points at. Runs before `npm run dev` and `npm run build`.
//
// The copy is skipped when public/cesium already holds the installed Cesium
// version (a stamp file records it). Pass --force to copy again.
// Only public/cesium is ever written or removed; nothing else under public/.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET_DIRS = ['Workers', 'Assets', 'ThirdParty', 'Widgets'];
const STAMP_NAME = '.cesium-version';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/**
 * @param {{ force?: boolean, log?: (message: string) => void }} [options]
 * @returns {{ copied: boolean, version: string, dest: string }}
 */
export function copyCesiumAssets(options = {}) {
  const { force = false, log = console.log } = options;

  const cesiumPackageJson = require.resolve('cesium/package.json');
  const cesiumRoot = path.dirname(cesiumPackageJson);
  const version = JSON.parse(readFileSync(cesiumPackageJson, 'utf8')).version;
  const source = path.join(cesiumRoot, 'Build', 'Cesium');
  const dest = path.join(projectRoot, 'public', 'cesium');
  const stampFile = path.join(dest, STAMP_NAME);
  const stamp = `cesium@${version}\n`;

  for (const dir of ASSET_DIRS) {
    if (!existsSync(path.join(source, dir))) {
      throw new Error(`Cesium build directory not found: ${path.join(source, dir)} (is "cesium" installed?)`);
    }
  }

  const upToDate =
    !force &&
    existsSync(stampFile) &&
    readFileSync(stampFile, 'utf8') === stamp &&
    ASSET_DIRS.every((dir) => existsSync(path.join(dest, dir)));
  if (upToDate) {
    log(`copy-cesium: public/cesium is up to date (cesium@${version})`);
    return { copied: false, version, dest };
  }

  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const dir of ASSET_DIRS) {
    cpSync(path.join(source, dir), path.join(dest, dir), { recursive: true });
  }
  // Written last, so an interrupted copy is never mistaken for a complete one.
  writeFileSync(stampFile, stamp);
  log(`copy-cesium: copied ${ASSET_DIRS.join(', ')} from cesium@${version} to public/cesium`);
  return { copied: true, version, dest };
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    copyCesiumAssets({ force: process.argv.includes('--force') });
  } catch (error) {
    console.error(`copy-cesium: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
