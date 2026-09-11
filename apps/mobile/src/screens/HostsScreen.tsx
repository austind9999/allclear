/**
 * Hosts tab: every board as a tile (On air) or card (Infrastructure), plus the
 * same instant host search as Status. Roll-up semantics come from the model.
 */
import { useMemo } from 'react';
import Screen from '@/components/Screen';
import { EmptyState, Kicker, SearchInput } from '@/components/primitives';
import { BoardTile, HostRow, InfraCard, UnknownSystemRow } from '@/components/rows';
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
          {d.onAir.length > 0 ? (
            <section className="stack-8" aria-label="On air">
              <Kicker>On air</Kicker>
              <div className="tile-grid-3">
                {d.onAir.map((b) => (
                  <BoardTile key={b.id} view={b} variant="hosts" onOpen={(v) => openBoard(v.id)} />
                ))}
              </div>
            </section>
          ) : null}

          {d.infra.length > 0 ? (
            <section className="stack-8" aria-label="Infrastructure">
              <Kicker>Infrastructure</Kicker>
              <div className="tile-grid-2">
                {d.infra.map((b) => (
                  <InfraCard key={b.id} view={b} onOpen={(v) => openBoard(v.id)} />
                ))}
              </div>
            </section>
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

          {d.onAir.length === 0 && d.infra.length === 0 && d.unknown.systems.length === 0 ? (
            <EmptyState>
              No hosts yet. They appear here once the first host poll completes.
            </EmptyState>
          ) : null}
        </>
      )}
    </Screen>
  );
}
