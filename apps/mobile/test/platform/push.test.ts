/**
 * Push registration and unregistration against a mocked Capacitor. The plugin
 * listeners are captured so the test can play the OS handing over a token, then
 * assert what reaches the relay - and, for a silent push, what the app raises
 * itself through the local-notifications plugin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The relay's own encoder, imported straight from the service so the round-trip
// test below cannot drift from what the relay actually sends.
import { notificationData } from '../../../../services/push-relay/src/senders/types.js';

type Listener = (payload: unknown) => void;

interface ScheduledNotification {
  id: number;
  title: string;
  body: string;
  channelId?: string;
  extra?: unknown;
}

const listeners = new Map<string, Listener>();
const capacitor = { native: true, plugin: true, platform: 'ios' };
const permissions = { receive: 'granted' as 'granted' | 'denied' | 'prompt' };
const registerCalls: string[] = [];
const channels: string[] = [];
const scheduled: ScheduledNotification[] = [];

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => capacitor.native,
    isPluginAvailable: () => capacitor.plugin,
    getPlatform: () => capacitor.platform,
  },
  // platform/http reaches for this; the store tests below never post natively.
  CapacitorHttp: { post: async () => ({ status: 200, data: {} }) },
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    addListener: async (event: string, cb: Listener) => {
      listeners.set(event, cb);
      return { remove: async () => listeners.delete(event) };
    },
    checkPermissions: async () => ({ receive: permissions.receive }),
    requestPermissions: async () => ({ receive: permissions.receive }),
    register: async () => {
      registerCalls.push('register');
    },
    createChannel: async (channel: { id: string }) => {
      channels.push(channel.id);
    },
  },
}));

/**
 * The launch-tap hand-off from AppDelegate arrives through Preferences, so the
 * store is mocked here and `prefsStore` is the native side writing into it.
 */
const prefsStore = new Map<string, string>();

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: prefsStore.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => {
      prefsStore.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      prefsStore.delete(key);
    },
  },
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    addListener: async (event: string, cb: Listener) => {
      listeners.set(event, cb);
      return { remove: async () => listeners.delete(event) };
    },
    schedule: async (options: { notifications: ScheduledNotification[] }) => {
      scheduled.push(...options.notifications);
      return { notifications: options.notifications };
    },
  },
}));

const {
  PUSH_CHANNELS,
  UNREGISTER_TIMEOUT_MS,
  LAUNCH_EVENT_KEY,
  consumeLaunchEventId,
  isSilentPush,
  parsePush,
  startPush,
  requestTestPush,
  unregisterDevice,
} = await import('@/platform/push');
const { createAppStore } = await import('@/store/createStore');
type AppStoreApi = import('@/store/createStore').AppStoreApi;
const { fakeClient } = await import('../store/fakeClient');
const { testDeps } = await import('../store/testDeps');

const RELAY = 'https://push.example.com';
const TOKEN = 'apns-token-for-ada';

