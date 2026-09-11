// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Item, Problem, Severity, Suppression } from '@allclear/zabbix-client';
import type { BoardView, Derived, HostView, ProblemView } from '@/model/types';
import type * as model from '@/model';
import { severityKey, severityLabel, statusWord } from '@/model/severity';
import { useStore } from '@/store';
import type { HostDetailData } from '@/store/types';
import HostDetailScreen, {
  formatDuration,
  formatItemValue,
  formatUptime,
  siblingsOf,
  sparkline,
} from './HostDetailScreen';

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'KXYZ',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof model>();
  return {
    ...actual,
    clockHM: (clock: number) => new Date(clock * 1000).toISOString().slice(11, 16),
  };
});

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

const NOW = 1_700_000_000;

function mkHost(
  hostid: string,
  name: string,
  o: {
    inMaintenance?: boolean;
    worst?: Severity | null;
    groups?: string[];
    /** what derive() worked out about the window, e.g. "4 hours" */
    maintenanceLabel?: string | null;
  } = {},
): HostView {
  const worst = o.worst ?? null;
  const inMaintenance = o.inMaintenance ?? false;
  const maintenanceLabel = o.maintenanceLabel ?? null;
  return {
    host: {
      hostid,
      host: name,
      name,
      enabled: true,
      inMaintenance,
      maintenanceid: inMaintenance ? 'm1' : null,
      maintenanceFrom: inMaintenance ? NOW - 600 : null,
      groups: (o.groups ?? ['KXYZ', 'Transmitters']).map((g) => ({ groupid: `g-${g}`, name: g })),
      templates: ['Transmitter by SNMP'],
      interfaces: [{ ip: '192.0.2.18', dns: '', kind: 'snmp', main: true }],
    },
    hostid,
    name,
    kind: 'Transmitters',
    boardId: 'kxyz',
    boardName: 'KXYZ',
    byPattern: false,
    problems: [],
    counted: [],
    worst,
    status: statusWord(worst, inMaintenance),
    ok: worst === null,
    inMaintenance,
    maintenanceTill: maintenanceLabel === null ? null : NOW + 4 * 3600,
    maintenanceLabel,
    primaryTemplate: 'Transmitter by SNMP',
    address: '192.0.2.18',
    iface: 'SNMP',
  };
}

/** A problem suppressed by the host's maintenance window, carrying its end. */
function mkSuppressedProblem(hostName: string, suppressions: Suppression[]): ProblemView {
  const severity: Severity = 3;
  const problem: Problem = {
    eventid: 'e1',
    triggerid: 't1',
    name: 'Forward power low',
    severity,
    clock: NOW - 600,
    acknowledged: false,
    suppressed: true,
    suppressions,
    opdata: '',
    tags: [],
    acknowledges: [],
    hosts: [{ hostid: 'h1', host: hostName, name: hostName }],
    manualClose: false,
    triggerDescription: '',
    triggerUrl: null,
  };
  return {
    problem,
    eventid: 'e1',
    severity,
    sevKey: severityKey(severity),
    label: severityLabel(severity),
    host: null,
    hostid: 'h1',
    hostName,
    boardId: 'kxyz',
    boardName: 'KXYZ',
    age: '10m',
    time: '09:31',
    state: 'maintenance',
    stateText: 'Maintenance · 4 hours',
    active: false,
    counted: false,
    linked: true,
    assignee: null,
    messages: [],
    ackedBy: null,
    suppressedUntil: NOW + 4 * 3600,
    suppressLabel: '4 hours',
    canClose: false,
    severityChanged: false,
  };
}

