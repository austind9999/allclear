/**
 * Push registration with the optional relay (services/push-relay) and
 * foreground handling of incoming pushes. Native only; on the web every call
 * is a no-op. Everything is wrapped so a missing plugin, a denied permission
 * or an unreachable relay can never break the app.
 *
 * Device-side filtering (the per-severity switches) needs the OS notification
 * to be raised by us rather than by the system: a payload that carries a
 * visible alert is drawn before any app code runs and can no longer be
 * suppressed. So a *silent* push (data only, no alert text) is turned into a
 * local notification here, and only when `alertFor()` says the user's switches
 * allow it. A payload that does carry alert text is left alone - the OS has
 * already shown it and a local notification would double it up. Silencing by
 * time of day is not done here at all: that is the phone's Focus mode.
 */
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { ActionPerformed as LocalActionPerformed } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import type {
  ActionPerformed,
  Channel,
  PushNotificationSchema,
} from '@capacitor/push-notifications';
import type { Severity } from '@allclear/zabbix-client';
import { createCapacitorFetch } from '@/platform/http';
import { preferencesStore } from '@/platform/storage';
import type { KeyValueStore } from '@/platform/storage';

export type PushStatus = 'PROBLEM' | 'RESOLVED' | 'UPDATE';

export interface PushIncoming {
  eventid: string | null;
  severity: Severity | null;
  status: PushStatus | null;
  title: string;
  body: string;
  hostname: string | null;
  /** Board name the relay suggests, used when this device does not know the host yet. */
  boardHint: string | null;
  /**
   * Present only for a test push the phone requested from Settings
   * (`data.test === "1"`, set by the relay's POST /devices/:token/test). It is
   * titled as a test and a tap returns to Settings rather than opening a
   * problem that does not exist.
   */
  test?: true;
}

/** Text for an OS notification the app raises itself. */
export interface LocalAlert {
  title: string;
  body: string;
}

export interface PushHandlers {
  /** Base URL of the relay; registration is skipped when null. */
  relayUrl: string | null;
  /** Current Zabbix session, so the relay can verify the device against that server. */
  session(): { server: string; sessionid: string } | null;
  /** A push arrived while the app is in the foreground. */
  onReceived(n: PushIncoming): void;
  /**
   * Notification text for a silent push, or null when the device's own
   * filtering (the per-severity switches) says to stay quiet. The
   * store answers this from data/notifyFilter, the same rule as the in-app
   * banner, so a switched-off severity never reaches the lock screen either.
   */
  alertFor(n: PushIncoming): LocalAlert | null;
  /** The user tapped a notification. */
  onOpen(eventid: string): void;
  /** The tapped notification was a test push requested from Settings; land there, not on a problem. */
  onOpenTest?(): void;
  /**
   * The device's current notification preferences, sent with every
   * registration so the relay can filter before it pushes. Null sends nothing,
   * which the relay reads as "no filtering" - the pre-sync behaviour.
   */
  prefs?(): PushPrefs | null;
  /**
   * Called with the APNs/FCM token once it arrives, and null on sign-out, so
   * the store can re-register when preferences change without restarting push.
   */
  onToken?(token: string | null): void;
  fetchImpl?: typeof fetch;
}

/**
 * The severity switches sent to the relay, which applies them server-side
 * before it pushes anything. The shape is validated by parseDevicePrefs() in
 * services/push-relay/src/notifyFilter.ts; the rule itself is pinned by
 * test-vectors/notify-filter.cases.json. Nothing time-based travels here:
 * silencing by time of day is the phone's Focus mode, which iOS applies to
 * every notification the relay sends.
 */
export interface PushPrefs {
  notif: Record<string, boolean>;
  /** Which tone a critical alert uses on this device; see model/sounds.ts. */
  criticalSound?: string;
}

export type StopPush = () => Promise<void>;

/**
 * The relay calls go through the native layer on a device: the WebView's own
 * `fetch` is blocked by CORS before it reaches the relay (see
 * platform/http.ts). Tests and web builds keep the ordinary `fetch`.
 */
const relayFetch = (): typeof fetch =>
  Capacitor.isNativePlatform() ? createCapacitorFetch() : fetch;

/** How long the relay gets to answer the unregister call before we give up on it. */
export const UNREGISTER_TIMEOUT_MS = 5_000;

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

