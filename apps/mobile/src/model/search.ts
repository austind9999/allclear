/**
 * Host search - instant, case-insensitive substring match.
 */
import type { HostView } from './types';

/** "<visible name> <technical name> <templates> <group names>", lower-cased. */
function haystack(view: HostView): string {
  const { host } = view;
  return `${view.name} ${host.host} ${host.templates.join(' ')} ${host.groups.map((g) => g.name).join(' ')}`.toLowerCase();
}

/**
 * Instant, case-insensitive substring match on host name, technical name,
 * template names and host-group names. A query with several words matches
 * when every word is found somewhere in those fields ("kxyz nautel" finds the
 * transmitters at KXYZ). Returns at most `limit` rows (in host order) plus the
 * total match count. A blank query matches nothing.
 */
export function searchHosts(
  hosts: HostView[],
  query: string,
  limit = 40,
): { results: HostView[]; total: number } {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { results: [], total: 0 };
  const results: HostView[] = [];
  let total = 0;
  for (const view of hosts) {
    const hay = haystack(view);
    if (!tokens.every((t) => hay.includes(t))) continue;
    total += 1;
    if (results.length < limit) results.push(view);
  }
  return { results, total };
}
