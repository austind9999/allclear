/**
 * The Fastify application: routes, schemas, auth for /notify.
 *
 * Kept separate from server.ts so tests build the app with an in-memory store,
 * a fake verifier and fake senders, then drive it with `app.inject()`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RelayConfig } from './config.js';
import { Notifier } from './notify.js';
import type { NotifierOptions } from './notify.js';
import { TokenBucketLimiter } from './rateLimit.js';
import type { Senders } from './senders/types.js';
import { parseSeverity, parseStatus } from './severity.js';
import type { DeviceStore, Platform } from './store.js';
import { hashToken } from './store.js';
import { ZabbixUnreachableError, isAllowedServer, normaliseZabbixServer } from './zabbix.js';
import type { SessionVerifier } from './zabbix.js';
import { parseDevicePrefs } from './notifyFilter.js';

export interface AppOptions {
  config: Pick<RelayConfig, 'webhookSecret' | 'allowedZabbixServers' | 'allowHttpZabbix'>;
  store: DeviceStore;
  verifier: SessionVerifier;
  senders: Senders;
  /** Fastify logger option; `false` in tests. */
  logger?: FastifyBaseLogger | boolean | object;
  /** Override the /notify limiter (tests). Default: 60 requests per minute per secret. */
  notifyLimiter?: TokenBucketLimiter;
  /** Override the per-address limiter on /notify authentication (tests). Default: 20 per minute. */
  attemptLimiter?: TokenBucketLimiter;
  /** Override the per-address limiter on POST /devices (tests). Default: 10 per minute. */
  registerLimiter?: TokenBucketLimiter;
  dedupe?: NotifierOptions['dedupe'];
}

/** Requests per minute per source address, before any credential is checked. */
export const NOTIFY_ATTEMPTS_PER_MINUTE = 20;
export const REGISTRATIONS_PER_MINUTE = 10;
/** How often idle buckets are dropped so the maps cannot grow without bound. */
export const SWEEP_MS = 5 * 60_000;

// ───────────────────────────── request shapes ─────────────────────────────

interface RegisterBody {
  deviceToken: string;
  platform: Platform;
  zabbixServer: string;
  sessionid: string;
  /** The device's severity switches; optional. */
  prefs?: unknown;
}

const registerSchema = {
  body: {
    type: 'object',
    required: ['deviceToken', 'platform', 'zabbixServer', 'sessionid'],
    properties: {
      deviceToken: { type: 'string', minLength: 8, maxLength: 4096 },
      platform: { type: 'string', enum: ['ios', 'android'] },
      zabbixServer: { type: 'string', minLength: 8, maxLength: 2048 },
      sessionid: { type: 'string', minLength: 8, maxLength: 4096 },
      // Validated by parseDevicePrefs rather than by the schema: a malformed
      // preferences block must cost the device its filtering, never its push.
      prefs: { type: 'object' },
    },
  },
} as const;

interface NotifyBody {
  eventid: string;
  hostname?: string;
  severity: string | number;
  subject?: string;
  message?: string;
  status: string | number;
  recipient: string;
  server?: string;
  boardHint?: string;
}

const notifySchema = {
  body: {
    type: 'object',
    required: ['eventid', 'severity', 'status', 'recipient'],
    properties: {
      eventid: { type: 'string', minLength: 1, maxLength: 64 },
      hostname: { type: 'string', maxLength: 512 },
      severity: { type: ['string', 'number'] },
      subject: { type: 'string', maxLength: 1024 },
      message: { type: 'string', maxLength: 4096 },
      status: { type: ['string', 'number'] },
      recipient: { type: 'string', minLength: 1, maxLength: 256 },
      server: { type: 'string', maxLength: 2048 },
      boardHint: { type: 'string', maxLength: 256 },
    },
  },
} as const;

const deleteSchema = {
  params: {
    type: 'object',
    required: ['token'],
    properties: { token: { type: 'string', minLength: 1, maxLength: 4096 } },
  },
} as const;

// ───────────────────────────── helpers ─────────────────────────────

