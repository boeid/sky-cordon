#!/usr/bin/env node
// A scripted play-through of the built app at phone size, by touch. It uses the
// real buttons and taps on the globe; `window.__sky.game` only skips time, reads
// state back and makes the filmed game repeatable.
//
//   npm run build && node e2e/gameplay.mjs
//   node e2e/gameplay.mjs --out e2e/out/gameplay-2x --dsf 2 --online
//   node e2e/gameplay.mjs --offline
//   node e2e/gameplay.mjs --only fan,rewind
//
// The streamed sharp imagery is off, so that its service has no say in the
// result; --sharp-map adds the part that tries the real thing. --online plays
// everything the way a player with internet does, with the sharp map on throughout:
// that is for pictures to judge the game by, and its result depends on the service.
// Everything is checked there too, except how fast 240x is: a browser that draws the
// sharp map in software is too slow to tell.
//
// Every part runs at the graphics quality a player gets by default.
//
// It writes numbered screenshots, prints one line per check, and exits
// non-zero when a check fails, the page throws or logs an error, or a request fails.

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { DEFAULT_ALLOWED_HOSTS, DETAIL_HOST, imageProblem, measureImage, openPage, waitForHook, withTimeout } from './harness.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values: options } = parseArgs({
  options: {
    out: { type: 'string', default: 'e2e/out/gameplay' },
    dist: { type: 'string', default: 'dist' },
    dsf: { type: 'string', default: '1' },
    width: { type: 'string', default: '915' },
    height: { type: 'string', default: '412' },
    seed: { type: 'string', default: '7' },
    offline: { type: 'boolean', default: false },
    /** Leaves out the editing part, for a quicker look at the rest. */
    short: { type: 'boolean', default: false },
    /** Also tries the streamed sharp imagery with the real service. */
    'sharp-map': { type: 'boolean', default: false },
    /** Plays with the streamed sharp imagery on, as the app does by itself. */
    online: { type: 'boolean', default: false },
    /** Only these parts, comma separated: see `PARTS`. */
    only: { type: 'string' },
  },
});
const dist = path.resolve(projectRoot, options.dist);
const out = path.resolve(projectRoot, options.out);
if (!existsSync(path.join(dist, 'index.html'))) {
  console.error(`gameplay: ${dist}/index.html not found. Run "npm run build" first.`);
  process.exit(2);
}

/** Where to play: the first theater shipped with the build, else a coast with hills. */
function playArea() {
  try {
    const { theaters } = JSON.parse(readFileSync(path.join(dist, 'theaters/index.json'), 'utf8'));
    const first = theaters[0];
    return { name: first.name, lon: first.center[0], lat: first.center[1] };
  } catch {
    return { name: null, lon: 7.3, lat: 43.75 };
  }
}

