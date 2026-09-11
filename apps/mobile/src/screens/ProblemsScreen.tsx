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

export default function ProblemsScreen() {
  const d = useDerived();
  const filter = useStore((s) => s.ui.filter);
  const setFilter = useStore((s) => s.setFilter);
  const refresh = useStore((s) => s.refresh);
  const openProblem = useStore((s) => s.openProblem);
  const acknowledge = useStore((s) => s.acknowledge);
  const unacknowledge = useStore((s) => s.unacknowledge);

  const quickAck = (view: ProblemView): void => {
    void (view.problem.acknowledged ? unacknowledge(view.eventid) : acknowledge(view.eventid));
  };
  const open = (view: ProblemView): void => openProblem(view.eventid);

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

      <Seg options={segOptions} value={filter} onChange={setFilter} label="Problem filter" />

      {filter === 'active' ? (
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

      {filter === 'acked' ? (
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

      {filter === 'timeline' ? (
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
