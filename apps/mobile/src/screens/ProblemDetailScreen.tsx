/**
 * Problem detail: severity + state, the five actions (acknowledge, suppress,
 * assign, message, severity), fact cards, Open in Zabbix / Close, and the
 * history rail rebuilt from the event's acknowledgement records.
 */
import { useEffect } from 'react';
import {
  ArrowSquareOut,
  ArrowsDownUp,
  CaretRight,
  Check,
  Clock,
  NotePencil,
  User as UserIcon,
} from '@phosphor-icons/react';
import { ASSIGN_PREFIX, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type { Acknowledge, Severity } from '@allclear/zabbix-client';
import Screen from '@/components/Screen';
import { BackHeader, EmptyState, Kicker, SevPill, Stat } from '@/components/primitives';
import { RailItem } from '@/components/rows';
import { clockHM, durationLabel, supportsManualSuppress } from '@/model';
import { severityLabel, severityVar } from '@/model/severity';
import { resolvedEventFrom } from '@/model/resolved';
import type { ResolvedEventView } from '@/model/resolved';
import type { ProblemView } from '@/model/types';
import { useStore } from '@/store';
import { useBackLabel, useDerived } from '@/store/hooks';
import '@/styles/problems.css';

// ───────────────────────────── copy ─────────────────────────────

/** First word of a display name ("Ada" for "Ada Dawson"). */
export function firstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] ?? displayName;
}

/**
 * High and Disaster page the on-call rota through a Zabbix action. Zabbix keeps
 * no per-event record we can read back, so both the status line and the history
 * rail state the same thing from the same rule.
 */
export function pagesOnCall(severity: Severity): boolean {
  return severity >= 4;
}

/** Status line under the severity pill. */
export function statusLine(view: ProblemView): string {
  switch (view.state) {
    case 'maintenance':
      return typeof view.suppressedUntil === 'number' && view.suppressLabel
        ? `Suppressed by maintenance · ${view.suppressLabel}`
        : 'Suppressed by maintenance';
    case 'suppressed':
      return `Suppressed · ${view.suppressLabel ?? 'Indefinitely'}`;
    case 'acked':
      return `Acknowledged by ${view.ackedBy ?? 'Zabbix user'} · Zabbix`;
    case 'unacked':
      return pagesOnCall(view.severity) ? 'Unacknowledged · on-call paged' : 'Unacknowledged';
  }
}

/** Trigger description when it adds something to the title, else operational data; '' when neither. */
export function problemDescription(view: Pick<ProblemView, 'problem'>): string {
  const { triggerDescription, name, opdata } = view.problem;
  const desc = triggerDescription.trim();
  if (desc && desc !== name.trim()) return desc;
  return opdata.trim();
}

/** "tag: value · tag2" or "—". */
export function tagsLine(tags: readonly { tag: string; value: string }[]): string {
  const parts = tags.map((t) => (t.value ? `${t.tag}: ${t.value}` : t.tag));
  return parts.length > 0 ? parts.join(' · ') : '—';
}

/** Display name from an "@assign <username> — <display name>" message; null for other messages. */
export function parseAssignMessage(message: string): string | null {
  if (!message.startsWith(ASSIGN_PREFIX)) return null;
  const rest = message.slice(ASSIGN_PREFIX.length).trim();
  const sep = rest.indexOf(' — ');
  const name = sep >= 0 ? rest.slice(sep + 3).trim() : rest;
  return name || null;
}

// ───────────────────────────── history ─────────────────────────────

export interface HistoryEntry {
  id: string;
  clock: number;
  /** "HH:MM" */
  time: string;
  title: string;
  sub?: string;
  color: string;
  glow: boolean;
}

const ACCENT = 'var(--color-accent)';
const NEUTRAL_300 = 'var(--color-neutral-300)';
const NEUTRAL_500 = 'var(--color-neutral-500)';
const NEUTRAL_600 = 'var(--color-neutral-600)';

