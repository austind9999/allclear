/**
 * Deterministic synthesis of items, 24 h history and 30-day trends for the
 * demo transport. Everything derives from the host's template names and a
 * seeded PRNG, so the same host always shows the same numbers and tests can
 * assert on them.
 *
 * Three things keep the numbers honest against the sample problems:
 *  - `ctx.downSince`  a Disaster "unreachable / off air" problem on the host;
 *                     specs with a `down` value report it from then on
 *  - `ctx.elevated`   per-item targets taken from the open problems themselves
 *                     (a "CPU over 90 %" problem makes the CPU item read 94 %),
 *                     ramped in over the seconds before the problem started
 *  - `spec.stale`     polled SNMP/agent items stop updating while the host is
 *                     down instead of inventing fresh readings
 */
import type { ZbxHistoryPoint, ZbxHost, ZbxItem, ZbxTrend } from '../types';

export type SynthKind =
  | 'transmitter'
  | 'monitor'
  | 'ups'
  | 'stl'
  | 'switch'
  | 'network'
  | 'storage'
  | 'server'
  | 'certificate'
  | 'printer'
  | 'ping';

interface ItemSpec {
  key: string;
  name: string;
  units: string;
  /** 0 float · 3 unsigned */
  valueType: '0' | '3';
  base: number;
  /** amplitude of the slow drift + noise */
  spread: number;
  /** value reported while the host is down (undefined = keep reporting normally) */
  down?: number;
  /**
   * Polled over SNMP / the agent: while the host is down the item simply stops
   * getting values, so the last value freezes at its final pre-outage reading.
   * Takes precedence over `down`.
   */
  stale?: boolean;
  /** floor / ceiling for clamping */
  min?: number;
  max?: number;
  /** monotonic counter (uptime, page counts): value grows with the clock */
  counter?: boolean;
  /** units per second for a counter (default 1, i.e. seconds of uptime) */
  rate?: number;
  decimals?: number;
}

export const PING_ITEM: ItemSpec = {
  key: 'icmpping',
  name: 'ICMP ping',
  units: '',
  valueType: '3',
  base: 1,
  spread: 0,
  down: 0,
  min: 0,
  max: 1,
  decimals: 0,
};

const PING_RTT: ItemSpec = {
  key: 'icmppingsec',
  name: 'ICMP response time',
  units: 's',
  valueType: '0',
  base: 0.0021,
  spread: 0.0006,
  down: 0,
  min: 0,
  decimals: 4,
};

/** Shared by routers, firewalls and switches. */
const NETWORK_SPECS: ItemSpec[] = [
  {
    key: 'system.cpu.util',
    name: 'CPU utilization',
    units: '%',
    valueType: '0',
    base: 12,
    spread: 4,
    min: 0,
    max: 100,
    decimals: 2,
    stale: true,
  },
  {
    key: 'icmppingloss',
    name: 'ICMP loss',
    units: '%',
    valueType: '0',
    base: 0,
    spread: 0,
    down: 100,
    min: 0,
    max: 100,
    decimals: 0,
  },
  {
    key: 'system.uptime',
    name: 'Uptime',
    units: 'uptime',
    valueType: '3',
    base: 212 * 86_400,
    spread: 0,
    counter: true,
    decimals: 0,
    stale: true,
  },
];

