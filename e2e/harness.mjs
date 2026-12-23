// Shared by the capture scripts: a throw-away web server for the built app and a
// headless Chromium page that records everything that goes wrong in it.

import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', 's3.amazonaws.com'];
/** Streams the sharp imagery. Not allowed by default, so that a result does not depend on it. */
export const DETAIL_HOST = 'tiles.maps.eox.at';
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// Files the app probes for and that are allowed to be absent (it then falls back).
const OPTIONAL_FILES = ['basemap/meta.json', 'basemap/poles.json', 'terrain/meta.json', 'theaters/index.json'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ktx2': 'image/ktx2',
  '.bin': 'application/octet-stream',
};

/**
 * A tiny static file server. Files are looked up in `roots` in order and served
 * only under `base`; anything else is a 404 and is recorded in `outsideBase`.
 */
function startStaticServer(roots, base) {
  const outsideBase = [];
  const server = createServer((request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      response.end(body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(405, 'method not allowed');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    } catch {
      send(400, 'bad request');
      return;
    }
    if (!pathname.startsWith(base)) {
      outsideBase.push(pathname);
      send(404, 'not found (outside the base path)');
      return;
    }
    let relative = pathname.slice(base.length);
    if (relative === '' || relative.endsWith('/')) {
      relative += 'index.html';
    }
    for (const root of roots) {
      const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep)) {
        continue; // path traversal
      }
      let stats;
      try {
        stats = statSync(file);
      } catch {
        continue;
      }
      if (!stats.isFile()) {
        continue;
      }
      response.writeHead(200, {
        'content-type': MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': stats.size,
        'cache-control': 'no-store',
      });
      if (request.method === 'HEAD') {
        response.end();
      } else {
        createReadStream(file).pipe(response);
      }
      return;
    }
    send(404, 'not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Port 0: the operating system picks a free port.
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, outsideBase }));
  });
}

/** Runs inside the page: checks WebGL on a fresh canvas. */
export function probeWebgl() {
  const describe = (kind) => {
    const gl = document.createElement('canvas').getContext(kind);
    if (!gl) {
      return null;
    }
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      version: gl.getParameter(gl.VERSION),
      vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    };
  };
  return { webgl2: describe('webgl2'), webgl1: describe('webgl'), devicePixelRatio: window.devicePixelRatio };
}

/** Runs inside a blank page: decodes the PNG and measures how much picture there is. */
export async function measureImage(base64Png) {
  const blob = await (await fetch(`data:image/png;base64,${base64Png}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const pixels = data.length / 4;
  const colours = new Set();
  let nonBlack = 0;
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (luma > 16) nonBlack++;
    sum += luma;
    sumSquares += luma * luma;
    // 5 bits per channel: ignores imperceptible differences.
    colours.add(((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3));
  }
  const mean = sum / pixels;
  return {
    width: bitmap.width,
    height: bitmap.height,
    nonBlackFraction: nonBlack / pixels,
    meanLuma: mean,
    lumaStdDev: Math.sqrt(Math.max(0, sumSquares / pixels - mean * mean)),
    distinctColours: colours.size,
  };
}

/** What is wrong with a measured screenshot, or null. */
export function imageProblem(image) {
  if (image.nonBlackFraction < 0.02) {
    return `the screenshot is almost entirely black (${(image.nonBlackFraction * 100).toFixed(2)} % non-black pixels)`;
  }
  return image.distinctColours < 16 ? `the screenshot is a flat colour (${image.distinctColours} distinct colours)` : null;
}

export function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms: ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Waits for `window.__sky`, giving up early if the page has already thrown. */
export async function waitForHook(page, failures, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !failures.some((f) => f.startsWith('page error'))) {
    if (await page.evaluate(() => window.__sky !== undefined)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/**
 * Serves `roots` under `base` and opens a page for it (without navigating yet).
 * `failures` fills up as the page throws, logs an error or has a request fail.
 */
export async function openPage({ roots, base = '/', query = '', width, height, dsf = 1, allowedHosts = new Set(DEFAULT_ALLOWED_HOSTS), touch = false }) {
  // Playwright is not a dependency of this project. It may be found through NODE_PATH, which
  // `import` does not consult; `require` does.
  const require = createRequire(import.meta.url);
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (error) {
    throw new Error(`cannot load "playwright" (${error.message}). Install it, or make it resolvable through NODE_PATH.`);
  }
  const failures = [];
  const warnings = [];
  const hostCounts = new Map();
  const blockedRequests = [];
  const missingOptional = new Set();

  const { server, port, outsideBase } = await startStaticServer(roots, base);
  const pageUrl = `http://127.0.0.1:${port}${base}index.html${query ? `?${query}` : ''}`;
  const isOptional = (url) => {
    const { pathname, hostname } = new URL(url);
    return LOCAL_HOSTS.has(hostname) && OPTIONAL_FILES.some((file) => pathname === base + file);
  };

  // A plain launch: without a GPU, Chromium draws WebGL2 in software (SwiftShader).
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dsf,
    hasTouch: touch,
  });

  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return route.continue(); // data:, blob:, about:
    }
    hostCounts.set(url.hostname, (hostCounts.get(url.hostname) ?? 0) + 1);
    if (!allowedHosts.has(url.hostname)) {
      blockedRequests.push(url.href);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });

  const page = await context.newPage();
  page.on('pageerror', (error) => failures.push(`page error: ${error.stack ?? error.message}`));
  page.on('crash', () => failures.push('the page crashed'));
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error') {
      const { url } = message.location();
      // Network failures are judged from the response / requestfailed events below, which know the URL and status.
      if (text.startsWith('Failed to load resource') && url) {
        return;
      }
      failures.push(`console error: ${text}${url ? ` (${url})` : ''}`);
    } else if (message.type() === 'warning') {
      warnings.push(text);
    }
  });
  page.on('response', (response) => {
    if (response.status() < 400) {
      return;
    }
    if (response.status() === 404 && isOptional(response.url())) {
      missingOptional.add(new URL(response.url()).pathname.slice(base.length));
      return;
    }
    failures.push(`HTTP ${response.status()} for ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'unknown error';
    // ERR_ABORTED: the page cancelled the request itself (Cesium drops tile requests it no longer needs).
    // Requests blocked by the host policy are reported separately.
    if (reason === 'net::ERR_ABORTED' || blockedRequests.includes(request.url())) {
      return;
    }
    failures.push(`request failed: ${request.url()} (${reason})`);
  });

  return {
    page,
    context,
    pageUrl,
    failures,
    warnings,
    hostCounts,
    missingOptional,
    /** Requests that went where they should not. */
    requestFailures: () => [
      ...outsideBase.map((p) => `request outside the base path ${base}: ${p} (an absolute URL in the app?)`),
      ...blockedRequests.map((url) => `request to a host that is not allowed (blocked): ${url}`),
    ],
    async close() {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
