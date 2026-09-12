/**
 * Hosts tab: every board as a tile (On air) or card (Infrastructure), plus the
 * same instant host search as Status. Roll-up semantics come from the model.
 */
import { useMemo } from 'react';
import Screen from '@/components/Screen';
import { EmptyState, Kicker, SearchInput } from '@/components/primitives';
import { BoardTile, HostRow, InfraCard, UnknownSystemRow } from '@/components/rows';
import type { BoardView } from '@/model/types';
import { searchHosts } from '@/model';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/hosts.css';

const SEARCH_LIMIT = 40;
/** The unknown list is a diagnostic, not a browsable inventory. */
const UNKNOWN_LIMIT = 20;

/** "12 hosts" · "1 host" · "60 hosts · showing 40" · "No hosts match" */
export function resultsLine(total: number, shown: number): string {
  if (total === 0) return 'No hosts match';
  const noun = total === 1 ? 'host' : 'hosts';
  return total > shown ? `${total} ${noun} · showing ${shown}` : `${total} ${noun}`;
}

export default function HostsScreen() {
  const d = useDerived();
  const query = useStore((s) => s.ui.query);
  const setQuery = useStore((s) => s.setQuery);
  const refresh = useStore((s) => s.refresh);
  const openBoard = useStore((s) => s.openBoard);
  const openHost = useStore((s) => s.openHost);
  const showEmptyBoards = useStore((s) => s.prefs.showEmptyBoards);

  // A board that matches no host is noise on this tab - a tile with nothing
  // behind it - so it is hidden unless Settings says otherwise. The count is
  // shown so a board that "vanished" is one line away from an explanation.
  const nonEmpty = (b: BoardView): boolean => b.hosts.length > 0;
  const onAir = showEmptyBoards ? d.onAir : d.onAir.filter(nonEmpty);
  const infra = showEmptyBoards ? d.infra : d.infra.filter(nonEmpty);
  const hiddenCount = d.onAir.length - onAir.length + (d.infra.length - infra.length);

  const q = query.trim();
  const search = useMemo(
    () => (q ? searchHosts(d.hostViews, q, SEARCH_LIMIT) : null),
    [d.hostViews, q],
  );

  return (
    <Screen onRefresh={refresh} label="Hosts">
      <div className="stack-2">
        <h1 className="screen-title">Hosts</h1>
        <div className="meta">
          {d.healthy} of {d.total} healthy · rolled up from {d.groupCount} Zabbix host groups
        </div>
      </div>

      <SearchInput value={query} onChange={setQuery} />

      {search ? (
        <div className="stack">
          <Kicker className="kind-head">{resultsLine(search.total, search.results.length)}</Kicker>
          {search.results.map((h) => (
            <HostRow
              key={h.hostid}
              view={h}
              sub={`${h.boardName} · ${h.primaryTemplate}`}
              onOpen={(v) => openHost(v.hostid)}
            />
          ))}
        </div>
      ) : (
        <>
          {onAir.length > 0 ? (
            <section className="stack-8" aria-label="On air">
              <Kicker>On air</Kicker>
              <div className="tile-grid-3">
                {onAir.map((b) => (
                  <BoardTile key={b.id} view={b} variant="hosts" onOpen={(v) => openBoard(v.id)} />
                ))}
              </div>
            </section>
          ) : null}

          {infra.length > 0 ? (
            <section className="stack-8" aria-label="Infrastructure">
              <Kicker>Infrastructure</Kicker>
              <div className="tile-grid-2">
                {infra.map((b) => (
                  <InfraCard key={b.id} view={b} onOpen={(v) => openBoard(v.id)} />
                ))}
              </div>
            </section>
          ) : null}

          {hiddenCount > 0 ? (
            <div className="meta">
              {hiddenCount} empty {hiddenCount === 1 ? 'board' : 'boards'} hidden · Settings →
              Boards → Show empty boards
            </div>
          ) : null}

          {/* Systems the roll-up counts but host.get never returned. They are
              in `total` above, so they have to be somewhere on this tab. */}
          {d.unknown.systems.length > 0 ? (
            <section className="stack-8" aria-label="Not in your host list">
              <Kicker
                right={
                  d.unknown.systems.length > UNKNOWN_LIMIT
                    ? `showing ${UNKNOWN_LIMIT} of ${d.unknown.systems.length}`
                    : undefined
                }
              >
                Not in your host list
              </Kicker>
              <div className="meta">{d.unknown.note}</div>
              {d.unknown.systems.slice(0, UNKNOWN_LIMIT).map((s, i) => (
                <UnknownSystemRow key={s.hostid ?? `unknown-${i}`} view={s} />
              ))}
            </section>
          ) : null}

          {onAir.length === 0 &&
          infra.length === 0 &&
          hiddenCount === 0 &&
          d.unknown.systems.length === 0 ? (
            <EmptyState>
              No hosts yet. They appear here once the first host poll completes.
            </EmptyState>
          ) : null}
        </>
      )}
    </Screen>
  );
}
