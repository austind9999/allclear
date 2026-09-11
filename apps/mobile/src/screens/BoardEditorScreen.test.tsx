// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Severity } from '@allclear/zabbix-client';
import type { Board, BoardView, Derived, HostView } from '@/model/types';
import type * as model from '@/model';
import { UNASSIGNED_BOARD_ID } from '@/model/types';
import { statusWord } from '@/model/severity';
import { useStore } from '@/store';
import BoardEditorScreen, { liveLine, patternError, toggleValue } from './BoardEditorScreen';

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Settings',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof model>();
  return {
    ...actual,
    kindOrder: () => ['Transmitters', 'Switches', 'Power & environment', 'Other'],
  };
});

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

function mkHost(
  hostid: string,
  name: string,
  o: { groups: string[]; kind: string; byPattern?: boolean; worst?: Severity | null },
): HostView {
  const worst = o.worst ?? null;
  return {
    host: {
      hostid,
      host: name,
      name,
      enabled: true,
      inMaintenance: false,
      maintenanceid: null,
      maintenanceFrom: null,
      groups: o.groups.map((g) => ({ groupid: `g-${g}`, name: g })),
      templates: ['ICMP Ping'],
      interfaces: [],
    },
    hostid,
    name,
    kind: o.kind,
    boardId: 'b1',
    boardName: 'KXYZ',
    byPattern: o.byPattern ?? false,
    problems: [],
    counted: [],
    worst,
    status: statusWord(worst),
    ok: worst === null,
    inMaintenance: false,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: 'ICMP Ping',
    address: 'No interface',
    iface: '',
  };
}

function mkBoardView(board: Board, hosts: HostView[]): BoardView {
  const problemHosts = hosts.filter((x) => !x.ok);
  return {
    board,
    id: board.id,
    name: board.name,
    air: board.air,
    isUnassigned: false,
    hosts,
    problemHosts,
    worst: problemHosts[0]?.worst ?? null,
    ok: problemHosts.length === 0,
    status: statusWord(problemHosts[0]?.worst ?? null),
    sections: [],
    summary: '',
    rulesLine: '',
    ruleCount: board.groups.length + board.kinds.length,
    byPatternCount: hosts.filter((x) => x.byPattern).length,
  };
}

