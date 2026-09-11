/**
 * Board editor (Settings → Boards → board). Every edit saves immediately
 * through updateBoard; the live line and chip counts come from the roll-up.
 */
import { useEffect, useId, useMemo } from 'react';
import Screen from '@/components/Screen';
import { BackHeader, Chip, Kicker, SwitchRow } from '@/components/primitives';
import { kindOrder, OTHER_KIND, UNASSIGNED_BOARD_ID } from '@/model';
import type { Board, BoardView, HostView } from '@/model/types';
import { useStore } from '@/store';
import { useBackLabel, useDerived } from '@/store/hooks';
import '@/styles/hosts.css';

/** "27 hosts match · 4 by name pattern · 1 with problems right now" */
export function liveLine(view: BoardView | null): string {
  const n = view?.hosts.length ?? 0;
  if (!view || (n === 0 && view.ruleCount === 0))
    return 'No hosts match yet — pick host groups below';
  if (n === 0) return '0 hosts match · a board higher in the list claims these hosts first';
  return `${n} ${n === 1 ? 'host matches' : 'hosts match'} · ${view.byPatternCount} by name pattern · ${view.problemHosts.length} with problems right now`;
}

/** null when the pattern compiles (or is empty); otherwise the note to show. */
export function patternError(pattern: string): string | null {
  if (!pattern) return null;
  try {
    new RegExp(pattern, 'i');
    return null;
  } catch {
    return 'Not a valid regular expression';
  }
}

export function toggleValue(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

/** Every distinct host group with the number of hosts in it, name order. */
function groupCounts(
  hostViews: HostView[],
  knownGroups: readonly string[],
  selected: readonly string[],
): [string, number][] {
  const counts = new Map<string, number>();
  for (const g of knownGroups) counts.set(g, 0);
  for (const g of selected) counts.set(g, 0);
  for (const hv of hostViews) {
    for (const g of hv.host.groups) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function kindCounts(
  hostViews: HostView[],
  order: readonly string[],
  selected: readonly string[],
): [string, number][] {
  const counts = new Map<string, number>();
  for (const k of order) if (k !== OTHER_KIND) counts.set(k, 0);
  for (const k of selected) if (!counts.has(k)) counts.set(k, 0);
  for (const hv of hostViews) {
    if (counts.has(hv.kind)) counts.set(hv.kind, (counts.get(hv.kind) ?? 0) + 1);
  }
  return [...counts.entries()];
}

export default function BoardEditorScreen({ boardId }: { boardId: string }) {
  const d = useDerived();
  const backLabel = useBackLabel();
  const pop = useStore((s) => s.pop);
  const board: Board | null = useStore((s) => s.boards.find((b) => b.id === boardId) ?? null);
  const hostGroups = useStore((s) => s.hostGroups);
  const kinds = useStore((s) => s.kinds);
  const updateBoard = useStore((s) => s.updateBoard);
  const deleteBoard = useStore((s) => s.deleteBoard);

  const nameId = useId();
  const patternId = useId();

  const editable = board !== null && board.id !== UNASSIGNED_BOARD_ID;

  // The automatic Unassigned board and unknown ids are not editable.
  useEffect(() => {
    if (!editable) pop();
  }, [editable, pop]);

  const view = d.boardsById.get(boardId) ?? null;
  const selectedGroups = board?.groups ?? [];
  const selectedKinds = board?.kinds ?? [];

  const groups = useMemo(
    () =>
      groupCounts(
        d.hostViews,
        hostGroups.map((g) => g.name),
        selectedGroups,
      ),
    [d.hostViews, hostGroups, selectedGroups],
  );
  const kindChips = useMemo(
    () => kindCounts(d.hostViews, kindOrder(kinds), selectedKinds),
    [d.hostViews, kinds, selectedKinds],
  );

  if (!board || !editable) return null;

  const pattern = board.pattern ?? '';
  const error = patternError(pattern);

  return (
    <Screen variant="detail" label="Board editor">
      <BackHeader
        label={backLabel}
        onBack={pop}
        right={
          <button
            type="button"
            className="btn btn-ghost btn-sm editor-delete"
            onClick={() => deleteBoard(board.id)}
          >
            Delete board
          </button>
        }
      />

      <div className="field">
        <label htmlFor={nameId}>Board name</label>
        <input
          id={nameId}
          className="input editor-name"
          value={board.name}
          onChange={(e) => updateBoard(board.id, { name: e.target.value })}
          autoComplete="off"
        />
      </div>

      <div className="surface editor-air">
        <SwitchRow
          on={board.air}
          onChange={(air) => updateBoard(board.id, { air })}
          label="Show on the On-air board"
          hint="Compact tile at the top of Status; off means the Infrastructure list"
        />
      </div>

      <div className="field">
        <label htmlFor={patternId}>
          Host name pattern · optional regex · only for hosts no board claims by group
        </label>
        <input
          id={patternId}
          className="input editor-pattern"
          value={pattern}
          onChange={(e) =>
            updateBoard(board.id, { pattern: e.target.value === '' ? undefined : e.target.value })
          }
          placeholder="e.g. kxyz|studio-a"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error !== null}
        />
        {error ? (
          <div className="editor-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>

      <div className="editor-live" aria-live="polite">
        {liveLine(view)}
      </div>

      <section className="stack-8" aria-label="Host groups">
        <Kicker>Host groups</Kicker>
        <div className="chips">
          {groups.map(([name, n]) => (
            <Chip
              key={name}
              selected={selectedGroups.includes(name)}
              count={n}
              onClick={() => updateBoard(board.id, { groups: toggleValue(selectedGroups, name) })}
            >
              {name}
            </Chip>
          ))}
        </div>
      </section>

      <section className="stack-8" aria-label="Device kinds">
        <Kicker>Device kinds · from template names</Kicker>
        <div className="chips">
          {kindChips.map(([kind, n]) => (
            <Chip
              key={kind}
              selected={selectedKinds.includes(kind)}
              count={n}
              onClick={() => updateBoard(board.id, { kinds: toggleValue(selectedKinds, kind) })}
            >
              {kind}
            </Chip>
          ))}
        </div>
      </section>
    </Screen>
  );
}
