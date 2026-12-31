/**
 * Status - the home tab. Answers "is everything OK right now?" in the first
 * 100 px, then lists what needs attention, the on-air boards and the
 * infrastructure boards. Typing in the search box replaces everything below
 * it with host results.
 */
import { APP_NAME } from '@/config';
import Screen from '@/components/Screen';
import { Dot, EmptyState, Kicker, SearchInput } from '@/components/primitives';
import {
  BoardTile,
  HostRow,
  InfraRow,
  ProblemRow,
  SevCounts,
  UnknownNotice,
} from '@/components/rows';
import { clockHM, searchHosts } from '@/model';
import type { Derived, HeadlineTone, HostView, ProblemView } from '@/model/types';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/problems.css';

export const TONE_COLOR: Record<HeadlineTone, string> = {
  ok: 'var(--ok)',
  degraded: 'var(--sev-average)',
  down: 'var(--sev-disaster)',
};

/** Copy for the empty "Needs attention" / Active list. */
export function noActiveText(d: Pick<Derived, 'problems' | 'lastResolvedTime'>): string {
  if (d.problems.length > 0) return 'Every problem is acknowledged, suppressed or in maintenance.';
  return d.lastResolvedTime
    ? `No active problems. Last one resolved ${d.lastResolvedTime}.`
    : 'No active problems.';
}

const SEARCH_LIMIT = 40;

function SearchResults({
  hosts,
  query,
  onOpen,
}: {
  hosts: HostView[];
  query: string;
  onOpen: (view: HostView) => void;
}) {
  const { results, total } = searchHosts(hosts, query, SEARCH_LIMIT);
  const line =
    total === 0
      ? 'No hosts match'
      : `${total} host${total === 1 ? '' : 's'}${total > SEARCH_LIMIT ? ` · showing ${SEARCH_LIMIT}` : ''}`;
  return (
    <div className="stack" aria-live="polite">
      <div className="kicker" style={{ marginBottom: 2 }}>
        {line}
      </div>
      {results.map((h) => (
        <HostRow
          key={h.hostid}
          view={h}
          sub={`${h.boardName} · ${h.primaryTemplate}`}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

export default function StatusScreen() {
  const d = useDerived();
  const query = useStore((s) => s.ui.query);
  const showSeverity = useStore((s) => s.showSeverity);
  const conn = useStore((s) => s.conn);
  const setQuery = useStore((s) => s.setQuery);
  const refresh = useStore((s) => s.refresh);
  const goToProblems = useStore((s) => s.goToProblems);
  const openProblem = useStore((s) => s.openProblem);
  const openHost = useStore((s) => s.openHost);
  const openBoard = useStore((s) => s.openBoard);
  const acknowledge = useStore((s) => s.acknowledge);
  const unacknowledge = useStore((s) => s.unacknowledge);

  const quickAck = (view: ProblemView) => {
    void (view.problem.acknowledged ? unacknowledge(view.eventid) : acknowledge(view.eventid));
  };

  const q = query.trim();
  const lastOk = conn.lastOk === null ? null : clockHM(conn.lastOk);
  const liveText = conn.live
    ? lastOk
      ? `Live · ${lastOk}`
      : 'Live'
    : lastOk
      ? `Offline · last ${lastOk}`
      : 'Offline';

  return (
    <Screen onRefresh={refresh} label="Status">
      <div className="status-header">
        <div className="brand">
          <Dot color="var(--color-accent)" glow size={8} />
          {APP_NAME}
        </div>
        <div className="live" aria-live="polite">
          <Dot color={conn.live ? 'var(--ok)' : 'var(--color-neutral-500)'} size={6} />
          {liveText}
        </div>
      </div>

      <SearchInput value={query} onChange={setQuery} />

      {q ? (
        <SearchResults hosts={d.hostViews} query={q} onOpen={(h) => openHost(h.hostid)} />
      ) : (
        <>
          <div className="headline-block">
            <h1 className="headline" style={{ color: TONE_COLOR[d.headline.tone] }}>
              {d.headline.text}
            </h1>
            <div className="headline-sub">{d.headline.sub}</div>
          </div>

          {/* Why `total` is larger than the host list: problems the roll-up
              counts but could not attach to any host it knows. */}
          <UnknownNotice
            bucket={d.unknown}
            onOpen={() =>
              goToProblems(d.unknown.problems.some((p) => p.active) ? 'active' : 'acked')
            }
          />

          <SevCounts counts={d.sevCounts} onSelect={showSeverity} />

          <section className="stack-8" aria-label="Needs attention">
            <Kicker
              right={
                <button type="button" className="link-btn" onClick={() => goToProblems('active')}>
                  All problems · {d.problems.length}
                </button>
              }
            >
              Needs attention
            </Kicker>
            {d.active.length === 0 ? (
              <EmptyState>{noActiveText(d)}</EmptyState>
            ) : (
              d.active
                .slice(0, 3)
                .map((v) => (
                  <ProblemRow
                    key={v.eventid}
                    view={v}
                    variant="status"
                    onOpen={(x) => openProblem(x.eventid)}
                    onQuickAck={quickAck}
                  />
                ))
            )}
          </section>

          {d.onAir.length > 0 ? (
            <section className="stack-8" aria-label="On air">
              <Kicker right={d.onAirSummary}>On air</Kicker>
              <div className="tile-grid-3">
                {d.onAir.map((b) => (
                  <BoardTile key={b.id} view={b} variant="status" onOpen={(v) => openBoard(v.id)} />
                ))}
              </div>
            </section>
          ) : null}

          {d.infra.length > 0 ? (
            <section className="stack" aria-label="Infrastructure">
              <div className="kicker" style={{ marginBottom: 4 }}>
                Infrastructure
              </div>
              {d.infra.map((b) => (
                <InfraRow
                  key={b.id}
                  view={b}
                  onOpen={(v) => openBoard(v.id)}
                  onOpenHost={(h) => openHost(h.hostid)}
                />
              ))}
            </section>
          ) : null}
        </>
      )}
    </Screen>
  );
}
