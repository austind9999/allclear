/**
 * lookupResolved: fetching a problem that problem.get has already dropped, for
 * a deep link from a "resolved" push notification.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimelineEvent } from '@allclear/zabbix-client';
import { createAppStore } from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { fakeClient } from './fakeClient';
import { testDeps } from './testDeps';

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model')>();
  const { modelOverrides } = await import('./modelMock');
  return { ...actual, ...modelOverrides };
});

let store: AppStoreApi | null = null;

afterEach(async () => {
  if (store && store.getState().auth === 'app') await store.getState().signOut();
  store = null;
});

const RESOLVED: TimelineEvent[] = [
  {
    eventid: '900',
    clock: 1_800_000_000,
    kind: 'problem',
    severity: 5,
    name: 'EAS encoder unreachable',
    hosts: [{ hostid: '1', host: 'eas-1', name: 'EAS 1' }],
    acknowledges: [],
    problemEventid: null,
    triggerid: '2001',
  },
  {
    eventid: '901',
    clock: 1_800_001_800,
    kind: 'recovery',
    severity: 5,
    name: 'EAS encoder unreachable',
    hosts: [{ hostid: '1', host: 'eas-1', name: 'EAS 1' }],
    acknowledges: [],
    problemEventid: '900',
    triggerid: '2001',
  },
];

async function signedIn(client: ReturnType<typeof fakeClient>) {
  const deps = testDeps(client);
  const s = createAppStore(deps);
  await s.getState().boot();
  s.getState().setLoginField('server', 'https://zabbix.example.com');
  s.getState().setLoginField('username', 'ada');
  s.getState().setLoginField('password', 'secret');
  await s.getState().signIn();
  return s;
}

describe('lookupResolved', () => {
  it('fetches a resolved event and marks it ready', async () => {
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(RESOLVED);
    store = await signedIn(client);

    await store.getState().lookupResolved('900');

    expect(client.getEventsByIds).toHaveBeenCalledWith(['900']);
    const l = store.getState().resolvedLookup;
    expect(l?.eventid).toBe('900');
    expect(l?.status).toBe('ready');
    expect(l?.events).toHaveLength(2);
  });

  it('reports "missing" when Zabbix answers with nothing', async () => {
    // Housekeeping has deleted it, or the user cannot see that host. Either
    // way the call succeeded, so this is not an error.
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue([]);
    store = await signedIn(client);

    await store.getState().lookupResolved('900');
    expect(store.getState().resolvedLookup?.status).toBe('missing');
  });

  it('reports "error" when the call fails', async () => {
    const client = fakeClient();
    client.getEventsByIds.mockRejectedValue(new Error('offline'));
    store = await signedIn(client);

    await store.getState().lookupResolved('900');
    expect(store.getState().resolvedLookup?.status).toBe('error');
  });

  it('does not re-fetch an event it has already looked up', async () => {
    // The screen calls this from an effect, so it must be safe on re-render.
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(RESOLVED);
    store = await signedIn(client);

    await store.getState().lookupResolved('900');
    await store.getState().lookupResolved('900');
    await store.getState().lookupResolved('900');

    expect(client.getEventsByIds).toHaveBeenCalledTimes(1);
  });

  it('clears the lookup on sign-out', async () => {
    // It holds event data from the previous session; it must not survive.
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(RESOLVED);
    store = await signedIn(client);
    await store.getState().lookupResolved('900');
    expect(store.getState().resolvedLookup).not.toBeNull();

    await store.getState().signOut();
    expect(store.getState().resolvedLookup).toBeNull();
  });
});

/**
 * "Open in Zabbix" on a resolved problem used to render disabled and do
 * nothing: problemLink only searched the open problems list, and problem.get
 * never returns a resolved event, so the link was always null.
 */
describe('problemLink for a resolved event', () => {
  it('builds the link from the resolved lookup, not the open problems list', async () => {
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(RESOLVED);
    store = await signedIn(client);

    await store.getState().lookupResolved('900');

    expect(store.getState().problems.find((p) => p.eventid === '900')).toBeUndefined();
    expect(store.getState().problemLink('900')).toBe(
      'https://zabbix.example.com/tr_events.php?triggerid=2001&eventid=900',
    );
  });

  it('stays null for an event the lookup never fetched', async () => {
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(RESOLVED);
    store = await signedIn(client);

    await store.getState().lookupResolved('900');

    // The lookup holds 900, so a different id must not borrow its trigger.
    expect(store.getState().problemLink('777')).toBeNull();
  });

  it('stays null when the event has no trigger behind it', async () => {
    const client = fakeClient();
    client.getEventsByIds.mockResolvedValue(
      RESOLVED.map((e) => ({ ...e, triggerid: null })) as TimelineEvent[],
    );
    store = await signedIn(client);

    await store.getState().lookupResolved('900');

    expect(store.getState().problemLink('900')).toBeNull();
  });
});
