import { afterEach, describe, expect, it } from 'vitest';
import { DedupeWindow } from '../src/dedupe.js';
import { TokenBucketLimiter } from '../src/rateLimit.js';
import { sha256 } from '../src/store.js';
import { ADA, BEN, SECRET, SERVER_A, SERVER_B, makeApp, notify, register } from './helpers.js';
import type { TestApp } from './helpers.js';

const APNS_TOKEN = 'a'.repeat(64);
const APNS_TOKEN_2 = 'b'.repeat(64);
const FCM_TOKEN = 'fcm:token-for-ada_android-device';
const BEN_TOKEN = 'c'.repeat(64);

let current: TestApp | null = null;

function open(...args: Parameters<typeof makeApp>): TestApp {
  current = makeApp(...args);
  return current;
}

afterEach(async () => {
  if (current) await current.app.close();
  current = null;
});

describe('GET /healthz', () => {
  it('reports which platforms are configured', async () => {
    const t = open({ platforms: ['ios'] });
    const res = await t.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, apns: true, fcm: false });
  });

  it('reports both platforms when both senders exist', async () => {
    const t = open();
    const res = await t.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.json()).toMatchObject({ ok: true, apns: true, fcm: true });
  });

  it('reports the running build so a deploy can be confirmed without reading logs', async () => {
    const t = open();
    const { build } = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    // version comes from this package's own package.json, not a literal, so
    // assert it was actually read rather than pinning the number.
    expect(build.version).toEqual(expect.any(String));
    expect(build.version).not.toBe('unknown');
    expect(Number.isNaN(Date.parse(build.startedAt))).toBe(false);
  });

  it('reports sha null when the image was built without one, rather than guessing', async () => {
    const before = process.env.ALLCLEAR_BUILD_SHA;
    delete process.env.ALLCLEAR_BUILD_SHA;
    try {
      const t = open();
      const { build } = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
      expect(build.sha).toBeNull();
    } finally {
      if (before === undefined) delete process.env.ALLCLEAR_BUILD_SHA;
      else process.env.ALLCLEAR_BUILD_SHA = before;
    }
  });

  it('reports the sha the image was built with', async () => {
    const before = process.env.ALLCLEAR_BUILD_SHA;
    process.env.ALLCLEAR_BUILD_SHA = '  deadbee  ';
    try {
      const t = open();
      const { build } = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
      expect(build.sha).toBe('deadbee');
    } finally {
      if (before === undefined) delete process.env.ALLCLEAR_BUILD_SHA;
      else process.env.ALLCLEAR_BUILD_SHA = before;
    }
  });

  it('treats a blank sha as absent', async () => {
    const before = process.env.ALLCLEAR_BUILD_SHA;
    process.env.ALLCLEAR_BUILD_SHA = '   ';
    try {
      const t = open();
      const { build } = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
      expect(build.sha).toBeNull();
    } finally {
      if (before === undefined) delete process.env.ALLCLEAR_BUILD_SHA;
      else process.env.ALLCLEAR_BUILD_SHA = before;
    }
  });
});

