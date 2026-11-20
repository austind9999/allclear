import { ApnsError, Notification, Priority, PushType } from 'apns2';
import { describe, expect, it } from 'vitest';
import { buildApnsNotification, classifyApnsError } from '../src/senders/apns.js';
import { buildFcmMessage, classifyFcmError } from '../src/senders/fcm.js';
import { notificationData } from '../src/senders/types.js';
import type { PushNotification, SendStyle } from '../src/senders/types.js';

const TOKEN = 'a'.repeat(64);

/** RELAY_VISIBLE_ALERTS=true: the OS draws the alert, the app never gets a say. */
const VISIBLE: SendStyle = { visibleAlerts: true };

const disaster: PushNotification = {
  title: 'Disaster — kxyz-tx-01',
  body: 'Transmitter output power below 10%',
  eventid: '90001',
  hostname: 'kxyz-tx-01',
  severity: 5,
  status: 'PROBLEM',
  boardHint: 'KXYZ',
};

describe('notificationData', () => {
  it('is an all-string dictionary for deep-linking', () => {
    expect(notificationData(disaster)).toEqual({
      eventid: '90001',
      hostname: 'kxyz-tx-01',
      severity: '5',
      status: 'PROBLEM',
      boardHint: 'KXYZ',
    });
    const { boardHint: _omit, ...noHint } = disaster;
    expect(notificationData(noHint)).not.toHaveProperty('boardHint');
  });

  it('carries the alert text under the keys the app reads when asked to', () => {
    expect(notificationData(disaster, { includeAlertText: true })).toEqual({
      eventid: '90001',
      hostname: 'kxyz-tx-01',
      severity: '5',
      status: 'PROBLEM',
      boardHint: 'KXYZ',
      subject: disaster.title,
      message: disaster.body,
    });
  });
});

