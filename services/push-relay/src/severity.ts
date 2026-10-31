/**
 * Zabbix severity and event status parsing shared by the routes and senders.
 *
 * Zabbix severities: 0 Not classified · 1 Information · 2 Warning · 3 Average ·
 * 4 High · 5 Disaster. The webhook sends {EVENT.NSEVERITY} (the number) but
 * hand-written integrations may send the name; both are accepted.
 */

export type Severity = 0 | 1 | 2 | 3 | 4 | 5;

export type EventStatus = 'PROBLEM' | 'RESOLVED' | 'UPDATE';

export const SEVERITY_NAMES: Record<Severity, string> = {
  0: 'Not classified',
  1: 'Information',
  2: 'Warning',
  3: 'Average',
  4: 'High',
  5: 'Disaster',
};

const NAME_TO_SEVERITY: Record<string, Severity> = {
  'not classified': 0,
  notclassified: 0,
  not_classified: 0,
  information: 1,
  info: 1,
  warning: 2,
  average: 3,
  high: 4,
  disaster: 5,
};

/** Accepts 0-5 (number or numeric string) or a Zabbix severity name; null when unrecognised. */
export function parseSeverity(input: unknown): Severity | null {
  if (typeof input === 'number') {
    return Number.isInteger(input) && input >= 0 && input <= 5 ? (input as Severity) : null;
  }
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (/^[0-5]$/.test(trimmed)) return Number(trimmed) as Severity;
  const named = NAME_TO_SEVERITY[trimmed.toLowerCase()];
  return named ?? null;
}

export function severityName(severity: Severity): string {
  return SEVERITY_NAMES[severity];
}

/**
 * Accepts the relay's own words (PROBLEM · RESOLVED · UPDATE, any case) and
 * Zabbix's {EVENT.VALUE} ('1' problem · '0' recovery). OK/RECOVERY are
 * treated as RESOLVED for hand-written integrations.
 */
export function parseStatus(input: unknown): EventStatus | null {
  if (typeof input === 'number') {
    if (input === 1) return 'PROBLEM';
    if (input === 0) return 'RESOLVED';
    return null;
  }
  if (typeof input !== 'string') return null;
  const v = input.trim().toUpperCase();
  switch (v) {
    case '1':
    case 'PROBLEM':
      return 'PROBLEM';
    case '0':
    case 'RESOLVED':
    case 'RECOVERY':
    case 'OK':
      return 'RESOLVED';
    case 'UPDATE':
      return 'UPDATE';
    default:
      return null;
  }
}

export type InterruptionLevel = 'passive' | 'active' | 'time-sensitive' | 'critical';

/**
 * APNs interruption level. Exactly one case is Time Sensitive: a **new
 * Disaster problem**. On a build carrying the entitlement (the iOS app does,
 * from 1.0.10) that breaks through Focus modes and notification summaries.
 * Everything else - High, every lower severity, and every recovery or update
 * including a Disaster one - is `active` and respects Focus.
 *
 * High was Time Sensitive too until 1.0.10, as were Disaster recoveries and
 * updates. Piercing a Focus is the strongest thing this relay can do to
 * someone's evening, so it is reserved for the case that means a service is
 * down right now; a recovery is good news and can wait for the next unlock.
 *
 * `critical` - which also rings through the mute switch - needs two more
 * things to be true at once: the deployment holds the entitlement
 * (`criticalEnabled`, from APNS_CRITICAL) and the event came from one of the
 * EAS transmitter host groups (`easCritical`, see eas.ts). A new Disaster on
 * anything else is Time Sensitive: it pierces a Focus, it does not ring a
 * silenced phone.
 *
 * Both default to off, so every way of getting this wrong lands on the quieter
 * side.
 */
export function interruptionLevel(
  severity: Severity,
  status: EventStatus,
  criticalEnabled: boolean,
  easCritical = false,
): InterruptionLevel {
  if (severity === 5 && status === 'PROBLEM') {
    return criticalEnabled && easCritical ? 'critical' : 'time-sensitive';
  }
  return 'active';
}

export type AndroidChannel = 'allclear-disaster' | 'allclear-high' | 'allclear-default';

/** Android notification channel; the app creates these three channels on first launch. */
export function androidChannel(severity: Severity): AndroidChannel {
  if (severity === 5) return 'allclear-disaster';
  if (severity === 4) return 'allclear-high';
  return 'allclear-default';
}
