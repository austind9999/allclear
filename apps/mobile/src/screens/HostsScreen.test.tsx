// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Severity } from '@allclear/zabbix-client';
import { DEFAULT_PREFS } from '@/model/types';
import type { BoardView, Derived, HostView } from '@/model/types';
import type * as model from '@/model';
import { statusWord } from '@/model/severity';
import { useStore } from '@/store';
import HostsScreen, { resultsLine } from './HostsScreen';

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Hosts',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof model>();
  return {
    ...actual,
    searchHosts: (hosts: HostView[], query: string, limit = 40) => {
      const q = query.toLowerCase();
      const all = hosts.filter((x) => x.name.toLowerCase().includes(q));
      return { results: all.slice(0, limit), total: all.length };
    },
  };
});

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

function mkHost(
  hostid: string,
  name: string,
  o: { boardId: string; boardName: string; template?: string; worst?: Severity | null },
): HostView {
  const worst = o.worst ?? null;
  const template = o.template ?? 'ICMP Ping';
  return {
    host: {
      hostid,
      host: name,
      name,
      enabled: true,
      inMaintenance: false,
      maintenanceid: null,
      maintenanceFrom: null,
      groups: [{ groupid: `g-${o.boardId}`, name: o.boardName }],
      templates: [template],
      interfaces: [{ ip: '192.0.2.10', dns: '', kind: 'snmp', main: true }],
    },
    hostid,
    name,
    kind: 'Other',
    boardId: o.boardId,
    boardName: o.boardName,
    byPattern: false,
    problems: [],
    counted: [],
    worst,
    status: statusWord(worst),
    ok: worst === null,
    inMaintenance: false,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: template,
    address: '192.0.2.10',
    iface: 'SNMP',
  };
}

function mkBoard(id: string, name: string, air: boolean, hosts: HostView[]): BoardView {
  const problemHosts = hosts.filter((x) => !x.ok);
  const worst = problemHosts.reduce<Severity | null>(
    (acc, x) => (x.worst !== null && (acc === null || x.worst > acc) ? x.worst : acc),
    null,
  );
  return {
    board: { id, name, groups: [name], kinds: [], air },
    id,
    name,
    air,
    isUnassigned: false,
    hosts,
    problemHosts,
    worst,
    ok: worst === null,
    status: statusWord(worst),
    sections: [{ kind: 'Other', hosts }],
    summary:
      worst === null
        ? `All ${hosts.length} healthy`
        : `${problemHosts.length} of ${hosts.length} need attention`,
    rulesLine: `Host groups: ${name}`,
    ruleCount: 1,
    byPatternCount: 0,
  };
}

