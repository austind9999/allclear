/**
 * Relay configuration, read from environment variables and validated once at
 * start-up. Every problem is collected and reported together so an operator
 * fixes the whole .env in one go instead of one crash at a time.
 *
 * Missing APNs or FCM settings never fail start-up: that platform is simply
 * disabled and a warning is returned for the log.
 */
import { normaliseZabbixServer } from './zabbix.js';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface ApnsConfig {
  /** Path to the .p8 signing key downloaded from the Apple developer portal. */
  keyPath: string;
  keyId: string;
  teamId: string;
  /** Bundle identifier of the iOS app; used as the APNs topic. */
  bundleId: string;
  /** false → api.sandbox.push.apple.com (development builds). */
  production: boolean;
  /** When true, Disaster problems use the `critical` interruption level + critical sound. */
  critical: boolean;
}

export interface FcmConfig {
  serviceAccountPath: string;
}

export interface RelayConfig {
  port: number;
  host: string;
  /** Shared secret the Zabbix webhook sends in `x-allclear-secret`. */
  webhookSecret: string;
  /** Normalised origins; `null` means any server may register. */
  allowedZabbixServers: string[] | null;
  /**
   * Zabbix host groups whose Disaster problems may ring through a silenced
   * phone. Empty means none may: Critical Alerts need this list and the
   * APNS_CRITICAL entitlement flag together. See eas.ts.
   */
  easHostGroups: string[];
  allowHttpZabbix: boolean;
  storePath: string;
  logLevel: LogLevel;
  /** Pretty-print logs (development). */
  prettyLogs: boolean;
  /**
   * Send a payload the OS draws by itself instead of a silent one the app
   * re-raises. Default false: silent pushes are what lets the device's own
   * per-severity switches suppress a notification at all. Set true when
   * guaranteed delivery matters more - the relay then applies the switches
   * itself before sending, and silencing by time of day is the phone's Focus
   * mode. See README.md section 4 for the trade-off.
   */
  visibleAlerts: boolean;
  apns: ApnsConfig | null;
  fcm: FcmConfig | null;
}

export interface LoadedConfig {
  config: RelayConfig;
  /** Non-fatal findings, e.g. a disabled platform. Log them at start-up. */
  warnings: string[];
}

export class ConfigError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const LOG_LEVELS: readonly LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
];
const MIN_SECRET_LENGTH = 16;

type Env = Record<string, string | undefined>;

function read(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Accepts true/false, 1/0, yes/no, on/off (case-insensitive). */
export function parseBoolean(value: string | undefined, fallback: boolean): boolean | null {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  return null;
}

function parsePort(value: string | undefined, problems: string[]): number {
  if (value === undefined) return 8080;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    problems.push(`PORT must be an integer between 1 and 65535 (got "${value}").`);
    return 8080;
  }
  return n;
}

function parseBool(env: Env, name: string, fallback: boolean, problems: string[]): boolean {
  const parsed = parseBoolean(read(env, name), fallback);
  if (parsed === null) {
    problems.push(`${name} must be true or false (got "${env[name]}").`);
    return fallback;
  }
  return parsed;
}

/** Comma-separated group names, exactly as they are spelled in Zabbix. */
function parseEasHostGroups(value: string | undefined): string[] {
  if (value === undefined) return [];
  const groups: string[] = [];
  for (const raw of value.split(',')) {
    const name = raw.trim();
    if (name !== '' && !groups.includes(name)) groups.push(name);
  }
  return groups;
}

function parseAllowedServers(
  value: string | undefined,
  allowHttp: boolean,
  problems: string[],
): string[] | null {
  if (value === undefined) return null;
  const origins: string[] = [];
  for (const raw of value.split(',')) {
    const entry = raw.trim();
    if (entry === '') continue;
    const normalised = normaliseZabbixServer(entry, { allowHttp: true });
    if (!normalised) {
      problems.push(`ALLOWED_ZABBIX_SERVERS entry "${entry}" is not a valid http(s) URL.`);
      continue;
    }
    if (normalised.startsWith('http:') && !allowHttp) {
      problems.push(
        `ALLOWED_ZABBIX_SERVERS entry "${entry}" uses http; set ALLOW_HTTP_ZABBIX=true or use https.`,
      );
      continue;
    }
    const origin = new URL(normalised).origin;
    if (!origins.includes(origin)) origins.push(origin);
  }
  if (origins.length === 0) {
    problems.push('ALLOWED_ZABBIX_SERVERS is set but contains no valid origins.');
    return null;
  }
  return origins;
}

