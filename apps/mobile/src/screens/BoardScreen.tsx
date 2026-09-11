/**
 * Board (site) detail: name, summary, the board's rules line, then its hosts
 * grouped by device kind with problem hosts first inside each kind.
 */
import { useEffect } from 'react';
import Screen from '@/components/Screen';
import { BackHeader, EmptyState } from '@/components/primitives';
import { HostRow } from '@/components/rows';
import { statusVar } from '@/model/severity';
import type { BoardView } from '@/model/types';
import { useStore } from '@/store';
import { useBackLabel, useDerived } from '@/store/hooks';
import '@/styles/hosts.css';

/** Summary line colour: muted when every host is ok, otherwise the worst severity. */
export function summaryColor(view: Pick<BoardView, 'ok' | 'worst'>): string {
  return view.ok ? 'var(--color-neutral-500)' : statusVar(view.worst);
}

/** "14 hosts" · "1 host" */
export function hostCount(n: number): string {
  return `${n} ${n === 1 ? 'host' : 'hosts'}`;
}

export default function BoardScreen({ boardId }: { boardId: string }) {
  const d = useDerived();
  const backLabel = useBackLabel();
  const pop = useStore((s) => s.pop);
  const openHost = useStore((s) => s.openHost);
  const refresh = useStore((s) => s.refresh);

  const view = d.boardsById.get(boardId) ?? null;

  // An unknown board (deleted while open, or a stale deep link) has nothing to show.
  useEffect(() => {
    if (!view) pop();
  }, [view, pop]);

  if (!view) return null;

  const n = view.hosts.length;

  return (
    <Screen variant="detail" onRefresh={refresh} label={view.name}>
      <BackHeader label={backLabel} onBack={pop} right={hostCount(n)} />

      <div className="stack-6">
        <h1 className="detail-title">{view.name}</h1>
        <div className="board-summary" style={{ color: summaryColor(view) }}>
          {view.summary}
        </div>
        <div className="board-rules">{view.rulesLine}</div>
      </div>

      {n === 0 ? (
        <EmptyState>No hosts match this board yet.</EmptyState>
      ) : (
        view.sections.map((section) => (
          <section key={section.kind} className="stack" aria-label={section.kind}>
            <div className="kind-head">
              <span className="kicker">{section.kind}</span>
              <span className="kicker kind-head__n">{section.hosts.length}</span>
            </div>
            {section.hosts.map((h) => (
              <HostRow
                key={h.hostid}
                view={h}
                sub={h.primaryTemplate}
                onOpen={(v) => openHost(v.hostid)}
              />
            ))}
          </section>
        ))
      )}
    </Screen>
  );
}
