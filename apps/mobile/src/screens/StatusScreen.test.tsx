// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Problem, Severity } from '@allclear/zabbix-client';
import type { BoardView, Derived, HostView, ProblemView } from '@/model/types';
import { severityKey, severityLabel, statusWord } from '@/model/severity';
import { useStore } from '@/store';
import StatusScreen, { noActiveText, TONE_COLOR } from './StatusScreen';

const NOW = 1_700_000_000;

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Status',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    ...actual,
    clockHM: (clock: number) => {
      const d = new Date(clock * 1000);
      return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    },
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
  boardId: string,
  boardName: string,
  worst: Severity | null = null,
): HostView {
  return {
    host: {
      hostid,
      host: name,
      name,
      enabled: true,
      inMaintenance: false,
      maintenanceid: null,
      maintenanceFrom: null,
      groups: [{ groupid: `g-${boardId}`, name: boardName }],
      templates: ['ICMP Ping'],
      interfaces: [],
    },
    hostid,
    name,
    kind: 'Transmitter',
    boardId,
    boardName,
    byPattern: false,
    problems: [],
    counted: [],
    worst,
    status: statusWord(worst),
    ok: worst === null,
    inMaintenance: false,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: 'ICMP Ping',
    address: '192.0.2.10',
    iface: 'SNMP',
  };
}

function mkProblem(
  eventid: string,
  name: string,
  severity: Severity,
  host: HostView,
  acknowledged = false,
): ProblemView {
  const problem: Problem = {
    eventid,
    triggerid: `t${eventid}`,
    name,
    severity,
    clock: NOW - 720,
    acknowledged,
    suppressed: false,
    suppressions: [],
    opdata: '',
    tags: [],
    acknowledges: [],
    hosts: [{ hostid: host.hostid, host: host.name, name: host.name }],
    manualClose: false,
    triggerDescription: '',
    triggerUrl: null,
  };
  return {
    problem,
    eventid,
    severity,
    sevKey: severityKey(severity),
    label: severityLabel(severity),
    host,
    hostid: host.hostid,
    hostName: host.name,
    boardId: host.boardId,
    boardName: host.boardName,
    age: '12m',
    time: '09:29',
    state: acknowledged ? 'acked' : 'unacked',
    stateText: acknowledged ? 'Acked · Ada D.' : 'Unacked',
    active: !acknowledged,
    counted: true,
    linked: true,
    assignee: null,
    messages: [],
    ackedBy: acknowledged ? 'Ada Dawson' : null,
    suppressedUntil: undefined,
    suppressLabel: null,
    canClose: false,
    severityChanged: false,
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
    sections: [{ kind: 'Transmitter', hosts }],
    summary: '',
    rulesLine: '',
    ruleCount: 1,
    byPatternCount: 0,
  };
}

const tx = mkHost('h1', 'kxyz-tx-01', 'kxyz', 'KXYZ', 5);
const stl = mkHost('h2', 'kqrs-stl-01', 'kqrs', 'KQRS');
const sw = mkHost('h3', 'core-sw-01', 'core', 'Core network', 2);
const kxyz = mkBoard('kxyz', 'KXYZ', true, [tx]);
const kqrs = mkBoard('kqrs', 'KQRS', true, [stl]);
const core = mkBoard('core', 'Core network', false, [sw]);

const p1 = mkProblem('48213', 'Forward power 0 W', 5, tx);
const p2 = mkProblem('48201', 'CPU above 85% for 10 min', 2, sw);
const p3 = mkProblem('48190', 'Interface down', 3, sw, true);

