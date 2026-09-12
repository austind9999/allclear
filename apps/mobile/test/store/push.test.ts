/**
 * The store's half of push: it starts the platform listener after sign-in,
 * stops it (which unregisters the device from the relay) on every path out of a
 * session, and routes a notification tap to the Problems tab.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZabbixApiError } from '@allclear/zabbix-client';
import type { PushHandlers, StopPush } from '@/platform/push';
import { createAppStore } from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { fakeClient } from './fakeClient';
import type { FakeClient } from './fakeClient';
import { flush, testDeps } from './testDeps';
import type { TestDeps } from './testDeps';

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model')>();
  const { modelOverrides } = await import('./modelMock');
  return { ...actual, ...modelOverrides };
});

let store: AppStoreApi;
let client: FakeClient;
let deps: TestDeps;
let handlers: PushHandlers | null;
let stopPush: ReturnType<typeof vi.fn<StopPush>>;
let startPush: ReturnType<typeof vi.fn<(h: PushHandlers) => Promise<StopPush>>>;

async function signIn(): Promise<void> {
  await store.getState().boot();
  store.getState().setLoginField('server', 'https://zabbix.example.com');
  store.getState().setLoginField('username', 'ada');
  store.getState().setLoginField('password', 'secret');
  await store.getState().signIn();
  await flush();
}

beforeEach(() => {
  handlers = null;
  stopPush = vi.fn<StopPush>(async () => undefined);
  startPush = vi.fn(async (h: PushHandlers) => {
    handlers = h;
    return stopPush;
  });
  client = fakeClient();
  deps = testDeps(client, { startPush });
  deps.native.value = true;
  store = createAppStore(deps);
});

describe('push hand-off', () => {
  it('starts push after sign-in and unregisters the device on sign-out', async () => {
    await signIn();
    expect(store.getState().auth).toBe('app');
    expect(startPush).toHaveBeenCalledTimes(1);
    expect(handlers?.session()).toEqual({
      server: 'https://zabbix.example.com',
      sessionid: 'sess-1',
    });
    expect(stopPush).not.toHaveBeenCalled();

    await store.getState().signOut();
    // The stop handle is what tells the relay to forget this device.
    expect(stopPush).toHaveBeenCalledTimes(1);
    expect(store.getState().session).toBeNull();
  });

  it('unregisters when the account is switched', async () => {
    await signIn();
    store.getState().switchAccount();
    await flush();
    expect(stopPush).toHaveBeenCalledTimes(1);
    expect(store.getState().auth).toBe('signin');
  });

  it('unregisters when the session expires under a poll', async () => {
    await signIn();
    client.getProblems.mockRejectedValueOnce(
      new ZabbixApiError('problem.get', { code: -32602, message: 'Not authorised.' }),
    );
    await store.getState().refresh();
    await flush();
    expect(store.getState().auth).toBe('signin');
    expect(stopPush).toHaveBeenCalledTimes(1);
  });

  it('never starts push on the web', async () => {
    deps.native.value = false;
    await signIn();
    expect(startPush).not.toHaveBeenCalled();
  });

  it('opens a tapped notification on the Problems tab and refreshes so the row exists', async () => {
    await signIn();
    // Somewhere else entirely, with a sheet and a half-typed message open.
    store.getState().setTab('hosts');
    store.getState().openHost('h1');
    store.getState().openSheet({ type: 'maintenance', hostid: 'h1' });
    store.getState().setMessageDraft('half typed');
    store.getState().showBanner({
      eventid: 'e3',
      title: 'Average — UPS',
      body: 'ups-studio-a: On battery',
      severity: 3,
    });

    const before = client.getProblems.mock.calls.length;
    handlers?.onOpen('e1');
    await flush();

    expect(store.getState().tab).toBe('problems');
    expect(store.getState().stack).toEqual([{ type: 'problem', id: 'e1' }]);
    expect(store.getState().ui.sheet).toBeNull();
    expect(store.getState().ui.banner).toBeNull();
    expect(store.getState().ui.messageDraft).toBe('');
    expect(client.getProblems.mock.calls.length).toBeGreaterThan(before);
    expect(store.getState().problems.find((p) => p.eventid === 'e1')).toBeDefined();
  });

  it('a tap with no eventid still lands on the Problems tab', async () => {
    await signIn();
    store.getState().setTab('settings');
    handlers?.onOpen('');
    await flush();
    expect(store.getState().tab).toBe('problems');
    expect(store.getState().stack).toEqual([]);
  });
});

/**
 * The per-severity switches are enforced on the device, so the same rule has
 * to gate the OS notification (platform/push asks alertFor before it raises
 * one) and the in-app banner. These cover the store's half of that. There is
 * no time window to test: silencing by time of day is the phone's Focus mode.
 */