const problems = [];
let checks = 0;
function check(what, ok, detail = '') {
  checks++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` (${detail})`}`);
  if (!ok) problems.push(`check failed: ${what}${detail === '' ? '' : ` (${detail})`}`);
}

if (options.offline && options.online) {
  console.error('gameplay: --offline and --online exclude each other');
  process.exit(2);
}
const area = playArea();
const allowedHosts = new Set(options.offline ? DEFAULT_ALLOWED_HOSTS.filter((h) => !h.includes('amazonaws')) : DEFAULT_ALLOWED_HOSTS);
const app = await openPage({
  roots: [dist],
  width: Number(options.width),
  height: Number(options.height),
  dsf: Number(options.dsf),
  touch: true,
  allowedHosts: options.online ? new Set([...allowedHosts, DETAIL_HOST]) : allowedHosts,
  query: options.online ? '' : 'detail=off',
});
const { page, context, failures } = app;
page.setDefaultTimeout(20_000);

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The button with this accessible name. */
const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const tapButton = (name) => button(name).first().tap();
const tapTab = (name) => page.getByRole('tab', { name, exact: true }).tap();
/** Reads the store: `read` runs in the page and gets the store and the argument. */
const state = (read, arg) =>
  page.evaluate(([code, a]) => new Function('s', 'a', `return (${code})(s, a)`)(window.__sky.game.store, a), [read.toString(), arg ?? null]);
/** Waits for so many pictures of the globe. It is drawn twice a second at rest, so they are asked for, as if the map moved. */
const frames = (n = 3) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        const { viewer, drawing } = window.__sky;
        let left = count;
        drawing.rhythm.moved();
        const remove = viewer.scene.postRender.addEventListener(() => {
          drawing.rhythm.moved();
          if (--left <= 0) {
            remove();
            resolve();
          }
        });
      }),
    n,
  );

async function until(what, read, arg, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await state(read, arg)) return true;
    await sleep(100);
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/** Waits for the end of a camera flight and for the tiles of the new view. */
async function settle() {
  // Drawn in software, the streamed pictures of a view can take minutes at a high pixel density.
  const limitS = options.online ? 240 : 60;
  await frames(2);
  await page.waitForFunction(() => {
    const { camera } = window.__sky.viewer;
    const key = [camera.positionWC, camera.directionWC].map((v) => [v.x, v.y, v.z].map((n) => n.toFixed(3)).join()).join();
    const same = window.__lastView === key;
    window.__lastView = key;
    return same;
  }, null, { polling: 900 });
  if (!(await page.evaluate((ms) => window.__sky.whenTilesLoaded(ms), limitS * 1000))) {
    console.log(`     tiles still loading after ${limitS} s`);
    problems.push('tiles did not finish loading');
  }
  await frames(3);
}

/** Canvas position of a place on the ground, or null when it is behind the camera. */
const project = (pos) =>
  page.evaluate(({ lon, lat }) => {
    const { scene } = window.__sky.viewer;
    const place = { longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180, height: 0 };
    place.height = scene.globe.getHeight(place) ?? 0;
    const at = scene.cartesianToCanvasCoordinates(scene.globe.ellipsoid.cartographicToCartesian(place));
    return at ? { x: at.x, y: at.y } : null;
  }, pos);

async function tapAt(at, what) {
  const onMap = at && (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', at));
  if (!onMap) throw new Error(`${what} cannot be tapped: ${at ? `covered or off screen at ${at.x.toFixed()}, ${at.y.toFixed()}` : 'not in view'}`);
  await page.touchscreen.tap(at.x, at.y);
  await frames(2);
}
const tapPlace = async (pos, what) => tapAt(await project(pos), what);

/** The spot on dry land nearest to a spot on the screen (that spot itself when there is none). */
const landNear = (spot) =>
  page.evaluate(({ x, y }) => {
    const { scene, camera } = window.__sky.viewer;
    const { ellipsoid } = scene.globe;
    for (let reach = 0; reach <= 90; reach += 10) {
      for (let turn = 0; turn < 12; turn++) {
        const at = { x: x + reach * Math.cos((turn * Math.PI) / 6), y: y + reach * Math.sin((turn * Math.PI) / 6) };
        const point = camera.pickEllipsoid(at);
        const height = point && scene.globe.getHeight(ellipsoid.cartesianToCartographic(point));
        if (height > 5) return at;
      }
    }
    return { x, y };
  }, spot);

/** Puts the camera at metres north and east of a place. */
async function look({ north, east, height, pitch, heading = 0 }, pos = area) {
  const lat = pos.lat + north / 111_000;
  const lon = pos.lon + east / (111_000 * Math.cos((pos.lat * Math.PI) / 180));
  await page.evaluate((view) => window.__sky.setCamera(view), { lon, lat, height, pitch, heading, roll: 0 });
  await settle();
}

let imagePage;
async function shot(name) {
  await frames(2);
  const png = await page.screenshot({ path: path.join(out, `${name}.png`), type: 'png' });
  imagePage ??= await context.newPage();
  const problem = imageProblem(await imagePage.evaluate(measureImage, png.toString('base64')));
  await page.bringToFront();
  if (problem) problems.push(`${name}: ${problem}`);
  await auditLayout(name);
  console.log(`shot ${name}.png`);
}

/** Buttons must be finger-sized, on screen and not under something else. */
async function auditLayout(name) {
  const bad = await page.evaluate(() => {
    const list = [];
    for (const el of document.querySelectorAll('#ui button, #ui input')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0) continue;
      const label = el.getAttribute('aria-label') || el.textContent.trim();
      if (box.width < 43.5 || box.height < 43.5) list.push(`"${label}" is ${box.width.toFixed()}x${box.height.toFixed()}`);
      // Things scrolled out of their own list are fine.
      const scroller = el.closest('.sc-scroll, .sc-strip')?.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (scroller && (x < scroller.left || x > scroller.right || y < scroller.top || y > scroller.bottom)) continue;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) list.push(`"${label}" is off screen`);
      else if (!document.querySelector('.sc-backdrop') || el.closest('.sc-backdrop')) {
        const top = document.elementFromPoint(x, y);
        if (!el.contains(top) && top !== el) list.push(`"${label}" is covered by ${top?.className || top?.tagName}`);
      }
    }
    return list;
  });
  check(`${name}: controls are reachable`, bad.length === 0, bad.join('; '));
}

/** Skips simulated time until `read` holds, in short steps, then lets the scene draw. */
async function skipUntil(what, read, { step = 1, limit = 3000 } = {}) {
  const reached = await page.evaluate(
    ([code, stepS, limitS]) => {
      const { store } = window.__sky.game;
      const holds = new Function('s', 'events', `return (${code})(s, events)`);
      for (let t = 0; t < limitS && store.phase.peek() === 'run'; t += stepS) {
        const events = store.advance(stepS);
        if (holds(store, events)) return true;
      }
      return false;
    },
    [read.toString(), step, limit],
  );
  if (!reached) throw new Error(`the run never got to: ${what}`);
}

// ---------------------------------------------------------------- the play-through

async function editing() {
  await tapButton('Menu');
  if (area.name) {
    await tapButton('Demo areas');
    await tapButton(area.name);
  } else {
    await tapButton('Close the menu');
    await state((s, a) => s.flyTo(a.lon, a.lat, 60_000), area);
  }
  await settle();
  // Higher up, so that a rocket battery on the screen is not too close to its target.
  await state((s, a) => s.flyTo(a.lon, a.lat, 40_000), area);
  await settle();

  // Free of panels in every phase of planning, whatever the view is.
  const spots = { site: { x: 480, y: 210 }, battery: { x: 580, y: 150 }, launcher: { x: 340, y: 330 }, moved: { x: 600, y: 300 } };
  spots.site = await landNear(spots.site);
  const missedBy = async (pos, spot) => {
    const at = await project(pos);
    return at ? Math.hypot(at.x - spot.x, at.y - spot.y) : Infinity;
  };
  await tapButton(/^Airfield/);
  await tapAt(spots.site, 'the middle of the map');
  const sites = await state((s) => s.scenario.value.sites);
  const off = sites[0] ? await missedBy(sites[0].pos, spots.site) : Infinity;
  check('a tap on the globe places an airfield there', sites.length === 1 && sites[0].kind === 'airfield' && off < 4, `${off.toFixed(1)} px off`);
  await tapButton('Done');
  check('Done puts the tool away', await state((s) => s.tool.value.type === 'none' && s.selection.value === null));

  await tapTab('Blue');
  await tapButton(/^Medium-range/);
  await tapAt(spots.battery, 'a second place');
  await tapButton('Done');
  await tapTab('Red');
  await tapButton(/^Rocket/);
  await tapAt(spots.launcher, 'a third place');
  await tapButton('Done');
  check('a battery and a launcher are placed too', await state((s) => s.scenario.value.defences.length === 1 && s.scenario.value.launchers.length === 1));

  await tapAt(spots.battery, 'the battery');
  check('a tap on a unit selects it', await state((s) => s.selection.value?.type === 'defence'));
  await tapButton('Move');
  await tapAt(spots.moved, 'the new place');
  const movedOff = await missedBy(await state((s) => s.scenario.value.defences[0].pos), spots.moved);
  check('Move and a tap move it', movedOff < 4 && (await state((s) => s.tool.value.type === 'none')), `${movedOff.toFixed(1)} px off`);

  await state((s) => s.select(null));
  await tapAt(spots.launcher, 'the launcher');
  await tapButton('Add strike');
  await tapAt(spots.site, 'the airfield');
  check('Add strike and a tap on a target add an order', await state((s) => s.scenario.value.launchers[0].orders[0]?.targetId === s.scenario.value.sites[0].id), await state((s) => s.notice.value?.text ?? ''));
  await tapButton('Increase count');
  check('the count stepper changes the order', await state((s) => s.scenario.value.launchers[0].orders[0]?.count === 3));

  await tapButton('Menu');
  await tapButton('Save and load');
  await page.getByLabel('Name to save as').fill('Test save');
  await tapButton('Save');
  check('the plan is saved', await state((s) => s.savedNames.value.includes('Test save')));
  await tapButton('Close the menu');

  await state((s) => s.select({ type: 'defence', id: s.scenario.value.defences[0].id }));
  await tapButton('Delete');
  check('Delete removes the battery', await state((s) => s.scenario.value.defences.length === 0 && s.selection.value === null));
  await tapButton('Menu');
  await tapButton('Save and load');
  await tapButton('Load');
  check('Load brings it back', await state((s) => s.scenario.value.defences.length === 1 && s.scenario.value.launchers[0].orders.length === 1));
  await settle();
}

async function unitEditor() {
  await tapButton('Menu');
  await shot('09-menu');
  await tapButton('Unit editor');
  await tapButton(/^Medium-range/);
  const ammo = page.getByRole('textbox', { name: 'Missiles per launcher' }).first();
  await ammo.fill('5');
  await ammo.press('Enter');
  check('the unit editor takes a number', await state((s) => s.catalog.value.defences.mediumRange.weapon.ammo === 5));
  await shot('10-unit-editor');
  await tapButton('Close');
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  check('a new run uses the edited number', await state((s) => s.sim.value.defences.every((d) => d.kind !== 'mediumRange' || (d.ammo === 20 && d.stands.every((x) => x.ammo === 5))) && s.sim.value.defences.length > 0));
  await tapButton('END');
  check('END goes back to planning', await state((s) => s.phase.value === 'plan' && s.sim.value === null));
  await state((s) => s.resetCatalog());
}

async function planning() {
  // The real button first (its seed is random), then the same game with a fixed seed.
  await tapButton('Menu');
  await tapButton('Quick start here');
  await tapButton('Medium');
  await until('quick start', (s) => s.busy.value === null && s.scenario.value.launchers.length > 1, null, 60_000);
  check('Quick start builds a game', await state((s) => s.scenario.value.sites.length > 0 && s.scenario.value.defences.length > 0));
  await settle();
  await page.evaluate(([a, seed]) => window.__sky.game.quickStart(a.lon, a.lat, 'medium', seed), [area, Number(options.seed)]);
  await settle();
  await tapButton('Menu');
  await tapButton('Settings');
  await page.getByRole('group', { name: 'Range rings' }).getByRole('button', { name: 'All' }).tap();
  const samples = () => page.evaluate(() => window.__sky.viewer.scene.msaaSamples);
  const quality = page.getByRole('group', { name: 'Graphics quality' });
  const before = await samples();
  await quality.getByRole('button', { name: 'High' }).tap();
  const high = await samples();
  await quality.getByRole('button', { name: 'Medium' }).tap();
  check('the graphics quality setting reaches the viewer', high > before && (await samples()) === before, `MSAA ${before} to ${high}`);
  await tapButton('Close the menu');
  await shot('02-planning');
  await refinery();
}

/** The oil refinery from the palette. It is taken away again, so that the game stays the known one. */
async function refinery() {
  if (await button('Units').count()) await tapButton('Units');
  await tapTab('Sites');
  await tapButton(/^Oil refinery/);
  // Free of the palette and the top bar, and clear of the units in the middle.
  const spot = await landNear({ x: 620, y: 300 });
  await tapAt(spot, 'a place for the refinery');
  const placed = await state((s) => s.scenario.value.sites.filter((x) => x.kind === 'refinery'));
  check('the oil refinery is placed from the palette', placed.length === 1, await state((s) => s.notice.value?.text ?? ''));
  await tapButton('Done');
  await state((s, id) => s.select({ type: 'site', id }), placed[0].id);
  await frames(2);
  const shown = await panel().innerText();
  check('its panel says what it is and how much it takes', /Oil refinery/.test(shown) && /90/.test(shown), shown.replace(/\s+/g, ' '));
  await shot('39-refinery');
  await tapButton('Delete');
  check('and it can be deleted', await state((s) => s.scenario.value.sites.every((x) => x.kind !== 'refinery') && s.selection.value === null));
}

async function inspectors() {
  const battery = await state((s) => s.scenario.value.defences.find((d) => d.kind === 'mediumRange') ?? s.scenario.value.defences[0]);
  await state((s, a) => s.flyTo(a.pos.lon, a.pos.lat, 170_000), battery);
  await settle();
  await tapPlace(battery.pos, 'the battery');
  check('the tapped battery is selected', await state((s, id) => s.selection.value?.id === id, battery.id), await state((s) => JSON.stringify(s.selection.value)));
  await state((s, id) => s.select({ type: 'defence', id }), battery.id);
  await tapButton('500 m');
  await until('coverage', (s) => s.coverage.value !== null && s.busy.value === null);
  await settle();
  await shot('03-inspector-blue');
  await tapButton('Hide');

  const launcher = await state((s) => s.scenario.value.launchers.find((l) => l.kind === 'rocket') ?? s.scenario.value.launchers[0]);
  // On a narrow screen the panel would cover the launcher.
  await state((s) => {
    s.select(null);
    s.fitScenario();
  });
  await settle();
  await tapPlace(launcher.pos, 'the launcher');
  check('the tapped launcher is selected', await state((s, id) => s.selection.value?.id === id, launcher.id), await state((s) => JSON.stringify(s.selection.value)));
  await shot('04-inspector-red');
  await state((s) => s.select(null));
}

/** What the Android back button could close, as it stands. */
const openNow = () =>
  page.evaluate(() => {
    const { store } = window.__sky.game;
    return {
      editor: document.querySelector('[role="dialog"][aria-label="Unit editor"]') !== null,
      menu: document.querySelector('.sc-sheet[role="dialog"]') !== null,
      tool: store.tool.peek().type,
      banner: document.querySelector('.sc-banner') !== null,
      selection: store.selection.peek()?.id ?? null,
    };
  });
const notice = () => page.evaluate(() => document.querySelector('.sc-toast')?.textContent ?? '');
const EXIT_NOTICE = 'Press back again to leave';

/** One press of back, as the Android shell sends it, and what it must leave open. */
async function backCloses(what, expected) {
  const answer = await page.evaluate(() => window.__skyOnBack());
  await frames(2);
  const left = await openNow();
  const same = Object.keys(expected).every((key) => left[key] === expected[key]);
  check(`back closes ${what} and nothing else`, answer === true && same, `answered ${answer}, left ${JSON.stringify(left)}`);
}

/** Everything is opened by real taps, stacked, and then taken down one press at a time. */
async function backButton() {
  const launcher = await state((s) => s.scenario.value.launchers.find((l) => l.kind === 'rocket') ?? s.scenario.value.launchers[0]);
  await state((s) => s.fitScenario());
  await settle();
  const nothing = { editor: false, menu: false, tool: 'none', banner: false, selection: null };
  const selected = { ...nothing, selection: launcher.id };
  const armed = { ...selected, tool: 'place', banner: true };
  const isOpen = async (what, expected) => {
    await frames(2);
    const open = await openNow();
    check(what, Object.keys(expected).every((key) => open[key] === expected[key]), JSON.stringify(open));
  };
  const selectAndArm = async () => {
    await tapPlace(launcher.pos, 'the launcher');
    await tapButton('Units');
    await tapTab('Sites');
    await tapButton(/^Airfield/);
  };

  await selectAndArm();
  await tapButton('Menu');
  await isOpen('a selection, an armed tool and the menu are up', { ...armed, menu: true, banner: false });
  await backCloses('the menu', armed);
  await backCloses('the armed tool', selected);
  await backCloses('the selection', nothing);

  await selectAndArm();
  await tapButton('Menu');
  await tapButton('Unit editor');
  await isOpen('a selection, an armed tool and the unit editor are up', { ...armed, editor: true, banner: false });
  await backCloses('the unit editor', armed);
  await backCloses('the armed tool again', selected);
  await backCloses('the selection again', nothing);

  await tapPlace(launcher.pos, 'the launcher');
  await frames(2);
  const panel = page.getByRole('region', { name: 'Selection' });
  check('a tapped unit shows its panel', (await panel.count()) === 1 && (await openNow()).selection === launcher.id);
  await backCloses('a unit selected on the map', nothing);
  check('and its panel is gone', (await panel.count()) === 0);

  // A notice stays up for 3.5 s, less than a picture can take at --dsf 2: hold its timer for the picture.
  await page.evaluate(() => {
    const real = window.setTimeout;
    window.setTimeout = (run, ms, ...rest) => real(run, ms === 3500 ? 30_000 : ms, ...rest);
    window.__restoreTimeout = () => (window.setTimeout = real);
  });
  // Both in one go: the second press is certainly inside the time that leaves the app.
  const [first, second] = await page.evaluate(() => [window.__skyOnBack(), window.__skyOnBack()]);
  await frames(2);
  check('with nothing open, back stays and then leaves', first === true && second === false, `answered ${first}, ${second}`);
  check('the first press says how to leave', (await notice()) === EXIT_NOTICE, await notice());
  await shot('13-back-notice');
  check('the notice is still up in the picture', (await notice()) === EXIT_NOTICE, await notice());
  await page.evaluate(() => window.__restoreTimeout());
  // Out of the way of the pictures that follow.
  await page.locator('.sc-toast').waitFor({ state: 'detached', timeout: 40_000 });
}

/** The camera button goes round the modes that make sense for what is selected. */
async function cameras() {
  const battery = await state((s) => s.scenario.value.defences.find((d) => d.kind === 'mediumRange'));
  await state((s, id) => s.select({ type: 'defence', id }), battery.id);
  const camera = page.getByRole('button', { name: /^Camera:/ });
  const pose = () =>
    page.evaluate(() => {
      const c = window.__sky.viewer.camera;
      const p = c.positionCartographic;
      return { pitch: (c.pitch * 180) / Math.PI, lon: (p.longitude * 180) / Math.PI, lat: (p.latitude * 180) / Math.PI, height: p.height };
    });
  await camera.tap();
  await settle();
  check('Top down looks straight down', (await state((s) => s.cameraMode.value)) === 'topDown' && (await pose()).pitch < -89);
  await shot('11-top-down');
  await camera.tap();
  await settle();
  const at = await pose();
  check('Unit view stands at the unit', (await state((s) => s.cameraMode.value)) === 'unitView' && Math.hypot(at.lon - battery.pos.lon, at.lat - battery.pos.lat) < 0.001);
  await shot('12-unit-view');
  await camera.tap();
  check('and round to Free again', (await state((s) => s.cameraMode.value)) === 'free');
  await state((s) => s.select(null));
}

async function running() {
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  const before = await state((s) => s.sim.value.time);
  await sleep(700);
  check('Pause stops the clock', (await state((s) => s.sim.value.time)) === before);
  const next = await state((s) => s.sim.value.nextScheduledLaunch());
  await tapButton('Skip to next launch');
  const after = await state((s) => s.sim.value.time);
  check('Skip goes to the next launch', next !== null && Math.abs(after - next) < 0.2, `${after.toFixed(1)} s`);
  // Here, with almost the whole attack still to come: at 60x a few real seconds are minutes of the run.
  for (const [name, scale] of [['Play', 1], ['4x', 4], ['16x', 16], ['60x', 60], ['Pause', 0], ['Play', 60], ['1x', 1], ['Pause', 0]]) {
    await tapButton(name);
    check(`time control ${name}`, (await state((s) => s.timeScale.value)) === scale);
  }
  await background();
  // How far the run got meanwhile depends on how fast this machine draws: go on from the same moment everywhere.
  await state((s, t) => s.seek(t), after);
  await skipUntil('a missile attack being met', (s) => {
    const { threats, interceptors } = s.sim.value;
    return interceptors.length >= 2 && threats.some((t) => t.kind === 'ballistic' && t.timeToImpact < 105) && threats.length >= 5;
  });
  await look({ north: -190_000, east: 90_000, height: 105_000, pitch: -24, heading: -27 });
  await tapButton('Play');
  await tapButton('4x');
  await frames(6);
  await tapButton('Pause');
  await shot('05-run-wide');
  await cameras();

  await state((s, t) => s.seek(t), after);
  await skipUntil('a cruise missile near the city', (s) => s.sim.value.threats.some((t) => t.kind === 'cruise' && t.seen && t.timeToImpact < 150 && t.timeToImpact > 60));
  await page.locator('.sc-chip').first().tap();
  check('a tap on a threat chip selects a threat', await state((s) => s.selection.value?.type === 'threat'));
  const threat = await state((s) => s.sim.value.threats.find((t) => t.kind === 'cruise' && t.seen && t.timeToImpact < 150 && t.timeToImpact > 60).id);
  await state((s, id) => s.select({ type: 'threat', id }), threat);
  await tapButton('Priority');
  check('Priority marks the threat', await state((s, id) => s.sim.value.threats.find((t) => t.id === id)?.priority === true, threat));
  await tapButton('Follow');
  // Straight to 1x: "Play" would first go on at the last speed, and a threat marked for priority does not last long.
  await tapButton('1x');
  await frames(8);
  check('the camera follows', await state((s) => s.cameraMode.value === 'follow'));
  await tapButton('Pause');
  await settle();
  check(
    'the followed threat is still flying for the picture',
    await state((s, id) => s.cameraMode.value === 'follow' && s.sim.value.threats.some((t) => t.id === id), threat),
  );
  await shot('06-follow');
  await tapButton('Follow');
  check('Follow lets go again', await state((s) => s.cameraMode.value === 'free'));
  await state((s) => s.select(null));
  await interceptorRow(after);
}

/** The blue row covers nothing and nothing covers it; its cards are smaller than the red ones and big enough. */
async function rowClear(what) {
  await frames(2);
  const found = await page.evaluate(() => {
    const boxes = (q) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const others = ['.sc-strip:not(.sc-strip-blue)', '.sc-inspector', '.sc-open-inspector', '.sc-fans', '.sc-counts', '.sc-feed li', '.sc-timeline', '.sc-toast', '.sc-topbar button'];
    const [row] = boxes('.sc-strip-blue');
    const cards = boxes('.sc-card');
    const red = boxes('.sc-chip')[0];
    return {
      over: row ? others.filter((q) => boxes(q).some((b) => meet(row, b))) : ['nothing: there is no blue row'],
      small: cards.filter((c) => c.width < 44 || c.height < 44 || (red && (c.width >= red.width || c.height >= red.height))).length,
      above: !row || !red || row.bottom <= red.top,
    };
  });
  check(`${what}: the blue row is above the red one and covers nothing`, found.over.length === 0 && found.above, found.over.join(', '));
  check(`${what}: its cards are a little smaller than the red ones and at least 44 px`, found.small === 0, `${found.small} are not`);
}

/** The row, as the screen has it and as the run does. */
const cardsShown = () => page.locator('.sc-card').evaluateAll((all) => all.map((c) => `${c.querySelector('.sc-ellipsis').textContent} ${c.querySelector('.sc-chip-time').textContent}`));
const cardsWanted = () =>
  state((s) => {
    const names = { ballistic: 'Ballistic', cruise: 'Cruise', drone: 'Drone', rocket: 'Rocket' };
    const left = (t) => {
      const n = Math.max(0, Math.ceil(t - 1e-6));
      return n < 60 ? `${n} s` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
    };
    return [...s.sim.value.interceptors]
      .sort((a, b) => a.timeToTarget - b.timeToTarget || a.id - b.id)
      .slice(0, 24)
      .map((it) => `${names[it.threatKind]} ${left(it.timeToTarget)}`);
  });
const chosenShot = () => state((s) => s.sim.value.interceptors.find((i) => i.id === s.selection.value?.id) ?? null);

/** Which marks are on the map for a selection, and how far each is from a place in the air. */
const marksAt = (places) =>
  page.evaluate((all) => {
    const { scene } = window.__sky.viewer;
    const at = all.map(({ lon, lat, h }) => scene.globe.ellipsoid.cartographicToCartesian({ longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180, height: h }));
    const found = { highlight: [], reticle: [] };
    for (let i = 0; i < scene.primitives.length; i++) {
      const list = scene.primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) {
        const o = list.get(j);
        const mark = typeof o.image === 'string' && o.show ? /^sc:mark:(highlight|reticle)$/.exec(o.image)?.[1] : null;
        if (mark) found[mark].push(at.map((p) => Math.round(Math.hypot(o.position.x - p.x, o.position.y - p.y, o.position.z - p.z))));
      }
    }
    return found;
  }, places);

/** The blue row above the red one: a card for each interceptor in the air, its panel, and a tap on the map. */
async function interceptorRow(from) {
  const left = await state((s) => s.sim.value.time);
  await state((s, t) => s.seek(t), from);
  await skipUntil('several interceptors with time to go', (s) => s.sim.value.interceptors.length >= 3 && s.sim.value.interceptors.some((i) => i.timeToTarget > 9), { step: 0.5 });
  await state((s) => s.fitScenario());
  await settle();
  const [shown, wanted] = [await cardsShown(), await cardsWanted()];
  check('the blue row has a card for every interceptor in the air, soonest first', JSON.stringify(shown) === JSON.stringify(wanted), `${shown.join(', ')} | ${wanted.join(', ')}`);
  await rowClear('in a fight');
  await shot('40-interceptor-row');

  // The one with the longest to go stays up for what follows.
  await page.locator('.sc-card').last().tap();
  await panel().waitFor();
  const it = await chosenShot();
  check('a tap on a card selects that interceptor', it !== null && (await state((s) => s.selection.value.type)) === 'interceptor');
  await frames(2);
  const inSight = await page.evaluate(() => {
    const [row, card] = ['.sc-strip-blue', '.sc-card.sc-on'].map((q) => document.querySelector(q)?.getBoundingClientRect());
    return Boolean(row && card && card.left >= row.left - 1 && card.right <= row.right + 1);
  });
  check('and its card is in sight, though the row now ends at the panel', inSight);
  const facts = Object.fromEntries(
    await panel().locator('.sc-facts > div').evaluateAll((rows) => rows.map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
  );
  check(
    'its panel says where from, after what, and how long, fast, high and likely',
    Object.keys(facts).join() === 'From,Target,Time to go,Speed,Height,Chance to hit' &&
      /battery.*, launcher\s[1-4]$/.test(facts.From) && facts.Speed === `${Math.round(it.speed * 3.6)} km/h` && / k?m$/.test(facts.Height) && /^\d+%$/.test(facts['Chance to hit']),
    JSON.stringify(facts),
  );
  const prey = await state((s, id) => s.sim.value.threats.find((t) => t.id === id)?.pos ?? null, it.threatId);
  const marks = await marksAt([it.pos, prey]);
  check(
    'it is ringed on the map, and its threat has the sight, up in the air',
    marks.highlight.length === 1 && marks.highlight[0][0] < 100 && marks.reticle.length === 1 && marks.reticle[0][1] < 100,
    JSON.stringify(marks),
  );
  await rowClear('with its panel open');
  await tapButton('Timeline');
  await state((s) => s.notify('Press back again to leave'));
  await rowClear('with the timeline and a notice too');
  await shot('41-interceptor-panel');
  await tapButton('Timeline');

  await panel().getByRole('button', { name: 'Follow' }).tap();
  await settle();
  const range = () =>
    page.evaluate(({ lon, lat, h }) => {
      const { scene, camera } = window.__sky.viewer;
      const p = scene.globe.ellipsoid.cartographicToCartesian({ longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180, height: h });
      return Math.hypot(p.x - camera.positionWC.x, p.y - camera.positionWC.y, p.z - camera.positionWC.z);
    }, it.pos);
  const behind = await range();
  check('Follow puts the camera behind it', (await state((s) => s.cameraMode.value)) === 'follow' && behind > 2000 && behind < 8000, `${behind.toFixed()} m`);
  await shot('42-interceptor-follow');

  await panel().getByRole('button', { name: 'Show target' }).tap();
  check('Show target selects its threat', await state((s, id) => s.selection.value?.type === 'threat' && s.selection.value.id === id, it.threatId));
  await state((s) => s.setCameraMode('free'));

  // Past its time: gone, and back again after going back.
  await state((s, id) => s.select({ type: 'interceptor', id }), it.id);
  await panel().getByRole('button', { name: 'Follow' }).tap();
  await frames(3);
  const before = await state((s) => s.sim.value.time);
  await skipUntil('that interceptor to be gone', (s) => !s.sim.value.interceptors.some((i) => i.id === s.selection.value.id), { step: 0.5 });
  await sleep(300);
  await frames(3);
  check(
    'once it is gone the panel says so, and the camera is free again',
    /Not in the air/.test(await panel().innerText()) && (await state((s) => s.cameraMode.value)) === 'free',
  );
  await state((s, t) => s.seek(t), before);
  await sleep(300);
  await frames(3);
  const [again, due] = [await cardsShown(), await cardsWanted()];
  check('going back brings it, its panel and the row again', (await chosenShot())?.id === it.id && /Time to go/.test(await panel().innerText()) && JSON.stringify(again) === JSON.stringify(due));
  await state((s) => s.select(null));
  await mapTap();
  // Back to where the game stood, for the report.
  await state((s, t) => s.seek(t), left);
}

/** A tap on an interceptor on the map, one that is clear of every threat and unit, seen from right above. */
async function mapTap() {
  await skipUntil(
    'an interceptor well away from everything',
    (s) => {
      const { interceptors, threats, sites, defences, launchers } = s.sim.value;
      const apart = (a, b) => Math.hypot(a.pos.lat - b.pos.lat, (a.pos.lon - b.pos.lon) * Math.cos((a.pos.lat * Math.PI) / 180)) * 111_000;
      return interceptors.some((i) => [...threats, ...sites, ...defences, ...defences.flatMap((d) => d.stands), ...launchers].every((o) => apart(i, o) > 1500));
    },
    { step: 0.25 },
  );
  const it = await state((s) => {
    const { interceptors, threats, sites, defences, launchers } = s.sim.value;
    const apart = (a, b) => Math.hypot(a.pos.lat - b.pos.lat, (a.pos.lon - b.pos.lon) * Math.cos((a.pos.lat * Math.PI) / 180)) * 111_000;
    return interceptors.find((i) => [...threats, ...sites, ...defences, ...defences.flatMap((d) => d.stands), ...launchers].every((o) => apart(i, o) > 1500));
  });
  await page.evaluate((view) => window.__sky.setCamera(view), { lon: it.pos.lon, lat: it.pos.lat, height: it.pos.h + 6000, heading: 0, pitch: -90, roll: 0 });
  await settle();
  const at = await page.evaluate(({ lon, lat, h }) => {
    const { scene } = window.__sky.viewer;
    const p = scene.cartesianToCanvasCoordinates(scene.globe.ellipsoid.cartographicToCartesian({ longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180, height: h }));
    return p ? { x: p.x, y: p.y } : null;
  }, it.pos);
  await tapAt(at, 'the interceptor on the map');
  check('a tap on an interceptor on the map selects it', await state((s, id) => s.selection.value?.type === 'interceptor' && s.selection.value.id === id, it.id), await state((s) => JSON.stringify(s.selection.value)));
  await state((s) => s.select(null));
}

/** The Android shell sends "skypause" when the app leaves the screen. */
async function background() {
  const time = () => state((s) => s.sim.value.time);
  await tapButton('4x');
  const running = await time();
  await until('the clock to run', (s, t) => s.sim.value.time > t, running);
  await page.evaluate(() => window.dispatchEvent(new Event('skypause')));
  const held = await time();
  await sleep(700);
  await frames(3);
  check('leaving the screen pauses the run', (await state((s) => s.timeScale.value)) === 0 && (await time()) === held, `at ${held.toFixed(1)} s`);
  await button('Play').waitFor();
  await shot('14-paused');
  await tapButton('1x');
  await until('the clock to go on', (s, t) => s.sim.value.time > t + 0.5, held);
  check('a tap on a speed button goes on with the run', (await state((s) => s.timeScale.value)) === 1);
  await tapButton('Pause');
}

/** Skips to the end of the run and returns what was hit on the way, and who fired at what. */
const runToEnd = () =>
  page.evaluate(() => {
    const { store } = window.__sky.game;
    const list = [];
    while (store.phase.peek() === 'run') {
      const events = store.advance(10);
      for (const e of events) {
        if (e.type === 'intercept' || e.type === 'impact') list.push({ type: e.type, time: e.time, pos: e.pos });
        if (e.type === 'interceptorLaunched') list.push({ type: e.type, by: e.defenceKind, at: e.kind });
      }
      if (events.length === 0 && store.sim.peek().time > 20_000) break;
    }
    return list;
  });

/** From the report, the same scenario once more, held at its start. */
async function runAgain() {
  await tapButton('Run again');
  await until('the next run', (s) => s.phase.value === 'run' && s.sim.value !== null);
  await tapButton('Pause');
}

/** Ends the run on the report. */
async function report() {
  await page.locator('.sc-chip').first().tap();
  check('a threat is selected as the run ends', await state((s) => s.selection.value?.type === 'threat'));
  await runToEnd();
  await page.getByRole('dialog', { name: 'Report' }).waitFor();
  await shot('08-report');
  const answer = await page.evaluate(() => window.__skyOnBack());
  await frames(2);
  check('back on the report has nothing hidden to close first', answer === true && (await notice()) === EXIT_NOTICE, `answered ${answer}, "${await notice()}"`);
  await tapButton('View map');
  await button('Show report').waitFor();
  await tapButton('Show report');
  await reportRewind();
}

/** Runs the same game again, up to a hit already known to come, and watches it at normal speed. */
async function effects() {
  // The first run had a tap on Priority in it, which changes what follows. A run that
  // nobody touches says which hits come, and the run after it has to bring them again.
  await runAgain();
  const all = await runToEnd();
  const hits = all.filter((e) => e.pos);
  await page.getByRole('dialog', { name: 'Report' }).waitFor();
  await runAgain();
  const near = (h) => Math.hypot((h.pos.lon - area.lon) * Math.cos((area.lat * Math.PI) / 180), h.pos.lat - area.lat);
  const low = hits.filter((h) => h.pos.h < 5000);
  const hit = (low.length ? low : hits).reduce((a, b) => (near(b) < near(a) ? b : a));
  console.log(`     ${hit.type} at ${hit.pos.lon.toFixed(3)}, ${hit.pos.lat.toFixed(3)}, ${(hit.pos.h / 1000).toFixed(1)} km up, after ${hit.time.toFixed(0)} s`);
  await state((s, t) => s.advance(t - s.sim.value.time - 3), hit.time);
  await look({ north: -9000, east: 0, height: 5000 + hit.pos.h, pitch: -28 }, hit.pos);
  await page.evaluate((time) => {
    window.__sky.game.store.onEvents((events) => {
      if (events.some((e) => (e.type === 'intercept' || e.type === 'impact') && Math.abs(e.time - time) < 0.1)) {
        // Effects last a second or two of real time, less than a screenshot takes here: hold the clock.
        const held = performance.now() + 350;
        performance.now = () => held;
        window.__hit = true;
      }
    });
  }, hit.time);
  await tapButton('Play');
  await page.waitForFunction(() => window.__hit === true, null, { polling: 30 });
  check('the same scenario plays out the same way again', true);
  await shot('07-effect');
  await page.evaluate(() => delete performance.now);
  await tapButton('END');
  check('END goes back to planning from a run', await state((s) => s.phase.value === 'plan'));
}

/** The symbols of launchers on the map, with where they are on the screen. */
const standsShown = () =>
  page.evaluate(() => {
    const { scene } = window.__sky.viewer;
    const found = [];
    for (let i = 0; i < scene.primitives.length; i++) {
      const list = scene.primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) {
        const o = list.get(j);
        if (typeof o.image !== 'string' || !o.image.startsWith('sc:mark:stand') || !o.show) continue;
        const { longitude, latitude } = scene.globe.ellipsoid.cartesianToCartographic(o.position);
        found.push({ lon: (longitude * 180) / Math.PI, lat: (latitude * 180) / Math.PI, solid: o.color.alpha, empty: o.image.endsWith('Empty'), chosen: o.image.includes('Chosen') });
      }
    }
    return found;
  });
const metresApart = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111_195;

/** The heights that tell where the launchers stand have come. */
const placesKnown = () =>
  until('the places of all launchers', (s) => {
    const armed = s.scenario.value.defences.filter((d) => s.catalog.value.defences[d.kind].weapon?.type === 'missile');
    return armed.length > 0 && armed.every((d) => s.stands.value.has(d.id));
  });

/** Batteries on the shores of the play area: all their launchers are to be seen, and none moves when the run starts. */
async function launchersAtTheShore() {
  await look({ north: 0, east: 0, height: 30_000, pitch: -90 });
  const spots = await page.evaluate(({ lon, lat }) => {
    const { globe } = window.__sky.viewer.scene;
    const height = (x, y) => globe.getHeight({ longitude: (x * Math.PI) / 180, latitude: (y * Math.PI) / 180, height: 0 }) ?? 0;
    const east = Math.cos((lat * Math.PI) / 180);
    const found = [];
    // Low land with the sea 300 m away on one side, on a grid of 500 m, 4 km from each other.
    for (let i = -16; i <= 16; i++) {
      for (let j = -16; j <= 16; j++) {
        const p = { lon: lon + (j * 0.0045) / east, lat: lat + i * 0.0045 };
        if (found.length === 6 || found.some((q) => Math.hypot((q.lon - p.lon) * east, q.lat - p.lat) < 0.036)) continue;
        const h = height(p.lon, p.lat);
        const sea = [[0.0027, 0], [-0.0027, 0], [0, 0.0027], [0, -0.0027]].some(([x, y]) => height(p.lon + x / east, p.lat + y) < 0.01);
        if (h > 2 && h < 60 && sea) found.push(p);
      }
    }
    return found;
  }, area);
  check('the play area has shores to stand on', spots.length >= 3, `${spots.length} places`);
  await state((s, places) => {
    s.newScenario();
    for (const p of places) s.place('defence', 'mediumRange', p);
    const [first] = s.scenario.value.defences;
    s.addOrder(s.place('launcher', 'drone', { lon: first.pos.lon, lat: first.pos.lat + 1 }), first.id);
    s.setTool({ type: 'none' });
    s.select(null);
  }, spots);
  await placesKnown();
  const seen = async (p) => {
    await look({ north: 0, east: 0, height: 10_500, pitch: -90 }, p);
    return (await standsShown()).filter((q) => metresApart(p, q) < 1300 && q.solid > 0.25);
  };
  const planned = [];
  for (const p of spots) planned.push(await seen(p));
  const away = planned.map((four, i) => four.map((q) => metresApart(spots[i], q)));
  check(
    'every battery at the shore shows four launchers, none nearer than 600 m',
    away.every((four) => four.length === 4 && four.every((m) => m > 599 && m < 1201)),
    away.map((four) => four.map((m) => m.toFixed()).join('/')).join(', '),
  );
  await shot('49-launchers-shore');
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  const moved = [];
  for (const [i, p] of spots.entries()) {
    const now = await seen(p);
    if (now.length !== 4 || !now.every((q) => planned[i].some((r) => metresApart(q, r) < 0.01))) moved.push(i + 1);
  }
  check('in the run each stands exactly where it stood', moved.length === 0, moved.length ? `not at ${moved.join(', ')}` : '');
  await tapButton('END');
}

/** One battery with several targets at once: its launchers on the map, in the run and in its panel. */
async function launchersOfABattery() {
  const home = { lon: area.lon + 0.05, lat: area.lat + 0.09 };
  await state((s, a) => {
    s.newScenario();
    const city = s.place('site', 'city', { lon: a.lon + 0.05, lat: a.lat - 0.02 });
    window.__battery = s.place('defence', 'longRange', a);
    s.setFacing(window.__battery, 0);
    for (let i = 0; i < 4; i++) {
      const from = s.place('launcher', 'ballistic', { lon: a.lon - 0.6 + 0.4 * i, lat: a.lat + 3 });
      s.updateOrder(from, s.addOrder(from, city), { count: 6, interval: 2 });
    }
    s.setTool({ type: 'none' });
    s.select(null);
  }, home);
  const id = await page.evaluate(() => window.__battery);
  await look({ north: 0, east: 0, height: 60_000, pitch: -90 }, home);
  check('from far away a battery is one symbol', (await standsShown()).length === 0);
  await placesKnown();
  await look({ north: 0, east: 0, height: 10_500, pitch: -90 }, home);
  const planned = await standsShown();
  check(
    'from 10 km its four launchers stand around it',
    planned.length === 4 && planned.every((p) => p.solid === 1 && Math.abs(metresApart(home, p) - 1200) < 20),
    planned.map((p) => `${metresApart(home, p).toFixed()} m`).join(', '),
  );
  await tapPlace(planned[0], 'a launcher of the battery');
  check('a tap on a launcher selects its battery', await state((s, d) => s.selection.value?.type === 'defence' && s.selection.value.id === d, id));
  await frames(2);
  check('and outlines its launchers', planned.every((p) => !p.chosen) && (await standsShown()).filter((p) => p.chosen).length === 4);
  const first = await panel().locator('.sc-body > :first-child').innerText();
  const facts = await panel().locator('.sc-facts').innerText();
  check('its panel says first, and once, how many launchers and missiles it has', first === '4 launchers, 4 missiles on each' && !/Launchers|Missiles/.test(facts), `${first} | ${facts.replace(/\s+/g, ' ')}`);
  check('and the buttons that point its fan are in view under that', await inView('.sc-radar-fan .sc-row'));
  await shot('45-launchers-plan');

  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  const same = await standsShown();
  check('in the run they stand where they stood', same.length === 4 && same.every((p) => planned.some((q) => metresApart(p, q) < 1)));
  await skipUntil('the first shot', (s, events) => events.some((e) => e.type === 'interceptorLaunched'), { step: 0.25 });
  // In small steps from here, so that the trails begin where the missiles do.
  for (let i = 0; i < 8; i++) {
    await state((s) => s.advance(0.4));
    await frames(1);
  }
  const fired = await state((s) => [...new Set(s.sim.value.interceptors.map((i) => i.stand))]);
  check('with several targets it has fired from several launchers', fired.length >= 3, `launchers ${fired.join(', ')}`);
  await look({ north: -12_800, east: 0, height: 5200, pitch: -22 }, home);
  await frames(3);
  await shot('46-launchers-firing');

  /** The boxes as they are read, and as the run has it. */
  const boxes = () => panel().getByRole('group', { name: 'Launchers' }).locator('li').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
  const wanted = () =>
    state((s, d) => s.sim.value.defences.find((x) => x.id === d).stands.map(({ ammo, reload }, i) => {
      const left = Math.ceil(reload - 1e-6);
      return `Launcher ${i + 1}: ${ammo === 0 ? 'empty' : `${ammo} missile${ammo === 1 ? '' : 's'} left, ${left > 0 ? `reloading, ${left} s` : 'ready'}`}`;
    }), id);
  const agrees = async (what) => {
    await sleep(400);
    await frames(2);
    const [shown, due] = [await boxes(), await wanted()];
    const heading = await panel().locator('.sc-stands h3').textContent();
    const left = await state((s, d) => s.sim.value.defences.find((x) => x.id === d).ammo, id);
    check(`${what}: the row of launchers in the panel agrees with the run`, JSON.stringify(shown) === JSON.stringify(due) && heading.includes(` ${left} missile`), `${heading} | ${shown.join('; ')}`);
  };
  await agrees('while they reload');
  const then = await wanted();
  const time = await state((s) => s.sim.value.time);
  await skipUntil('an empty launcher', (s) => s.sim.value.defences[0].stands.some((x) => x.ammo === 0), { step: 0.25 });
  await agrees('with an empty one');
  await panel().locator('.sc-stands').evaluate((row) => row.scrollIntoView({ block: 'center' }));
  await look({ north: 0, east: 0, height: 10_500, pitch: -90 }, home);
  const empty = await state((s) => s.sim.value.defences[0].stands.filter((x) => x.ammo === 0).length);
  const dim = (await standsShown()).filter((p) => p.empty && p.solid < 0.7).length;
  check('an empty launcher is dimmed on the map', dim === empty, `${dim} of ${empty}`);
  await shot('47-launchers-empty');
  await state((s, t) => s.seek(t), time);
  check('going back in time gives the launchers their missiles again', JSON.stringify(await wanted()) === JSON.stringify(then));
  await agrees('after going back');
  await tapButton('END');

  // The most a player can enter.
  await state((s) => {
    const catalog = JSON.parse(s.exportCatalog());
    Object.assign(catalog.defences.longRange.weapon, { launchers: 8, ammo: 9999 });
    s.importCatalog(JSON.stringify(catalog));
  });
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  await state((s, d) => s.select({ type: 'defence', id: d }), id);
  await frames(2);
  const full = await panel().locator('.sc-stands li').evaluateAll((all) => all.map((b) => ({ said: b.innerText.split('\n')[0], cut: b.scrollWidth > b.clientWidth })));
  check('eight launchers with the longest numbers fit in the panel', full.length === 8 && full.every((b) => b.said === '9999' && !b.cut), full.map((b) => b.said + (b.cut ? ' cut' : '')).join(', '));
  await shot('48-launchers-most');
  await tapButton('END');
  await state((s) => s.resetCatalog());
  await state((s) => s.select(null));
}

/** One launcher with four targets: its missiles leave one after another, with one glow at the launcher. */
async function oneAfterAnother() {
  const from = { lon: area.lon, lat: area.lat + 2 };
  await state((s, a) => {
    s.newScenario();
    const launcher = s.place('launcher', 'ballistic', a.from);
    for (let i = 0; i < 4; i++) s.addOrder(launcher, s.place('site', 'city', { lon: a.area.lon + 0.1 * i, lat: a.area.lat }));
    s.setTool({ type: 'none' });
    s.select(null);
  }, { from, area });
  await look({ north: 0, east: 0, height: 25_000, pitch: -90 }, from);
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  // Within one glow's time, some together and some apart, as fast time brings them: they must not lie on each other.
  const glows = await page.evaluate(() => {
    for (const seconds of [0.5, 1, 2]) window.__sky.game.store.advance(seconds);
    const { scene } = window.__sky.viewer;
    let shown = 0;
    for (let i = 0; i < scene.primitives.length; i++) {
      const list = scene.primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) shown += list.get(j).image === 'sc:mark:flash' && list.get(j).show ? 1 : 0;
    }
    return shown;
  });
  check('there is one launch flash at the launcher, however many have just left', glows === 1, `${glows}`);
  await state((s) => s.advance(6));
  const sent = await state((s) => s.events.value.filter((e) => e.type === 'launch').map((e) => ({ time: e.time, at: e.targetId })));
  check(
    'a launcher with four targets sends to each in turn, a second apart',
    sent.map((l) => l.time).join() === '0,1,2,3,5,6,7,8' && new Set(sent.slice(0, 4).map((l) => l.at)).size === 4,
    sent.map((l) => `${l.time} s`).join(', '),
  );
  await frames(3);
  await shot('50-one-after-another');
  await tapButton('END');
}

// ---------------------------------------------------------------- helpers for the parts below

const DEG = Math.PI / 180;
const wrap = (deg) => ((deg % 360) + 360) % 360;
/** How far apart two bearings are, 0 to 180. */
const apart = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/** The place at a bearing and distance from another, on a sphere: good to a pixel at these scales. */
function towards(from, bearingDeg, metres) {
  const d = metres / 6_371_009;
  const lat1 = from.lat * DEG;
  const lat = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearingDeg * DEG));
  const lon = from.lon * DEG + Math.atan2(Math.sin(bearingDeg * DEG) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat));
  return { lon: ((lon / DEG + 540) % 360) - 180, lat: lat / DEG };
}

function bearingTo(from, to) {
  const [a, b, dLon] = [from.lat * DEG, to.lat * DEG, (to.lon - from.lon) * DEG];
  return wrap(Math.atan2(Math.sin(dLon) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dLon)) / DEG);
}

/** The known game, planning, with nothing selected and the default numbers. */
async function freshGame(difficulty = 'medium') {
  await state((s) => {
    s.endRun();
    s.resetCatalog();
    s.updateSettings({ ranges: 'selected' });
  });
  await page.evaluate(([a, d, seed]) => window.__sky.game.quickStart(a.lon, a.lat, d, seed), [area, difficulty, Number(options.seed)]);
}

const panel = () => page.getByRole('region', { name: 'Selection' });
const textbox = (name) => page.getByRole('textbox', { name, exact: true });
/** The label and value pairs of a group in the panel. */
const pairs = (group) =>
  panel()
    .getByRole('group', { name: group, exact: true })
    .locator('dl > div')
    .evaluateAll((rows) => Object.fromEntries(rows.map((r) => [r.querySelector('dt').textContent.trim(), r.querySelector('dd').textContent.trim()])));

/** The run as the rules have it, and how much of it is on the screen. */
const moment = async () => {
  await frames(4);
  return page.evaluate(() => {
    const { store } = window.__sky.game;
    const run = store.sim.peek();
    const brief = (o) => [o.id, o.kind ?? '', o.pos.lon, o.pos.lat, o.pos.h];
    const shown = { flyers: 0, debris: 0, effects: 0, trails: 0 };
    const { primitives } = window.__sky.viewer.scene;
    for (let i = 0; i < primitives.length; i++) {
      const list = primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) {
        const o = list.get(j);
        if (!o.show) continue;
        const image = typeof o.image === 'string' ? o.image : '';
        if (image.startsWith('sc:flyer:')) shown.flyers++;
        else if (/^sc:mark:(flash|burst|puff|smoke)$/.test(image)) shown.effects++;
        else if (o.pixelSize !== undefined) shown.debris++;
      }
    }
    return {
      time: run.time,
      reached: store.reached.peek(),
      scale: store.timeScale.peek(),
      phase: store.phase.peek(),
      clock: document.querySelector('#sc-sim-time')?.textContent ?? '',
      threats: run.threats.map(brief),
      interceptors: run.interceptors.map(brief),
      debris: run.debris.map(brief),
      hp: [...run.sites, ...run.defences].map((u) => u.hp),
      ammo: run.defences.map((d) => d.ammo),
      lateEvents: store.events.peek().filter((e) => e.time > run.time + 1e-6).length,
      shown,
    };
  });
};
const inTheAir = (m) => JSON.stringify([m.threats, m.interceptors, m.debris, m.hp, m.ammo]);
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const tally = (m) => `${m.threats.length} threats, ${m.interceptors.length} interceptors, ${m.debris.length} pieces at ${m.time.toFixed(2)} s; on screen ${m.shown.flyers} and ${m.shown.debris}`;
/**
 * Everything drawn in the air belongs to the run as it stands, and nothing is missing.
 * After a jump in time no flash or ring of another moment may be left either.
 */
function checkOnScreen(what, m, jumped = true) {
  check(
    `${what}: the screen shows exactly what is in the air`,
    m.shown.flyers === m.threats.length + m.interceptors.length && m.shown.debris === m.debris.length && (!jumped || m.shown.effects === 0),
    `${tally(m)}, ${m.shown.effects} effects`,
  );
}
const same = (e) => [e.type, e.time.toFixed(3), e.threatId ?? '', e.interceptorId ?? '', e.defenceId ?? '', e.debrisId ?? ''].join(' ');

/** Starts the known game with the RUN button, paused, seen whole, with every event noted in `window.__log`. */
async function startPaused() {
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  await state((s) => {
    s.fitScenario();
    window.__log = [];
    window.__unlog?.();
    window.__unlog = s.onEvents((events) => window.__log.push(...events));
  });
  await settle();
}

/** A finger, for drags: Playwright's touchscreen can only tap. */
let cdp;
async function finger(type, x, y) {
  cdp ??= await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
}

// ---------------------------------------------------------------- the numbers a player reads and changes

const speedOf = (group, kind) =>
  state((s, [g, k]) => (g === 'launcher' ? s.catalog.value.launchers[k].speed : s.catalog.value.defences[k].weapon.speed) * 3.6, [group, kind]);
const editorValue = (name) => page.getByRole('dialog', { name: 'Unit editor' }).getByRole('textbox', { name, exact: true }).inputValue();
const editorKind = () => page.locator('.sc-editor-item[aria-pressed="true"]').textContent();
const firstOf = (list, kind) => state((s, [l, k]) => s.scenario.value[l].find((u) => u.kind === k), [list, kind]);

/** Opens the page again, as after closing the app. The browser's storage stays. */
async function reload() {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (!(await waitForHook(page, failures))) throw new Error('the app did not start again');
  await withTimeout(page.evaluate(() => window.__sky.ready), 60_000, 'window.__sky.ready');
}

async function numbers() {
  await freshGame();
  await settle();

  // The palette says what each unit can do, from the numbers.
  const lines = () =>
    page.locator('.sc-entry').evaluateAll((all) => Object.fromEntries(all.map((e) => [e.querySelector('.sc-entry-name').textContent.trim(), e.querySelector('.sc-entry-can').textContent.replace(/\s+/g, ' ').trim()])));
  const wanted = {
    Sites: { City: '100 hit points', Harbour: '120 hit points', 'Oil refinery': '90 hit points' },
    Blue: { 'Radar station': 'no weapon, sees 300 km', 'Long-range battery': 'hits ballistic, 4 × 4 missiles', 'High-altitude battery': 'hits ballistic, 4 × 4 missiles', 'Short-range battery': 'hits cruise, drone, rocket, 4 × 4 missiles' },
    Red: { 'Ballistic launcher': '5500 km/h, up to 2000 km', 'Cruise launcher': '805 km/h, up to 1500 km', 'Drone launch site': '315 km/h, up to 1000 km', 'Rocket battery': '1980 km/h, up to 60 km' },
  };
  for (const [tab, some] of Object.entries(wanted)) {
    await tapTab(tab);
    await frames(2);
    const shown = await lines();
    const wrong = Object.entries(some).filter(([name, line]) => shown[name] !== line);
    check(`the ${tab} palette says what every unit can do`, wrong.length === 0 && Object.values(shown).every((l) => l !== ''), JSON.stringify(shown));
    await shot(`23-palette-${tab.toLowerCase()}`);
  }

  // A launcher's speed: stepper, unit editor, stored number and palette are one and the same.
  const rocket = await firstOf('launchers', 'rocket');
  await state((s, id) => s.select({ type: 'launcher', id }), rocket.id);
  check('the launcher panel shows the speed in km/h', (await textbox('Speed').inputValue()) === '1980' && /km\/h/.test(await panel().innerText()));
  await tapButton('Increase Speed');
  check('a tap on + adds 10 km/h', (await textbox('Speed').inputValue()) === '1990' && Math.abs((await speedOf('launcher', 'rocket')) - 1990) < 1e-6, `${await speedOf('launcher', 'rocket')} km/h kept`);
  await tapButton('Decrease Speed');
  await tapButton('Decrease Speed');
  check('a tap on - takes 10 km/h off', (await textbox('Speed').inputValue()) === '1970');
  await shot('18-launcher-speed');
  await tapButton('Edit numbers');
  check('Edit numbers opens the unit editor on that kind', (await editorKind()).trim() === 'Rocket battery', await editorKind());
  check('and the editor shows the same speed', (await editorValue('Speed')) === '1970', await editorValue('Speed'));
  await tapButton('Close');
  const battery = await firstOf('defences', 'mediumRange');
  await state((s, id) => s.select({ type: 'defence', id }), battery.id);
  const before = Number(await textbox('Interceptor speed').inputValue());
  await tapButton('Decrease Interceptor speed');
  check('the battery panel steps the interceptor speed by 10 km/h', Number(await textbox('Interceptor speed').inputValue()) === before - 10, `${before} to ${await textbox('Interceptor speed').inputValue()}`);
  await tapButton('Edit numbers');
  check('its Edit numbers opens the editor on the battery', (await editorKind()).trim() === 'Medium-range battery' && (await editorValue('Interceptor speed')) === String(before - 10));
  await tapButton('Close');
  await state((s) => s.select(null));
  if (await button('Units').count()) await tapButton('Units');
  await tapTab('Red');
  await frames(2);
  check('the palette follows an edited number', (await lines())['Rocket battery'] === '1970 km/h, up to 60 km', (await lines())['Rocket battery']);

  // No speed in m/s anywhere: panels, palette (above) and every page of the editor. The climb rate is no speed over ground.
  const metric = [];
  for (const [group, list] of [['launcher', 'launchers'], ['defence', 'defences']]) {
    for (const unit of await state((s, l) => [...new Map(s.scenario.value[l].map((u) => [u.kind, u])).values()], list)) {
      await state((s, [type, id]) => s.select({ type, id }), [group, unit.id]);
      await frames(2);
      if (/m\/s/.test((await panel().textContent()).replace(/km\/h/g, ''))) metric.push(`panel ${unit.kind}`);
    }
  }
  await state((s) => s.select(null));
  await tapButton('Menu');
  await tapButton('Unit editor');
  for (const item of await page.locator('.sc-editor-item').all()) {
    await item.tap();
    for (const label of await page.locator('.sc-editor-label').allTextContents()) {
      if (/m\/s/.test(label) && !/climb/i.test(label)) metric.push(`editor: ${label}`);
    }
  }
  check('no speed is shown in m/s', metric.length === 0, metric.join('; '));
  check('the editor says what its numbers are', (await page.locator('.sc-editor-note').textContent()) === 'Numbers are game values, not exact real data. Change them as you like.');
  await tapButton('Close');

  // Kept on the device to the last digit.
  await reload();
  await tapButton('Menu');
  await tapButton('Unit editor');
  await tapButton(/^Rocket battery/);
  check('the speed is the same after the page is loaded again', (await editorValue('Speed')) === '1970', await editorValue('Speed'));
  // The button asks "Really reset all?" for three seconds only, less than two careful taps can take
  // where a frame takes half a second: two plain touches on the same spot, like a quick finger.
  const reset = await button('Reset all').boundingBox();
  const spot = [reset.x + reset.width / 2, reset.y + reset.height / 2];
  await page.touchscreen.tap(...spot);
  check('Reset all asks first', (await button('Really reset all?').count()) === 1 && Math.abs((await speedOf('launcher', 'rocket')) - 1970) < 1e-6);
  await page.touchscreen.tap(...spot);
  await frames(2);
  const defaults = {};
  for (const [name, kmh] of [['Drone launch site', '315'], ['Cruise launcher', '805'], ['Ballistic launcher', '5500'], ['Rocket battery', '1980']]) {
    await page.locator('.sc-editor-item', { hasText: name }).tap();
    defaults[name] = await editorValue('Speed');
    if (defaults[name] !== kmh) defaults.wrong = true;
  }
  check('Reset all brings the default speeds: drone 315, cruise 805, ballistic 5500 km/h', !defaults.wrong, JSON.stringify(defaults));
  await tapButton('Close');

  // A run uses the new number: the same single rocket, first as it is, then slowed down in its panel.
  const flight = async () => {
    await tapButton('RUN');
    await until('the run', (s) => s.phase.value === 'run');
    const times = await page.evaluate(() => {
      const { store } = window.__sky.game;
      let [launched, landed] = [null, null];
      while (store.phase.peek() === 'run' && landed === null) {
        for (const e of store.advance(1)) {
          if (e.type === 'launch') launched ??= e.time;
          if (e.type === 'impact') landed ??= e.time;
        }
      }
      return landed - launched;
    });
    await state((s) => s.endRun());
    return times;
  };
  await freshGame();
  await state((s) => {
    for (const d of [...s.scenario.value.defences]) s.removeUnit(d.id);
    for (const l of [...s.scenario.value.launchers]) if (l.kind !== 'rocket') s.removeUnit(l.id);
  });
  const usual = await flight();
  await state((s) => s.select({ type: 'launcher', id: s.scenario.value.launchers[0].id }));
  await textbox('Speed').fill('1500');
  await textbox('Speed').press('Enter');
  const slow = await flight();
  check('a slower rocket arrives later in a new run', slow > usual + 1, `${usual.toFixed(1)} s at 1980 km/h, ${slow.toFixed(1)} s at 1500 km/h`);
  await state((s) => s.resetCatalog());
}

// ---------------------------------------------------------------- the fan radar

/** A picture of the view once the ground lines in it have been rebuilt. */
async function drawnPicture() {
  // New ground lines are built in the background and take over when they are ready.
  await frames(3);
  await sleep(1500);
  await frames(2);
  return (await page.screenshot({ type: 'png' })).toString('base64');
}

const onMapAt = (spots) => page.evaluate((all) => all.map((at) => at !== null && document.elementFromPoint(at.x, at.y)?.tagName === 'CANVAS'), spots);
const spotsOf = async (places) => {
  const spots = [];
  for (const p of places) spots.push(await project(p));
  return spots;
};

/** Whether two pictures differ within `reach` px of each spot. */
async function changedAt(a, b, spots, reach = 4) {
  imagePage ??= await context.newPage();
  const seen = await imagePage.evaluate(
    async ([one64, two64, at, dsf, near]) => {
      const pixels = async (png) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const g = canvas.getContext('2d');
        g.drawImage(bitmap, 0, 0);
        return g.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [one, two] = [await pixels(one64), await pixels(two64)];
      return at.map((p) => {
        if (!p) return 0;
        let most = 0;
        const reach = near * dsf;
        for (let y = Math.round(p.y * dsf) - reach; y <= p.y * dsf + reach; y++) {
          for (let x = Math.round(p.x * dsf) - reach; x <= p.x * dsf + reach; x++) {
            if (x < 0 || y < 0 || x >= one.width || y >= one.height) continue;
            const i = (y * one.width + x) * 4;
            most = Math.max(most, Math.abs(one.data[i] - two.data[i]) + Math.abs(one.data[i + 1] - two.data[i + 1]) + Math.abs(one.data[i + 2] - two.data[i + 2]));
          }
        }
        return most;
      });
    },
    [a, b, spots, Number(options.dsf), reach],
  );
  await page.bringToFront();
  return seen.map((change) => change > 60);
}

/**
 * Whether a line is drawn at each place while the unit is selected: compares a picture
 * with it selected to one with nothing selected. Null where a panel is in the way.
 */
async function linesAt(id, places) {
  const spots = await spotsOf(places);
  await state((s) => s.select(null));
  const without = await drawnPicture();
  const freeWithout = await onMapAt(spots);
  await state((s, d) => s.select({ type: 'defence', id: d }), id);
  const selected = await drawnPicture();
  const freeWith = await onMapAt(spots);
  const seen = await changedAt(without, selected, spots);
  return seen.map((line, i) => (freeWithout[i] && freeWith[i] ? line : null));
}

const at = (unit, bearing, km) => towards(unit.pos, bearing, km * 1000);

/** The two fans of a selected battery as they should be on the ground, checked in the picture. */
async function checkFanDrawn(what, unit, { facing, other, sector, sensorKm, weaponKm }) {
  const half = sector / 2;
  const outside = Array.from({ length: 36 }, (_, i) => i * 10).filter((b) => apart(b, facing) > half + 15 && apart(b, other) > half + 15);
  const groups = {
    'the arc': [-0.8, -0.5, -0.2, 0.2, 0.5, 0.8].map((k) => at(unit, facing + k * half, sensorKm)),
    'the two edges': [-1, 1].flatMap((k) => [0.35, 0.6].map((r) => at(unit, facing + k * half, sensorKm * r))),
    'the other fan': [-0.8, -0.5, -0.2, 0.2, 0.5, 0.8].map((k) => at(unit, other + k * half, sensorKm)),
    'the weapon circle': [30, 150, 210, 330].map((b) => at(unit, b, weaponKm)),
    'nothing outside the fans': outside.map((b) => at(unit, b, sensorKm)),
  };
  const seen = await linesAt(unit.id, Object.values(groups).flat());
  let from = 0;
  for (const [name, places] of Object.entries(groups)) {
    const part = seen.slice(from, (from += places.length)).filter((s) => s !== null);
    const line = name !== 'nothing outside the fans';
    // Two fans may leave nothing outside them that is in view.
    if (!line && places.length === 0) continue;
    // The other fan is dashed: a place may fall into a gap.
    const misses = name === 'the other fan' ? 1 : 0;
    check(`${what}: ${name}`, part.length >= 2 && part.filter((s) => s !== line).length <= misses, part.map((s) => (s ? 'line' : 'none')).join(' '));
  }
}

/**
 * How much of a fan's arc has a line on it, looked at closely: all of a solid one, part of a
 * dashed one. By the colour of the line, because in a run some fans are drawn whether or not
 * their unit is selected.
 */
async function shareOfArc(unit, facing, sensorKm) {
  const places = Array.from({ length: 41 }, (_, i) => at(unit, facing - 40 + 2 * i, sensorKm));
  await state((s, id) => s.select({ type: 'defence', id }), unit.id);
  const png = await drawnPicture();
  const spots = await spotsOf(places);
  const free = await onMapAt(spots);
  imagePage ??= await context.newPage();
  const blue = await imagePage.evaluate(
    async ([png64, at, dsf]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png64}`)).blob());
      const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      g.drawImage(bitmap, 0, 0);
      return at.map((p) => {
        if (!p) return false;
        const size = 2 * dsf + 1;
        const { data } = g.getImageData(Math.round(p.x * dsf) - dsf, Math.round(p.y * dsf) - dsf, size, size);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 130 && data[i + 1] > 100 && data[i + 2] > 170) return true;
        }
        return false;
      });
    },
    [png, spots, Number(options.dsf)],
  );
  await page.bringToFront();
  const seen = blue.filter((_, i) => free[i]);
  return seen.length < 15 ? NaN : seen.filter(Boolean).length / seen.length;
}
const percent = (share) => `${(100 * share).toFixed(0)} %`;