function entriesForAck(ack: Acknowledge): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const by = ack.displayName;
  const base = { clock: ack.clock, time: clockHM(ack.clock) };
  const push = (suffix: string, e: Omit<HistoryEntry, 'id' | 'clock' | 'time'>): void => {
    out.push({ id: `${ack.id}-${suffix}`, ...base, ...e });
  };
  const a = ack.action;

  if (a & ZBX_ACK_ACTION.ACKNOWLEDGE) {
    push('ack', {
      title: `Acknowledged by ${by}`,
      sub: 'Written to Zabbix · notifications paused',
      color: ACCENT,
      glow: true,
    });
  }
  if (a & ZBX_ACK_ACTION.MESSAGE && ack.message.trim()) {
    const assigned = parseAssignMessage(ack.message);
    if (assigned) {
      push('assign', {
        title: `Assigned to ${assigned}`,
        sub: `By ${by}`,
        color: ACCENT,
        glow: false,
      });
    } else {
      push('msg', {
        title: ack.message.trim(),
        sub: `Acknowledgement message · ${by}`,
        color: NEUTRAL_300,
        glow: false,
      });
    }
  }
  if (a & ZBX_ACK_ACTION.CHANGE_SEVERITY && ack.newSeverity !== null) {
    push('sev', {
      title: `Severity changed to ${severityLabel(ack.newSeverity)}`,
      sub: `By ${by}`,
      color: severityVar(ack.newSeverity),
      glow: false,
    });
  }
  if (a & ZBX_ACK_ACTION.SUPPRESS) {
    const until = ack.suppressUntil ? ack.suppressUntil : null;
    push('sup', {
      // the length that was chosen, not the end time: matches the state text on the row
      title: `Suppressed · ${until === null ? 'Indefinitely' : durationLabel(until - ack.clock)}`,
      sub: `By ${by}`,
      color: NEUTRAL_500,
      glow: false,
    });
  }
  if (a & ZBX_ACK_ACTION.UNSUPPRESS) {
    push('unsup', { title: 'Unsuppressed', sub: `By ${by}`, color: NEUTRAL_500, glow: false });
  }
  if (a & ZBX_ACK_ACTION.UNACKNOWLEDGE) {
    push('unack', {
      title: 'Acknowledgement removed',
      sub: `By ${by}`,
      color: NEUTRAL_500,
      glow: false,
    });
  }
  if (a & ZBX_ACK_ACTION.CLOSE) {
    push('close', { title: 'Closed', sub: `By ${by}`, color: 'var(--ok)', glow: false });
  }
  return out;
}

/** History rail entries, newest first. */
export function buildHistory(view: ProblemView, now: number): HistoryEntry[] {
  const { problem, host } = view;
  const entries: HistoryEntry[] = [
    {
      id: 'start',
      clock: problem.clock,
      time: view.time,
      title: 'Problem started',
      sub: problem.triggerDescription.trim() || undefined,
      color: severityVar(view.severity),
      glow: true,
    },
  ];
  if (pagesOnCall(view.severity)) {
    // Synthetic: the page is implied by the severity, not recorded on the event.
    // Pushed second so equal clocks sort it directly above "Problem started".
    entries.push({
      id: 'paged',
      clock: problem.clock,
      time: view.time,
      title: 'On-call notified',
      sub: 'Zabbix action · Allclear push',
      color: NEUTRAL_600,
      glow: false,
    });
  }
  for (const ack of problem.acknowledges) entries.push(...entriesForAck(ack));
  if (host?.inMaintenance) {
    const clock = host.host.maintenanceFrom ?? now;
    entries.push({
      id: 'maint',
      clock,
      time: clockHM(clock),
      title: 'Host in maintenance',
      sub: 'Suppressed by maintenance · notifications paused',
      color: ACCENT,
      glow: false,
    });
  }
  // newest first; records that share a clock keep their write order reversed
  return entries
    .map((e, i) => ({ e, i }))
    .sort((x, y) => y.e.clock - x.e.clock || y.i - x.i)
    .map((x) => x.e);
}

// ───────────────────────── resolved (read-only) ─────────────────────────

/**
 * A problem that is no longer open. Deliberately read-only: Zabbix still
 * accepts an acknowledgement or a message on a resolved event, but close and
 * suppress are meaningless once it has ended, and a half-working action grid
 * invites a tap that silently does nothing. "Open in Zabbix" covers the rest.
 */
