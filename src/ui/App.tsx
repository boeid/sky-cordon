/** The whole overlay: which panels are up, and the sound that goes with them. */
import { useEffect, useRef, useState } from 'preact/hooks';

import { connectSound } from '../audio';
import { isFlying } from '../state/types';
import type { Selection, Store } from '../state/types';
import { backHandler, closeTopLayer } from './backButton';
import type { BackWindow } from './backButton';
import { Coach, coachSeen } from './Coach';
import { FanButtons } from './FanButtons';
import { Icon } from './icons';
import { Inspector } from './Inspector';
import { unitLabel, THREAT_NAMES } from './labels';
import { Menu } from './Menu';
import type { MenuPage } from './Menu';
import { Palette } from './Palette';
import type { PaletteTab } from './Palette';
import { sidePanels } from './panels';
import { ReportDialog } from './ReportDialog';
import { InterceptorStrip, RunStatus, SkipStatus, ThreatStrip } from './RunHud';
import { Timeline } from './Timeline';
import { ToolBanner } from './ToolBanner';
import { TopBar } from './TopBar';
import type { UiExtras } from './types';
import { UnitEditor } from './UnitEditor';
import type { EditorTarget } from './UnitEditor';

const NOTICE_MS = 3500;

function Toast({ store }: { store: Store }) {
  const notice = store.notice.value;
  const [gone, setGone] = useState(0);
  // Do not replay a notice that was already there when the UI came up.
  const first = useRef(store.notice.peek()?.seq ?? 0);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setGone(notice.seq), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice?.seq]);
  const shown = notice && notice.seq !== gone && notice.seq !== first.current;
  return (
    <div class="sc-toast-area" role="status" aria-live="polite">
      {shown && <div class="sc-toast sc-panel">{notice.text}</div>}
    </div>
  );
}

function Busy({ store }: { store: Store }) {
  const busy = store.busy.value;
  if (!busy) return null;
  return (
    <div class="sc-busy" role="progressbar" aria-label={busy}>
      <i />
      <span>{busy}</span>
    </div>
  );
}

/** What the small button of the info page is about. */
function selectionName(store: Store): string | null {
  const selection = store.selection.value;
  if (!selection) return null;
  if (selection.type === 'threat') {
    const threat = store.sim.peek()?.threats.find((t) => t.id === selection.id);
    return threat ? THREAT_NAMES[threat.kind] : 'Threat';
  }
  if (selection.type === 'interceptor') return 'Interceptor';
  return unitLabel(store.scenario.value, store.catalog.value, String(selection.id));
}

/** Red for what is the enemy's, as on its page. */
const selectionSide = (selection: Selection | null): 'red' | 'blue' =>
  selection?.type === 'threat' || selection?.type === 'launcher' ? 'red' : 'blue';

