/**
 * Severity vocabulary: Zabbix 0–5 → the app's five keys, labels, CSS variables
 * and status words. Pure, dependency-free, used by model, store and screens.
 */
import type { Severity } from '@allclear/zabbix-client';
import type { SeverityKey, StatusWord } from './types';

export const SEV_KEY_LABEL: Record<SeverityKey, string> = {
  disaster: 'Disaster',
  high: 'High',
  average: 'Average',
  warning: 'Warning',
  info: 'Information',
};

/** Short label for the five-column counts ("Info" instead of "Information"). */
export const SEV_KEY_SHORT: Record<SeverityKey, string> = {
  disaster: 'Disaster',
  high: 'High',
  average: 'Average',
  warning: 'Warning',
  info: 'Info',
};

export function severityKey(s: Severity): SeverityKey {
  switch (s) {
    case 5:
      return 'disaster';
    case 4:
      return 'high';
    case 3:
      return 'average';
    case 2:
      return 'warning';
    default:
      // 1 Information and 0 Not classified both list under Information
      return 'info';
  }
}

export function severityFromKey(k: SeverityKey): Severity {
  switch (k) {
    case 'disaster':
      return 5;
    case 'high':
      return 4;
    case 'average':
      return 3;
    case 'warning':
      return 2;
    case 'info':
      return 1;
  }
}

export function severityLabel(s: Severity): string {
  return SEV_KEY_LABEL[severityKey(s)];
}

/** CSS colour for a severity: var(--sev-disaster) … var(--sev-info) */
export function severityVar(s: Severity | SeverityKey): string {
  const key = typeof s === 'number' ? severityKey(s) : s;
  return `var(--sev-${key})`;
}

/**
 * Colour of a host/board given its worst counted severity. No problems →
 * green, unless the host is in maintenance → accent.
 */
export function statusVar(worst: Severity | null, inMaintenance = false): string {
  if (worst !== null && worst >= 2) return severityVar(worst);
  if (inMaintenance) return 'var(--color-accent)';
  return 'var(--ok)';
}

export function statusWord(worst: Severity | null, inMaintenance = false): StatusWord {
  if (worst !== null && worst >= 5) return 'Down';
  if (worst !== null && worst >= 3) return 'Degraded';
  if (worst !== null && worst >= 2) return 'Warning';
  return inMaintenance ? 'Maintenance' : 'OK';
}

/** 16 % tint for pills and rings */
export const tint = (color: string): string => `color-mix(in srgb, ${color} 16%, transparent)`;
/** 55 % for glows: box-shadow: 0 0 10px glow(color) */
export const glow = (color: string): string => `color-mix(in srgb, ${color} 55%, transparent)`;
