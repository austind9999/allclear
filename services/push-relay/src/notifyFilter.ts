/**
 * Per-device notification filtering: the per-severity switches the user set in
 * the app.
 *
 * These rules live in the app too (apps/mobile/src/data/notifyFilter.ts) and
 * MUST stay identical - the app shows the rule, the relay applies it, and a
 * disagreement means the Settings screen is lying. The relay is deliberately
 * standalone (no workspace dependencies, and its Docker build context is only
 * services/push-relay), so the logic is duplicated rather than imported. The
 * shared case table in test-vectors/notify-filter.cases.json is asserted by
 * both sides to keep the copies honest.
 *
 * The rule: a severity whose switch is off never notifies, Disaster included.
 * That is the whole rule. There is deliberately no time window here. Silencing
 * by time of day is the phone's job - iOS Focus, Android Do Not Disturb - and
 * the OS applies it to every notification this relay sends at the `active`
 * interruption level. An app-specific quiet-hours clock used to sit alongside
 * that, evaluated against a UTC offset the device last reported; it could only
 * ever disagree with the phone, and it is gone.
 *
 * Payloads from older app builds still carry `quietHours` and
 * `utcOffsetMinutes`. They are accepted and those keys ignored, so an older
 * phone keeps its severity filtering rather than losing it on the next
 * relay deploy. A device that has sent no preferences is not filtered at all.
 */
import type { Severity } from './severity.js';

export type SeverityKey = 'disaster' | 'high' | 'average' | 'warning' | 'info';

export interface DevicePrefs {
  notif: Record<SeverityKey, boolean>;
  /**
   * Which tone this device wants for a critical alert. Absent, or a key this
   * relay does not know, means the system sound - see sounds.ts, where an
   * unknown name resolves to `default` because a wrong file name is silence.
   */
  criticalSound?: string;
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

/**
 * Should this device be pushed for this event? Mirrors shouldNotify() in the
 * app. Status does not enter into it: a recovery follows the same switch as
 * the problem it clears, and whether the phone sounds is Focus's call.
 */
export function shouldNotify(prefs: DevicePrefs, severity: Severity): boolean {
  return prefs.notif[severityKey(severity)];
}

const KEYS: SeverityKey[] = ['disaster', 'high', 'average', 'warning', 'info'];

/** Validate and normalise the `prefs` a device sends; null when unusable. */
export function parseDevicePrefs(input: unknown): DevicePrefs | null {
  if (typeof input !== 'object' || input === null) return null;
  const raw = input as Record<string, unknown>;
  const notifRaw = raw.notif;
  if (typeof notifRaw !== 'object' || notifRaw === null) return null;

  const notifIn = notifRaw as Record<string, unknown>;
  const notif = {} as Record<SeverityKey, boolean>;
  for (const key of KEYS) {
    // An absent switch means "notify", matching the app's defaults for a key
    // it has never written.
    notif[key] = notifIn[key] === undefined ? true : notifIn[key] === true;
  }
  // Stored as the device sent it. sounds.ts decides what an unknown key means,
  // so a relay predating a new tone still records the choice, and one that
  // postdates the app still answers something playable.
  const criticalSound = typeof raw.criticalSound === 'string' ? raw.criticalSound : undefined;
  return criticalSound === undefined ? { notif } : { notif, criticalSound };
}
