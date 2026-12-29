/**
 * Uptime Kuma as a backstop for Zabbix being down.
 *
 * Every alert Allclear sends begins at Zabbix, and the relay's own health is
 * watched from Zabbix too - so the one failure the whole chain cannot report is
 * Zabbix itself being down. Uptime Kuma runs remotely and watches for exactly
 * that, which makes it the only source able to reach a phone when the usual
 * path has gone quiet.
 *
 * It is deliberately NOT a second general-purpose alert source. Only monitors
 * named in `UPTIME_KUMA_EAS_MONITORS` reach a device at all; anything else is
 * accepted and dropped. The path stays as narrow as the reason it exists.
 *
 * Two independent gates, both fail closed:
 *
 *   1. Uptime Kuma decides what to SEND - the webhook notification is assigned
 *      only to the monitors that matter.
 *   2. The relay decides what QUALIFIES - this allowlist, which lives in the
 *      relay's environment.
 *
 * The second is the one that matters. eas.ts records why Apple refused the
 * Critical Alerts entitlement twice: the gate has to be one that cannot be
 * widened from inside the app. A monitor name in a webhook body is an assertion
 * by whoever holds the secret, so it can never be the thing that grants
 * Critical. The relay's own list is, and nothing reaching this module can
 * change it.
 */
import type { EventStatus } from './severity.js';

/**
 * Uptime Kuma heartbeat status codes: 0 down, 1 up, 2 pending, 3 maintenance.
 * Only the first two are events worth a push - pending is a check that has not
 * made up its mind, and maintenance is planned.
 */
const KUMA_DOWN = 0;
const KUMA_UP = 1;

/**
 * Both shapes we accept.
 *
 * Uptime Kuma's built-in webhook sends `monitor.name` and `heartbeat.status`.
 * Its "custom body" option lets the sender write the JSON itself, so the flat
 * `monitorName` / `status` pair is accepted too: pinning our own shape is the
 * only way to stop a future Uptime Kuma release renaming a field underneath us.
 * README documents the custom body; the native shape is what works out of the
 * box.
 */
export interface UptimeKumaBody {
  monitor?: { name?: unknown } | null;
  heartbeat?: { status?: unknown } | null;
  monitorName?: unknown;
  status?: unknown;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The monitor's name, from the native shape first and the flat one second; null when absent. */
export function parseMonitorName(body: unknown): string | null {
  if (!isObject(body)) return null;
  const monitor = body['monitor'];
  const nested = isObject(monitor) ? text(monitor['name']) : null;
  return nested ?? text(body['monitorName']);
}

/**
 * PROBLEM for a down beat, RESOLVED for an up one, null for anything else.
 *
 * Null is not an error: pending and maintenance beats are ordinary traffic that
 * simply must not page. The route answers 200 and sends nothing, because a 4xx
 * would make Uptime Kuma retry a beat we deliberately ignored.
 */
export function parseKumaStatus(body: unknown): EventStatus | null {
  if (!isObject(body)) return null;
  const heartbeat = body['heartbeat'];
  const raw = isObject(heartbeat) ? heartbeat['status'] : body['status'];

  if (typeof raw === 'number') {
    if (raw === KUMA_DOWN) return 'PROBLEM';
    if (raw === KUMA_UP) return 'RESOLVED';
    return null;
  }
  if (typeof raw !== 'string') return null;
  switch (raw.trim().toLowerCase()) {
    case '0':
    case 'down':
      return 'PROBLEM';
    case '1':
    case 'up':
      return 'RESOLVED';
    default:
      return null;
  }
}

/** Case- and whitespace-insensitive: monitor names are typed by hand in two places. */
const fold = (name: string): string => name.trim().toLowerCase();

/**
 * True when `name` appears in `list`.
 *
 * Exact names, not substrings, for the same reason isEasCritical uses exact
 * names: "Transmitter A - decommissioned" must not qualify because
 * "Transmitter A" is configured. Widening the match is how a restriction stops
 * being one.
 *
 * An empty list matches nothing, so a relay that was never configured for this
 * sends no Uptime Kuma pushes at all rather than all of them.
 */
export function isListedMonitor(name: string, list: readonly string[]): boolean {
  if (list.length === 0) return false;
  const wanted = new Set(list.map(fold));
  return wanted.has(fold(name));
}

/**
 * Which of the two allowlists a monitor is on, or null for neither.
 *
 * `eas` sends with `easCritical`, so it may ring through a silenced phone.
 * `standard` sends at the same severity WITHOUT it, so it pierces Focus modes
 * and stops there - the tier for things that should reach a phone promptly but
 * have no claim on the Emergency Alert System entitlement.
 *
 * EAS wins when a name is somehow on both. A name on neither returns null and
 * is ignored, which is the unchanged default: adding a second list widens what
 * the relay will deliver, never what it will treat as critical.
 */
export type MonitorTier = 'eas' | 'standard';

export function classifyMonitor(
  name: string,
  easMonitors: readonly string[],
  monitors: readonly string[],
): MonitorTier | null {
  if (isListedMonitor(name, easMonitors)) return 'eas';
  if (isListedMonitor(name, monitors)) return 'standard';
  return null;
}

/**
 * A stable event id per monitor, so Uptime Kuma's repeated down-beats dedupe
 * against each other inside DedupeWindow's minute rather than ringing a phone
 * once per retry. Flapping faster than that window is suppressed too, which is
 * the behaviour we want from a transmitter that cannot make up its mind.
 */
export function kumaEventId(monitorName: string): string {
  return `uptime-kuma:${fold(monitorName)}`;
}

/**
 * Uptime Kuma's own human-readable line, e.g. "[Transmitter A] [Down]
 * connect ECONNREFUSED". Empty string when absent, because the notification
 * body is allowed to be empty but not undefined.
 */
export function parseKumaMessage(body: unknown): string {
  if (!isObject(body)) return '';
  return text(body['msg']) ?? '';
}
