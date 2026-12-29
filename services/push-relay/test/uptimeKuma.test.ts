import { describe, expect, it } from 'vitest';
import {
  classifyMonitor,
  isListedMonitor,
  kumaEventId,
  parseKumaMessage,
  parseKumaStatus,
  parseMonitorName,
} from '../src/uptimeKuma.js';

describe('parseMonitorName', () => {
  it('reads the native nested shape', () => {
    expect(parseMonitorName({ monitor: { name: 'Transmitter A' } })).toBe('Transmitter A');
  });

  it('reads the flat custom-body shape', () => {
    expect(parseMonitorName({ monitorName: 'Transmitter A' })).toBe('Transmitter A');
  });

  it('prefers the native shape when both are present', () => {
    expect(parseMonitorName({ monitor: { name: 'Native' }, monitorName: 'Flat' })).toBe('Native');
  });

  it('trims surrounding whitespace', () => {
    expect(parseMonitorName({ monitor: { name: '  Transmitter A  ' } })).toBe('Transmitter A');
  });

  it('is null for a blank, missing or non-object body', () => {
    expect(parseMonitorName({ monitor: { name: '   ' } })).toBeNull();
    expect(parseMonitorName({ monitor: {} })).toBeNull();
    expect(parseMonitorName({})).toBeNull();
    expect(parseMonitorName(null)).toBeNull();
    expect(parseMonitorName('Transmitter A')).toBeNull();
  });
});

describe('parseKumaStatus', () => {
  it('maps a down beat to PROBLEM and an up beat to RESOLVED', () => {
    expect(parseKumaStatus({ heartbeat: { status: 0 } })).toBe('PROBLEM');
    expect(parseKumaStatus({ heartbeat: { status: 1 } })).toBe('RESOLVED');
  });

  it('accepts the flat shape and string forms', () => {
    expect(parseKumaStatus({ status: 0 })).toBe('PROBLEM');
    expect(parseKumaStatus({ status: 'down' })).toBe('PROBLEM');
    expect(parseKumaStatus({ status: 'UP' })).toBe('RESOLVED');
    expect(parseKumaStatus({ status: '1' })).toBe('RESOLVED');
  });

  // Pending and maintenance are ordinary traffic that must not page.
  it('is null for pending and maintenance beats', () => {
    expect(parseKumaStatus({ heartbeat: { status: 2 } })).toBeNull();
    expect(parseKumaStatus({ heartbeat: { status: 3 } })).toBeNull();
  });

  it('is null for anything unrecognised', () => {
    expect(parseKumaStatus({ heartbeat: { status: 'sideways' } })).toBeNull();
    expect(parseKumaStatus({})).toBeNull();
    expect(parseKumaStatus(null)).toBeNull();
  });
});

describe('isListedMonitor', () => {
  const allow = ['Transmitter A', 'Transmitter B'];

  it('matches a configured name', () => {
    expect(isListedMonitor('Transmitter A', allow)).toBe(true);
  });

  it('ignores case and surrounding whitespace', () => {
    expect(isListedMonitor('  transmitter a  ', allow)).toBe(true);
    expect(isListedMonitor('TRANSMITTER B', allow)).toBe(true);
  });

  // The whole point of the gate: widening the match is how a restriction stops
  // being one. A decommissioned transmitter must not inherit Critical.
  it('does not match on a substring in either direction', () => {
    expect(isListedMonitor('Transmitter A - decommissioned', allow)).toBe(false);
    expect(isListedMonitor('Transmitter', allow)).toBe(false);
    expect(isListedMonitor('Backup Transmitter A', allow)).toBe(false);
  });

  it('fails closed on an empty allowlist', () => {
    expect(isListedMonitor('Transmitter A', [])).toBe(false);
  });
});

describe('kumaEventId', () => {
  it('is stable across spelling differences, so retries dedupe against each other', () => {
    expect(kumaEventId('Transmitter A')).toBe(kumaEventId('  transmitter a  '));
  });

  it('distinguishes different monitors', () => {
    expect(kumaEventId('Transmitter A')).not.toBe(kumaEventId('Transmitter B'));
  });
});

describe('parseKumaMessage', () => {
  it('returns the message when present and an empty string otherwise', () => {
    expect(parseKumaMessage({ msg: '[Transmitter A] [Down] ECONNREFUSED' })).toBe(
      '[Transmitter A] [Down] ECONNREFUSED',
    );
    expect(parseKumaMessage({})).toBe('');
    expect(parseKumaMessage(null)).toBe('');
  });
});

describe('classifyMonitor', () => {
  const eas = ['VPN | Global Protect (Palo Alto)'];
  const standard = ['Office printer'];

  it('puts a name on the EAS list in the eas tier', () => {
    expect(classifyMonitor('VPN | Global Protect (Palo Alto)', eas, standard)).toBe('eas');
  });

  it('puts a name on the second list in the standard tier', () => {
    expect(classifyMonitor('Office printer', eas, standard)).toBe('standard');
  });

  it('is null for a name on neither, which is the unchanged default', () => {
    expect(classifyMonitor('Something else', eas, standard)).toBeNull();
    expect(classifyMonitor('Office printer', [], [])).toBeNull();
  });

  // Adding a second list must never be able to downgrade something that was
  // already allowed to ring a muted phone.
  it('lets EAS win when a name is on both lists', () => {
    expect(classifyMonitor('Shared', ['Shared'], ['Shared'])).toBe('eas');
  });

  it('matches the second list on whole names too', () => {
    expect(classifyMonitor('Office printer - spare', eas, standard)).toBeNull();
  });
});