describe('/notify scoping', () => {
  // The wildcard is the only path able to deliver a push to a device it was not
  // meant for: same username, different Zabbix server, two different people.
  it('scopes to the allowlist when the webhook sends no server', async () => {
    const t = open({ allowedZabbixServers: [SERVER_A] });
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', zabbixServer: SERVER_A });
    await register(t, {
      deviceToken: APNS_TOKEN_2,
      platform: 'ios',
      zabbixServer: SERVER_B,
      sessionid: 'ada-session',
    });

    const res = await notify(t, { recipient: ADA.username });
    expect(res.statusCode).toBe(200);
    // only the device on the allowed origin, not the same username elsewhere
    expect(res.json().sent).toBe(1);
    expect(t.ios.calls.map((c) => c.deviceToken)).toEqual([APNS_TOKEN]);
  });

  it('still honours an explicit server over the allowlist', async () => {
    // the allowlist holds ORIGINS; SERVER_B carries a path, so name its origin
    const t = open({ allowedZabbixServers: [SERVER_A, new URL(SERVER_B).origin] });
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', zabbixServer: SERVER_A });
    await register(t, {
      deviceToken: APNS_TOKEN_2,
      platform: 'ios',
      zabbixServer: SERVER_B,
      sessionid: 'ada-session',
    });

    const res = await notify(t, { recipient: ADA.username, server: SERVER_B });
    expect(res.statusCode).toBe(200);
    expect(t.ios.calls.map((c) => c.deviceToken)).toEqual([APNS_TOKEN_2]);
  });

  it('keeps matching every origin when no allowlist is configured', async () => {
    // The documented single-server shape: {$ZABBIX.URL} unset AND no allowlist.
    // Supported, warned about, and unchanged - this is what must not break.
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', zabbixServer: SERVER_A });
    await register(t, {
      deviceToken: APNS_TOKEN_2,
      platform: 'ios',
      zabbixServer: SERVER_B,
      sessionid: 'ada-session',
    });

    const res = await notify(t, { recipient: ADA.username });
    expect(res.statusCode).toBe(200);
    expect(res.json().sent).toBe(2);
  });
});

describe('GET /healthz', () => {
  it('reports an unrestricted relay', async () => {
    const t = open();
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(body.zabbixServers).toEqual({ restricted: false, count: 0 });
  });

  it('reports how many origins are allowed, never which', async () => {
    const t = open({ allowedZabbixServers: [SERVER_A, SERVER_B] });
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(body.zabbixServers).toEqual({ restricted: true, count: 2 });
    expect(JSON.stringify(body)).not.toContain(SERVER_A);
  });

  it('reports Critical Alerts off when no APNs block is configured', async () => {
    const t = open();
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(body.eas).toEqual({ critical: false, groups: 0 });
  });

  it('reports how many EAS host groups are configured, never which', async () => {
    const t = open({ apnsCritical: true, easHostGroups: ['EAS Transmitters', 'EAS Encoders'] });
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(body.eas).toEqual({ critical: true, groups: 2 });
    expect(JSON.stringify(body)).not.toContain('EAS Transmitters');
  });

  it('exposes the entitlement-on-but-no-groups state that silently downgrades every Disaster', async () => {
    const t = open({ apnsCritical: true, easHostGroups: [] });
    const body = (await t.app.inject({ method: 'GET', url: '/healthz' })).json();
    // Nothing else about this relay looks wrong, which is exactly why it needs
    // a trigger: no event can qualify, so Critical Alerts never fire.
    expect(body.eas).toEqual({ critical: true, groups: 0 });
  });
});

