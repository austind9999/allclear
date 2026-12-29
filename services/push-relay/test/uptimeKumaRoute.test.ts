import { afterEach, describe, expect, it } from 'vitest';
import { ADA, SERVER_A, makeApp, register } from './helpers.js';
import type { TestApp } from './helpers.js';

const APNS_TOKEN = 'a'.repeat(64);
const KUMA_SECRET = 'kuma-shared-secret';
const MONITOR = 'Transmitter A';

let current: TestApp | null = null;

function open(...args: Parameters<typeof makeApp>): TestApp {
  current = makeApp(...args);
  return current;
}

/** A relay configured for the backstop, with one of Ada's devices registered. */
async function armed(overrides: Parameters<typeof makeApp>[0] = {}): Promise<TestApp> {
  const t = open({
    uptimeKumaSecret: KUMA_SECRET,
    uptimeKumaEasMonitors: [MONITOR],
    uptimeKumaRecipients: [ADA.username],
    apnsCritical: true,
    allowedZabbixServers: [SERVER_A],
    ...overrides,
  });
  await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', zabbixServer: SERVER_A });
  return t;
}

function kuma(
  t: TestApp,
  body: Record<string, unknown>,
  secret: string | null = KUMA_SECRET,
): Promise<{ statusCode: number; json: () => Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (secret !== null) headers['x-allclear-secret'] = secret;
  return t.app.inject({ method: 'POST', url: '/notify/uptime-kuma', headers, payload: body });
}

const down = { monitor: { name: MONITOR }, heartbeat: { status: 0 }, msg: 'ECONNREFUSED' };

afterEach(async () => {
  if (current) await current.app.close();
  current = null;
});

describe('POST /notify/uptime-kuma', () => {
  it('is not registered at all when no secret is configured', async () => {
    const t = open({ uptimeKumaEasMonitors: [MONITOR], uptimeKumaRecipients: [ADA.username] });
    const res = await kuma(t, down);
    expect(res.statusCode).toBe(404);
  });

  it('rejects a wrong or missing secret', async () => {
    const t = await armed();
    expect((await kuma(t, down, 'wrong')).statusCode).toBe(401);
    expect((await kuma(t, down, null)).statusCode).toBe(401);
    expect(t.ios.calls).toHaveLength(0);
  });

  it('sends a critical push for an allowlisted monitor going down', async () => {
    const t = await armed();
    const res = await kuma(t, down);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sent: 1, failed: 0 });
    expect(t.ios.calls).toHaveLength(1);
    const sent = t.ios.calls[0]?.notification;
    expect(sent).toMatchObject({ severity: 5, status: 'PROBLEM', easCritical: true });
    expect(sent?.title).toBe(MONITOR);
  });

  // The gate. A name in the body is an assertion by whoever holds the secret;
  // only the relay's own list can grant Critical.
  it('ignores a monitor that is not on the allowlist, and sends nothing', async () => {
    const t = await armed();
    const res = await kuma(t, { monitor: { name: 'Office printer' }, heartbeat: { status: 0 } });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sent: 0, ignored: 'not_allowlisted' });
    expect(t.ios.calls).toHaveLength(0);
  });

  it('does not let a near-miss name inherit Critical', async () => {
    const t = await armed();
    const res = await kuma(t, {
      monitor: { name: `${MONITOR} - decommissioned` },
      heartbeat: { status: 0 },
    });

    expect(res.json()).toMatchObject({ ignored: 'not_allowlisted' });
    expect(t.ios.calls).toHaveLength(0);
  });

  it('fails closed when the allowlist is empty', async () => {
    const t = await armed({ uptimeKumaEasMonitors: [] });
    const res = await kuma(t, down);

    expect(res.json()).toMatchObject({ ignored: 'not_allowlisted' });
    expect(t.ios.calls).toHaveLength(0);
  });

  // 200 rather than 4xx: Uptime Kuma retries on an error status, and a beat we
  // meant to ignore is not an error.
  it('answers 200 and sends nothing for pending and maintenance beats', async () => {
    const t = await armed();
    for (const status of [2, 3]) {
      const res = await kuma(t, { monitor: { name: MONITOR }, heartbeat: { status } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ignored: 'not_up_or_down' });
    }
    expect(t.ios.calls).toHaveLength(0);
  });

  it('answers 200 and sends nothing when the body carries no monitor name', async () => {
    const t = await armed();
    const res = await kuma(t, { heartbeat: { status: 0 } });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ignored: 'no_monitor_name' });
    expect(t.ios.calls).toHaveLength(0);
  });

  it('sends a recovery, which stays quiet because only a new Disaster is loud', async () => {
    const t = await armed();
    const res = await kuma(t, { monitor: { name: MONITOR }, heartbeat: { status: 1 } });

    expect(res.json()).toMatchObject({ sent: 1 });
    expect(t.ios.calls[0]?.notification).toMatchObject({ status: 'RESOLVED', severity: 5 });
  });

  it('accepts the flat custom-body shape', async () => {
    const t = await armed();
    const res = await kuma(t, { monitorName: MONITOR, status: 'down' });

    expect(res.json()).toMatchObject({ sent: 1 });
    expect(t.ios.calls).toHaveLength(1);
  });

  // Uptime Kuma re-sends on every failed beat when configured to; a transmitter
  // should ring once, not once per retry.
  it('dedupes repeated down-beats for the same monitor', async () => {
    const t = await armed();
    await kuma(t, down);
    await kuma(t, down);

    expect(t.ios.calls).toHaveLength(1);
  });

  it('delivers to every configured recipient', async () => {
    const t = await armed({ uptimeKumaRecipients: [ADA.username] });
    await register(t, {
      deviceToken: 'b'.repeat(64),
      platform: 'ios',
      zabbixServer: SERVER_A,
      sessionid: 'ada-session',
    });

    const res = await kuma(t, down);
    expect(res.json()).toMatchObject({ sent: 2 });
  });

  it('accepts the alert but reaches nobody when no recipients are configured', async () => {
    const t = await armed({ uptimeKumaRecipients: [] });
    const res = await kuma(t, down);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sent: 0, failed: 0 });
    expect(t.ios.calls).toHaveLength(0);
  });
});

