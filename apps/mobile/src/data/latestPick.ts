/**
 * Host detail: which of a host's items are worth showing.
 *
 *  - `pickLatest`     the 3 "Latest data" rows, chosen per device kind by
 *                     item-name regexes, topped up with numeric items by name
 *  - `pickMetric`     the item charted in the 24 h sparkline (first numeric pick)
 *  - `pickPingItem`   the icmpping / agent.ping item whose trends give 30-day availability
 *  - `uptimeFromTrends` weighted mean of hourly averages -> 0..1
 *  - `lastSeen`       newest lastclock across the items
 *
 * Nothing here is organisation-specific: the kind names are the defaults from
 * config/kinds.json and are matched loosely so renamed kinds still work.
 */
import type { Item, TrendPoint } from '@allclear/zabbix-client';

export interface KindPreference {
  /** matched case-insensitively against the kind name */
  kind: RegExp;
  /** item-name regexes, in display order */
  items: readonly RegExp[];
}

const re = (s: string): RegExp => new RegExp(s, 'i');

export const KIND_PREFERENCES: readonly KindPreference[] = [
  { kind: /transmit/i, items: [re('forward power'), re('reflected'), re('PA temp')] },
  { kind: /power|\bups\b|environment/i, items: [re('battery'), re('load'), re('runtime')] },
  {
    kind: /router|wan|switch|network|firewall/i,
    items: [re('cpu'), re('uptime'), re('ports?\\b'), re('icmp loss')],
  },
  { kind: /\bstl\b|audio/i, items: [re('link'), re('\\bRSL\\b'), re('errors?')] },
  { kind: /storage|\bnas\b|\bsan\b/i, items: [re('volume'), re('disks?\\b'), re('temp')] },
  { kind: /server|application|virtual/i, items: [re('cpu'), re('memory'), re('uptime')] },
];

export const LATEST_COUNT = 3;

/** float (0) and unsigned (3) items can be charted and averaged. */
export const isNumericItem = (item: Pick<Item, 'valueType'>): boolean =>
  item.valueType === 0 || item.valueType === 3;

const byName = (a: Item, b: Item): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

export function preferencesFor(kind: string): readonly RegExp[] {
  return KIND_PREFERENCES.find((p) => p.kind.test(kind))?.items ?? [];
}

/**
 * Up to 3 items: one per preferred regex (first match by name, numeric items
 * preferred), then the first numeric items by name, then anything else.
 */
export function pickLatest(kind: string, items: Item[]): Item[] {
  const chosen: Item[] = [];
  const has = (it: Item): boolean => chosen.some((c) => c.itemid === it.itemid);
  const sorted = [...items].sort(byName);

  for (const rx of preferencesFor(kind)) {
    if (chosen.length >= LATEST_COUNT) break;
    const candidates = sorted.filter((it) => !has(it) && rx.test(it.name));
    const pick = candidates.find(isNumericItem) ?? candidates[0];
    if (pick) chosen.push(pick);
  }
  for (const it of sorted) {
    if (chosen.length >= LATEST_COUNT) break;
    if (!has(it) && isNumericItem(it)) chosen.push(it);
  }
  for (const it of sorted) {
    if (chosen.length >= LATEST_COUNT) break;
    if (!has(it)) chosen.push(it);
  }
  return chosen;
}

/** The sparkline item: the first numeric "latest" pick, else any numeric item. */
export function pickMetric(latest: Item[], items: Item[]): Item | null {
  return latest.find(isNumericItem) ?? [...items].sort(byName).find(isNumericItem) ?? null;
}

/**
 * The availability item. Zabbix ICMP templates ship `icmpping`, `icmppingsec`
 * and `icmppingloss`; only the first is 0/1. Agent hosts have `agent.ping`.
 */
export function pickPingItem(items: Item[]): Item | null {
  const key = (it: Item): string => it.key.toLowerCase();
  const exact = items.find((it) => /^icmpping(\[|$)/.test(key(it)));
  if (exact) return exact;
  const agent = items.find((it) => /^agent\.ping(\[|$)/.test(key(it)));
  if (agent) return agent;
  return (
    items.find((it) => {
      const k = key(it);
      return (
        k.startsWith('icmpping') && !k.startsWith('icmppingsec') && !k.startsWith('icmppingloss')
      );
    }) ?? null
  );
}

/**
 * Availability 0..1 from hourly trends of a 0/1 ping item: each hour's average
 * weighted by its sample count. null when there is nothing to average.
 */
export function uptimeFromTrends(trends: TrendPoint[]): number | null {
  let weight = 0;
  let sum = 0;
  for (const t of trends) {
    const n = Number.isFinite(t.num) && t.num > 0 ? t.num : 0;
    if (n === 0 || !Number.isFinite(t.avg)) continue;
    weight += n;
    sum += t.avg * n;
  }
  if (weight === 0) return null;
  return Math.min(1, Math.max(0, sum / weight));
}

/** Unix seconds of the newest value across the items, or null when none has one. */
export function lastSeen(items: Item[]): number | null {
  let max = 0;
  for (const it of items) if (it.lastClock > max) max = it.lastClock;
  return max > 0 ? max : null;
}