function parseApns(env: Env, warnings: string[], problems: string[]): ApnsConfig | null {
  const keyPath = read(env, 'APNS_KEY_PATH');
  const keyId = read(env, 'APNS_KEY_ID');
  const teamId = read(env, 'APNS_TEAM_ID');
  const bundleId = read(env, 'APNS_BUNDLE_ID');
  const present = [keyPath, keyId, teamId, bundleId].filter((v) => v !== undefined).length;

  if (present === 0) {
    warnings.push(
      'APNs disabled: APNS_KEY_PATH, APNS_KEY_ID, APNS_TEAM_ID and APNS_BUNDLE_ID are not set. iOS devices will not receive pushes.',
    );
    return null;
  }
  if (present < 4) {
    const missing = [
      ['APNS_KEY_PATH', keyPath],
      ['APNS_KEY_ID', keyId],
      ['APNS_TEAM_ID', teamId],
      ['APNS_BUNDLE_ID', bundleId],
    ]
      .filter(([, v]) => v === undefined)
      .map(([name]) => name);
    warnings.push(`APNs disabled: missing ${missing.join(', ')}.`);
    return null;
  }

  return {
    keyPath: keyPath as string,
    keyId: keyId as string,
    teamId: teamId as string,
    bundleId: bundleId as string,
    production: parseBool(env, 'APNS_PRODUCTION', true, problems),
    critical: parseBool(env, 'APNS_CRITICAL', false, problems),
  };
}

function parseFcm(env: Env, warnings: string[]): FcmConfig | null {
  const serviceAccountPath = read(env, 'FCM_SERVICE_ACCOUNT_PATH');
  if (!serviceAccountPath) {
    warnings.push(
      'FCM disabled: FCM_SERVICE_ACCOUNT_PATH is not set. Android devices will not receive pushes.',
    );
    return null;
  }
  return { serviceAccountPath };
}

/**
 * Build the relay configuration from an environment map.
 * @throws ConfigError listing every fatal problem found.
 */
export function loadConfig(env: Env = process.env): LoadedConfig {
  const problems: string[] = [];
  const warnings: string[] = [];

  const port = parsePort(read(env, 'PORT'), problems);
  const host = read(env, 'HOST') ?? '0.0.0.0';

  const webhookSecret = read(env, 'ALLCLEAR_WEBHOOK_SECRET');
  if (!webhookSecret) {
    problems.push(
      'ALLCLEAR_WEBHOOK_SECRET is required. Generate one with `openssl rand -hex 32` and set the same value in the Zabbix {$ALLCLEAR.SECRET} macro.',
    );
  } else if (webhookSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`ALLCLEAR_WEBHOOK_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }

  const allowHttpZabbix = parseBool(env, 'ALLOW_HTTP_ZABBIX', false, problems);
  const allowedZabbixServers = parseAllowedServers(
    read(env, 'ALLOWED_ZABBIX_SERVERS'),
    allowHttpZabbix,
    problems,
  );

  const easHostGroups = parseEasHostGroups(read(env, 'EAS_HOST_GROUPS'));

  const storePath = read(env, 'STORE_PATH') ?? './data/devices.json';

  const rawLevel = (read(env, 'LOG_LEVEL') ?? 'info').toLowerCase();
  let logLevel: LogLevel = 'info';
  if ((LOG_LEVELS as readonly string[]).includes(rawLevel)) {
    logLevel = rawLevel as LogLevel;
  } else {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')} (got "${rawLevel}").`);
  }

  const nodeEnv = read(env, 'NODE_ENV') ?? 'development';
  const prettyLogs = parseBool(env, 'LOG_PRETTY', nodeEnv !== 'production', problems);

  const visibleAlerts = parseBool(env, 'RELAY_VISIBLE_ALERTS', false, problems);

  const apns = parseApns(env, warnings, problems);
  const fcm = parseFcm(env, warnings);

  if (visibleAlerts) {
    warnings.push(
      'RELAY_VISIBLE_ALERTS=true: pushes carry alert text the OS draws before the app runs. The per-severity switches are applied here before sending; silencing by time of day is the Focus mode on the phone.',
    );
  }

  if (apns?.critical && easHostGroups.length === 0) {
    warnings.push(
      'APNS_CRITICAL=true but EAS_HOST_GROUPS is empty, so no event can qualify as critical and every Disaster will send as Time Sensitive. Set EAS_HOST_GROUPS to the transmitter groups that carry EAS.',
    );
  }
  if (!apns?.critical && easHostGroups.length > 0) {
    warnings.push(
      `EAS_HOST_GROUPS lists ${easHostGroups.length} group(s) but APNS_CRITICAL is false, so Disaster problems on them send as Time Sensitive. Apple granted the entitlement on 2026-11-20 and the build has carried it since 1.0.16, so set APNS_CRITICAL=true if those should ring a muted phone.`,
    );
  }

  if (allowHttpZabbix) {
    warnings.push(
      'ALLOW_HTTP_ZABBIX=true: session ids will be sent to Zabbix servers over plain http. Only use this on a trusted network.',
    );
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    config: {
      port,
      host,
      webhookSecret: webhookSecret as string,
      allowedZabbixServers,
      easHostGroups,
      allowHttpZabbix,
      storePath,
      logLevel,
      prettyLogs,
      visibleAlerts,
      apns,
      fcm,
    },
    warnings,
  };
}