function ResolvedDetail({
  view,
  now,
  backLabel,
  onBack,
  link,
  openInZabbix,
}: {
  view: ResolvedEventView;
  now: number;
  backLabel: string;
  onBack: () => void;
  link: string | null;
  openInZabbix: (url: string) => void | Promise<void>;
}) {
  const hostLine = view.hosts.map((h) => h.name || h.host).join(', ') || '—';
  const lasted = view.resolvedAt === null ? null : durationLabel(view.resolvedAt - view.startedAt);
  const messages = view.acknowledges.filter((a) => a.message.trim() !== '');

  return (
    <Screen variant="detail" label="Problem">
      <BackHeader label={backLabel} onBack={onBack} right={`#${view.eventid} · Zabbix`} />

      <div className="detail-head">
        <div className="detail-status">
          <SevPill severity={view.severity} large />
          <span style={{ color: 'var(--color-neutral-500)' }}>
            {view.resolvedAt === null
              ? 'No longer open'
              : `Resolved ${durationLabel(now - view.resolvedAt)} ago`}
          </span>
        </div>
        <h1 className="problem-title">{view.name}</h1>
        <div className="problem-desc">{hostLine}</div>
      </div>

      <div className="stat-grid-2">
        <Stat label="Started" value={clockHM(view.startedAt)} text />
        <Stat
          label="Resolved"
          // Null when the recovery event is not among what we hold. Say that,
          // rather than showing a time we do not have.
          value={view.resolvedAt === null ? 'Not known' : clockHM(view.resolvedAt)}
          text
        />
        <Stat label="Lasted" value={lasted ?? '—'} text />
        <Stat label="Event" value={`#${view.eventid}`} text />
        {/* No "Affects" row: the host is already named under the title, and on
            the simulator it read as the same string twice. The open-problem
            screen can show it because there it carries board and kind, which a
            resolved event does not have. */}
      </div>

      <div className="btn-row">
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

      <section className="rail" aria-label="History">
        <Kicker className="rail__kicker">History</Kicker>
        {messages.length === 0 ? (
          <EmptyState>No messages were left on this problem.</EmptyState>
        ) : (
          messages.map((a, i) => (
            <RailItem
              key={a.id}
              time={clockHM(a.clock)}
              title={a.displayName}
              sub={a.message}
              color="var(--color-neutral-500)"
              last={i === messages.length - 1}
            />
          ))
        )}
      </section>
    </Screen>
  );
}

// ───────────────────────────── screen ─────────────────────────────