/** The wedges at a unit's icon, as the bearings they point at; seen from straight above, north up. */
const wedges = async (unit) => {
  await frames(3);
  return page.evaluate(({ lon, lat }) => {
    const { scene } = window.__sky.viewer;
    const found = [];
    for (let i = 0; i < scene.primitives.length; i++) {
      const list = scene.primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) {
        const o = list.get(j);
        if (!o.show || o.image !== 'sc:mark:facing') continue;
        const place = scene.globe.ellipsoid.cartesianToCartographic(o.position);
        if (Math.hypot((place.longitude * 180) / Math.PI - lon, (place.latitude * 180) / Math.PI - lat) > 1e-3) continue;
        found.push((((-o.rotation * 180) / Math.PI) % 360 + 360) % 360);
      }
    }
    return found;
  }, unit.pos);
};
const pointsAt = (found, bearing) => found.length === 1 && apart(found[0], bearing) < 4;

/** The names written into the fans on the map. */
const fanNamesShown = () =>
  page.evaluate(() => {
    const { primitives } = window.__sky.viewer.scene;
    const found = [];
    for (let i = 0; i < primitives.length; i++) {
      const list = primitives.get(i);
      if (typeof list.get !== 'function' || typeof list.length !== 'number') continue;
      for (let j = 0; j < list.length; j++) if (list.get(j).show && /^Fan [12]$/.test(list.get(j).text)) found.push(list.get(j).text);
    }
    return found.sort().join(', ');
  });

