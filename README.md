# Sky Cordon

A tower-defence style sandbox on a real 3D globe, for Android phones held sideways. Place Blue
defences and Red launchers anywhere on Earth, press RUN, watch the attack and the defence in 3D,
rewind it, then read the report. The rules and numbers are game values, not exact real data, and the
player can edit every number.

Built with CesiumJS, TypeScript, Vite and Preact. The web app runs in any browser with WebGL 2;
`android/` wraps the built app in a WebView.

## Play in the browser

You need Node.js 22.12 or newer.

```
npm ci
npm run dev        # http://127.0.0.1:5173
```

or, for the version that ships: `npm run build`, then `npm run preview` (http://127.0.0.1:4173).

- **Look around:** drag to turn the globe, pinch or scroll to zoom, drag with two fingers to tilt
  (with a mouse: middle button, or Ctrl and drag).
- **Shortest way into a game:** Menu, *Demo areas*, pick one; then Menu, *Quick start here*,
  *Medium*; then RUN.
- **What to protect:** city, airfield, power station, harbour and oil refinery.
- **Enemy weapons:** *Quick start here* and *Generate attack* can be limited to some kinds, for
  example only ballistic missiles. The waves of the other kinds are then made up by waves of the
  chosen ones, about as strong, and ballistic missiles come from up to one, two or three directions
  on *Easy*, *Medium* or *Hard* (fewer in some mixes with rockets, which need fewer of them). The
  numbers that tune this are in `LIMITED_ATTACK` in `src/game/attack.ts`. The choice is kept with
  the settings.
- **Your plan:** it is kept on the device by itself and is there again at the next start. *Save* at
  the top keeps a copy under a name, which is filled in already. A plan that is not saved and that a
  quick start, *New plan* or loading replaces is kept as *Previous plan*; a quick start that you did
  not change never takes the place of a plan of yours there. *Generate attack* keeps your sites and
  defences, so one defence can be tried again and again.
- **By hand:** pick a unit on the left and tap the map (it stays armed until *Done*). Tap a unit to
  see, move or delete it. A Red launcher needs at least one strike: *Add strike*, then tap a Blue
  site or unit. A launcher with several strikes sends its missiles one after another.
- **Panels:** a panel made small with its arrow stays small, also at the next start, until you tap
  its button (its name, or *Units*).
- **Coverage:** select a Blue unit and choose a height to see where the terrain hides a target
  flying that high.
- **What a unit can do:** the palette and the unit's panel say it, from its current numbers. The
  long-range and high-altitude batteries hit ballistic missiles only.
- **Radar fans:** those two have two radar fans each and use one at a time. They fire only into the
  fan that is on, and fans never turn by themselves. While planning, choose *Fan 1* or *Fan 2* in the
  battery's panel and point it with *Face...* and a tap on the map, or with the two turn buttons; the
  chosen one is on when the run starts.
- **Changing fans in a run:** the buttons on the right, one for each such battery, or the switch in
  its panel. It takes 10 seconds (a number in the unit editor), and meanwhile the battery sees nothing
  and does not fire. On the map a solid fan is being looked through, a dashed one is not.
- **Launchers:** every missile battery has four launchers on a ring of 1.2 km around its radar, with four
  missiles on each; at a shore they keep to the land. Each fires and reloads by itself, so a battery with
  four targets fires from all four within about a second; no more than eight of its missiles fly at once.
  The launchers show on the map when you zoom in, those of the selected battery outlined in yellow, and
  in a run the battery's panel says what is left on each. How many launchers, missiles for each and
  missiles at once (*Channels*) are numbers in the unit editor.
- **Working together:** missile batteries share out the threats, so that no two go for the same one
  (two when you give it priority). The most urgent goes to the battery best placed for it; one whose
  launchers all reload, or that has its hands full, leaves its threats to any other that can reach
  them. When one steps in for a battery that has its hands full, the list of events says so.
- **Why it is silent:** during a run the panel of a battery or gun says why it is not firing (too
  high, too far, outside the fan that is on, reloading and so on), and a threat's panel gives its
  height.
- **During the run:** pause, 1x to 240x, skip to the next launch, or skip to the action (the next
  interceptor, gun burst or impact). Tap a threat, or its chip along the bottom, to follow it or give
  it priority. The camera button goes round Free, Follow, Top down and Unit view.
- **Your interceptors:** a blue row above the red one has one card for each in the air, soonest
  first; tap one, or the interceptor on the map, to see what it is after, follow it or go to its
  target.
- **Going back:** the *10 s* button next to pause, or tap the clock for a timeline to drag. The run is
  then paused; Play goes on at 1x. The report has *Rewind 30 s*. What you told batteries and threats
  is done again as the time comes round; a new order there replaces what came after it.
- **Speeds and other numbers:** the panel of a launcher or missile battery has its speed in km/h, for
  every unit of that kind; *Edit numbers* opens the rest. The unit editor (also in the menu) has every
  number and name of every kind, with copy and paste as text. A new run uses the new numbers.
- **Sharp map when online** (Menu, *Settings*): on by default; streams 10 m satellite pictures of the
  whole world. It needs internet and uses mobile data: roughly 5 MB for each new place, less when
  you stay in one area. Without internet the map is sharp in the demo
  areas only. The service shows deserts glaring yellow and the sea along dusty coasts grey; the game
  corrects both as the pictures arrive (`src/terrain/regionTone.ts`), with a small map made by
  `tools/basemap/build_tone.py`.
- **Graphics quality** (Menu, *Settings*): the finer the map, the more the phone has to draw, load and
  keep. If the game stutters or the phone gets hot, choose *Low*. The globe is drawn only as often as
  it is worth it: up to 60 times a second while the map moves, 30 during a run (up to 60 on *High*),
  while map pictures load and just after a change, and twice a second when nothing happens.

  | Quality | Picture | Map | Cost |
  |---|---|---|---|
  | Low | 1 pixel per CSS pixel: soft lines and text on the globe | Softer | The lightest |
  | Medium (default) | Up to 2 | About as fine as a phone screen shows from above, half as fine towards the horizon | Four times the pixels of Low, more map pictures |
  | High | Up to 3, smoother edges | One step finer | Up to nine times the pixels of Low, the most map pictures, data and memory |

Unit numbers, settings, the current plan and saved plans are kept in the browser's localStorage, or
in memory when that is not available, and the game then says so. A second copy goes into IndexedDB:
a browser can lose the last minute of localStorage when the app is killed, and what is missing is
put back at the next start (`src/app/keptStorage.ts`). After an update, every unit number
and name you never changed takes its new default; what you changed stays. (Up to 0.4.0 the missiles
of a battery were one total; one you had set is spread over its launchers.) So a default changed in
`src/game/catalog.ts` needs its old value in `src/game/catalogVersions.ts`.

## URL parameters

`lat`, `lon`, `height`, `heading`, `pitch`, `roll` (degrees and metres), `quality=low|medium|high`
and `detail=on|off` for the streamed sharp map (both override the player's setting at start),
`terrain=off|bundled|aws|auto`, `time`, and `hud=on` for the developer read-out. They are described in `src/app/params.ts`.

## Commands

| Command | What it does |
|---|---|
| `npm run typecheck` | Type checks (three configurations) |
| `npm test` | Unit tests (Vitest) |
| `npm run build` | Builds `dist/`; copies the Cesium assets first |
| `npm run check` | All three |
| `node e2e/capture.mjs --out x.png --query "lat=46&lon=8&height=30000&pitch=-25"` | One screenshot of a view |
| `node e2e/gameplay.mjs` | Scripted play-through with screenshots |

Both `e2e` commands also need Playwright and its browser, which `npm ci` does not install: run
`npm install --no-save playwright`, then `npx playwright install chromium`.

### The gameplay script

`node e2e/gameplay.mjs` (after `npm run build`) plays the built app at 915 x 412 by touch, in the
first area of `public/theaters/index.json` (a hilly coast when there is none). It taps real buttons
and the globe, checks the result of each step, and writes numbered screenshots to
`e2e/out/gameplay/`. It fails on any failed check, page error, console error, failed request, or on a
control that is too small, covered or off screen.

Its parts are `editing`, `game` (one game from quick start to report, then the
launchers of a battery and of batteries on the shore, and one Red launcher with several targets), `numbers` (speeds, palette),
`fan` (the two radar fans: pointing, saving, changing in a run, going back),
`rewind`, `fast` (240x, skipping), `rest` (how often the globe is drawn when nothing happens),
`plans` (the plan kept and saved, the choice of enemy weapons), `panels` (what the player makes small
stays small) and `sharp` (the streamed map). The sharp map is off or its host blocked, so the result does not depend on
that service; `--sharp-map` also tries the real one, at the pixel density of a phone, and measures that
the map is sharp. `--online` plays every part with the sharp map on, for pictures to judge the game by.

Options: `--only fan,rewind` (just these parts), `--short` (leaves out `editing`), `--sharp-map`,
`--online`, `--offline` (blocks the terrain service), `--seed`, `--dsf 2`, `--width`, `--height`, `--out`,
`--dist`. A full run takes about 35 minutes in a container without a GPU, where the globe is drawn in
software; its frame rate says nothing about phones.

## Test hook

The page publishes `window.__sky`:

```js
await __sky.ready;                       // imagery and terrain attached
__sky.setCamera({ lon: 10, lat: 46.5, height: 30000, heading: 0, pitch: -25 });
await __sky.whenTilesLoaded(60000);
await __sky.game.quickStart(10, 46.5, 'medium', 1);   // lon, lat, difficulty, seed
await __sky.game.start();
__sky.game.advance(600);                 // simulated seconds, at once; returns the events
__sky.game.report();                     // null until the run is over
__sky.game.store                         // every signal and action, see src/state/types.ts
```

The same scenario, seed and numbers always play out the same way, unless the player steps in.

## How it fits together

| Folder | What is in it |
|---|---|
| `src/game` | The rules: a deterministic simulation. No DOM, no Cesium |
| `src/state` | The store: signals the scene and the UI read, and the actions they call |
| `src/scene` | The Cesium globe: imagery, terrain, relief shading |
| `src/scene/game` | Units, threats, trails, effects, camera modes, taps on the map |
| `src/ui`, `src/styles`, `src/audio` | The HTML overlay and the sounds |
| `src/terrain` | Height tiles: decoding, layering, the height field the rules use |
| `src/app` | Start-up: `src/main.ts` makes the store, `startApp` the globe, `startGame` joins them |
| `e2e` | `harness.mjs` (server and browser), `capture.mjs`, `gameplay.mjs` |
| `tools` | Scripts that made the map data in `public/` |

- The app starts and plays with no network. Everything it needs is under relative URLs in `dist/`.
  When it can be reached, `s3.amazonaws.com` adds finer terrain; without it, places outside the demo
  areas have only coarse relief (about 20 km).
- Online, `tiles.maps.eox.at` streams a sharp picture (about 10 m) over everything: it fades in from
  2,500 km of camera height and is complete at 1,500 km (`src/scene/detailImagery.ts`). From then on the
  demo areas and the relief shading under it are switched off, which saves memory; they come back when
  the network goes, when the service sends nothing for 15 s, and while a new place is slow to load.
  The service's own water has a dark collar round every coast, so
  `src/terrain/imageryPixels.ts` evens the sea out to one colour. Without the service, the picture
  outside the demo areas is NASA Blue Marble (zoom 6), and `src/scene/hillshade.ts` shades it from the
  terrain, so that hills can be read where the picture itself is blurry.
- How sharp the map is drawn is set in `src/app/quality.ts`: the presets, one level finer than Cesium
  chooses by itself, and coarser towards the horizon.
- `src/scene/drawRhythm.ts` decides when the globe is drawn and `src/scene/drawLoop.ts` does it. Code that
  changes something on the globe calls `scene.requestRender()`; forgotten, the change shows up to half a
  second late. The sky and the haze over the ground are left out while they would not show
  (`src/scene/unseenSky.ts`).
- In the code a battery's launchers are called *stands* (`src/game/stands.ts`), because *launchers* are
  Red's. One that would stand in the sea turns along the ring to the nearest land, or moves nearer, never
  below 600 m; on a small island it stands in the shallow water. The store works the places out once
  (`src/state/standBook.ts`), from the finest heights around the battery, and both the map and the run
  take them from there, so none moves when the run starts. Without heights all are on the ring. RUN
  waits for them, but no longer than 3 seconds; then the heights of the run have to do.
- A run can go back because the simulation is deterministic: `src/state/timeline.ts` keeps snapshots
  and the player's orders, and plays forward again from the nearest one.
- The rules use heights from `loadHeightField`, the globe draws its own mesh; the two can differ by
  some metres. The scene therefore draws flying things no lower than just above the drawn ground.
- Licences and credits: `docs/LICENSING.md`.