function mkDerived(problems: ProblemView[], boards: BoardView[]): Derived {
  const hostViews = boards.flatMap((b) => b.hosts);
  const active = problems.filter((p) => p.active);
  return {
    now: NOW,
    hostViews,
    hostsById: new Map(hostViews.map((x) => [x.hostid, x])),
    boards,
    boardsById: new Map(boards.map((b) => [b.id, b])),
    onAir: boards.filter((b) => b.air),
    infra: boards.filter((b) => !b.air),
    problems,
    problemsById: new Map(problems.map((p) => [p.eventid, p])),
    active,
    acked: problems.filter((p) => !p.active),
    counted: problems,
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: active.length
      ? {
          text: 'KXYZ off air',
          tone: 'down',
          sub: '2 more problems · 0 suppressed · 1 of 3 hosts healthy',
        }
      : { text: 'All systems healthy', tone: 'ok', sub: '3 of 3 hosts healthy' },
    sevCounts: [
      { key: 'disaster', label: 'Disaster', n: 1 },
      { key: 'high', label: 'High', n: 0 },
      { key: 'average', label: 'Average', n: 1 },
      { key: 'warning', label: 'Warning', n: 1 },
      { key: 'info', label: 'Information', n: 0 },
    ],
    total: hostViews.length,
    healthy: hostViews.filter((x) => x.ok).length,
    suppressedCount: 0,
    onAirSummary: '1 of 2 need attention',
    groupCount: 3,
    worstActive: active[0]?.severity ?? null,
    timeline: [],
    lastResolvedTime: '07:55',
  };
}

// ───────────────────────────── tests ─────────────────────────────