const defenceNow = (id) => state((s, d) => s.scenario.value.defences.find((x) => x.id === d), id);
const inRun = (id) => state((s, d) => (({ fan, switching }) => ({ fan, switching }))(s.sim.value.defences.find((x) => x.id === d)), id);
const radar = () => pairs('Radar fan');
const degrees = (deg) => `${Math.round(deg) % 360}\u00b0`;
const fanSwitch = () => panel().getByRole('group', { name: 'Fan in use', exact: true });
const chosenInPanel = () => fanSwitch().locator('[aria-pressed="true"]').textContent();
const fanLine = () => panel().locator('.sc-fan-status').innerText();
/** Whether the line under the switch comes to read `text`: a frame drawn in software can take a while. */
const fanLineSays = (text) =>
  page.waitForFunction((wanted) => document.querySelector('.sc-fan-status')?.innerText === wanted, text, { timeout: 15_000 }).then(
    () => true,
    () => false,
  );
const quickButton = (unit) => page.getByRole('group', { name: 'Radar fans', exact: true }).getByRole('button', { name: new RegExp(`^${unit}`) });
/** What a quick button shows and what it says to a screen reader, once the screen has caught up. */
const quickSays = async (unit) => {
  await sleep(300);
  await frames(2);
  return { text: (await quickButton(unit).innerText()).replace(/\s+/g, ' ').trim(), label: await quickButton(unit).getAttribute('aria-label') };
};

const POINTS = [['N', 'north'], ['NE', 'north-east'], ['E', 'east'], ['SE', 'south-east'], ['S', 'south'], ['SW', 'south-west'], ['W', 'west'], ['NW', 'north-west']];
/** The compass point of a bearing, as the quick buttons write it (0) and as they say it (1). */
const pointOf = (deg, form = 0) => POINTS[Math.round(wrap(deg) / 45) % 8][form];

/** The quick buttons may not lie over anything else on the screen. */
async function fansClear(what) {
  const over = await page.evaluate(() => {
    const boxes = (q) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const list = boxes('.sc-fans');
    if (list.length === 0) return ['nothing: they are not shown'];
    return ['.sc-strip', '.sc-timeline', '.sc-topbar button', '.sc-status', '.sc-inspector', '.sc-open-inspector', '.sc-toast'].filter((q) =>
      boxes(q).some((b) => meet(list[0], b)),
    );
  });
  check(`${what}: the fan buttons cover nothing`, over.length === 0, over.join(', '));
}

/** This part of the panel is there without scrolling. */
const inView = (selector) =>
  page.evaluate((q) => {
    const body = document.querySelector('.sc-inspector .sc-body');
    return body.scrollTop === 0 && document.querySelector(q).getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom;
  }, selector);

