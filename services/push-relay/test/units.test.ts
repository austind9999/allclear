import { isEasCritical, parseHostGroups } from '../src/eas.js';
import { describe, expect, it } from 'vitest';
import { DedupeWindow, dedupeKey } from '../src/dedupe.js';
import { TokenBucketLimiter } from '../src/rateLimit.js';
import {
  androidChannel,
  interruptionLevel,
  parseSeverity,
  parseStatus,
  severityName,
} from '../src/severity.js';

describe('parseSeverity', () => {
  it('accepts 0-5 as numbers or numeric strings', () => {
    expect(parseSeverity(0)).toBe(0);
    expect(parseSeverity(5)).toBe(5);
    expect(parseSeverity('3')).toBe(3);
    expect(parseSeverity(' 4 ')).toBe(4);
  });

  it('accepts Zabbix severity names in any case', () => {
    expect(parseSeverity('Disaster')).toBe(5);
    expect(parseSeverity('HIGH')).toBe(4);
    expect(parseSeverity('average')).toBe(3);
    expect(parseSeverity('Warning')).toBe(2);
    expect(parseSeverity('Information')).toBe(1);
    expect(parseSeverity('info')).toBe(1);
    expect(parseSeverity('Not classified')).toBe(0);
  });

  it('rejects everything else', () => {
    expect(parseSeverity(6)).toBeNull();
    expect(parseSeverity(-1)).toBeNull();
    expect(parseSeverity(2.5)).toBeNull();
    expect(parseSeverity('55')).toBeNull();
    expect(parseSeverity('Catastrophic')).toBeNull();
    expect(parseSeverity(null)).toBeNull();
    expect(parseSeverity(undefined)).toBeNull();
    expect(parseSeverity({})).toBeNull();
  });

  it('names every level', () => {
    expect(severityName(5)).toBe('Disaster');
    expect(severityName(0)).toBe('Not classified');
  });
});

describe('parseStatus', () => {
  it("accepts the relay's words and Zabbix's {EVENT.VALUE}", () => {
    expect(parseStatus('PROBLEM')).toBe('PROBLEM');
    expect(parseStatus('problem')).toBe('PROBLEM');
    expect(parseStatus('1')).toBe('PROBLEM');
    expect(parseStatus(1)).toBe('PROBLEM');
    expect(parseStatus('RESOLVED')).toBe('RESOLVED');
    expect(parseStatus('0')).toBe('RESOLVED');
    expect(parseStatus(0)).toBe('RESOLVED');
    expect(parseStatus('OK')).toBe('RESOLVED');
    expect(parseStatus('recovery')).toBe('RESOLVED');
    expect(parseStatus('Update')).toBe('UPDATE');
  });

  it('rejects everything else', () => {
    expect(parseStatus('2')).toBeNull();
    expect(parseStatus(2)).toBeNull();
    expect(parseStatus('MAYBE')).toBeNull();
    expect(parseStatus(undefined)).toBeNull();
  });
});

describe('interruptionLevel', () => {
  it('reserves Time Sensitive for a new Disaster problem', () => {
    expect(interruptionLevel(5, 'PROBLEM', false)).toBe('time-sensitive');
    // The entitlement alone is not enough any more; see the EAS gate below.
    expect(interruptionLevel(5, 'PROBLEM', true)).toBe('time-sensitive');
  });

  // Critical rings through the mute switch, so it needs the entitlement AND an
  // event from an EAS transmitter group. Either one missing means the quieter
  // level, which is what makes the restriction one Apple can check.
  it('needs the entitlement and an EAS group together to go critical', () => {
    expect(interruptionLevel(5, 'PROBLEM', true, true)).toBe('critical');
    expect(interruptionLevel(5, 'PROBLEM', true, false)).toBe('time-sensitive');
    expect(interruptionLevel(5, 'PROBLEM', false, true)).toBe('time-sensitive');
    expect(interruptionLevel(5, 'PROBLEM', false, false)).toBe('time-sensitive');
  });

  it('will not make a non-Disaster critical however it is tagged', () => {
    expect(interruptionLevel(4, 'PROBLEM', true, true)).toBe('active');
    expect(interruptionLevel(5, 'RESOLVED', true, true)).toBe('active');
    expect(interruptionLevel(5, 'UPDATE', true, true)).toBe('active');
  });

  it('leaves a Disaster recovery or update to Focus', () => {
    // Good news, and an update to something already known. Neither is worth
    // breaking a Sleep Focus for.
    expect(interruptionLevel(5, 'RESOLVED', true)).toBe('active');
    expect(interruptionLevel(5, 'UPDATE', true)).toBe('active');
  });

  it('leaves High and below to Focus, problems included', () => {
    // High was Time Sensitive until 1.0.10; only Disaster pierces a Focus now.
    expect(interruptionLevel(4, 'PROBLEM', true)).toBe('active');
    expect(interruptionLevel(3, 'PROBLEM', true)).toBe('active');
    expect(interruptionLevel(0, 'PROBLEM', true)).toBe('active');
  });
});

