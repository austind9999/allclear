import { describe, expect, it } from 'vitest';
import cases from '../../../test-vectors/notify-filter.cases.json' with { type: 'json' };
import { parseDevicePrefs, shouldNotify, type DevicePrefs } from '../src/notifyFilter.js';
import type { Severity } from '../src/severity.js';

describe('shared truth table (must match apps/mobile/src/data/notifyFilter.ts)', () => {
  for (const c of cases.cases) {
    it(c.why, () => {
      const prefs: DevicePrefs = { notif: c.notif };
      expect(shouldNotify(prefs, c.severity as Severity)).toBe(c.expected);
    });
  }
});

describe('parseDevicePrefs', () => {
  const good = {
    notif: { disaster: true, high: true, average: true, warning: false, info: false },
  };

  it('accepts a well-formed block', () => {
    expect(parseDevicePrefs(good)).toEqual(good);
  });

  it('treats an absent switch as on, matching the app default for an unwritten key', () => {
    const parsed = parseDevicePrefs({ notif: { disaster: false } });
    expect(parsed?.notif).toEqual({
      disaster: false,
      high: true,
      average: true,
      warning: true,
      info: true,
    });
  });

  it('accepts the shape older app builds still send, and drops the time-window keys', () => {
    // A phone on a previous build keeps its severity filtering across a relay
    // deploy rather than losing it; the quiet-hours window it sends is ignored,
    // because silencing by time of day is now the phone's Focus mode.
    const legacy = {
      ...good,
      quietHours: { start: '22:00', end: '07:00' },
      utcOffsetMinutes: -300,
    };
    expect(parseDevicePrefs(legacy)).toEqual(good);
  });

  it.each([
    ['not an object', 42],
    ['null', null],
    ['missing notif', { quietHours: { start: '22:00', end: '07:00' } }],
    ['notif that is not an object', { notif: 'yes' }],
  ])('rejects %s', (_why, input) => {
    expect(parseDevicePrefs(input)).toBeNull();
  });
});
