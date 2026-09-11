// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Derived, HostView } from '@/model/types';
import type * as model from '@/model';
import { useStore } from '@/store';
import MaintenanceSheet, { maintenanceOptions } from './MaintenanceSheet';

const NOW = 1_700_000_000;
const TOMORROW_8 = NOW + 50_000;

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
    tomorrowAt: () => TOMORROW_8,
    untilHint: (until: number | null) =>
      until === null
        ? 'until unsuppressed'
        : until === TOMORROW_8
          ? 'Sat 08:00'
          : `→ +${until - NOW}s`,
  };
});

function mkHost(hostid: string, name: string): HostView {
  return {
    host: {
      hostid,
      host: name,
      name,
      enabled: true,
      inMaintenance: false,
      maintenanceid: null,
      maintenanceFrom: null,
      groups: [{ groupid: 'g1', name: 'Studio A' }],
      templates: ['ICMP Ping'],
      interfaces: [],
    },
    hostid,
    name,
    kind: 'Power & environment',
    boardId: 'studio-a',
    boardName: 'Studio A',
    byPattern: false,
    problems: [],
    counted: [],
    worst: null,
    status: 'OK',
    ok: true,
    inMaintenance: false,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: 'ICMP Ping',
    address: 'No interface',
    iface: '',
  };
}

function mkDerived(hosts: HostView[]): Derived {
  return {
    now: NOW,
    hostViews: hosts,
    hostsById: new Map(hosts.map((x) => [x.hostid, x])),
    boards: [],
    boardsById: new Map(),
    onAir: [],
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
    healthy: hosts.length,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 1,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

describe('MaintenanceSheet', () => {
  const startMaintenance = vi.fn(async () => {});
  const closeSheet = vi.fn();

  beforeEach(() => {
    startMaintenance.mockClear();
    closeSheet.mockReset();
    h.derived = mkDerived([mkHost('h1', 'ups-studio-a')]);
    useStore.setState({ startMaintenance, closeSheet });
  });
  afterEach(cleanup);

  it('shows the title, the host name, four options with hints and the note', () => {
    render(<MaintenanceSheet hostid="h1" />);
    expect(screen.getByText('Put host in maintenance')).toBeTruthy();
    expect(screen.getByText('ups-studio-a')).toBeTruthy();
    expect(screen.getByText('1 hour')).toBeTruthy();
    expect(screen.getByText('→ +3600s')).toBeTruthy();
    expect(screen.getByText('4 hours')).toBeTruthy();
    expect(screen.getByText('→ +14400s')).toBeTruthy();
    expect(screen.getByText('Until 08:00 tomorrow')).toBeTruthy();
    expect(screen.getByText('Sat 08:00')).toBeTruthy();
    expect(screen.getByText('Until removed')).toBeTruthy();
    expect(screen.getByText('one-time, no end')).toBeTruthy();
    expect(
      screen.getByText(/Creates a Zabbix maintenance period with data collection on/),
    ).toBeTruthy();
  });

  it('"Until removed" starts maintenance with a null end and closes the sheet', () => {
    render(<MaintenanceSheet hostid="h1" />);
    fireEvent.click(screen.getByText('Until removed'));
    expect(startMaintenance).toHaveBeenCalledWith('h1', null, 'Until removed');
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it('timed options pass the computed end and label', () => {
    render(<MaintenanceSheet hostid="h1" />);
    fireEvent.click(screen.getByText('4 hours'));
    expect(startMaintenance).toHaveBeenCalledWith('h1', NOW + 4 * 3600, '4 hours');
    fireEvent.click(screen.getByText('Until 08:00 tomorrow'));
    expect(startMaintenance).toHaveBeenCalledWith('h1', TOMORROW_8, 'Until 08:00 tomorrow');
  });

  it('falls back to the hostid when the host is not in the roll-up', () => {
    render(<MaintenanceSheet hostid="h404" />);
    expect(screen.getByText('h404')).toBeTruthy();
  });
});

describe('maintenanceOptions', () => {
  it('builds the four options in order', () => {
    const o = maintenanceOptions(NOW);
    expect(o.map((x) => x.label)).toEqual([
      '1 hour',
      '4 hours',
      'Until 08:00 tomorrow',
      'Until removed',
    ]);
    expect(o.map((x) => x.till)).toEqual([NOW + 3600, NOW + 14400, TOMORROW_8, null]);
    expect(o[3]?.hint).toBe('one-time, no end');
  });
});
