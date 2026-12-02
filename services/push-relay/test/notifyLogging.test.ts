/**
 * The notifier's "nothing was sent" log lines are the ones someone reads when
 * an alert did not arrive. They must say which severity was judged and how many
 * devices matched, or they cannot distinguish a correctly filtered Information
 * problem from a Disaster swallowed by a broken preference.
 *
 * Production logs on 2026-12-02 showed five consecutive
 * "notify: every device suppressed it" lines with no severity on any of them,
 * which made exactly that question unanswerable. Hence these tests.
 */
import { describe, expect, it } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import { Notifier } from '../src/notify.js';
import { DeviceStore } from '../src/store.js';
import type { DevicePrefs } from '../src/notifyFilter.js';
import type { Severity } from '../src/severity.js';

const SERVER = 'https://zabbix.example.com';
const TOKEN = 'a'.repeat(64);

interface Line {
  obj: Record<string, unknown>;
  msg: string;
}

function captureLogger(lines: Line[]): FastifyBaseLogger {
  const rec =
    (level: string) =>
    (obj: unknown, msg?: string): void => {
      void level;
      lines.push({ obj: (obj ?? {}) as Record<string, unknown>, msg: msg ?? '' });
    };
  const log = {
    info: rec('info'),
    warn: rec('warn'),
    error: rec('error'),
    debug: rec('debug'),
    fatal: rec('fatal'),
    trace: rec('trace'),
    silent: rec('silent'),
    level: 'info',
  };
  return { ...log, child: () => log } as unknown as FastifyBaseLogger;
}

const prefs = (over: Partial<DevicePrefs['notif']> = {}): DevicePrefs => ({
  notif: { disaster: true, high: true, average: false, warning: false, info: false, ...over },
});

async function storeWith(p: DevicePrefs | undefined): Promise<DeviceStore> {
  const store = DeviceStore.inMemory();
  await store.upsert({
    deviceToken: TOKEN,
    platform: 'ios',
    zabbixServer: SERVER,
    username: 'ada.dawson',
    userid: '11',
    sessionid: 'session',
    ...(p ? { prefs: p } : {}),
  });
  return store;
}

async function dispatch(store: DeviceStore, severity: Severity, lines: Line[]) {
  const notifier = new Notifier({ store, senders: {}, logger: captureLogger(lines) });
  return notifier.dispatch({
    eventid: '18612603',
    hostname: 'host',
    severity,
    status: 'PROBLEM',
    title: 't',
    body: 'b',
    recipient: 'ada.dawson',
    server: SERVER,
  });
}

describe('notify logging when nothing is sent', () => {
  it('says which severity was suppressed and how many devices matched', async () => {
    const lines: Line[] = [];
    // Warning is off for this device, so it is filtered.
    await dispatch(await storeWith(prefs()), 2, lines);

    const suppressed = lines.find((l) => l.msg === 'notify: suppressed by device preferences');
    expect(suppressed).toBeDefined();
    expect(suppressed?.obj).toMatchObject({ severity: 2, matched: 1, suppressed: 1 });

    const none = lines.find((l) => l.msg === 'notify: every device suppressed it');
    expect(none).toBeDefined();
    expect(none?.obj).toMatchObject({ severity: 2, matched: 1 });
  });

  it('distinguishes "no devices" from "all suppressed" and still names the severity', async () => {
    const lines: Line[] = [];
    const empty = DeviceStore.inMemory();
    await dispatch(empty, 5, lines);

    const none = lines.find((l) => l.msg === 'notify: recipient has no registered devices');
    expect(none).toBeDefined();
    expect(none?.obj).toMatchObject({ severity: 5, matched: 0 });
    // the other message must NOT be used when there was nobody to suppress
    expect(lines.some((l) => l.msg === 'notify: every device suppressed it')).toBe(false);
  });

  it('names the severity on a deduped repeat too', async () => {
    const lines: Line[] = [];
    const store = await storeWith(prefs());
    const notifier = new Notifier({ store, senders: {}, logger: captureLogger(lines) });
    const req = {
      eventid: '18612604',
      hostname: 'host',
      severity: 5 as Severity,
      status: 'PROBLEM' as const,
      title: 't',
      body: 'b',
      recipient: 'ada.dawson',
      server: SERVER,
    };
    await notifier.dispatch(req);
    await notifier.dispatch(req);

    const dup = lines.find((l) => l.msg === 'notify: duplicate inside window, dropped');
    expect(dup).toBeDefined();
    expect(dup?.obj).toMatchObject({ severity: 5 });
  });
});
