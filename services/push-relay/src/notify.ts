/**
 * Turns one Zabbix webhook call into pushes for every device the recipient
 * registered, drops repeats inside the dedupe window, and forgets devices whose
 * token the provider reports as dead.
 */
import type { FastifyBaseLogger } from 'fastify';
import { DedupeWindow, dedupeKey } from './dedupe.js';
import type { PushNotification, Senders } from './senders/types.js';
import type { DeviceRecord, DeviceStore } from './store.js';
import { severityName } from './severity.js';
import type { Severity } from './severity.js';
import { hashToken } from './store.js';
import { shouldNotify } from './notifyFilter.js';
import { criticalSoundFile } from './sounds.js';

export interface NotifyRequest extends PushNotification {
  /** Zabbix username - the action's {ALERT.SENDTO}. */
  recipient: string;
  /**
   * Which Zabbix origins this notification may reach: one normalised frontend
   * URL, a list of them (the configured allowlist, when the caller named no
   * server), or null to match the recipient on every origin. Null is only safe
   * on a relay serving one Zabbix server - see Store.findByRecipient.
   */
  server: string | readonly string[] | null;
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

export interface TestResult {
  /** 1 when the provider accepted the push, else 0. */
  sent: number;
  /** True when the device's own severity switch stopped it before sending. */
  suppressed: boolean;
  /** True when the provider reported the token dead and the device was removed. */
  removed?: boolean;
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
        { eventid: req.eventid, status: req.status, severity: req.severity },
        'notify: duplicate inside window, dropped',
      );
      return { sent: 0, failed: 0, devices: 0, deduped: true, removed: [] };
    }

    const all = this.store.findByRecipient(req.recipient, req.server);
    // Apply each device's own severity switches. A device that has never sent
    // preferences is not filtered, so nothing changes for it. Time of day is
    // not consulted: that is the phone's Focus mode.
    const devices = all.filter((d) => !d.prefs || shouldNotify(d.prefs, req.severity));
    const suppressed = all.length - devices.length;
    if (suppressed > 0) {
      this.logger?.info(
        {
          eventid: req.eventid,
          status: req.status,
          severity: req.severity,
          matched: all.length,
          suppressed,
        },
        'notify: suppressed by device preferences',
      );
    }
    if (devices.length === 0) {
      // The lines someone reads at 3am asking "why did this not reach me?".
      // Without `severity` they cannot tell a correctly filtered Information
      // problem from a Disaster that a broken preference swallowed.
      this.logger?.info(
        { eventid: req.eventid, status: req.status, severity: req.severity, matched: all.length },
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
      ...(req.easCritical ? { easCritical: true } : {}),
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

  /**
   * A test push the device asked for itself (POST /devices/:token/test). It
   * takes the same path a real alert would - the device's own severity switch,
   * then the platform sender - so the phone sees exactly what a page at that
   * severity does, including nothing at all when the switch is off. Dedupe is
   * skipped: every test carries a fresh event id and nobody retries it.
   */
  async sendTest(device: DeviceRecord, severity: Severity, eventid: string): Promise<TestResult> {
    const tokenHash = hashToken(device.deviceToken);
    if (device.prefs && !shouldNotify(device.prefs, severity)) {
      this.logger?.info({ tokenHash, severity }, 'test push: suppressed by device preferences');
      return { sent: 0, suppressed: true };
    }
    const outcome = await this.sendOne(device, {
      title: 'Allclear test',
      body: `Test push at ${severityName(severity)} severity. Tap to return to Settings.`,
      eventid,
      hostname: '',
      severity,
      status: 'PROBLEM',
      test: true,
    });
    this.logger?.info(
      { tokenHash, severity, sent: outcome.sent, removed: Boolean(outcome.removedHash) },
      'test push: dispatched',
    );
    return {
      sent: outcome.sent ? 1 : 0,
      suppressed: false,
      ...(outcome.removedHash ? { removed: true } : {}),
    };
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
      outcome = await sender.send(device.deviceToken, {
        ...notification,
        criticalSound: criticalSoundFile(device.prefs?.criticalSound),
      });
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