const str = (v: unknown): string | null => {
  if (typeof v === 'string' && v.length > 0) return v;
  if (typeof v === 'number') return String(v);
  return null;
};

export function parseSeverity(v: unknown): Severity | null {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  if (Number.isInteger(n) && n >= 0 && n <= 5) return n as Severity;
  return null;
}

/** The relay writes the word itself; anything else is not a status we know. */
export function parseStatus(v: unknown): PushStatus | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return s === 'PROBLEM' || s === 'RESOLVED' || s === 'UPDATE' ? s : null;
}

/**
 * The three Android channels the relay addresses (services/push-relay/src/severity.ts
 * androidChannel()). Android 8+ drops an unknown channelId back to the default
 * one, so these have to exist before the first push arrives or the Disaster
 * channel's max importance - and the per-channel tuning the docs promise in
 * Android's own settings - never applies.
 */
export const PUSH_CHANNELS: readonly Channel[] = [
  {
    id: 'allclear-disaster',
    name: 'Disaster',
    importance: 5,
    visibility: 1,
    sound: 'default',
    vibration: true,
  },
  {
    id: 'allclear-high',
    name: 'High',
    importance: 4,
    visibility: 1,
    sound: 'default',
    vibration: true,
  },
  {
    id: 'allclear-default',
    name: 'Problems',
    importance: 3,
    visibility: 1,
    sound: 'default',
    vibration: true,
  },
];

/** Channel for a severity, mirroring the relay's androidChannel(). */
export function channelFor(severity: Severity | null): string {
  if (severity === 5) return 'allclear-disaster';
  if (severity === 4) return 'allclear-high';
  return 'allclear-default';
}

/** Create the notification channels; android only, and never fatal. */
export async function createAndroidChannels(): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return;
  for (const channel of PUSH_CHANNELS) {
    try {
      await PushNotifications.createChannel({ ...channel });
    } catch {
      // older Android, or a plugin without channel support: the OS default applies
    }
  }
}

/**
 * True when the OS drew nothing for this payload (data-only / content-available),
 * which is exactly when the app has to raise the notification itself.
 */
export function isSilentPush(n: PushNotificationSchema): boolean {
  return !n.title && !n.body;
}

/**
 * Stable notification id from the eventid, so a follow-up push about the same
 * problem replaces its card instead of stacking (the relay does the same with
 * the FCM `tag`). Falls back to a rolling id for payloads without an eventid.
 */
let rollingId = 0;
export function localNotificationId(eventid: string | null): number {
  const n = eventid === null ? NaN : Number(eventid);
  if (Number.isSafeInteger(n) && n > 0) return (n % 2_000_000_000) + 1;
  rollingId = (rollingId + 1) % 1_000_000;
  return 2_000_000_001 + rollingId;
}

/**
 * Normalise the relay payload. `data` carries eventid / hostname / severity /
 * status on every push, plus `boardHint` when the webhook supplied one; a
 * *silent* push carries the alert text in `data.subject` and `data.message` as
 * well, because there is no alert for the OS to draw
 * (services/push-relay/src/senders/types.ts notificationData). A visible push
 * has it in `title` / `body` instead, so both are read - and an empty string
 * counts as absent, not as "the title is blank".
 *
 * test/platform/push.test.ts feeds this function the relay's own
 * notificationData() output, so the two key sets cannot drift apart silently.
 */
export function parsePush(n: PushNotificationSchema): PushIncoming {
  const data = asRecord(n.data);
  return {
    eventid: str(data.eventid),
    severity: parseSeverity(data.severity),
    status: parseStatus(data.status),
    title: str(n.title) ?? str(data.subject) ?? '',
    body: str(n.body) ?? str(data.message) ?? '',
    hostname: str(data.hostname) ?? str(data.host),
    boardHint: str(data.boardHint),
    ...(data.test === '1' ? { test: true as const } : {}),
  };
}

