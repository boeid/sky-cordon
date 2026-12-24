#!/usr/bin/env node
// Capture harness: serves the built app (dist/) from a throw-away local server,
// opens it in headless Chromium at a phone-landscape viewport, waits until the
// globe has finished loading, and writes a PNG screenshot.
//
//   node e2e/capture.mjs --out e2e/out/globe.png
//   node e2e/capture.mjs --out e2e/out/alps.png --query "lat=45.6&lon=7.2&height=30000&heading=20&pitch=-25&terrain=aws"
//   node e2e/capture.mjs --out e2e/out/nested.png --base /some/base/ --dsf 2
//
// It exits non-zero, and prints why, when:
//   - WebGL2 is not available in the page,
//   - the page throws, or logs a console error,
//   - a request fails or gets an HTTP error (other than the optional bundled-data probes),
//   - any request goes to a host other than localhost / 127.0.0.1 / s3.amazonaws.com
//     (such requests are also blocked), or to a path outside --base,
//     (the streamed sharp imagery is switched off, unless its host is allowed or --query says detail=...)
//   - the app does not become ready, or tiles do not finish loading within --wait-ms,
//   - the screenshot is (almost) entirely black or a single flat colour.
//
// Run `npm run build` first. Needs Playwright with its Chromium, which this project does not install.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { DEFAULT_ALLOWED_HOSTS, DETAIL_HOST, LOCAL_HOSTS, imageProblem, measureImage, openPage, probeWebgl, waitForHook, withTimeout } from './harness.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `Usage: node e2e/capture.mjs --out <png> [options]

  --out <png>          where to write the screenshot (required)
  --query <string>     query string for the page, e.g. "lat=46&lon=8&height=30000&pitch=-25&terrain=aws"
  --dsf <number>       device scale factor (default 1)
  --base <path>        serve the app under this path, e.g. /some/base/ (default /)
  --wait-ms <number>   maximum time to wait for tiles to load (default 90000)
  --width <px>         viewport width in CSS pixels (default 915)
  --height <px>        viewport height in CSS pixels (default 412)
  --dist <dir>         directory to serve (default dist)
  --overlay <dir>      extra directory searched before --dist (for test fixtures); repeatable
  --allow-host <host>  additional host that requests may go to; repeatable
  --fps-ms <number>    how long to sample the frame rate after loading (default 2000, 0 = skip)
  --report <json>      also write the results as JSON to this file
  --help               show this text`;

function fail(message) {
  console.error(`capture: ${message}`);
  process.exit(2);
}

function parseCli() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        out: { type: 'string' },
        query: { type: 'string', default: '' },
        dsf: { type: 'string', default: '1' },
        base: { type: 'string', default: '/' },
        'wait-ms': { type: 'string', default: '90000' },
        width: { type: 'string', default: '915' },
        height: { type: 'string', default: '412' },
        dist: { type: 'string', default: 'dist' },
        overlay: { type: 'string', multiple: true, default: [] },
        'allow-host': { type: 'string', multiple: true, default: [] },
        'fps-ms': { type: 'string', default: '2000' },
        report: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch (error) {
    fail(`${error.message}\n\n${USAGE}`);
  }
  const { values } = parsed;
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!values.out) {
    fail(`--out is required\n\n${USAGE}`);
  }
  const number = (name, min) => {
    const value = Number(values[name]);
    if (!Number.isFinite(value) || value < min) {
      fail(`--${name} must be a number >= ${min}, got "${values[name]}"`);
    }
    return value;
  };
  let base = values.base;
  if (!base.startsWith('/')) base = `/${base}`;
  if (!base.endsWith('/')) base = `${base}/`;
  return {
    out: path.resolve(values.out),
    query: values.query.replace(/^\?/, ''),
    dsf: number('dsf', 0.5),
    base,
    waitMs: number('wait-ms', 0),
    width: Math.round(number('width', 100)),
    height: Math.round(number('height', 100)),
    dist: path.resolve(projectRoot, values.dist),
    overlays: values.overlay.map((dir) => path.resolve(dir)),
    allowedHosts: new Set([...DEFAULT_ALLOWED_HOSTS, ...values['allow-host']]),
    fpsMs: number('fps-ms', 0),
    report: values.report ? path.resolve(values.report) : undefined,
  };
}

async function main() {
  const options = parseCli();
  if (!existsSync(path.join(options.dist, 'index.html'))) {
    fail(`${path.join(options.dist, 'index.html')} not found. Run "npm run build" first.`);
  }
  for (const overlay of options.overlays) {
    if (!existsSync(overlay)) {
      fail(`--overlay directory not found: ${overlay}`);
    }
  }

  if (!options.allowedHosts.has(DETAIL_HOST) && !new URLSearchParams(options.query).has('detail')) {
    options.query += `${options.query ? '&' : ''}detail=off`;
  }
  const startedAt = Date.now();
  const app = await openPage({ ...options, roots: [...options.overlays, options.dist] });
  const { page, context, pageUrl, failures, warnings, hostCounts, missingOptional } = app;
  const report = { url: pageUrl, viewport: { width: options.width, height: options.height, deviceScaleFactor: options.dsf } };
  try {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

    const webgl = await page.evaluate(probeWebgl);
    report.webgl = webgl;
    if (!webgl.webgl2) {
      failures.push(
        webgl.webgl1
          ? `WebGL2 is unavailable (only WebGL1: ${webgl.webgl1.renderer})`
          : 'WebGL is unavailable (no webgl2 and no webgl context could be created)',
      );
    }

    const hasHook = await waitForHook(page, failures);
    if (!hasHook) {
      failures.push('window.__sky was not published (the app did not start)');
    } else {
      try {
        await withTimeout(
          page.evaluate(() => window.__sky.ready),
          60_000,
          'window.__sky.ready',
        );
        report.sources = await page.evaluate(() => ({ ...window.__sky.sources }));
        report.appUsesWebgl2 = await page.evaluate(() => window.__sky.viewer.scene.context?.webgl2 ?? null);

        const loadStart = Date.now();
        const loaded = await page.evaluate((ms) => window.__sky.whenTilesLoaded(ms), options.waitMs);
        report.tilesLoaded = loaded;
        report.tileLoadMs = Date.now() - loadStart;
        if (!loaded) {
          failures.push(`tiles did not finish loading within ${options.waitMs} ms`);
        }

        if (options.fpsMs > 0) {
          report.fps = await page.evaluate(
            (ms) =>
              new Promise((resolve) => {
                const { viewer, drawing } = window.__sky;
                let frames = 0;
                const start = performance.now();
                // At rest the globe is drawn twice a second: measure what it could do.
                drawing.rhythm.moved();
                const remove = viewer.scene.postRender.addEventListener(() => {
                  frames++;
                  drawing.rhythm.moved();
                });
                setTimeout(() => {
                  remove();
                  resolve((frames * 1000) / (performance.now() - start));
                }, ms);
              }),
            options.fpsMs,
          );
        }
        report.camera = await page.evaluate(() => {
          const { camera } = window.__sky.viewer;
          const toDegrees = (radians) => (radians * 180) / Math.PI;
          return {
            lon: toDegrees(camera.positionCartographic.longitude),
            lat: toDegrees(camera.positionCartographic.latitude),
            height: camera.positionCartographic.height,
            heading: toDegrees(camera.heading),
            pitch: toDegrees(camera.pitch),
            roll: toDegrees(camera.roll),
          };
        });
        const canvas = await page.evaluate(() => {
          const { canvas: element } = window.__sky.viewer;
          return { width: element.width, height: element.height };
        });
        report.drawingBuffer = canvas;
      } catch (error) {
        failures.push(`app start-up: ${error.message}`);
      }
    }

    // Let two more frames reach the screen, then capture whatever is there (also on failure: it helps debugging).
    await page
      .evaluate(
        () =>
          new Promise((resolve) => {
            window.__sky?.viewer.scene.requestRender();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)));
          }),
      )
      .catch(() => undefined);
    mkdirSync(path.dirname(options.out), { recursive: true });
    const png = await page.screenshot({ path: options.out, type: 'png' });

    const analysisPage = await context.newPage();
    const image = await analysisPage.evaluate(measureImage, png.toString('base64'));
    await analysisPage.close();
    report.image = image;
    const problem = imageProblem(image);
    if (problem) failures.push(problem);
  } finally {
    await app.close();
  }

  failures.push(...app.requestFailures());

  const externalHosts = [...hostCounts.keys()].filter((host) => !LOCAL_HOSTS.has(host)).sort();
  report.requestsByHost = Object.fromEntries([...hostCounts.entries()].sort());
  report.externalHosts = externalHosts;
  report.missingOptionalFiles = [...missingOptional].sort();
  report.warnings = [...new Set(warnings)];
  report.failures = failures;
  report.out = options.out;
  report.elapsedMs = Date.now() - startedAt;

  const { webgl, image } = report;
  console.log(`url:            ${pageUrl}`);
  console.log(`viewport:       ${options.width}x${options.height} CSS px, device scale factor ${options.dsf}`);
  console.log(`webgl2:         ${webgl?.webgl2 ? `yes, ${webgl.webgl2.version}` : 'NO'}`);
  console.log(`renderer:       ${webgl?.webgl2?.renderer ?? webgl?.webgl1?.renderer ?? 'n/a'}`);
  if (report.sources) {
    console.log(`sources:        imagery=${report.sources.imagery} terrain=${report.sources.terrain} quality=${report.sources.quality}`);
  }
  if (report.drawingBuffer) {
    console.log(`drawing buffer: ${report.drawingBuffer.width}x${report.drawingBuffer.height}`);
  }
  if (report.tilesLoaded !== undefined) {
    console.log(`tiles loaded:   ${report.tilesLoaded} (${(report.tileLoadMs / 1000).toFixed(1)} s)`);
  }
  if (report.fps !== undefined) {
    console.log(`frame rate:     ${report.fps.toFixed(1)} fps over ${options.fpsMs} ms (software rendering here; not representative of a phone)`);
  }
  console.log(`requests:       ${[...hostCounts.entries()].map(([host, count]) => `${host} x${count}`).join(', ') || 'none'}`);
  console.log(`external hosts: ${externalHosts.length ? externalHosts.join(', ') : 'none'}`);
  if (report.missingOptionalFiles.length) {
    console.log(`optional files not present (fallbacks used): ${report.missingOptionalFiles.join(', ')}`);
  }
  if (image) {
    console.log(
      `image:          ${image.width}x${image.height}, ${(image.nonBlackFraction * 100).toFixed(1)} % non-black, ` +
        `${image.distinctColours} colours, luma ${image.meanLuma.toFixed(1)} +/- ${image.lumaStdDev.toFixed(1)}`,
    );
  }
  for (const warning of report.warnings) {
    console.log(`console warning: ${warning}`);
  }
  console.log(`wrote:          ${path.relative(process.cwd(), options.out) || options.out}`);

  if (options.report) {
    mkdirSync(path.dirname(options.report), { recursive: true });
    writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`);
  }

  if (failures.length) {
    console.error(`\nFAILED (${failures.length}):`);
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    process.exit(1);
  }
  console.log(`OK (${(report.elapsedMs / 1000).toFixed(1)} s)`);
}

main().catch((error) => {
  console.error(`capture: unexpected error: ${error.stack ?? error}`);
  process.exit(1);
});