describe('device-side notification filtering', () => {
  const push = (severity: number | null, over: Record<string, unknown> = {}) => ({
    eventid: 'e9',
    severity: severity as never,
    status: 'PROBLEM' as const,
    title: 'Forward power low',
    body: '',
    hostname: 'kxyz-tx-01',
    boardHint: null,
    ...over,
  });

  it('gives platform/push the banner text when the preferences allow it', async () => {
    await signIn();

    expect(handlers?.alertFor(push(3))).toEqual({
      title: 'Average — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
    handlers?.onReceived(push(3));
    expect(store.getState().ui.banner).toMatchObject({ severity: 3, title: 'Average — KXYZ' });
  });

  it('stays silent for a severity whose switch is off', async () => {
    await signIn();
    expect(store.getState().prefs.notif.warning).toBe(false);

    expect(handlers?.alertFor(push(2))).toBeNull();
    handlers?.onReceived(push(2));
    expect(store.getState().ui.banner).toBeNull();
  });

  it('notifies for every switched-on severity, whatever the hour', async () => {
    await signIn();

    expect(handlers?.alertFor(push(4))).toMatchObject({ title: 'High — KXYZ' });
    expect(handlers?.alertFor(push(3))).toMatchObject({ title: 'Average — KXYZ' });
    expect(handlers?.alertFor(push(5))).toEqual({
      title: 'Disaster — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
  });

  it('passes a payload with no severity through rather than swallowing it', async () => {
    await signIn();

    expect(handlers?.alertFor(push(null))).toEqual({
      title: 'Forward power low',
      body: 'Forward power low',
    });
    expect(handlers?.alertFor(push(null, { title: '', body: '' }))).toBeNull();
  });

  it('says "Resolved" for a recovery instead of naming the severity again', async () => {
    await signIn();

    expect(handlers?.alertFor(push(5, { status: 'RESOLVED' }))).toEqual({
      title: 'Resolved — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
    handlers?.onReceived(push(5, { status: 'RESOLVED' }));
    expect(store.getState().ui.banner).toMatchObject({
      title: 'Resolved — KXYZ',
      resolved: true,
    });
  });

  it('a recovery follows the same switch as the problem it clears', async () => {
    await signIn();

    expect(handlers?.alertFor(push(5))).not.toBeNull();
    expect(handlers?.alertFor(push(5, { status: 'RESOLVED' }))).not.toBeNull();

    store.getState().toggleNotif('disaster');
    expect(handlers?.alertFor(push(5))).toBeNull();
    expect(handlers?.alertFor(push(5, { status: 'RESOLVED' }))).toBeNull();
  });

  it('falls back to the relay board hint when the host is not known yet', async () => {
    await signIn();

    expect(handlers?.alertFor(push(5, { hostname: 'not-polled-yet', boardHint: 'KQRS' }))).toEqual({
      title: 'Disaster — KQRS',
      body: 'not-polled-yet: Forward power low',
    });
  });
});

/**
 * The Settings button. On a phone with push running it asks the relay for a
 * REAL push to this device (POST /devices/:token/test) at the highest severity
 * that is switched on; everywhere else it falls back to the in-app banner.
 */
describe('Send a test notification', () => {
  const withRelay = async (result: { sent: number; suppressed: boolean } | null) => {
    deps.env.pushRelayUrl = 'https://relay.example';
    const requestTestPush = vi.fn(async () => result);
    deps.requestTestPush = requestTestPush;
    await signIn();
    handlers?.onToken?.('tok-1');
    return requestTestPush;
  };
  const lastToast = () => store.getState().ui.toast?.text;

  it('sends a real test push at the highest severity that is switched on', async () => {
    const requestTestPush = await withRelay({ sent: 1, suppressed: false });
    store.getState().previewNotification();
    await flush();
    // DEFAULT_PREFS has Disaster on, so that is what a real alert would ring at.
    expect(requestTestPush).toHaveBeenCalledWith('https://relay.example', 'tok-1', 5);
    expect(lastToast()).toContain('Test push sent as Disaster');
    expect(store.getState().ui.banner).toBeNull();
  });

  it('follows the switches: with Disaster and High off it tests Average', async () => {
    const requestTestPush = await withRelay({ sent: 1, suppressed: false });
    store.getState().toggleNotif('disaster');
    store.getState().toggleNotif('high');
    store.getState().previewNotification();
    await flush();
    expect(requestTestPush).toHaveBeenCalledWith('https://relay.example', 'tok-1', 3);
    expect(lastToast()).toContain('Average');
  });

  it('says so when every severity is off, and sends nothing', async () => {
    const requestTestPush = await withRelay({ sent: 1, suppressed: false });
    for (const k of ['disaster', 'high', 'average'] as const) store.getState().toggleNotif(k);
    store.getState().previewNotification();
    await flush();
    expect(requestTestPush).not.toHaveBeenCalled();
    expect(lastToast()).toContain('switched off');
  });

  it('reports a relay-side suppression truthfully instead of pretending it sent', async () => {
    await withRelay({ sent: 0, suppressed: true });
    store.getState().previewNotification();
    await flush();
    expect(lastToast()).toContain('Not sent');
  });

  it('falls back to the in-app preview when the relay cannot be reached', async () => {
    const requestTestPush = await withRelay(null);
    store.getState().previewNotification();
    await flush();
    expect(requestTestPush).toHaveBeenCalledTimes(1);
    // The fake client has active problems, so the fallback shows a banner.
    expect(store.getState().ui.banner).not.toBeNull();
  });

  it('shows the in-app preview on the web, where there is no push to test', async () => {
    const requestTestPush = vi.fn(async () => ({ sent: 1, suppressed: false }));
    deps.env.pushRelayUrl = 'https://relay.example';
    deps.requestTestPush = requestTestPush;
    deps.native.value = false;
    await signIn();
    store.getState().previewNotification();
    await flush();
    expect(requestTestPush).not.toHaveBeenCalled();
    expect(store.getState().ui.banner).not.toBeNull();
  });

  it('titles an incoming test push as a test and returns to Settings on tap', async () => {
    await withRelay({ sent: 1, suppressed: false });
    const incoming = {
      eventid: 'test-1',
      severity: 4 as const,
      status: 'PROBLEM' as const,
      title: 'Allclear test',
      body: 'Test push at High severity. Tap to return to Settings.',
      hostname: null,
      boardHint: null,
      test: true as const,
    };
    expect(handlers?.alertFor(incoming)).toEqual({
      title: 'Test push — High',
      body: 'Test push at High severity. Tap to return to Settings.',
    });
    store.getState().setTab('hosts');
    handlers?.onOpenTest?.();
    expect(store.getState().tab).toBe('settings');
    expect(store.getState().stack).toEqual([]);
  });
});
