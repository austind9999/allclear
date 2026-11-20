/**
 * The critical alert tones a device may choose between.
 *
 * APNs carries a file *name*; the file itself ships inside the app bundle, so
 * this table and `apps/mobile/ios/App/App/Sounds/` have to agree. A name the
 * app does not ship plays nothing at all - iOS falls back to silence rather
 * than to the default - which is why an unknown key resolves to `default`
 * here instead of being passed through.
 *
 * `default` is the system critical alert sound and stays the default: an
 * engineer who never opens the picker gets what Apple ships.
 *
 * The same table exists in the app (apps/mobile/src/model/sounds.ts). It is
 * duplicated rather than imported for the same reason the notification filter
 * is: the relay has no workspace dependencies, and its Docker build context is
 * only services/push-relay, so it cannot reach repository-root files at build
 * time. test-vectors/critical-sounds.json is asserted by both sides' tests, so
 * the copies cannot drift without a red build.
 */
export type CriticalSoundKey = 'default' | 'triad' | 'twotone' | 'pulse' | 'sweep' | 'lowknock';

/** key -> APNs `sound.name`. `default` is APNs' own keyword, not a file. */
export const CRITICAL_SOUND_FILES: Record<CriticalSoundKey, string> = {
  default: 'default',
  triad: 'allclear-triad.caf',
  twotone: 'allclear-twotone.caf',
  pulse: 'allclear-pulse.caf',
  sweep: 'allclear-sweep.caf',
  lowknock: 'allclear-lowknock.caf',
};

export const CRITICAL_SOUND_KEYS = Object.keys(CRITICAL_SOUND_FILES) as CriticalSoundKey[];

export function isCriticalSoundKey(value: unknown): value is CriticalSoundKey {
  return typeof value === 'string' && value in CRITICAL_SOUND_FILES;
}

/**
 * The APNs `sound.name` for a device's choice. Anything unrecognised - an
 * older app, a hand-written registration, a key since removed - resolves to
 * the system sound, because a wrong file name is silence.
 */
export function criticalSoundFile(key: unknown): string {
  return isCriticalSoundKey(key) ? CRITICAL_SOUND_FILES[key] : CRITICAL_SOUND_FILES.default;
}