describe('POST /devices', () => {
  it('registers a device after Zabbix confirms the session', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      sessionid: 'ada-session',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ registered: true });
    expect(t.verifier.calls).toEqual([{ server: SERVER_A, sessionid: 'ada-session' }]);

    const record = t.store.get(APNS_TOKEN);
    expect(record).toBeDefined();
    expect(record).toMatchObject({
      platform: 'ios',
      deviceToken: APNS_TOKEN,
      zabbixServer: SERVER_A,
      username: ADA.username,
      userid: ADA.userid,
      sessionHash: sha256('ada-session'),
    });
    // The session id itself is never stored.
    expect(JSON.stringify(record)).not.toContain('ada-session');
    expect(record).not.toHaveProperty('sessionid');
  });

  it('normalises the server URL (trailing slash, api_jsonrpc.php)', async () => {
    const t = open();
    await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'https://zabbix.example.com/api_jsonrpc.php',
    });
    expect(t.store.get(APNS_TOKEN)?.zabbixServer).toBe('https://zabbix.example.com');
    expect(t.verifier.calls[0]?.server).toBe('https://zabbix.example.com');
  });

  it('rejects a body that fails the schema with 400', async () => {
    const t = open();
    const res = await t.app.inject({
      method: 'POST',
      url: '/devices',
      payload: {
        deviceToken: APNS_TOKEN,
        platform: 'windows',
        zabbixServer: SERVER_A,
        sessionid: 'ada-session',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(t.verifier.calls).toHaveLength(0);
    expect(t.store.size).toBe(0);
  });

  it('rejects an unusable server URL with 400', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'not a url at all',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_server');
  });

  it('answers 403 when Zabbix does not accept the session', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      sessionid: 'expired-session',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('invalid_session');
    expect(t.store.size).toBe(0);
  });

  // The app's demo mode reports a placeholder host that does not resolve, so a
  // session against it can never be verified. Without this the App Review
  // tester's "Send a test notification" cannot work at all.
  it('registers a demo device without contacting Zabbix', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'https://zabbix.demo.example',
      sessionid: 'demo-session',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ registered: true });
    // never reaches out for a host that does not exist
    expect(t.verifier.calls).toHaveLength(0);
    expect(t.store.get(APNS_TOKEN)).toMatchObject({
      zabbixServer: 'https://zabbix.demo.example',
      username: 'demo@zabbix.demo.example',
      userid: 'demo',
    });
  });

  it('lets a demo device through even with an allowlist set', async () => {
    const t = open({ allowedZabbixServers: ['https://zabbix.example.com'] });
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'https://zabbix.demo.example/',
      sessionid: 'demo-session',
    });
    expect(res.statusCode).toBe(200);
    expect(t.verifier.calls).toHaveLength(0);
  });

  it('does not treat a lookalike of the demo host as the demo', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'https://zabbix.demo.example.evil.test',
      sessionid: 'ada-session',
    });
    // falls through to the normal path, which verifies
    expect(t.verifier.calls).toHaveLength(1);
    expect(res.statusCode).toBe(200);
    expect(t.store.get(APNS_TOKEN)?.username).toBe(ADA.username);
  });

  it('answers 403 for a server outside ALLOWED_ZABBIX_SERVERS', async () => {
    const t = open({ allowedZabbixServers: ['https://zabbix.example.com'] });
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: SERVER_B,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('server_not_allowed');
    // Never contacts a server it does not serve.
    expect(t.verifier.calls).toHaveLength(0);
  });

  it('answers 403 for a plain-http server unless ALLOW_HTTP_ZABBIX', async () => {
    const t = open();
    const res = await register(t, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'http://zabbix.example.com',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('server_not_allowed');
    await t.app.close();

    const t2 = open({ allowHttpZabbix: true });
    const ok = await register(t2, {
      deviceToken: APNS_TOKEN,
      platform: 'ios',
      zabbixServer: 'http://zabbix.example.com',
    });
    expect(ok.statusCode).toBe(200);
  });

  it('answers 502 when the Zabbix server cannot be reached', async () => {
    const t = open({ unreachable: true });
    const res = await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('zabbix_unreachable');
  });

  it('re-registration keeps registeredAt and refreshes lastSeenAt', async () => {
    let t0 = new Date('2026-09-05T10:00:00Z');
    const t = open({ now: () => t0 });
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    t0 = new Date('2026-09-05T11:00:00Z');
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    expect(t.store.size).toBe(1);
    expect(t.store.get(APNS_TOKEN)).toMatchObject({
      registeredAt: '2026-09-05T10:00:00.000Z',
      lastSeenAt: '2026-09-05T11:00:00.000Z',
    });
  });
});

describe('DELETE /devices/:token', () => {
  it('removes the device and answers 204 (also for unknown tokens)', async () => {
    const t = open();
    await register(t, { deviceToken: FCM_TOKEN, platform: 'android' });
    expect(t.store.size).toBe(1);

    const res = await t.app.inject({
      method: 'DELETE',
      url: `/devices/${encodeURIComponent(FCM_TOKEN)}`,
    });
    expect(res.statusCode).toBe(204);
    expect(t.store.size).toBe(0);

    const again = await t.app.inject({
      method: 'DELETE',
      url: `/devices/${encodeURIComponent(FCM_TOKEN)}`,
    });
    expect(again.statusCode).toBe(204);
  });
});