/** Let the fire-and-forget local-notification schedule settle. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  prefsStore.clear();
  listeners.clear();
  registerCalls.length = 0;
  channels.length = 0;
  scheduled.length = 0;
  capacitor.native = true;
  capacitor.plugin = true;
  capacitor.platform = 'ios';
  permissions.receive = 'granted';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('unregisterDevice', () => {
  it('sends DELETE /devices/<encoded token> and reports success', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const ok = await unregisterDevice(
      RELAY,
      'token/with spaces',
      fetchImpl as unknown as typeof fetch,
    );

    expect(ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${RELAY}/devices/${encodeURIComponent('token/with spaces')}`);
    expect(init.method).toBe('DELETE');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('swallows a failing or unreachable relay', async () => {
    const rejecting = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(
      unregisterDevice(RELAY, TOKEN, rejecting as unknown as typeof fetch),
    ).resolves.toBe(false);

    const refusing = vi.fn(async () => new Response(null, { status: 500 }));
    await expect(unregisterDevice(RELAY, TOKEN, refusing as unknown as typeof fetch)).resolves.toBe(
      false,
    );
  });

  it('does nothing without a relay or a token', async () => {
    const fetchImpl = vi.fn();
    expect(await unregisterDevice('', TOKEN, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(await unregisterDevice(RELAY, '', fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('gives up after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const pending = unregisterDevice(RELAY, TOKEN, fetchImpl as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(UNREGISTER_TIMEOUT_MS);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('startPush', () => {
  const handlers = (fetchImpl: typeof fetch) => ({
    relayUrl: RELAY,
    session: () => ({ server: 'https://zabbix.example.com', sessionid: 'sess-1' }),
    onReceived: vi.fn(),
    alertFor: vi.fn(() => ({ title: 'Disaster — KXYZ', body: 'kxyz-tx-01: Forward power low' })),
    onOpen: vi.fn(),
    fetchImpl,
  });

  it('registers the token with the relay and unregisters it again on stop', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const stop = await startPush(handlers(fetchImpl as unknown as typeof fetch));
    expect(registerCalls).toEqual(['register']);

    listeners.get('registration')?.({ value: TOKEN });
    await Promise.resolve();
    const post = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(post[0]).toBe(`${RELAY}/devices`);
    expect(post[1].method).toBe('POST');

    await stop();
    const del = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(del[0]).toBe(`${RELAY}/devices/${encodeURIComponent(TOKEN)}`);
    expect(del[1].method).toBe('DELETE');
    // The listeners are gone with it.
    expect(listeners.size).toBe(0);
  });

  it('unregisters only once, and not at all when no token ever arrived', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const stop = await startPush(handlers(fetchImpl as unknown as typeof fetch));
    listeners.get('registration')?.({ value: TOKEN });
    await stop();
    await stop();
    const deletes = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).filter(
      (c) => c[1].method === 'DELETE',
    );
    expect(deletes).toHaveLength(1);

    const second = vi.fn(async () => new Response('{}', { status: 200 }));
    const stopAgain = await startPush(handlers(second as unknown as typeof fetch));
    await stopAgain();
    expect(second).not.toHaveBeenCalled();
  });

  it('is a no-op on the web', async () => {
    capacitor.native = false;
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const stop = await startPush(handlers(fetchImpl as unknown as typeof fetch));
    await stop();
    expect(listeners.size).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('creates the three Android channels the relay targets, and only on android', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    capacitor.platform = 'android';
    await (
      await startPush(handlers(fetchImpl as unknown as typeof fetch))
    )();
    expect(channels).toEqual(['allclear-disaster', 'allclear-high', 'allclear-default']);
    expect(PUSH_CHANNELS.map((c) => c.importance)).toEqual([5, 4, 3]);

    channels.length = 0;
    capacitor.platform = 'ios';
    await (
      await startPush(handlers(fetchImpl as unknown as typeof fetch))
    )();
    expect(channels).toEqual([]);

    capacitor.platform = 'web';
    await (
      await startPush(handlers(fetchImpl as unknown as typeof fetch))
    )();
    expect(channels).toEqual([]);
  });

  it('raises a local notification for a silent push, with the text the device filter allows', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const h = handlers(fetchImpl as unknown as typeof fetch);
    await startPush(h);

    listeners.get('pushNotificationReceived')?.({
      data: { eventid: '42', severity: '5', hostname: 'kxyz-tx-01' },
    });
    await settle();

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({
      title: 'Disaster — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
      channelId: 'allclear-disaster',
      extra: { eventid: '42' },
    });
    // The in-app banner still gets its turn.
    expect(h.onReceived).toHaveBeenCalledTimes(1);
  });

  it('stays silent when a severity switch filters the push out', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const h = { ...handlers(fetchImpl as unknown as typeof fetch), alertFor: vi.fn(() => null) };
    await startPush(h);

    listeners.get('pushNotificationReceived')?.({ data: { eventid: '42', severity: '3' } });
    await settle();

    expect(h.alertFor).toHaveBeenCalledTimes(1);
    expect(scheduled).toEqual([]);
    expect(h.onReceived).toHaveBeenCalledTimes(1);
  });

  it('leaves a payload the OS already drew alone, so the banner is never doubled', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const h = handlers(fetchImpl as unknown as typeof fetch);
    await startPush(h);

    const visible = {
      id: '42',
      title: 'Disaster',
      body: 'Forward power low',
      data: { eventid: '42', severity: '5' },
    };
    expect(isSilentPush(visible)).toBe(false);
    listeners.get('pushNotificationReceived')?.(visible);
    await settle();

    expect(scheduled).toEqual([]);
    expect(h.alertFor).not.toHaveBeenCalled();
    expect(h.onReceived).toHaveBeenCalledTimes(1);
  });

  it('routes a tap on a locally raised notification to the same place as a push tap', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const h = handlers(fetchImpl as unknown as typeof fetch);
    await startPush(h);

    listeners.get('localNotificationActionPerformed')?.({
      actionId: 'tap',
      notification: { id: 43, title: 't', body: 'b', extra: { eventid: '42' } },
    });
    expect(h.onOpen).toHaveBeenCalledWith('42');

    // A notification without an eventid must not navigate anywhere.
    h.onOpen.mockClear();
    listeners.get('localNotificationActionPerformed')?.({
      actionId: 'tap',
      notification: { id: 44, title: 't', body: 'b' },
    });
    expect(h.onOpen).not.toHaveBeenCalled();
  });
});

/**
 * The receiving side, wired the way the app wires it: the real store hands
 * platform/push its own `alertFor` (data/notifyFilter - the per-severity
 * switches) and its own `onOpen`, so a payload from the relay travels
 * through exactly the code a device runs. The relay sends a silent push and
 * carries the alert text in `data.subject` / `data.message`
 * (services/push-relay/src/senders/types.ts), so the app is the only thing that
 * can decide whether anything reaches the lock screen.
 */
