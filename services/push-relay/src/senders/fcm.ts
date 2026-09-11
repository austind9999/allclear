/**
 * FCM sender built on firebase-admin.
 *
 *  - **silent by default**: a data-only message (no top-level `notification`,
 *    no `android.notification`), still Android priority `high` with a 1 h ttl so
 *    the device wakes. Android draws nothing for a data-only message, so the
 *    app's quiet hours and per-severity switches decide whether anything
 *    appears; the text travels in `data.subject` / `data.message` and the app
 *    picks the channel itself (`channelFor()` in the app's `platform/push.ts`,
 *    the same three ids as `androidChannel()` here).
 *  - `RELAY_VISIBLE_ALERTS=true` restores the visible notification: title/body
 *    in the payload, `channelId` allclear-disaster | allclear-high |
 *    allclear-default and `tag` = eventid so an update or recovery replaces the
 *    original card. Drawn without waking the app - and not suppressible on the
 *    device.
 *  - registration-token-not-registered / invalid-registration-token → invalidToken
 */
import { readFile } from 'node:fs/promises';
import { cert, initializeApp } from 'firebase-admin/app';
import type { App } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import type { Message } from 'firebase-admin/messaging';
import type { FcmConfig } from '../config.js';
import { androidChannel } from '../severity.js';
import type { PushNotification, PushSender, SendOutcome, SendStyle } from './types.js';
import { SILENT, notificationData } from './types.js';

const INVALID_TOKEN_CODES: readonly string[] = [
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
];

/** Pure payload builder, exported so tests can assert on it without a network. */
export function buildFcmMessage(
  deviceToken: string,
  n: PushNotification,
  style: SendStyle = SILENT,
): Message {
  if (!style.visibleAlerts) {
    return {
      token: deviceToken,
      data: notificationData(n, { includeAlertText: true }),
      android: { priority: 'high', ttl: 3600_000 },
      // Only reached if an iOS token is ever routed through FCM rather than
      // straight to APNs; keep it a background push there too.
      apns: {
        headers: { 'apns-push-type': 'background', 'apns-priority': '5' },
        payload: { aps: { contentAvailable: true } },
      },
    };
  }

  return {
    token: deviceToken,
    notification: { title: n.title, body: n.body },
    data: notificationData(n),
    android: {
      priority: 'high',
      ttl: 3600_000,
      notification: {
        channelId: androidChannel(n.severity),
        tag: n.eventid,
        sound: 'default',
        priority: n.severity >= 4 ? 'max' : 'high',
      },
    },
  };
}

interface FirebaseLikeError {
  code?: unknown;
  message?: unknown;
}

export function classifyFcmError(err: unknown): SendOutcome {
  const code =
    typeof (err as FirebaseLikeError)?.code === 'string'
      ? ((err as FirebaseLikeError).code as string)
      : '';
  const message = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    reason: code ? `FCM ${code}: ${message}` : `FCM ${message}`,
    invalidToken: INVALID_TOKEN_CODES.includes(code),
  };
}

/**
 * Create the FCM sender. Parses the service account JSON up front so a wrong
 * path or malformed file is reported at start-up; the caller turns a throw
 * into "FCM disabled".
 */
export async function createFcmSender(
  config: FcmConfig,
  style: SendStyle = SILENT,
): Promise<PushSender> {
  const raw = await readFile(config.serviceAccountPath, 'utf8');
  const serviceAccount: unknown = JSON.parse(raw);
  if (
    typeof serviceAccount !== 'object' ||
    serviceAccount === null ||
    typeof (serviceAccount as { project_id?: unknown }).project_id !== 'string'
  ) {
    throw new Error(
      `${config.serviceAccountPath} is not a Firebase service account file (no project_id)`,
    );
  }

  const app: App = initializeApp({ credential: cert(serviceAccount as object) }, 'allclear-relay');
  const messaging = getMessaging(app);

  return {
    platform: 'android',
    async send(deviceToken, notification) {
      try {
        await messaging.send(buildFcmMessage(deviceToken, notification, style));
        return { ok: true };
      } catch (err) {
        return classifyFcmError(err);
      }
    },
    async close() {
      const { deleteApp } = await import('firebase-admin/app');
      await deleteApp(app);
    },
  };
}
