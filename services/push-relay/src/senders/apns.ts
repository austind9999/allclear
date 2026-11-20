/**
 * APNs sender built on apns2 (HTTP/2 + JWT provider tokens).
 *
 *  - **silent by default**: `apns-push-type: background`, `content-available: 1`,
 *    priority 5 (APNs rejects a higher priority on a background push) and no
 *    alert, sound or badge. The OS draws nothing, so the app's per-severity
 *    switches decide whether anything appears at all; the text
 *    travels in `data.subject` / `data.message` for the app to re-raise.
 *  - `RELAY_VISIBLE_ALERTS=true` restores the old visible alert: `apns-push-type:
 *    alert`, priority 10, an aps alert body, sound `default` and an
 *    interruption level from severity (see severity.ts; `critical` also needs the
 *    Critical Alerts entitlement and APNS_CRITICAL=true). Delivery no longer
 *    depends on the app waking up - and the device-side filter cannot suppress it.
 *  - thread-id / collapse-id = eventid in both modes, so problem / update /
 *    resolved stack together; badge omitted (the app manages its own count)
 *  - 410 / BadDeviceToken / Unregistered → invalidToken so the device is dropped
 */
import { readFile } from 'node:fs/promises';
import { ApnsClient, ApnsError, Errors, Host, Notification, Priority, PushType } from 'apns2';
import type { ApnsConfig } from '../config.js';
import { interruptionLevel } from '../severity.js';
import type { PushNotification, PushSender, SendOutcome, SendStyle } from './types.js';
import { SILENT, notificationData } from './types.js';

const INVALID_TOKEN_REASONS: readonly string[] = [
  Errors.badDeviceToken,
  Errors.unregistered,
  Errors.deviceTokenNotForTopic,
];

/** Pure payload builder, exported so tests can assert on it without a network. */
export function buildApnsNotification(
  deviceToken: string,
  n: PushNotification,
  config: Pick<ApnsConfig, 'bundleId' | 'critical'>,
  style: SendStyle = SILENT,
): Notification {
  const shared = {
    topic: config.bundleId,
    threadId: n.eventid,
    collapseId: n.eventid,
    expiration: Math.floor(Date.now() / 1000) + 3600,
  };

  if (!style.visibleAlerts) {
    // Background push: content-available only. APNs requires priority 5 here and
    // ignores (or refuses) alert keys, which is the point - nothing is drawn
    // until the app has run its own filter.
    return new Notification(deviceToken, {
      ...shared,
      type: PushType.background,
      priority: Priority.throttled,
      contentAvailable: true,
      data: notificationData(n, { includeAlertText: true }),
    });
  }

  const level = interruptionLevel(n.severity, n.status, config.critical, n.easCritical);
  const sound =
    level === 'critical'
      ? { critical: 1 as const, name: n.criticalSound ?? 'default', volume: 1 }
      : 'default';
  return new Notification(deviceToken, {
    ...shared,
    type: PushType.alert,
    priority: Priority.immediate,
    alert: { title: n.title, body: n.body },
    sound,
    data: notificationData(n),
    aps: { 'interruption-level': level },
  });
}

export function classifyApnsError(err: unknown): SendOutcome {
  if (err instanceof ApnsError) {
    const invalid = err.statusCode === 410 || INVALID_TOKEN_REASONS.includes(err.reason);
    return { ok: false, reason: `APNs ${err.statusCode} ${err.reason}`, invalidToken: invalid };
  }
  return {
    ok: false,
    reason: err instanceof Error ? err.message : String(err),
    invalidToken: false,
  };
}

/**
 * Create the APNs sender. Reads the .p8 key up front so a wrong path is
 * reported at start-up; the caller turns a throw into "APNs disabled".
 */
export async function createApnsSender(
  config: ApnsConfig,
  style: SendStyle = SILENT,
): Promise<PushSender> {
  const signingKey = await readFile(config.keyPath, 'utf8');
  const client = new ApnsClient({
    team: config.teamId,
    keyId: config.keyId,
    signingKey,
    defaultTopic: config.bundleId,
    host: config.production ? Host.production : Host.development,
    requestTimeout: 10_000,
    keepAlive: true,
  });

  return {
    platform: 'ios',
    async send(deviceToken, notification) {
      try {
        await client.send(buildApnsNotification(deviceToken, notification, config, style));
        return { ok: true };
      } catch (err) {
        return classifyApnsError(err);
      }
    },
    async close() {
      await client.close();
    },
  };
}
