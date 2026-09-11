import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAR_FUTURE_SECONDS, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import { LOCAL_MAINTENANCE_ID, WRITE_TOAST } from '@/data/writes';
import { createAppStore } from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { NOW, USERS, fakeClient } from './fakeClient';
import type { FakeClient } from './fakeClient';
import { flush, testDeps } from './testDeps';

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model')>();
  const { modelOverrides } = await import('./modelMock');
  return { ...actual, ...modelOverrides };
});

let store: AppStoreApi;
let client: FakeClient;

beforeEach(async () => {
  client = fakeClient();
  store = createAppStore(testDeps(client));
  await store.getState().boot();
  store.getState().setLoginField('server', 'https://zabbix.example.com');
  store.getState().setLoginField('username', 'ada');
  store.getState().setLoginField('password', 'secret');
  await store.getState().signIn();
  expect(store.getState().auth).toBe('app');
});

afterEach(async () => {
  await store.getState().signOut();
});

const problem = (eventid: string) => store.getState().problems.find((p) => p.eventid === eventid);

describe('optimistic writes', () => {
  it('acknowledge patches immediately, writes, and offers Undo', async () => {
    let resolveAck: () => void = () => {};
    client.acknowledge.mockImplementationOnce(
      (ids: string[]) =>
        new Promise<void>((resolve) => {
          resolveAck = () => {
            client.data.problems = client.data.problems.map((p) =>
              ids.includes(p.eventid) ? { ...p, acknowledged: true } : p,
            );
            resolve();
          };
        }),
    );
    const pending = store.getState().acknowledge('e1');
    // optimistic: acknowledged before the API answers, with a synthetic ack by the session user
    const p = problem('e1');
    expect(p?.acknowledged).toBe(true);
    expect(p?.acknowledges.at(-1)).toMatchObject({
      displayName: 'Ada Dawson',
      action: ZBX_ACK_ACTION.ACKNOWLEDGE,
      clock: NOW,
    });
    expect(store.getState().ui.toast).toBeNull();

    resolveAck();
    await pending;
    await flush();
    expect(client.acknowledge).toHaveBeenCalledWith(['e1']);
    expect(problem('e1')?.acknowledged).toBe(true);
    const toast = store.getState().ui.toast;
    expect(toast?.text).toBe(WRITE_TOAST.acknowledged);
    expect(toast?.undo).toBeTypeOf('function');

    toast?.undo?.();
    await flush();
    await flush();
    expect(client.unacknowledge).toHaveBeenCalledWith(['e1']);
    expect(problem('e1')?.acknowledged).toBe(false);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.unacknowledged);
  });

  it('reverts the snapshot and offers Retry when Zabbix rejects the write', async () => {
    client.acknowledge.mockRejectedValueOnce(new Error('boom'));
    await store.getState().acknowledge('e1');
    await flush();
    expect(problem('e1')?.acknowledged).toBe(false);
    expect(problem('e1')?.acknowledges).toEqual([]);
    const toast = store.getState().ui.toast;
    expect(toast?.text).toBe(WRITE_TOAST.failed);
    expect(toast?.action?.label).toBe('Retry');
    expect(toast?.undo).toBeUndefined();

    // Retry runs the same write again; the fake now accepts it
    toast?.action?.run();
    await flush();
    await flush();
    expect(client.acknowledge).toHaveBeenCalledTimes(2);
    expect(problem('e1')?.acknowledged).toBe(true);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.acknowledged);
  });

  it('a failed write reverts only its own row, leaving another in-flight write alone', async () => {
    const pending = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
    client.acknowledge.mockImplementation(
      (ids: string[]) =>
        new Promise<void>((resolve, reject) => {
          pending.set(ids[0]!, { resolve, reject });
        }),
    );

    const first = store.getState().acknowledge('e1');
    const second = store.getState().acknowledge('e2');
    expect(problem('e1')?.acknowledged).toBe(true);
    expect(problem('e2')?.acknowledged).toBe(true);

    pending.get('e1')!.reject(new Error('boom'));
    await first;
    await flush();

    expect(problem('e1')?.acknowledged).toBe(false);
    expect(problem('e1')?.acknowledges).toEqual([]);
    // The second write is still on the wire; its optimistic patch must survive.
    expect(problem('e2')?.acknowledged).toBe(true);
    expect(problem('e2')?.acknowledges).toHaveLength(1);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.failed);

    pending.get('e2')!.resolve();
    await second;
    await flush();
  });

  it('a failed write keeps a poll result that landed while it was in flight', async () => {
    let rejectAck: (e: Error) => void = () => {};
    client.acknowledge.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectAck = reject;
        }),
    );
    const pending = store.getState().acknowledge('e1');
    expect(problem('e1')?.acknowledged).toBe(true);

    // A poll lands mid-write and brings a new problem with it.
    const extra = { ...client.data.problems[1]!, eventid: 'e9', name: 'Link down' };
    client.data.problems = [...client.data.problems, extra];
    await store.getState().refresh();

    rejectAck(new Error('boom'));
    await pending;
    await flush();

    expect(problem('e1')?.acknowledged).toBe(false);
    expect(problem('e9')?.name).toBe('Link down');
  });

  it('a failed close puts the row back where it was', async () => {
    client.close.mockRejectedValueOnce(new Error('nope'));
    expect(store.getState().problems.map((p) => p.eventid)).toEqual(['e1', 'e2', 'e3']);

    await store.getState().closeProblem('e2');
    await flush();

    // Optimistically removed, then re-inserted at its old position - not appended.
    expect(store.getState().problems.map((p) => p.eventid)).toEqual(['e1', 'e2', 'e3']);
    expect(store.getState().ui.toast?.action?.label).toBe('Retry');
  });

  it('suppress until null sends 0 (indefinitely) and toasts the label with Undo', async () => {
    await store.getState().suppress('e2', null, 'Indefinitely');
    await flush();
    expect(client.suppress).toHaveBeenCalledWith(['e2'], 0);
    const p = problem('e2');
    expect(p?.suppressed).toBe(true);
    expect(p?.suppressions).toEqual([{ maintenanceid: null, until: null }]);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.suppressed('Indefinitely'));

    store.getState().ui.toast?.undo?.();
    await flush();
    await flush();
    expect(client.unsuppress).toHaveBeenCalledWith(['e2']);
    expect(problem('e2')?.suppressed).toBe(false);
  });

  it('suppress with a timestamp passes it through', async () => {
    await store.getState().suppress('e2', NOW + 3600, '1 hour');
    expect(client.suppress).toHaveBeenCalledWith(['e2'], NOW + 3600);
  });

  it('changeSeverity records old/new and Undo restores the previous severity', async () => {
    await store.getState().changeSeverity('e2', 4);
    await flush();
    expect(client.changeSeverity).toHaveBeenCalledWith(['e2'], 4);
    expect(problem('e2')?.severity).toBe(4);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.severity('High'));
    store.getState().ui.toast?.undo?.();
    await flush();
    await flush();
    expect(client.changeSeverity).toHaveBeenLastCalledWith(['e2'], 2);
    expect(problem('e2')?.severity).toBe(2);
  });

  it('assign writes the @assign message and toasts the name', async () => {
    const ben = USERS[1]!;
    await store.getState().assign('e1', ben);
    await flush();
    expect(client.assign).toHaveBeenCalledWith(['e1'], ben);
    expect(problem('e1')?.acknowledges.at(-1)?.message).toBe('@assign ben — Ben Ortiz');
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.assigned('Ben Ortiz'));
  });

  it('addMessage trims, clears the draft and saves', async () => {
    store.getState().setMessageDraft('  Checked the PA  ');
    await store.getState().addMessage('e1', '  Checked the PA  ');
    await flush();
    expect(client.addMessage).toHaveBeenCalledWith(['e1'], 'Checked the PA');
    expect(store.getState().ui.messageDraft).toBe('');
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.message);
    await store.getState().addMessage('e1', '   ');
    expect(client.addMessage).toHaveBeenCalledTimes(1);
  });

  it('closeProblem removes the row and pops an open detail screen', async () => {
    store.getState().openProblem('e2');
    await store.getState().closeProblem('e2');
    await flush();
    expect(client.close).toHaveBeenCalledWith(['e2']);
    expect(problem('e2')).toBeUndefined();
    expect(store.getState().stack).toEqual([]);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.closed);
  });

  it('startMaintenance with till null uses FAR_FUTURE and the session user as actor', async () => {
    await store.getState().startMaintenance('h1', null, 'Until removed');
    await flush();
    expect(client.createMaintenance).toHaveBeenCalledWith(
      { hostid: 'h1', name: 'kxyz-tx-01' },
      { since: NOW, till: NOW + FAR_FUTURE_SECONDS, actor: 'Ada Dawson' },
    );
    const h = store.getState().hosts.find((x) => x.hostid === 'h1');
    expect(h?.inMaintenance).toBe(true);
    expect(h?.maintenanceid).toBe('m1');
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.maintenanceCreated('Until removed'));

    store.getState().ui.toast?.undo?.();
    await flush();
    await flush();
    expect(client.endMaintenance).toHaveBeenCalledWith('m1', ['h1']);
    expect(store.getState().hosts.find((x) => x.hostid === 'h1')?.inMaintenance).toBe(false);
    expect(store.getState().ui.toast?.text).toBe(WRITE_TOAST.maintenanceEnded);
  });

  it('startMaintenance reverts the host when the API fails', async () => {
    client.createMaintenance.mockRejectedValueOnce(new Error('denied'));
    await store.getState().startMaintenance('h1', NOW + 4 * 3600, '4 hours');
    const h = store.getState().hosts.find((x) => x.hostid === 'h1');
    expect(h?.inMaintenance).toBe(false);
    expect(h?.maintenanceid).toBeNull();
    expect(h?.maintenanceid).not.toBe(LOCAL_MAINTENANCE_ID);
    expect(store.getState().ui.toast?.action?.label).toBe('Retry');
  });

  it('endMaintenance re-fetches hosts when the maintenance id is unknown', async () => {
    client.data.hosts = client.data.hosts.map((h) =>
      h.hostid === 'h2'
        ? { ...h, inMaintenance: true, maintenanceid: 'm9', maintenanceFrom: NOW - 60 }
        : h,
    );
    // local copy is stale: it still says no maintenance
    expect(store.getState().hosts.find((h) => h.hostid === 'h2')?.maintenanceid).toBeNull();
    await store.getState().endMaintenance('h2');
    await flush();
    expect(client.getHosts).toHaveBeenCalled();
    expect(client.endMaintenance).toHaveBeenCalledWith('m9', ['h2']);
    expect(store.getState().hosts.find((h) => h.hostid === 'h2')?.inMaintenance).toBe(false);
  });

  it('keeps the window createMaintenance returns, so the tag can name the duration', async () => {
    await store.getState().startMaintenance('h1', NOW + 4 * 3600, '4 hours');
    await flush();
    // host.get has no end time; this is where "In maintenance · 4 hours" comes from
    expect(store.getState().maintenances.m1).toEqual({
      maintenanceid: 'm1',
      name: 'Allclear · kxyz-tx-01 · Ada Dawson',
      activeSince: NOW,
      activeTill: NOW + 4 * 3600,
    });
    // already known, so the re-fetch after the write asks the server for nothing
    expect(client.getMaintenances).not.toHaveBeenCalled();
  });

  it('drops the window again when the create fails', async () => {
    client.createMaintenance.mockRejectedValueOnce(new Error('denied'));
    await store.getState().startMaintenance('h1', NOW + 4 * 3600, '4 hours');
    await flush();
    expect(store.getState().maintenances).toEqual({});
  });

  it('deep links come from the client', () => {
    expect(store.getState().problemLink('e1')).toBe(
      'https://zabbix.example.com/tr_events.php?triggerid=te1&eventid=e1',
    );
    expect(store.getState().hostLink('h1')).toContain('filter_name=kxyz-tx-01');
    expect(store.getState().problemLink('nope')).toBeNull();
  });
});