export default function ProblemDetailScreen({ eventid }: { eventid: string }) {
  const d = useDerived();
  const backLabel = useBackLabel();
  const pop = useStore((s) => s.pop);
  const openHost = useStore((s) => s.openHost);
  const openSheet = useStore((s) => s.openSheet);
  const acknowledge = useStore((s) => s.acknowledge);
  const unacknowledge = useStore((s) => s.unacknowledge);
  const unsuppress = useStore((s) => s.unsuppress);
  const closeProblem = useStore((s) => s.closeProblem);
  const openInZabbix = useStore((s) => s.openInZabbix);
  const problemLink = useStore((s) => s.problemLink);
  const eventLink = useStore((s) => s.eventLink);
  const session = useStore((s) => s.session);

  const view = d.problemsById.get(eventid) ?? null;

  // A resolved problem is gone from problem.get, so a "resolved" push would
  // otherwise deep-link to a dead end. Two sources, cheapest first: today's
  // timeline is already in memory, and anything older is fetched on demand.
  const events = useStore((s) => s.events);
  const resolvedLookup = useStore((s) => s.resolvedLookup);
  const lookupResolved = useStore((s) => s.lookupResolved);
  const now = useStore((s) => s.now);

  const fromToday = view ? null : resolvedEventFrom(events, eventid);
  const fetched =
    resolvedLookup !== null &&
    resolvedLookup.eventid === eventid &&
    resolvedLookup.status === 'ready'
      ? resolvedEventFrom(resolvedLookup.events, eventid)
      : null;
  const resolved = fromToday ?? fetched;
  const needsFetch = !view && fromToday === null;

  useEffect(() => {
    if (needsFetch) void lookupResolved(eventid);
  }, [needsFetch, eventid, lookupResolved]);

  if (!view) {
    if (resolved) {
      return (
        <ResolvedDetail
          view={resolved}
          now={now}
          backLabel={backLabel}
          onBack={pop}
          link={eventLink(resolved.eventid, resolved.triggerid)}
          openInZabbix={openInZabbix}
        />
      );
    }
    const status = resolvedLookup?.eventid === eventid ? resolvedLookup.status : 'loading';
    return (
      <Screen variant="detail" label="Problem">
        <BackHeader label={backLabel} onBack={pop} right={`#${eventid} · Zabbix`} />
        <EmptyState>
          {status === 'loading'
            ? 'Looking up this problem…'
            : status === 'missing'
              ? // Zabbix answered and had nothing. Housekeeping deletes old
                // events, and a user only ever sees events on hosts they have
                // permission to - so do not claim it never existed.
                'Zabbix no longer has this event. It may have been removed by housekeeping, or be on a host you cannot see.'
              : 'Could not load this problem. It is no longer open, and the server could not be reached for the details.'}
        </EmptyState>
      </Screen>
    );
  }

  const { problem } = view;
  const color = severityVar(view.severity);
  const acked = problem.acknowledged;
  const suppressed = view.suppressedUntil !== undefined;
  const messageCount = view.messages.length;
  const description = problemDescription(view);
  const link = problemLink(eventid);
  const history = buildHistory(view, d.now);
  const affects = view.host ? `${view.boardName} · ${view.host.kind}` : '—';
  const triggerId = problem.triggerid && problem.triggerid !== '0' ? `#${problem.triggerid}` : '—';
  const triggerRef = problem.triggerDescription.trim() || triggerId;
  const canSuppress = supportsManualSuppress(session?.apiVersion);

  return (
    <Screen variant="detail" label="Problem">
      <BackHeader label={backLabel} onBack={pop} right={`#${eventid} · Zabbix`} />

      <div className="detail-head">
        <div className="detail-status">
          <SevPill severity={view.severity} large />
          <span style={{ color: view.active ? color : 'var(--color-neutral-500)' }}>
            {statusLine(view)}
          </span>
        </div>
        <h1 className="problem-title">{problem.name}</h1>
        <button
          type="button"
          className="host-link"
          // `hostid` alone is not enough: a trigger can name a hostid host.get
          // never returned, and pushing that opens a host screen that pops
          // itself. `linked` means the app actually holds the host.
          disabled={!view.linked || view.hostid === null}
          onClick={() => {
            if (view.linked && view.hostid !== null) openHost(view.hostid);
          }}
        >
          <span>
            {view.boardName} · {view.hostName}
          </span>
          <CaretRight size={12} weight="bold" aria-hidden />
        </button>
        {description ? <div className="problem-desc">{description}</div> : null}
      </div>

      <div className="action-grid" role="group" aria-label="Actions">
        <button
          type="button"
          className="action-btn"
          aria-pressed={acked}
          onClick={() => void (acked ? unacknowledge(eventid) : acknowledge(eventid))}
        >
          <Check size={20} aria-hidden />
          <span>{acked ? 'Acked' : 'Acknowledge'}</span>
        </button>
        <button
          type="button"
          className="action-btn"
          aria-pressed={suppressed}
          disabled={!canSuppress}
          title={canSuppress ? undefined : 'Needs Zabbix 6.2 or newer'}
          onClick={() =>
            suppressed ? void unsuppress(eventid) : openSheet({ type: 'suppress', eventid })
          }
        >
          <Clock size={20} aria-hidden />
          <span>{suppressed ? 'Suppressed' : 'Suppress'}</span>
        </button>
        <button
          type="button"
          className="action-btn"
          aria-pressed={view.assignee !== null}
          onClick={() => openSheet({ type: 'assign', eventid })}
        >
          <UserIcon size={20} aria-hidden />
          <span>{view.assignee ? firstName(view.assignee.displayName) : 'Assign'}</span>
        </button>
        <button
          type="button"
          className="action-btn"
          onClick={() => openSheet({ type: 'message', eventid })}
        >
          <NotePencil size={20} aria-hidden />
          <span>{messageCount > 0 ? `Messages · ${messageCount}` : 'Message'}</span>
        </button>
        <button
          type="button"
          className="action-btn"
          aria-pressed={view.severityChanged}
          onClick={() => openSheet({ type: 'severity', eventid })}
        >
          <ArrowsDownUp size={20} aria-hidden />
          <span>Severity</span>
        </button>
      </div>

      <div className="stat-grid-2">
        <Stat label="Started" value={`${view.time} · ${view.age} ago`} text />
        <Stat label="Trigger" value={triggerRef} text />
        <Stat label="Affects" value={affects} text />
        <Stat label="Assigned" value={view.assignee?.displayName ?? 'Nobody yet'} text />
        <Stat label="Event" value={`#${eventid}`} text />
        <Stat label="Operational data" value={problem.opdata.trim() || '—'} text />
        <Stat label="Tags" value={tagsLine(problem.tags)} text className="span-2 fact-tags" />
      </div>

      <div className="btn-row">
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
        {view.canClose ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void closeProblem(eventid);
              pop();
            }}
          >
            Close problem
          </button>
        ) : null}
      </div>

      <section className="rail" aria-label="History">
        <Kicker className="rail__kicker">History</Kicker>
        {history.map((e, i) => (
          <RailItem
            key={e.id}
            time={e.time}
            title={e.title}
            sub={e.sub}
            color={e.color}
            glow={e.glow}
            last={i === history.length - 1}
          />
        ))}
      </section>
    </Screen>
  );
}
