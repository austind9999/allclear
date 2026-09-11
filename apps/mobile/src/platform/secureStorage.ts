/**
 * The Zabbix session id - the only secret the app keeps. The password itself
 * is never stored anywhere.
 *
 * Native: the OS keychain / keystore via @aparajita/capacitor-secure-storage,
 *         with biometric unlock gating the app on relaunch.
 *
 * Web:    there is no keychain, so the choice is the user's:
 *         - off (default) `sessionStorage`, wiped when the app closes. Safest,
 *           but an installed home-screen app asks for the password every launch.
 *         - on            `localStorage`, so the session survives launches. The
 *           token then sits on disk in storage any script on the origin can
 *           read, and no biometric stands in front of it.
 *         Neither is right for everyone, so the sign-in screen asks rather than
 *         picking silently. Switching it off removes the persisted copy at once.
 */
import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

export interface SecureSession {
  get(): Promise<string | null>;
  set(sessionid: string): Promise<void>;
  clear(): Promise<void>;
  /**
   * Web only: choose whether the session outlives the app being closed.
   * Moves any session already held into the newly chosen store, so turning it
   * on mid-session keeps you signed in and turning it off forgets immediately.
   * A no-op natively, where the keychain always persists.
   */
  setPersistent(enabled: boolean): Promise<void>;
}

export const SESSION_KEY = 'allclear.sessionid';

type Kind = 'session' | 'local';

function webSessionStore(persistent: boolean): SecureSession {
  let memory: string | null = null;
  let kind: Kind = persistent ? 'local' : 'session';

  const store = (k: Kind): Storage | null => {
    try {
      if (typeof window === 'undefined') return null;
      return k === 'local' ? window.localStorage : window.sessionStorage;
    } catch {
      // Private modes can throw on access; fall back to process memory.
      return null;
    }
  };
  const readFrom = (k: Kind): string | null => {
    const s = store(k);
    return s ? s.getItem(SESSION_KEY) : null;
  };

  return {
    async get() {
      // Read the active store first, then the other one: a session started
      // before the preference changed should not be lost.
      return readFrom(kind) ?? readFrom(kind === 'local' ? 'session' : 'local') ?? memory;
    },
    async set(sessionid) {
      const s = store(kind);
      if (s) s.setItem(SESSION_KEY, sessionid);
      else memory = sessionid;
      // Never leave a copy behind in the store we are not using.
      store(kind === 'local' ? 'session' : 'local')?.removeItem(SESSION_KEY);
    },
    async clear() {
      store('session')?.removeItem(SESSION_KEY);
      store('local')?.removeItem(SESSION_KEY);
      memory = null;
    },
    async setPersistent(enabled) {
      const next: Kind = enabled ? 'local' : 'session';
      if (next === kind) return;
      const current = (await this.get()) ?? null;
      store('session')?.removeItem(SESSION_KEY);
      store('local')?.removeItem(SESSION_KEY);
      kind = next;
      if (current) {
        const s = store(kind);
        if (s) s.setItem(SESSION_KEY, current);
        else memory = current;
      }
    },
  };
}

function nativeSessionStore(): SecureSession {
  return {
    async get() {
      try {
        return await SecureStorage.getItem(SESSION_KEY);
      } catch {
        return null;
      }
    },
    async set(sessionid) {
      await SecureStorage.setItem(SESSION_KEY, sessionid);
    },
    async clear() {
      try {
        await SecureStorage.removeItem(SESSION_KEY);
      } catch {
        // already gone
      }
    },
    async setPersistent() {
      // The keychain is the persistent store; biometrics gate it instead.
    },
  };
}

export function createSecureSession(
  isNative: () => boolean = () => Capacitor.isNativePlatform(),
  persistent = false,
): SecureSession {
  return isNative() ? nativeSessionStore() : webSessionStore(persistent);
}

/** In-memory implementation for tests. */
export function memorySecureSession(initial: string | null = null): SecureSession {
  let value = initial;
  let persistent = false;
  return {
    async get() {
      return value;
    },
    async set(sessionid) {
      value = sessionid;
    },
    async clear() {
      value = null;
    },
    async setPersistent(enabled) {
      persistent = enabled;
      void persistent;
    },
  };
}