describe('startPush - a relay payload through the real store', () => {
  let store: AppStoreApi;

  /** Drain every pending microtask, including the store's fire-and-forget startPush. */
  const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  /** A silent push exactly as the relay builds it: no title/body, text in data. */
  const relayPush = (severity: string, over: Record<string, unknown> = {}) => ({
    data: {
      eventid: '100042',
      hostname: 'kxyz-tx-01',
      severity,
      status: 'PROBLEM',
      subject: 'Forward power low',
      message: 'kxyz-tx-01: Forward power low (142 W)',
      ...over,
    },
  });

  const signIn = async (): Promise<void> => {
    const client = fakeClient();
    const deps = testDeps(client, { startPush });
    deps.native.value = true;
    store = createAppStore(deps);
    await store.getState().boot();
    store.getState().setLoginField('server', 'https://zabbix.example.com');
    store.getState().setLoginField('username', 'ada');
    store.getState().setLoginField('password', 'secret');
    await store.getState().signIn();
    await drain();
    expect(store.getState().auth).toBe('app');
    // the real listeners are attached, on the real channels
    expect(listeners.has('pushNotificationReceived')).toBe(true);
    expect(channels).toEqual(['allclear-disaster', 'allclear-high', 'allclear-default']);
  };

  beforeEach(() => {
    capacitor.platform = 'android';
  });

  afterEach(async () => {
    await store.getState().signOut();
  });

  it('a Disaster payload notifies on the Disaster channel', async () => {
    await signIn();

    listeners.get('pushNotificationReceived')?.(relayPush('5'));
    await drain();

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({
      title: 'Disaster \u2014 KXYZ',
      body: 'kxyz-tx-01: Forward power low',
      channelId: 'allclear-disaster',
      extra: { eventid: '100042' },
    });
    // the in-app banner is the same decision
    expect(store.getState().ui.banner).toMatchObject({ eventid: '100042', severity: 5 });
  });

  it('a Warning payload stays silent while the Warning switch is off', async () => {
    await signIn();
    // Warning is off by default.
    expect(store.getState().prefs.notif.warning).toBe(false);

    listeners.get('pushNotificationReceived')?.(relayPush('2'));
    await drain();

    expect(scheduled).toEqual([]);
    expect(store.getState().ui.banner).toBeNull();

    // switch it on and the very same payload does reach the lock screen
    store.getState().toggleNotif('warning');
    listeners.get('pushNotificationReceived')?.(relayPush('2'));
    await drain();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({
      title: 'Warning \u2014 KXYZ',
      channelId: 'allclear-default',
    });
  });

  it('a High payload notifies on the High channel, and its own switch silences it', async () => {
    await signIn();
    listeners.get('pushNotificationReceived')?.(relayPush('4'));
    await drain();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ title: 'High \u2014 KXYZ', channelId: 'allclear-high' });

    // Off means off at any hour; there is no quiet window to wait out.
    store.getState().toggleNotif('high');
    listeners.get('pushNotificationReceived')?.(relayPush('4'));
    await drain();
    expect(scheduled).toHaveLength(1);
  });

  it('tapping the notification opens the problem on the Problems tab', async () => {
    await signIn();
    // somewhere else entirely when the push lands
    store.getState().setTab('hosts');
    store.getState().openHost('h1');

    // the OS hands back the payload it delivered
    listeners.get('pushNotificationActionPerformed')?.({
      actionId: 'tap',
      notification: relayPush('5'),
    });
    await drain();

    expect(store.getState().tab).toBe('problems');
    expect(store.getState().stack).toEqual([{ type: 'problem', id: '100042' }]);
  });

  it('tapping a notification the app raised itself lands in the same place', async () => {
    await signIn();
    listeners.get('pushNotificationReceived')?.(relayPush('5'));
    await drain();
    const raised = scheduled[0];
    expect(raised).toBeTruthy();

    store.getState().setTab('settings');
    listeners.get('localNotificationActionPerformed')?.({
      actionId: 'tap',
      notification: raised,
    });
    await drain();

    expect(store.getState().tab).toBe('problems');
    expect(store.getState().stack).toEqual([{ type: 'problem', id: '100042' }]);
  });
});

