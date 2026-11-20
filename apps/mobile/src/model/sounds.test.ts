import { describe, expect, it } from 'vitest';
import vectors from '../../../../test-vectors/critical-sounds.json' with { type: 'json' };
import {
  CRITICAL_SOUND_FILES,
  CRITICAL_SOUND_KEYS,
  CRITICAL_SOUND_LABEL,
  previewUrl,
} from './sounds';

describe('critical alert sounds', () => {
  // The relay keeps its own copy of this table because it has no workspace
  // dependencies. A name only one side knows plays silence on the device, not
  // the default, so the shared vector is what keeps them honest.
  it('matches the shared vector the relay also asserts', () => {
    expect(CRITICAL_SOUND_FILES).toEqual(vectors.files);
  });

  it('labels every key the picker will render', () => {
    for (const key of CRITICAL_SOUND_KEYS) {
      expect(CRITICAL_SOUND_LABEL[key]?.label).toBeTruthy();
      expect(CRITICAL_SOUND_LABEL[key]?.hint).toBeTruthy();
    }
  });

  it('keeps the system sound as the first choice', () => {
    expect(CRITICAL_SOUND_KEYS[0]).toBe('default');
    expect(CRITICAL_SOUND_FILES.default).toBe('default');
  });

  // Every other name is a real file the app has to bundle; APNs will not fall
  // back if it is missing.
  it('names a .caf file for every tone that is not the system sound', () => {
    for (const key of CRITICAL_SOUND_KEYS.filter((k) => k !== 'default')) {
      expect(CRITICAL_SOUND_FILES[key]).toMatch(/^allclear-[a-z]+\.caf$/);
    }
  });

  // The .caf file APNs names is a native bundle resource the WebView cannot
  // reach, so the preview plays a second copy shipped under public/.
  it('previews every tone except the system sound', () => {
    expect(previewUrl('default')).toBeNull();
    for (const key of CRITICAL_SOUND_KEYS.filter((k) => k !== 'default')) {
      expect(previewUrl(key)).toBe(`sounds/${key}.m4a`);
    }
  });
});
