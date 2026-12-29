import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseBoolean } from '../src/config.js';

const SECRET = 'a-long-enough-shared-secret';

function load(env: Record<string, string | undefined>) {
  return loadConfig({ ALLCLEAR_WEBHOOK_SECRET: SECRET, ...env });
}

function problemsOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return [...err.problems];
    throw err;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('applies the documented defaults and disables both platforms with warnings', () => {
    const { config, warnings } = load({});
    expect(config).toMatchObject({
      port: 8080,
      host: '0.0.0.0',
      webhookSecret: SECRET,
      allowedZabbixServers: null,
      allowHttpZabbix: false,
      storePath: './data/devices.json',
      logLevel: 'info',
      apns: null,
      fcm: null,
    });
    expect(warnings.some((w) => w.startsWith('APNs disabled'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('FCM disabled'))).toBe(true);
  });

  it('requires ALLCLEAR_WEBHOOK_SECRET', () => {
    const problems = problemsOf({});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/ALLCLEAR_WEBHOOK_SECRET is required/);
  });

  it('rejects a short secret', () => {
    expect(problemsOf({ ALLCLEAR_WEBHOOK_SECRET: 'short' })[0]).toMatch(/at least 16 characters/);
  });

  it('collects every problem instead of failing on the first', () => {
    const problems = problemsOf({
      PORT: 'eighty',
      LOG_LEVEL: 'loud',
      ALLOW_HTTP_ZABBIX: 'maybe',
    });
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/PORT/);
    expect(problems.join('\n')).toMatch(/LOG_LEVEL/);
    expect(problems.join('\n')).toMatch(/ALLOW_HTTP_ZABBIX/);
    expect(problems.join('\n')).toMatch(/ALLCLEAR_WEBHOOK_SECRET/);
  });

  it('parses PORT, HOST, STORE_PATH and LOG_LEVEL', () => {
    const { config } = load({
      PORT: '9090',
      HOST: '127.0.0.1',
      STORE_PATH: '/data/devices.json',
      LOG_LEVEL: 'DEBUG',
    });
    expect(config).toMatchObject({
      port: 9090,
      host: '127.0.0.1',
      storePath: '/data/devices.json',
      logLevel: 'debug',
    });
  });

  it('rejects an out-of-range PORT', () => {
    expect(problemsOf({ ALLCLEAR_WEBHOOK_SECRET: SECRET, PORT: '70000' })[0]).toMatch(/PORT/);
    expect(problemsOf({ ALLCLEAR_WEBHOOK_SECRET: SECRET, PORT: '0' })[0]).toMatch(/PORT/);
  });

  describe('ALLOWED_ZABBIX_SERVERS', () => {
    it('normalises to unique origins', () => {
      const { config } = load({
        ALLOWED_ZABBIX_SERVERS:
          ' https://zabbix.example.com/zabbix/, https://zabbix.example.com ,https://monitor.example.net:8443/api_jsonrpc.php,,',
      });
      expect(config.allowedZabbixServers).toEqual([
        'https://zabbix.example.com',
        'https://monitor.example.net:8443',
      ]);
    });

    it('rejects http entries unless ALLOW_HTTP_ZABBIX=true', () => {
      const problems = problemsOf({
        ALLCLEAR_WEBHOOK_SECRET: SECRET,
        ALLOWED_ZABBIX_SERVERS: 'http://zabbix.example.com',
      });
      expect(problems.join('\n')).toMatch(/uses http/);

      const { config } = load({
        ALLOWED_ZABBIX_SERVERS: 'http://zabbix.example.com',
        ALLOW_HTTP_ZABBIX: 'true',
      });
      expect(config.allowedZabbixServers).toEqual(['http://zabbix.example.com']);
      expect(config.allowHttpZabbix).toBe(true);
    });

    it('rejects entries that are not URLs', () => {
      const problems = problemsOf({
        ALLCLEAR_WEBHOOK_SECRET: SECRET,
        ALLOWED_ZABBIX_SERVERS: 'zabbix.example.com',
      });
      expect(problems.join('\n')).toMatch(/not a valid http\(s\) URL/);
    });
  });

  describe('APNs', () => {
    const full = {
      APNS_KEY_PATH: '/keys/AuthKey_ABC123DEFG.p8',
      APNS_KEY_ID: 'ABC123DEFG',
      APNS_TEAM_ID: 'TEAM123456',
      APNS_BUNDLE_ID: 'org.example.allclear',
    };

    it('is enabled when all four settings are present, production by default, critical off', () => {
      const { config, warnings } = load(full);
      expect(config.apns).toEqual({
        keyPath: full.APNS_KEY_PATH,
        keyId: full.APNS_KEY_ID,
        teamId: full.APNS_TEAM_ID,
        bundleId: full.APNS_BUNDLE_ID,
        production: true,
        critical: false,
      });
      expect(warnings.some((w) => w.startsWith('APNs disabled'))).toBe(false);
    });

    it('honours APNS_PRODUCTION and APNS_CRITICAL', () => {
      const { config } = load({ ...full, APNS_PRODUCTION: 'false', APNS_CRITICAL: 'yes' });
      expect(config.apns).toMatchObject({ production: false, critical: true });
    });

    it('is disabled with a warning naming the missing settings, never a crash', () => {
      const { config, warnings } = load({
        APNS_KEY_PATH: full.APNS_KEY_PATH,
        APNS_KEY_ID: full.APNS_KEY_ID,
      });
      expect(config.apns).toBeNull();
      const warning = warnings.find((w) => w.startsWith('APNs disabled'));
      expect(warning).toMatch(/APNS_TEAM_ID/);
      expect(warning).toMatch(/APNS_BUNDLE_ID/);
      expect(warning).not.toMatch(/APNS_KEY_PATH/);
    });
  });

  describe('FCM', () => {
    it('is enabled by FCM_SERVICE_ACCOUNT_PATH', () => {
      const { config, warnings } = load({ FCM_SERVICE_ACCOUNT_PATH: '/keys/firebase.json' });
      expect(config.fcm).toEqual({ serviceAccountPath: '/keys/firebase.json' });
      expect(warnings.some((w) => w.startsWith('FCM disabled'))).toBe(false);
    });
  });

  describe('logging', () => {
    it('pretty-prints outside production unless LOG_PRETTY says otherwise', () => {
      expect(load({}).config.prettyLogs).toBe(true);
      expect(load({ NODE_ENV: 'production' }).config.prettyLogs).toBe(false);
      expect(load({ NODE_ENV: 'production', LOG_PRETTY: 'true' }).config.prettyLogs).toBe(true);
      expect(load({ LOG_PRETTY: 'off' }).config.prettyLogs).toBe(false);
    });
  });

  it('warns when plain-http Zabbix is allowed', () => {
    const { warnings } = load({ ALLOW_HTTP_ZABBIX: '1' });
    expect(warnings.some((w) => w.startsWith('ALLOW_HTTP_ZABBIX=true'))).toBe(true);
  });

  describe('RELAY_VISIBLE_ALERTS', () => {
    it('defaults to silent pushes so device-side filtering works', () => {
      const { config, warnings } = load({});
      expect(config.visibleAlerts).toBe(false);
      expect(warnings.some((w) => w.startsWith('RELAY_VISIBLE_ALERTS=true'))).toBe(false);
    });

    it('warns that quiet hours stop applying when it is turned on', () => {
      const { config, warnings } = load({ RELAY_VISIBLE_ALERTS: 'true' });
      expect(config.visibleAlerts).toBe(true);
      expect(warnings.some((w) => w.startsWith('RELAY_VISIBLE_ALERTS=true'))).toBe(true);
    });

    it('rejects a value that is neither true nor false', () => {
      expect(
        problemsOf({ ALLCLEAR_WEBHOOK_SECRET: SECRET, RELAY_VISIBLE_ALERTS: 'sometimes' })[0],
      ).toMatch(/RELAY_VISIBLE_ALERTS/);
    });
  });
});

