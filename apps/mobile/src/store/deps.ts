/**
 * Everything the store needs from the outside world, behind one object so
 * tests can run the real state machine with in-memory storage, a fake client
 * and no Capacitor plugins. `defaultDeps()` wires the platform adapters.
 */
import { Capacitor } from '@capacitor/core';
import type { Severity } from '@allclear/zabbix-client';
import type { Board } from '@/model/types';
import { makeSessionClient } from '@/data/client';
import type { ClientFactory } from '@/data/client';
import { createBiometrics } from '@/platform/biometrics';
import type { Biometrics } from '@/platform/biometrics';
import { openExternal } from '@/platform/browser';
import { clipboard } from '@/platform/clipboard';
import type { ClipboardPort } from '@/platform/clipboard';
import { readEnv } from '@/platform/env';
import type { AppEnv } from '@/platform/env';
import { registerDevice, requestTestPush, startPush } from '@/platform/push';
import type { PushHandlers, PushPrefs, StopPush, TestPushResult } from '@/platform/push';
import { createSecureSession } from '@/platform/secureStorage';
import type { SecureSession } from '@/platform/secureStorage';
import { createAppStorage, toBoard } from '@/platform/storage';
import type { AppStorage } from '@/platform/storage';
import { createVisibility } from '@/platform/visibility';
import type { VisibilitySource } from '@/platform/visibility';
import boardsExample from '../../../../config/boards.example.json';

export interface StoreDeps {
  storage: AppStorage;
  /** the session id, and nothing else, lives here */
  secure: SecureSession;
  biometrics: Biometrics;
  clipboard: ClipboardPort;
  visibility: VisibilitySource;
  env: AppEnv;
  isNative(): boolean;
  clientFactory: ClientFactory;
  openExternal(url: string): Promise<void>;
  /** null where push is impossible (web, tests) */
  startPush: ((handlers: PushHandlers) => Promise<StopPush>) | null;
  /**
   * Re-register the device with the relay, used to push changed notification
   * preferences without restarting push. Null where push is impossible.
   */
  registerDevice:
    | ((
        relayUrl: string,
        payload: {
          deviceToken: string;
          platform: string;
          zabbixServer: string;
          sessionid: string;
          prefs?: PushPrefs | null;
        },
      ) => Promise<boolean>)
    | null;
  /**
   * Ask the relay to send a test push to this device (POST /devices/:token/test),
   * so the Settings button exercises the real APNs path. Null where push is
   * impossible; the button then shows an in-app preview instead.
   */
  requestTestPush:
    | ((
        relayUrl: string,
        deviceToken: string,
        severity: Severity,
      ) => Promise<TestPushResult | null>)
    | null;
  /** "ios" | "android" | "web" - the platform string the relay records. */
  platform(): string;
  /** unix seconds */
  now(): number;
  /** boards used in demo mode when none were saved: config/boards.example.json */
  demoBoards: Board[];
}

/** The sample boards shipped in config/boards.example.json, validated like any stored file. */
export const EXAMPLE_BOARDS: Board[] = (boardsExample.boards as unknown[])
  .map(toBoard)
  .filter((b): b is Board => b !== null);

export const unixNow = (): number => Math.floor(Date.now() / 1000);

export function defaultDeps(): StoreDeps {
  const isNative = (): boolean => Capacitor.isNativePlatform();
  return {
    storage: createAppStorage(),
    secure: createSecureSession(isNative),
    biometrics: createBiometrics(isNative),
    clipboard,
    visibility: createVisibility(isNative),
    env: readEnv(),
    isNative,
    clientFactory: makeSessionClient,
    openExternal,
    startPush,
    registerDevice,
    requestTestPush,
    platform: () => Capacitor.getPlatform(),
    now: unixNow,
    demoBoards: EXAMPLE_BOARDS,
  };
}
