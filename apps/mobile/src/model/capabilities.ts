/**
 * What a Zabbix server version supports.
 *
 * The screens need this before the client exists (to hide options a server
 * cannot honour), so the rule lives here as a pure function of the version
 * string as well as on `ZabbixClient.capabilities`.
 */

/** "6.2.1" → [6, 2]; unparseable → [0, 0]. */
function parseMajorMinor(apiVersion: string | null | undefined): [number, number] {
  const m = /^(\d+)(?:\.(\d+))?/.exec((apiVersion ?? '').trim());
  if (!m) return [0, 0];
  return [Number(m[1]), Number(m[2] ?? '0')];
}

/**
 * Manual suppression - event.acknowledge actions 32 (suppress) and 64
 * (unsuppress) plus `suppress_until` - exists from Zabbix 6.2. An unknown
 * version reads as unsupported.
 */
export function supportsManualSuppress(apiVersion: string | null | undefined): boolean {
  if (apiVersion === null || apiVersion === undefined || apiVersion.trim() === '') return false;
  const [major, minor] = parseMajorMinor(apiVersion);
  return major > 6 || (major === 6 && minor >= 2);
}