describe('androidChannel', () => {
  it('has three channels', () => {
    expect(androidChannel(5)).toBe('allclear-disaster');
    expect(androidChannel(4)).toBe('allclear-high');
    expect(androidChannel(3)).toBe('allclear-default');
    expect(androidChannel(1)).toBe('allclear-default');
  });
});

describe('DedupeWindow', () => {
  it('reports a repeat inside the window and forgets it afterwards', () => {
    let now = 0;
    const window = new DedupeWindow(60_000, () => now);
    const key = dedupeKey('90001', 'PROBLEM', 'ada.dawson');

    expect(window.check(key)).toBe(false);
    now = 30_000;
    expect(window.check(key)).toBe(true);
    now = 59_999;
    expect(window.check(key)).toBe(true);
    now = 60_000;
    expect(window.check(key)).toBe(false);
  });

  it('a repeat does not extend the window', () => {
    let now = 0;
    const window = new DedupeWindow(60_000, () => now);
    window.check('k');
    now = 50_000;
    expect(window.check('k')).toBe(true);
    now = 60_000;
    expect(window.check('k')).toBe(false);
  });

  it('sweeps expired keys so the map does not grow', () => {
    let now = 0;
    const window = new DedupeWindow(1_000, () => now);
    for (let i = 0; i < 50; i++) window.check(`k${i}`);
    expect(window.size).toBe(50);
    now = 1_000;
    window.check('fresh');
    expect(window.size).toBe(1);
  });

  it('keys differ by eventid, status and recipient', () => {
    const base = dedupeKey('1', 'PROBLEM', 'ada.dawson');
    expect(dedupeKey('2', 'PROBLEM', 'ada.dawson')).not.toBe(base);
    expect(dedupeKey('1', 'RESOLVED', 'ada.dawson')).not.toBe(base);
    expect(dedupeKey('1', 'PROBLEM', 'ben.ortiz')).not.toBe(base);
  });
});

describe('TokenBucketLimiter', () => {
  it('allows a burst up to capacity and then refuses with a retry hint', () => {
    const now = 0;
    const limiter = new TokenBucketLimiter(3, 60_000, () => now);
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(true);
    const refused = limiter.take('k');
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(20);
  });

  it('refills steadily: 60 per minute means one token per second', () => {
    let now = 0;
    const limiter = new TokenBucketLimiter(60, 60_000, () => now);
    for (let i = 0; i < 60; i++) expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(false);
    now = 1_000;
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(false);
  });

  it('refund puts a token back, never above capacity, and ignores unknown keys', () => {
    const now = 0;
    const limiter = new TokenBucketLimiter(2, 60_000, () => now);
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(false);
    limiter.refund('k');
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(false);

    // Refunding beyond capacity does not create extra budget.
    limiter.refund('k');
    limiter.refund('k');
    limiter.refund('k');
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(true);
    expect(limiter.take('k').allowed).toBe(false);

    expect(() => limiter.refund('never-seen')).not.toThrow();
    expect(limiter.take('never-seen').allowed).toBe(true);
  });

  it('keeps separate buckets per key and sweeps full ones', () => {
    let now = 0;
    const limiter = new TokenBucketLimiter(1, 60_000, () => now);
    expect(limiter.take('a').allowed).toBe(true);
    expect(limiter.take('b').allowed).toBe(true);
    expect(limiter.take('a').allowed).toBe(false);
    now = 60_000;
    limiter.sweep();
    expect(limiter.take('a').allowed).toBe(true);
  });
});

describe('EAS host groups', () => {
  it('parses the comma-space list Zabbix sends, dropping blanks and repeats', () => {
    expect(parseHostGroups('Transmitters, KXYZ Transmitter Site')).toEqual([
      'Transmitters',
      'KXYZ Transmitter Site',
    ]);
    expect(parseHostGroups('  A , , A ,B ')).toEqual(['A', 'B']);
    expect(parseHostGroups('')).toEqual([]);
    expect(parseHostGroups(undefined)).toEqual([]);
    expect(parseHostGroups(42)).toEqual([]);
  });

  it('matches a configured group regardless of case or padding', () => {
    expect(isEasCritical(['transmitters'], ['Transmitters'])).toBe(true);
    expect(isEasCritical([' KXYZ Transmitter Site '], ['kxyz transmitter site'])).toBe(true);
  });

  it('matches whole names only', () => {
    // Substring matching would let "Transmitters - decommissioned" ring a
    // silenced phone because "Transmitters" is configured.
    expect(isEasCritical(['Transmitters - decommissioned'], ['Transmitters'])).toBe(false);
    expect(isEasCritical(['Transmitters'], ['Transmitters - decommissioned'])).toBe(false);
  });

  it('qualifies when any one of the event groups is configured', () => {
    expect(isEasCritical(['Printers', 'Transmitters'], ['Transmitters'])).toBe(true);
  });

  // Fail closed: an unconfigured relay must not be able to ring through a mute
  // switch, so "no list" means "nothing qualifies", never "everything does".
  it('qualifies nothing when either side is empty', () => {
    expect(isEasCritical(['Transmitters'], [])).toBe(false);
    expect(isEasCritical([], ['Transmitters'])).toBe(false);
    expect(isEasCritical([], [])).toBe(false);
  });
});
