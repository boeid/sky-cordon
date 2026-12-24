import { describe, expect, it } from 'vitest';

import { DEFAULT_CATALOG } from '../../src/game';
import type { Scenario } from '../../src/game';
import { cameraAvailability, nextCameraMode, unitLabel } from '../../src/ui/labels';

const scenario: Scenario = {
  version: 1,
  name: 'x',
  seed: 1,
  sites: [
    { id: 's1', kind: 'city', pos: { lon: 0, lat: 0 } },
    { id: 's2', kind: 'city', pos: { lon: 1, lat: 0 }, name: 'Old town' },
  ],
  defences: [{ id: 'd1', kind: 'gun', pos: { lon: 0, lat: 0 }, mode: 'auto' }],
  launchers: [],
};

describe('labels', () => {
  it('names a unit, numbering it when its kind is there twice', () => {
    expect(unitLabel(scenario, DEFAULT_CATALOG, 's1')).toBe('City 1');
    expect(unitLabel(scenario, DEFAULT_CATALOG, 's2')).toBe('Old town');
    expect(unitLabel(scenario, DEFAULT_CATALOG, 'd1')).toBe('Gun battery');
    expect(unitLabel(scenario, DEFAULT_CATALOG, 'nope')).toBe('Unknown');
  });

  it('offers follow only for a threat and unit view only with a selection', () => {
    expect(cameraAvailability('plan', null)).toEqual({ free: true, follow: false, topDown: true, unitView: false });
    expect(cameraAvailability('run', { type: 'threat', id: 3 }).follow).toBe(true);
    expect(cameraAvailability('run', { type: 'interceptor', id: 4 }).follow).toBe(true);
    expect(cameraAvailability('run', { type: 'site', id: 's1' }).follow).toBe(false);
    expect(cameraAvailability('plan', { type: 'site', id: 's1' }).unitView).toBe(true);
  });

  it('cycles past the modes that cannot be used', () => {
    const none = cameraAvailability('plan', null);
    expect(nextCameraMode('free', none)).toBe('topDown');
    expect(nextCameraMode('topDown', none)).toBe('free');
  });
});
