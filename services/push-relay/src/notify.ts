/**
 * Turns one Zabbix webhook call into pushes for every device the recipient
 * registered, drops repeats inside the dedupe window, and forgets devices whose
 * token the provider reports as dead.
 */
import type { FastifyBaseLogger } from 'fastify';
import { DedupeWindow, dedupeKey } from './dedupe.js';
import type { PushNotification, Senders } from './senders/types.js';
import type { DeviceRecord, DeviceStore } from './store.js';
import { hashToken } from './store.js';
import { shouldNotify } from './notifyFilter.js';

export interface NotifyRequest extends PushNotification {
  /** Zabbix username - the action's {ALERT.SENDTO}. */
  recipient: string;
  /** Normalised Zabbix frontend URL; when null, devices match by recipient alone. */
  server: string | null;
}

export interface NotifyResult {
  sent: number;
  failed: number;
  /** Devices considered (before sending). */
  devices: number;
  /** True when this was a repeat inside the dedupe window and nothing was sent. */
  deduped: boolean;
  /** Token hashes removed because the provider reported the token invalid. */
  removed: string[];
}

export interface NotifierOptions {
  store: DeviceStore;
  senders: Senders;
  logger?: FastifyBaseLogger;
  dedupe?: DedupeWindow;
}

export class Notifier {
  private readonly store: DeviceStore;
  private readonly senders: Senders;
  private readonly logger: FastifyBaseLogger | undefined;
  private readonly dedupe: DedupeWindow;

  constructor(options: NotifierOptions) {
    this.store = options.store;
    this.senders = options.senders;
    this.logger = options.logger;
    this.dedupe = options.dedupe ?? new DedupeWindow();
  }

  async dispatch(req: NotifyRequest): Promise<NotifyResult> {
    const key = dedupeKey(req.eventid, req.status, req.recipient);
    if (this.dedupe.check(key)) {
      this.logger?.info(
        { eventid: req.eventid, status: req.status },
        'notify: duplicate inside window, dropped',
      );
      return { sent: 0, failed: 0, devices: 0, deduped: true, removed: [] };
    }

    const all = this.store.findByRecipient(req.recipient, req.server);
    // Apply each device's own severity switches and quiet hours. A device that
    // has never sent preferences is not filtered, so nothing changes for it.
    const at = new Date();
    const devices = all.filter(
      (d) => !d.prefs || shouldNotify(d.prefs, req.severity, req.status, at),
    );
    const suppressed = all.length - devices.length;
    if (suppressed > 0) {
      this.logger?.info(
        { eventid: req.eventid, status: req.status, suppressed },
        'notify: suppressed by device preferences',
      );
    }
    if (devices.length === 0) {
      this.logger?.info(
        { eventid: req.eventid, status: req.status },
        all.length === 0
          ? 'notify: recipient has no registered devices'
          : 'notify: every device suppressed it',
      );
      return { sent: 0, failed: 0, devices: 0, deduped: false, removed: [] };
    }

    const notification: PushNotification = {
      title: req.title,
      body: req.body,
      eventid: req.eventid,
      hostname: req.hostname,
      severity: req.severity,
      status: req.status,
      ...(req.boardHint ? { boardHint: req.boardHint } : {}),
    };

    const outcomes = await Promise.all(devices.map((d) => this.sendOne(d, notification)));

    const result: NotifyResult = {
      sent: 0,
      failed: 0,
      devices: devices.length,
      deduped: false,
      removed: [],
    };
    for (const outcome of outcomes) {
      if (outcome.sent) result.sent += 1;
      else result.failed += 1;
      if (outcome.removedHash) result.removed.push(outcome.removedHash);
    }
    this.logger?.info(
      {
        eventid: req.eventid,
        status: req.status,
        severity: req.severity,
        sent: result.sent,
        failed: result.failed,
      },
      'notify: dispatched',
    );
    return result;
  }

  private async sendOne(
    device: DeviceRecord,
    notification: PushNotification,
  ): Promise<{ sent: boolean; removedHash?: string }> {
    const sender = this.senders[device.platform];
    const tokenHash = hashToken(device.deviceToken);
    if (!sender) {
      this.logger?.warn(
        { platform: device.platform, tokenHash },
        'notify: platform not configured on this relay',
      );
      return { sent: false };
    }

    let outcome;
    try {
      outcome = await sender.send(device.deviceToken, notification);
    } catch (err) {
      this.logger?.error({ platform: device.platform, tokenHash, err }, 'notify: sender threw');
      return { sent: false };
    }

    if (outcome.ok) return { sent: true };

    this.logger?.warn(
      {
        platform: device.platform,
        tokenHash,
        reason: outcome.reason,
        invalidToken: outcome.invalidToken,
      },
      'notify: send failed',
    );
    if (outcome.invalidToken) {
      await this.store.removeByHash(tokenHash);
      this.logger?.info(
        { platform: device.platform, tokenHash },
        'notify: removed device with invalid token',
      );
      return { sent: false, removedHash: tokenHash };
    }
    return { sent: false };
  }
}