describe('maintenance windows', () => {
  const inMaintenance = (hostid: string, maintenanceid: string) => {
    client.data.hosts = client.data.hosts.map((h) =>
      h.hostid === hostid
        ? { ...h, inMaintenance: true, maintenanceid, maintenanceFrom: NOW - 600 }
        : h,
    );
  };

  it('fetches the window behind a host that came back in maintenance, once', async () => {
    client.data.maintenances = [
      {
        maintenanceid: 'm9',
        name: 'Allclear · core-sw-01 · Ben Ortiz',
        activeSince: NOW - 600,
        activeTill: NOW + 3600,
      },
    ];
    inMaintenance('h2', 'm9');

    await store.getState().refresh();
    await flush();
    expect(client.getMaintenances).toHaveBeenCalledWith(['m9']);
    expect(store.getState().maintenances.m9?.activeTill).toBe(NOW + 3600);

    // cached: a second poll asks for nothing
    client.getMaintenances.mockClear();
    await store.getState().refresh();
    await flush();
    expect(client.getMaintenances).not.toHaveBeenCalled();
  });

  it('asks for each id once, and never for a host that is not in maintenance', async () => {
    inMaintenance('h1', 'm9');
    inMaintenance('h2', 'm9');
    await store.getState().refresh();
    await flush();
    expect(client.getMaintenances).toHaveBeenCalledTimes(1);
    expect(client.getMaintenances).toHaveBeenCalledWith(['m9']);

    // no host in maintenance at all: no call
    client.getMaintenances.mockClear();
    store.setState({ maintenances: {} });
    client.data.hosts = client.data.hosts.map((h) => ({
      ...h,
      inMaintenance: false,
      maintenanceid: null,
      maintenanceFrom: null,
    }));
    await store.getState().refresh();
    await flush();
    expect(client.getMaintenances).not.toHaveBeenCalled();
  });

  it('a server that refuses maintenance.get costs the label, not the poll', async () => {
    client.getMaintenances.mockRejectedValue(new Error('No permissions to referred object'));
    inMaintenance('h2', 'm9');

    await store.getState().refresh();
    await flush();
    expect(store.getState().maintenances).toEqual({});
    expect(store.getState().hosts.find((h) => h.hostid === 'h2')?.inMaintenance).toBe(true);
    expect(store.getState().conn.live).toBe(true);
    expect(store.getState().conn.lastError).toBeNull();
  });

  it('signing out forgets the windows', async () => {
    client.data.maintenances = [
      { maintenanceid: 'm9', name: 'w', activeSince: NOW - 600, activeTill: NOW + 3600 },
    ];
    inMaintenance('h2', 'm9');
    await store.getState().refresh();
    await flush();
    expect(store.getState().maintenances.m9).toBeTruthy();

    await store.getState().signOut();
    expect(store.getState().maintenances).toEqual({});
  });
});