/** Constant-time comparison that does not leak the secret's length either. */
export function secretsMatch(presented: string | undefined, expected: string): boolean {
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const a = createHash('sha256').update(presented, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Bucket key for the caller. `trustProxy` makes this the X-Forwarded-For client. */
function sourceKey(request: FastifyRequest): string {
  return request.ip || 'unknown';
}

async function tooManyRequests(
  reply: FastifyReply,
  retryAfterSeconds: number,
  message: string,
): Promise<void> {
  await reply
    .code(429)
    .header('retry-after', String(retryAfterSeconds))
    .send({ error: 'rate_limited', message });
}

// ───────────────────────────── app ─────────────────────────────

export function buildApp(options: AppOptions): FastifyInstance {
  const { config, store, verifier, senders } = options;
  const limiter = options.notifyLimiter ?? new TokenBucketLimiter(60, 60_000);
  const attemptLimiter =
    options.attemptLimiter ?? new TokenBucketLimiter(NOTIFY_ATTEMPTS_PER_MINUTE, 60_000);
  const registerLimiter =
    options.registerLimiter ?? new TokenBucketLimiter(REGISTRATIONS_PER_MINUTE, 60_000);
  const app = Fastify({
    logger: options.logger ?? false,
    // Requests are logged by hand below with the route pattern, never the raw
    // URL, so DELETE /devices/<token> does not write the token to the log.
    disableRequestLogging: true,
    trustProxy: true,
    bodyLimit: 64 * 1024,
  });

  const notifier = new Notifier({ store, senders, logger: app.log, dedupe: options.dedupe });

  app.addHook('onResponse', (request, reply, done) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? request.url,
        statusCode: reply.statusCode,
        elapsedMs: Math.round(reply.elapsedTime),
      },
      'request completed',
    );
    done();
  });

  app.get('/healthz', async () => ({
    ok: true,
    apns: senders.ios !== undefined,
    fcm: senders.android !== undefined,
  }));

  /**
   * A phone registers once per sign-in, so a handful a minute per address is
   * plenty; the cap stops anyone using the relay to probe Zabbix sessions.
   */
  const limitRegistrations = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> => {
    const source = sourceKey(request);
    const decision = registerLimiter.take(source);
    if (!decision.allowed) {
      request.log.warn({ source }, 'devices: rate limited');
      await tooManyRequests(
        reply,
        decision.retryAfterSeconds,
        'Too many registrations; retry shortly.',
      );
    }
  };

  app.post<{ Body: RegisterBody }>(
    '/devices',
    { schema: registerSchema, preHandler: limitRegistrations },
    async (request, reply) => {
      const { deviceToken, platform, zabbixServer, sessionid } = request.body;
      const prefs = parseDevicePrefs(request.body.prefs) ?? undefined;

      const server = normaliseZabbixServer(zabbixServer, { allowHttp: config.allowHttpZabbix });
      if (!server) {
        const httpOnly = normaliseZabbixServer(zabbixServer, { allowHttp: true });
        if (httpOnly) {
          return reply.code(403).send({
            error: 'server_not_allowed',
            message: 'This relay only verifies sessions against https Zabbix servers.',
          });
        }
        return reply.code(400).send({
          error: 'invalid_server',
          message:
            'zabbixServer must be an absolute http(s) URL such as https://zabbix.example.com',
        });
      }
      if (!isAllowedServer(server, config.allowedZabbixServers)) {
        return reply.code(403).send({
          error: 'server_not_allowed',
          message: 'This relay does not serve that Zabbix server.',
        });
      }

      let user;
      try {
        user = await verifier.verify(server, sessionid);
      } catch (err) {
        if (err instanceof ZabbixUnreachableError) {
          request.log.warn({ server, err: err.message }, 'devices: Zabbix unreachable');
          return reply.code(502).send({ error: 'zabbix_unreachable', message: err.message });
        }
        throw err;
      }
      if (!user) {
        return reply.code(403).send({
          error: 'invalid_session',
          message: 'Zabbix did not accept this session. Sign in again and retry.',
        });
      }

      const record = await store.upsert({
        deviceToken,
        platform,
        zabbixServer: server,
        username: user.username,
        userid: user.userid,
        sessionid,
        prefs,
      });
      request.log.info(
        {
          platform,
          server,
          tokenHash: hashToken(deviceToken),
          registeredAt: record.registeredAt,
          prefs: record.prefs ? 'set' : 'none',
        },
        'devices: registered',
      );
      return reply.code(200).send({ registered: true });
    },
  );

  app.delete<{ Params: { token: string } }>(
    '/devices/:token',
    { schema: deleteSchema },
    async (request, reply) => {
      const removed = await store.remove(request.params.token);
      request.log.info(
        { tokenHash: hashToken(request.params.token), removed },
        'devices: unregister',
      );
      return reply.code(204).send();
    },
  );

  /**
   * Attached to /notify as an onRequest hook, not a preHandler. Fastify runs
   * body validation between the two, and a validation error names the missing
   * field, so with preHandler an unauthenticated caller could enumerate the
   * schema one 400 at a time - and those requests never reached the attempt
   * limiter below. onRequest runs before the body is even parsed; only the
   * header is read here.
   */
  const requireSecret = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // Charged before the comparison, so someone guessing the secret is capped
    // whatever they send; refunded below when the secret turns out to be right,
    // so a correctly configured Zabbix server only meets the per-secret limit.
    const source = sourceKey(request);
    const attempt = attemptLimiter.take(source);
    if (!attempt.allowed) {
      request.log.warn({ source }, 'notify: too many attempts from this address');
      await tooManyRequests(reply, attempt.retryAfterSeconds, 'Too many attempts; retry shortly.');
      return;
    }

    const presented = headerValue(request.headers['x-allclear-secret']);
    if (!secretsMatch(presented, config.webhookSecret)) {
      request.log.warn('notify: rejected, bad or missing x-allclear-secret');
      await reply
        .code(401)
        .send({ error: 'unauthorized', message: 'x-allclear-secret header missing or wrong.' });
      return;
    }
    attemptLimiter.refund(source);

    const decision = limiter.take(hashToken(presented as string));
    if (!decision.allowed) {
      request.log.warn('notify: rate limited');
      await tooManyRequests(
        reply,
        decision.retryAfterSeconds,
        'Too many notifications; retry shortly.',
      );
    }
  };

  app.post<{ Body: NotifyBody }>(
    '/notify',
    { schema: notifySchema, onRequest: requireSecret },
    async (request, reply) => {
      const body = request.body;
      const severity = parseSeverity(body.severity);
      if (severity === null) {
        return reply.code(400).send({
          error: 'invalid_severity',
          message:
            'severity must be 0-5 or a Zabbix severity name (Not classified, Information, Warning, Average, High, Disaster).',
        });
      }
      const status = parseStatus(body.status);
      if (status === null) {
        return reply.code(400).send({
          error: 'invalid_status',
          message:
            "status must be PROBLEM, RESOLVED, UPDATE or Zabbix's {EVENT.VALUE} ('1' | '0').",
        });
      }

      let server: string | null = null;
      if (body.server !== undefined && body.server.trim() !== '') {
        server = normaliseZabbixServer(body.server, { allowHttp: true });
        if (!server) {
          return reply.code(400).send({
            error: 'invalid_server',
            message: 'server must be an absolute http(s) URL when provided.',
          });
        }
      }

      const hostname = body.hostname ?? '';
      const title = body.subject?.trim() || `${hostname || 'Zabbix'}`;
      const message = body.message?.trim() || '';

      const result = await notifier.dispatch({
        eventid: body.eventid,
        hostname,
        severity,
        status,
        title,
        body: message,
        recipient: body.recipient,
        server,
        ...(body.boardHint ? { boardHint: body.boardHint } : {}),
      });
      return reply.code(200).send({ sent: result.sent, failed: result.failed });
    },
  );

  // Buckets are per secret and per source address, so they have to be dropped
  // once they are idle or a long-running relay accumulates one entry per caller.
  const sweep = setInterval(() => {
    limiter.sweep();
    attemptLimiter.sweep();
    registerLimiter.sweep();
  }, SWEEP_MS);
  sweep.unref?.();

  app.addHook('onClose', async () => {
    clearInterval(sweep);
    await Promise.all(Object.values(senders).map((s) => s.close?.()));
    await store.flush();
  });

  return app;
}
