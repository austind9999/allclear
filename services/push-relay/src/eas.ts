/**
 * Which events may ring through a silenced phone.
 *
 * Critical Alerts are the strongest thing an app can do to someone: they ring
 * through the ring/silent switch and every Focus mode. Apple grants the
 * entitlement only to apps that can enforce the use they described, and refused
 * this one twice while severity was the only gate - a Zabbix administrator
 * could raise a printer to Disaster and the relay would have rung a phone at
 * 03:00 for toner.
 *
 * So severity alone no longer decides it. An event also has to come from a host
 * group named in `EAS_HOST_GROUPS`: the transmitter groups that carry the
 * Emergency Alert System. Membership lives in Zabbix, the list of groups that
 * count lives in the relay's environment, and neither can be widened from
 * inside the app.
 *
 * Fail closed. An empty list means no event qualifies, so a relay that was
 * never configured for this sends Time Sensitive rather than Critical. The
 * failure mode of a missing config is a notification that respects Focus, not
 * one that overrides a mute switch.
 */

/** Zabbix sends {TRIGGER.HOSTGROUP.NAME}: group names separated by ", ". */
export function parseHostGroups(input: unknown): string[] {
  if (typeof input !== 'string') return [];
  const groups: string[] = [];
  for (const raw of input.split(',')) {
    const name = raw.trim();
    if (name !== '' && !groups.includes(name)) groups.push(name);
  }
  return groups;
}

/** Case- and whitespace-insensitive: group names are typed by hand in two places. */
const fold = (name: string): string => name.trim().toLowerCase();

/**
 * True when the event names at least one configured EAS host group.
 *
 * Exact names, not substrings. "Transmitters - decommissioned" must not
 * qualify because "Transmitters" is configured; widening the match is how a
 * restriction stops being one.
 */
export function isEasCritical(
  eventGroups: readonly string[],
  easHostGroups: readonly string[],
): boolean {
  if (easHostGroups.length === 0 || eventGroups.length === 0) return false;
  const wanted = new Set(easHostGroups.map(fold));
  return eventGroups.some((g) => wanted.has(fold(g)));
}
