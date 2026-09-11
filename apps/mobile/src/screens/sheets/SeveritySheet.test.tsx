// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Derived, ProblemView } from '@/model/types';
import { useStore } from '@/store';
import SeveritySheet from './SeveritySheet';

const NOW = 1_700_000_000;

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Problems',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

function mkView(): ProblemView {
  return {
    problem: {
      eventid: '48201',
      triggerid: 't1',
      name: 'CPU above 85% for 10 min',
      severity: 2,
      clock: NOW - 3600,
      acknowledged: false,
      suppressed: false,
      suppressions: [],
      opdata: '',
      tags: [],
      acknowledges: [],
      hosts: [{ hostid: 'h1', host: 'core-sw-01', name: 'core-sw-01' }],
      manualClose: false,
      triggerDescription: '',
      triggerUrl: null,
    },
    eventid: '48201',
    severity: 2,
    sevKey: 'warning',
    label: 'Warning',
    host: null,
    hostid: 'h1',
    hostName: 'core-sw-01',
    boardId: 'core',
    boardName: 'Core network',
    age: '1h',
    time: '08:41',
    state: 'unacked',
    stateText: 'Unacked',
    active: true,
    counted: true,
    linked: true,
    assignee: null,
    messages: [],
    ackedBy: null,
    suppressedUntil: undefined,
    suppressLabel: null,
    canClose: false,
    severityChanged: false,
  };
}

function mkDerived(views: ProblemView[]): Derived {
  return {
    now: NOW,
    hostViews: [],
    hostsById: new Map(),
    boards: [],
    boardsById: new Map(),
    onAir: [],
    infra: [],
    problems: views,
    problemsById: new Map(views.map((v) => [v.eventid, v])),
    active: views,
    acked: [],
    counted: views,
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: 1,
    healthy: 0,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 1,
    worstActive: 2,
    timeline: [],
    lastResolvedTime: null,
  };
}

describe('SeveritySheet', () => {
  const changeSeverity = vi.fn(async () => {});
  const closeSheet = vi.fn();

  beforeEach(() => {
    changeSeverity.mockClear();
    closeSheet.mockReset();
    h.derived = mkDerived([mkView()]);
    useStore.setState({ changeSeverity, closeSheet });
  });
  afterEach(cleanup);

  it('lists the five severities with the current one marked and the note', () => {
    render(<SeveritySheet eventid="48201" />);
    expect(screen.getByText('Change severity')).toBeTruthy();
    expect(screen.getByText('core-sw-01 · currently Warning')).toBeTruthy();
    const rows = screen.getAllByRole('button');
    expect(rows.map((b) => b.textContent)).toEqual([
      'Disaster',
      'High',
      'Average',
      'WarningCurrent',
      'Information',
    ]);
    expect(
      screen.getByText('Changes the severity of this event only — the trigger keeps its own.'),
    ).toBeTruthy();
  });

  it('writes the Zabbix severity number and closes the sheet', () => {
    render(<SeveritySheet eventid="48201" />);
    fireEvent.click(screen.getByText('High'));
    expect(changeSeverity).toHaveBeenCalledWith('48201', 4);
    fireEvent.click(screen.getByText('Information'));
    expect(changeSeverity).toHaveBeenCalledWith('48201', 1);
    expect(closeSheet).toHaveBeenCalledTimes(2);
  });

  it('falls back to the event id when the problem is unknown', () => {
    render(<SeveritySheet eventid="7" />);
    expect(screen.getByText('#7 · currently —')).toBeTruthy();
    expect(screen.queryByText('Current')).toBeNull();
  });
});