describe('buildApnsNotification', () => {
  const config = { bundleId: 'org.example.allclear', critical: false };

  it('is a silent background push by default so the device can filter it', () => {
    const n = buildApnsNotification(TOKEN, disaster, config);
    expect(n).toBeInstanceOf(Notification);
    expect(n.deviceToken).toBe(TOKEN);
    expect(n.pushType).toBe(PushType.background);
    // APNs refuses a background push at any priority above 5.
    expect(n.priority).toBe(Priority.throttled);
    const payload = n.buildApnsOptions();
    expect(payload.aps['content-available']).toBe(1);
    expect(payload.aps).not.toHaveProperty('alert');
    expect(payload.aps).not.toHaveProperty('sound');
    expect(payload.aps).not.toHaveProperty('badge');
    expect(payload.aps).not.toHaveProperty('interruption-level');
  });

  it('groups by eventid and carries the text the app needs to compose the notification', () => {
    const n = buildApnsNotification(TOKEN, disaster, config);
    expect(n.options).toMatchObject({
      topic: 'org.example.allclear',
      threadId: '90001',
      collapseId: '90001',
    });
    const payload = n.buildApnsOptions();
    expect(payload.aps['thread-id']).toBe('90001');
    expect(payload).toMatchObject({
      eventid: '90001',
      hostname: 'kxyz-tx-01',
      severity: '5',
      status: 'PROBLEM',
      boardHint: 'KXYZ',
      subject: disaster.title,
      message: disaster.body,
    });
    const exp = n.options.expiration as number;
    expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 3600);
  });

  describe('with RELAY_VISIBLE_ALERTS=true', () => {
    it('sends an alert push the OS draws, without duplicating the text in data', () => {
      const n = buildApnsNotification(TOKEN, disaster, config, VISIBLE);
      expect(n.options).toMatchObject({
        type: PushType.alert,
        priority: Priority.immediate,
        topic: 'org.example.allclear',
        threadId: '90001',
        collapseId: '90001',
        alert: { title: disaster.title, body: disaster.body },
      });
      const payload = n.buildApnsOptions();
      expect(payload.aps.alert).toEqual({ title: disaster.title, body: disaster.body });
      expect(payload.aps).not.toHaveProperty('content-available');
      expect(payload.aps['thread-id']).toBe('90001');
      expect(payload).toMatchObject({
        eventid: '90001',
        hostname: 'kxyz-tx-01',
        severity: '5',
        status: 'PROBLEM',
      });
      expect(payload).not.toHaveProperty('subject');
      expect(payload).not.toHaveProperty('message');
    });

    it('uses time-sensitive for a new Disaster problem when critical alerts are not enabled', () => {
      const payload = buildApnsNotification(TOKEN, disaster, config, VISIBLE).buildApnsOptions();
      expect(payload.aps['interruption-level']).toBe('time-sensitive');
      expect(payload.aps.sound).toBe('default');
    });

    it('uses critical with a critical sound for an EAS Disaster problem when enabled', () => {
      const payload = buildApnsNotification(
        TOKEN,
        { ...disaster, easCritical: true },
        { ...config, critical: true },
        VISIBLE,
      ).buildApnsOptions();
      expect(payload.aps['interruption-level']).toBe('critical');
      expect(payload.aps.sound).toEqual({ critical: 1, name: 'default', volume: 1 });
    });

    it('uses the tone the device chose, at full critical volume', () => {
      const payload = buildApnsNotification(
        TOKEN,
        { ...disaster, easCritical: true, criticalSound: 'allclear-pulse.caf' },
        { ...config, critical: true },
        VISIBLE,
      ).buildApnsOptions();
      expect(payload.aps.sound).toEqual({
        critical: 1,
        name: 'allclear-pulse.caf',
        volume: 1,
      });
    });

    // The tone only ever applies to a critical alert. Everything else uses the
    // system sound, so a chosen tone must not leak into an ordinary push.
    it('ignores the chosen tone when the alert is not critical', () => {
      const payload = buildApnsNotification(
        TOKEN,
        { ...disaster, criticalSound: 'allclear-pulse.caf' },
        { ...config, critical: true },
        VISIBLE,
      ).buildApnsOptions();
      expect(payload.aps['interruption-level']).toBe('time-sensitive');
      expect(payload.aps.sound).toBe('default');
    });

    // A Disaster on something outside the EAS groups - a printer an operator
    // raised to Disaster - pierces a Focus but never a silenced phone.
    it('keeps a non-EAS Disaster at time-sensitive with an ordinary sound', () => {
      const payload = buildApnsNotification(
        TOKEN,
        disaster,
        { ...config, critical: true },
        VISIBLE,
      ).buildApnsOptions();
      expect(payload.aps['interruption-level']).toBe('time-sensitive');
      expect(payload.aps.sound).toBe('default');
    });

    it('never uses critical or time-sensitive for a recovery, even for Disaster', () => {
      const resolved: PushNotification = {
        ...disaster,
        status: 'RESOLVED',
        title: 'Resolved — kxyz-tx-01',
      };
      const payload = buildApnsNotification(
        TOKEN,
        resolved,
        { ...config, critical: true },
        VISIBLE,
      ).buildApnsOptions();
      expect(payload.aps['interruption-level']).toBe('active');
      expect(payload.aps.sound).toBe('default');
    });

    it('maps every severity below Disaster to active, High included', () => {
      const level = (severity: PushNotification['severity']) =>
        buildApnsNotification(TOKEN, { ...disaster, severity }, config, VISIBLE).buildApnsOptions()
          .aps['interruption-level'];
      expect(level(4)).toBe('active');
      expect(level(3)).toBe('active');
      expect(level(2)).toBe('active');
      expect(level(1)).toBe('active');
      expect(level(0)).toBe('active');
    });
  });
});

describe('classifyApnsError', () => {
  const notification = new Notification(TOKEN, {});
  const apnsError = (statusCode: number, reason: string) =>
    new ApnsError({ statusCode, notification, response: { reason, timestamp: 0 } });

  it('flags 410 and token-related reasons as invalid tokens', () => {
    expect(classifyApnsError(apnsError(410, 'Unregistered'))).toEqual({
      ok: false,
      reason: 'APNs 410 Unregistered',
      invalidToken: true,
    });
    expect(classifyApnsError(apnsError(400, 'BadDeviceToken'))).toMatchObject({
      ok: false,
      invalidToken: true,
    });
    expect(classifyApnsError(apnsError(400, 'DeviceTokenNotForTopic'))).toMatchObject({
      ok: false,
      invalidToken: true,
    });
  });

  it('keeps the device on transient or configuration errors', () => {
    expect(classifyApnsError(apnsError(429, 'TooManyRequests'))).toMatchObject({
      ok: false,
      invalidToken: false,
    });
    expect(classifyApnsError(apnsError(403, 'InvalidProviderToken'))).toMatchObject({
      ok: false,
      invalidToken: false,
    });
    expect(classifyApnsError(new Error('socket hang up'))).toEqual({
      ok: false,
      reason: 'socket hang up',
      invalidToken: false,
    });
    expect(classifyApnsError('weird')).toMatchObject({
      ok: false,
      reason: 'weird',
      invalidToken: false,
    });
  });
});

