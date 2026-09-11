/**
 * On-device notification filtering: per-severity switches + quiet hours.
 * The relay knows nothing about preferences, so every incoming push (and the
 * in-app preview) passes through here before a banner is shown.
 *
 * Rules (from the Settings copy):
 *  - Disaster  "Always · rings through quiet hours"  -> ignores quiet hours
 *  - High      "Always"                              -> honours quiet hours
 *  - Average / Warning / Information                 -> honours quiet hours
 *  - a severity whose switch is off never notifies, Disaster included
 */
import type { Severity } from '@allclear/zabbix-client';
import { severityKey } from '@/model/severity';
import type { Prefs } from '@/model/types';

export interface QuietHours {
  /** "HH:MM" local */
  start: string;
  end: string;
}

/** "22:00" -> 1320; returns null for anything that is not H:MM / HH:MM. */
export function parseHHMM(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * True when `at` falls inside the quiet window. A window that ends before it
 * starts (22:00 – 07:00) wraps past midnight. start === end disables quiet hours.
 */
export function inQuietHours(quiet: QuietHours, at: Date): boolean {
  const start = parseHHMM(quiet.start);
  const end = parseHHMM(quiet.end);
  if (start === null || end === null || start === end) return false;
  const t = at.getHours() * 60 + at.getMinutes();
  if (start < end) return t >= start && t < end;
  return t >= start || t < end;
}

/**
 * Should a problem of this severity notify the user right now?
 *
 * `ringsThroughQuietHours` is the Disaster exception above. Pass false for a
 * recovery or an update: those are worth a notification but never worth waking
 * someone, which is the same call the relay makes when it declines the APNs
 * critical level for anything that is not a new problem
 * (services/push-relay/src/severity.ts interruptionLevel).
 */
export function shouldNotify(
  prefs: Prefs,
  severity: Severity,
  at: Date,
  ringsThroughQuietHours = true,
): boolean {
  const key = severityKey(severity);
  if (!prefs.notif[key]) return false;
  if (key === 'disaster' && ringsThroughQuietHours) return true;
  return !inQuietHours(prefs.quietHours, at);
}
