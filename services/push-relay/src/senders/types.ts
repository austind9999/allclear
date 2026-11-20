/**
 * The sender boundary. Routes and the notifier only know this interface; the
 * APNs and FCM implementations live behind it so tests inject fakes.
 */
import type { EventStatus, Severity } from '../severity.js';
import type { Platform } from '../store.js';

export interface PushNotification {
  /** Notification title - the Zabbix {ALERT.SUBJECT}. */
  title: string;
  /** Notification body - the Zabbix {ALERT.MESSAGE}. */
  body: string;
  eventid: string;
  hostname: string;
  severity: Severity;
  status: EventStatus;
  /** Optional board name the app may use to open the right tile. */
  boardHint?: string;
  /**
   * The event came from a host group listed in EAS_HOST_GROUPS, so a new
   * Disaster here may ring through the mute switch. Absent means it may not.
   */
  easCritical?: boolean;
  /**
   * APNs `sound.name` for a critical alert on this device. Per-device, so it is
   * resolved when the notification is sent rather than when it is built.
   */
  criticalSound?: string;
  /**
   * A test push the device asked for itself (POST /devices/:token/test).
   * Travels as `data.test = "1"` so the app can title it as a test and return
   * to Settings on tap instead of opening a problem that does not exist.
   */
  test?: boolean;
}

export type SendOutcome =
  | { ok: true }
  | {
      ok: false;
      /** Human-readable reason for the log. */
      reason: string;
      /** True when the provider says this token will never work again; the device is removed. */
      invalidToken: boolean;
    };

export interface PushSender {
  readonly platform: Platform;
  send(deviceToken: string, notification: PushNotification): Promise<SendOutcome>;
  close?(): Promise<void>;
}

/** One sender per platform; a missing entry means that platform is disabled. */
export type Senders = Partial<Record<Platform, PushSender>>;

/**
 * How a push is rendered.
 *
 * `visibleAlerts: false` (the default) sends a **silent** payload: no alert
 * text, no sound, nothing the OS can draw. The app wakes, runs its own
 * per-severity filter and raises the notification itself, which is the only
 * way that device-side preference can suppress anything.
 *
 * `visibleAlerts: true` puts the text back in the payload so the OS draws it
 * without waking the app - guaranteed delivery, but the device-side filter can
 * no longer suppress it. See `RELAY_VISIBLE_ALERTS` in README.md section 4.
 */
export interface SendStyle {
  visibleAlerts: boolean;
}

/** Silent by default: the app decides what, if anything, is shown. */
export const SILENT: SendStyle = { visibleAlerts: false };

export interface NotificationDataOptions {
  /**
   * Also carry the subject and message in `data`. A silent push needs it - the
   * app composes the notification from these keys (`parsePush` in the app's
   * `platform/push.ts` reads `data.subject` / `data.message`). A visible push
   * does not: the text is already in the alert, and repeating a 4 KB Zabbix
   * message would push the APNs payload past its size limit.
   */
  includeAlertText?: boolean;
}

/** The `data` dictionary both platforms carry for deep-linking. All values are strings. */
export function notificationData(
  n: PushNotification,
  options: NotificationDataOptions = {},
): Record<string, string> {
  const data: Record<string, string> = {
    eventid: n.eventid,
    hostname: n.hostname,
    severity: String(n.severity),
    status: n.status,
  };
  if (n.boardHint) data.boardHint = n.boardHint;
  if (n.test) data.test = '1';
  if (options.includeAlertText) {
    data.subject = n.title;
    data.message = n.body;
  }
  return data;
}
