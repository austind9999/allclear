/**
 * Host detail: status, tags, three stat cards, latest data, a 24 h sparkline,
 * open problems, siblings on the same board, and the maintenance / Zabbix
 * actions. Latest data and history load on demand via loadHostDetail.
 */
import { useEffect } from 'react';
import { ArrowSquareOut, Wrench } from '@phosphor-icons/react';
import type { HistoryPoint, Item } from '@allclear/zabbix-client';
import Screen from '@/components/Screen';
import { BackHeader, Dot, EmptyState, Kicker, Stat } from '@/components/primitives';
import { ProblemRow, SiblingRow } from '@/components/rows';
import { clockHM } from '@/model';
import { statusVar } from '@/model/severity';
import type { HostView } from '@/model/types';
import { useStore } from '@/store';
import { useBackLabel, useDerived } from '@/store/hooks';
import '@/styles/hosts.css';

// ───────────────────────────── formatting ─────────────────────────────

const BINARY_UNITS = new Set(['B', 'Bps']);
const SI_PREFIXES = ['', 'K', 'M', 'G', 'T', 'P'];

function trimNumber(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return String(rounded);
}

/**
 * "3.4 kW" · "61%" · "1.2 GB" · "212 d" · "Locked" - the value the way Zabbix's
 * latest data page would show it: numbers rounded to 2 decimals and scaled
 * (1024 for bytes, 1000 otherwise) when they carry a unit.
 */
export function formatItemValue(item: Pick<Item, 'lastValue' | 'units' | 'valueType'>): string {
  const raw = item.lastValue;
  if (raw === '' || raw === undefined || raw === null) return '—';
  const numeric = item.valueType === 0 || item.valueType === 3;
  if (!numeric) return item.units ? `${raw} ${item.units}` : raw;

  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  const units = item.units;

  if (!units) return trimNumber(n);
  if (units === '%') return `${trimNumber(n)}%`;
  if (units === 'uptime' || units === 's') return formatDuration(n);
  if (units === 'unixtime') return n > 0 ? clockHM(n) : '—';

  const base = BINARY_UNITS.has(units) ? 1024 : 1000;
  let value = Math.abs(n);
  let i = 0;
  while (value >= base && i < SI_PREFIXES.length - 1) {
    value /= base;
    i += 1;
  }
  const sign = n < 0 ? '-' : '';
  return `${sign}${trimNumber(value)} ${SI_PREFIXES[i] ?? ''}${units}`;
}

/** "3 d 4 h" · "2 h 10 m" · "45 s" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} m`;
  if (m > 0) return `${m} m`;
  return `${s} s`;
}

/** "99.96%" from a 0..1 availability, or "—" */
export function formatUptime(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return `${(Math.min(1, Math.max(0, ratio)) * 100).toFixed(2)}%`;
}

// ───────────────────────────── sparkline ─────────────────────────────

export const SPARK_W = 330;
export const SPARK_H = 72;
const SPARK_X_MAX = 300;
const SPARK_Y_MIN = 8;
const SPARK_Y_MAX = 64;

export interface Sparkline {
  /** SVG polyline points, x 0..300 · y 8..64 (y grows downwards) */
  points: string;
  endX: number;
  endY: number;
}

/** Scale history points into the 330×72 view box; null when there is nothing to draw. */
export function sparkline(points: readonly HistoryPoint[]): Sparkline | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.clock - b.clock);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return null;

  let lo = Infinity;
  let hi = -Infinity;
  for (const p of sorted) {
    if (p.value < lo) lo = p.value;
    if (p.value > hi) hi = p.value;
  }
  const span = last.clock - first.clock;
  const range = hi - lo;
  const xOf = (clock: number): number =>
    span === 0 ? SPARK_X_MAX : ((clock - first.clock) / span) * SPARK_X_MAX;
  const yOf = (value: number): number =>
    range === 0
      ? (SPARK_Y_MIN + SPARK_Y_MAX) / 2
      : SPARK_Y_MAX - ((value - lo) / range) * (SPARK_Y_MAX - SPARK_Y_MIN);
  const round = (n: number): number => Math.round(n * 10) / 10;

  const coords = sorted.map((p) => `${round(xOf(p.clock))} ${round(yOf(p.value))}`);
  return {
    points: coords.join(' '),
    endX: round(xOf(last.clock)),
    endY: round(yOf(last.value)),
  };
}

// ───────────────────────────── siblings ─────────────────────────────

/** Siblings on the same board, worst first, at most `limit`. */
export function siblingsOf(host: HostView, boardHosts: readonly HostView[], limit = 4): HostView[] {
  return boardHosts
    .filter((h) => h.hostid !== host.hostid)
    .sort((a, b) => (b.worst ?? -1) - (a.worst ?? -1))
    .slice(0, limit);
}

// ───────────────────────────── screen ─────────────────────────────

