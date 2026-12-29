import { describe, expect, it } from 'vitest';
import {
  isEasMonitor,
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

describe('isEasMonitor', () => {
  const allow = ['Transmitter A', 'Transmitter B'];

  it('matches a configured name', () => {
    expect(isEasMonitor('Transmitter A', allow)).toBe(true);
  });

  it('ignores case and surrounding whitespace', () => {
    expect(isEasMonitor('  transmitter a  ', allow)).toBe(true);
    expect(isEasMonitor('TRANSMITTER B', allow)).toBe(true);
  });

  // The whole point of the gate: widening the match is how a restriction stops
  // being one. A decommissioned transmitter must not inherit Critical.
  it('does not match on a substring in either direction', () => {
    expect(isEasMonitor('Transmitter A - decommissioned', allow)).toBe(false);
    expect(isEasMonitor('Transmitter', allow)).toBe(false);
    expect(isEasMonitor('Backup Transmitter A', allow)).toBe(false);
  });

  it('fails closed on an empty allowlist', () => {
    expect(isEasMonitor('Transmitter A', [])).toBe(false);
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