function mkBoard(hosts: HostView[]): BoardView {
  return {
    board: { id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'], kinds: [], air: true },
    id: 'kxyz',
    name: 'KXYZ',
    air: true,
    isUnassigned: false,
    hosts,
    problemHosts: hosts.filter((x) => !x.ok),
    worst: null,
    ok: true,
    status: 'OK',
    sections: [{ kind: 'Transmitters', hosts }],
    summary: `All ${hosts.length} healthy`,
    rulesLine: 'Host groups: KXYZ',
    ruleCount: 1,
    byPatternCount: 0,
  };
}

function mkDerived(hosts: HostView[]): Derived {
  const board = mkBoard(hosts);
  return {
    now: NOW,
    hostViews: hosts,
    hostsById: new Map(hosts.map((x) => [x.hostid, x])),
    boards: [board],
    boardsById: new Map([[board.id, board]]),
    onAir: [board],
    infra: [],
    problems: [],
    problemsById: new Map(),
    active: [],
    acked: [],
    counted: [],
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: hosts.length,
    healthy: hosts.filter((x) => x.ok).length,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 2,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

function mkItem(
  itemid: string,
  name: string,
  lastValue: string,
  units: string,
  valueType: Item['valueType'] = 0,
): Item {
  return {
    itemid,
    hostid: 'h1',
    name,
    key: name.toLowerCase(),
    lastValue,
    lastClock: NOW - 30,
    units,
    valueType,
    tags: [],
  };
}

function mkDetail(patch: Partial<HostDetailData> = {}): HostDetailData {
  const fwd = mkItem('i1', 'Forward power', '3400', 'W');
  return {
    items: [fwd],
    latest: [fwd, mkItem('i2', 'Reflected', '18', 'W'), mkItem('i3', 'PA temp', '41.27', '°C')],
    metric: {
      item: fwd,
      points: [
        { clock: NOW - 86400, value: 3400 },
        { clock: NOW - 43200, value: 3300 },
        { clock: NOW, value: 3400 },
      ],
    },
    uptime30d: 0.9996,
    lastSeen: NOW - 30,
    loadedAt: NOW,
    loading: false,
    error: null,
    ...patch,
  };
}

// ───────────────────────────── tests ─────────────────────────────

describe('HostDetailScreen', () => {
  const loadHostDetail = vi.fn(async () => {});
  const endMaintenance = vi.fn(async () => {});
  const openSheet = vi.fn();
  const openInZabbix = vi.fn(async () => {});
  const openHost = vi.fn();
  const pop = vi.fn();

  beforeEach(() => {
    loadHostDetail.mockClear();
    endMaintenance.mockClear();
    openSheet.mockReset();
    openInZabbix.mockClear();
    openHost.mockReset();
    pop.mockReset();
    h.derived = mkDerived([
      mkHost('h1', 'kxyz-tx-01'),
      mkHost('h2', 'kxyz-tx-02', { worst: 3 }),
      mkHost('h3', 'kxyz-stl-01'),
    ]);
    useStore.setState({
      hostDetail: {},
      loadHostDetail,
      endMaintenance,
      openSheet,
      openInZabbix,
      openHost,
      pop,
      hostLink: (hostid) =>
        `https://zabbix.example.com/zabbix.php?action=host.view&hostid=${hostid}`,
    });
  });
  afterEach(cleanup);

  it('loads latest data on mount and shows the header, status and tags', () => {
    render(<HostDetailScreen hostid="h1" />);
    expect(loadHostDetail).toHaveBeenCalledTimes(1);
    expect(loadHostDetail).toHaveBeenCalledWith('h1');
    expect(screen.getByRole('heading', { name: 'kxyz-tx-01' })).toBeTruthy();
    expect(screen.getByText('Transmitters · Zabbix')).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.getByText('SNMP · 192.0.2.18')).toBeTruthy();
    expect(screen.getByText('KXYZ', { selector: '.tag' })).toBeTruthy();
    expect(screen.queryByText('In maintenance')).toBeNull();
    // stat cards show placeholders while nothing is loaded
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('offers Maintenance for a healthy host and opens the sheet', () => {
    render(<HostDetailScreen hostid="h1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Maintenance' }));
    expect(openSheet).toHaveBeenCalledWith({ type: 'maintenance', hostid: 'h1' });
    expect(endMaintenance).not.toHaveBeenCalled();
  });

  it('shows End maintenance and the maintenance tag when the host is in maintenance', () => {
    h.derived = mkDerived([mkHost('h1', 'kxyz-tx-01', { inMaintenance: true })]);
    render(<HostDetailScreen hostid="h1" />);
    // nothing says when the window ends, so the tag stays bare
    expect(screen.getByText('In maintenance')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End maintenance' }));
    expect(endMaintenance).toHaveBeenCalledWith('h1');
    expect(openSheet).not.toHaveBeenCalled();
  });

  it('puts how long the maintenance window still runs on the tag', () => {
    const host = mkHost('h1', 'kxyz-tx-01', {
      inMaintenance: true,
      maintenanceLabel: '4 hours',
    });
    host.problems = [
      mkSuppressedProblem(host.name, [{ maintenanceid: 'm1', until: NOW + 4 * 3600 }]),
    ];
    h.derived = mkDerived([host]);
    render(<HostDetailScreen hostid="h1" />);
    expect(screen.getByText('In maintenance · 4 hours')).toBeTruthy();
    expect(screen.queryByText('In maintenance')).toBeNull();
  });

  it('never puts a label on the tag of a host that is not in maintenance', () => {
    // a window that has just ended: the label lingers until the next host poll
    const host = mkHost('h1', 'kxyz-tx-01', { maintenanceLabel: '4 hours' });
    h.derived = mkDerived([host]);
    render(<HostDetailScreen hostid="h1" />);
    expect(screen.queryByText('In maintenance · 4 hours')).toBeNull();
    expect(screen.queryByText('In maintenance')).toBeNull();
    expect(screen.getByRole('button', { name: 'Maintenance' })).toBeTruthy();
  });

  it('renders latest data, the sparkline and the stat cards from hostDetail', () => {
    useStore.setState({ hostDetail: { h1: mkDetail() } });
    const { container } = render(<HostDetailScreen hostid="h1" />);
    expect(screen.getByText('Forward power')).toBeTruthy();
    expect(screen.getAllByText('3.4 KW').length).toBe(2); // latest column + sparkline footer
    expect(screen.getByText('41.27 °C')).toBeTruthy();
    expect(screen.getByText('99.96%')).toBeTruthy();
    expect(screen.getByText('Forward power · 24h')).toBeTruthy();
    const polyline = container.querySelector('polyline');
    expect(polyline?.getAttribute('points')).toBe('0 8 150 64 300 8');
    const circle = container.querySelector('circle');
    expect(circle?.getAttribute('cx')).toBe('300');
    expect(circle?.getAttribute('cy')).toBe('8');
  });

  it('says when there is nothing to chart', () => {
    useStore.setState({ hostDetail: { h1: mkDetail({ metric: null }) } });
    render(<HostDetailScreen hostid="h1" />);
    expect(screen.getByText('No numeric items on this host')).toBeTruthy();
  });

  it('lists siblings on the board worst first and opens them', () => {
    render(<HostDetailScreen hostid="h1" />);
    expect(screen.getByText('Also at KXYZ')).toBeTruthy();
    const rows = screen
      .getAllByRole('button')
      .filter((b) => /kxyz-(tx-02|stl-01)/.test(b.textContent ?? ''));
    expect(rows.map((r) => r.textContent?.replace(/OK|Degraded/, ''))).toEqual([
      'kxyz-tx-02',
      'kxyz-stl-01',
    ]);
    fireEvent.click(rows[0]!);
    expect(openHost).toHaveBeenCalledWith('h2');
  });

  it('opens the host in Zabbix', () => {
    render(<HostDetailScreen hostid="h1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Zabbix' }));
    expect(openInZabbix).toHaveBeenCalledWith(
      'https://zabbix.example.com/zabbix.php?action=host.view&hostid=h1',
    );
  });

  it('pops for an unknown host', () => {
    render(<HostDetailScreen hostid="ghost" />);
    expect(pop).toHaveBeenCalled();
    expect(screen.queryByText('Open in Zabbix')).toBeNull();
  });
});

describe('host detail helpers', () => {
  it('formatItemValue rounds, scales and keeps text as-is', () => {
    expect(formatItemValue({ lastValue: '3400', units: 'W', valueType: 0 })).toBe('3.4 KW');
    expect(formatItemValue({ lastValue: '61.239', units: '%', valueType: 0 })).toBe('61.24%');
    expect(formatItemValue({ lastValue: '1073741824', units: 'B', valueType: 3 })).toBe('1 GB');
    expect(formatItemValue({ lastValue: '12.5', units: '', valueType: 0 })).toBe('12.5');
    expect(formatItemValue({ lastValue: '0.004', units: '', valueType: 0 })).toBe('0');
    expect(formatItemValue({ lastValue: '90061', units: 'uptime', valueType: 3 })).toBe('1 d 1 h');
    expect(formatItemValue({ lastValue: 'Locked', units: '', valueType: 1 })).toBe('Locked');
    expect(formatItemValue({ lastValue: '', units: 'W', valueType: 0 })).toBe('—');
  });

  it('formatDuration and formatUptime', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(7800)).toBe('2 h 10 m');
    expect(formatUptime(null)).toBe('—');
    expect(formatUptime(1)).toBe('100.00%');
  });

  it('sparkline scales x to 0..300 and y to 8..64 with the last point at the end', () => {
    expect(sparkline([])).toBeNull();
    const one = sparkline([{ clock: 10, value: 5 }]);
    expect(one).toEqual({ points: '300 36', endX: 300, endY: 36 });
    const flat = sparkline([
      { clock: 0, value: 1 },
      { clock: 100, value: 1 },
    ]);
    expect(flat?.points).toBe('0 36 300 36');
    const s = sparkline([
      { clock: 200, value: 0 },
      { clock: 0, value: 10 },
      { clock: 100, value: 5 },
    ]);
    expect(s?.points).toBe('0 8 150 36 300 64');
    expect(s?.endY).toBe(64);
  });

  it('siblingsOf excludes the host, sorts worst first and caps at 4', () => {
    const me = mkHost('h1', 'kxyz-tx-01');
    const others = [
      mkHost('a', 'a'),
      mkHost('b', 'b', { worst: 2 }),
      mkHost('c', 'c', { worst: 5 }),
      mkHost('d', 'd'),
      mkHost('e', 'e', { worst: 4 }),
    ];
    const s = siblingsOf(me, [me, ...others]);
    expect(s.map((x) => x.hostid)).toEqual(['c', 'e', 'b', 'a']);
  });
});