describe('POST /devices - rate limit', () => {
  it('caps registrations per address with 429 and a retry-after header', async () => {
    let now = 1_000_000;
    const t = open({ registerLimiter: new TokenBucketLimiter(2, 60_000, () => now) });
    expect((await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' })).statusCode).toBe(200);
    expect((await register(t, { deviceToken: APNS_TOKEN_2, platform: 'ios' })).statusCode).toBe(
      200,
    );

    const limited = await register(t, { deviceToken: BEN_TOKEN, platform: 'ios' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // Rejected before the session is verified, so nobody can probe Zabbix with it.
    expect(t.verifier.calls).toHaveLength(2);
    expect(t.store.size).toBe(2);

    now += 60_000;
    expect((await register(t, { deviceToken: BEN_TOKEN, platform: 'ios' })).statusCode).toBe(200);
  });
});

describe('POST /notify - authentication', () => {
  it('rejects a missing secret with 401 and sends nothing', async () => {
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    const res = await notify(t, {}, null);
    expect(res.statusCode).toBe(401);
    expect(t.ios.calls).toHaveLength(0);
  });

  it('rejects a wrong secret with 401 and sends nothing', async () => {
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    const res = await notify(t, {}, `${SECRET}x`);
    expect(res.statusCode).toBe(401);
    expect(t.ios.calls).toHaveLength(0);
  });

  it('checks the secret before validating the body, so the schema cannot be probed without it', async () => {
    const t = open();
    // Missing every required field. With the secret this would be a 400 that
    // names the first missing one; without it, it must be a 401 and nothing else.
    const res = await t.app.inject({ method: 'POST', url: '/notify', payload: { eventid: '1' } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('unauthorized');
  });

  it('rate-limits with 429 and a retry-after header', async () => {
    let now = 1_000_000;
    const t = open({ notifyLimiter: new TokenBucketLimiter(2, 60_000, () => now) });
    expect((await notify(t, { eventid: '1' })).statusCode).toBe(200);
    expect((await notify(t, { eventid: '2' })).statusCode).toBe(200);
    const limited = await notify(t, { eventid: '3' });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    now += 60_000;
    expect((await notify(t, { eventid: '4' })).statusCode).toBe(200);
  });

  it('rate-limits wrong-secret attempts per address, before the secret is compared', async () => {
    let now = 1_000_000;
    const t = open({ attemptLimiter: new TokenBucketLimiter(2, 60_000, () => now) });
    expect((await notify(t, {}, 'wrong-1')).statusCode).toBe(401);
    expect((await notify(t, {}, 'wrong-2')).statusCode).toBe(401);

    const limited = await notify(t, {}, 'wrong-3');
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // The valid secret is blocked too while the address is in penalty.
    expect((await notify(t, { eventid: '5' })).statusCode).toBe(429);
    expect(t.ios.calls).toHaveLength(0);

    now += 60_000;
    expect((await notify(t, { eventid: '6' })).statusCode).toBe(200);
  });

  it('does not charge the per-address budget for requests that carry the right secret', async () => {
    const now = 1_000_000;
    const t = open({ attemptLimiter: new TokenBucketLimiter(2, 60_000, () => now) });
    // Well past the 2-per-minute attempt budget: an authenticated Zabbix server
    // is governed by the per-secret limiter only.
    for (let i = 0; i < 6; i++) {
      expect((await notify(t, { eventid: `ok-${i}` })).statusCode).toBe(200);
    }
  });
});

describe('POST /notify - routing', () => {
  async function seed(t: TestApp): Promise<void> {
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', sessionid: 'ada-session' });
    await register(t, { deviceToken: FCM_TOKEN, platform: 'android', sessionid: 'ada-session' });
    await register(t, { deviceToken: BEN_TOKEN, platform: 'ios', sessionid: 'ben-session' });
  }

  it("sends to every device of the recipient and none of anyone else's", async () => {
    const t = open();
    await seed(t);

    const res = await notify(t, { recipient: ADA.username });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sent: 2, failed: 0 });
    expect(t.ios.tokens()).toEqual([APNS_TOKEN]);
    expect(t.android.tokens()).toEqual([FCM_TOKEN]);
  });

  // The relay decides whether an event may ring through a silenced phone, from
  // its own EAS_HOST_GROUPS. The webhook only reports which groups the event
  // came from; it cannot assert the verdict.
  it('marks a Disaster from a configured EAS group as critical-eligible', async () => {
    const t = open({ easHostGroups: ['Transmitters'] });
    await seed(t);

    await notify(t, {
      recipient: ADA.username,
      severity: 'Disaster',
      status: '1',
      groups: 'KXYZ, Transmitters',
    });
    expect(t.ios.calls[0]?.notification.easCritical).toBe(true);
  });

  it('leaves a Disaster from any other group ineligible', async () => {
    const t = open({ easHostGroups: ['Transmitters'] });
    await seed(t);

    await notify(t, {
      recipient: ADA.username,
      severity: 'Disaster',
      status: '1',
      groups: 'Printers & copiers',
    });
    expect(t.ios.calls[0]?.notification.easCritical).toBeUndefined();
  });

  it('leaves every event ineligible when no EAS groups are configured', async () => {
    const t = open();
    await seed(t);

    await notify(t, {
      recipient: ADA.username,
      severity: 'Disaster',
      status: '1',
      groups: 'Transmitters',
    });
    expect(t.ios.calls[0]?.notification.easCritical).toBeUndefined();
  });

  it('passes the parsed notification to the sender', async () => {
    const t = open();
    await seed(t);

    await notify(t, {
      recipient: BEN.username,
      eventid: '777',
      hostname: 'core-sw-01',
      severity: 'High',
      status: '1',
      subject: 'High — core-sw-01',
      message: 'Uplink port down',
      boardHint: 'KQRS',
    });
    expect(t.ios.calls).toHaveLength(1);
    expect(t.ios.calls[0]?.notification).toEqual({
      title: 'High — core-sw-01',
      body: 'Uplink port down',
      eventid: '777',
      hostname: 'core-sw-01',
      severity: 4,
      status: 'PROBLEM',
      boardHint: 'KQRS',
      // Resolved per device at send time. This device chose no tone, so it
      // gets the system sound - and it is a High anyway, which is never
      // critical, so the sound is unused.
      criticalSound: 'default',
    });
  });

  it("maps Zabbix's {EVENT.VALUE} '0' to RESOLVED and falls back to the hostname as title", async () => {
    const t = open();
    await seed(t);
    await notify(t, { recipient: BEN.username, status: '0', subject: '   ', message: '' });
    expect(t.ios.calls[0]?.notification).toMatchObject({
      status: 'RESOLVED',
      title: 'kxyz-tx-01',
      body: '',
    });
  });

  it('answers 200 { sent: 0 } for a recipient with no devices', async () => {
    const t = open();
    await seed(t);
    const res = await notify(t, { recipient: 'chidi.okoro' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sent: 0, failed: 0 });
  });

  it('limits to devices registered against the given server', async () => {
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios', zabbixServer: SERVER_A });
    await register(t, { deviceToken: APNS_TOKEN_2, platform: 'ios', zabbixServer: SERVER_B });

    const res = await notify(t, { server: 'https://monitor.example.net/zabbix/' });
    expect(res.json()).toEqual({ sent: 1, failed: 0 });
    expect(t.ios.tokens()).toEqual([APNS_TOKEN_2]);

    t.ios.calls.length = 0;
    const both = await notify(t, { eventid: '90002' });
    expect(both.json()).toEqual({ sent: 2, failed: 0 });
  });

  it('counts a platform without a configured sender as failed', async () => {
    const t = open({ platforms: ['ios'] });
    await seed(t);
    const res = await notify(t, { recipient: ADA.username });
    expect(res.json()).toEqual({ sent: 1, failed: 1 });
    expect(t.store.size).toBe(3); // an unconfigured platform is not an invalid token
  });

  it('rejects an unknown severity or status with 400', async () => {
    const t = open();
    expect((await notify(t, { severity: 'Catastrophic' })).statusCode).toBe(400);
    expect((await notify(t, { severity: 9 })).statusCode).toBe(400);
    expect((await notify(t, { status: 'MAYBE' })).statusCode).toBe(400);
    expect((await notify(t, { server: 'ftp://zabbix.example.com' })).statusCode).toBe(400);
  });

  it('rejects a body missing required fields with 400', async () => {
    const t = open();
    const res = await t.app.inject({
      method: 'POST',
      url: '/notify',
      headers: { 'x-allclear-secret': SECRET },
      payload: { hostname: 'kxyz-tx-01' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /notify - dedupe', () => {
  it('drops a repeat of (eventid, status, recipient) inside 60 s and lets it through after', async () => {
    let now = 5_000_000;
    const t = open({ dedupe: new DedupeWindow(60_000, () => now) });
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });

    expect((await notify(t)).json()).toEqual({ sent: 1, failed: 0 });
    expect((await notify(t)).json()).toEqual({ sent: 0, failed: 0 });
    expect(t.ios.calls).toHaveLength(1);

    // A different status for the same event is a different notification.
    expect((await notify(t, { status: 'RESOLVED' })).json()).toEqual({ sent: 1, failed: 0 });
    // So is the same event for another recipient.
    await register(t, { deviceToken: BEN_TOKEN, platform: 'ios', sessionid: 'ben-session' });
    expect((await notify(t, { recipient: BEN.username })).json()).toEqual({ sent: 1, failed: 0 });

    now += 60_000;
    expect((await notify(t)).json()).toEqual({ sent: 1, failed: 0 });
  });
});

describe('POST /notify - invalid tokens', () => {
  it('removes a device whose token the provider reports as dead', async () => {
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    await register(t, { deviceToken: FCM_TOKEN, platform: 'android' });
    t.ios.failWith(APNS_TOKEN, { ok: false, reason: 'APNs 410 Unregistered', invalidToken: true });

    const res = await notify(t);
    expect(res.json()).toEqual({ sent: 1, failed: 1 });
    expect(t.store.get(APNS_TOKEN)).toBeUndefined();
    expect(t.store.get(FCM_TOKEN)).toBeDefined();
  });

  it('keeps a device after a transient failure', async () => {
    const t = open();
    await register(t, { deviceToken: FCM_TOKEN, platform: 'android' });
    t.android.failWith(FCM_TOKEN, {
      ok: false,
      reason: 'FCM messaging/internal-error',
      invalidToken: false,
    });

    const res = await notify(t);
    expect(res.json()).toEqual({ sent: 0, failed: 1 });
    expect(t.store.get(FCM_TOKEN)).toBeDefined();
  });
});

describe('shutdown', () => {
  it('closes the senders on app.close()', async () => {
    const t = open();
    await t.app.ready();
    await t.app.close();
    current = null;
    expect(t.ios.closed).toBe(true);
    expect(t.android.closed).toBe(true);
  });
});

describe('POST /devices/:token/test', () => {
  const prefs = (over: Record<string, boolean> = {}) => ({
    notif: { disaster: true, high: true, average: true, warning: false, info: false, ...over },
  });
  const registerWithPrefs = (t: TestApp, deviceToken: string, p = prefs()) =>
    t.app.inject({
      method: 'POST',
      url: '/devices',
      payload: {
        deviceToken,
        platform: 'ios',
        zabbixServer: SERVER_A,
        sessionid: 'ada-session',
        prefs: p,
      },
    });
  const test = (t: TestApp, token: string, body?: Record<string, unknown>) =>
    t.app.inject({
      method: 'POST',
      url: `/devices/${encodeURIComponent(token)}/test`,
      ...(body ? { payload: body } : {}),
    });

  it('sends one test push to that device only, flagged as a test', async () => {
    const t = open();
    await registerWithPrefs(t, APNS_TOKEN);
    await registerWithPrefs(t, APNS_TOKEN_2); // same user, must NOT be paged

    const res = await test(t, APNS_TOKEN, { severity: 4 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sent: 1, suppressed: false });
    expect(t.ios.tokens()).toEqual([APNS_TOKEN]);
    const n = t.ios.calls[0]?.notification;
    expect(n?.test).toBe(true);
    expect(n?.severity).toBe(4);
    expect(n?.status).toBe('PROBLEM');
    expect(n?.eventid).toMatch(/^test-/);
  });

  it('defaults to Disaster when no severity is given, with or without a body', async () => {
    const t = open();
    await registerWithPrefs(t, APNS_TOKEN);
    expect((await test(t, APNS_TOKEN)).json()).toEqual({ sent: 1, suppressed: false });
    expect((await test(t, APNS_TOKEN, {})).json()).toEqual({ sent: 1, suppressed: false });
    expect(t.ios.calls.map((c) => c.notification.severity)).toEqual([5, 5]);
  });

  it("is suppressed by the device's own switch, exactly as a real alert would be", async () => {
    const t = open();
    await registerWithPrefs(t, APNS_TOKEN, prefs({ warning: false }));
    const res = await test(t, APNS_TOKEN, { severity: 2 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sent: 0, suppressed: true });
    expect(t.ios.calls).toHaveLength(0);
  });

  it('is not filtered for a device that never sent preferences', async () => {
    const t = open();
    await register(t, { deviceToken: APNS_TOKEN, platform: 'ios' });
    expect((await test(t, APNS_TOKEN, { severity: 1 })).json()).toEqual({
      sent: 1,
      suppressed: false,
    });
  });

  it('answers 404 for a token the relay does not know, and sends nothing', async () => {
    const t = open();
    const res = await test(t, 'x'.repeat(64));
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('unknown_device');
    expect(t.ios.calls).toHaveLength(0);
  });

  it('rejects an unusable severity with 400', async () => {
    const t = open();
    await registerWithPrefs(t, APNS_TOKEN);
    const res = await test(t, APNS_TOKEN, { severity: 9 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_severity');
    expect(t.ios.calls).toHaveLength(0);
  });

  it('answers 503 when the relay has no sender for that platform', async () => {
    const t = open({ platforms: ['android'] });
    await registerWithPrefs(t, APNS_TOKEN);
    const res = await test(t, APNS_TOKEN);
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('platform_not_configured');
  });

  it('drops the device when the provider reports the token dead', async () => {
    const t = open();
    await registerWithPrefs(t, APNS_TOKEN);
    t.ios.failWith(APNS_TOKEN, { ok: false, reason: 'APNs 410 Unregistered', invalidToken: true });
    const res = await test(t, APNS_TOKEN);
    expect(res.json()).toEqual({ sent: 0, suppressed: false, removed: true });
    expect(t.store.get(APNS_TOKEN)).toBeUndefined();
  });

  it('rate-limits per token with 429 and a retry-after header', async () => {
    let now = 1_000_000;
    const t = open({ testLimiter: new TokenBucketLimiter(2, 60_000, () => now) });
    await registerWithPrefs(t, APNS_TOKEN);
    expect((await test(t, APNS_TOKEN)).statusCode).toBe(200);
    expect((await test(t, APNS_TOKEN)).statusCode).toBe(200);
    const limited = await test(t, APNS_TOKEN);
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(t.ios.calls).toHaveLength(2);

    now += 60_000;
    expect((await test(t, APNS_TOKEN)).statusCode).toBe(200);
  });
});