const SPECS: Record<SynthKind, ItemSpec[]> = {
  transmitter: [
    {
      key: 'tx.forward.power',
      name: 'Forward power',
      units: 'W',
      valueType: '0',
      base: 3400,
      spread: 60,
      down: 0,
      min: 0,
      decimals: 0,
    },
    {
      key: 'tx.reflected.power',
      name: 'Reflected power',
      units: 'W',
      valueType: '0',
      base: 18,
      spread: 4,
      down: 0,
      min: 0,
      decimals: 0,
    },
    {
      key: 'tx.pa.temp',
      name: 'PA temperature',
      units: '°C',
      valueType: '0',
      base: 41,
      spread: 3,
      down: 24,
      min: 0,
      decimals: 1,
    },
  ],
  monitor: [
    {
      key: 'mod.total',
      name: 'Total modulation',
      units: '%',
      valueType: '0',
      base: 96,
      spread: 3,
      down: 0,
      min: 0,
      max: 130,
      decimals: 1,
    },
    {
      key: 'mod.pilot',
      name: 'Pilot level',
      units: '%',
      valueType: '0',
      base: 9,
      spread: 0.3,
      down: 0,
      min: 0,
      decimals: 2,
    },
    {
      key: 'mod.rssi',
      name: 'RF level',
      units: 'dBµV',
      valueType: '0',
      base: 72,
      spread: 2,
      down: 0,
      min: 0,
      decimals: 1,
    },
  ],
  ups: [
    {
      key: 'ups.battery.charge',
      name: 'Battery charge',
      units: '%',
      valueType: '0',
      base: 100,
      spread: 0.4,
      min: 0,
      max: 100,
      decimals: 1,
    },
    {
      key: 'ups.load',
      name: 'Load',
      units: '%',
      valueType: '0',
      base: 34,
      spread: 3,
      min: 0,
      max: 100,
      decimals: 1,
    },
    {
      key: 'ups.runtime',
      name: 'Battery runtime',
      units: 'min',
      valueType: '0',
      base: 71,
      spread: 2,
      min: 0,
      decimals: 0,
    },
  ],
  stl: [
    {
      key: 'stl.link.capacity',
      name: 'Link capacity',
      units: 'Mbps',
      valueType: '0',
      base: 92,
      spread: 6,
      min: 0,
      decimals: 0,
      stale: true,
    },
    {
      key: 'stl.rsl',
      name: 'RSL (receive level)',
      units: 'dBm',
      valueType: '0',
      base: -58,
      spread: 1.5,
      decimals: 1,
      stale: true,
    },
    {
      key: 'stl.snr',
      name: 'Link SNR',
      units: 'dB',
      valueType: '0',
      base: 31,
      spread: 2,
      min: 0,
      decimals: 1,
      stale: true,
    },
    {
      key: 'stl.errors',
      name: 'Errors 24h',
      units: '',
      valueType: '3',
      base: 0,
      spread: 0,
      min: 0,
      decimals: 0,
      stale: true,
    },
  ],
  switch: [
    ...NETWORK_SPECS,
    {
      key: 'net.if.up.count',
      name: 'Ports up',
      units: '',
      valueType: '3',
      base: 48,
      spread: 0,
      min: 0,
      decimals: 0,
      stale: true,
    },
  ],
  network: NETWORK_SPECS,
  storage: [
    {
      key: 'vfs.fs.pused',
      name: 'Volume used',
      units: '%',
      valueType: '0',
      base: 64,
      spread: 0.6,
      min: 0,
      max: 100,
      decimals: 2,
      stale: true,
    },
    {
      key: 'disk.temp',
      name: 'Disk temperature',
      units: '°C',
      valueType: '0',
      base: 38,
      spread: 1,
      min: 0,
      decimals: 0,
      stale: true,
    },
  ],
  server: [
    {
      key: 'system.cpu.util',
      name: 'CPU utilization',
      units: '%',
      valueType: '0',
      base: 9,
      spread: 5,
      min: 0,
      max: 100,
      decimals: 2,
      stale: true,
    },
    {
      key: 'vm.memory.util',
      name: 'Memory utilization',
      units: '%',
      valueType: '0',
      base: 61,
      spread: 3,
      min: 0,
      max: 100,
      decimals: 2,
      stale: true,
    },
    {
      key: 'system.uptime',
      name: 'Uptime',
      units: 'uptime',
      valueType: '3',
      base: 48 * 86_400,
      spread: 0,
      counter: true,
      decimals: 0,
      stale: true,
    },
  ],
  certificate: [
    {
      key: 'cert.not_after.days',
      name: 'Days until certificate expires',
      units: 'd',
      valueType: '3',
      base: 21,
      spread: 0,
      min: 0,
      decimals: 0,
      stale: true,
    },
  ],
  printer: [
    {
      key: 'printer.toner.black',
      name: 'Black toner',
      units: '%',
      valueType: '0',
      base: 47,
      spread: 1,
      min: 0,
      max: 100,
      decimals: 0,
      stale: true,
    },
    {
      key: 'printer.pages.total',
      name: 'Pages printed',
      units: '',
      valueType: '3',
      base: 128_400,
      spread: 0,
      counter: true,
      rate: 1 / 1800,
      decimals: 0,
      stale: true,
    },
  ],
  ping: [],
};

