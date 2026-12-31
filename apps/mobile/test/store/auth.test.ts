import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZabbixApiError, ZabbixTransportError } from '@allclear/zabbix-client';
import { AUTH_ERROR } from '@/data/errors';
import { ACCESS_REQUEST_TOAST } from '@/data/accessRequest';
import { STORAGE_KEYS } from '@/platform/storage';
import { createAppStore } from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { GROUPS, SESSION, fakeClient } from './fakeClient';
import { testDeps } from './testDeps';

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model')>();
  const { modelOverrides } = await import('./modelMock');
  return { ...actual, ...modelOverrides };
});

let store: AppStoreApi | null = null;

afterEach(async () => {
  // stop polling timers
  if (store && store.getState().auth === 'app') await store.getState().signOut();
  store = null;
});

function typeLogin(s: AppStoreApi): void {
  s.getState().setLoginField('server', 'https://zabbix.example.com');
  s.getState().setLoginField('username', 'ada');
  s.getState().setLoginField('password', 'secret');
}

describe('auth state machine', () => {
  it('boots to signin when nothing is stored', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    expect(store.getState().auth).toBe('signin');
    expect(store.getState().session).toBeNull();
  });

  it('signs in: authenticating -> loading -> app, stores only the session id', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);

    const seen: string[] = [];
    const unsub = store.subscribe((s) => {
      if (seen[seen.length - 1] !== s.auth) seen.push(s.auth);
    });
    await store.getState().signIn();
    unsub();

    const s = store.getState();
    expect(seen).toEqual(['authenticating', 'loading', 'app']);
    expect(s.auth).toBe('app');
    expect(s.session?.username).toBe('ada');
    expect(s.login.password).toBe('');
    expect(client.login).toHaveBeenCalledWith('ada', 'secret');
    expect(s.hostGroups).toEqual(GROUPS);
    expect(s.problems).toHaveLength(3);
    expect(s.hosts).toHaveLength(3);
    expect(s.users).toHaveLength(2);
    expect(s.conn.live).toBe(true);
    expect(s.conn.lastOk).not.toBeNull();

    // keychain has the session id; preferences hold server + username and never the password
    expect(await deps.secure.get()).toBe(SESSION.sessionid);
    const persistedLogin = deps.kv.dump()[STORAGE_KEYS.login];
    expect(persistedLogin).toContain('"server":"https://zabbix.example.com"');
    expect(persistedLogin).toContain('"username":"ada"');
    expect(JSON.stringify(deps.kv.dump())).not.toContain('secret');
  });

  it('defaults boards to one per host group on the first load', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    expect(store.getState().boards.map((b) => b.name)).toEqual(['KXYZ', 'Network', 'UPS']);
    expect(deps.kv.dump()[STORAGE_KEYS.boards]).toContain('"g:KXYZ"');
  });

  it('goes to denied when the account sees no host groups', async () => {
    const client = fakeClient({ groups: [] });
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    expect(store.getState().auth).toBe('denied');
    expect(store.getState().session?.username).toBe('ada');
    expect(client.getProblems).not.toHaveBeenCalled();
  });

  it('requestAccess copies a request text and remembers it', async () => {
    const client = fakeClient({ groups: [] });
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    await store.getState().requestAccess();
    expect(store.getState().accessRequested).toBe(true);
    expect(deps.copied).toHaveLength(1);
    expect(deps.copied[0]).toContain('Ada Dawson (ada)');
    expect(deps.copied[0]).toContain('https://zabbix.example.com');
    expect(store.getState().ui.toast?.text).toBe(ACCESS_REQUEST_TOAST);

    store.getState().switchAccount();
    expect(store.getState().auth).toBe('signin');
    expect(store.getState().accessRequested).toBe(false);
    expect(store.getState().login.password).toBe('');
    expect(store.getState().login.username).toBe('ada');
  });

  it('shows a readable error for wrong credentials and stays on signin', async () => {
    const client = fakeClient();
    client.login.mockRejectedValueOnce(
      new ZabbixApiError('user.login', {
        code: -32602,
        message: 'Invalid params.',
        data: 'Incorrect user name or password or account is temporarily blocked.',
      }),
    );
    store = createAppStore(testDeps(client));
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    expect(store.getState().auth).toBe('signin');
    // Zabbix names both causes in one sentence, so a typo must not be reported
    // as a lockout - see data/errors.test.ts.
    expect(store.getState().authError).toBe(AUTH_ERROR.credentials);
  });

  /**
   * testDeps reports 'web-direct', i.e. a browser calling Zabbix with no proxy.
   * A bare fetch failure there is almost always CORS, so the copy names that
   * rather than sending the user to check their network - see data/errors.ts.
   */
  it('explains a blocked direct browser call', async () => {
    const client = fakeClient();
    client.login.mockRejectedValueOnce(new ZabbixTransportError('fetch failed', null));
    store = createAppStore(testDeps(client));
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    expect(store.getState().authError).toBe(AUTH_ERROR.blockedByBrowser);
  });

  it('refuses to sign in with empty fields', async () => {
    const client = fakeClient();
    store = createAppStore(testDeps(client));
    await store.getState().boot();
    await store.getState().signIn();
    expect(store.getState().auth).toBe('signin');
    expect(store.getState().authError).toBe(AUTH_ERROR.fields);
    expect(client.login).not.toHaveBeenCalled();
  });

  it('resumes a stored session on boot and lands in the app', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    await deps.secure.set('sess-1');
    await deps.storage.saveLogin({ server: 'https://zabbix.example.com', username: 'ada' });
    store = createAppStore(deps);
    await store.getState().boot();
    expect(client.resume).toHaveBeenCalledWith('sess-1');
    expect(client.login).not.toHaveBeenCalled();
    expect(store.getState().auth).toBe('app');
    expect(store.getState().login.username).toBe('ada');
  });

  it('clears an invalid stored session and returns to signin', async () => {
    const client = fakeClient({ resume: null });
    const deps = testDeps(client);
    await deps.secure.set('stale');
    await deps.storage.saveLogin({ server: 'https://zabbix.example.com', username: 'ada' });
    store = createAppStore(deps);
    await store.getState().boot();
    expect(store.getState().auth).toBe('signin');
    expect(await deps.secure.get()).toBeNull();
    // server and username are remembered for the next attempt
    expect(store.getState().login.server).toBe('https://zabbix.example.com');
  });

  it('locks behind biometrics when enabled and available, then unlocks into the app', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    deps.native.value = true;
    deps.biometryAvailable.value = true;
    await deps.secure.set('sess-1');
    await deps.storage.saveLogin({ server: 'https://zabbix.example.com', username: 'ada' });
    await deps.storage.saveBiometrics(true);
    store = createAppStore(deps);
    await store.getState().boot();
    expect(store.getState().auth).toBe('locked');

    deps.unlockResult.value = false;
    await store.getState().unlock();
    expect(store.getState().auth).toBe('locked');

    deps.unlockResult.value = true;
    await store.getState().unlock();
    expect(store.getState().auth).toBe('app');
  });

  /** Drain pending microtasks so a `void`-ed unlock can settle. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };

  function lockedDeps(client: ReturnType<typeof fakeClient>): ReturnType<typeof testDeps> {
    const deps = testDeps(client);
    deps.native.value = true;
    deps.biometryAvailable.value = true;
    return deps;
  }

  async function bootLocked(deps: ReturnType<typeof testDeps>): Promise<AppStoreApi> {
    await deps.secure.set('sess-1');
    await deps.storage.saveLogin({ server: 'https://zabbix.example.com', username: 'ada' });
    await deps.storage.saveBiometrics(true);
    const s = createAppStore(deps);
    await s.getState().boot();
    return s;
  }

  it('raises the biometric prompt on a cold start without a tap', async () => {
    const deps = lockedDeps(fakeClient());
    store = await bootLocked(deps);
    expect(store.getState().auth).toBe('locked');

    await store.getState().autoUnlock();
    expect(store.getState().auth).toBe('app');
  });

  it('prompts automatically only once per launch, leaving the button as the retry', async () => {
    const deps = lockedDeps(fakeClient());
    let prompts = 0;
    const real = deps.biometrics.authenticate;
    deps.biometrics = {
      ...deps.biometrics,
      authenticate: async (reason?: string) => {
        prompts++;
        return real(reason);
      },
    };
    deps.unlockResult.value = false;
    store = await bootLocked(deps);

    await store.getState().autoUnlock();
    expect(prompts).toBe(1);
    expect(store.getState().auth).toBe('locked');

    // A remount must not stack a second prompt on the cancelled one.
    await store.getState().autoUnlock();
    expect(prompts).toBe(1);

    // The button still works.
    deps.unlockResult.value = true;
    await store.getState().unlock();
    expect(prompts).toBe(2);
    expect(store.getState().auth).toBe('app');
  });

  /**
   * iOS rejects a LocalAuthentication prompt raised before the app is frontmost,
   * and that rejection is indistinguishable from the user cancelling - so firing
   * early would burn the single automatic attempt for nothing.
   */
  it('waits for the app to come to the front before prompting', async () => {
    const deps = lockedDeps(fakeClient());
    let visible = false;
    const listeners: Array<(v: boolean) => void> = [];
    deps.visibility = {
      isVisible: () => visible,
      subscribe: (cb) => {
        listeners.push(cb);
        return () => {
          listeners.splice(listeners.indexOf(cb), 1);
        };
      },
    };
    store = await bootLocked(deps);

    await store.getState().autoUnlock();
    expect(store.getState().auth).toBe('locked');
    expect(listeners).toHaveLength(1);

    visible = true;
    for (const cb of [...listeners]) cb(true);
    await flush();
    expect(store.getState().auth).toBe('app');
  });

  it('signs out: logout, keychain cleared, data reset, server + username kept', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();
    store.getState().openProblem('e1');
    await store.getState().signOut();
    const s = store.getState();
    expect(client.logout).toHaveBeenCalled();
    expect(await deps.secure.get()).toBeNull();
    expect(s.auth).toBe('signin');
    expect(s.session).toBeNull();
    expect(s.problems).toEqual([]);
    expect(s.stack).toEqual([]);
    expect(s.login).toEqual({
      server: 'https://zabbix.example.com',
      username: 'ada',
      password: '',
    });
  });

  it('starts the demo through the same machine with the example boards', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    await store.getState().startDemo('major');
    const s = store.getState();
    expect(s.auth).toBe('app');
    expect(s.demo).toEqual({ enabled: true, scenario: 'major' });
    expect(client.login).toHaveBeenCalledWith('ada', 'demo');
    expect(deps.clientFactory).toHaveBeenLastCalledWith(
      expect.objectContaining({ demo: { scenario: 'major' } }),
    );
    expect(s.boards.map((b) => b.id)).toEqual(['kxyz', 'network']);
    // demo never overwrites the remembered real login
    expect(deps.kv.dump()[STORAGE_KEYS.login]).toBeUndefined();
  });

  // Apple's Guideline 2.1(a) review hands the tester a username and a password
  // and nothing else, so those two alone have to be enough to see the app.
  for (const username of ['demo', 'ada', 'DEMO', '  Ada  ']) {
    it(`opens the demo from the sign-in form with an empty server and "${username}"`, async () => {
      const client = fakeClient();
      const deps = testDeps(client);
      store = createAppStore(deps);
      await store.getState().boot();
      store.getState().setLoginField('username', username);
      store.getState().setLoginField('password', 'demo');
      await store.getState().signIn();
      const s = store.getState();
      expect(s.auth).toBe('app');
      expect(s.demo.enabled).toBe(true);
      // routed through startDemo, so the demo boards are seeded too
      expect(s.boards.map((b) => b.id)).toEqual(['kxyz', 'network']);
      expect(deps.clientFactory).toHaveBeenLastCalledWith(
        expect.objectContaining({ demo: { scenario: 'degraded' } }),
      );
      expect(deps.kv.dump()[STORAGE_KEYS.login]).toBeUndefined();
    });
  }

  it('still demands a server for any other account', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    store.getState().setLoginField('username', 'oncall');
    store.getState().setLoginField('password', 'secret');
    await store.getState().signIn();
    const s = store.getState();
    expect(s.auth).toBe('signin');
    expect(s.authError).toBe(AUTH_ERROR.fields);
    expect(s.demo.enabled).toBe(false);
    expect(client.login).not.toHaveBeenCalled();
  });

  it('does not open the demo for the demo username with the wrong password', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    store = createAppStore(deps);
    await store.getState().boot();
    store.getState().setLoginField('username', 'ada');
    store.getState().setLoginField('password', 'not-the-demo-password');
    await store.getState().signIn();
    expect(store.getState().auth).toBe('signin');
    expect(store.getState().authError).toBe(AUTH_ERROR.fields);
    expect(store.getState().demo.enabled).toBe(false);
  });

  // Regression, 1.1.1: a keychain write failure used to throw out of signIn,
  // skip the state update, and land in the catch where describeAuthError has no
  // branch for it - so a SUCCESSFUL login was reported as
  // "That address doesn't answer like a Zabbix server." and retrying did the
  // same thing forever. This is the Apple review demo path.
  it('signs in even when the keychain refuses to store the session', async () => {
    const client = fakeClient();
    const deps = testDeps(client);
    deps.secure.set = () => Promise.reject(new Error('keychain unavailable'));
    store = createAppStore(deps);
    await store.getState().boot();
    typeLogin(store);
    await store.getState().signIn();

    const s = store.getState();
    // The user is in, with the session Zabbix issued.
    expect(s.auth).toBe('app');
    expect(s.session?.username).toBe('ada');
    // Above all: NOT reported as a bad address or a credentials failure.
    expect(s.authError).toBeNull();
    // Told what was actually lost - persistence, not access.
    expect(s.ui.toast?.text).toBe(AUTH_ERROR.storageNotPersisted);
  });
});
