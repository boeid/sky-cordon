/**
 * The 3D side of the game. It reads the store's signals, draws with batched
 * Cesium collections and primitives, and turns taps into store actions.
 */
import { effect } from '@preact/signals';
import type { Viewer } from 'cesium';

import type { Simulation } from '../../game';
import { isFlying } from '../../state/types';
import type { Store } from '../../state/types';
import { facingTowards, hitFilter, tapAction } from './actions';
import type { Hit } from './actions';
import { CameraControl } from './cameraControl';
import { EffectsLayer } from './effects';
import { FlyingLayer } from './flying';
import { listenForTaps, pickGround } from './input';
import { createKit } from './kit';
import { PlanOverlays } from './overlays';
import { hitRadius, pickNearest } from './pick';
import type { PickCandidate } from './pick';
import { fanKey, ringSpecs } from './rings';
import { StandsLayer } from './stands';
import { UnitsLayer } from './units';

/** Destroyed sites and defences of the run. */
function deadUnits(run: Simulation | null): Set<string> {
  const dead = new Set<string>();
  if (run) {
    for (const site of run.sites) if (!site.alive) dead.add(site.id);
    for (const defence of run.defences) if (!defence.alive) dead.add(defence.id);
  }
  return dead;
}

/** Draws the game on the viewer and handles input on it. Returns the function that takes it all away. */
export function attachGameScene(viewer: Viewer, store: Store): () => void {
  const { scene } = viewer;
  const kit = createKit(viewer);
  // The order of creation is the order of drawing.
  const overlays = new PlanOverlays(kit);
  const effects = new EffectsLayer(kit);
  const stands = new StandsLayer(kit, () => units.nameBoxes());
  const units = new UnitsLayer(kit);
  const flying = new FlyingLayer(kit);
  effects.addSprites();
  const camera = new CameraControl(kit, store, (selection) => flying.tracked(selection));

  // Signals only mark what is out of date; the work is done once, in the next frame.
  let stale = true;
  const unsubscribe = effect(() => {
    void [store.scenario.value, store.catalog.value, store.selection.value, store.settings.value];
    void [store.phase.value, store.sim.value, store.coverage.value, store.stands.value];
    stale = true;
    scene.requestRender();
  });
  // These need no redrawing of the plan, but a picture.
  const unsubscribeFrames = effect(() => {
    void [store.frame.value, store.cameraCommand.value, store.cameraMode.value];
    scene.requestRender();
  });
  const unsubscribeEvents = store.onEvents((events) => {
    effects.follow(store.sim.peek());
    effects.spawn(events, performance.now());
  });

  let dead = new Set<string>();
  let fans = '';
  let frame = -1;

  // A seek or rewind: nothing that was under way may stay on screen. Subscribers run at
  // once, before the run plays on and before the next frame.
  let jumps = store.jumped.peek();
  const unsubscribeJumps = store.jumped.subscribe((count) => {
    if (count === jumps) return;
    jumps = count;
    effects.stopShortLived();
    flying.reset();
  });
  const unsubscribeReached = store.reached.subscribe((reached) => effects.forgetAfter(reached));

  function redrawPlan(): void {
    const scenario = store.scenario.peek();
    const catalog = store.catalog.peek();
    const selection = store.selection.peek();
    const settings = store.settings.peek();
    const selectedId = selection && !isFlying(selection) ? String(selection.id) : null;
    const defences = store.sim.peek()?.defences ?? null;
    units.sync({ scenario, catalog, selection, labels: settings.labels, dead, fans: defences });
    stands.sync(scenario.defences, defences, store.stands.peek(), selectedId);
    // A coverage shape is only readable without the rings of everything else.
    const ranges = store.coverage.peek() ? 'selected' : settings.ranges;
    // During a run the player has to see where every fan unit looks, asked about or not.
    const now = defences && { defences, watch: store.phase.peek() === 'run' };
    overlays.setRings(ringSpecs(scenario, catalog, selectedId, ranges, now), settings.labels);
    // Once the run is on, only the selected launcher keeps its lines.
    const only = store.phase.peek() === 'plan' ? undefined : selectedId;
    overlays.setOrders(scenario, catalog, selectedId, only);
    overlays.setCoverage(store.coverage.peek());
  }

  function update(): void {
    const now = performance.now();
    const run = store.sim.peek();
    kit.ground.beginFrame();
    effects.follow(run);
    if (store.frame.peek() !== frame) {
      frame = store.frame.peek();
      const next = deadUnits(run);
      if (next.size !== dead.size || [...next].some((id) => !dead.has(id))) {
        dead = next;
        stale = true;
      }
      // A change of fan, its end, or either undone by going back in time.
      const looks = fanKey(run?.defences ?? []);
      if (looks !== fans) {
        fans = looks;
        stale = true;
      }
    }
    if (stale) {
      stale = false;
      redrawPlan();
    }
    flying.update(run, store.selection.peek(), now);
    camera.update(now);
    units.hideUnit(camera.viewedUnit);
    units.update(now);
    stands.hideUnit(camera.viewedUnit);
    stands.update();
    flying.orient();
    effects.update(now);
    overlays.update(now);
    // Bursts run by the wall clock, also while the run is paused, and new shapes are built over some frames.
    if (effects.running || overlays.building || stands.building) scene.requestRender();
  }

  let failed = false;
  const removeFrameListener = scene.preRender.addEventListener(() => {
    // An error let out of here would keep the whole globe from being drawn.
    try {
      update();
    } catch (error) {
      if (!failed) console.error('Game scene update failed:', error);
      failed = true;
    }
  });

  function* candidates(filter: (hit: Hit) => boolean): Generator<PickCandidate<Hit>> {
    for (const source of [units.candidates(), stands.candidates(), flying.candidates()]) {
      for (const c of source) if (filter(c.item)) yield c;
    }
  }

  const removeTaps = listenForTaps(scene.canvas, (x, y, pointerType) => {
    const tool = store.tool.peek();
    const filter = hitFilter(tool);
    const hit = filter ? pickNearest(candidates(filter), x, y, hitRadius(pointerType)) : null;
    const action = tapAction(tool, hit, filter ? null : pickGround(viewer, x, y));
    switch (action.type) {
      case 'place':
        store.place(action.group, action.kind, action.pos);
        break;
      case 'move':
        if (store.moveUnit(action.id, action.pos)) store.setTool({ type: 'none' });
        break;
      case 'face': {
        const facing = facingTowards(store.scenario.peek(), action.id, action.pos);
        if (facing !== null) store.setFacing(action.id, facing);
        store.setTool({ type: 'none' });
        break;
      }
      case 'order':
        // Refused (out of reach, say): the picker stays, for another target.
        if (store.addOrder(action.launcherId, action.targetId) !== null) store.setTool({ type: 'none' });
        break;
      case 'select':
        store.select(action.selection);
        break;
      case 'needTarget':
        store.notify('Tap a Blue site or unit');
        break;
      case 'none':
        break;
    }
  });

  return () => {
    unsubscribe();
    unsubscribeFrames();
    unsubscribeEvents();
    unsubscribeJumps();
    unsubscribeReached();
    removeTaps();
    removeFrameListener();
    if (viewer.isDestroyed()) return;
    camera.destroy();
    overlays.destroy();
    effects.destroy();
    units.destroy();
    stands.destroy();
    flying.destroy();
  };
}
