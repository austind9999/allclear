/**
 * On-device notification filtering: the per-severity switches.
 *
 * Every incoming push (and the in-app preview) passes through here before a
 * banner is shown, and the relay applies the same rule server-side from a copy
 * of these switches (services/push-relay/src/notifyFilter.ts). The shared table
 * in test-vectors/notify-filter.cases.json keeps the two copies honest.
 *
 * The rule: a severity whose switch is off never notifies, Disaster included.
 * There is deliberately no time window. Silencing by time of day is the
 * phone's Focus mode, which iOS applies to every notification the relay sends;
 * an app-specific quiet-hours clock used to sit alongside it and could only
 * ever disagree with it.
 */
import type { Severity } from '@allclear/zabbix-client';
import { severityKey } from '@/model/severity';
import type { Prefs } from '@/model/types';

/**
 * Should a problem of this severity notify the user? Status does not enter
 * into it: a recovery follows the same switch as the problem it clears, and
 * whether the phone sounds is Focus's call.
 */
export function shouldNotify(prefs: Prefs, severity: Severity): boolean {
  return prefs.notif[severityKey(severity)];
}
