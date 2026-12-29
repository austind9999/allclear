/**
 * The Fastify application: routes, schemas, auth for /notify.
 *
 * Kept separate from server.ts so tests build the app with an in-memory store,
 * a fake verifier and fake senders, then drive it with `app.inject()`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import Fastify, { LogController } from 'fastify';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RelayConfig } from './config.js';
import { isEasCritical, parseHostGroups } from './eas.js';
import { Notifier } from './notify.js';
import type { NotifierOptions } from './notify.js';
import { TokenBucketLimiter } from './rateLimit.js';
import type { Senders } from './senders/types.js';
import { parseSeverity, parseStatus } from './severity.js';
import {
  classifyMonitor,
  kumaEventId,
  parseKumaMessage,
  parseKumaStatus,
  parseMonitorName,
} from './uptimeKuma.js';
import type { DeviceStore, Platform } from './store.js';
import { hashToken } from './store.js';
import {
  DEMO_USER,
  ZabbixUnreachableError,
  isAllowedServer,
  isDemoZabbixServer,
  normaliseZabbixServer,
} from './zabbix.js';
import type { SessionVerifier } from './zabbix.js';
import { parseDevicePrefs } from './notifyFilter.js';

/**
 * What `/healthz` reports about the running image, so "is the deployed relay
 * current?" is one request instead of reading boot logs in CapRover.
 *
 * `sha` is the only reliable answer to that, and it cannot be discovered at
 * runtime: the Docker build context is this folder, which has no `.git`. It
 * has to be passed in at build time (`--build-arg GIT_SHA=...`, which the
 * Dockerfile turns into ALLCLEAR_BUILD_SHA) or set as an environment variable
 * on the deployment. When nobody does either it is `null` rather than a guess.
 *
 * `startedAt` needs no cooperation and still answers the usual question -
 * whether a deploy actually restarted the process.
 */
export interface BuildInfo {
  /** From package.json. `'unknown'` if it could not be read. */
  version: string;
  /** Short commit of the image, or null when it was not supplied. */
  sha: string | null;
  /** ISO 8601, captured when the app was built. */
  startedAt: string;
}

/**
 * Resolves to this package's own package.json from `src/` under tsx, from
 * `dist/` in the image, and from the test runner - the file sits one level up
 * in all three.
 */
function readVersion(): string {
  try {
    const pkg = createRequire(import.meta.url)('../package.json') as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export interface AppOptions {
  config: Pick<
    RelayConfig,
    | 'webhookSecret'
    | 'allowedZabbixServers'
    | 'allowHttpZabbix'
    | 'easHostGroups'
    | 'apns'
    | 'uptimeKumaSecret'
    | 'uptimeKumaEasMonitors'
    | 'uptimeKumaMonitors'
    | 'uptimeKumaRecipients'
  >;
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
  /** Override the limiter on POST /devices/:token/test (tests). Default: 5 per minute per key. */
  testLimiter?: TokenBucketLimiter;
  dedupe?: NotifierOptions['dedupe'];
  /** Override what /healthz reports (tests). */
  build?: BuildInfo;
}

/** Requests per minute per source address, before any credential is checked. */
export const NOTIFY_ATTEMPTS_PER_MINUTE = 20;
export const REGISTRATIONS_PER_MINUTE = 10;
/** Test pushes per minute, per device token and per source address. */
export const TEST_PUSHES_PER_MINUTE = 5;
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
  /** {TRIGGER.HOSTGROUP.NAME}: the event's host groups, separated by ", ". */
  groups?: string;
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
      groups: { type: 'string', maxLength: 2048 },
    },
  },
} as const;

/**
 * Deliberately loose. Uptime Kuma's payload differs between the built-in
 * webhook and a custom body, and between releases, so the shape is validated in
 * uptimeKuma.ts where a bad one can be answered precisely rather than with
 * Fastify's generic 400. `additionalProperties` stays open for the same reason.
 */
