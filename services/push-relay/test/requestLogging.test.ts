/**
 * Fastify's built-in request logging is switched off, and the app logs each
 * response by hand with the ROUTE PATTERN instead of the raw URL. That is not a
 * tidiness preference: `DELETE /devices/:token` carries an APNs device token in
 * the path, and the built-in logger would write it to disk on every call.
 *
 * The option that does this moved in Fastify 5 - the top-level
 * `disableRequestLogging` is deprecated (FSTDEP023) and goes away in Fastify 6,
 * replaced by a `LogController` instance. These tests pin the BEHAVIOUR rather
 * than the option name, so the next Fastify major cannot quietly turn request
 * logging back on and start leaking tokens.
 */
import { describe, expect, it } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from '../src/app.js';
import { DeviceStore } from '../src/store.js';
import type { SessionVerifier } from '../src/zabbix.js';

const TOKEN = 'f'.repeat(64);

interface Line {
  obj: Record<string, unknown>;
  msg: string;
}

function captureLogger(lines: Line[]): FastifyBaseLogger {
  const rec =
    () =>
    (obj: unknown, msg?: string): void => {
      // Fastify calls its logger both ways round: (obj, msg) and (msg).
      if (typeof obj === 'string') {
        lines.push({ obj: {}, msg: obj });
        return;
      }
      lines.push({ obj: (obj ?? {}) as Record<string, unknown>, msg: msg ?? '' });
    };
  // Fastify makes a child logger per request and may go a level deeper, so
  // `child()` has to return something that itself has `child()`. Returning the
  // same object is the simplest way to keep every line in one list.
  const log: Record<string, unknown> = {
    info: rec(),
    warn: rec(),
    error: rec(),
    debug: rec(),
    fatal: rec(),
    trace: rec(),
    silent: rec(),
    level: 'info',
  };
  log.child = () => log;
  return log as unknown as FastifyBaseLogger;
}

const verifier: SessionVerifier = {
  verify: async () => null,
};

function appWith(lines: Line[]) {
  return buildApp({
    config: {
      webhookSecret: 'test-secret-0123456789abcdef',
      allowedZabbixServers: null,
      allowHttpZabbix: false,
      easHostGroups: [],
      uptimeKumaSecret: null,
      uptimeKumaEasMonitors: [],
      uptimeKumaMonitors: [],
      uptimeKumaRecipients: [],
      apns: null,
    },
    store: DeviceStore.inMemory(),
    verifier,
    senders: {},
    logger: captureLogger(lines),
  });
}

describe('request logging', () => {
  it('does not emit Fastify\'s own "incoming request" line', async () => {
    const lines: Line[] = [];
    const app = appWith(lines);
    await app.inject({ method: 'GET', url: '/healthz' });
    await app.close();

    expect(lines.some((l) => l.msg === 'incoming request')).toBe(false);
  });

  it('still logs each response by hand, with the route pattern', async () => {
    const lines: Line[] = [];
    const app = appWith(lines);
    await app.inject({ method: 'GET', url: '/healthz' });
    await app.close();

    const done = lines.find((l) => l.msg === 'request completed');
    expect(done).toBeDefined();
    expect(done?.obj).toMatchObject({ method: 'GET', route: '/healthz', statusCode: 200 });
  });

  it('never writes a device token to the log, even on DELETE /devices/:token', async () => {
    const lines: Line[] = [];
    const app = appWith(lines);
    await app.inject({ method: 'DELETE', url: `/devices/${TOKEN}` });
    await app.close();

    // The route pattern is what gets logged; the token itself must appear nowhere.
    const done = lines.find((l) => l.msg === 'request completed');
    expect(done?.obj).toMatchObject({ method: 'DELETE', route: '/devices/:token' });
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
  });
});