async function fan() {
  await freshGame();
  await settle();
  const { launchers } = await state((s) => s.scenario.value);
  /** The middle of the attack by number of rounds that a battery of this kind can hit, as seen from a unit. */
  const attackFrom = (pos) => {
    let [x, y, z] = [0, 0, 0];
    for (const l of launchers.filter((l) => l.kind === 'ballistic')) {
      const rounds = l.orders.reduce((sum, o) => sum + o.count, 0);
      x += rounds * Math.cos(l.pos.lat * DEG) * Math.cos(l.pos.lon * DEG);
      y += rounds * Math.cos(l.pos.lat * DEG) * Math.sin(l.pos.lon * DEG);
      z += rounds * Math.sin(l.pos.lat * DEG);
    }
    return bearingTo(pos, { lat: Math.atan2(z, Math.hypot(x, y)) / DEG, lon: Math.atan2(y, x) / DEG });
  };

  const high = await firstOf('defences', 'highAltitude');
  await look({ north: 0, east: 0, height: 1_060_000, pitch: -90 }, high.pos);
  check('fan 1 of the high-altitude battery faces the attack after a quick start', apart(high.facingDeg, attackFrom(high.pos)) < 20, `faces ${high.facingDeg.toFixed(0)}, attack at ${attackFrom(high.pos).toFixed(0)}`);
  await checkFanDrawn('high-altitude fans, 250 km', high, { facing: high.facingDeg, other: high.facing2Deg, sector: 120, sensorKm: 250, weaponKm: 150 });
  await shot('20-high-altitude-fan');

  const long = await firstOf('defences', 'longRange');
  await look({ north: 0, east: 0, height: 680_000, pitch: -90 }, long.pos);
  check('fan 1 of the long-range battery faces the attack after a quick start', apart(long.facingDeg, attackFrom(long.pos)) < 20, `faces ${long.facingDeg.toFixed(0)}, attack at ${attackFrom(long.pos).toFixed(0)}`);
  await checkFanDrawn('long-range fans, 160 km', long, { facing: long.facingDeg, other: long.facing2Deg, sector: 120, sensorKm: 160, weaponKm: 120 });
  await shot('19-long-range-fan');

  check('its panel shows sector and facing of fan 1', (await chosenInPanel()) === 'Fan 1' && JSON.stringify(await radar()) === JSON.stringify({ Sector: '120\u00b0', Facing: degrees(long.facingDeg) }), JSON.stringify(await radar()));
  check('and says when the chosen fan is on, and how long a change takes', (await fanLine()) === 'On at the start. Changing takes 10 s.', await fanLine());
  check(
    'its panel says it can hit ballistic missiles only',
    JSON.stringify(await pairs('Can hit')) === JSON.stringify({ Ballistic: '95%', Cruise: 'no', Drone: 'no', Rocket: 'no' }),
    JSON.stringify(await pairs('Can hit')),
  );

  // Point fan 1 somewhere clearly else, by a tap on the map.
  const bearing = wrap(long.facingDeg + 130);
  await tapButton('Face...');
  check('Face... arms the tool for fan 1', (await state((s) => s.tool.value.type)) === 'face' && /Tap the map where fan 1 should point/.test(await page.locator('.sc-banner').innerText()));
  await shot('22-face-armed');
  await tapPlace(towards(long.pos, bearing, 90_000), 'the place to look at');
  const turned = await defenceNow(long.id);
  check('the next tap turns the fan there', apart(turned.facingDeg, bearing) < 2 && (await state((s) => s.tool.value.type)) === 'none', `wanted ${bearing.toFixed(1)}, faces ${turned.facingDeg.toFixed(1)}`);
  check('and leaves fan 2 where it was', apart(turned.facing2Deg, long.facing2Deg) < 1e-6);
  check('the panel shows the new facing', (await radar()).Facing === degrees(turned.facingDeg), (await radar()).Facing);
  await checkFanDrawn('turned fan', long, { facing: turned.facingDeg, other: long.facing2Deg, sector: 120, sensorKm: 160, weaponKm: 120 });
  await tapButton('Turn left 15 degrees');
  const left = (await defenceNow(long.id)).facingDeg;
  await tapButton('Turn right 15 degrees');
  await tapButton('Turn right 15 degrees');
  const right = (await defenceNow(long.id)).facingDeg;
  check('the turn buttons turn it by 15 degrees', apart(left, turned.facingDeg - 15) < 1e-6 && apart(right, turned.facingDeg + 15) < 1e-6, `${turned.facingDeg.toFixed(1)}, left ${left.toFixed(1)}, right twice ${right.toFixed(1)}`);
  await tapButton('Face...');
  check('back disarms the face tool and keeps the unit', (await page.evaluate(() => window.__skyOnBack())) === true && (await state((s, id) => s.tool.value.type === 'none' && s.selection.value?.id === id, long.id)));

  await tapButton('5 km');
  await until('coverage', (s) => s.coverage.value !== null && s.busy.value === null, null, 60_000);
  await settle();
  const { outline } = await state((s) => s.coverage.value);
  const far = outline.filter((p) => Math.hypot(p.lon - long.pos.lon, p.lat - long.pos.lat) > 0.01);
  const outside = far.filter((p) => apart(bearingTo(long.pos, p), right) > 60.5);
  const starts = [outline[0], outline.at(-1)].every((p) => Math.hypot(p.lon - long.pos.lon, p.lat - long.pos.lat) < 1e-3);
  const widest = Math.max(...far.map((p) => apart(bearingTo(long.pos, p), right)));
  check('its coverage shape is the same fan', far.length > 20 && outside.length === 0 && starts && widest > 55, `${far.length} points, up to ${widest.toFixed(1)} degrees off the middle`);
  await shot('21-fan-coverage');
  await tapButton('Hide');

  // 360 degrees in the unit editor: an ordinary ring again.
  await tapButton('Edit numbers');
  check('the unit editor shows the Sensor sector', (await editorValue('Sensor sector')) === '120');
  await textbox('Sensor sector').fill('360');
  await textbox('Sensor sector').press('Enter');
  await shot('27-editor-sector');
  await tapButton('Close');
  const around = [20, 80, 140, 200, 260, 320].map((b) => towards(long.pos, b, 160_000));
  const ring = (await linesAt(long.id, around)).filter((s) => s !== null);
  check('a sector of 360 draws a full ring', ring.length >= 4 && ring.every(Boolean), ring.map((s) => (s ? 'line' : 'none')).join(' '));
  check('and its panel has no fan to point', (await panel().getByRole('group', { name: 'Radar fan' }).count()) === 0 && (await button('Face...').count()) === 0);
  await state((s) => s.resetCatalog());

  // Fan 2: choose it and point it, off to the other side of fan 1.
  await fanSwitch().getByRole('button', { name: 'Fan 2' }).tap();
  const chosen = await defenceNow(long.id);
  check('a tap on "Fan 2" chooses it', chosen.fan === 2 && (await chosenInPanel()) === 'Fan 2' && (await radar()).Facing === degrees(chosen.facing2Deg), `${(await radar()).Facing}`);
  const second = wrap(right + 170);
  await tapButton('Face...');
  check('the banner says which fan is pointed', /Tap the map where fan 2 should point/.test(await page.locator('.sc-banner').innerText()));
  await tapPlace(towards(long.pos, second, 90_000), 'the place for fan 2');
  await tapButton('Turn right 15 degrees');
  await tapButton('Turn left 15 degrees');
  const both = await defenceNow(long.id);
  check('Face... and the turn buttons point fan 2 and leave fan 1', apart(both.facing2Deg, second) < 2 && apart(both.facingDeg, right) < 1e-6, `fan 1 ${both.facingDeg.toFixed(0)}, fan 2 ${both.facing2Deg.toFixed(0)}`);
  check('the pointer at the icon follows the chosen fan', pointsAt(await wedges(long), both.facing2Deg), (await wedges(long)).map((b) => b.toFixed(0)).join());
  await checkFanDrawn('both fans, fan 2 chosen', long, { facing: both.facing2Deg, other: both.facingDeg, sector: 120, sensorKm: 160, weaponKm: 120 });
  const solid = await shareOfArc(long, both.facing2Deg, 160);
  const dashed = await shareOfArc(long, both.facingDeg, 160);
  check('the chosen fan is solid and the other one dashed', solid > 0.95 && dashed > 0.2 && dashed < 0.9, `line on ${percent(solid)} and ${percent(dashed)} of the arcs`);
  check('both are named on the map', (await fanNamesShown()) === 'Fan 1, Fan 2', await fanNamesShown());
  await shot('30-planning-two-fans');

  // Kept by saving: change both fans and the choice, then load.
  await tapButton('Menu');
  await tapButton('Save and load');
  await page.getByLabel('Name to save as').fill('Two fans');
  await tapButton('Save');
  await tapButton('Close the menu');
  await state((s, id) => s.select({ type: 'defence', id }), long.id);
  await tapButton('Turn left 15 degrees');
  await fanSwitch().getByRole('button', { name: 'Fan 1' }).tap();
  await tapButton('Turn left 15 degrees');
  await tapButton('Menu');
  await tapButton('Save and load');
  await page.locator('.sc-list li', { hasText: 'Two fans' }).getByRole('button', { name: 'Load' }).tap();
  await settle();
  const loaded = await defenceNow(long.id);
  check('save and load keep both fans and the choice', loaded.fan === 2 && apart(loaded.facingDeg, both.facingDeg) < 1e-6 && apart(loaded.facing2Deg, both.facing2Deg) < 1e-6, JSON.stringify([loaded.fan, loaded.facingDeg.toFixed(0), loaded.facing2Deg.toFixed(0)]));
  await state((s, id) => s.select({ type: 'defence', id }), long.id);
  await fanSwitch().getByRole('button', { name: 'Fan 1' }).tap();
  await state((s) => s.select(null));

  await fanRun(long, high);
  await fanGame(high);
  await whyNot();
}

/** Missiles crossing the fan above what the long-range battery reaches: its panel has to say so. */
async function whyNot() {
  await freshGame();
  // Or the high-altitude battery takes them first.
  await state((s, id) => s.setDefenceMode(id, 'hold'), (await firstOf('defences', 'highAltitude')).id);
  await startPaused();
  await skipUntil('a missile too high for the long-range battery', (s) => {
    const unit = s.sim.value.defences.find((d) => d.kind === 'longRange');
    const why = s.sim.value.firingState(unit.id);
    const missile = why?.is === 'high' && s.sim.value.threats.find((t) => t.id === why.threatId);
    // Close in, where the map shows it well inside the fan: about 100 km.
    return Boolean(missile) && Math.hypot(missile.pos.lat - unit.pos.lat, (missile.pos.lon - unit.pos.lon) * Math.cos((unit.pos.lat * Math.PI) / 180)) < 1;
  });
  await state((s) => s.select({ type: 'defence', id: s.scenario.value.defences.find((d) => d.kind === 'longRange').id }));
  const line = panel().locator('.sc-firing');
  await line.waitFor();
  await sleep(700);
  const seen = await line.evaluate((p) => {
    const body = p.closest('.sc-body');
    const box = p.getBoundingClientRect();
    return {
      text: p.innerText.trim(),
      inView: body.scrollTop === 0 && box.bottom <= body.getBoundingClientRect().bottom,
      lines: Math.round(box.height / parseFloat(getComputedStyle(p).lineHeight)),
    };
  });
  check(
    'its panel says why it does not fire, in two lines at most, without scrolling',
    /^Ballistic missile \d+ km up: too high, this battery reaches 30 km\.$/.test(seen.text) && seen.inView && seen.lines <= 2,
    `${seen.text} (${seen.lines} lines${seen.inView ? '' : ', out of view'})`,
  );
  await shot('39-run-too-high');
  await state((s) => s.select(null));
  await tapButton('END');
}

/** Changing fans during a run, by the quick button and in the panel, and going back over it. */
async function fanRun(long, high) {
  const unit = await defenceNow(long.id);
  const [one, two] = [unit.facingDeg, unit.facing2Deg];
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  await state((s) => s.advance(20));
  await look({ north: 0, east: 0, height: 680_000, pitch: -90 }, long.pos);

  const units = await page.locator('.sc-fan-btn').count();
  const first = await quickSays('Long-range battery');
  check('one button for each battery with fans', units === (await state((s) => s.sim.value.defences.filter((d) => d.fan !== null).length)) && units >= 2, `${units} buttons`);
  check(
    'it says which fan is on, where it looks and what a tap does',
    first.text === `Fan 1 on, ${pointOf(one)}` &&
      first.label === `Long-range battery: fan 1, facing ${pointOf(one, 1)}, is on. Tap to change to fan 2, facing ${pointOf(two, 1)}`,
    `${first.text} / ${first.label}`,
  );
  check('the pointer shows the fan that is on', pointsAt(await wedges(long), one));
  const arcs = (facing) => [-0.5, -0.2, 0.2, 0.5].map((k) => at(long, facing + k * 60, 160));
  // Nothing is selected: what changes on the map when the fan does is the quiet fan itself.
  const spots = await spotsOf([...arcs(one), ...arcs(two)]);
  const quietOne = await drawnPicture();
  await shot('31-run-quick-buttons');
  await fansClear('in a run');

  await quickButton('Long-range battery').tap();
  const started = await inRun(long.id);
  const changing = await quickSays('Long-range battery');
  check('one tap orders the other fan', started.fan === 2 && Math.abs(started.switching - 10) < 1e-6 && changing.text === 'Fan 2 in 10 s', `${JSON.stringify(started)}, ${changing.text}`);
  await state((s) => s.advance(3));
  const later = await quickSays('Long-range battery');
  check('the button counts the seconds down', later.text === 'Fan 2 in 7 s' && later.label === `Long-range battery: changing to fan 2, facing ${pointOf(two, 1)}, 7 s left. Tap to change back to fan 1, facing ${pointOf(one, 1)}`, `${later.text} / ${later.label}`);
  check('no pointer while the fan changes', (await wedges(long)).length === 0);
  await shot('32-run-changing');
  await state((s, id) => s.select({ type: 'defence', id }), long.id);
  check('the panel counts down too, at its top', (await fanLineSays('Switching: 7 s. Fan 2 is coming.')) && (await chosenInPanel()) === 'Fan 2' && (await inView('.sc-radar-fan .sc-seg')), await fanLine());
  await state((s) => s.advance(1));
  check('and goes on counting while it is open', await fanLineSays('Switching: 6 s. Fan 2 is coming.'), await fanLine());
  check("with the battery's own panel open the buttons make room", (await page.locator('.sc-fans').count()) === 0);
  const dim = [await shareOfArc(long, one, 160), await shareOfArc(long, two, 160)];
  check('while changing both fans are dashed', dim.every((share) => share > 0.2 && share < 0.9), dim.map(percent).join(' and '));
  await shot('33-run-changing-panel');

  // By the clock this time: the countdown runs with the game.
  await tapButton('Play');
  await until('the countdown to move', (s, id) => s.sim.value.defences.find((d) => d.id === id).switching < 5, long.id);
  await tapButton('Pause');
  await state((s, id) => s.advance(s.sim.value.defences.find((d) => d.id === id).switching + 2), long.id);
  check('then the new fan is on', (await inRun(long.id)).switching === 0 && (await fanLineSays('Fan 2 is on. Changing takes 10 s.')), await fanLine());
  check('the pointer turns to it', pointsAt(await wedges(long), two));
  const lit = [await shareOfArc(long, two, 160), await shareOfArc(long, one, 160)];
  check('and it is the solid one on the map', lit[0] > 0.95 && lit[1] < 0.9, lit.map(percent).join(' and '));
  await shot('34-run-changed-panel');
  await state((s) => s.select(null));
  const quietTwo = await drawnPicture();
  const free = await onMapAt(spots);
  const moved = (await changedAt(quietOne, quietTwo, spots)).filter((_, i) => free[i]);
  check('a fan nobody selected is drawn, and moves when the unit changes', moved.length >= 6 && moved.every(Boolean), `${moved.filter(Boolean).length} of ${moved.length} places changed`);

  // Back over the change, and on again.
  const after = await state((s) => s.sim.value.time);
  await tapButton('Back 10 seconds');
  await tapButton('Back 10 seconds');
  const before = await quickSays('Long-range battery');
  check('back in time the old fan is on again', before.text === `Fan 1 on, ${pointOf(one)}` && (await inRun(long.id)).fan === 1, `${before.text} at ${(await state((s) => s.sim.value.time)).toFixed(1)} s`);
  check('and the pointer is back', pointsAt(await wedges(long), one));
  const quietBack = await drawnPicture();
  const back = (await changedAt(quietOne, quietBack, spots)).filter((_, i) => free[i]);
  check('and so is the fan on the map', back.every((changed) => !changed), `${back.filter(Boolean).length} of ${back.length} places differ`);
  await shot('35-run-back-in-time');
  await state((s, t) => s.advance(t - s.sim.value.time), after);
  check('played again, the change is made again', (await quickSays('Long-range battery')).text === `Fan 2 on, ${pointOf(two)}`);

  // Back in the panel, with its own switch.
  await state((s, id) => s.select({ type: 'defence', id }), long.id);
  await fanSwitch().getByRole('button', { name: 'Fan 1' }).tap();
  check('the switch in the panel orders a change too', await fanLineSays('Switching: 10 s. Fan 1 is coming.'), await fanLine());
  await state((s) => s.advance(11));
  check('which comes on in its turn', await fanLineSays('Fan 1 is on. Changing takes 10 s.'), await fanLine());

  // The other places the list has to fit.
  await tapButton('Hide this panel');
  await tapButton('Timeline');
  // As fast as a finger that slips.
  await quickButton('High-altitude battery').evaluate((b) => {
    b.click();
    b.click();
  });
  await state((s) => s.advance(4));
  check(
    'the other battery changes by its own button, and a double tap is one change',
    (await quickSays('High-altitude battery')).text === 'Fan 2 in 6 s' && (await inRun(high.id)).fan === 2 && (await quickSays('Long-range battery')).text === `Fan 1 on, ${pointOf(one)}`,
    (await quickSays('High-altitude battery')).text,
  );
  await fansClear('with the timeline open and a panel tucked away');
  await shot('36-run-timeline');
  await tapButton('Timeline');
  await smallButton().tap();
  await state((s) => s.select(null));
  await tapButton('END');
  check('the run leaves the plan as it was', (await defenceNow(long.id)).fan !== 2 && (await defenceNow(high.id)).fan !== 2);
}

