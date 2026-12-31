/**
 * Problems tab: every open problem, filtered three ways. Active problems are
 * grouped by severity (Disaster → Information), acknowledged / suppressed /
 * maintenance problems form a flat list, and Timeline replays today's trigger
 * events on a rail.
 */
import Screen from '@/components/Screen';
import { EmptyState, Kicker, Seg, SevMark } from '@/components/primitives';
import { ProblemRow, RailItem } from '@/components/rows';
import { SEVERITY_KEYS } from '@/model/types';
import type { ProblemView, SeverityKey, TimelineEntry } from '@/model/types';
import { SEV_KEY_LABEL, severityVar } from '@/model/severity';
import { useStore } from '@/store';
import type { Filter } from '@/store/types';
import { useDerived } from '@/store/hooks';
import { noActiveText, TONE_COLOR } from './StatusScreen';
import '@/styles/problems.css';

export interface SevGroup {
  key: SeverityKey;
  label: string;
  color: string;
  items: ProblemView[];
}

/** Non-empty severity groups in display order (Disaster first); input order kept inside a group. */
export function groupBySeverity(views: readonly ProblemView[]): SevGroup[] {
  const buckets = new Map<SeverityKey, ProblemView[]>();
  for (const v of views) {
    const list = buckets.get(v.sevKey);
    if (list) list.push(v);
    else buckets.set(v.sevKey, [v]);
  }
  return SEVERITY_KEYS.flatMap((key) => {
    const items = buckets.get(key);
    return items ? [{ key, label: SEV_KEY_LABEL[key], color: severityVar(key), items }] : [];
  });
}

/** Dot / kind colour for a timeline entry, by tone. */
export function timelineColor(entry: Pick<TimelineEntry, 'tone' | 'severity'>): string {
  switch (entry.tone) {
    case 'severity':
      return entry.severity === null ? 'var(--color-neutral-500)' : severityVar(entry.severity);
    case 'ok':
      return 'var(--ok)';
    case 'accent':
      return 'var(--color-accent)';
    case 'neutral':
      return 'var(--color-neutral-500)';
  }
}