describe('StatusScreen', () => {
  const goToProblems = vi.fn();
  const showSeverity = vi.fn();
  const openProblem = vi.fn();
  const openHost = vi.fn();
  const openBoard = vi.fn();
  const setQuery = vi.fn();
  const acknowledge = vi.fn(async () => {});
  const unacknowledge = vi.fn(async () => {});

  beforeEach(() => {
    h.derived = mkDerived([p1, p3, p2], [kxyz, kqrs, core]);
    for (const f of [goToProblems, openProblem, openHost, openBoard, setQuery, showSeverity])
      f.mockReset();
    acknowledge.mockClear();
    unacknowledge.mockClear();
    useStore.setState({
      ui: { ...useStore.getState().ui, query: '' },
      conn: { live: true, lastOk: NOW, lastError: null, refreshing: false },
      goToProblems,
      openProblem,
      openHost,
      openBoard,
      setQuery,
      acknowledge,
      unacknowledge,
      showSeverity,
    });
  });
  afterEach(cleanup);

  it('a severity count with problems behind it opens that severity', () => {
    render(<StatusScreen />);

    fireEvent.click(screen.getByRole('button', { name: '1 Disaster, show these problems' }));

    expect(showSeverity).toHaveBeenCalledWith('disaster');
  });

  it('a zero severity count is not a button, since it would promise an empty list', () => {
    render(<StatusScreen />);

    // High is 0 in the fixture and Disaster is 1.
    expect(screen.queryByRole('button', { name: /^0 High/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^1 Disaster/ })).toBeTruthy();
  });

  it('renders the brand, live time, headline, sub-line and severity counts from Derived', () => {
    render(<StatusScreen />);
    expect(screen.getByText('Allclear')).toBeTruthy();
    expect(screen.getByText('Live · 22:13')).toBeTruthy();
    const headline = screen.getByRole('heading', { name: 'KXYZ off air' });
    expect(headline.style.color).toBe(TONE_COLOR.down);
    expect(screen.getByText('2 more problems · 0 suppressed · 1 of 3 hosts healthy')).toBeTruthy();
    const counts = screen.getAllByRole('listitem').map((el) => el.textContent);
    expect(counts).toEqual(['1Disaster', '0High', '1Average', '1Warning', '0Info']);
  });

  it('shows "Offline · last HH:MM" when the last poll failed', () => {
    useStore.setState({
      conn: { live: false, lastOk: NOW - 600, lastError: 'boom', refreshing: false },
    });
    render(<StatusScreen />);
    expect(screen.getByText('Offline · last 22:03')).toBeTruthy();
  });

  it('lists the top active problems and links to the Problems tab', () => {
    render(<StatusScreen />);
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('Forward power 0 W')).toBeTruthy();
    expect(screen.getByText('CPU above 85% for 10 min')).toBeTruthy();
    // acknowledged problems are not "active"
    expect(screen.queryByText('Interface down')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All problems · 3' }));
    expect(goToProblems).toHaveBeenCalledWith('active');
    fireEvent.click(screen.getByRole('button', { name: 'Forward power 0 W' }));
    expect(openProblem).toHaveBeenCalledWith('48213');
  });

  it('says nothing about unknown systems when every problem reached a host', () => {
    render(<StatusScreen />);
    expect(screen.queryByText(/not in your Zabbix host list/)).toBeNull();
  });

  it('discloses counted problems that reached no host, and opens them', () => {
    // The field defect: the sub-line's `total` is larger than the host list,
    // so the screen has to say why rather than leaving a riddle.
    h.derived = {
      ...mkDerived([p1, p3, p2], [kxyz, kqrs, core]),
      unknown: {
        systems: [
          {
            hostid: null,
            name: 'Unknown host',
            problems: [p3],
            worst: 3,
            status: 'Degraded',
            ok: false,
          },
        ],
        problems: [p3],
        unhealthy: 1,
        worst: 3,
        note: '194 problems on 1 system that is not in your Zabbix host list',
      },
    };
    render(<StatusScreen />);
    const row = screen.getByText('194 problems on 1 system that is not in your Zabbix host list');
    fireEvent.click(row);
    // p3 is acknowledged, so the tap lands where those problems actually are
    expect(goToProblems).toHaveBeenCalledWith('acked');
  });

  it('quick-ack acknowledges without opening the row', () => {
    render(<StatusScreen />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Acknowledge' })[0]!);
    expect(acknowledge).toHaveBeenCalledWith('48213');
    expect(openProblem).not.toHaveBeenCalled();
  });

  it('shows the resolved-at empty state when nothing is open', () => {
    h.derived = mkDerived([], [kxyz, kqrs, core]);
    render(<StatusScreen />);
    expect(screen.getByRole('heading', { name: 'All systems healthy' }).style.color).toBe(
      TONE_COLOR.ok,
    );
    expect(screen.getByText('No active problems. Last one resolved 07:55.')).toBeTruthy();
  });

  it('renders on-air tiles and infrastructure rows that open boards', () => {
    render(<StatusScreen />);
    expect(screen.getByText('On air')).toBeTruthy();
    expect(screen.getByText('1 of 2 need attention')).toBeTruthy();
    fireEvent.click(screen.getByText('KQRS'));
    expect(openBoard).toHaveBeenCalledWith('kqrs');
    expect(screen.getByText('Infrastructure')).toBeTruthy();
    fireEvent.click(screen.getByText('Core network'));
    expect(openBoard).toHaveBeenCalledWith('core');
  });

  it('replaces everything below the search box with host results while a query is set', () => {
    useStore.setState({ ui: { ...useStore.getState().ui, query: 'kqrs' } });
    render(<StatusScreen />);
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.queryByText('On air')).toBeNull();
    expect(screen.getByText('1 host')).toBeTruthy();
    expect(screen.getByText('KQRS · ICMP Ping')).toBeTruthy();
    fireEvent.click(screen.getByText('kqrs-stl-01'));
    expect(openHost).toHaveBeenCalledWith('h2');
  });

  it('says so when nothing matches and forwards typing to setQuery', () => {
    useStore.setState({ ui: { ...useStore.getState().ui, query: 'zzz' } });
    render(<StatusScreen />);
    expect(screen.getByText('No hosts match')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ups' } });
    expect(setQuery).toHaveBeenCalledWith('ups');
  });
});

describe('noActiveText', () => {
  it('prefers the acknowledged copy when problems exist, else the last resolved time', () => {
    expect(noActiveText({ problems: [p3], lastResolvedTime: '07:55' })).toBe(
      'Every problem is acknowledged, suppressed or in maintenance.',
    );
    expect(noActiveText({ problems: [], lastResolvedTime: '07:55' })).toBe(
      'No active problems. Last one resolved 07:55.',
    );
    expect(noActiveText({ problems: [], lastResolvedTime: null })).toBe('No active problems.');
  });
});
