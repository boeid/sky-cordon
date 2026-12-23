// This test works on files, which the app itself never does.
/// <reference types="node" />
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import cesium from '../node_modules/cesium/package.json';
// @ts-expect-error: a plain script, without types.
import { copyCesiumAssets } from '../scripts/copy-cesium.mjs';

describe('the licence files that ship with the app', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'licences-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('are copied also when the Cesium files are up to date and skipped', () => {
    const assets = path.join(root, 'public', 'cesium');
    for (const dir of ['Workers', 'Assets', 'ThirdParty', 'Widgets']) mkdirSync(path.join(assets, dir), { recursive: true });
    writeFileSync(path.join(assets, '.cesium-version'), `cesium@${cesium.version}\n`);

    expect(copyCesiumAssets({ root, log: () => undefined }).copied).toBe(false);

    const licence = (name: string): string => path.join(root, 'public', 'licenses', name);
    for (const [name, words] of [
      ['cesium-LICENSE.md', 'Apache License'],
      ['preact-LICENSE.txt', 'MIT License'],
      ['preact-signals-LICENSE.txt', 'MIT License'],
      ['preact-signals-core-LICENSE.txt', 'MIT License'],
    ] as const) {
      expect(existsSync(licence(name)), name).toBe(true);
      expect(readFileSync(licence(name), 'utf8')).toContain(words);
    }
  });
});
