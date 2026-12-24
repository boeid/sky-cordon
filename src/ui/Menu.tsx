/** The menu sheet and its pages. */
import type { ComponentChildren, TargetedEvent } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';

import { ENEMY_KINDS } from '../game';
import type { Difficulty } from '../game';
import { tidyName } from '../state/stored';
import type { Settings, Store } from '../state/types';
import { ConfirmButton, Segmented, textFieldGuards } from './controls';
import { enemyLine, tapEnemy } from './enemy';
import { HelpText } from './help';
import { Icon, ThreatIcon } from './icons';
import { THREAT_SHORT } from './labels';
import { searchPlaces } from './places';
import { planLine, replacesOther, suggestName } from './plans';
import type { PlaceRow, UiExtras } from './types';
import { viewCenterFromApp } from './viewCenter';

export type MenuPage =
  | 'main'
  | 'quick'
  | 'attack'
  | 'saves'
  | 'places'
  | 'theaters'
  | 'settings'
  | 'help'
  | 'credits';

const TITLES: Readonly<Record<MenuPage, string>> = {
  main: 'Menu',
  quick: 'Quick start here',
  attack: 'Generate attack',
  saves: 'Your plans',
  places: 'Go to place',
  theaters: 'Demo areas',
  settings: 'Settings',
  help: 'How to play',
  credits: 'Credits',
};

/** How high the camera goes over a place found by name, metres. */
const PLACE_HEIGHT_M = 60_000;

interface PageProps {
  store: Store;
  extras: UiExtras;
  close: () => void;
}

const DIFFICULTIES: readonly { value: Difficulty; text: string }[] = [
  { value: 'easy', text: 'Easy' },
  { value: 'medium', text: 'Medium' },
  { value: 'hard', text: 'Hard' },
];

function DifficultyButtons({ onPick, disabled }: { onPick: (d: Difficulty) => void; disabled?: boolean }) {
  return (
    <div class="sc-row">
      {DIFFICULTIES.map((d) => (
        <button key={d.value} type="button" class="sc-btn sc-primary" disabled={disabled} onClick={() => onPick(d.value)}>
          {d.text}
        </button>
      ))}
    </div>
  );
}

/** Which kinds of weapon a generated attack uses. Kept with the settings. */
function EnemyWeapons({ store }: { store: Store }) {
  const chosen = store.settings.value.enemy;
  const all = chosen.length === ENEMY_KINDS.length;
  const kinds = (['all', ...ENEMY_KINDS] as const).map((kind) => {
    const on = kind === 'all' ? all : !all && chosen.includes(kind);
    return (
      <button
        key={kind}
        type="button"
        class={`sc-btn${on ? ' sc-on' : ''}`}
        aria-pressed={on}
        onClick={() => store.updateSettings({ enemy: tapEnemy(store.settings.peek().enemy, kind) })}
      >
        {kind === 'all' ? (
          'All'
        ) : (
          <>
            <ThreatIcon kind={kind} size={20} />
            {THREAT_SHORT[kind]}
          </>
        )}
      </button>
    );
  });
  return (
    <>
      <h3>Enemy weapons</h3>
      <div class="sc-enemy sc-red" role="group" aria-label="Enemy weapons">
        {kinds}
      </div>
      <p class="sc-dim">{enemyLine(chosen)}</p>
    </>
  );
}

function QuickPage({ store, extras, close }: PageProps) {
  return (
    <>
      <p>
        Builds sites, Blue defences and a Red attack around the point you are looking at. It replaces the current
        plan; one that you did not save is kept as "Previous plan".
      </p>
      <EnemyWeapons store={store} />
      <DifficultyButtons
        onPick={(difficulty) => {
          const center = (extras.viewCenter ?? viewCenterFromApp)();
          if (!center) {
            store.notify('Point the camera at the ground first');
            return;
          }
          close();
          void store.quickStart(center, difficulty);
        }}
      />
    </>
  );
}

function AttackPage({ store, close }: PageProps) {
  const none = store.scenario.value.sites.length === 0;
  return (
    <>
      <p>
        Adds a new Red attack on your sites. Your sites, your defences and the Red launchers you placed stay, so you
        can use the same defence again and again.
      </p>
      {none && <p class="sc-bad">Place at least one site first.</p>}
      <EnemyWeapons store={store} />
      <DifficultyButtons
        disabled={none}
        onPick={(difficulty) => {
          close();
          void store.generateAttack(difficulty);
        }}
      />
    </>
  );
}