export default function HostDetailScreen({ hostid }: { hostid: string }) {
  const d = useDerived();
  const backLabel = useBackLabel();
  const pop = useStore((s) => s.pop);
  const openHost = useStore((s) => s.openHost);
  const openProblem = useStore((s) => s.openProblem);
  const openSheet = useStore((s) => s.openSheet);
  const endMaintenance = useStore((s) => s.endMaintenance);
  const openInZabbix = useStore((s) => s.openInZabbix);
  const hostLink = useStore((s) => s.hostLink);
  const loadHostDetail = useStore((s) => s.loadHostDetail);
  const detail = useStore((s) => s.hostDetail[hostid] ?? null);

  const view = d.hostsById.get(hostid) ?? null;

  useEffect(() => {
    void loadHostDetail(hostid);
  }, [hostid, loadHostDetail]);

  useEffect(() => {
    if (!view) pop();
  }, [view, pop]);

  if (!view) return null;

  const color = statusVar(view.worst, view.inMaintenance);
  const healthy = view.ok && !view.inMaintenance;
  const textColor = healthy ? 'var(--color-neutral-500)' : color;
  const worstProblem = view.counted[0] ?? null;
  const statusLine =
    view.worst !== null && worstProblem ? `${view.status} · ${worstProblem.age}` : 'Healthy';

  const groupTags = view.host.groups.slice(0, 4);
  const problemCount = view.problems.length;
  // "· 4 hours" only when the window's end is known; see HostView.maintenanceLabel.
  const maintLabel = view.inMaintenance ? view.maintenanceLabel : null;

  const latest = detail?.latest ?? [];
  const loading = detail === null || (detail.loading && latest.length === 0);
  const latestClock = detail?.lastSeen ?? d.now;
  const metric = detail?.metric ?? null;
  const spark = metric ? sparkline(metric.points) : null;

  const board = d.boardsById.get(view.boardId) ?? null;
  const siblings = board ? siblingsOf(view, board.hosts) : [];

  const link = hostLink(hostid);

  return (
    <Screen variant="detail" label={view.name}>
      <BackHeader label={backLabel} onBack={pop} right={`${view.kind} · Zabbix`} />

      <div className="stack-8">
        <h1 className="detail-title">{view.name}</h1>
        <div className="host-status">
          <Dot color={color} glow={!healthy} />
          <span style={{ color: textColor }}>{statusLine}</span>
          <span className="host-status__sep" aria-hidden>
            ·
          </span>
          <span className="host-status__addr">
            {view.iface ? `${view.iface} · ` : ''}
            {view.address}
          </span>
        </div>
        {view.inMaintenance || groupTags.length > 0 ? (
          <div className="tags">
            {view.inMaintenance ? (
              <span className="tag tag-accent">
                {maintLabel === null ? 'In maintenance' : `In maintenance · ${maintLabel}`}
              </span>
            ) : null}
            {groupTags.map((g) => (
              <span key={g.groupid} className="tag tag-neutral">
                {g.name}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="stat-grid-3">
        <Stat label="Uptime 30d" value={formatUptime(detail?.uptime30d)} />
        <Stat label="Last seen" value={detail?.lastSeen ? clockHM(detail.lastSeen) : '—'} />
        <Stat label="Problems" value={problemCount} color={problemCount > 0 ? color : undefined} />
      </div>

      <div className="card-14">
        <div className="card-head">
          <span>Latest data</span>
          <span>
            {view.iface ? `${view.iface} · ` : ''}
            {clockHM(latestClock)}
          </span>
        </div>
        {latest.length > 0 ? (
          <div className="latest-grid">
            {latest.slice(0, 3).map((item) => (
              <div key={item.itemid} className="latest-item">
                <span className="latest-item__k">{item.name}</span>
                <span className="latest-item__v">{formatItemValue(item)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="latest-grid" aria-busy={loading}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="latest-item">
                <span className="latest-item__k">{loading ? 'Loading' : 'No item'}</span>
                <span className="latest-item__v">—</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {metric && spark ? (
        <div className="card-14">
          <div className="card-head">
            <span>{metric.item.name} · 24h</span>
            <span>{view.primaryTemplate}</span>
          </div>
          <svg
            className="spark"
            viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${metric.item.name} over the last 24 hours`}
          >
            <line
              x1="0"
              y1={SPARK_H / 2}
              x2={SPARK_W}
              y2={SPARK_H / 2}
              stroke="var(--color-divider)"
              strokeDasharray="3 4"
            />
            <polyline
              points={spark.points}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            <circle cx={spark.endX} cy={spark.endY} r={3} fill={statusVar(view.worst)} />
          </svg>
          <div className="card-foot">
            <span>{clockHM(d.now - 86400)} yesterday</span>
            <span style={{ color: textColor }}>{formatItemValue(metric.item)}</span>
          </div>
        </div>
      ) : detail && !detail.loading ? (
        <EmptyState>No numeric items on this host</EmptyState>
      ) : (
        <div className="card-14" aria-busy>
          <div className="card-head">
            <span>Metric · 24h</span>
            <span>{view.primaryTemplate}</span>
          </div>
          <div className="micro">Loading history…</div>
        </div>
      )}

      {problemCount > 0 ? (
        <section className="stack-8" aria-label="Open problems">
          <Kicker>Open problems</Kicker>
          {view.problems.map((p) => (
            <ProblemRow
              key={p.eventid}
              view={p}
              variant="host"
              onOpen={(v) => openProblem(v.eventid)}
            />
          ))}
        </section>
      ) : null}

      {siblings.length > 0 ? (
        <section className="stack" aria-label="Also on this board">
          <Kicker className="kind-head">Also at {view.boardName}</Kicker>
          {siblings.map((s) => (
            <SiblingRow key={s.hostid} view={s} onOpen={(v) => openHost(v.hostid)} />
          ))}
        </section>
      ) : null}

      <div className="host-actions">
        <button
          type="button"
          className={`btn btn-secondary${view.inMaintenance ? ' btn--accent' : ''}`}
          onClick={() =>
            view.inMaintenance
              ? void endMaintenance(hostid)
              : openSheet({ type: 'maintenance', hostid })
          }
        >
          <Wrench size={16} aria-hidden />
          {view.inMaintenance ? 'End maintenance' : 'Maintenance'}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={link === null}
          onClick={() => {
            if (link) void openInZabbix(link);
          }}
        >
          <ArrowSquareOut size={16} aria-hidden />
          Open in Zabbix
        </button>
      </div>
    </Screen>
  );
}
