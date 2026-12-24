/** Plain number and time formatting for the overlay. Pure. */

const pad = (n: number): string => String(n).padStart(2, '0');

/** Elapsed simulated time: `m:ss`, or `h:mm:ss` from an hour on. */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds + 1e-6)) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Time until something happens, rounded up so that it never reads 0 too early. */
export function formatTimeLeft(seconds: number): string {
  if (!Number.isFinite(seconds)) return '-';
  const total = Math.max(0, Math.ceil(seconds - 1e-6));
  return total < 60 ? `${total} s` : formatClock(total);
}

/** A height in metres as the player reads it: metres low down, then km, whole ones from 10 km on. */
export function formatHeight(metres: number): string {
  if (!Number.isFinite(metres)) return '-';
  const whole = Math.round(metres);
  if (whole < 1000) return `${Math.max(0, whole)} m`;
  const km = metres / 1000;
  return `${formatNumber(km, km < 9.95 ? 1 : 0)} km`;
}

/** How far along `value` is between 0 and `max`, 0 to 1. */
export function shareOf(value: number, max: number): number {
  if (!(max > 0) || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value / max));
}

/** At most `digits` decimals, without trailing zeros. */
export function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '-';
  return String(Number(value.toFixed(digits)));
}

export function formatPercent(share: number): string {
  return `${Math.round(share * 100)}%`;
}