/** Whole games: who may fire at what, and the line the feed has for one battery helping another. */
async function fanGame(high) {
  // The high-altitude battery usually gets every ballistic missile first; told to hold its
  // fire, it leaves them to the long-range battery.
  await freshGame();
  await state((s, id) => s.select({ type: 'defence', id }), (await firstOf('defences', 'highAltitude')).id);
  await tapButton('Hold fire');
  await state((s) => s.select(null));
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  const shots = (await runToEnd()).filter((e) => e.by !== undefined);
  const longShots = shots.filter((e) => e.by === 'longRange');
  const others = new Set(shots.map((e) => e.at));
  check(
    'in a whole game the long-range battery fires, and at ballistic missiles only',
    longShots.length > 0 && longShots.every((e) => e.at === 'ballistic') && ['cruise', 'drone', 'rocket'].every((kind) => others.has(kind)),
    `${longShots.length} of ${shots.length} shots; shot at by any battery: ${[...others].join(', ')}`,
  );
  await page.getByRole('dialog', { name: 'Report' }).waitFor();
  await tapButton('Back to planning');

  // A hard attack keeps batteries busy enough to need each other.
  await freshGame('hard');
  await startPaused();
  await skipUntil('one battery helping another', (_, events) => events.some((e) => e.type === 'interceptorLaunched' && e.helps), { limit: 6000 });
  await sleep(300);
  const help = page.locator('.sc-feed li.sc-feed-help');
  const line = (await help.allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  const cut = await help.evaluateAll((all) => all.some((li) => li.scrollWidth > li.clientWidth + 1 || li.firstElementChild.scrollHeight > li.firstElementChild.clientHeight + 1));
  check('the feed says who helps whom, in one line of help, whole', (await help.count()) === 1 && /battery( \d)? helps .+battery/.test(line) && !cut, line);
  await fansClear('in a busy run');
  await shot('37-run-helps');
  // Looking at a threat is when they are needed most.
  await page.locator('.sc-chip').first().tap();
  await page.locator('.sc-inspector').waitFor();
  check("beside a threat's panel the fan buttons stay", (await page.locator('.sc-fan-btn').count()) >= 2);
  await fansClear("beside a threat's panel");
  await shot('38-run-threat-panel');
  await state((s) => s.select(null));
  await tapButton('END');
}

// ---------------------------------------------------------------- going back in time

/** Plays the known game through once, unseen, and returns the start of its ten busiest seconds. */
const busiest = () =>
  page.evaluate(async () => {
    const { store } = window.__sky.game;
    await window.__sky.game.start();
    const times = [];
    while (store.phase.peek() === 'run') {
      for (const e of store.advance(10)) if (['interceptorLaunched', 'intercept', 'miss', 'impact'].includes(e.type)) times.push(e.time);
    }
    store.endRun();
    const inTen = (t) => times.filter((x) => x > t && x <= t + 10).length;
    return times.map((t) => t - 0.5).filter((t) => t > 100 && t < times.at(-1) - 80).reduce((a, b) => (inTen(b) > inTen(a) ? b : a));
  });

async function rewinding() {
  await freshGame();
  const fight = await busiest();
  await startPaused();
  // The speed that Play must not go back to after a rewind.
  await tapButton('16x');
  await tapButton('Pause');
  await state((s, t) => s.advance(t - s.sim.value.time), fight);
  const early = await moment();
  checkOnScreen('before', early, false);
  await state((s) => {
    window.__log.length = 0;
    s.advance(10);
  });
  const late = await moment();
  const first = (await page.evaluate(() => window.__log.splice(0))).map(same);
  check('ten seconds later things have moved on', inTheAir(late) !== inTheAir(early) && Math.abs(late.time - early.time - 10) < 1e-6 && first.length >= 3, `${first.length} events`);
  await shot('15-run-controls');

  await tapButton('Back 10 seconds');
  const back = await moment();
  check('Back 10 seconds turns the clock back and pauses', Math.abs(back.time - early.time) < 0.051 && back.scale === 0 && back.clock === clockText(back.time) && (await button('Play').count()) === 1, `${late.time.toFixed(2)} to ${back.time.toFixed(2)} s, clock ${back.clock}`);
  check('everything in the air is where it was then', inTheAir(back) === inTheAir(early), tally(back));
  check('the end of the timeline stays', back.reached === late.reached);
  checkOnScreen('after going back', back);
  await tapButton('Play');
  check('Play goes on at 1x', (await state((s) => s.timeScale.value)) === 1);
  await until('the run to go on', (s, t) => s.sim.value.time > t + 1, back.time);
  await tapButton('Pause');
  await state((s, t) => s.sim.value.time < t && s.advance(t - s.sim.value.time), late.time);
  const again = (await page.evaluate(() => window.__log.splice(0))).filter((e) => e.time <= late.time + 1e-6).map(same);
  check('played again, the same events happen', JSON.stringify(again) === JSON.stringify(first), `${first.length} events, then ${again.length}`);
  const there = await moment();
  check('and lead to the same moment', there.time > late.time + 0.01 || inTheAir(there) === inTheAir(late), tally(there));

  await timeline();
  await otherDecision();
}

/** From a run that has been going for a while: the strip under the top bar. */
async function timeline() {
  await state((s) => s.advance(60));
  await tapButton('Timeline');
  const strip = page.getByRole('region', { name: 'Timeline' });
  check('a tap on the clock opens the timeline', (await strip.count()) === 1);
  const end = await moment();
  const slider = page.getByRole('slider', { name: 'Timeline position' });
  const box = await slider.boundingBox();
  const y = box.y + box.height / 2;
  // The middle of the thumb travels between half its width from either end.
  const x = (share) => box.x + 14 + share * (box.width - 28);
  const drag = async (from, to) => {
    await finger('touchStart', x(from), y);
    const times = [];
    for (let i = 1; i <= 8; i++) {
      await finger('touchMove', x(from + ((to - from) * i) / 8), y);
      await sleep(150);
      times.push(await state((s) => s.sim.value.time));
    }
    return times;
  };
  const follows = async (what, share) => {
    const m = await moment();
    const wanted = share * end.reached;
    const shown = await strip.locator('.sc-time-at').textContent();
    check(`${what}: the clock follows the finger`, Math.abs(m.time - wanted) < end.reached * 0.02 + 0.1 && m.scale === 0 && m.reached === end.reached, `wanted about ${wanted.toFixed(1)} s, at ${m.time.toFixed(1)} of ${m.reached.toFixed(1)} s`);
    check(`${what}: clock and slider agree with it`, m.clock === clockText(m.time) && shown === m.clock, `${m.clock}, ${shown}`);
    check(`${what}: no event from later is listed`, m.lateEvents === 0);
    checkOnScreen(what, m);
    return m;
  };
  // Well before the end, and then half of the way back to it: a finger has to go some way before it counts as a drag.
  const target = 0.6;
  const times = await drag(1, target);
  check('the run moves while the finger does', new Set(times.map((t) => t.toFixed(1))).size >= 4 && times.at(-1) < end.time - 10, times.map((t) => t.toFixed(0)).join(' '));
  await shot('16-timeline-dragged-back');
  await finger('touchEnd');
  await follows('dragged back', target);
  const forward = target + (1 - target) * 0.5;
  await drag(target, forward);
  await finger('touchEnd');
  await follows('dragged forward', forward);
  // Past the end: the slider stops there.
  await drag(forward, 1.05);
  await finger('touchEnd');
  const m = await moment();
  check('at the right end the run is back where it was', Math.abs(m.time - end.time) < 0.051 && inTheAir(m) === inTheAir(end), tally(m));
  await tapButton('Back 60 s');
  const minute = await moment();
  check('Back 60 s goes back a minute', Math.abs(end.time - 60 - minute.time) < 0.051, `${end.time.toFixed(1)} to ${minute.time.toFixed(1)} s`);
  const answer = await page.evaluate(() => window.__skyOnBack());
  await frames(2);
  check('back closes the timeline and leaves the run alone', answer === true && (await strip.count()) === 0 && (await state((s) => s.phase.value)) === 'run');
}

/** Back, then another order to a battery: what had been the future is gone. */
async function otherDecision() {
  await skipUntil('a medium-range battery with work to do', (s) => s.sim.value.threats.some((t) => t.kind !== 'ballistic' && t.seen && t.timeToImpact < 90));
  await state((s) => s.advance(40));
  const later = await moment();
  await tapButton('Back 10 seconds');
  await tapButton('Back 10 seconds');
  const now = await moment();
  const battery = await state((s) => s.sim.value.defences.find((d) => d.kind === 'mediumRange' && d.alive) ?? s.sim.value.defences.find((d) => d.alive && d.ammo > 0));
  await state((s, id) => s.select({ type: 'defence', id }), battery.id);
  await tapButton('Hold fire');
  const cut = await moment();
  check('another decision makes now the end of the timeline', cut.reached === cut.time && cut.time === now.time && cut.reached < later.reached, `end was ${later.reached.toFixed(1)}, is ${cut.reached.toFixed(1)} s`);
  await tapButton('Back 10 seconds');
  check('it is forgotten when going back before it', (await state((s, id) => s.sim.value.defences.find((d) => d.id === id).mode, battery.id)) === 'auto');
  await state((s, t) => s.advance(t - s.sim.value.time), cut.time);
  check('and comes back when its time comes again', (await state((s, id) => s.sim.value.defences.find((d) => d.id === id).mode, battery.id)) === 'hold');
  await state((s) => s.select(null));
  await page.evaluate(() => window.__log.splice(0));
  await runToEnd();
  await page.getByRole('dialog', { name: 'Report' }).waitFor();
  const fired = await page.evaluate((id) => window.__log.filter((e) => e.type === 'interceptorLaunched' && e.defenceId === id).length, battery.id);
  check('the battery holds its fire to the end of the run', fired === 0, `${fired} fired`);
  await tapButton('Back to planning');
}

/** On the report: half a minute back, and on to the same report. */
async function reportRewind() {
  const read = () => page.evaluate(() => JSON.stringify(window.__sky.game.report()));
  const [first, shown] = [await read(), await page.getByRole('dialog', { name: 'Report' }).innerText()];
  const at = await state((s) => s.sim.value.time);
  await tapButton('Rewind 30 s');
  const m = await moment();
  check('Rewind 30 s goes from the report back into the run', m.phase === 'run' && m.scale === 0 && at - 30 - m.time < 1 && m.time <= at - 29.9 && (await page.getByRole('dialog', { name: 'Report' }).count()) === 0, `${at.toFixed(1)} to ${m.time.toFixed(1)} s`);
  checkOnScreen('after the report', m);
  await tapButton('Play');
  await until('the run to go on', (s, t) => s.sim.value.time > t, m.time);
  await tapButton('16x');
  await until('the report again', (s) => s.phase.value === 'report', null, 90_000);
  await page.getByRole('dialog', { name: 'Report' }).waitFor();
  check('played to its end again, it is the same report', (await read()) === first && (await page.getByRole('dialog', { name: 'Report' }).innerText()) === shown);
}

/** 240x and "Skip to the action". */
async function fastForward() {
  await freshGame();
  await startPaused();
  const from = await state((s) => s.sim.value.time);
  await tapButton('240x');
  const rate = await page.evaluate(async () => {
    const { store } = window.__sky.game;
    const [t, real] = [store.sim.peek().time, performance.now()];
    while (performance.now() - real < 1500 && store.phase.peek() === 'run') await new Promise(requestAnimationFrame);
    return ((store.sim.peek().time - t) / (performance.now() - real)) * 1000;
  });
  check('240x is on', (await state((s) => s.timeScale.value)) === 240);
  const reached = `${rate.toFixed(0)} simulated seconds a second here`;
  // The rules get so much time per drawn frame: with the sharp map on, this machine draws too few.
  if (options.online) console.log(`     240x: ${reached}, not judged with --online`);
  else check('240x runs much faster than 60x', rate > 90, reached);
  await tapButton('Pause');
  check('and got ahead', (await state((s) => s.sim.value.time)) > from + 60);
  await tapButton('Timeline');
  for (let i = 0; i < 40 && (await state((s) => s.sim.value.time)) > 0; i++) await tapButton('Back 60 s');
  check('Back 60 s stops at the start', (await state((s) => s.sim.value.time)) === 0);
  await tapButton('Timeline');

  // A skip is over in a moment here: hold the clock's drive to see one, and to stop it by hand.
  await page.evaluate(() => {
    const { store } = window.__sky.game;
    window.__tick = store.tick;
    store.tick = () => undefined;
  });
  await tapButton('Skip to the action');
  check('a skip says so', (await state((s) => s.skipping.value)) && /Skipping to the action/.test(await page.locator('.sc-skipping').innerText()));
  await shot('17-skip-in-progress');
  await tapButton('Stop skipping');
  check('Stop skipping stops it', await state((s) => !s.skipping.value && s.timeScale.value === 1));
  await tapButton('Pause');
  await page.evaluate(() => (window.__sky.game.store.tick = window.__tick));

  const isAction = (e) => e.type === 'interceptorLaunched' || e.type === 'gunBurst' || e.type === 'impact' || (e.type === 'intercept' && e.by === 'gun');
  const gaps = () =>
    page.evaluate(() => {
      window.__gaps = [];
      let last = performance.now();
      const { scene } = window.__sky.viewer;
      window.__stopGaps = scene.postRender.addEventListener(() => {
        const now = performance.now();
        window.__gaps.push(now - last);
        last = now;
      });
    });
  await gaps();
  await frames(8);
  const usual = await page.evaluate(() => (window.__stopGaps(), Math.max(...window.__gaps.slice(1))));
  let worst = 0;
  for (let round = 1; round <= 3; round++) {
    await page.evaluate(() => window.__log.splice(0));
    await gaps();
    await tapButton('Skip to the action');
    await until('the skip to end', (s) => !s.skipping.value, null, 60_000);
    const log = await page.evaluate(() => window.__log.splice(0));
    await tapButton('Pause');
    worst = Math.max(worst, await page.evaluate(() => (window.__stopGaps(), Math.max(...window.__gaps))));
    const at = log.findIndex(isAction);
    check(`skip ${round} ends at the first shot or impact`, at >= 0 && log.slice(0, at).every((e) => !isAction(e)), at < 0 ? 'none' : `${log[at].type} at ${log[at].time.toFixed(1)} s`);
  }
  check('the screen went on being drawn while skipping', worst < Math.max(1200, 5 * usual), `longest gap ${worst.toFixed(0)} ms, otherwise up to ${usual.toFixed(0)} ms`);
  await tapButton('END');
}

/** Draws the same picture as the game does and with the haze over the ground put back. A new Cesium might show it at game heights. */
const hazeLeftOut = () =>
  page.evaluate(() => {
    const { viewer } = window.__sky;
    const { scene } = viewer;
    const gl = scene.context._gl;
    const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const picture = (haze) => {
      const pixels = new Uint8Array(w * h * 4);
      const removers = [scene.postRender.addEventListener(() => gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels))];
      // Added after the game's own listener, so it has the last word.
      if (haze) removers.push(scene.preRender.addEventListener(() => (scene.globe.showGroundAtmosphere = true)));
      viewer.render();
      viewer.render();
      removers.forEach((remove) => remove());
      return pixels;
    };
    const without = picture(false);
    const leftOut = !scene.globe.showGroundAtmosphere;
    const withIt = picture(true);
    let different = 0;
    for (let i = 0; i < without.length; i += 4) if ([0, 1, 2].some((c) => without[i + c] !== withIt[i + c])) different++;
    return { leftOut, different, pixels: w * h };
  });

/** The globe is drawn about twice a second while nothing happens, and at once when something does. */
async function resting() {
  const drawnIn5s = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let count = 0;
          const remove = window.__sky.viewer.scene.postRender.addEventListener(() => count++);
          setTimeout(() => (remove(), resolve(count)), 5000);
        }),
    );
  const quiet = async (what) => {
    await settle();
    await sleep(2000);
    // A picture that comes late, or the last turn of the unit view, is drawn: give it time.
    const tries = [];
    while (tries.length < 4 && !(tries.at(-1) <= 12)) tries.push(await drawnIn5s());
    check(`${what}: the globe is drawn about twice a second`, tries.at(-1) >= 4 && tries.at(-1) <= 12, `${tries.join(', ')} pictures in 5 s`);
  };
  await freshGame();
  await quiet('planning');
  const waits = [];
  for (let i = 0; i < 5; i++) {
    await sleep(2100 + i * 90);
    waits.push(
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            const { store } = window.__sky.game;
            const remove = window.__sky.viewer.scene.preRender.addEventListener(() => (remove(), resolve(performance.now() - asked)));
            const asked = performance.now();
            store.updateSettings({ labels: !store.settings.peek().labels });
          }),
      ),
    );
  }
  await state((s) => s.updateSettings({ labels: true }));
  const usual = [...waits].sort((a, b) => a - b)[2];
  check('a change is drawn at once', usual < 100, `after ${waits.map((ms) => ms.toFixed()).join(', ')} ms`);
  const haze = await hazeLeftOut();
  check('the haze over the ground is left out, and nobody can see it', haze.leftOut && haze.different === 0, `${haze.different} of ${haze.pixels} pixels differ with it`);
  await startPaused();
  await skipUntil('two threats in the air', (s) => s.sim.value.threats.length > 1);
  await quiet('a paused run');
  await state((s) => {
    s.select({ type: 'threat', id: s.sim.value.threats[0].id });
    s.setCameraMode('follow');
  });
  await quiet('following a missile in a paused run');
  await state((s) => {
    s.select({ type: 'defence', id: s.scenario.value.defences[0].id });
    s.setCameraMode('unitView');
  });
  await quiet('the unit view of a paused run');
  await state((s) => s.setCameraMode('free'));
  await tapButton('END');
}

// ---------------------------------------------------------------- the kept plan and the enemy's weapons

const planUnits = () =>
  state((s) => ['sites', 'defences', 'launchers'].flatMap((list) => s.scenario.value[list].map(({ id, kind, pos }) => ({ id, kind, pos }))));
const weapons = () => page.getByRole('group', { name: 'Enemy weapons' });
const weaponsOn = () => weapons().locator('[aria-pressed="true"]').allInnerTexts();

/** The difficulty buttons are in view without scrolling, and no word on the row of weapons is cut off. */
const pageFits = () =>
  page.evaluate(() => {
    const body = document.querySelector('.sc-sheet .sc-body');
    const bottom = body.getBoundingClientRect().bottom;
    const inside = [...body.querySelectorAll('.sc-row > .sc-btn')].every((b) => b.getBoundingClientRect().bottom <= bottom);
    const whole = [...body.querySelectorAll('.sc-enemy > .sc-btn')].every((b) => b.scrollWidth <= b.clientWidth);
    return body.scrollTop === 0 && inside && whole;
  });

/** The page of the saved plans says that the plan is kept, and speaks of using one again only when there is one. */
async function savesPageSays() {
  const text = await page.locator('.sc-sheet .sc-body').innerText();
  const any = await state((s) => s.savedNames.value.length > 0);
  check(
    `"Your plans" with ${any ? 'saved plans' : 'none saved'} says first that the plan is kept by itself`,
    text.startsWith('The plan on the map is kept by itself. Save keeps a copy of it.') && text.includes('To use a defence again') === any && !text.includes('Nothing saved'),
    text.replace(/\s+/g, ' '),
  );
}

