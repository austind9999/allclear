import { describe, expect, it } from 'vitest';
import {
  clockHM,
  durationLabel,
  firstName,
  initials,
  relAge,
  shortName,
  startOfToday,
  tomorrowAt,
  untilHint,
} from './format';
import { NOW, at } from './testing';

describe('relAge', () => {
  it.each([
    [0, '<1m'],
    [59, '<1m'],
    [60, '1m'],
    [3599, '59m'],
    [3600, '1h'],
    [47 * 3600 + 1800, '47h'],
    [48 * 3600, '2d'],
    [10 * 86400, '10d'],
  ])('%d seconds ago → %s', (ago, expected) => {
    expect(relAge(NOW - ago, NOW)).toBe(expected);
  });

  it('never goes negative for clocks slightly in the future', () => {
    expect(relAge(NOW + 30, NOW)).toBe('<1m');
  });
});

describe('clockHM', () => {
  it('formats local 24-hour time with zero padding', () => {
    expect(clockHM(at(9, 41))).toBe('09:41');
    expect(clockHM(at(0, 5))).toBe('00:05');
    expect(clockHM(at(23, 59))).toBe('23:59');
  });
});

describe('untilHint', () => {
  it('is "until unsuppressed" for an open end', () => {
    expect(untilHint(null, NOW)).toBe('until unsuppressed');
  });
  it('uses an arrow for the same local day', () => {
    expect(untilHint(at(10, 41), NOW)).toBe('→ 10:41');
    expect(untilHint(at(23, 59), NOW)).toBe('→ 23:59');
  });
  it('names the weekday for another day', () => {
    // 2026-09-05 is a Saturday; the next day is Sunday
    expect(untilHint(at(8, 0, 1), NOW)).toBe('Sun 08:00');
    expect(untilHint(at(8, 0, -1), NOW)).toBe('Fri 08:00');
  });
});

describe('durationLabel', () => {
  it.each([
    [30, 'less than a minute'],
    [60, '1 minute'],
    [1800, '30 minutes'],
    [3600, '1 hour'],
    [4 * 3600, '4 hours'],
    [86400, '1 day'],
    [2 * 86400, '2 days'],
  ])('%d s → %s', (seconds, expected) => {
    expect(durationLabel(seconds)).toBe(expected);
  });
});

describe('names', () => {
  it('initials', () => {
    expect(initials('Ada Dawson')).toBe('AD');
    expect(initials('Chidi Okoro Jr')).toBe('CJ');
    expect(initials('ben')).toBe('BE');
    expect(initials('  ')).toBe('');
  });
  it('shortName', () => {
    expect(shortName('Ada Dawson')).toBe('Ada D.');
    expect(shortName('Dana Ruiz Ortiz')).toBe('Dana O.');
    expect(shortName('eli')).toBe('eli');
    expect(shortName('')).toBe('');
  });
  it('firstName', () => {
    expect(firstName('Ben Ortiz')).toBe('Ben');
    expect(firstName('Eli')).toBe('Eli');
  });
});

describe('day helpers', () => {
  it('startOfToday is local midnight', () => {
    const start = startOfToday(NOW);
    expect(start).toBe(at(0, 0));
    expect(clockHM(start)).toBe('00:00');
  });
  it('tomorrowAt is the given hour on the next local day', () => {
    expect(tomorrowAt(8, NOW)).toBe(at(8, 0, 1));
    expect(clockHM(tomorrowAt(8, NOW))).toBe('08:00');
  });
});
