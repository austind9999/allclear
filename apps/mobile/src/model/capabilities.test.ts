import { describe, expect, it } from 'vitest';
import { supportsManualSuppress } from './capabilities';

describe('supportsManualSuppress', () => {
  it('is true from 6.2 on', () => {
    for (const version of ['6.2', '6.2.0', '6.2.11', '6.4.5', '7.0.9', '7.2.1', '8.0.0']) {
      expect(supportsManualSuppress(version)).toBe(true);
    }
  });

  it('is false before 6.2', () => {
    for (const version of ['6.0', '6.0.30', '5.4.12', '5.0.0', '4.4.10']) {
      expect(supportsManualSuppress(version)).toBe(false);
    }
  });

  it('is false while the version is unknown or unparseable', () => {
    expect(supportsManualSuppress(null)).toBe(false);
    expect(supportsManualSuppress(undefined)).toBe(false);
    expect(supportsManualSuppress('')).toBe(false);
    expect(supportsManualSuppress('   ')).toBe(false);
    expect(supportsManualSuppress('not a version')).toBe(false);
  });

  it('tolerates pre-release suffixes and surrounding whitespace', () => {
    expect(supportsManualSuppress(' 7.4.0rc1 ')).toBe(true);
    expect(supportsManualSuppress('6.2.0alpha1')).toBe(true);
    expect(supportsManualSuppress('6.0.0rc2')).toBe(false);
  });
});