describe('buildFcmMessage', () => {
  it('is data-only by default: nothing for Android to draw before the app filters', () => {
    const message = buildFcmMessage('fcm-token', disaster);
    expect(message).not.toHaveProperty('notification');
    expect(message.android).not.toHaveProperty('notification');
    expect(message).toMatchObject({
      token: 'fcm-token',
      android: { priority: 'high', ttl: 3_600_000 },
    });
  });

  it('carries the deep-link data plus the text the app composes the notification from', () => {
    expect(buildFcmMessage('fcm-token', disaster).data).toEqual({
      eventid: '90001',
      hostname: 'kxyz-tx-01',
      severity: '5',
      status: 'PROBLEM',
      boardHint: 'KXYZ',
      subject: disaster.title,
      message: disaster.body,
    });
  });

  it('keeps an iOS token routed through FCM a background push too', () => {
    expect(buildFcmMessage('fcm-token', disaster).apns).toEqual({
      headers: { 'apns-push-type': 'background', 'apns-priority': '5' },
      payload: { aps: { contentAvailable: true } },
    });
  });

  it('leaves the channel to the app: a data-only message names none', () => {
    const channel = (severity: PushNotification['severity']) =>
      buildFcmMessage('t', { ...disaster, severity }).android?.notification?.channelId;
    expect(channel(5)).toBeUndefined();
    expect(channel(3)).toBeUndefined();
  });

  describe('with RELAY_VISIBLE_ALERTS=true', () => {
    it('sends high priority with a 1 h ttl, tag = eventid and the deep-link data', () => {
      const message = buildFcmMessage('fcm-token', disaster, VISIBLE);
      expect(message).toMatchObject({
        token: 'fcm-token',
        notification: { title: disaster.title, body: disaster.body },
        data: {
          eventid: '90001',
          hostname: 'kxyz-tx-01',
          severity: '5',
          status: 'PROBLEM',
          boardHint: 'KXYZ',
        },
        android: {
          priority: 'high',
          ttl: 3_600_000,
          notification: { channelId: 'allclear-disaster', tag: '90001', sound: 'default' },
        },
      });
      expect(message.data).not.toHaveProperty('subject');
      expect(message.data).not.toHaveProperty('message');
    });

    it('picks the channel from the severity', () => {
      const channel = (severity: PushNotification['severity']) =>
        buildFcmMessage('t', { ...disaster, severity }, VISIBLE).android?.notification?.channelId;
      expect(channel(5)).toBe('allclear-disaster');
      expect(channel(4)).toBe('allclear-high');
      expect(channel(3)).toBe('allclear-default');
      expect(channel(0)).toBe('allclear-default');
    });
  });
});

describe('classifyFcmError', () => {
  it('flags unregistered / invalid registration tokens', () => {
    const err = Object.assign(new Error('Requested entity was not found.'), {
      code: 'messaging/registration-token-not-registered',
    });
    expect(classifyFcmError(err)).toEqual({
      ok: false,
      reason: 'FCM messaging/registration-token-not-registered: Requested entity was not found.',
      invalidToken: true,
    });
    expect(
      classifyFcmError(
        Object.assign(new Error('x'), { code: 'messaging/invalid-registration-token' }),
      ),
    ).toMatchObject({ ok: false, invalidToken: true });
  });

  it('keeps the device on other errors', () => {
    expect(
      classifyFcmError(Object.assign(new Error('x'), { code: 'messaging/internal-error' })),
    ).toMatchObject({
      ok: false,
      invalidToken: false,
    });
    expect(classifyFcmError(new Error('boom'))).toEqual({
      ok: false,
      reason: 'FCM boom',
      invalidToken: false,
    });
  });
});
