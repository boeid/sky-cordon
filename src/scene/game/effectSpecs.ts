/** Which effects an event of the run causes, and how they change with age. No Cesium import. */
import type { GeoPos, SimEvent } from '../../game';

export type EffectSpec =
  /** A picture that grows and fades. Sizes are multiples of its icon size. */
  | {
      type: 'sprite';
      mark: 'flash' | 'burst' | 'puff' | 'smoke';
      at: GeoPos;
      durationMs: number;
      from: number;
      to: number;
      /** At most one sprite of the same spot is shown: while there is one, others are left out. */
      spot?: string;
    }
  /** A circle spreading over the ground. */
  | { type: 'ring'; at: GeoPos; durationMs: number; radiusM: number }
  /** A short-lived line of gunfire. */
  | { type: 'tracer'; from: GeoPos; to: GeoPos; durationMs: number }
  /** A mark that stays until the run is over (or is rewound past `time`, simulated seconds). */
  | { type: 'scorch'; at: GeoPos; time: number };

export function effectsFor(event: SimEvent): EffectSpec[] {
  switch (event.type) {
    case 'launch': {
      // Flashes on top of each other would add up to a ball that looks like a hit.
      const spot = `launch ${event.pos.lon.toFixed(4)} ${event.pos.lat.toFixed(4)}`;
      return [{ type: 'sprite', mark: 'flash', at: event.pos, durationMs: 700, from: 0.5, to: 1.6, spot }];
    }
    case 'intercept':
      return [{ type: 'sprite', mark: 'burst', at: event.pos, durationMs: 1400, from: 0.7, to: 3 }];
    case 'miss':
    case 'selfDestruct':
      return [{ type: 'sprite', mark: 'puff', at: event.pos, durationMs: 900, from: 0.4, to: 1.1 }];
    case 'impact':
      return [
        { type: 'sprite', mark: 'burst', at: event.pos, durationMs: 1100, from: 0.8, to: 3.2 },
        { type: 'sprite', mark: 'smoke', at: event.pos, durationMs: 3500, from: 0.8, to: 2 },
        { type: 'ring', at: event.pos, durationMs: 1600, radiusM: 400 },
        { type: 'scorch', at: event.pos, time: event.time },
      ];
    case 'crashed':
      return [
        { type: 'sprite', mark: 'burst', at: event.pos, durationMs: 800, from: 0.3, to: 1.4 },
        { type: 'scorch', at: event.pos, time: event.time },
      ];
    case 'siteDestroyed':
    case 'defenceDestroyed':
      return [{ type: 'sprite', mark: 'smoke', at: event.pos, durationMs: 4000, from: 1, to: 3 }];
    case 'gunBurst':
      return [{ type: 'tracer', from: event.from, to: event.pos, durationMs: 250 }];
    default:
      return [];
  }
}

/** Size and opacity of a sprite at an age; null once it is over. */
export function spriteAt(
  spec: { durationMs: number; from: number; to: number },
  ageMs: number,
): { scale: number; alpha: number } | null {
  if (!(ageMs < spec.durationMs)) return null;
  const t = Math.max(0, ageMs) / spec.durationMs;
  const eased = 1 - (1 - t) * (1 - t);
  return { scale: spec.from + (spec.to - spec.from) * eased, alpha: t < 0.4 ? 1 : (1 - t) / 0.6 };
}

/** The spot an effect has to itself, if it has one. */
export function spotOf(spec: EffectSpec): string | undefined {
  return spec.type === 'sprite' ? spec.spot : undefined;
}

/**
 * The newest effects of a batch that are worth showing: a long skip brings
 * thousands of events at once. Scorch marks are all kept, as they stay.
 */
export function effectsOfBatch(events: readonly SimEvent[], limit: number): EffectSpec[] {
  const out: EffectSpec[] = [];
  const taken = new Set<string>();
  let shortLived = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    for (const spec of effectsFor(events[i] as SimEvent)) {
      if (spec.type === 'scorch') out.push(spec);
      else if (shortLived < limit) {
        const spot = spotOf(spec);
        if (spot !== undefined) {
          if (taken.has(spot)) continue;
          taken.add(spot);
        }
        out.push(spec);
        shortLived++;
      }
    }
  }
  return out.reverse();
}
