/** Simulation events in plain words, for the event feed. Pure. */
import type { SimEvent } from '../game';
import { THREAT_NAMES } from './labels';

/** 'help' is one battery standing in for another: worth knowing, never news enough to push other lines out. */
export type FeedTone = 'good' | 'bad' | 'plain' | 'help';

export interface FeedLine {
  text: string;
  tone: FeedTone;
}

/** Turns a unit id into what the player calls it. */
export type NameOf = (id: string) => string;

/** Null for events that are too frequent or too technical to tell. */
export function eventLine(event: SimEvent, nameOf: NameOf): FeedLine | null {
  switch (event.type) {
    case 'launch':
      return { text: `${THREAT_NAMES[event.kind]} launched`, tone: 'bad' };
    case 'orderSkipped':
      return { text: `${THREAT_NAMES[event.kind]} strike skipped`, tone: 'plain' };
    case 'intercept':
      return { text: `${THREAT_NAMES[event.kind]} destroyed`, tone: 'good' };
    case 'miss':
      return { text: 'Interceptor missed', tone: 'plain' };
    case 'crashed':
      return { text: `${THREAT_NAMES[event.kind]} crashed`, tone: 'good' };
    case 'impact': {
      // A site is the bigger news when both a site and a defence were hit.
      const hit = event.damage.find((d) => d.type === 'site') ?? event.damage[0];
      return hit
        ? { text: `${nameOf(hit.id)} hit`, tone: 'bad' }
        : { text: `${THREAT_NAMES[event.kind]} missed its target`, tone: 'plain' };
    }
    case 'siteDestroyed':
      return { text: `${nameOf(event.siteId)} destroyed`, tone: 'bad' };
    case 'defenceDestroyed':
      return { text: `${nameOf(event.defenceId)} destroyed`, tone: 'bad' };
    case 'finished':
      return { text: 'Attack over', tone: 'plain' };
    case 'interceptorLaunched':
      return event.helps === null
        ? null
        : { text: `${nameOf(event.defenceId)} helps ${nameOf(event.helps)}`, tone: 'help' };
    case 'detected':
    case 'trackLost':
    case 'gunBurst':
    case 'selfDestruct':
    case 'debrisLanded':
      return null;
  }
}

export interface FeedEntry extends FeedLine {
  /** How many events in a row read the same. */
  count: number;
  time: number;
}

/**
 * The last `limit` things worth telling, oldest first, repeats folded together. One line of
 * help comes on top of them: the newest, counted as often as it was said among them.
 */
export function feedEntries(events: readonly SimEvent[], nameOf: NameOf, limit: number): FeedEntry[] {
  const entries: FeedEntry[] = [];
  let help: FeedEntry | null = null;
  /** How many of the entries are newer than the line of help. */
  let newer = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i] as SimEvent;
    const line = eventLine(event, nameOf);
    if (!line) continue;
    if (line.tone === 'help') {
      if (!help) {
        help = { ...line, count: 1, time: event.time };
        newer = entries.length;
      } else if (help.text === line.text) {
        help.count++;
      }
      continue;
    }
    const later = entries[entries.length - 1];
    if (later && later.text === line.text) {
      later.count++;
      continue;
    }
    if (entries.length === limit) break;
    entries.push({ ...line, count: 1, time: event.time });
  }
  if (help) entries.splice(newer, 0, help);
  return entries.reverse();
}