/** Device class for synthesis, from "<host name> <template names>". */
export function synthKindOf(host: Pick<ZbxHost, 'host' | 'name' | 'parentTemplates'>): SynthKind {
  const text = `${host.host} ${host.name} ${(host.parentTemplates ?? []).map((t) => t.name).join(' ')}`;
  if (/Nautel|Gates ?Air|Exciter|Transmitter/i.test(text)) return 'transmitter';
  if (/Inovonics/i.test(text)) return 'monitor';
  if (/\bUPS\b|APC/i.test(text)) return 'ups';
  if (/Intraplex|Cambium|PMP 450|\bSTL\b/i.test(text)) return 'stl';
  // routers before switches, so a Cisco-templated "-rtr" stays a router
  if (/PFSense|Peplink|Palo Alto|UniFi|-rtr|router|modem/i.test(text)) return 'network';
  if (/Cisco IOS|Arista|Netgear|switch/i.test(text)) return 'switch';
  if (/Synology|DiskStation|NAS/i.test(text)) return 'storage';
  // a host whose only job is the certificate check (a server that also has one
  // stays a server, with its CPU / memory / uptime)
  if (/certificate/i.test(text) && !/Linux|Windows|VMware|Icecast/i.test(text))
    return 'certificate';
  if (/Linux|Windows|VMware|Icecast|Zabbix/i.test(text)) return 'server';
  if (/printer|Copier/i.test(text)) return 'printer';
  return 'ping';
}

export function specsFor(kind: SynthKind): ItemSpec[] {
  return [...(SPECS[kind] ?? []), PING_ITEM, PING_RTT];
}

/** itemid = <hostid><index, two digits>. */
export function itemIdFor(hostid: string, index: number): string {
  return `${hostid}${String(index + 1).padStart(2, '0')}`;
}

export function hostIdOfItem(itemid: string): { hostid: string; index: number } | null {
  if (itemid.length < 3) return null;
  const index = Number(itemid.slice(-2)) - 1;
  if (!Number.isInteger(index) || index < 0) return null;
  return { hostid: itemid.slice(0, -2), index };
}

