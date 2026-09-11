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
import { NOW } from './fakeClient';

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
 * Quiet hours and the per-severity switches are enforced on the device, so the
 * same rule has to gate the OS notification (platform/push asks alertFor before
 * it raises one) and the in-app banner. These cover the store's half of that.
 */
describe('device-side notification filtering', () => {
  /** A quiet window that certainly contains - or certainly excludes - the fake clock. */
  const hh = (h: number): string => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
  const localHour = new Date(NOW * 1000).getHours();
  const quietNow = { start: hh(localHour), end: hh(localHour + 2) };
  const quietLater = { start: hh(localHour + 1), end: hh(localHour + 2) };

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
    store.getState().setPrefs({ quietHours: quietLater });

    expect(handlers?.alertFor(push(3))).toEqual({
      title: 'Average — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
    handlers?.onReceived(push(3));
    expect(store.getState().ui.banner).toMatchObject({ severity: 3, title: 'Average — KXYZ' });
  });

  it('stays silent for a severity whose switch is off', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietLater });
    expect(store.getState().prefs.notif.warning).toBe(false);

    expect(handlers?.alertFor(push(2))).toBeNull();
    handlers?.onReceived(push(2));
    expect(store.getState().ui.banner).toBeNull();
  });

  it('honours quiet hours, and lets Disaster ring through them', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietNow });

    expect(handlers?.alertFor(push(4))).toBeNull();
    expect(handlers?.alertFor(push(3))).toBeNull();
    expect(handlers?.alertFor(push(5))).toEqual({
      title: 'Disaster — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
  });

  it('passes a payload with no severity through rather than swallowing it', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietNow });

    expect(handlers?.alertFor(push(null))).toEqual({
      title: 'Forward power low',
      body: 'Forward power low',
    });
    expect(handlers?.alertFor(push(null, { title: '', body: '' }))).toBeNull();
  });

  it('says "Resolved" for a recovery instead of naming the severity again', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietLater });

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

  it('never lets a recovery ring through quiet hours, Disaster included', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietNow });

    // the problem itself still breaks through …
    expect(handlers?.alertFor(push(5))).not.toBeNull();
    // … its recovery does not.
    expect(handlers?.alertFor(push(5, { status: 'RESOLVED' }))).toBeNull();
  });

  it('falls back to the relay board hint when the host is not known yet', async () => {
    await signIn();
    store.getState().setPrefs({ quietHours: quietLater });

    expect(handlers?.alertFor(push(5, { hostname: 'not-polled-yet', boardHint: 'KQRS' }))).toEqual({
      title: 'Disaster — KQRS',
      body: 'not-polled-yet: Forward power low',
    });
  });
});