async function plans() {
  await state((s) => {
    s.endRun();
    s.resetCatalog();
    s.updateSettings({ enemy: [] });
    s.newScenario();
  });
  await state((s, a) => s.flyTo(a.lon, a.lat, 40_000), area);
  await settle();
  if (await button('Units').count()) await tapButton('Units');
  // Clear of the palette and the top bar at both phone sizes.
  for (const [tab, unit, x, y] of [
    ['Sites', /^City/, 0.5, 0.5],
    ['Sites', /^Airfield/, 0.66, 0.72],
    ['Blue', /^Medium-range/, 0.66, 0.42],
    ['Red', /^Rocket/, 0.45, 0.75],
  ]) {
    await tapTab(tab);
    await tapButton(unit);
    await tapAt(await landNear({ x: Number(options.width) * x, y: Number(options.height) * y }), `a place for ${unit}`);
    await tapButton('Done');
  }
  const placed = await planUnits();
  check('four units are placed by tapping', placed.length === 4, placed.map((u) => u.kind).join());
  await shot('40-plans-top-bar');

  await reload();
  await settle();
  const after = await planUnits();
  check('after a reload the same units are there', JSON.stringify(after) === JSON.stringify(placed), JSON.stringify(after));
  const unseen = [];
  for (const unit of after) {
    const at = await project(unit.pos);
    if (!at || !(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', at))) unseen.push(unit.kind);
  }
  const height = await page.evaluate(() => window.__sky.viewer.camera.positionCartographic.height);
  check('and the camera has been brought to them', unseen.length === 0 && height < 200_000, `${(height / 1000).toFixed(0)} km up; not in view: ${unseen.join() || 'none'}`);
  await shot('41-plans-after-reload');

  // Someone who already looks around at the start is left there, however late the ground heights come.
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  let held = 0;
  await page.route('**/terrain/*/*/*', async (route) => {
    held++;
    await gate;
    await route.fallback();
  });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (!(await waitForHook(page, failures))) throw new Error('the app did not start again');
  await page.mouse.move(Number(options.width) / 2, Number(options.height) / 2);
  await page.mouse.wheel(0, -300);
  await sleep(1500);
  const waited = held > 0 && (await state((s) => s.cameraCommand.value === null));
  open();
  await sleep(1500);
  check('a player who moves the globe at the start is not taken away', waited && (await state((s) => s.cameraCommand.value === null)), `${held} tiles held back`);
  await state((s) => s.fitScenario());
  await settle();

  await tapButton('Save the plan');
  await savesPageSays();
  const field = page.getByLabel('Name to save as');
  const name = await field.inputValue();
  const typing = await page.evaluate(() => document.activeElement?.tagName === 'INPUT');
  check('Save opens the plans with a name filled in and the keyboard down', /^Plan \d+$/.test(name) && !typing, name);
  await tapButton('Save');
  check('two taps save the plan', await state((s, n) => s.savedNames.value.includes(n), name));
  const entry = () => page.locator('.sc-list li', { hasText: name });
  const line = (await entry().locator('small').innerText()).replace(/\u00a0/g, ' ').trim();
  check('the list says what is in it', line === '2 sites, 1 defence, 1 Red launcher', line);
  await savesPageSays();
  const beside = await page.evaluate(() => {
    const toast = document.querySelector('.sc-toast')?.getBoundingClientRect();
    return !toast || toast.left >= document.querySelector('.sc-sheet').getBoundingClientRect().right;
  });
  check('the message that it is saved lies beside the list', beside);
  await shot('42-plans-saved');
  await tapButton('Close the menu');

  await tapButton('Menu');
  await shot('43-plans-menu');
  // "Clear all?" stays only three seconds: two plain touches, like a quick finger.
  const fresh = await button('New plan').boundingBox();
  await page.touchscreen.tap(fresh.x + fresh.width / 2, fresh.y + fresh.height / 2);
  await page.touchscreen.tap(fresh.x + fresh.width / 2, fresh.y + fresh.height / 2);
  await frames(2);
  check('New plan clears the map', (await planUnits()).length === 0);
  await tapButton('Menu');
  await tapButton('Generate attack');
  check('with no sites yet, "Generate attack" still fits', await pageFits());
  await shot('48-plans-no-sites');
  await tapButton('Back');
  await tapButton('Save and load');
  await entry().getByRole('button', { name: 'Load' }).tap();
  await settle();
  check('loading brings the units back', JSON.stringify(await planUnits()) === JSON.stringify(placed));

  // A change that is not saved, for the quick start to set aside.
  await state((s) => s.removeUnit(s.scenario.value.launchers[0].id));
  await tapButton('Menu');
  await tapButton('Quick start here');
  check('"All" is on at first', (await weaponsOn()).join() === 'All', (await weaponsOn()).join());
  await weapons().getByRole('button', { name: 'Ballistic', exact: true }).tap();
  const says = () => page.locator('.sc-enemy + p').innerText();
  check('one tap leaves only ballistic missiles, and the page says so', (await weaponsOn()).join() === 'Ballistic' && (await says()) === 'Only ballistic missiles.', `${await weaponsOn()}; ${await says()}`);
  check('the difficulty buttons are in view without scrolling', await pageFits());
  await shot('44-plans-quick-start');
  await tapButton('Medium');
  await until('quick start', (s) => s.busy.value === null && s.scenario.value.launchers.length > 0 && s.scenario.value.defences.length > 1, null, 60_000);
  await settle();
  const sent = await state((s) => s.scenario.value.launchers.map((l) => l.kind));
  check('the quick start has only ballistic launchers', sent.length > 0 && sent.every((k) => k === 'ballistic'), sent.join());
  check('the changed plan was kept as "Previous plan"', await state((s) => s.savedCounts('Previous plan')?.launchers === 0 && s.savedCounts('Previous plan')?.sites === 2));
  await shot('45-plans-ballistic');

  await tapButton('Menu');
  await tapButton('Generate attack');
  check('"Generate attack" has the same choice, in view', (await weaponsOn()).join() === 'Ballistic' && (await pageFits()), (await weaponsOn()).join());
  await shot('46-plans-generate');
  await tapButton('Close the menu');

  // Typing the name of another plan asks before it replaces that one.
  const before = await state((s) => JSON.stringify(s.savedCounts('Previous plan')) + s.savedNames.value.join());
  await tapButton('Save the plan');
  check('a new game gets the next free name', (await field.inputValue()) !== name && /^Plan \d+$/.test(await field.inputValue()), await field.inputValue());
  await field.fill(name);
  await field.blur();
  await tapButton('Save');
  const asks = (await button('Replace?').count()) === 1;
  const untouched = (await entry().locator('small').innerText()).replace(/\u00a0/g, ' ').trim() === line;
  check('the name of another plan is asked about first', asks && untouched && before === (await state((s) => JSON.stringify(s.savedCounts('Previous plan')) + s.savedNames.value.join())));
  await shot('47-plans-replace');
  await tapButton('Close the menu');

  await reload();
  await settle();
  await tapButton('Menu');
  await tapButton('Quick start here');
  check('the choice is still there after a reload', (await weaponsOn()).join() === 'Ballistic', (await weaponsOn()).join());
  await weapons().getByRole('button', { name: 'All', exact: true }).tap();
  check('"All" turns every kind on again', (await weaponsOn()).join() === 'All' && (await state((s) => s.settings.value.enemy.length === 4)));
  await tapButton('Close the menu');
}

// ---------------------------------------------------------------- panels made small

/** The button that a page made small leaves. */
const smallButton = () => page.locator('.sc-open-inspector');
/** What each side panel is: open, only its button, or not there. */
const panelsNow = () =>
  page.evaluate(() => {
    const look = (open, small) => (document.querySelector(open) ? 'open' : document.querySelector(small) ? 'small' : null);
    return { page: look('.sc-inspector', '.sc-open-inspector'), units: look('.sc-palette', '.sc-open-palette') };
  });
async function panelsAre(what, wanted) {
  await frames(2);
  const now = await panelsNow();
  const selection = await state((s) => JSON.stringify(s.selection.value));
  check(what, Object.keys(wanted).every((key) => now[key] === wanted[key]), `${JSON.stringify(now)}, selected ${selection}`);
}
/** Something is selected, and of its page there is only the small button. */
async function staysSmall(what) {
  await panelsAre(`made small, it stays small: ${what}`, { page: 'small' });
}

/** The small button has the name and the arrow, is finger-sized and lies over nothing. */
async function smallClear(what) {
  await frames(2);
  const found = await page.evaluate(() => {
    const boxes = (q) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const others = ['.sc-strip', '.sc-counts', '.sc-feed li', '.sc-timeline', '.sc-fans', '.sc-toast', '.sc-skipping', '.sc-topbar button', '.sc-banner', '.sc-palette', '.sc-open-palette'];
    const button = document.querySelector('.sc-open-inspector');
    const [box] = boxes('.sc-open-inspector');
    if (!box) return { over: ['nothing: it is not there'] };
    return {
      over: others.filter((q) => boxes(q).some((b) => meet(box, b))),
      size: `${box.width.toFixed()}x${box.height.toFixed()}`,
      big: box.width >= 44 && box.height >= 44 && box.right <= innerWidth && box.left >= 0,
      name: button.querySelector('span').textContent,
      arrow: button.querySelector('svg') !== null,
      label: button.getAttribute('aria-label'),
    };
  });
  check(
    `${what}: the small button says the name, has its arrow, is at least 44 px and covers nothing`,
    found.over.length === 0 && found.big && found.arrow && found.name.length > 0 && found.label === `Show the panel for ${found.name}`,
    JSON.stringify(found),
  );
}

/** A tap on a unit on the map, from above: in the middle of the screen, or `at` another place on it. */
async function tapUnit(unit, what, at = null) {
  await state((s) => s.setCameraMode('free'));
  const above = (pos) => look({ north: 0, east: 0, height: 9000, pitch: -90 }, pos);
  await above(unit.pos);
  // Straight down, the ground across the middle from there has to come to the middle.
  if (at) await above(await groundAt({ x: Number(options.width) - at.x, y: Number(options.height) - at.y }));
  await tapPlace(unit.pos, what);
  await until(`${what} to be selected`, (s, id) => s.selection.value?.id === id, unit.id, 5000);
}

const groundAt = (at) =>
  page.evaluate((spot) => {
    const { scene, camera } = window.__sky.viewer;
    const { longitude, latitude } = scene.globe.ellipsoid.cartesianToCartographic(camera.pickEllipsoid(spot));
    return { lon: (longitude * 180) / Math.PI, lat: (latitude * 180) / Math.PI };
  }, at);

/** What the player makes small stays small, through everything, until the player opens it. */
async function panelsStay() {
  await freshGame('hard');
  // As long as a name can be, for the small button to make room.
  await state((s) => {
    s.setCatalogName('defence', 'longRange', 'W'.repeat(40));
    s.select(null);
  });
  await settle();
  await panelsAre('at first the units are open', { page: null, units: 'open' });
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('Pause');
  await skipUntil('a few threats', (s) => s.sim.value.threats.length >= 6);
  await frames(2);

  // As the player did it: follow a missile, and make the page small.
  const chips = page.locator('.sc-chip');
  await chips.first().tap();
  await panelsAre('a missile has its page', { page: 'open' });
  await tapButton('Follow');
  await tapButton('Hide this panel');
  await staysSmall('at once');
  await tapButton('4x');
  await sleep(2000);
  await tapButton('Pause');
  await staysSmall('a while later');
  await smallClear('in a run');
  await shot('50-small-follow');
  await chips.nth(2).tap();
  await staysSmall('the next missile from the row');
  await skipUntil('an interceptor', (s) => s.sim.value.interceptors.length >= 2, { step: 0.5 });
  await frames(2);
  await page.locator('.sc-card').first().tap();
  await staysSmall('an interceptor from the blue row');
  await chips.first().tap();
  const followed = await state((s) => s.selection.value.id);
  await skipUntil('the followed missile to be gone', (s) => !s.sim.value.threats.some((t) => t.id === s.selection.value.id), { step: 0.5 });
  await sleep(300);
  await staysSmall('the followed missile gone');
  await chips.first().tap();
  check('the next one is another', (await state((s) => s.selection.value.id)) !== followed);
  await staysSmall('the missile after it');

  const units = await state((s) => ({ battery: s.scenario.value.defences.find((d) => d.kind === 'longRange'), site: s.scenario.value.sites[0] }));
  await tapUnit(units.battery, 'a battery on the map');
  await staysSmall('a battery on the map');
  await state((s, id) => s.select({ type: 'site', id }), units.site.id);
  await staysSmall('a site');
  await tapButton('Back 10 seconds');
  await staysSmall('going back in time');
  await tapButton('Timeline');
  await staysSmall('with the timeline open');
  await smallClear('with the timeline');
  await tapButton('Timeline');
  await staysSmall('the timeline closed again');
  await tapButton('Menu');
  await tapButton('Close the menu');
  await staysSmall('the menu opened and closed');
  await tapButton('Menu');
  await tapButton('Unit editor');
  await tapButton('Close');
  await staysSmall('the unit editor opened and closed');
  // With the longest name, and the word on skipping beside it.
  await state((s, id) => {
    s.select({ type: 'defence', id });
    s.skipping.value = true;
    s.notify('Press back again to leave');
  }, units.battery.id);
  await smallClear('with the word on skipping and a notice');
  await state((s) => (s.skipping.value = false));

  await runToEnd();
  const dialog = page.getByRole('dialog', { name: 'Report' });
  await dialog.waitFor();
  await tapButton('View map');
  await tapButton('Menu');
  await tapButton('Close the menu');
  await button(/^Camera:/).tap();
  await frames(2);
  check('the report put away stays away', (await dialog.count()) === 0 && (await button('Show report').count()) === 1);
  await tapButton('Show report');
  await tapButton('Run again');
  await until('the next run', (s) => s.phase.value === 'run' && s.sim.value !== null);
  await tapButton('Pause');
  await skipUntil('a threat', (s) => s.sim.value.threats.length >= 1);
  await frames(2);
  await chips.first().tap();
  await staysSmall('a missile of the next run');
  await tapButton('END');

  // Planning: the unit panel is left as it is.
  await state((s) => s.select(null));
  await tapUnit(units.battery, 'the battery while planning');
  await panelsAre('made small, a selection while planning leaves the units open', { page: 'small', units: 'open' });
  await smallClear('while planning');
  await shot('51-small-planning');
  const spotOf = async (it) => it.boundingBox().then((b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 }));
  const underButton = await spotOf(smallButton());
  await state((s) => s.select(null));
  await tapUnit(units.battery, 'the battery where its button comes up', underButton);
  await staysSmall('a unit tapped where the small button comes up');
  await state((s) => s.select(null));
  await tapTab('Blue');
  await tapButton(/^Medium-range/);
  const spot = await landNear({ x: Number(options.width) * 0.6, y: Number(options.height) * 0.7 });
  await tapAt(spot, 'a place for a battery');
  await backCloses('the tool after placing', { tool: 'none' });
  await staysSmall('a unit just placed');
  const placed = await state((s) => s.selection.value.id);
  await state((s, [id, pos]) => s.moveUnit(id, { lon: pos.lon + 0.02, lat: pos.lat }), [placed, units.battery.pos]);
  await staysSmall('a unit just moved');

  // Closed and started again.
  await reload();
  await settle();
  check('the first steps do not come back', (await page.getByRole('dialog', { name: 'First steps' }).count()) === 0);
  await tapUnit(units.battery, 'the battery after a restart');
  await staysSmall('after the app was started again');
  await shot('52-small-after-restart');

  // Only a tap on the small button opens it, and then it is open for every selection.
  await smallButton().tap();
  await panelsAre('a tap on the small button opens it', { page: 'open', units: 'small' });
  await state((s, id) => s.select({ type: 'site', id }), units.site.id);
  await panelsAre('then the next selection has its page open', { page: 'open' });
  await reload();
  await settle();
  await tapUnit(units.battery, 'the battery after another restart');
  await panelsAre('and so it is after a restart', { page: 'open' });
  const underClose = await spotOf(button('Close'));
  await state((s) => s.select(null));
  await tapUnit(units.battery, 'the battery where the page comes up', underClose);
  await panelsAre('the tap that brings the page up presses nothing on it', { page: 'open' });

  // "Units" only puts it aside, to make room.
  await tapButton('Units');
  await panelsAre('"Units" puts the page aside', { page: 'small', units: 'open' });
  await state((s, id) => s.select({ type: 'site', id }), units.site.id);
  await panelsAre('and the next selection has its page again', { page: 'open' });

  // The unit panel stays small too.
  await state((s) => s.select(null));
  await tapButton('Hide the unit panel');
  await panelsAre('the units made small', { page: null, units: 'small' });
  await state((s, id) => s.select({ type: 'site', id }), units.site.id);
  await tapButton('Close');
  await tapButton('RUN');
  await until('the run', (s) => s.phase.value === 'run');
  await tapButton('END');
  await panelsAre('they stay small through a selection and a run', { units: 'small' });
  await reload();
  await settle();
  await panelsAre('and after a restart', { units: 'small' });
  await tapButton('Units');
  await panelsAre('until "Units" is tapped', { units: 'open' });
  await state((s) => s.resetCatalog());
}

// ---------------------------------------------------------------- the sharp map

/** How much fine detail there is in the middle of a picture. */
const sharpness = async (page2, png) =>
  page2.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const [w, h] = [Math.floor(bitmap.width * 0.4), Math.floor(bitmap.height * 0.5)];
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d');
    g.drawImage(bitmap, -bitmap.width * 0.3, -bitmap.height * 0.25);
    const { data } = g.getImageData(0, 0, w, h);
    const luma = (x, y) => 0.3 * data[(y * w + x) * 4] + 0.6 * data[(y * w + x) * 4 + 1] + 0.1 * data[(y * w + x) * 4 + 2];
    let sum = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) sum += Math.abs(4 * luma(x, y) - luma(x - 1, y) - luma(x + 1, y) - luma(x, y - 1) - luma(x, y + 1));
    return sum / (w * h);
  }, png.toString('base64'));

/** A flat place far from the demo areas: what is sharp there is the picture, not the relief. */
const FLAT = { lon: -0.12, lat: 51.45, height: 14_000, heading: 0, pitch: -50, roll: 0 };
const CREDIT = 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016), CC BY 4.0';

