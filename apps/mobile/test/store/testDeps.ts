/**
 * Store dependencies for tests: in-memory storage and keychain, a recording
 * clipboard, always-visible app, web platform, and whatever fake client the
 * test hands in. No Capacitor plugin is touched.
 */
import { vi } from 'vitest';
import type { ZabbixClient } from '@allclear/zabbix-client';
import type { Board } from '@/model/types';
import type { SessionClient } from '@/data/client';
import { memorySecureSession } from '@/platform/secureStorage';
import { createAppStorage, memoryStore } from '@/platform/storage';
import type { StoreDeps } from '@/store/deps';
import { NOW } from './fakeClient';

export const DEMO_BOARDS: Board[] = [
  { id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'], kinds: [], air: true },
  { id: 'network', name: 'Network', groups: ['Network'], kinds: ['Switches'], air: false },
];

export interface TestDeps extends StoreDeps {
  kv: ReturnType<typeof memoryStore>;
  copied: string[];
  shared: string[];
  downloaded: Array<{ text: string; filename: string }>;
  /** flip to make the fake platform native (biometrics, share) */
  native: { value: boolean };
  biometryAvailable: { value: boolean };
  unlockResult: { value: boolean };
  /** flip to make every clipboard write fail, as a denied permission would */
  clipboardFails: { value: boolean };
  /** flip to make the Blob download fail too */
  downloadFails: { value: boolean };
}

export function testDeps(client: ZabbixClient, over: Partial<StoreDeps> = {}): TestDeps {
  const kv = memoryStore();
  const copied: string[] = [];
  const shared: string[] = [];
  const downloaded: TestDeps['downloaded'] = [];
  const native = { value: false };
  const biometryAvailable = { value: false };
  const unlockResult = { value: true };
  const clipboardFails = { value: false };
  const downloadFails = { value: false };
  const secure = memorySecureSession();

  const sessionClient = (mode: SessionClient['mode']): SessionClient => ({
    client,
    mode,
    demo: null,
  });

  return {
    kv,
    copied,
    shared,
    downloaded,
    native,
    biometryAvailable,
    unlockResult,
    clipboardFails,
    downloadFails,
    storage: createAppStorage(kv),
    secure,
    biometrics: {
      available: async () => biometryAvailable.value,
      authenticate: async () => unlockResult.value,
    },
    clipboard: {
      copy: async (text) => {
        if (clipboardFails.value) return false;
        copied.push(text);
        return true;
      },
      share: async (text) => {
        if (!native.value) return false;
        shared.push(text);
        return true;
      },
      download: async (text, filename) => {
        if (downloadFails.value) return false;
        downloaded.push({ text, filename });
        return true;
      },
    },
    visibility: { isVisible: () => true, subscribe: () => () => {} },
    env: {
      dev: false,
      proxyPath: '/zabbix-proxy',
      proxyPathConfigured: false,
      proxyTargetConfigured: false,
      pushRelayUrl: null,
    },
    isNative: () => native.value,
    clientFactory: vi.fn((options) => sessionClient(options.demo ? 'demo' : 'web-direct')),
    openExternal: vi.fn(async () => undefined),
    startPush: null,
    registerDevice: null,
    requestTestPush: null,
    platform: () => 'web',
    now: () => NOW,
    demoBoards: DEMO_BOARDS,
    ...over,
  };
}

/** Let queued microtasks (fire-and-forget re-fetches) settle. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