describe('parsePush', () => {
  it('reads the alert text out of the data payload of a silent push', () => {
    const incoming = parsePush({
      id: '1',
      data: {
        eventid: '100042',
        severity: '5',
        status: 'PROBLEM',
        hostname: 'kxyz-tx-01',
        boardHint: 'KXYZ',
        subject: 'Forward power low',
        message: 'kxyz-tx-01: Forward power low (142 W)',
      },
    });
    expect(incoming).toEqual({
      eventid: '100042',
      severity: 5,
      status: 'PROBLEM',
      title: 'Forward power low',
      body: 'kxyz-tx-01: Forward power low (142 W)',
      hostname: 'kxyz-tx-01',
      boardHint: 'KXYZ',
    });
  });

  it('prefers the alert the OS already drew, and treats a blank one as absent', () => {
    const visible = parsePush({
      id: '1',
      title: 'Disaster',
      body: 'Forward power low',
      data: { eventid: '7', severity: '5', subject: 'ignored', message: 'ignored' },
    });
    expect(visible).toMatchObject({ title: 'Disaster', body: 'Forward power low' });

    // an empty title is not a title: the data payload still answers
    const blank = parsePush({
      id: '1',
      title: '',
      body: '',
      data: { eventid: '7', severity: '5', subject: 'Forward power low', message: 'on air' },
    });
    expect(blank).toMatchObject({ title: 'Forward power low', body: 'on air' });
    expect(isSilentPush({ id: '1', title: '', body: '', data: {} })).toBe(true);
  });

  it('survives a payload with nothing in it', () => {
    expect(parsePush({ id: '1', data: {} })).toEqual({
      eventid: null,
      severity: null,
      status: null,
      title: '',
      body: '',
      hostname: null,
      boardHint: null,
    });
  });

  it('reads the event status, and leaves an unknown one null', () => {
    const read = (status: unknown): unknown => parsePush({ id: '1', data: { status } }).status;
    expect(read('RESOLVED')).toBe('RESOLVED');
    expect(read('resolved')).toBe('RESOLVED');
    expect(read('UPDATE')).toBe('UPDATE');
    expect(read('PROBLEM')).toBe('PROBLEM');
    // The relay writes the word, never Zabbix's {EVENT.VALUE}; anything else is
    // treated as a problem rather than mistaken for a recovery.
    expect(read('0')).toBeNull();
    expect(read(undefined)).toBeNull();
  });
});

