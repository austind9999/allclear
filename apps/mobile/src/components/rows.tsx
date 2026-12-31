/**
 * List rows, tiles and rails shared by Status, Problems, Hosts and the detail
 * screens. Semantics (what counts, what is "ok") come from the model; these
 * components only paint a view.
 */
import type { ReactNode } from 'react';
import type {
  BoardView,
  HostView,
  ProblemView,
  SevCount,
  SeverityKey,
  UnknownBucket,
  UnknownSystem,
} from '@/model/types';
import { glow, severityVar, statusVar, tint } from '@/model/severity';
import { SEV_KEY_LABEL, SEV_KEY_SHORT } from '@/model/severity';
import { CheckIcon, Chevron, Dot } from './primitives';

/** "1 host" / "3 hosts" — tiny local helper, the model owns the real copy. */
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// ───────────────────────────── problem row ─────────────────────────────

export type ProblemRowVariant = 'status' | 'active' | 'acked' | 'host';

export function ProblemRow({
  view,
  variant,
  onOpen,
  onQuickAck,
}: {
  view: ProblemView;
  variant: ProblemRowVariant;
  onOpen: (view: ProblemView) => void;
  /** shown for 'status' and 'active' rows */
  onQuickAck?: (view: ProblemView) => void;
}) {
  const color = severityVar(view.severity);
  const stateColor =
    view.active && !view.assignee
      ? color
      : variant === 'acked'
        ? 'var(--color-neutral-400)'
        : 'var(--color-neutral-500)';
  const acked = view.problem.acknowledged;
  const showAck = (variant === 'status' || variant === 'active') && onQuickAck;

  const sub =
    variant === 'host'
      ? `${view.label} · ${view.age} · ${view.stateText}`
      : `${view.boardName} · ${view.hostName}`;

  return (
    <div className={`problem-row problem-row--${variant}`}>
      <div className="problem-row__bar" style={{ background: color }} />
      {/* the ::after overlay of this button makes the whole row tappable */}
      <button
        type="button"
        className="btn-plain problem-row__open"
        aria-label={view.problem.name}
        onClick={() => onOpen(view)}
      >
        <span className="problem-row__title ellipsis">{view.problem.name}</span>
        <span className="problem-row__sub ellipsis">{sub}</span>
      </button>
      <div className="problem-row__right">
        {variant === 'host' ? (
          <Chevron />
        ) : (
          <div className="problem-row__meta">
            {variant === 'status' ? (
              <span className="sev-pill" style={{ color, background: tint(color) }}>
                {view.label}
              </span>
            ) : (
              <span className="muted">{view.age}</span>
            )}
            <span style={{ color: stateColor }}>{view.stateText}</span>
          </div>
        )}
        {showAck ? (
          <button
            type="button"
            className="quick-ack"
            aria-pressed={acked}
            aria-label={acked ? 'Remove acknowledgement' : 'Acknowledge'}
            title={acked ? 'Remove acknowledgement' : 'Acknowledge'}
            onClick={(e) => {
              e.stopPropagation();
              onQuickAck(view);
            }}
          >
            <CheckIcon size={18} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

// ───────────────────────────── host row ─────────────────────────────

export function HostRow({
  view,
  sub,
  onOpen,
}: {
  view: HostView;
  /** e.g. "Board · Template" or just the template */
  sub: ReactNode;
  onOpen: (view: HostView) => void;
}) {
  const color = statusVar(view.worst, view.inMaintenance);
  return (
    <button type="button" className="tap-row host-row" onClick={() => onOpen(view)}>
      <Dot color={color} glow={!view.ok} />
      <span className="host-row__text">
        <span className="host-row__name ellipsis">{view.name}</span>
        <span className="host-row__sub ellipsis">{sub}</span>
      </span>
      <span
        className="host-row__status"
        style={{ color: view.ok && !view.inMaintenance ? 'var(--color-neutral-500)' : color }}
      >
        {view.status}
      </span>
      <Chevron />
    </button>
  );
}

/** Compact sibling row: dot · name · status (Host detail "Also on this board"). */
export function SiblingRow({ view, onOpen }: { view: HostView; onOpen: (v: HostView) => void }) {
  const color = statusVar(view.worst, view.inMaintenance);
  return (
    <button
      type="button"
      className="tap-row"
      style={{ minHeight: 46, fontSize: 14 }}
      onClick={() => onOpen(view)}
    >
      <Dot color={color} />
      <span className="grow ellipsis">{view.name}</span>
      <span
        style={{
          fontSize: 12,
          color: view.ok && !view.inMaintenance ? 'var(--color-neutral-500)' : color,
          flex: 'none',
        }}
      >
        {view.status}
      </span>
    </button>
  );
}

// ───────────────────────────── boards ─────────────────────────────

function boardRing(view: BoardView, spread: string): string | undefined {
  if (view.ok) return undefined;
  const color = statusVar(view.worst);
  return `0 0 0 1px ${glow(color)}, ${spread} ${glow(color)}`;
}

/** On-air tile (3-column grid). */
export function BoardTile({
  view,
  variant,
  onOpen,
}: {
  view: BoardView;
  variant: 'status' | 'hosts';
  onOpen: (view: BoardView) => void;
}) {
  const color = statusVar(view.worst);
  const textColor = view.ok ? 'var(--color-neutral-500)' : color;
  return (
    <button
      type="button"
      className={`board-tile${variant === 'hosts' ? ' board-tile--hosts' : ''}`}
      style={{ boxShadow: boardRing(view, '0 0 24px -6px') }}
      onClick={() => onOpen(view)}
    >
      <span className="row-between" style={{ gap: 6 }}>
        <span className="board-tile__name">{view.name}</span>
        <Dot color={color} glow={!view.ok} size={7} />
      </span>
      {view.hosts.length === 0 ? (
        // an empty board has no status to report - "OK · 0" would read as "all clear"
        <span className="board-tile__status" style={{ color: 'var(--color-neutral-600)' }}>
          No hosts
        </span>
      ) : variant === 'status' ? (
        <span className="board-tile__status" style={{ color: textColor }}>
          {view.status}
          <span style={{ color: 'var(--color-neutral-600)' }}> · {view.hosts.length}</span>
        </span>
      ) : (
        <>
          <span className="board-tile__status" style={{ color: textColor }}>
            {view.status}
          </span>
          <span className="board-tile__status" style={{ color: 'var(--color-neutral-600)' }}>
            {plural(view.hosts.length, 'host', 'hosts')}
          </span>
        </>
      )}
    </button>
  );
}

/** Infrastructure list row (Status): dot · name · status · count · chevron, plus problem hosts. */
export function InfraRow({
  view,
  onOpen,
  onOpenHost,
}: {
  view: BoardView;
  onOpen: (view: BoardView) => void;
  onOpenHost: (host: HostView) => void;
}) {
  const color = statusVar(view.worst);
  return (
    <div className="stack rule-bottom">
      <button
        type="button"
        className="tap-row infra-row"
        style={{ background: 'none' }}
        onClick={() => onOpen(view)}
      >
        <Dot color={color} glow={!view.ok} />
        <span className="infra-row__name">{view.name}</span>
        <span
          className="infra-row__status"
          style={{ color: view.ok ? 'var(--color-neutral-500)' : color }}
        >
          {view.hosts.length === 0 ? 'No hosts' : view.status}
        </span>
        <span className="infra-row__n">{view.hosts.length}</span>
        <Chevron />
      </button>
      {view.problemHosts.length > 0 ? (
        <div className="infra-row__hosts">
          {view.problemHosts.map((h) => {
            const hc = statusVar(h.worst, h.inMaintenance);
            return (
              <button
                key={h.hostid}
                type="button"
                className="infra-row__host"
                onClick={() => onOpenHost(h)}
              >
                <Dot color={hc} size={6} />
                <span className="infra-row__host-name">{h.name}</span>
                <span style={{ fontSize: 11, color: hc }}>{h.status}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Infrastructure card (Hosts): 2-column grid; unhealthy cards span both columns. */
export function InfraCard({
  view,
  onOpen,
}: {
  view: BoardView;
  onOpen: (view: BoardView) => void;
}) {
  const color = statusVar(view.worst);
  return (
    <button
      type="button"
      className={`infra-card${view.ok ? '' : ' infra-card--alert'}`}
      style={{ boxShadow: boardRing(view, '0 0 32px -8px') }}
      onClick={() => onOpen(view)}
    >
      <span className="infra-card__head">
        <span className="ellipsis" style={{ minWidth: 0 }}>
          {view.name}
        </span>
        <span>{view.hosts.length}</span>
      </span>
      <span
        className="infra-card__word"
        style={{ color: view.ok ? 'var(--color-neutral-300)' : color }}
      >
        {view.status}
      </span>
      {view.problemHosts.length > 0 ? (
        <span className="infra-card__hosts">
          {view.problemHosts.map((h) => {
            const hc = statusVar(h.worst, h.inMaintenance);
            return (
              <span key={h.hostid} className="infra-card__host">
                <Dot color={hc} size={6} />
                <span className="grow ellipsis">{h.name}</span>
                <span style={{ color: hc }}>{h.status}</span>
              </span>
            );
          })}
        </span>
      ) : null}
    </button>
  );
}

// ───────────────────────────── rail ─────────────────────────────

export function RailItem({
  time,
  title,
  sub,
  color,
  glow: withGlow = false,
  last = false,
  tall = false,
}: {
  time: string;
  title: ReactNode;
  sub?: ReactNode;
  color: string;
  glow?: boolean;
  last?: boolean;
  tall?: boolean;
}) {
  return (
    <div className={`rail-item${last ? ' rail-item--last' : ''}${tall ? ' rail-item--tall' : ''}`}>
      <div className="rail-item__time">{time}</div>
      <div className="rail-item__line">
        <span
          className="rail-item__dot"
          style={{ background: color, boxShadow: withGlow ? `0 0 10px ${glow(color)}` : undefined }}
        />
      </div>
      <div className="rail-item__body">
        <div className="rail-item__title">{title}</div>
        {sub ? <div className="rail-item__sub ellipsis">{sub}</div> : null}
      </div>
    </div>
  );
}

// ───────────────────────────── severity counts ─────────────────────────────

/**
 * The severity breakdown under the headline.
 *
 * A count with problems behind it is a button; a zero is not. Rendering a zero
 * as a button would be a promise of a list that is empty by definition -
 * Disaster is zero most of the time, which is the whole point of the app - so
 * it stays a plain element and cannot be focused or tapped.
 */
export function SevCounts({
  counts,
  onSelect,
}: {
  counts: SevCount[];
  onSelect?: (key: SeverityKey) => void;
}) {
  return (
    <div className="sev-counts" role="list" aria-label="Problems by severity">
      {counts.map((c) => {
        const tappable = c.n > 0 && onSelect !== undefined;
        const body = (
          <>
            <div
              className="sev-count__n"
              style={{ color: c.n ? 'var(--color-text)' : 'var(--color-neutral-600)' }}
            >
              {c.n}
            </div>
            <div className="sev-count__label">{SEV_KEY_SHORT[c.key]}</div>
          </>
        );
        const style = {
          borderTopColor: c.n ? severityVar(c.key) : 'var(--color-neutral-800)',
        };
        return (
          <div key={c.key} role="listitem" className="sev-counts__cell">
            {tappable ? (
              <button
                type="button"
                className="sev-count sev-count--tap"
                style={style}
                onClick={() => onSelect(c.key)}
                aria-label={`${c.n} ${SEV_KEY_LABEL[c.key]}, show these problems`}
              >
                {body}
              </button>
            ) : (
              <div className="sev-count" style={style}>
                {body}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────────── unknown systems ─────────────────────────────

/**
 * The disclosure under the headline. `total` counts systems the app cannot
 * name, so it has to say why - otherwise "469 of 470 hosts healthy" is a
 * riddle. Renders nothing when every counted problem reached a known host.
 */
export function UnknownNotice({ bucket, onOpen }: { bucket: UnknownBucket; onOpen: () => void }) {
  if (bucket.note === null) return null;
  const color = statusVar(bucket.worst);
  return (
    <button
      type="button"
      className="tap-row unknown-notice"
      onClick={onOpen}
      aria-label={`${bucket.note}. Show them.`}
    >
      <Dot color={color} glow={bucket.worst !== null} />
      <span className="unknown-notice__text">{bucket.note}</span>
      <Chevron />
    </button>
  );
}

/** One unnameable system on the Hosts tab. Not tappable: there is no host to open. */
export function UnknownSystemRow({ view }: { view: UnknownSystem }) {
  const color = statusVar(view.worst);
  return (
    <div className="tap-row unknown-row">
      <Dot color={color} glow={!view.ok} />
      <span className="unknown-row__name ellipsis">{view.name}</span>
      <span
        className="unknown-row__status"
        style={{ color: view.ok ? 'var(--color-neutral-500)' : color }}
      >
        {view.status}
      </span>
      <span className="unknown-row__n">{plural(view.problems.length, 'problem', 'problems')}</span>
    </div>
  );
}
