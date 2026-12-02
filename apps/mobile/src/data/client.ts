/**
 * One ZabbixClient per session, over the right Transport for the platform:
 *
 *  native     CapacitorHttp posts from the native layer straight to the server
 *  web-proxy  fetch to `${VITE_ZABBIX_PROXY_PATH}/api_jsonrpc.php` (dev server
 *             or a reverse proxy) because Zabbix sends no CORS headers
 *  web-direct fetch straight to the server (only when no proxy is configured
 *             and this is not the Vite dev server - works if the server sits
 *             behind a CORS-adding proxy of its own)
 *  demo       the in-memory demo transport over the sample fixtures
 *
 * Tests swap the whole factory with `setClientFactory`.
 */
import { Capacitor } from '@capacitor/core';
import { createClient, createDemoTransport, createFetchTransport } from '@allclear/zabbix-client';
import type { DemoScenario, DemoTransport, Transport, ZabbixClient } from '@allclear/zabbix-client';
import { readEnv } from '@/platform/env';
import type { AppEnv } from '@/platform/env';
import { createCapacitorHttpTransport } from '@/platform/http';

export type ClientMode = 'native' | 'web-proxy' | 'web-direct' | 'demo';

/** Placeholder server the demo transport answers for; never contacted. */
export const DEMO_SERVER = 'https://zabbix.demo.example';

/** True when the typed server is the demo placeholder (any scheme, trailing slash tolerated). */
export function isDemoServer(server: string): boolean {
  const host = server
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return host === DEMO_SERVER.replace(/^https:\/\//, '');
}

/**
 * The demo account. `ada` is the persona the sample data is built around;
 * `demo` is accepted as well, because it is what anyone handed only a username
 * and a password will try first - App Review among them.
 */
export const DEMO_USERNAMES: readonly string[] = ['ada', 'demo'];
export const DEMO_PASSWORD = 'demo';

/**
 * True for the demo credentials. Sign-in accepts these with the server box left
 * EMPTY, which is the only way to hand someone a working account without also
 * handing out a real Zabbix server - what Apple's Guideline 2.1(a) asks for.
 * The server is still required for every other username.
 */
export function isDemoCredentials(username: string, password: string): boolean {
  return DEMO_USERNAMES.includes(username.trim().toLowerCase()) && password === DEMO_PASSWORD;
}

export interface SessionClientOptions {
  /** what the user typed on the sign-in screen (or DEMO_SERVER) */
  server: string;
  /** resume an existing session from the keychain */
  sessionid?: string | null;
  /** non-null selects the demo transport */
  demo?: { scenario: DemoScenario } | null;
}

export interface SessionClient {
  client: ZabbixClient;
  mode: ClientMode;
  /** the demo transport when mode === 'demo' (scenario switch, injectProblem) */
  demo: DemoTransport | null;
}

export type ClientFactory = (options: SessionClientOptions) => SessionClient;

export interface PlatformInfo {
  isNative(): boolean;
  env: AppEnv;
}

/** Route every request to the proxy path; the client keeps the real server URL for deep links. */
export function proxiedTransport(inner: Transport, proxyPath: string): Transport {
  const target = `${proxyPath}/api_jsonrpc.php`;
  return {
    post(_url, body, headers) {
      return inner.post(target, body, headers);
    },
  };
}

export function selectMode(platform: PlatformInfo, demo: boolean): ClientMode {
  if (demo) return 'demo';
  if (platform.isNative()) return 'native';
  // Only route through the proxy when one actually exists: a path for a
  // reverse proxy in production, or a dev-server target. Otherwise go direct,
  // which works whenever the Zabbix front end sends its own CORS headers.
  if (platform.env.proxyPathConfigured) return 'web-proxy';
  if (platform.env.dev && platform.env.proxyTargetConfigured) return 'web-proxy';
  return 'web-direct';
}

export function createSessionClient(
  options: SessionClientOptions,
  platform: PlatformInfo = { isNative: () => Capacitor.isNativePlatform(), env: readEnv() },
): SessionClient {
  const mode = selectMode(platform, Boolean(options.demo));
  let transport: Transport;
  let demo: DemoTransport | null = null;

  switch (mode) {
    case 'demo': {
      demo = createDemoTransport({ scenario: options.demo?.scenario ?? 'degraded' });
      transport = demo;
      break;
    }
    case 'native':
      transport = createCapacitorHttpTransport();
      break;
    case 'web-proxy':
      transport = proxiedTransport(createFetchTransport(), platform.env.proxyPath);
      break;
    case 'web-direct':
      transport = createFetchTransport();
      break;
  }

  const client = createClient({
    server: mode === 'demo' ? DEMO_SERVER : options.server,
    transport,
    sessionid: options.sessionid ?? null,
  });
  return { client, mode, demo };
}

let factory: ClientFactory = (options) => createSessionClient(options);

/** Test seam: replace the factory (pass null to restore the default). */
export function setClientFactory(next: ClientFactory | null): void {
  factory = next ?? ((options) => createSessionClient(options));
}

/** Create the client for a session through the current factory. */
export const makeSessionClient: ClientFactory = (options) => factory(options);
