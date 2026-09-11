import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSecureSession, SESSION_KEY } from '@/platform/secureStorage';

/**
 * The web session store. An installed home-screen app is a fresh browsing
 * context each launch, so a token in sessionStorage is gone every time - which
 * is why "stay signed in" exists and why it must move an existing session
 * rather than only affecting the next one.
 */
describe('web session storage', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  const web = (persistent = false) => createSecureSession(() => false, persistent);

  it('defaults to tab-scoped storage, so closing the app signs you out', async () => {
    const s = web();
    await s.set('token-1');
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('token-1');
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();

    // A new launch is a new sessionStorage; localStorage is what survives.
    sessionStorage.clear();
    expect(await web().get()).toBeNull();
  });

  it('persists across launches once enabled', async () => {
    const s = web(true);
    await s.set('token-2');
    expect(localStorage.getItem(SESSION_KEY)).toBe('token-2');
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();

    sessionStorage.clear(); // simulate relaunch
    expect(await web(true).get()).toBe('token-2');
  });

  it('turning it on keeps you signed in right now, not just next time', async () => {
    const s = web(false);
    await s.set('token-3');
    await s.setPersistent(true);
    expect(await s.get()).toBe('token-3');
    expect(localStorage.getItem(SESSION_KEY)).toBe('token-3');
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('turning it off forgets the persisted copy immediately', async () => {
    const s = web(true);
    await s.set('token-4');
    await s.setPersistent(false);
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('token-4');
  });

  it('never leaves a copy in the store it is not using', async () => {
    const s = web(true);
    await s.set('token-5');
    localStorage.clear();
    sessionStorage.setItem(SESSION_KEY, 'stale');
    await s.set('token-6');
    expect(localStorage.getItem(SESSION_KEY)).toBe('token-6');
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('clear removes it from both stores', async () => {
    localStorage.setItem(SESSION_KEY, 'a');
    sessionStorage.setItem(SESSION_KEY, 'b');
    await web().clear();
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('falls back to memory when storage throws, as in private mode', async () => {
    const spy = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      const s = web();
      await s.set('token-7');
      expect(await s.get()).toBe('token-7');
    } finally {
      spy.mockRestore();
    }
  });
});