describe('GET /healthz uptimeKuma block', () => {
  it('reports the backstop as off on an unconfigured relay', async () => {
    const t = open({});
    const res = await t.app.inject({ method: 'GET', url: '/healthz' });

    expect(res.json()).toMatchObject({
      uptimeKuma: { enabled: false, easMonitors: 0, standardMonitors: 0, recipients: 0 },
    });
  });

  // Counts, not names: the names are the EAS allowlist and this endpoint is
  // polled by whatever is watching the relay.
  it('reports counts rather than monitor names when armed', async () => {
    const t = await armed();
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      uptimeKuma: unknown;
    };

    expect(body.uptimeKuma).toEqual({
      enabled: true,
      easMonitors: 1,
      standardMonitors: 0,
      recipients: 1,
    });
    expect(JSON.stringify(body)).not.toContain(MONITOR);
  });
});

describe('the non-critical tier', () => {
  const STANDARD = 'Office printer';

  it('delivers a listed monitor without easCritical, so it cannot ring a muted phone', async () => {
    const t = await armed({ uptimeKumaMonitors: [STANDARD] });
    const res = await kuma(t, { monitor: { name: STANDARD }, heartbeat: { status: 0 } });

    expect(res.json()).toMatchObject({ sent: 1 });
    const sent = t.ios.calls[0]?.notification;
    expect(sent).toMatchObject({ severity: 5, status: 'PROBLEM' });
    expect(sent?.easCritical).toBeUndefined();
  });

  it('still carries easCritical for a monitor on the EAS list', async () => {
    const t = await armed({ uptimeKumaMonitors: [STANDARD] });
    await kuma(t, down);

    expect(t.ios.calls[0]?.notification).toMatchObject({ easCritical: true });
  });

  // The second list widens what is delivered, never what is critical.
  it('leaves a monitor on neither list ignored', async () => {
    const t = await armed({ uptimeKumaMonitors: [STANDARD] });
    const res = await kuma(t, { monitor: { name: 'Unlisted' }, heartbeat: { status: 0 } });

    expect(res.json()).toMatchObject({ ignored: 'not_allowlisted' });
    expect(t.ios.calls).toHaveLength(0);
  });
});
