/**
 * The critical alert tones a device may choose between.
 *
 * Only a **new Disaster problem on an EAS transmitter group** is ever sent as
 * a critical alert, so this picker changes the sound of the one notification
 * that rings through a silenced phone and nothing else. Every other
 * notification uses the system sound. That is only about the sound: a new
 * Disaster on any other group is still Time Sensitive and still pierces a
 * Focus (severity.ts, `interruptionLevel`), it just will not ring a phone
 * whose ring/silent switch is off.
 *
 * The file names must match what the iOS app bundles in
 * `ios/App/App/Sounds/` and what the relay sends as APNs `sound.name`
 * (services/push-relay/src/sounds.ts, which keeps its own copy because it has
 * no workspace dependencies). A name the app does not ship plays *silence*,
 * not the default, so `test-vectors/critical-sounds.json` is asserted by both
 * sides.
 */
export type CriticalSoundKey = 'default' | 'triad' | 'twotone' | 'pulse' | 'sweep' | 'lowknock';

export const CRITICAL_SOUND_FILES: Record<CriticalSoundKey, string> = {
  default: 'default',
  triad: 'allclear-triad.caf',
  twotone: 'allclear-twotone.caf',
  pulse: 'allclear-pulse.caf',
  sweep: 'allclear-sweep.caf',
  lowknock: 'allclear-lowknock.caf',
};

export const CRITICAL_SOUND_KEYS = Object.keys(CRITICAL_SOUND_FILES) as CriticalSoundKey[];

/** Picker labels. The hint says what it sounds like, not what it is for. */
export const CRITICAL_SOUND_LABEL: Record<CriticalSoundKey, { label: string; hint: string }> = {
  default: { label: 'System default', hint: "Apple's critical alert sound" },
  triad: { label: 'Triad', hint: 'Three rising beeps, repeated' },
  twotone: { label: 'Two-tone', hint: 'Alternating high and low' },
  pulse: { label: 'Pulse', hint: 'Rapid bursts - hardest to sleep through' },
  sweep: { label: 'Sweep', hint: 'Rising, siren-like' },
  lowknock: { label: 'Low knock', hint: 'Deep double-knock - carries through a pocket' },
};

export function isCriticalSoundKey(value: unknown): value is CriticalSoundKey {
  return typeof value === 'string' && value in CRITICAL_SOUND_FILES;
}

/**
 * Where the Settings preview plays from.
 *
 * The `.caf` files APNs names are native bundle resources at the app bundle's
 * root; the WebView serves `public/` and cannot reach them. So the same tones
 * ship a second time as small AAC files under `public/sounds/`, which
 * `cap sync` copies like any other web asset. ~16 kB each.
 *
 * `default` has no preview: it is Apple's sound, the app does not have a copy,
 * and inventing one would teach the wrong expectation.
 */
export function previewUrl(key: CriticalSoundKey): string | null {
  return key === 'default' ? null : `sounds/${key}.m4a`;
}