/**
 * The relay and the app are separate packages that agree on one `data`
 * dictionary. This drives the relay's own notificationData() into the app's own
 * parsePush(), so renaming a key on either side fails here instead of silently
 * producing pushes the app cannot read.
 */
describe('relay payload round trip', () => {
  const relayNotification = {
    title: 'Forward power low',
    body: 'kxyz-tx-01: Forward power low (142 W)',
    eventid: '100042',
    hostname: 'kxyz-tx-01',
    severity: 5,
    status: 'PROBLEM',
    boardHint: 'KXYZ',
  } as const;

  it('parses a silent push built by the relay', () => {
    const data = notificationData(relayNotification, { includeAlertText: true });
    // A silent push carries no title/body - the OS drew nothing.
    expect(parsePush({ id: '1', data })).toEqual({
      eventid: '100042',
      severity: 5,
      status: 'PROBLEM',
      title: 'Forward power low',
      body: 'kxyz-tx-01: Forward power low (142 W)',
      hostname: 'kxyz-tx-01',
      boardHint: 'KXYZ',
    });
  });

  it('parses a visible push, whose data carries no alert text', () => {
    const data = notificationData({ ...relayNotification, status: 'RESOLVED' });
    expect(data).not.toHaveProperty('subject');
    expect(data).not.toHaveProperty('message');
    expect(
      parsePush({
        id: '1',
        title: relayNotification.title,
        body: relayNotification.body,
        data,
      }),
    ).toEqual({
      eventid: '100042',
      severity: 5,
      status: 'RESOLVED',
      title: 'Forward power low',
      body: 'kxyz-tx-01: Forward power low (142 W)',
      hostname: 'kxyz-tx-01',
      boardHint: 'KXYZ',
    });
  });

  it('every key the relay writes is one the app reads', () => {
    const data = notificationData(relayNotification, { includeAlertText: true });
    expect(Object.keys(data).sort()).toEqual([
      'boardHint',
      'eventid',
      'hostname',
      'message',
      'severity',
      'status',
      'subject',
    ]);
  });
});

