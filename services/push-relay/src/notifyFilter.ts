/**
 * Per-device notification filtering: the severity switches and quiet hours the
 * user set in the app.
 *
 * These rules live in the app too (apps/mobile/src/data/notifyFilter.ts) and
 * MUST stay identical - the app shows the rule, the relay applies it, and a
 * disagreement means the Settings screen is lying. The relay is deliberately
 * standalone (no workspace dependencies, and its Docker build context is only
 * services/push-relay), so the logic is duplicated rather than imported. The
 * shared case table in test/notifyFilter.cases.json is asserted by both sides
 * to keep the copies honest.
 *
 * Rules:
 *  - a severity whose switch is off never notifies, Disaster included
 *  - Disaster ignores quiet hours, but only for a new problem
 *  - recovery and update never ring through quiet hours: worth a notification,
 *    never worth waking someone
 *
 * A device that has sent no preferences is not filtered at all, so devices
 * registered by older builds keep behaving exactly as they do today.
 */
import type { EventStatus, Severity } from './severity.js';

export type SeverityKey = 'disaster' | 'high' | 'average' | 'warning' | 'info';

export interface QuietHours {
  /** "HH:MM" in the device's local time. */
  start: string;
  end: string;
}

export interface DevicePrefs {
  notif: Record<SeverityKey, boolean>;
  quietHours: QuietHours;
  /**
   * Minutes to add to UTC to get the device's local time, as the app saw it
   * when it last synced (a positive number east of Greenwich). Quiet hours are
   * local, and the relay's own clock is not the user's. Sent again on every
   * sign-in and preference change, so a daylight-saving shift is corrected the
   * next time the app runs rather than immediately.
   */
  utcOffsetMinutes: number;
}

/** Zabbix severity to the key the app's switches are stored under. */
export function severityKey(severity: Severity): SeverityKey {
  switch (severity) {
    case 5:
      return 'disaster';
    case 4:
      return 'high';
    case 3:
      return 'average';
    case 2:
      return 'warning';
    default:
      return 'info';
  }
}

/** "22:00" -> 1320; null for anything that is not H:MM / HH:MM. */
export function parseHHMM(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * True when `at` falls inside the quiet window, evaluated in the device's local
 * time. A window that ends before it starts (22:00 - 07:00) wraps past
 * midnight; start === end disables quiet hours.
 */
export function inQuietHours(quiet: QuietHours, at: Date, utcOffsetMinutes: number): boolean {
  const start = parseHHMM(quiet.start);
  const end = parseHHMM(quiet.end);
  if (start === null || end === null || start === end) return false;
  const local = (((at.getTime() / 60_000 + utcOffsetMinutes) % 1440) + 1440) % 1440;
  const t = Math.floor(local);
  if (start < end) return t >= start && t < end;
  return t >= start || t < end;
}

/**
 * Should this device be pushed for this event right now? Mirrors
 * shouldNotify() in the app.
 */
export function shouldNotify(
  prefs: DevicePrefs,
  severity: Severity,
  status: EventStatus,
  at: Date,
): boolean {
  const key = severityKey(severity);
  if (!prefs.notif[key]) return false;
  // Only a new Disaster rings through; a recovery or an update never does.
  if (key === 'disaster' && status === 'PROBLEM') return true;
  return !inQuietHours(prefs.quietHours, at, prefs.utcOffsetMinutes);
}

const KEYS: SeverityKey[] = ['disaster', 'high', 'average', 'warning', 'info'];

/** Validate and normalise the `prefs` a device sends; null when unusable. */
export function parseDevicePrefs(input: unknown): DevicePrefs | null {
  if (typeof input !== 'object' || input === null) return null;
  const raw = input as Record<string, unknown>;
  const notifRaw = raw.notif;
  const quietRaw = raw.quietHours;
  if (typeof notifRaw !== 'object' || notifRaw === null) return null;
  if (typeof quietRaw !== 'object' || quietRaw === null) return null;

  const notifIn = notifRaw as Record<string, unknown>;
  const notif = {} as Record<SeverityKey, boolean>;
  for (const key of KEYS) {
    // An absent switch means "notify", matching the app's defaults for a key
    // it has never written.
    notif[key] = notifIn[key] === undefined ? true : notifIn[key] === true;
  }

  const quiet = quietRaw as Record<string, unknown>;
  const start = typeof quiet.start === 'string' ? quiet.start : '';
  const end = typeof quiet.end === 'string' ? quiet.end : '';
  if (parseHHMM(start) === null || parseHHMM(end) === null) return null;

  const offset = raw.utcOffsetMinutes;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > 900) return null;

  return { notif, quietHours: { start, end }, utcOffsetMinutes: Math.round(offset) };
}
