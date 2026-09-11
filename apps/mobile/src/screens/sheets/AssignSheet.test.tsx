// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { User } from '@allclear/zabbix-client';
import type { Derived, ProblemView } from '@/model/types';
import { useStore } from '@/store';
import AssignSheet from './AssignSheet';

const NOW = 1_700_000_000;

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Problems',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    initials: (name: string) =>
      name
        .split(/\s+/)
        .map((w) => w.charAt(0))
        .join('')
        .toUpperCase(),
  };
});

const users: User[] = [
  { userid: '1', username: 'ada', name: 'Ada', surname: 'Dawson', displayName: 'Ada Dawson' },
  { userid: '2', username: 'ben', name: 'Ben', surname: 'Ortiz', displayName: 'Ben Ortiz' },
  { userid: '3', username: 'chidi', name: 'Chidi', surname: 'Okoro', displayName: 'Chidi Okoro' },
];

function mkView(assignee: ProblemView['assignee']): ProblemView {
  return {
    problem: {
      eventid: '48207',
      triggerid: 't1',
      name: 'Volume at 91% used',
      severity: 3,
      clock: NOW - 2000,
      acknowledged: true,
      suppressed: false,
      suppressions: [],
      opdata: '',
      tags: [],
      acknowledges: [],
      hosts: [{ hostid: 'h1', host: 'nas-01', name: 'nas-01' }],
      manualClose: false,
      triggerDescription: '',
      triggerUrl: null,
    },
    eventid: '48207',
    severity: 3,
    sevKey: 'average',
    label: 'Average',
    host: null,
    hostid: 'h1',
    hostName: 'nas-01',
    boardId: 'storage',
    boardName: 'Storage',
    age: '38m',
    time: '09:03',
    state: 'acked',
    stateText: assignee ? `→ ${assignee.displayName.split(' ')[0]}` : 'Acked · Ada D.',
    active: false,
    counted: true,
    linked: true,
    assignee,
    messages: [],
    ackedBy: 'Ada Dawson',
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
    active: [],
    acked: views,
    counted: views,
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: 1,
    healthy: 1,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 1,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

describe('AssignSheet', () => {
  const assign = vi.fn(async () => {});
  const closeSheet = vi.fn();

  beforeEach(() => {
    assign.mockClear();
    closeSheet.mockReset();
    h.derived = mkDerived([mkView(null)]);
    useStore.setState({ users, assign, closeSheet });
  });
  afterEach(cleanup);

  it('lists Zabbix users with initials, name and username', () => {
    render(<AssignSheet eventid="48207" />);
    expect(screen.getByText('Assign to')).toBeTruthy();
    expect(screen.getByText('Zabbix users · stored as an acknowledgement message')).toBeTruthy();
    expect(screen.getByText('Ada Dawson')).toBeTruthy();
    expect(screen.getByText('ada')).toBeTruthy();
    expect(screen.getByText('BO')).toBeTruthy();
    expect(screen.queryByText('Assigned')).toBeNull();
  });

  it('marks the current assignee and assigns on tap', () => {
    h.derived = mkDerived([
      mkView({ username: 'ben', displayName: 'Ben Ortiz', clock: NOW - 60, byUserid: '1' }),
    ]);
    render(<AssignSheet eventid="48207" />);
    const marks = screen.getAllByText('Assigned');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.closest('button')?.textContent).toContain('Ben Ortiz');
    fireEvent.click(screen.getByText('Chidi Okoro'));
    expect(assign).toHaveBeenCalledWith('48207', users[2]);
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it('shows an empty state when the user list is empty', () => {
    useStore.setState({ users: [] });
    render(<AssignSheet eventid="48207" />);
    expect(screen.getByText('No Zabbix users to choose from yet.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