describe('requestTestPush', () => {
  it('POSTs the severity to /devices/<encoded token>/test and returns the relay answer', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ sent: 1, suppressed: false }), { status: 200 }),
    );
    const r = await requestTestPush(
      RELAY,
      'token/with spaces',
      4,
      fetchImpl as unknown as typeof fetch,
    );
    expect(r).toEqual({ sent: 1, suppressed: false });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${RELAY}/devices/${encodeURIComponent('token/with spaces')}/test`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ severity: 4 });
  });

  it('passes a relay-side suppression through unchanged', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ sent: 0, suppressed: true }), { status: 200 }),
    );
    expect(await requestTestPush(RELAY, TOKEN, 2, fetchImpl as unknown as typeof fetch)).toEqual({
      sent: 0,
      suppressed: true,
    });
  });

  it('answers null for a refusal, a malformed body, an unreachable relay, or missing inputs', async () => {
    const refusing = vi.fn(async () => new Response('{"error":"unknown_device"}', { status: 404 }));
    expect(await requestTestPush(RELAY, TOKEN, 5, refusing as unknown as typeof fetch)).toBeNull();
    const garbage = vi.fn(async () => new Response('{"nope":true}', { status: 200 }));
    expect(await requestTestPush(RELAY, TOKEN, 5, garbage as unknown as typeof fetch)).toBeNull();
    const rejecting = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await requestTestPush(RELAY, TOKEN, 5, rejecting as unknown as typeof fetch)).toBeNull();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(await requestTestPush('', TOKEN, 5, fetchImpl as unknown as typeof fetch)).toBeNull();
    expect(await requestTestPush(RELAY, '', 5, fetchImpl as unknown as typeof fetch)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('parsePush - test pushes', () => {
  it('marks a payload the relay flagged as a test, and only then', () => {
    const flagged = parsePush({ id: '1', data: { eventid: 'test-9', severity: '4', test: '1' } });
    expect(flagged.test).toBe(true);
    const plain = parsePush({ id: '2', data: { eventid: '100042', severity: '4' } });
    expect(plain.test).toBeUndefined();
    // Anything but the exact "1" the relay writes is not a test.
    expect(parsePush({ id: '3', data: { eventid: 'x', test: 'true' } }).test).toBeUndefined();
  });
});

/**
 * A tap that launches a terminated app never reaches the Capacitor listener,
 * because iOS requires a notification delegate assigned before launch finishes
 * and the SwiftUI boot path has none. AppDelegate catches it and leaves the
 * event id in Preferences; these cover the reading half of that hand-off.
 */
describe('consumeLaunchEventId', () => {
  it('returns the event id the launch tap left behind', async () => {
    const { memoryStore } = await import('@/platform/storage');
    const kv = memoryStore({ [LAUNCH_EVENT_KEY]: '41287' });

    await expect(consumeLaunchEventId(kv)).resolves.toBe('41287');
  });

  it('consumes it, so the same alert does not reopen on the next launch', async () => {
    const { memoryStore } = await import('@/platform/storage');
    const kv = memoryStore({ [LAUNCH_EVENT_KEY]: '41287' });

    await consumeLaunchEventId(kv);

    await expect(consumeLaunchEventId(kv)).resolves.toBeNull();
    expect(kv.dump()).not.toHaveProperty(LAUNCH_EVENT_KEY);
  });

  it('returns null when the app was opened without a tap', async () => {
    const { memoryStore } = await import('@/platform/storage');

    await expect(consumeLaunchEventId(memoryStore())).resolves.toBeNull();
  });

  it('treats an empty value as no deep link rather than event id ""', async () => {
    const { memoryStore } = await import('@/platform/storage');

    await expect(consumeLaunchEventId(memoryStore({ [LAUNCH_EVENT_KEY]: '' }))).resolves.toBeNull();
  });

  it('survives a storage that throws, since a lost deep link must not break push', async () => {
    const broken = {
      get: async () => {
        throw new Error('no preferences');
      },
      set: async () => undefined,
      remove: async () => undefined,
    };

    await expect(consumeLaunchEventId(broken)).resolves.toBeNull();
  });
});

describe('startPush - the tap that launched the app', () => {
  it('opens the event AppDelegate caught, which no listener could receive', async () => {
    const opened: string[] = [];
    prefsStore.set(`${LAUNCH_EVENT_KEY}`, '41287');

    const stop = await startPush({
      relayUrl: RELAY,
      session: () => null,
      onReceived: () => {},
      alertFor: () => null,
      onOpen: (eventid) => opened.push(eventid),
    });

    expect(opened).toEqual(['41287']);
    await stop();
  });

  it('opens nothing on an ordinary launch', async () => {
    const opened: string[] = [];

    const stop = await startPush({
      relayUrl: RELAY,
      session: () => null,
      onReceived: () => {},
      alertFor: () => null,
      onOpen: (eventid) => opened.push(eventid),
    });

    expect(opened).toEqual([]);
    await stop();
  });
});
