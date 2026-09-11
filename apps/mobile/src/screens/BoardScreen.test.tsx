// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Severity } from '@allclear/zabbix-client';
import type { BoardView, Derived, HostView, KindSection } from '@/model/types';
import { statusWord } from '@/model/severity';
import { useStore } from '@/store';
import BoardScreen, { hostCount, summaryColor } from './BoardScreen';

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Hosts',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

function mkHost(
  hostid: string,
  name: string,
  o: { kind: string; template: string; worst?: Severity | null },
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
      groups: [{ groupid: 'g-kxyz', name: 'KXYZ' }],
      templates: [o.template],
      interfaces: [{ ip: '192.0.2.20', dns: '', kind: 'snmp', main: true }],
    },
    hostid,
    name,
    kind: o.kind,
    boardId: 'kxyz',
    boardName: 'KXYZ',
    byPattern: false,
    problems: [],
    counted: [],
    worst,
    status: statusWord(worst),
    ok: worst === null,
    inMaintenance: false,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: o.template,
    address: '192.0.2.20',
    iface: 'SNMP',
  };
}

function mkBoardView(hosts: HostView[], sections: KindSection[]): BoardView {
  const problemHosts = hosts.filter((x) => !x.ok);
  const worst = problemHosts.reduce<Severity | null>(
    (acc, x) => (x.worst !== null && (acc === null || x.worst > acc) ? x.worst : acc),
    null,
  );
  return {
    board: { id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'], kinds: ['Transmitters'], air: true },
    id: 'kxyz',
    name: 'KXYZ',
    air: true,
    isUnassigned: false,
    hosts,
    problemHosts,
    worst,
    ok: worst === null,
    status: statusWord(worst),
    sections,
    summary:
      worst === null
        ? `All ${hosts.length} healthy`
        : `${problemHosts.length} of ${hosts.length} need attention`,
    rulesLine: 'Host groups: KXYZ · Kinds: Transmitters',
    ruleCount: 2,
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
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: hostViews.length,
    healthy: hostViews.filter((x) => x.ok).length,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 1,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

const tx = mkHost('h1', 'kxyz-tx-01', {
  kind: 'Transmitters',
  template: 'Transmitter by SNMP',
  worst: 5,
});
const tx2 = mkHost('h2', 'kxyz-tx-02', { kind: 'Transmitters', template: 'Transmitter by SNMP' });
const stl = mkHost('h3', 'kxyz-stl-01', {
  kind: 'STL & audio transport',
  template: 'STL codec by SNMP',
});
const ups = mkHost('h4', 'kxyz-ups-01', { kind: 'Power & environment', template: 'UPS by SNMP' });

const degraded = mkBoardView(
  [tx, tx2, stl, ups],
  [
    { kind: 'Transmitters', hosts: [tx, tx2] },
    { kind: 'STL & audio transport', hosts: [stl] },
    { kind: 'Power & environment', hosts: [ups] },
  ],
);
const healthy = mkBoardView(
  [tx2, stl],
  [
    { kind: 'Transmitters', hosts: [tx2] },
    { kind: 'STL & audio transport', hosts: [stl] },
  ],
);
const single = mkBoardView([stl], [{ kind: 'STL & audio transport', hosts: [stl] }]);
const empty = mkBoardView([], []);

// ───────────────────────────── tests ─────────────────────────────

describe('BoardScreen', () => {
  const openHost = vi.fn();
  const pop = vi.fn();

  beforeEach(() => {
    h.derived = mkDerived([degraded]);
    openHost.mockReset();
    pop.mockReset();
    useStore.setState({ openHost, pop });
  });
  afterEach(cleanup);

  it('shows back label, host count, name, summary, rules and kind sections with counts', () => {
    render(<BoardScreen boardId="kxyz" />);
    expect(screen.getByText('Hosts', { selector: '.back-btn span' })).toBeTruthy();
    expect(screen.getByText('4 hosts')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'KXYZ' })).toBeTruthy();
    expect(screen.getByText('1 of 4 need attention')).toBeTruthy();
    expect(screen.getByText('Host groups: KXYZ · Kinds: Transmitters')).toBeTruthy();

    // one section per kind, in the model's order, each with its count on the right
    const heads = Array.from(document.querySelectorAll('.kind-head'));
    expect(heads.map((el) => el.textContent)).toEqual([
      'Transmitters2',
      'STL & audio transport1',
      'Power & environment1',
    ]);
    // host rows show the primary template and the status word
    expect(screen.getByText('kxyz-tx-01')).toBeTruthy();
    expect(screen.getAllByText('Transmitter by SNMP').length).toBe(2);
    expect(screen.getByText('UPS by SNMP')).toBeTruthy();
    expect(screen.getByText('Down')).toBeTruthy();
    expect(screen.getAllByText('OK').length).toBe(3);
  });

  it('shows the healthy summary when every host is ok', () => {
    h.derived = mkDerived([healthy]);
    render(<BoardScreen boardId="kxyz" />);
    expect(screen.getByText('2 hosts')).toBeTruthy();
    expect(screen.getByText('All 2 healthy')).toBeTruthy();
    expect(screen.queryByText('Down')).toBeNull();
  });

  it('uses the singular for a single host', () => {
    h.derived = mkDerived([single]);
    render(<BoardScreen boardId="kxyz" />);
    expect(screen.getByText('1 host')).toBeTruthy();
  });

  it('opens a host when its row is tapped and pops on back', () => {
    render(<BoardScreen boardId="kxyz" />);
    fireEvent.click(screen.getByText('kxyz-stl-01'));
    expect(openHost).toHaveBeenCalledWith('h3');
    fireEvent.click(screen.getByText('Hosts', { selector: '.back-btn span' }));
    expect(pop).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state when no host matches the board', () => {
    h.derived = mkDerived([empty]);
    render(<BoardScreen boardId="kxyz" />);
    expect(screen.getByText('0 hosts')).toBeTruthy();
    expect(screen.getByText('No hosts match this board yet.')).toBeTruthy();
    expect(document.querySelector('.kind-head')).toBeNull();
  });

  it('pops and renders nothing for an unknown board', () => {
    render(<BoardScreen boardId="nope" />);
    expect(pop).toHaveBeenCalled();
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

describe('board detail helpers', () => {
  it('summaryColor is muted when ok, otherwise the worst severity colour', () => {
    expect(summaryColor({ ok: true, worst: null })).toBe('var(--color-neutral-500)');
    expect(summaryColor({ ok: false, worst: 5 })).toBe('var(--sev-disaster)');
    expect(summaryColor({ ok: false, worst: 2 })).toBe('var(--sev-warning)');
  });
  it('hostCount pluralises', () => {
    expect(hostCount(0)).toBe('0 hosts');
    expect(hostCount(1)).toBe('1 host');
    expect(hostCount(14)).toBe('14 hosts');
  });
});