describe('parseBoolean', () => {
  it('accepts the usual spellings', () => {
    for (const v of ['true', 'TRUE', '1', 'yes', 'on']) expect(parseBoolean(v, false)).toBe(true);
    for (const v of ['false', 'False', '0', 'no', 'off']) expect(parseBoolean(v, true)).toBe(false);
  });
  it('falls back when unset and returns null when unrecognised', () => {
    expect(parseBoolean(undefined, true)).toBe(true);
    expect(parseBoolean('sometimes', true)).toBeNull();
  });
});

describe('Uptime Kuma backstop config', () => {
  it('is off by default', () => {
    const { config } = load({});
    expect(config).toMatchObject({
      uptimeKumaSecret: null,
      uptimeKumaEasMonitors: [],
      uptimeKumaMonitors: [],
      uptimeKumaRecipients: [],
    });
  });

  it('parses the two lists, trimming and de-duplicating', () => {
    const { config } = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_EAS_MONITORS: ' Transmitter A , Transmitter B ,,Transmitter A ',
      UPTIME_KUMA_RECIPIENTS: 'ada, ben',
    });
    expect(config.uptimeKumaEasMonitors).toEqual(['Transmitter A', 'Transmitter B']);
    expect(config.uptimeKumaRecipients).toEqual(['ada', 'ben']);
  });

  // Same rule as ALLCLEAR_WEBHOOK_SECRET: this one guards a path that can ring
  // through a silenced phone, so it has no business being weaker.
  it('rejects a short secret', () => {
    const problems = problemsOf({
      ALLCLEAR_WEBHOOK_SECRET: SECRET,
      UPTIME_KUMA_SECRET: 'short',
    });
    expect(problems.some((x) => /UPTIME_KUMA_SECRET must be at least 16 characters/.test(x))).toBe(
      true,
    );
  });

  it('warns when the secret is set but both lists are empty', () => {
    const { warnings } = load({ UPTIME_KUMA_SECRET: 'kuma-shared-secret' });
    expect(warnings.some((w) => w.includes('are empty'))).toBe(true);
  });

  it('does not warn about an empty EAS list when the non-critical list has entries', () => {
    const { warnings } = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_MONITORS: 'Office printer',
      UPTIME_KUMA_RECIPIENTS: 'ada',
    });
    expect(warnings.some((w) => w.includes('are empty'))).toBe(false);
  });

  // The non-critical list must not quietly need the entitlement flag.
  it('only ties APNS_CRITICAL to the EAS list', () => {
    const standardOnly = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_MONITORS: 'Office printer',
      UPTIME_KUMA_RECIPIENTS: 'ada',
    });
    expect(standardOnly.warnings.some((w) => w.includes('APNS_CRITICAL is false'))).toBe(false);

    const withEas = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_EAS_MONITORS: 'Transmitter A',
      UPTIME_KUMA_RECIPIENTS: 'ada',
    });
    expect(withEas.warnings.some((w) => w.includes('APNS_CRITICAL is false'))).toBe(true);
  });

  it('warns when a name sits on both lists, because EAS silently wins', () => {
    const { warnings } = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_EAS_MONITORS: 'Transmitter A',
      UPTIME_KUMA_MONITORS: ' transmitter a ',
      UPTIME_KUMA_RECIPIENTS: 'ada',
    });
    expect(warnings.some((w) => w.includes('on both'))).toBe(true);
  });

  it('warns when monitors are listed but the route is disabled', () => {
    for (const env of [
      { UPTIME_KUMA_EAS_MONITORS: 'Transmitter A' },
      { UPTIME_KUMA_MONITORS: 'Office printer' },
    ]) {
      const { warnings } = load(env);
      expect(warnings.some((w) => w.includes('UPTIME_KUMA_SECRET is unset'))).toBe(true);
    }
  });

  it('warns when nobody is configured to receive the alerts', () => {
    const { warnings } = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_EAS_MONITORS: 'Transmitter A',
    });
    expect(warnings.some((w) => w.includes('UPTIME_KUMA_RECIPIENTS is empty'))).toBe(true);
  });

  // The backstop exists to ring a muted phone; without the entitlement flag it
  // can only manage Time Sensitive, which is worth saying out loud.
  it('warns when the entitlement flag is off', () => {
    const { warnings } = load({
      UPTIME_KUMA_SECRET: 'kuma-shared-secret',
      UPTIME_KUMA_EAS_MONITORS: 'Transmitter A',
      UPTIME_KUMA_RECIPIENTS: 'ada',
    });
    expect(warnings.some((w) => w.includes('APNS_CRITICAL is false'))).toBe(true);
  });
});
