/**
 * Formatting helpers - relative ages, local clock times, durations, names.
 * All times are unix seconds; clock output is local time, 24 h.
 */

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const pad2 = (n: number): string => String(n).padStart(2, '0');

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** "<1m" · "12m" · "1h" · "2d" (relative age, coarse) */
export function relAge(clock: number, now: number): string {
  const d = Math.max(0, now - clock);
  if (d < MINUTE) return '<1m';
  if (d < HOUR) return `${Math.floor(d / MINUTE)}m`;
  if (d < 48 * HOUR) return `${Math.floor(d / HOUR)}h`;
  return `${Math.floor(d / DAY)}d`;
}

/** "HH:MM" in local time, 24 h */
export function clockHM(clock: number): string {
  const d = new Date(clock * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** "→ 10:41" (today) · "Sat 08:00" (another day) · "until unsuppressed" (null) */
export function untilHint(until: number | null, now: number): string {
  if (until === null) return 'until unsuppressed';
  const target = new Date(until * 1000);
  const ref = new Date(now * 1000);
  if (sameLocalDay(target, ref)) return `→ ${clockHM(until)}`;
  return `${WEEKDAYS[target.getDay()] ?? ''} ${clockHM(until)}`;
}

/** "30 minutes" · "1 hour" · "4 hours" · "2 days" (coarse; rounds to the nearest unit) */
export function durationLabel(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < MINUTE) return 'less than a minute';
  const minutes = Math.round(s / MINUTE);
  if (minutes < 60) return plural(minutes, 'minute');
  if (s < DAY) return plural(Math.max(1, Math.round(s / HOUR)), 'hour');
  return plural(Math.max(1, Math.round(s / DAY)), 'day');
}

const words = (name: string): string[] => name.trim().split(/\s+/).filter(Boolean);

/** "AD" for "Ada Dawson"; falls back to the first two letters of a single word */
export function initials(name: string): string {
  const parts = words(name);
  const first = parts[0];
  if (first === undefined) return '';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? '';
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

/** "Ada D." style short name used in "Acked · Ada D." */
export function shortName(displayName: string): string {
  const parts = words(displayName);
  const first = parts[0];
  if (first === undefined) return '';
  if (parts.length === 1) return first;
  const last = parts[parts.length - 1] ?? '';
  return `${first} ${last.charAt(0).toUpperCase()}.`;
}

/** First word of a display name ("Ada" for "Ada Dawson"). */
export function firstName(displayName: string): string {
  return words(displayName)[0] ?? displayName.trim();
}

/** Unix seconds of <hour>:00 tomorrow in local time. */
export function tomorrowAt(hour: number, now: number): number {
  const d = new Date(now * 1000);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return Math.floor(d.getTime() / 1000);
}

/** Unix seconds at local midnight today. */
export function startOfToday(now: number): number {
  const d = new Date(now * 1000);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}