function SavesPage({ store, close }: PageProps) {
  const names = store.savedNames.value;
  const scenario = store.scenario.value;
  // Filled in already, so that saving takes no typing.
  const [name, setName] = useState(() => suggestName(scenario.name, names));
  /** The name the button has asked about, waiting for the second tap. */
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    if (asked === null) return;
    const timer = setTimeout(() => setAsked(null), 3000);
    return () => clearTimeout(timer);
  }, [asked]);
  // Reading every save is too much for each letter typed.
  const counts = useMemo(() => new Map(names.map((n) => [n, store.savedCounts(n)])), [names, scenario]);
  const asking = asked !== null && asked === tidyName(name);
  return (
    <>
      <p>The plan on the map is kept by itself. Save keeps a copy of it.</p>
      <form
        class="sc-row sc-save"
        onSubmit={(e) => {
          e.preventDefault();
          if (!asking && replacesOther(name, scenario.name, names)) {
            setAsked(tidyName(name));
            return;
          }
          setAsked(null);
          store.saveScenario(name);
        }}
      >
        <input
          class="sc-input"
          type="text"
          aria-label="Name to save as"
          placeholder="Name"
          maxLength={40}
          enterKeyHint="done"
          value={name}
          onInput={(e: TargetedEvent<HTMLInputElement>) => setName(e.currentTarget.value)}
          {...textFieldGuards}
        />
        <button type="submit" class={`sc-btn ${asking ? 'sc-danger' : 'sc-primary'}`} disabled={name.trim() === ''}>
          {asking ? 'Replace?' : 'Save'}
        </button>
      </form>
      {names.length > 0 && <p class="sc-dim">To use a defence again: load its plan, then "Generate attack".</p>}
      <ul class="sc-list">
        {names.map((saved) => {
          const count = counts.get(saved);
          return (
            <li key={saved}>
              <span class="sc-plan">
                <span class="sc-ellipsis">{saved}</span>
                {count && <small class="sc-dim">{planLine(count)}</small>}
              </span>
              <button
                type="button"
                class="sc-btn"
                onClick={() => {
                  if (store.loadSaved(saved)) close();
                }}
              >
                Load
              </button>
              <ConfirmButton text="Delete" confirm="Sure?" onConfirm={() => store.deleteSaved(saved)} />
            </li>
          );
        })}
      </ul>
    </>
  );
}

