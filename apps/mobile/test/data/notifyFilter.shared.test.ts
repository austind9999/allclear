import { describe, expect, it } from 'vitest';
import cases from '../../../../test-vectors/notify-filter.cases.json' with { type: 'json' };
import { shouldNotify } from '@/data/notifyFilter';
import { DEFAULT_PREFS } from '@/model/types';
import type { Severity } from '@allclear/zabbix-client';

/**
 * The same table services/push-relay/test/notifyFilter.test.ts asserts. The
 * relay applies these rules server-side and the app shows them in Settings, so
 * a divergence means the Settings screen is describing something the user does
 * not actually get. The relay cannot import this module (it is standalone, with
 * its own Docker build context), so the table is the contract between them.
 */
const at = (hhmm: string): Date => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(2026, 2, 5, h, m, 0, 0);
  return d;
};

describe('shared truth table (must match services/push-relay/src/notifyFilter.ts)', () => {
  for (const c of cases.cases) {
    it(c.why, () => {
      const prefs = { ...DEFAULT_PREFS, notif: c.notif, quietHours: c.quietHours };
      // The relay derives this from the event status; the app is told it.
      const ringsThrough = c.status === 'PROBLEM';
      expect(shouldNotify(prefs, c.severity as Severity, at(c.time), ringsThrough)).toBe(
        c.expected,
      );
    });
  }
});