export function App({ store, extras }: { store: Store; extras: UiExtras }) {
  const phase = store.phase.value;
  const tool = store.tool.value;
  const selection = store.selection.value;

  // The page the menu opens on; null while it is closed.
  const [menu, setMenu] = useState<MenuPage | null>(null);
  // Null while closed; a null target opens it on its first page.
  const [editor, setEditor] = useState<{ target: EditorTarget | null } | null>(null);
  const [timeline, setTimeline] = useState(false);
  /** Up to 0.4.0 "first steps done" was stored apart from the settings. */
  const [coachedBefore] = useState(coachSeen);
  const [tab, setTab] = useState<PaletteTab>('site');
  // See `PanelsNow.aside`.
  const [aside, setAside] = useState<Selection | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => (root.current ? connectSound(store, root.current) : undefined), [store]);

  // Android back: the editor, the menu, an active tool, the timeline, then the selection.
  const closeTop = useRef<() => boolean>(() => false);
  closeTop.current = () =>
    closeTopLayer(store, {
      editor: editor !== null,
      menu: menu !== null,
      timeline,
      closeEditor: () => setEditor(null),
      closeMenu: () => setMenu(null),
      closeTimeline: () => setTimeline(false),
    });
  useEffect(() => {
    const host = window as BackWindow;
    host.__skyOnBack = backHandler({
      closeTop: () => closeTop.current(),
      warn: () => store.notify('Press back again to leave'),
      now: () => Date.now(),
    });
    return () => {
      delete host.__skyOnBack;
    };
  }, [store]);
  // Each run starts with the timeline closed.
  useEffect(() => {
    if (phase !== 'run') setTimeline(false);
  }, [phase]);

  // The menu and the editor take the screen: nothing else is drawn around or behind them.
  const modal = menu !== null || editor !== null;
  const timelineShown = timeline && !modal && phase === 'run';
  // One side panel at a time, so the map keeps at least two thirds of the screen.
  const settings = store.settings.value;
  const { page, units } = sidePanels(settings, {
    selection,
    aside,
    pageAllowed: !modal && tool.type === 'none' && phase !== 'report',
    unitsAllowed: !modal && phase === 'plan' && (tool.type === 'none' || tool.type === 'place'),
  });

  return (
    <div
      class={`sc-app sc-phase-${phase}${timelineShown ? ' sc-timeline-open' : ''}${menu ? ' sc-menu-open' : ''}`}
      ref={root}
    >
      <TopBar
        store={store}
        onMenu={() => setMenu('main')}
        onSave={() => setMenu('saves')}
        timelineOpen={timelineShown}
        onTimeline={() => setTimeline((open) => !open)}
      />
      {timelineShown && <Timeline store={store} />}
      <Busy store={store} />
      {units === 'open' && (
        <Palette store={store} tab={tab} onTab={setTab} onClose={() => store.updateSettings({ paletteOpen: false })} />
      )}
      {units === 'small' && (
        <button
          type="button"
          class="sc-btn sc-panel sc-open-palette"
          onClick={() => {
            store.updateSettings({ paletteOpen: true });
            setAside(selection);
          }}
        >
          <Icon name="units" />
          Units
        </button>
      )}
      {page === 'open' && (
        <Inspector
          store={store}
          onCollapse={() => store.updateSettings({ inspectorOpen: false })}
          onEditNumbers={(target) => setEditor({ target })}
        />
      )}
      {page === 'small' && (
        <button
          type="button"
          class={`sc-btn sc-panel sc-open-inspector sc-${selectionSide(selection)}`}
          aria-label={`Show the panel for ${selectionName(store)}`}
          onClick={() => {
            store.updateSettings({ inspectorOpen: true });
            setAside(null);
          }}
        >
          <span class="sc-ellipsis">{selectionName(store)}</span>
          <Icon name="back" />
        </button>
      )}
      {/* A battery's own panel has the switch. Looking at what flies is when the buttons are needed most. */}
      {!modal && phase === 'run' && (page !== 'open' || isFlying(selection)) && (
        <FanButtons store={store} place={page === 'open' ? 'beside' : page === 'small' ? 'under' : 'corner'} />
      )}
      {!modal && phase === 'run' && <RunStatus store={store} />}
      {!modal && phase === 'run' && <ThreatStrip store={store} />}
      {/* After the panel and the fan buttons: the styles end this row where they begin. */}
      {!modal && phase === 'run' && <InterceptorStrip store={store} />}
      {!modal && phase === 'run' && <SkipStatus store={store} />}
      {!modal && <ToolBanner store={store} />}
      <Toast store={store} />
      {phase === 'report' && <ReportDialog store={store} />}
      {!coachedBefore && !settings.coachDone && phase === 'plan' && !modal && tool.type === 'none' && !selection && (
        <Coach onDone={() => store.updateSettings({ coachDone: true })} />
      )}
      {menu && (
        <Menu
          store={store}
          extras={extras}
          initial={menu}
          close={() => setMenu(null)}
          onEditor={() => {
            setMenu(null);
            setEditor({ target: null });
          }}
        />
      )}
      {editor && <UnitEditor store={store} initial={editor.target} onClose={() => setEditor(null)} />}
    </div>
  );
}
