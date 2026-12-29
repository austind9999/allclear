/**
 * Test doubles shared by the relay tests: a recording push sender, a session
 * verifier with canned answers, and a factory that builds the Fastify app with
 * an in-memory store so tests drive it through `app.inject()`.
 *
 * All sample data is invented (station KXYZ, people Ada Dawson / Ben Ortiz).
 */
import { buildApp } from '../src/app.js';
import type { AppOptions } from '../src/app.js';
import type { ApnsConfig } from '../src/config.js';
import type { PushNotification, PushSender, SendOutcome, Senders } from '../src/senders/types.js';
import { DeviceStore } from '../src/store.js';
import type { Platform } from '../src/store.js';
import { ZabbixUnreachableError } from '../src/zabbix.js';
import type { SessionVerifier, VerifiedUser } from '../src/zabbix.js';

export const SECRET = 'test-secret-0123456789abcdef';
export const SERVER_A = 'https://zabbix.example.com';
export const SERVER_B = 'https://monitor.example.net/zabbix';

export const ADA: VerifiedUser = { username: 'ada.dawson', userid: '11' };
export const BEN: VerifiedUser = { username: 'ben.ortiz', userid: '12' };

export interface SentCall {
  deviceToken: string;
  notification: PushNotification;
}

export class FakeSender implements PushSender {
  readonly calls: SentCall[] = [];
  closed = false;
  private readonly outcomes = new Map<string, SendOutcome>();

  constructor(readonly platform: Platform) {}

  /** Make `send()` answer `outcome` for this token instead of `{ ok: true }`. */
  failWith(deviceToken: string, outcome: SendOutcome): void {
    this.outcomes.set(deviceToken, outcome);
  }