function mkDerived(boards: BoardView[]): Derived {
  const hostViews = boards.flatMap((b) => b.hosts);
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
    headline: { text: 'All systems healthy', tone: 'ok', sub: '' },
    sevCounts: [],
    total: hostViews.length,
    healthy: hostViews.filter((x) => x.ok).length,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 5,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

const kxyz = mkBoard('kxyz', 'KXYZ', true, [
  mkHost('h1', 'kxyz-tx-01', { boardId: 'kxyz', boardName: 'KXYZ' }),
  mkHost('h2', 'kxyz-stl-01', { boardId: 'kxyz', boardName: 'KXYZ' }),
]);
const kqrs = mkBoard('kqrs', 'KQRS', true, [
  mkHost('h3', 'kqrs-tx-01', { boardId: 'kqrs', boardName: 'KQRS', worst: 5 }),
]);
const core = mkBoard('core', 'Core network', false, [
  mkHost('h4', 'core-sw-01', {
    boardId: 'core',
    boardName: 'Core network',
    template: 'Network Generic Device by SNMP',
  }),
]);

// ───────────────────────────── tests ─────────────────────────────

describe('HostsScreen', () => {
  const openBoard = vi.fn();
  const openHost = vi.fn();
  const setQuery = vi.fn();

  beforeEach(() => {
    h.derived = mkDerived([kxyz, kqrs, core]);
    openBoard.mockReset();
    openHost.mockReset();
    setQuery.mockReset();
    useStore.setState({
      ui: { ...useStore.getState().ui, query: '' },
      prefs: { ...DEFAULT_PREFS },
      openBoard,
      openHost,
      setQuery,
    });
  });
  afterEach(cleanup);

  it('shows the title, the roll-up sub-line, on-air tiles and infrastructure cards', () => {
    render(<HostsScreen />);
    expect(screen.getByRole('heading', { name: 'Hosts' })).toBeTruthy();
    expect(screen.getByText('3 of 4 healthy · rolled up from 5 Zabbix host groups')).toBeTruthy();
    expect(screen.getByText('On air')).toBeTruthy();
    expect(screen.getByText('Infrastructure')).toBeTruthy();
    expect(screen.getByText('KXYZ')).toBeTruthy();
    expect(screen.getByText('KQRS')).toBeTruthy();
    expect(screen.getByText('Core network')).toBeTruthy();
    // tile host counts and the status word (severity is word + colour)
    expect(screen.getByText('2 hosts')).toBeTruthy();
    expect(screen.getByText('Down')).toBeTruthy();
  });

  it('opens a board when a tile or card is tapped', () => {
    render(<HostsScreen />);
    fireEvent.click(screen.getByText('KXYZ'));
    expect(openBoard).toHaveBeenCalledWith('kxyz');
    fireEvent.click(screen.getByText('Core network'));
    expect(openBoard).toHaveBeenCalledWith('core');
  });

  it('hides the on-air section when no board is on air', () => {
    h.derived = mkDerived([core]);
    render(<HostsScreen />);
    expect(screen.queryByText('On air')).toBeNull();
    expect(screen.getByText('Infrastructure')).toBeTruthy();
  });

  it('replaces the boards with search results while a query is set', () => {
    useStore.setState({ ui: { ...useStore.getState().ui, query: 'core' } });
    render(<HostsScreen />);
    expect(screen.queryByText('On air')).toBeNull();
    expect(screen.getByText('1 host')).toBeTruthy();
    expect(screen.getByText('core-sw-01')).toBeTruthy();
    expect(screen.getByText('Core network · Network Generic Device by SNMP')).toBeTruthy();
    fireEvent.click(screen.getByText('core-sw-01'));
    expect(openHost).toHaveBeenCalledWith('h4');
  });

  it('says so when nothing matches', () => {
    useStore.setState({ ui: { ...useStore.getState().ui, query: 'zzz' } });
    render(<HostsScreen />);
    expect(screen.getByText('No hosts match')).toBeTruthy();
  });

  it('forwards typing to setQuery', () => {
    render(<HostsScreen />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ups' } });
    expect(setQuery).toHaveBeenCalledWith('ups');
  });

  describe('empty boards', () => {
    const kzzz = mkBoard('kzzz', 'KZZZ', true, []);
    const spare = mkBoard('spare', 'Spare rack', false, []);

    it('hides boards with no hosts by default, and says how many', () => {
      h.derived = mkDerived([kxyz, kzzz, core, spare]);
      render(<HostsScreen />);
      expect(screen.queryByText('KZZZ')).toBeNull();
      expect(screen.queryByText('Spare rack')).toBeNull();
      expect(screen.getByText('KXYZ')).toBeTruthy();
      expect(screen.getByText('Core network')).toBeTruthy();
      expect(screen.getByText(/2 empty boards hidden/)).toBeTruthy();
    });

    it('shows them when the Settings switch is on, and drops the note', () => {
      h.derived = mkDerived([kxyz, kzzz]);
      useStore.setState({ prefs: { ...DEFAULT_PREFS, showEmptyBoards: true } });
      render(<HostsScreen />);
      expect(screen.getByText('KZZZ')).toBeTruthy();
      expect(screen.queryByText(/empty board/)).toBeNull();
    });

    it('prints no note when nothing is hidden', () => {
      render(<HostsScreen />);
      expect(screen.queryByText(/empty board/)).toBeNull();
    });

    it('does not show "No hosts yet" when the only boards are hidden ones', () => {
      h.derived = mkDerived([kzzz]);
      render(<HostsScreen />);
      expect(screen.queryByText(/No hosts yet/)).toBeNull();
      expect(screen.getByText(/1 empty board hidden/)).toBeTruthy();
    });
  });

  it('lists the systems that are not in the host list, so total is explained', () => {
    // 469 hosts + 2 systems the roll-up counts but host.get never returned:
    // the Hosts tab must not be 469 green rows under a denominator of 471.
    h.derived = {
      ...mkDerived([kxyz, kqrs, core]),
      total: 6,
      unknown: {
        systems: [
          { hostid: 'zz', name: 'gone-01', problems: [], worst: 5, status: 'Down', ok: false },
          {
            hostid: null,
            name: 'Unknown host',
            problems: [],
            worst: 3,
            status: 'Degraded',
            ok: false,
          },
        ],
        problems: [],
        unhealthy: 2,
        worst: 5,
        note: '194 problems on 2 systems that are not in your Zabbix host list',
      },
    };
    render(<HostsScreen />);
    expect(screen.getByText('Not in your host list')).toBeTruthy();
    expect(
      screen.getByText('194 problems on 2 systems that are not in your Zabbix host list'),
    ).toBeTruthy();
    expect(screen.getByText('gone-01')).toBeTruthy();
    expect(screen.getByText('Unknown host')).toBeTruthy();
  });
});

describe('resultsLine', () => {
  it('pluralises and caps', () => {
    expect(resultsLine(0, 0)).toBe('No hosts match');
    expect(resultsLine(1, 1)).toBe('1 host');
    expect(resultsLine(12, 12)).toBe('12 hosts');
    expect(resultsLine(60, 40)).toBe('60 hosts · showing 40');
  });
});