function mkDerived(boards: BoardView[], extraHosts: HostView[] = []): Derived {
  const hostViews = [...boards.flatMap((b) => b.hosts), ...extraHosts];
  return {
    now: 1_700_000_000,
    hostViews,
    hostsById: new Map(hostViews.map((x) => [x.hostid, x])),
    boards,
    boardsById: new Map(boards.map((b) => [b.id, b])),
    onAir: boards.filter((b) => b.air),
    infra: boards.filter((b) => !b.air),
    problems: [],
    problemsById: new Map(),
    active: [],
    acked: [],
    counted: [],
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: hostViews.length,
    healthy: hostViews.filter((x) => x.ok).length,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 3,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

const board: Board = { id: 'b1', name: 'KXYZ', groups: ['KXYZ'], kinds: [], air: true };
const tx = mkHost('h1', 'kxyz-tx-01', { groups: ['KXYZ'], kind: 'Transmitters', worst: 5 });
const stl = mkHost('h2', 'kxyz-stl-01', { groups: ['KXYZ'], kind: 'Other', byPattern: true });
const studioSwitch = mkHost('h3', 'core-sw-01', {
  groups: ['Studio A', 'Network'],
  kind: 'Switches',
});

// ───────────────────────────── tests ─────────────────────────────

describe('BoardEditorScreen', () => {
  const updateBoard = vi.fn();
  const deleteBoard = vi.fn();
  const pop = vi.fn();

  beforeEach(() => {
    h.derived = mkDerived([mkBoardView(board, [tx, stl])], [studioSwitch]);
    updateBoard.mockReset();
    deleteBoard.mockReset();
    pop.mockReset();
    useStore.setState({
      boards: [board],
      hostGroups: [
        { groupid: '1', name: 'KXYZ' },
        { groupid: '2', name: 'Studio A' },
        { groupid: '3', name: 'Network' },
        { groupid: '4', name: 'Printers' },
      ],
      kinds: [],
      updateBoard,
      deleteBoard,
      pop,
    });
  });
  afterEach(cleanup);

  it('renders name, live line and every host group chip with its count', () => {
    render(<BoardEditorScreen boardId="b1" />);
    expect(screen.getByLabelText('Board name')).toHaveProperty('value', 'KXYZ');
    expect(
      screen.getByText('2 hosts match · 1 by name pattern · 1 with problems right now'),
    ).toBeTruthy();
    // sorted by name; groups with no hosts still appear with 0
    const chips = screen.getAllByRole('button', { pressed: false }).map((b) => b.textContent);
    expect(chips).toContain('Network1');
    expect(chips).toContain('Printers0');
    expect(chips).toContain('Studio A1');
    expect(screen.getByRole('button', { pressed: true }).textContent).toBe('KXYZ2');
  });

  it('toggling a host-group chip calls updateBoard with the new groups', () => {
    render(<BoardEditorScreen boardId="b1" />);
    fireEvent.click(screen.getByText('Studio A'));
    expect(updateBoard).toHaveBeenCalledWith('b1', { groups: ['KXYZ', 'Studio A'] });
    fireEvent.click(screen.getByText('KXYZ', { selector: '.chip' }));
    expect(updateBoard).toHaveBeenCalledWith('b1', { groups: [] });
  });

  it('lists device kinds without Other and toggles them', () => {
    render(<BoardEditorScreen boardId="b1" />);
    expect(screen.queryByText('Other', { selector: '.chip' })).toBeNull();
    fireEvent.click(screen.getByText('Switches'));
    expect(updateBoard).toHaveBeenCalledWith('b1', { kinds: ['Switches'] });
  });

  it('saves name, on-air and pattern edits immediately', () => {
    render(<BoardEditorScreen boardId="b1" />);
    fireEvent.change(screen.getByLabelText('Board name'), {
      target: { value: 'KXYZ transmitter' },
    });
    expect(updateBoard).toHaveBeenCalledWith('b1', { name: 'KXYZ transmitter' });

    fireEvent.click(screen.getByRole('switch'));
    expect(updateBoard).toHaveBeenCalledWith('b1', { air: false });

    fireEvent.change(screen.getByPlaceholderText('e.g. kxyz|studio-a'), {
      target: { value: 'kxyz' },
    });
    expect(updateBoard).toHaveBeenCalledWith('b1', { pattern: 'kxyz' });
  });

  it('flags an invalid regular expression', () => {
    useStore.setState({ boards: [{ ...board, pattern: '(' }] });
    render(<BoardEditorScreen boardId="b1" />);
    expect(screen.getByRole('alert').textContent).toBe('Not a valid regular expression');
  });

  it('Delete board calls deleteBoard', () => {
    render(<BoardEditorScreen boardId="b1" />);
    fireEvent.click(screen.getByText('Delete board'));
    expect(deleteBoard).toHaveBeenCalledWith('b1');
  });

  it('pops for the Unassigned board and for unknown ids', () => {
    render(<BoardEditorScreen boardId={UNASSIGNED_BOARD_ID} />);
    expect(pop).toHaveBeenCalled();
    cleanup();
    pop.mockReset();
    render(<BoardEditorScreen boardId="nope" />);
    expect(pop).toHaveBeenCalled();
    expect(screen.queryByText('Delete board')).toBeNull();
  });
});

describe('editor helpers', () => {
  it('liveLine', () => {
    expect(liveLine(null)).toBe('No hosts match yet — pick host groups below');
    const one = mkBoardView(board, [tx]);
    expect(liveLine(one)).toBe('1 host matches · 0 by name pattern · 1 with problems right now');
    expect(liveLine(mkBoardView(board, []))).toBe(
      '0 hosts match · a board higher in the list claims these hosts first',
    );
    expect(liveLine(mkBoardView({ ...board, groups: [], kinds: [] }, []))).toBe(
      'No hosts match yet — pick host groups below',
    );
  });
  it('patternError', () => {
    expect(patternError('')).toBeNull();
    expect(patternError('kxyz|studio-a')).toBeNull();
    expect(patternError('[')).toBe('Not a valid regular expression');
  });
  it('toggleValue', () => {
    expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
  });
});