  async send(deviceToken: string, notification: PushNotification): Promise<SendOutcome> {
    this.calls.push({ deviceToken, notification });
    return this.outcomes.get(deviceToken) ?? { ok: true };
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  tokens(): string[] {
    return this.calls.map((c) => c.deviceToken);
  }
}

export interface FakeVerifier extends SessionVerifier {
  calls: Array<{ server: string; sessionid: string }>;
}

/**
 * @param sessions map of accepted session id -> user
 * @param unreachable when true every call throws ZabbixUnreachableError
 */
export function fakeVerifier(
  sessions: Record<string, VerifiedUser>,
  unreachable = false,
): FakeVerifier {
  const calls: FakeVerifier['calls'] = [];
  return {
    calls,
    async verify(server, sessionid) {
      calls.push({ server, sessionid });
      if (unreachable) throw new ZabbixUnreachableError(server, new Error('ECONNREFUSED'));
      return sessions[sessionid] ?? null;
    },
  };
}

export interface TestApp {
  app: ReturnType<typeof buildApp>;
  store: DeviceStore;
  ios: FakeSender;
  android: FakeSender;
  verifier: FakeVerifier;
}

export interface TestAppOptions {
  allowedZabbixServers?: string[] | null;
  allowHttpZabbix?: boolean;
  /** Host groups whose Disaster problems may qualify as critical. Default: none. */
  easHostGroups?: string[];
  /**
   * APNS_CRITICAL, the Critical Alerts entitlement flag. Default: false, and
   * `undefined` means no APNs block at all - which is what a relay with no
   * signing key configured looks like.
   */
  apnsCritical?: boolean;
  /**
   * UPTIME_KUMA_SECRET. Default: null, which leaves POST /notify/uptime-kuma
   * unregistered - the state a relay that was never configured for the backstop
   * is in.
   */
  uptimeKumaSecret?: string | null;
  /** Uptime Kuma monitor names that may ring a muted phone. Default: none. */
  uptimeKumaEasMonitors?: string[];
  /** Uptime Kuma monitor names delivered without easCritical. Default: none. */
  uptimeKumaMonitors?: string[];
  /** Zabbix usernames an Uptime Kuma alert is delivered to. Default: none. */
  uptimeKumaRecipients?: string[];
  /** Which platforms have a sender configured. Default: both. */
  platforms?: Platform[];
  sessions?: Record<string, VerifiedUser>;
  unreachable?: boolean;
  notifyLimiter?: AppOptions['notifyLimiter'];
  attemptLimiter?: AppOptions['attemptLimiter'];
  registerLimiter?: AppOptions['registerLimiter'];
  testLimiter?: AppOptions['testLimiter'];
  dedupe?: AppOptions['dedupe'];
  now?: () => Date;
}

/**
 * A stand-in APNs block. Only `critical` is ever read by the app; the rest is
 * invented so the shape typechecks without a signing key on disk.
 */
function apnsConfig(critical: boolean): ApnsConfig {
  return {
    keyPath: '/nonexistent/AuthKey_TEST.p8',
    keyId: 'TESTKEYID1',
    teamId: 'TESTTEAM01',
    bundleId: 'com.example.allclear.test',
    production: false,
    critical,
  };
}

export function makeApp(options: TestAppOptions = {}): TestApp {
  const store = DeviceStore.inMemory(options.now);
  const ios = new FakeSender('ios');
  const android = new FakeSender('android');
  const platforms = options.platforms ?? ['ios', 'android'];
  const senders: Senders = {};
  if (platforms.includes('ios')) senders.ios = ios;
  if (platforms.includes('android')) senders.android = android;
  const verifier = fakeVerifier(
    options.sessions ?? { 'ada-session': ADA, 'ben-session': BEN },
    options.unreachable ?? false,
  );

  const app = buildApp({
    config: {
      webhookSecret: SECRET,
      allowedZabbixServers: options.allowedZabbixServers ?? null,
      allowHttpZabbix: options.allowHttpZabbix ?? false,
      easHostGroups: options.easHostGroups ?? [],
      uptimeKumaSecret: options.uptimeKumaSecret ?? null,
      uptimeKumaEasMonitors: options.uptimeKumaEasMonitors ?? [],
      uptimeKumaMonitors: options.uptimeKumaMonitors ?? [],
      uptimeKumaRecipients: options.uptimeKumaRecipients ?? [],
      apns: options.apnsCritical === undefined ? null : apnsConfig(options.apnsCritical),
    },
    store,
    verifier,
    senders,
    logger: false,
    notifyLimiter: options.notifyLimiter,
    attemptLimiter: options.attemptLimiter,
    registerLimiter: options.registerLimiter,
    testLimiter: options.testLimiter,
    dedupe: options.dedupe,
  });
  return { app, store, ios, android, verifier };
}

export interface RegisterInput {
  deviceToken: string;
  platform: Platform;
  zabbixServer?: string;
  sessionid?: string;
}

/** POST /devices with sensible defaults; returns the Fastify response. */
export async function register(t: TestApp, input: RegisterInput) {
  return t.app.inject({
    method: 'POST',
    url: '/devices',
    payload: {
      deviceToken: input.deviceToken,
      platform: input.platform,
      zabbixServer: input.zabbixServer ?? SERVER_A,
      sessionid: input.sessionid ?? 'ada-session',
    },
  });
}

export interface NotifyInput {
  eventid?: string;
  hostname?: string;
  severity?: string | number;
  subject?: string;
  message?: string;
  status?: string | number;
  recipient?: string;
  server?: string;
  boardHint?: string;
  /** {TRIGGER.HOSTGROUP.NAME} as the webhook sends it. */
  groups?: string;
}

/** POST /notify with the right secret unless `secret` is overridden. */
export async function notify(t: TestApp, input: NotifyInput = {}, secret: string | null = SECRET) {
  const headers: Record<string, string> = {};
  if (secret !== null) headers['x-allclear-secret'] = secret;
  return t.app.inject({
    method: 'POST',
    url: '/notify',
    headers,
    payload: {
      eventid: input.eventid ?? '90001',
      hostname: input.hostname ?? 'kxyz-tx-01',
      severity: input.severity ?? 5,
      subject: input.subject ?? 'Disaster — kxyz-tx-01',
      message: input.message ?? 'Transmitter output power below 10%',
      status: input.status ?? 'PROBLEM',
      recipient: input.recipient ?? ADA.username,
      ...(input.server ? { server: input.server } : {}),
      ...(input.boardHint ? { boardHint: input.boardHint } : {}),
      ...(input.groups ? { groups: input.groups } : {}),
    },
  });
}
