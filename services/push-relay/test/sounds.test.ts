import { describe, expect, it } from 'vitest';
import vectors from '../../../test-vectors/critical-sounds.json' with { type: 'json' };
import { CRITICAL_SOUND_FILES, criticalSoundFile, isCriticalSoundKey } from '../src/sounds.js';

describe('critical alert sounds', () => {
  it('matches the shared vector the app also asserts', () => {
    expect(CRITICAL_SOUND_FILES).toEqual(vectors.files);
  });

  // A file name the app does not bundle is silence, not a fallback, so an
  // unknown key has to resolve here rather than being passed through.
  it('resolves anything unrecognised to the system sound', () => {
    expect(criticalSoundFile('triad')).toBe('allclear-triad.caf');
    expect(criticalSoundFile('default')).toBe('default');
    expect(criticalSoundFile('a-tone-from-a-newer-app')).toBe('default');
    expect(criticalSoundFile(undefined)).toBe('default');
    expect(criticalSoundFile(null)).toBe('default');
    expect(criticalSoundFile(7)).toBe('default');
  });

  it('recognises exactly the catalogued keys', () => {
    expect(isCriticalSoundKey('pulse')).toBe(true);
    expect(isCriticalSoundKey('PULSE')).toBe(false);
    expect(isCriticalSoundKey('')).toBe(false);
  });
});