// ── deterministic noise ────────────────────────────────────────────────────

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 → [0, 1) */
function rand(seed: number): number {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function round(v: number, decimals: number): string {
  const s = v.toFixed(decimals);
  return decimals === 0 ? String(Math.round(Number(s))) : s;
}

/** An open problem pulling one item away from its healthy baseline. */
export interface ElevatedItem {
  /** item key on this host */
  key: string;
  /** value the item holds once the problem is open */
  value: number;
  /** unix seconds the problem started */
  since: number;
  /** seconds of ramp from the baseline up to `value`, ending at `since` */
  ramp: number;
}

export interface SynthContext {
  /** unix seconds "now" */
  now: number;
  /** when the host went down (Disaster problem), or null */
  downSince: number | null;
  /** item targets from the host's open problems */
  elevated: ElevatedItem[];
}

/** How much a counter has run beyond its base, seeded per host so no two match. */
function counterAt(spec: ItemSpec, itemid: string, clock: number, ctx: SynthContext): number {
  const windowStart = ctx.now - 30 * 86_400;
  const seeded = hashString(`${itemid}:counter`) % (90 * 86_400);
  return spec.base + (spec.rate ?? 1) * (seeded + Math.max(0, clock - windowStart));
}

/**
 * The baseline an item drifts around at this clock: the healthy `spec.base`,
 * the target of an open problem, or a point on the ramp between them.
 */
function baseAt(spec: ItemSpec, clock: number, ctx: SynthContext): number {
  const target = ctx.elevated.find((e) => e.key === spec.key);
  if (!target) return spec.base;
  if (clock >= target.since) return target.value;
  const rampStart = target.since - target.ramp;
  if (target.ramp <= 0 || clock <= rampStart) return spec.base;
  return spec.base + (target.value - spec.base) * ((clock - rampStart) / target.ramp);
}

/** Value of an item at a given clock. */
export function valueAt(spec: ItemSpec, itemid: string, clock: number, ctx: SynthContext): number {
  const isDown = ctx.downSince !== null && clock >= ctx.downSince;
  if (isDown && spec.stale !== true && spec.down !== undefined) return spec.down;
  if (spec.counter) return counterAt(spec, itemid, clock, ctx);
  const seed = hashString(itemid);
  const phase = (seed % 1000) / 1000;
  const slow = Math.sin((clock / 3600) * 0.9 + phase * Math.PI * 2);
  const noise = rand(seed ^ Math.floor(clock / 60)) * 2 - 1;
  let v = baseAt(spec, clock, ctx) + spec.spread * (0.6 * slow + 0.4 * noise);
  if (spec.min !== undefined) v = Math.max(spec.min, v);
  if (spec.max !== undefined) v = Math.min(spec.max, v);
  return v;
}

/** Unix seconds of the newest value a spec can have, or null while it still polls. */
function frozenAt(spec: ItemSpec, ctx: SynthContext): number | null {
  return spec.stale === true && ctx.downSince !== null ? ctx.downSince : null;
}

export function synthItems(host: ZbxHost, ctx: SynthContext): ZbxItem[] {
  const kind = synthKindOf(host);
  return specsFor(kind).map((spec, index) => {
    const itemid = itemIdFor(host.hostid, index);
    const frozen = frozenAt(spec, ctx);
    // a stale item keeps its last poll from before the outage, stamped then
    const stamp = frozen ?? ctx.now;
    const v = valueAt(spec, itemid, frozen === null ? ctx.now : frozen - 60, ctx);
    return {
      itemid,
      hostid: host.hostid,
      name: spec.name,
      key_: spec.key,
      lastvalue: round(v, spec.decimals ?? 2),
      lastclock: String(stamp - (stamp % 60)),
      units: spec.units,
      value_type: spec.valueType,
      tags: [{ tag: 'component', value: kind }],
    };
  });
}

export function specForItem(host: ZbxHost, itemid: string): ItemSpec | undefined {
  const parsed = hostIdOfItem(itemid);
  if (!parsed || parsed.hostid !== host.hostid) return undefined;
  return specsFor(synthKindOf(host))[parsed.index];
}

/** 10-minute samples between `from` and `till` (inclusive), oldest first. */
export function synthHistory(
  spec: ItemSpec,
  itemid: string,
  from: number,
  till: number,
  ctx: SynthContext,
): ZbxHistoryPoint[] {
  const step = 600;
  const start = Math.ceil(from / step) * step;
  const frozen = frozenAt(spec, ctx);
  const end = frozen === null ? till : Math.min(till, frozen);
  const out: ZbxHistoryPoint[] = [];
  for (let clock = start; clock <= end; clock += step) {
    out.push({
      itemid,
      clock: String(clock),
      value: round(valueAt(spec, itemid, clock, ctx), spec.decimals ?? 2),
      ns: '0',
    });
  }
  return out;
}

/**
 * Hourly aggregates between `from` and `till`. The ping item gets a couple of
 * deterministic historical dips so 30-day availability is not always 100 %.
 */
export function synthTrends(
  spec: ItemSpec,
  itemid: string,
  from: number,
  till: number,
  ctx: SynthContext,
): ZbxTrend[] {
  const hour = 3600;
  const start = Math.floor(from / hour) * hour;
  const frozen = frozenAt(spec, ctx);
  const end = frozen === null ? till : Math.min(till, frozen);
  const seed = hashString(`${itemid}:trend`);
  const dipHours = new Set<number>();
  if (spec.key === 'icmpping') {
    const dips = seed % 3; // 0–2 short outages in the window
    for (let i = 0; i < dips; i++) dipHours.add(Math.floor(rand(seed + i) * 700));
  }
  const out: ZbxTrend[] = [];
  let index = 0;
  for (let clock = start; clock <= end; clock += hour, index++) {
    const samples = [0, 600, 1200, 1800, 2400, 3000].map((o) =>
      valueAt(spec, itemid, clock + o, ctx),
    );
    let min = Math.min(...samples);
    const max = Math.max(...samples);
    let avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    if (dipHours.has(index) && (ctx.downSince === null || clock + hour <= ctx.downSince)) {
      min = 0;
      avg = 0.5 + rand(seed ^ index) * 0.4;
    }
    out.push({
      itemid,
      clock: String(clock),
      num: String(samples.length),
      value_min: round(min, spec.decimals ?? 2),
      value_avg: round(avg, 4),
      value_max: round(max, spec.decimals ?? 2),
    });
  }
  return out;
}