const uptimeKumaSchema = {
  body: {
    type: 'object',
    properties: {
      monitor: { type: 'object' },
      heartbeat: { type: 'object' },
      monitorName: { type: 'string', maxLength: 512 },
      status: { type: ['string', 'number'] },
      msg: { type: 'string', maxLength: 4096 },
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

const testSchema = {
  params: {
    type: 'object',
    required: ['token'],
    properties: { token: { type: 'string', minLength: 1, maxLength: 4096 } },
  },
  // The body is optional and parsed by hand: a POST with no body must work, and
  // an unusable severity should read as a 400 from us, not a schema message.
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

/**
 * A ready-made logger, as opposed to a pino configuration object. Only an
 * instance carries `child()`, which is what Fastify calls per request.
 */
function isLoggerInstance(logger: AppOptions['logger']): logger is FastifyBaseLogger {
  return (
    typeof logger === 'object' &&
    logger !== null &&
    typeof (logger as FastifyBaseLogger).child === 'function'
  );
}

export function buildApp(options: AppOptions): FastifyInstance {
  const { config, store, verifier, senders } = options;
  const limiter = options.notifyLimiter ?? new TokenBucketLimiter(60, 60_000);
  const attemptLimiter =
    options.attemptLimiter ?? new TokenBucketLimiter(NOTIFY_ATTEMPTS_PER_MINUTE, 60_000);
  const registerLimiter =
    options.registerLimiter ?? new TokenBucketLimiter(REGISTRATIONS_PER_MINUTE, 60_000);
  const testLimiter = options.testLimiter ?? new TokenBucketLimiter(TEST_PUSHES_PER_MINUTE, 60_000);
  const build: BuildInfo = options.build ?? {
    version: readVersion(),
    sha: process.env.ALLCLEAR_BUILD_SHA?.trim() || null,
    startedAt: new Date().toISOString(),
  };
  const serverOptions = {
    // Requests are logged by hand below with the route pattern, never the raw
    // URL, so DELETE /devices/<token> does not write the token to the log.
    //
    // The top-level `disableRequestLogging` option did the same thing and still
    // works, but Fastify 5 deprecates it (FSTDEP023) and removes it in 6. The
    // replacement takes a LogController instance, not a plain object.
    logController: new LogController({ disableRequestLogging: true }),
    // `severity` and `status` are accepted as either a string or a number,
    // because Zabbix sends {EVENT.NSEVERITY} as a number while hand-written
    // integrations send the name - and Uptime Kuma's heartbeat status is a
    // number in one body shape and a string in the other. Ajv's strict mode
    // warns about every union type at boot, three times over, which is noise
    // on a log people are meant to read. Telling Ajv the unions are intended
    // is the right fix; narrowing the schemas is NOT, because Ajv can strip a
    // property it does not know about and the route would then silently
    // ignore every beat.
    ajv: { customOptions: { allowUnionTypes: true } },
    trustProxy: true,
    bodyLimit: 64 * 1024,
  };

  // Fastify takes a pino CONFIG object under `logger` and a ready-made logger
  // under `loggerInstance`; handing an instance to `logger` throws
  // "logger options only accepts a configuration object". server.ts passes a
  // config object, tests pass an instance to capture the lines.
  const logger = options.logger ?? false;
  const app = isLoggerInstance(logger)
    ? Fastify({ ...serverOptions, loggerInstance: logger })
    : Fastify({ ...serverOptions, logger });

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

  // The COUNT of allowed origins, never the origins themselves: this endpoint is
  // unauthenticated, and which Zabbix servers an organisation runs is its business.
  // `restricted: false` is the state worth seeing - it means any Zabbix server may
  // register devices here, which is otherwise invisible without probing from outside.
  const zabbixServers = {
    restricted: config.allowedZabbixServers !== null,
    count: config.allowedZabbixServers?.length ?? 0,
  };

  // Whether anything can currently ring through a silenced phone. Both halves
  // are needed - the APNS_CRITICAL entitlement flag AND at least one EAS host
  // group - and neither was visible at runtime before, so answering it meant
  // reading CapRover environment variables.
  //
  // `critical: true, groups: 0` is the misconfiguration worth a trigger: the
  // entitlement is on, so nothing looks wrong, but no event can ever qualify
  // and every Disaster goes out as Time Sensitive. Counts only, never the group
  // names, for the same reason as `zabbixServers`.
  const eas = {
    critical: config.apns?.critical === true,
    groups: config.easHostGroups.length,
  };

  /**
   * Whether the Uptime Kuma backstop is armed. Counts rather than names: this
   * endpoint is public enough to be polled by a monitor, and the monitor names
   * are the EAS allowlist.
   */
  const uptimeKuma = {
    enabled: config.uptimeKumaSecret !== null,
    easMonitors: config.uptimeKumaEasMonitors.length,
    standardMonitors: config.uptimeKumaMonitors.length,
    recipients: config.uptimeKumaRecipients.length,
  };

  app.get('/healthz', async () => ({
    ok: true,
    apns: senders.ios !== undefined,
    fcm: senders.android !== undefined,
    zabbixServers,
    eas,
    uptimeKuma,
    build,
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
      // The app's demo mode reports a placeholder server that does not exist, so
      // its session cannot be verified and the allowlist cannot sensibly cover
      // it. Register it as DEMO_USER instead.
      //
      // What this does and does not open up: registration stops being
      // authenticated for this one origin, so anyone who can reach the relay
      // can register a token as the demo user. That buys them only the test
      // pushes they already ask for with their own token (POST
      // /devices/:token/test proves possession), and both endpoints are rate
      // limited. It does NOT expose real alerts: /notify needs the shared
      // secret, and DEMO_USER's username cannot collide with a real Zabbix
      // user, which is what a serverless /notify would match on.
      const demo = isDemoZabbixServer(server);

      if (!demo && !isAllowedServer(server, config.allowedZabbixServers)) {
        return reply.code(403).send({
          error: 'server_not_allowed',
          message: 'This relay does not serve that Zabbix server.',
        });
      }

      let user;
      if (demo) {
        user = DEMO_USER;
      } else {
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
          demo,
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
   * A device asks for a test push to itself. Auth is the token, exactly as for
   * DELETE above: holding a device token lets you page that one device and no
   * other - which is the device you are holding. The relay never hands the
   * webhook secret to the app, so this is the only way the app can cause a push.
   * The test takes the real path (the device's own switches, then APNs/FCM), so
   * a Settings screen that says "Warning is off" produces `suppressed: true`
   * rather than a notification. Capped per token and per source address.
   */
  app.post<{ Params: { token: string }; Body: { severity?: unknown } | null }>(
    '/devices/:token/test',
    { schema: testSchema },
    async (request, reply) => {
      const token = request.params.token;
      const tokenHash = hashToken(token);
      for (const key of [sourceKey(request), tokenHash]) {
        const decision = testLimiter.take(key);
        if (!decision.allowed) {
          request.log.warn({ tokenHash }, 'devices: test push rate limited');
          await tooManyRequests(
            reply,
            decision.retryAfterSeconds,
            'Too many test pushes; retry shortly.',
          );
          return reply;
        }
      }

      const device = store.get(token);
      if (!device) {
        return reply.code(404).send({
          error: 'unknown_device',
          message: 'This device is not registered with the relay. Sign in again to register it.',
        });
      }
      const raw = (request.body ?? {}) as Record<string, unknown>;
      const severity = raw.severity === undefined ? 5 : parseSeverity(raw.severity);
      if (severity === null) {
        return reply
          .code(400)
          .send({ error: 'invalid_severity', message: 'severity must be 0-5.' });
      }
      if (!senders[device.platform]) {
        return reply.code(503).send({
          error: 'platform_not_configured',
          message: `This relay has no ${device.platform} sender configured.`,
        });
      }

      const result = await notifier.sendTest(device, severity, `test-${Date.now()}`);
      request.log.info({ tokenHash, severity, ...result }, 'devices: test push');
      return reply.code(200).send(result);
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

      // Which origins this notification may reach.
      //
      // The webhook sends `server` from {$ZABBIX.URL}, but zabbix/README.md
      // tells single-server deployments they may leave that macro unset - so an
      // absent `server` is a supported shape and cannot simply be rejected.
      // What it must NOT mean is "every device the relay knows": that is the
      // one path able to deliver a push to a device it was not meant for. When
      // an allowlist exists we scope to it instead, which costs the caller
      // nothing and makes the wildcard unreachable.
      let scope: string | readonly string[] | null = null;
      if (body.server !== undefined && body.server.trim() !== '') {
        const named = normaliseZabbixServer(body.server, { allowHttp: true });
        if (!named) {
          return reply.code(400).send({
            error: 'invalid_server',
            message: 'server must be an absolute http(s) URL when provided.',
          });
        }
        scope = named;
      } else if (config.allowedZabbixServers) {
        scope = config.allowedZabbixServers;
      } else {
        request.log.warn(
          'notify: no `server` in the request and ALLOWED_ZABBIX_SERVERS is unset, so this ' +
            'matches the recipient on every registered origin. Set {$ZABBIX.URL} in Zabbix, ' +
            'or ALLOWED_ZABBIX_SERVERS on the relay, to scope it.',
        );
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
        server: scope,
        ...(body.boardHint ? { boardHint: body.boardHint } : {}),
        // Decided here, from config, and never from anything the caller asserts
        // directly: the webhook sends group names, the relay owns the list that
        // makes a group count.
        ...(isEasCritical(parseHostGroups(body.groups), config.easHostGroups)
          ? { easCritical: true }
          : {}),
      });
      return reply.code(200).send({ sent: result.sent, failed: result.failed });
    },
  );

  /**
   * The Uptime Kuma backstop. Registered only when UPTIME_KUMA_SECRET is set,
   * so an unconfigured relay does not expose the route at all.
   *
   * Everything here fails closed. A monitor that is not on the allowlist, a
   * beat that is neither up nor down, a body with no monitor name - each is
   * accepted with 200 and sends nothing. 200 rather than 4xx is deliberate:
   * Uptime Kuma retries on an error status, and these are not errors, they are
   * traffic we meant to ignore.
   */
  const kumaSecret = config.uptimeKumaSecret;
  if (kumaSecret !== null) {
    const requireKumaSecret = async (
      request: FastifyRequest,
      reply: FastifyReply,
    ): Promise<void> => {
      const source = sourceKey(request);
      const attempt = attemptLimiter.take(source);
      if (!attempt.allowed) {
        request.log.warn({ source }, 'uptime-kuma: too many attempts from this address');
        await tooManyRequests(
          reply,
          attempt.retryAfterSeconds,
          'Too many attempts; retry shortly.',
        );
        return;
      }

      const presented = headerValue(request.headers['x-allclear-secret']);
      if (!secretsMatch(presented, kumaSecret)) {
        request.log.warn('uptime-kuma: rejected, bad or missing x-allclear-secret');
        await reply
          .code(401)
          .send({ error: 'unauthorized', message: 'x-allclear-secret header missing or wrong.' });
        return;
      }
      attemptLimiter.refund(source);

      const decision = limiter.take(hashToken(presented as string));
      if (!decision.allowed) {
        request.log.warn('uptime-kuma: rate limited');
        await tooManyRequests(
          reply,
          decision.retryAfterSeconds,
          'Too many notifications; retry shortly.',
        );
      }
    };

    app.post(
      '/notify/uptime-kuma',
      { schema: uptimeKumaSchema, onRequest: requireKumaSecret },
      async (request, reply) => {
        const body = request.body;

        const monitor = parseMonitorName(body);
        if (monitor === null) {
          request.log.warn('uptime-kuma: no monitor name in the body, ignored');
          return reply.code(200).send({ sent: 0, failed: 0, ignored: 'no_monitor_name' });
        }

        // The gate. A name in the body is an assertion by whoever holds the
        // secret; these lists are the relay's own, and the EAS one is the only
        // thing that can grant Critical. See uptimeKuma.ts and eas.ts.
        const tier = classifyMonitor(
          monitor,
          config.uptimeKumaEasMonitors,
          config.uptimeKumaMonitors,
        );
        if (tier === null) {
          request.log.info({ monitor }, 'uptime-kuma: monitor on neither allowlist, ignored');
          return reply.code(200).send({ sent: 0, failed: 0, ignored: 'not_allowlisted' });
        }

        const status = parseKumaStatus(body);
        if (status === null) {
          request.log.info({ monitor }, 'uptime-kuma: beat is neither up nor down, ignored');
          return reply.code(200).send({ sent: 0, failed: 0, ignored: 'not_up_or_down' });
        }

        const scope = config.allowedZabbixServers;
        if (scope === null) {
          request.log.warn(
            'uptime-kuma: ALLOWED_ZABBIX_SERVERS is unset, so recipients match on every ' +
              'registered origin. Set it to scope this path.',
          );
        }

        // Disaster either way. The tier decides how loud that is allowed to
        // get: `eas` carries easCritical and may ring through the mute switch,
        // `standard` does not and stops at Time Sensitive. A recovery resolves
        // to `active` in both cases, which is how good news stays quiet.
        let sent = 0;
        let failed = 0;
        for (const recipient of config.uptimeKumaRecipients) {
          const result = await notifier.dispatch({
            eventid: kumaEventId(monitor),
            hostname: monitor,
            severity: 5,
            status,
            title: monitor,
            body: parseKumaMessage(body),
            recipient,
            server: scope,
            ...(tier === 'eas' ? { easCritical: true } : {}),
          });
          sent += result.sent;
          failed += result.failed;
        }
        return reply.code(200).send({ sent, failed });
      },
    );
  }

  // Buckets are per secret and per source address, so they have to be dropped
  // once they are idle or a long-running relay accumulates one entry per caller.
  const sweep = setInterval(() => {
    limiter.sweep();
    attemptLimiter.sweep();
    registerLimiter.sweep();
    testLimiter.sweep();
  }, SWEEP_MS);
  sweep.unref?.();

  app.addHook('onClose', async () => {
    clearInterval(sweep);
    await Promise.all(Object.values(senders).map((s) => s.close?.()));
    await store.flush();
  });

  return app;
}