/** Only severity entries at High or Disaster glow. */
export function timelineGlow(entry: Pick<TimelineEntry, 'tone' | 'severity'>): boolean {
  return entry.tone === 'severity' && entry.severity !== null && entry.severity >= 4;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** "Fri, Sep 4" in local time. */
export function todayLabel(now: number): string {
  const d = new Date(now * 1000);
  return `${WEEKDAYS[d.getDay()] ?? ''}, ${MONTHS[d.getMonth()] ?? ''} ${d.getDate()}`;
}

/**
 * The Problems list narrowed to one severity, reached by tapping a count on the
 * Status screen.
 *
 * Shows acknowledged problems as well as unacknowledged ones, because the count
 * that was tapped includes both. Hiding the acknowledged ones would make the
 * list shorter than the number that led here, with nothing on screen to explain
 * the difference - so they get their own section rather than being dropped.
 */
function SeverityNarrowing({
  severity,
  unacked,
  acked,
  onClear,
  onOpen,
  onQuickAck,
}: {
  severity: SeverityKey;
  unacked: ProblemView[];
  acked: ProblemView[];
  onClear: () => void;
  onOpen: (view: ProblemView) => void;
  onQuickAck: (view: ProblemView) => void;
}) {
  const color = severityVar(severity);
  const total = unacked.length + acked.length;
  // Label the split only when there is one. With everything on one side the
  // heading names a distinction that is not being made, and each row already
  // says "Unacked" or "Acked - <name>" for itself.
  const split = unacked.length > 0 && acked.length > 0;
  return (
    <>
      <div className="sev-narrow">
        <div className="sev-narrow__label" style={{ color }}>
          <SevMark color={color} />
          <span>{SEV_KEY_LABEL[severity]}</span>
          <span className="sev-group__n">{total}</span>
        </div>
        <button type="button" className="sev-narrow__clear" onClick={onClear}>
          Show all
        </button>
      </div>

      {total === 0 ? (
        <EmptyState>Nothing at this severity any more. It may have resolved just now.</EmptyState>
      ) : null}

      {unacked.length > 0 ? (
        <section className="sev-group" aria-label="Unacknowledged">
          {split ? (
            <div className="sev-group__head" style={{ color }}>
              <span>Unacknowledged</span>
              <span className="sev-group__n">{unacked.length}</span>
            </div>
          ) : null}
          {unacked.map((v) => (
            <ProblemRow
              key={v.eventid}
              view={v}
              variant="active"
              onOpen={onOpen}
              onQuickAck={onQuickAck}
            />
          ))}
        </section>
      ) : null}

      {acked.length > 0 ? (
        <section className="sev-group" aria-label="Acknowledged">
          {split ? (
            <div className="sev-group__head" style={{ color: 'var(--color-neutral-500)' }}>
              <span>Acknowledged</span>
              <span className="sev-group__n">{acked.length}</span>
            </div>
          ) : null}
          {acked.map((v) => (
            <ProblemRow key={v.eventid} view={v} variant="acked" onOpen={onOpen} />
          ))}
        </section>
      ) : null}
    </>
  );
}

export default function ProblemsScreen() {
  const d = useDerived();
  const filter = useStore((s) => s.ui.filter);
  const setFilter = useStore((s) => s.setFilter);
  const severity = useStore((s) => s.ui.severity);
  const clearSeverity = useStore((s) => s.clearSeverity);
  const refresh = useStore((s) => s.refresh);
  const openProblem = useStore((s) => s.openProblem);
  const acknowledge = useStore((s) => s.acknowledge);
  const unacknowledge = useStore((s) => s.unacknowledge);

  const quickAck = (view: ProblemView): void => {
    void (view.problem.acknowledged ? unacknowledge(view.eventid) : acknowledge(view.eventid));
  };
  const open = (view: ProblemView): void => openProblem(view.eventid);

  // Everything `sevCounts` counted for this severity, split by state. Counting
  // the acknowledged ones is what makes the list length equal the number that
  // was tapped; `d.counted` is the exact set the Status screen counted, so
  // suppressed problems are already out of both.
  const narrowed = {
    unacked: severity === null ? [] : d.counted.filter((v) => v.sevKey === severity && v.active),
    acked: severity === null ? [] : d.counted.filter((v) => v.sevKey === severity && !v.active),
  };

  const segOptions: { key: Filter; label: string }[] = [
    { key: 'active', label: `Active · ${d.active.length}` },
    { key: 'acked', label: `Acked · ${d.acked.length}` },
    { key: 'timeline', label: 'Timeline' },
  ];

  return (
    <Screen onRefresh={refresh} label="Problems">
      <div className="stack-2">
        <h1 className="screen-title">Problems</h1>
        <div className="problems-sub" style={{ color: TONE_COLOR[d.headline.tone] }}>
          {d.headline.text} · {d.healthy}/{d.total} healthy
        </div>
      </div>

      {severity === null ? (
        <Seg options={segOptions} value={filter} onChange={setFilter} label="Problem filter" />
      ) : (
        <SeverityNarrowing
          severity={severity}
          unacked={narrowed.unacked}
          acked={narrowed.acked}
          onClear={clearSeverity}
          onOpen={open}
          onQuickAck={quickAck}
        />
      )}

      {severity === null && filter === 'active' ? (
        d.active.length === 0 ? (
          <EmptyState>{noActiveText(d)}</EmptyState>
        ) : (
          groupBySeverity(d.active).map((g) => (
            <section key={g.key} className="sev-group" aria-label={g.label}>
              <div className="sev-group__head" style={{ color: g.color }}>
                <SevMark color={g.color} />
                <span>{g.label}</span>
                <span className="sev-group__n">{g.items.length}</span>
              </div>
              {g.items.map((v) => (
                <ProblemRow
                  key={v.eventid}
                  view={v}
                  variant="active"
                  onOpen={open}
                  onQuickAck={quickAck}
                />
              ))}
            </section>
          ))
        )
      ) : null}

      {severity === null && filter === 'acked' ? (
        d.acked.length === 0 ? (
          <EmptyState>Nothing acknowledged or suppressed.</EmptyState>
        ) : (
          <div className="stack-8">
            {d.acked.map((v) => (
              <ProblemRow key={v.eventid} view={v} variant="acked" onOpen={open} />
            ))}
          </div>
        )
      ) : null}

      {severity === null && filter === 'timeline' ? (
        <div className="rail">
          <Kicker className="rail__kicker">Today · {todayLabel(d.now)}</Kicker>
          {d.timeline.length === 0 ? (
            <EmptyState>Quiet day · 0 events</EmptyState>
          ) : (
            d.timeline.map((t, i) => {
              const color = timelineColor(t);
              return (
                <RailItem
                  key={t.id}
                  time={t.time}
                  title={t.title}
                  sub={
                    <>
                      {t.hostName} · <span style={{ color }}>{t.kind}</span>
                    </>
                  }
                  color={color}
                  glow={timelineGlow(t)}
                  tall
                  last={i === d.timeline.length - 1}
                />
              );
            })
          )}
        </div>
      ) : null}
    </Screen>
  );
}
