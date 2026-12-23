import { describe, expect, it } from 'vitest';

/**
 * The geodesy helpers, the terrarium decoder and the game rules must
 * stay free of Cesium, Preact and the DOM, so that they can run in a worker, in
 * Node and in tests, and can be reasoned about on their own.
 *
 * tsconfig.core.json already compiles these files without the DOM library; this
 * test adds the import rule, which the compiler cannot express.
 */
const pureSources: Record<string, string> = {
  ...import.meta.glob<string>('../src/geo/**/*.ts', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob<string>('../src/game/**/*.ts', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob<string>('../src/terrain/terrarium.ts', { query: '?raw', import: 'default', eager: true }),
};

const IMPORT_PATTERN = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;

function importedModules(source: string): string[] {
  return [...source.matchAll(IMPORT_PATTERN)].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
}

describe('pure modules', () => {
  it('are found by the test', () => {
    const files = Object.keys(pureSources);
    expect(files).toContain('../src/geo/ecef.ts');
    expect(files).toContain('../src/terrain/terrarium.ts');
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it('import only relative modules', () => {
    for (const [file, source] of Object.entries(pureSources)) {
      for (const specifier of importedModules(source)) {
        expect(specifier.startsWith('./') || specifier.startsWith('../'), `${file} imports "${specifier}"`).toBe(true);
      }
    }
  });

  it('do not reach out of the pure folders', () => {
    for (const [file, source] of Object.entries(pureSources)) {
      for (const specifier of importedModules(source)) {
        expect(/\/(scene|ui|app|styles)\//.test(specifier), `${file} imports "${specifier}"`).toBe(false);
      }
    }
  });

  it('the import scanner itself recognises the usual forms', () => {
    const sample = [
      "import { a } from 'cesium';",
      'import type { B } from "./b";',
      "export * from '../c';",
      "import './side-effect';",
      "const lazy = import('preact');",
      "export {\n  d,\n} from './d';",
    ].join('\n');
    expect(importedModules(sample)).toEqual(['cesium', './b', '../c', './side-effect', 'preact', './d']);
  });
});