function PlacesPage({ store, extras, close }: PageProps) {
  const [rows, setRows] = useState<readonly PlaceRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  useEffect(() => {
    let live = true;
    extras.places().then(
      (loaded) => live && setRows(loaded),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  const found = rows ? searchPlaces(rows, query) : [];
  return (
    <>
      <input
        class="sc-input sc-search"
        type="search"
        aria-label="City name"
        placeholder="City name"
        autocomplete="off"
        enterKeyHint="search"
        value={query}
        onInput={(e: TargetedEvent<HTMLInputElement>) => setQuery(e.currentTarget.value)}
        {...textFieldGuards}
      />
      {failed && <p class="sc-bad">The city list could not be loaded.</p>}
      {!failed && !rows && <p class="sc-dim">Loading...</p>}
      {rows && found.length === 0 && <p class="sc-dim">No city found.</p>}
      <ul class="sc-results">
        {found.map((p) => (
          <li key={`${p[0]} ${p[3]} ${p[4]}`}>
            <button
              type="button"
              class="sc-btn sc-result"
              onClick={() => {
                store.setCameraMode('free');
                store.flyTo(p[4], p[3], PLACE_HEIGHT_M);
                close();
              }}
            >
              <span class="sc-ellipsis">{p[0]}</span>
              <span class="sc-dim sc-ellipsis">{p[2]}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function TheatersPage({ store, extras, close }: PageProps) {
  if (extras.theaters.length === 0) return <p class="sc-dim">This build has no demo areas.</p>;
  return (
    <>
      <p>Areas shipped with sharp imagery and terrain; they work with no network.</p>
      <ul class="sc-results">
        {extras.theaters.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              class="sc-btn sc-result"
              onClick={() => {
                const [lon, lat] = 'lon' in t.center ? [t.center.lon, t.center.lat] : t.center;
                store.setCameraMode('free');
                store.flyTo(lon, lat, t.suggestedCamera.height);
                close();
              }}
            >
              <span>{t.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function SettingsPage({ store }: PageProps) {
  const settings = store.settings.value;
  const set = (patch: Partial<Settings>): void => store.updateSettings(patch);
  const onOff = [
    { value: 'on', text: 'On' },
    { value: 'off', text: 'Off' },
  ] as const;
  return (
    <div class="sc-settings">
      <h3>Graphics quality</h3>
      <Segmented
        label="Graphics quality"
        value={settings.quality}
        options={[
          { value: 'low', text: 'Low' },
          { value: 'medium', text: 'Medium' },
          { value: 'high', text: 'High' },
        ]}
        onPick={(quality) => set({ quality })}
      />
      <p class="sc-dim sc-setting-note">Low keeps the phone coolest.</p>
      <h3>Sharp map when online</h3>
      <Segmented
        label="Sharp map when online"
        value={settings.onlineImagery ? 'on' : 'off'}
        options={onOff}
        onPick={(v) => set({ onlineImagery: v === 'on' })}
      />
      <p class="sc-dim sc-setting-note">
        Downloads sharper pictures, roughly 5 MB of mobile data for each new place. When off, the shape of the land still loads
        online, using some data.
      </p>
      <h3>Sound</h3>
      <Segmented label="Sound" value={settings.sound ? 'on' : 'off'} options={onOff} onPick={(v) => set({ sound: v === 'on' })} />
      <h3>Labels</h3>
      <Segmented label="Labels" value={settings.labels ? 'on' : 'off'} options={onOff} onPick={(v) => set({ labels: v === 'on' })} />
      <h3>Range rings</h3>
      <Segmented
        label="Range rings"
        value={settings.ranges}
        options={[
          { value: 'selected', text: 'Selected' },
          { value: 'all', text: 'All' },
        ]}
        onPick={(ranges) => set({ ranges })}
      />
    </div>
  );
}

function CreditsPage({ extras }: PageProps) {
  return (
    <>
      <ul class="sc-credits">
        {extras.attributions.map((text) => (
          <li key={text}>{text}</li>
        ))}
        <li>City list made with Natural Earth.</li>
        <li>Made with CesiumJS (Apache License 2.0) and Preact (MIT License).</li>
      </ul>
      <p>The rules and unit numbers are game values, not exact real data. They describe no particular equipment.</p>
    </>
  );
}

const PAGES: Readonly<Record<Exclude<MenuPage, 'main'>, (props: PageProps) => ComponentChildren>> = {
  quick: QuickPage,
  attack: AttackPage,
  saves: SavesPage,
  places: PlacesPage,
  theaters: TheatersPage,
  settings: SettingsPage,
  help: HelpText,
  credits: CreditsPage,
};

export function Menu({
  store,
  extras,
  close,
  onEditor,
  initial = 'main',
}: PageProps & {
  onEditor: () => void;
  /** The page it opens on. */
  initial?: MenuPage;
}) {
  const [page, setPage] = useState<MenuPage>(initial);
  const scenario = store.scenario.value;
  const empty = scenario.sites.length + scenario.defences.length + scenario.launchers.length === 0;
  const item = (target: MenuPage, text = TITLES[target]) => (
    <button type="button" class="sc-btn sc-menu-item" onClick={() => setPage(target)}>
      {text}
    </button>
  );
  const Page = page === 'main' ? null : PAGES[page];
  return (
    <div class="sc-backdrop sc-backdrop-side" onClick={(e) => e.target === e.currentTarget && close()}>
      <section class="sc-sheet sc-panel" role="dialog" aria-label={TITLES[page]}>
        <header class="sc-head">
          {page !== 'main' && (
            <button type="button" class="sc-btn sc-icon-btn" aria-label="Back" onClick={() => setPage('main')}>
              <Icon name="back" />
            </button>
          )}
          <h2>{TITLES[page]}</h2>
          <button type="button" class="sc-btn sc-icon-btn" aria-label="Close the menu" onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <div class="sc-scroll sc-body" key={page}>
          {Page ? (
            <Page store={store} extras={extras} close={close} />
          ) : (
            <div class="sc-menu-grid">
              {item('quick')}
              {item('attack')}
              <ConfirmButton
                cls="sc-menu-item"
                text="New plan"
                confirm="Clear all?"
                ask={!empty}
                onConfirm={() => {
                  store.newScenario();
                  close();
                }}
              />
              {item('saves', 'Save and load')}
              {item('places')}
              {item('theaters')}
              <button type="button" class="sc-btn sc-menu-item" onClick={onEditor}>
                Unit editor
              </button>
              {item('settings')}
              {item('help', 'Help')}
              {item('credits')}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
