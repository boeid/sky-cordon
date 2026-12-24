/** What is going on during a run: counts, the event feed and the rows of what is in the air. */
import { useEffect, useRef } from 'preact/hooks';

import type { Store } from '../state/types';
import { feedEntries } from './eventText';
import { formatTimeLeft } from './format';
import { useRunFrame } from './hooks';
import { ThreatIcon, UnitIcon } from './icons';
import { THREAT_NAMES, THREAT_SHORT, unitLabel } from './labels';
import { soonest } from './rows';

const FEED_LINES = 4;
/** More chips or cards than this are summed up, to keep a phone responsive. */
const MAX_CHIPS = 24;

export function RunStatus({ store }: { store: Store }) {
  useRunFrame(store);
  const sim = store.sim.value;
  if (!sim) return null;
  const scenario = store.scenario.value;
  const catalog = store.catalog.value;
  const standing = sim.sites.filter((s) => s.alive).length;
  const feed = feedEntries(store.events.peek(), (id) => unitLabel(scenario, catalog, id), FEED_LINES);
  return (
    <div class="sc-status">
      <dl class="sc-counts sc-panel">
        <div>
          <dt>Threats</dt>
          <dd class="sc-red-text">{sim.threats.length}</dd>
        </div>
        <div>
          <dt>Intercept&shy;ors</dt>
          <dd class="sc-blue-text">{sim.interceptors.length}</dd>
        </div>
        <div>
          <dt>Sites</dt>
          <dd>
            {standing}/{sim.sites.length}
          </dd>
        </div>
      </dl>
      <ul class="sc-feed" aria-label="Events">
        {feed.map((e, i) => (
          <li key={i} class={`sc-feed-${e.tone}`}>
            <span>
              {e.text}
              {e.count > 1 && ` \u00d7${e.count}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Brings the chosen one of a row into sight: it may have been tapped on the map, and the panel
 * that opens makes the blue row shorter.
 */
function useChosenInSight(id: string | number | null) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (id !== null) row.current?.querySelector('.sc-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [id]);
  return row;
}

export function ThreatStrip({ store }: { store: Store }) {
  useRunFrame(store);
  const sim = store.sim.value;
  const selection = store.selection.value;
  const row = useChosenInSight(selection?.type === 'threat' ? selection.id : null);
  const scenario = store.scenario.value;
  const catalog = store.catalog.value;
  if (!sim || sim.threats.length === 0) return null;
  const { shown, more } = soonest(sim.threats, (t) => t.timeToImpact, MAX_CHIPS);
  return (
    <div class="sc-strip" aria-label="Flying threats" ref={row}>
      {shown.map((t) => {
        const chosen = selection?.type === 'threat' && selection.id === t.id;
        const target = unitLabel(scenario, catalog, t.targetId);
        return (
          <button
            key={t.id}
            type="button"
            class={`sc-btn sc-chip${t.seen ? '' : ' sc-unseen'}${chosen ? ' sc-on' : ''}${t.priority ? ' sc-priority' : ''}`}
            aria-pressed={chosen}
            aria-label={`${THREAT_NAMES[t.kind]} towards ${target}, ${formatTimeLeft(t.timeToImpact)}`}
            onClick={() => store.select({ type: 'threat', id: t.id })}
          >
            <ThreatIcon kind={t.kind} size={22} />
            <span class="sc-chip-text">
              <span class="sc-ellipsis">{target}</span>
              <span class="sc-chip-time">{formatTimeLeft(t.timeToImpact)}</span>
            </span>
          </button>
        );
      })}
      {more > 0 && <span class="sc-more">+{more} more</span>}
    </div>
  );
}

/** The row above the threats: what Blue has in the air, soonest first. */
export function InterceptorStrip({ store }: { store: Store }) {
  useRunFrame(store);
  const sim = store.sim.value;
  const selection = store.selection.value;
  const row = useChosenInSight(selection?.type === 'interceptor' ? selection.id : null);
  const scenario = store.scenario.value;
  const catalog = store.catalog.value;
  if (!sim || sim.interceptors.length === 0) return null;
  const { shown, more } = soonest(sim.interceptors, (it) => it.timeToTarget, MAX_CHIPS);
  return (
    <div class="sc-strip sc-strip-blue" aria-label="Flying interceptors" ref={row}>
      {shown.map((it) => {
        const chosen = selection?.type === 'interceptor' && selection.id === it.id;
        const time = formatTimeLeft(it.timeToTarget);
        return (
          <button
            key={it.id}
            type="button"
            class={`sc-btn sc-card${chosen ? ' sc-on' : ''}`}
            aria-pressed={chosen}
            aria-label={`Interceptor from ${unitLabel(scenario, catalog, it.defenceId)} after ${THREAT_NAMES[it.threatKind]}, ${time}`}
            onClick={() => store.select({ type: 'interceptor', id: it.id })}
          >
            <UnitIcon kind={it.kind} size={22} />
            <span class="sc-chip-text">
              <span class="sc-ellipsis">{THREAT_SHORT[it.threatKind]}</span>
              <span class="sc-chip-time">{time}</span>
            </span>
          </button>
        );
      })}
      {more > 0 && <span class="sc-more">+{more} more</span>}
    </div>
  );
}

/** Says that the screen is working towards the next launch of an interceptor, burst or impact. */
export function SkipStatus({ store }: { store: Store }) {
  return (
    <div class="sc-skip-area" role="status">
      {store.skipping.value && <span class="sc-skipping sc-panel">Skipping to the action&hellip;</span>}
    </div>
  );
}
