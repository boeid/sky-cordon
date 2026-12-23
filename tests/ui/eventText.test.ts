import { describe, expect, it } from 'vitest';

import type { SimEvent } from '../../src/game';
import { eventLine, feedEntries } from '../../src/ui/eventText';

const pos = { lon: 0, lat: 0, h: 0 };
const at = { time: 1, pos };
const nameOf = (id: string): string => ({ s1: 'City', d1: 'Gun battery' })[id] ?? id;
const launch: SimEvent = { ...at, type: 'launch', threatId: 1, kind: 'cruise', launcherId: 'r1', orderId: 'o1', targetId: 's1' };
const kill: SimEvent = { ...at, type: 'intercept', threatId: 1, kind: 'drone', by: 'gun', defenceId: 'd1', interceptorId: null };
const impact = (damage: Extract<SimEvent, { type: 'impact' }>['damage']): SimEvent => ({
  ...at,
  type: 'impact',
  threatId: 1,
  kind: 'rocket',
  launcherId: 'r1',
  targetId: 's1',
  damage,
});

describe('event feed text', () => {
  it('says what happened in plain words', () => {
    expect(eventLine(launch, nameOf)?.text).toBe('Cruise missile launched');
    expect(eventLine(kill, nameOf)).toEqual({ text: 'Drone destroyed', tone: 'good' });
  });

  it('names the site that was hit before a defence', () => {
    const both = impact([
      { id: 'd1', type: 'defence', amount: 5, hp: 55 },
      { id: 's1', type: 'site', amount: 5, hp: 95 },
    ]);
    expect(eventLine(both, nameOf)?.text).toBe('City hit');
    expect(eventLine(impact([]), nameOf)?.text).toBe('Rocket missed its target');
  });

  it('leaves out the technical events', () => {
    expect(eventLine({ ...at, type: 'detected', threatId: 1, kind: 'drone', defenceId: 'd1' }, nameOf)).toBeNull();
  });

  it('folds repeats and keeps the newest lines, oldest first', () => {
    const feed = feedEntries([kill, launch, launch, kill, kill, kill], nameOf, 2);
    expect(feed.map((e) => [e.text, e.count])).toEqual([
      ['Cruise missile launched', 2],
      ['Drone destroyed', 3],
    ]);
    expect(feedEntries([], nameOf, 4)).toEqual([]);
  });
});
