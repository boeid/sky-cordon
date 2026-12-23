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

  const shot = (defenceId: string, helps: string | null): SimEvent => ({
    ...at,
    type: 'interceptorLaunched',
    threatId: 1,
    kind: 'drone',
    interceptorId: 1,
    defenceId,
    defenceKind: 'mediumRange',
    helps,
  });
  const names = (id: string): string =>
    ({ d1: 'Medium-range battery 2', d2: 'Long-range battery', d3: 'Short-range battery' })[id] ?? nameOf(id);

  it('tells of a launch only when it helps another battery', () => {
    expect(eventLine(shot('d1', null), names)).toBeNull();
    expect(eventLine(shot('d1', 'd2'), names)).toEqual({
      text: 'Medium-range battery 2 helps Long-range battery',
      tone: 'help',
    });
  });

  it('never lets a stream of help push other news out', () => {
    const news = [kill, launch, impact([]), { ...at, type: 'finished' } as SimEvent];
    const stream = news.flatMap((event) => [event, shot('d1', 'd2'), shot('d1', 'd2'), shot('d3', 'd2'), shot('d1', 'd2')]);
    const feed = feedEntries(stream, names, 4);
    expect(feed.filter((e) => e.tone !== 'help').map((e) => e.text)).toEqual([
      'Drone destroyed',
      'Cruise missile launched',
      'Rocket missed its target',
      'Attack over',
    ]);
    // One line of help, the newest, at its place in time; the same words said before are counted.
    expect(feed.map((e) => e.tone).filter((tone) => tone === 'help')).toHaveLength(1);
    expect(feed[feed.length - 1]).toMatchObject({ text: 'Medium-range battery 2 helps Long-range battery', tone: 'help' });
    expect(feed[feed.length - 1]!.count).toBeGreaterThanOrEqual(9);
  });

  it('keeps the line of help where it happened, and lets repeats around it fold', () => {
    const feed = feedEntries([launch, shot('d1', 'd2'), kill, shot('d1', null), kill], names, 4);
    expect(feed.map((e) => [e.tone, e.count])).toEqual([['bad', 1], ['help', 1], ['good', 2]]);
    expect(feedEntries([kill, launch, shot('d1', 'd2'), kill, shot('d1', 'd2'), launch], names, 4)).toHaveLength(5);
  });

  it('drops a line of help that is older than all the news shown', () => {
    const later = [kill, launch, kill, launch, kill, launch];
    expect(feedEntries([shot('d1', 'd2'), ...later], names, 4).map((e) => e.tone)).not.toContain('help');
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
