/**
 * Allclear push relay - entry point.
 *
 * Zabbix cannot talk to APNs/FCM directly. This service receives the Allclear
 * webhook media type on POST /notify and forwards it to the devices the
 * recipient registered on POST /devices. Registrations are verified against
 * the user's OWN Zabbix server (user.checkAuthentication), so the relay has no
 * accounts of its own.
 *
 *  GET    /healthz          → { ok, apns, fcm, build: { version, sha, startedAt } }
 *  POST   /devices          { deviceToken, platform, zabbixServer, sessionid }
 *  DELETE /devices/:token
 *  POST   /notify           Zabbix webhook body + header x-allclear-secret
 */
import { createRequire } from 'node:module';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import type { RelayConfig } from './config.js';
import { createApnsSender } from './senders/apns.js';
import { createFcmSender } from './senders/fcm.js';
import type { SendStyle, Senders } from './senders/types.js';
import { DeviceStore } from './store.js';
import { createZabbixVerifier } from './zabbix.js';

/** pino-pretty is a devDependency; the production image does not ship it. */
function prettyTransportAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

function loggerOptions(config: RelayConfig, pretty: boolean): object {
  const base = {
    level: config.logLevel,
    redact: ['req.headers["x-allclear-secret"]', 'req.headers.authorization'],
  };
  if (!pretty) return base;
  return {
    ...base,
    transport: {
      target: 'pino-pretty',
      options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
    },
  };
}

async function buildSenders(config: RelayConfig, warn: (msg: string) => void): Promise<Senders> {
  const senders: Senders = {};
  const style: SendStyle = { visibleAlerts: config.visibleAlerts };
  if (config.apns) {
    try {
      senders.ios = await createApnsSender(config.apns, style);
    } catch (err) {
      warn(`APNs disabled: ${(err as Error).message}`);
    }
  }
  if (config.fcm) {
    try {
      senders.android = await createFcmSender(config.fcm, style);
    } catch (err) {
      warn(`FCM disabled: ${(err as Error).message}`);
    }
  }
  return senders;
}

async function main(): Promise<void> {
  let loaded;
  try {
    loaded = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      console.error('\nSee services/push-relay/.env.example for every setting.');
      process.exit(1);
    }
    throw err;
  }
  const { config, warnings } = loaded;

  const startupWarnings: string[] = [...warnings];
  const senders = await buildSenders(config, (m) => startupWarnings.push(m));
  const store = await DeviceStore.open(config.storePath);
  const verifier = createZabbixVerifier({ timeoutMs: 10_000 });

  const pretty = config.prettyLogs && prettyTransportAvailable();
  if (config.prettyLogs && !pretty) {
    startupWarnings.push(
      'LOG_PRETTY requested but pino-pretty is not installed (it is a devDependency); logging JSON instead.',
    );
  }

  const app = buildApp({ config, store, verifier, senders, logger: loggerOptions(config, pretty) });
  for (const w of startupWarnings) app.log.warn(w);
  app.log.info(
    {
      apns: senders.ios !== undefined,
      fcm: senders.android !== undefined,
      alerts: config.visibleAlerts ? 'visible' : 'silent',
      devices: store.size,
      storePath: config.storePath,
      allowedZabbixServers: config.allowedZabbixServers ?? 'any',
      // Both halves of Critical Alerts, which /healthz also reports. Without
      // these the boot log could not answer "can anything ring through a
      // silenced phone right now?" either.
      easCritical: config.apns?.critical ?? false,
      easHostGroups: config.easHostGroups.length,
      // Names, not a count, and deliberately unlike /healthz. A typo in a
      // monitor name fails closed and silently, so the boot log is the only
      // place an operator can check what the relay actually thinks it is
      // watching. Logs are operator-only; /healthz is polled, which is why
      // that one reports counts instead.
      uptimeKumaEnabled: config.uptimeKumaSecret !== null,
      uptimeKumaEasMonitors: config.uptimeKumaEasMonitors,
      uptimeKumaMonitors: config.uptimeKumaMonitors,
      uptimeKumaRecipients: config.uptimeKumaRecipients.length,
    },
    'allclear push relay starting',
  );

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      app.log.error('shutdown timed out, exiting');
      process.exit(1);
    }, 10_000);
    app
      .close()
      .then(() => {
        clearTimeout(timer);
        process.exit(0);
      })
      .catch((err: unknown) => {
        app.log.error({ err }, 'error during shutdown');
        process.exit(1);
      });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