export async function registerDevice(
  relayUrl: string,
  payload: {
    deviceToken: string;
    platform: string;
    zabbixServer: string;
    sessionid: string;
    prefs?: PushPrefs | null;
  },
  fetchImpl: typeof fetch = relayFetch(),
): Promise<boolean> {
  try {
    const res = await fetchImpl(`${relayUrl}/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Tell the relay to forget this device. Called on sign-out so a phone that has
 * left an account stops receiving that account's pages. Failures are ignored:
 * the relay drops unknown tokens by itself when a push bounces, and a sign-out
 * must never be blocked by an unreachable relay.
 */
export async function unregisterDevice(
  relayUrl: string,
  token: string,
  fetchImpl: typeof fetch = relayFetch(),
): Promise<boolean> {
  if (!relayUrl || !token) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UNREGISTER_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${relayUrl}/devices/${encodeURIComponent(token)}`, {
      method: 'DELETE',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** What the relay answers to POST /devices/:token/test. */
export interface TestPushResult {
  /** 1 when the provider accepted the push, else 0. */
  sent: number;
  /** True when the phone's own severity switch stopped it on the relay. */
  suppressed: boolean;
}

/** How long the relay gets to send the test before the button gives up on it. */
export const TEST_PUSH_TIMEOUT_MS = 10_000;

/**
 * Ask the relay to send a test push to THIS device. The app never holds the
 * webhook secret, so it cannot call /notify; the relay instead accepts the
 * device's own token as proof - the same trust DELETE /devices/:token relies
 * on - and pushes only to that token. The test takes the real path on the
 * relay (this device's own switches, then APNs), so a suppressed result is a
 * truthful preview too. Null means the relay could not be reached or refused.
 */
export async function requestTestPush(
  relayUrl: string,
  token: string,
  severity: Severity,
  fetchImpl: typeof fetch = relayFetch(),
): Promise<TestPushResult | null> {
  if (!relayUrl || !token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_PUSH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${relayUrl}/devices/${encodeURIComponent(token)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ severity }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    const r = asRecord(json);
    if (typeof r.sent !== 'number' || typeof r.suppressed !== 'boolean') return null;
    return { sent: r.sent, suppressed: r.suppressed };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Severity to iOS interruption level, mirroring interruptionLevel() in
 * services/push-relay/src/severity.ts for the levels the app can actually set.
 * `critical` is the relay's alone: see the note in presentLocally.
 */
function interruptionFor(severity: Severity | null): 'timeSensitive' | 'active' {
  return severity === 5 || severity === 4 ? 'timeSensitive' : 'active';
}

/**
 * Raise the OS notification for a silent push, if the device's own filtering
 * allows it. No extra permission prompt: the push permission granted above is
 * the same user-facing notification permission on both platforms.
 */
export async function presentLocally(n: PushIncoming, h: PushHandlers): Promise<boolean> {
  try {
    const alert = h.alertFor(n);
    if (!alert) return false;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: localNotificationId(n.eventid),
          title: alert.title || n.title || 'Allclear',
          body: alert.body || n.body || '',
          channelId: channelFor(n.severity),
          // Without these two the OS draws a silent, unprioritised banner:
          // the plugin only sets a sound for a non-empty string, and an unset
          // interruption level defaults to `active`, so severity would have no
          // effect at all. `critical` is deliberately not used here - the
          // plugin can set the level but cannot build the full-volume critical
          // sound, so a critical page has to come from the relay as a visible
          // push. This path is live on Android; iOS never reaches it, because
          // @capacitor/push-notifications cannot receive a silent push.
          sound: 'default',
          interruptionLevel: interruptionFor(n.severity),
          extra: { eventid: n.eventid, ...(n.test ? { test: true } : {}) },
        },
      ],
    });
    return true;
  } catch {
    // plugin missing or permission revoked: nothing to show, nothing to break
    return false;
  }
}

/**
 * The key `AppDelegate.LaunchNotificationCatcher` writes a launch tap under.
 *
 * Native writes `CapacitorStorage.pendingLaunchEventId` straight to
 * UserDefaults; `@capacitor/preferences` adds that same `CapacitorStorage.`
 * prefix, so both sides mean one key. Changing it here means changing it in
 * AppDelegate.swift too, and nothing checks that they agree.
 */
export const LAUNCH_EVENT_KEY = 'pendingLaunchEventId';

/**
 * Takes the event id of the notification that launched the app, if there was one.
 *
 * iOS hands a launch tap only to a delegate that existed before launch finished,
 * which the Capacitor bridge is not on the SwiftUI boot path - so the tap never
 * reaches the usual `pushNotificationActionPerformed` listener and is read from
 * here instead. Returns null everywhere else, including Android and the web,
 * where the key is simply never written.
 *
 * Reading consumes it. A deep link is a one-shot: leaving the value behind would
 * re-open the same alert on the next launch.
 */
export async function consumeLaunchEventId(
  kv: KeyValueStore = preferencesStore,
): Promise<string | null> {
  let value: string | null = null;
  try {
    value = await kv.get(LAUNCH_EVENT_KEY);
  } catch {
    return null;
  }
  try {
    await kv.remove(LAUNCH_EVENT_KEY);
  } catch {
    // Consuming it matters more than clearing it; a stale key is cleared again
    // by the native side on the next launch.
  }
  return value !== null && value !== '' ? value : null;
}

export async function startPush(h: PushHandlers): Promise<StopPush> {
  const handles: PluginListenerHandle[] = [];
  // The last token the OS handed us, so stop() can unregister it from the relay.
  let deviceToken: string | null = null;
  const stop: StopPush = async () => {
    for (const handle of handles.splice(0)) {
      try {
        await handle.remove();
      } catch {
        // already removed
      }
    }
    const token = deviceToken;
    deviceToken = null;
    h.onToken?.(null);
    if (h.relayUrl && token) await unregisterDevice(h.relayUrl, token, h.fetchImpl);
  };

  try {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('PushNotifications'))
      return stop;

    handles.push(
      await PushNotifications.addListener('registration', (token) => {
        const s = h.session();
        if (!token.value) return;
        deviceToken = token.value;
        h.onToken?.(token.value);
        if (!h.relayUrl || !s) return;
        void registerDevice(
          h.relayUrl,
          {
            deviceToken: token.value,
            platform: Capacitor.getPlatform(),
            zabbixServer: s.server,
            sessionid: s.sessionid,
            prefs: h.prefs?.() ?? null,
          },
          h.fetchImpl,
        );
      }),
    );
    handles.push(
      await PushNotifications.addListener('registrationError', () => {
        /* no token, no push - the app still polls */
      }),
    );
    // Both platforms deliver a data-only push here whether the app is in the
    // foreground or woken in the background (FCM data message / APNs
    // content-available), so this one listener is the whole receiving side.
    handles.push(
      await PushNotifications.addListener('pushNotificationReceived', (n) => {
        try {
          const incoming = parsePush(n);
          // The OS drew nothing for a silent push, so the device-side filter
          // decides here whether anything is shown at all.
          if (isSilentPush(n)) void presentLocally(incoming, h);
          h.onReceived(incoming);
        } catch {
          /* never let a handler crash the listener */
        }
      }),
    );
    handles.push(
      await PushNotifications.addListener(
        'pushNotificationActionPerformed',
        (a: ActionPerformed) => {
          try {
            const incoming = parsePush(a.notification);
            if (incoming.test) h.onOpenTest?.();
            else if (incoming.eventid) h.onOpen(incoming.eventid);
          } catch {
            /* ignore */
          }
        },
      ),
    );
    // A tap on a notification we raised ourselves lands in the same place.
    try {
      handles.push(
        await LocalNotifications.addListener(
          'localNotificationActionPerformed',
          (a: LocalActionPerformed) => {
            try {
              const extra = asRecord(a.notification.extra as unknown);
              if (extra.test === true) h.onOpenTest?.();
              else {
                const eventid = str(extra.eventid);
                if (eventid) h.onOpen(eventid);
              }
            } catch {
              /* ignore */
            }
          },
        ),
      );
    } catch {
      // no local-notifications plugin: push still works, minus device-side filtering
    }

    // The tap that launched the app, which the listeners above cannot receive
    // because iOS never delivered it to Capacitor. Done after they are attached
    // so a running app's taps keep taking the normal path, and before the
    // permission dance so the deep link is not held up by it.
    const launched = await consumeLaunchEventId();
    if (launched !== null) h.onOpen(launched);

    await createAndroidChannels();
    // iOS asks for notification authorization in AppDelegate instead, because
    // it has to include `.criticalAlert` and this plugin cannot. By the time
    // this runs on iOS the answer is already settled, so the request below is a
    // no-op there and does the real work everywhere else.
    let status = await PushNotifications.checkPermissions();
    if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
      status = await PushNotifications.requestPermissions();
    }
    if (status.receive === 'granted') await PushNotifications.register();
  } catch {
    // Plugin unavailable or permission flow failed: keep whatever listeners were attached.
  }
  return stop;
}
