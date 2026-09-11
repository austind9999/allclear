import { describe, expect, it } from 'vitest';
import cases from '../../../test-vectors/notify-filter.cases.json' with { type: 'json' };
import {
  inQuietHours,
  parseDevicePrefs,
  shouldNotify,
  type DevicePrefs,
} from '../src/notifyFilter.js';
import type { EventStatus, Severity } from '../src/severity.js';

/** The shared table evaluates at UTC offset 0, so "HH:MM" is the wall clock. */
const at = (hhmm: string): Date => new Date(`2026-03-05T${hhmm}:00.000Z`);

describe('shared truth table (must match apps/mobile/src/data/notifyFilter.ts)', () => {
  for (const c of cases.cases) {
    it(c.why, () => {
      const prefs: DevicePrefs = {
        notif: c.notif,
        quietHours: c.quietHours,
        utcOffsetMinutes: 0,
      };
      expect(shouldNotify(prefs, c.severity as Severity, c.status as EventStatus, at(c.time))).toBe(
        c.expected,
      );
    });
  }
});

describe('quiet hours use the device local time, not the relay clock', () => {
  const quiet = { start: '22:00', end: '07:00' };

  it('03:00 UTC is inside the window for a device at UTC+0', () => {
    expect(inQuietHours(quiet, at('03:00'), 0)).toBe(true);
  });

  it('03:00 UTC is 22:00 the previous day in New York (-300), still inside', () => {
    expect(inQuietHours(quiet, at('03:00'), -300)).toBe(true);
  });

  it('14:00 UTC is 09:00 in New York (-300), outside the window', () => {
    expect(inQuietHours(quiet, at('14:00'), -300)).toBe(false);
  });

  it('19:00 UTC is 06:00 next day in Sydney (+660), inside the window', () => {
    expect(inQuietHours(quiet, at('19:00'), 660)).toBe(true);
  });

  it('20:00 UTC is exactly 07:00 in Sydney (+660), and the end is exclusive', () => {
    expect(inQuietHours(quiet, at('20:00'), 660)).toBe(false);
  });
});

describe('parseDevicePrefs', () => {
  const good = {
    notif: { disaster: true, high: true, average: true, warning: false, info: false },
    quietHours: { start: '22:00', end: '07:00' },
    utcOffsetMinutes: -300,
  };

  it('accepts a well-formed block', () => {
    expect(parseDevicePrefs(good)).toEqual(good);
  });

  it('treats an absent switch as on, matching the app default for an unwritten key', () => {
    const parsed = parseDevicePrefs({ ...good, notif: { disaster: false } });
    expect(parsed?.notif).toEqual({
      disaster: false,
      high: true,
      average: true,
      warning: true,
      info: true,
    });
  });

  it.each([
    ['not an object', 42],
    ['missing quietHours', { notif: good.notif, utcOffsetMinutes: 0 }],
    ['unparseable time', { ...good, quietHours: { start: '25:00', end: '07:00' } }],
    ['missing offset', { notif: good.notif, quietHours: good.quietHours }],
    ['absurd offset', { ...good, utcOffsetMinutes: 5000 }],
  ])('rejects %s', (_why, input) => {
    expect(parseDevicePrefs(input)).toBeNull();
  });
});