/** All land, no coast or cloud, and nothing of the demo areas: what is sharp here is the satellite picture. */
const WIDE = { lon: -4, lat: 40, height: 700_000, heading: 0, pitch: -90, roll: 0 };
/** The part that tries the real service is drawn at two device pixels to the CSS pixel, as on a phone. */
const PHONE_DSF = 2;
/**
 * The least detail the pictures must have there. Measured on 23 December 2026, version 0.1.0's map first:
 * the opening globe 3.8, now 6.6; the wide view 8.3, now 14.1. The limits are about half way.
 */
const LEAST_DETAIL = { globe: 5, wide: 11 };

/** In the page: every map picture on the drawn terrain tiles, and how wide it is compared with its tile. */
const picturesOnGlobe = () => {
  const { viewer } = window.__sky;
  const all = [];
  for (const tile of viewer.scene.globe._surface._tilesToRender) {
    for (const { readyImagery: picture } of tile.data.imagery) {
      if (!picture) continue;
      const url = String(picture.imageryLayer.imageryProvider.url ?? '');
      const layer = url.includes('eox.at') ? 'streamed' : url.includes('basemap') ? 'base' : 'other';
      all.push({ layer, level: picture.level, tileLevel: tile.level, share: picture.rectangle.width / tile.rectangle.width });
    }
  }
  return all;
};

/** The app in a page of its own, as a player first opens it: no URL parameter, everything at its default. */
async function sharpMap(reachable) {
  const what = reachable ? 'sharp map' : 'sharp map with its host blocked';
  const hosts = new Set(reachable ? [...allowedHosts, DETAIL_HOST] : allowedHosts);
  const own = await openPage({
    roots: [dist],
    width: Number(options.width),
    height: Number(options.height),
    dsf: reachable ? PHONE_DSF : Number(options.dsf),
    touch: true,
    allowedHosts: hosts,
  });
  const view = own.page;
  view.setDefaultTimeout(30_000);
  const tap = (name) => view.getByRole('button', { name, exact: true }).first().tap();
  const option = (name) => view.getByRole('group', { name: 'Sharp map when online' }).getByRole('button', { name, exact: true });
  const loaded = async () => {
    await view.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
    return view.evaluate(() => window.__sky.whenTilesLoaded(90_000));
  };
  const detail = () => view.evaluate(() => window.__sky.detailState());
  const picture = (name) => view.screenshot({ path: path.join(out, `${name}.png`), type: 'png', timeout: 90_000 });
  const creditLine = () =>
    view.evaluate((credit) => {
      const line = document.querySelector('.cesium-widget-credits');
      const text = (line?.innerText ?? '').replace(/\s+/g, ' ');
      const box = line?.getBoundingClientRect();
      const links = [...(line?.querySelectorAll('a') ?? [])].map((a) => a.href);
      return { full: text.includes(credit), linked: links.includes('https://cloudless.eox.at/'), inside: box !== undefined && box.right <= innerWidth && box.bottom <= innerHeight + 1 && line.scrollWidth <= line.clientWidth + 1, text };
    }, CREDIT);
  try {
    await view.goto(own.pageUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (!(await waitForHook(view, own.failures))) throw new Error(`${what}: the app did not start`);
    await withTimeout(view.evaluate(() => window.__sky.ready), 60_000, 'window.__sky.ready');
    await tap('Skip');
    if (reachable) await view.waitForFunction(() => window.__sky.detailState().inUse, null, { timeout: 30_000 });
    if (reachable) {
      await wideViews(view, loaded, picture);
      await evenSea(view, loaded, picture);
      await desertColours(view, loaded, picture);
    } else await levelOfDetail(view, loaded);
    await view.evaluate((v) => window.__sky.setCamera(v), FLAT);
    check(`${what}: the view loads`, await loaded());
    if (reachable) {
      const streamed = (await view.evaluate(picturesOnGlobe)).filter((p) => p.layer === 'streamed');
      const levels = [...new Set(streamed.map((p) => `${p.level} on ${p.tileLevel}`))].join(', ');
      check('sharp map: close up too, its pictures are one level finer than the terrain tiles', streamed.length > 10 && streamed.every((p) => p.level === p.tileLevel + 1), `${streamed.length} pictures, level ${levels}`);
      check('sharp map: the layers it hides are not on the globe', (await hiddenLayers(view)).every((l) => !l.show), JSON.stringify(await hiddenLayers(view)));
      const on = await sharpness(imagePage, await picture('25-sharp-map-on'));
      const credit = await creditLine();
      check('sharp map: its credit is on the map, in full', credit.full && credit.linked && credit.inside, credit.text);
      await tap('Menu');
      await tap('Credits');
      check('sharp map: and in the credits list', (await view.locator('.sc-credits').innerText()).includes(CREDIT));
      await tap('Back');
      await tap('Settings');
      await option('Off').tap();
      check('sharp map: the switch turns it off', !(await detail()).inUse && (await option('Off').getAttribute('aria-pressed')) === 'true');
      await tap('Close the menu');
      check('sharp map: without it, the layers below are back', (await loaded()) && (await hiddenLayers(view)).every((l) => l.show), JSON.stringify(await hiddenLayers(view)));
      const off = await sharpness(imagePage, await picture('26-sharp-map-off'));
      check('sharp map: the picture is far sharper with it', on > 2.5 * off, `detail ${on.toFixed(1)} against ${off.toFixed(1)}`);
      check('sharp map: the credit goes with it', !(await creditLine()).full);
      await tap('Menu');
      await tap('Settings');
      await option('On').tap();
      await view.waitForFunction(() => window.__sky.detailState().inUse, null, { timeout: 30_000 });
      check('sharp map: and on again', (await detail()).inUse);
      await loaded();
      await picture('28-settings-sharp-map');
      await tap('Close the menu');
      await loseService(view, loaded, detail, hosts);
      const asked = own.hostCounts.get(DETAIL_HOST) ?? 0;
      const lost = own.failures.filter((f) => f.includes(DETAIL_HOST));
      own.failures.splice(0, own.failures.length, ...own.failures.filter((f) => !f.includes(DETAIL_HOST)));
      if (lost.length) console.log(`     the picture service did not answer properly ${lost.length} times: ${lost[0].slice(0, 200)}`);
      // The service or the way to it can drop a request; that is not the game's fault, as long as it is rare.
      check('sharp map: the picture service answered', asked > 10 && lost.length <= asked * 0.1, `${asked} requests`);
    } else {
      // Long enough for a second try at the service, 30 s after the first.
      await sleep(35_000);
      const asked = own.hostCounts.get(DETAIL_HOST) ?? 0;
      check(`${what}: it asks now and then, not all the time`, asked >= 1 && asked <= 4, `${asked} requests`);
      const { inUse, mayFetch } = await detail();
      check(`${what}: the bundled map stays, and no message comes up`, !inUse && !mayFetch && (await view.locator('.sc-toast').count()) === 0 && !(await creditLine()).full);
      await tap('Menu');
      await tap('Settings');
      await option('Off').tap();
      check(`${what}: the switch still works`, (await view.evaluate(() => window.__sky.game.store.settings.peek().onlineImagery)) === false);
      await picture('24-settings');
    }
    check(`${what}: nothing goes wrong in the page`, own.failures.filter((f) => !(options.offline && f.includes('amazonaws'))).length === 0, own.failures.slice(0, 3).join('; '));
  } finally {
    await own.close();
  }
}

/** The level-of-detail target of the default preset (medium, src/app/quality.ts), looking down and along the ground. */
async function levelOfDetail(view, loaded) {
  const target = async (pitch) => {
    await view.evaluate((p) => window.__sky.setCamera({ lon: 10, lat: 50, height: 20_000, heading: 0, pitch: p, roll: 0 }), pitch);
    await view.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
    return view.evaluate(() => window.__sky.viewer.scene.globe.maximumScreenSpaceError);
  };
  const [down, along, again] = [await target(-90), await target(-10), await target(-90)];
  check('the map is drawn finest looking down, half as fine along the ground, and finest again', down === 1.5 && along === 3 && again === 1.5, [down, along, again].join(', '));
  const quality = await view.evaluate(() => ({ preset: window.__sky.sources.quality, ratio: window.__sky.viewer.scene.drawingBufferWidth / innerWidth }));
  check('that is the default quality', quality.preset === 'medium' && Math.abs(quality.ratio - Math.min(Number(options.dsf), 2)) < 0.01, JSON.stringify(quality));
  await loaded();
}

/** What a player sees first, and then coming down: the bundled map, and the streamed one over it. */
async function wideViews(view, loaded, picture) {
  check('the opening globe loads', await loaded());
  const base = (await view.evaluate(picturesOnGlobe)).filter((p) => p.layer === 'base');
  const levels = [...new Set(base.map((p) => `${p.level} on ${p.tileLevel}`))].join(', ');
  check('the opening globe: its pictures are half as wide as its terrain tiles', base.length > 10 && base.every((p) => Math.abs(p.share - 0.5) < 1e-6), `${base.length} pictures, level ${levels}`);
  check('the opening globe asks the picture service for nothing', !(await view.evaluate(picturesOnGlobe)).some((p) => p.layer === 'streamed') && !(await view.evaluate(() => window.__sky.detailState().showing)));
  const globe = await sharpness(imagePage, await picture('30-opening-globe'));
  check('the opening globe is sharp', globe > LEAST_DETAIL.globe, `detail ${globe.toFixed(1)}, at least ${LEAST_DETAIL.globe}`);
  // One picture of this view gets lost on its way, as happens on a mobile network.
  let lost = null;
  let askedAgain = 0;
  await view.route(/\/WGS84\/7\//, (route) => {
    if (route.request().url() === lost) askedAgain++;
    if (lost !== null) return route.fallback();
    lost = route.request().url();
    return route.abort('connectionreset');
  });
  await view.evaluate((v) => window.__sky.setCamera(v), WIDE);
  check('sharp map from 700 km: the view loads', await loaded());
  const streamed = (await view.evaluate(picturesOnGlobe)).filter((p) => p.layer === 'streamed');
  const wide = [...new Set(streamed.map((p) => `${p.level} on ${p.tileLevel}`))].join(', ');
  check('sharp map from 700 km: its pictures are one level finer than the terrain tiles', streamed.length > 10 && streamed.every((p) => p.level === p.tileLevel + 1), `${streamed.length} pictures, level ${wide}`);
  await view.unroute(/\/WGS84\/7\//);
  check('sharp map from 700 km: a picture lost on the way is asked for once more', lost !== null && askedAgain === 1, `${lost?.split('/WGS84/')[1]}, ${askedAgain} more`);
  const detail = await sharpness(imagePage, await picture('29-sharp-map-700-km'));
  await view.bringToFront();
  check('sharp map from 700 km: the picture is sharp', detail > LEAST_DETAIL.wide, `detail ${detail.toFixed(1)}, at least ${LEAST_DETAIL.wide}`);
}

/** Off a coast, in the service's darker water near land and in its flat colour further out. */
const COAST = { lon: 146.6, lat: -42.1, height: 700_000, heading: 0, pitch: -90, roll: 0 };
const WATER = { near: { lon: 144.95, lat: -42.6 }, far: { lon: 150.2, lat: -42.9 } };

/** Over the Gulf: bright desert, sea close to the hazy coast of Qatar, and open sea. */
const DESERT = { lon: 51.6, lat: 25.3, height: 700_000, heading: 0, pitch: -90, roll: 0 };
const DESERT_SPOTS = { sand: { lon: 50.2, lat: 24.6 }, haze: { lon: 51.85, lat: 25.5 }, sea: { lon: 52.7, lat: 26.3 } };

/** The colour of the map at each place, and whether nothing lies over it there. */
async function coloursAt(view, picture, name, places) {
  const spots = await view.evaluate((list) => {
    const { scene } = window.__sky.viewer;
    const { ellipsoid } = scene.globe;
    return list.map(({ lon, lat }) => {
      const at = scene.cartesianToCanvasCoordinates(ellipsoid.cartographicToCartesian({ longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180, height: 0 }));
      return { x: at.x, y: at.y, free: document.elementFromPoint(at.x, at.y)?.tagName === 'CANVAS' };
    });
  }, places);
  const png = (await picture(name)).toString('base64');
  const colours = await imagePage.evaluate(
    async ([base64, list, dsf]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const g = canvas.getContext('2d');
      g.drawImage(bitmap, 0, 0);
      return list.map(({ x, y }) => {
        const { data } = g.getImageData(x * dsf - 5, y * dsf - 5, 10, 10);
        return [0, 1, 2].map((c) => Math.round(data.reduce((sum, v, i) => (i % 4 === c ? sum + v : sum), 0) / 100));
      });
    },
    [png, spots, PHONE_DSF],
  );
  await view.bringToFront();
  return { free: spots.every((s) => s.free), colours };
}

const unlessFree = (free) => (free ? '' : ', but a control covers one of the places');
const colourGap = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

/** The service's own pictures have a dark collar of water round every coast: the game evens it out. */
async function evenSea(view, loaded, picture) {
  await view.evaluate((v) => window.__sky.setCamera(v), COAST);
  check('sharp map of an island: the view loads', await loaded());
  const { free, colours: [near, far] } = await coloursAt(view, picture, '31-sharp-map-island', [WATER.near, WATER.far]);
  check('sharp map of an island: the sea has one colour, near the coast and further out', free && colourGap(near, far) < 8, `${near} and ${far}${unlessFree(free)}`);
}

/** They also show deserts glaring yellow and the sea beside them grey: the game repairs both, in a worker. */
async function desertColours(view, loaded, picture) {
  await view.evaluate((v) => window.__sky.setCamera(v), DESERT);
  check('sharp map of a desert: the view loads', await loaded());
  const { free, colours: [sand, haze, sea] } = await coloursAt(view, picture, '32-sharp-map-desert', Object.values(DESERT_SPOTS));
  const [r, g, b] = sand;
  check('sharp map of a desert: the sand is the colour of sand, not yellow', free && r < 250 && r - g > 12 && g - b > 15 && g < 225, `${sand}${unlessFree(free)}`);
  check('sharp map of a desert: the hazy sea is as blue as the open one', free && colourGap(haze, sea) < 12, `${haze} and ${sea}${unlessFree(free)}`);
  check('sharp map: its pictures are prepared in a worker', view.workers().some((w) => /retouch/.test(w.url())));
}

/** The demo areas and the relief shading, which the streamed pictures cover completely. */
const hiddenLayers = (view) =>
  view.evaluate(() => {
    const { imageryLayers } = window.__sky.viewer;
    return Array.from({ length: imageryLayers.length }, (_, i) => imageryLayers.get(i))
      .map((layer) => ({ url: String(layer.imageryProvider.url ?? ''), show: layer.show }))
      .filter((l) => /hillshade|theaters/.test(l.url));
  });

/** The picture service goes away over a demo area, as in a tunnel, and comes back. */
async function loseService(view, loaded, detail, hosts) {
  await view.evaluate((a) => window.__sky.setCamera({ lon: a.lon, lat: a.lat, height: 20_000, heading: 0, pitch: -60, roll: 0 }), area);
  check('sharp map: a demo area loads', (await loaded()) && (await hiddenLayers(view)).every((l) => !l.show));
  hosts.delete(DETAIL_HOST);
  await view.evaluate(() => window.dispatchEvent(new Event('offline')));
  const back = await loaded();
  const gone = await detail();
  const layers = await hiddenLayers(view);
  check('sharp map: when the network goes, the bundled demo area takes over', back && !gone.mayFetch && gone.inUse && layers.length > 1 && layers.every((l) => l.show), JSON.stringify({ gone, layers }));
  hosts.add(DETAIL_HOST);
  await view.evaluate(() => window.dispatchEvent(new Event('online')));
  await view.waitForFunction(() => window.__sky.detailState().mayFetch, null, { timeout: 30_000 });
  check('sharp map: and when it is back, so is the sharp map', (await loaded()) && (await hiddenLayers(view)).every((l) => !l.show));
}

async function play() {
  await page.goto(app.pageUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (!(await waitForHook(page, failures))) throw new Error('window.__sky was not published (the app did not start)');
  await withTimeout(page.evaluate(() => window.__sky.ready), 60_000, 'window.__sky.ready');
  await settle();
  await page.getByRole('dialog', { name: 'First steps' }).waitFor();
  await shot('01-first-run');
  await tapButton('Next');
  await tapButton('Next');
  await tapButton('Got it');
  check('the first-run help goes away', (await page.getByRole('dialog', { name: 'First steps' }).count()) === 0);
  await shot('00-opening-globe');

  for (const [name, part] of Object.entries(PARTS)) {
    if (only ? !only.includes(name) : name === 'editing' && options.short) continue;
    const begun = Date.now();
    await part();
    console.log(`     part "${name}" took ${((Date.now() - begun) / 1000).toFixed(0)} s`);
  }
}

/** In playing order. The middle one is one long game; the others set themselves up. */
const PARTS = {
  editing: async () => {
    await editing();
    await unitEditor();
  },
  game: async () => {
    await planning();
    await inspectors();
    await backButton();
    await running();
    await report();
    await effects();
    await launchersOfABattery();
    await launchersAtTheShore();
    await oneAfterAnother();
  },
  numbers,
  fan,
  rewind: rewinding,
  fast: fastForward,
  rest: resting,
  plans,
  panels: panelsStay,
  sharp: async () => {
    await sharpMap(false);
    if (options['sharp-map'] || options.online) await sharpMap(true);
  },
};
const only = options.only?.split(',');
if (only?.some((name) => !(name in PARTS))) {
  console.error(`gameplay: --only takes ${Object.keys(PARTS).join(', ')}`);
  process.exit(2);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const started = Date.now();
try {
  await play();
} catch (error) {
  problems.push(error.message);
  await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => undefined);
} finally {
  await app.close();
}
if (options.online) {
  // As in the sharp part: the service may drop a request now and then, and that is not the game's fault.
  const asked = app.hostCounts.get(DETAIL_HOST) ?? 0;
  const lost = failures.filter((f) => f.includes(DETAIL_HOST));
  failures.splice(0, failures.length, ...failures.filter((f) => !f.includes(DETAIL_HOST)));
  if (lost.length) console.log(`     the picture service did not answer properly ${lost.length} times: ${lost[0].slice(0, 200)}`);
  check('the picture service answered', asked > 100 && lost.length <= asked * 0.05, `${asked} requests`);
}
if (!options.offline) problems.push(...app.requestFailures());
const all = [...problems, ...(options.offline ? failures.filter((f) => !f.includes('amazonaws')) : failures)];
console.log(`\n${checks} checks, ${((Date.now() - started) / 1000).toFixed(0)} s, screenshots in ${path.relative(process.cwd(), out) || out}`);
if (all.length) {
  console.error(`FAILED (${all.length}):`);
  for (const problem of all) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log('OK');
