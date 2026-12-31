// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Problem, Severity } from '@allclear/zabbix-client';
import type { Derived, ProblemView, SeverityKey, TimelineEntry } from '@/model/types';
import { severityKey, severityLabel } from '@/model/severity';
import { useStore } from '@/store';
import type { Filter } from '@/store/types';
import ProblemsScreen, {
  groupBySeverity,
  timelineColor,
  timelineGlow,
  todayLabel,
} from './ProblemsScreen';

const NOW = 1_700_000_000;

const h = vi.hoisted(() => ({ derived: null as unknown as Derived }));

vi.mock('@/store/hooks', () => ({
  useDerived: () => h.derived,
  useBackLabel: () => 'Problems',
  useTopEntry: () => null,
  TAB_LABEL: { status: 'Status', problems: 'Problems', hosts: 'Hosts', settings: 'Settings' },
}));

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

function mkProblem(
  eventid: string,
  name: string,
  severity: Severity,
  o: { host?: string; board?: string; acked?: boolean } = {},
): ProblemView {
  const hostName = o.host ?? 'kxyz-tx-01';
  const acknowledged = o.acked ?? false;
  const problem: Problem = {
    eventid,
    triggerid: `t${eventid}`,
    name,
    severity,
    clock: NOW - 600,
    acknowledged,
    suppressed: false,
    suppressions: [],
    opdata: '',
    tags: [],
    acknowledges: [],
    hosts: [{ hostid: `h-${hostName}`, host: hostName, name: hostName }],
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
    host: null,
    hostid: `h-${hostName}`,
    hostName,
    boardId: 'kxyz',
    boardName: o.board ?? 'KXYZ',
    age: '10m',
    time: '09:31',
    state: acknowledged ? 'acked' : 'unacked',
    stateText: acknowledged ? 'Acked · Ben O.' : 'Unacked',
    active: !acknowledged,
    counted: true,
    linked: true,
    assignee: null,
    messages: [],
    ackedBy: acknowledged ? 'Ben Ortiz' : null,
    suppressedUntil: undefined,
    suppressLabel: null,
    canClose: false,
    severityChanged: false,
  };
}

function mkDerived(problems: ProblemView[], timeline: TimelineEntry[] = []): Derived {
  const active = problems.filter((p) => p.active);
  return {
    now: NOW,
    hostViews: [],
    hostsById: new Map(),
    boards: [],
    boardsById: new Map(),
    onAir: [],
    infra: [],
    problems,
    problemsById: new Map(problems.map((p) => [p.eventid, p])),
    active,
    acked: problems.filter((p) => !p.active),
    counted: problems,
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '2 systems degraded', tone: 'degraded', sub: '' },
    sevCounts: [],
    total: 12,
    healthy: 10,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 4,
    worstActive: active[0]?.severity ?? null,
    timeline,
    lastResolvedTime: '07:55',
  };
}

const disaster = mkProblem('1', 'Forward power 0 W', 5);
const warningA = mkProblem('2', 'CPU above 85% for 10 min', 2, {
  host: 'core-sw-01',
  board: 'Core network',
});
const warningB = mkProblem('3', 'Certificate expires in 12 days', 2, {
  host: 'web-01',
  board: 'Web',
});
const ackedAvg = mkProblem('4', 'Volume at 91% used', 3, {
  host: 'nas-01',
  board: 'Storage',
  acked: true,
});

// Same severity as the two warnings above, but already acknowledged - the case
// that decides whether the list length matches the count that was tapped.
const ackedWarning = mkProblem('5', 'Disk queue length high', 2, {
  host: 'nas-02',
  board: 'Storage',
  acked: true,
});

const timeline: TimelineEntry[] = [
  {
    id: 'e1',
    eventid: '1',
    clock: NOW - 600,
    time: '09:31',
    title: 'Forward power 0 W',
    hostName: 'kxyz-tx-01',
    kind: 'Disaster',
    severity: 5,
    tone: 'severity',
  },
  {
    id: 'e2',
    eventid: '9',
    clock: NOW - 3000,
    time: '08:51',
    title: 'Link flapping',
    hostName: 'core-sw-01',
    kind: 'Resolved',
    severity: null,
    tone: 'ok',
  },
  {
    id: 'e3',
    eventid: '4',
    clock: NOW - 4000,
    time: '08:35',
    title: 'Volume at 91% used',
    hostName: 'nas-01',
    kind: 'Acknowledged',
    severity: 3,
    tone: 'accent',
  },
];

// ───────────────────────────── tests ─────────────────────────────

describe('ProblemsScreen', () => {
  const setFilter = vi.fn();
  const openProblem = vi.fn();
  const acknowledge = vi.fn(async () => {});
  const unacknowledge = vi.fn(async () => {});
  const clearSeverity = vi.fn();

  const setUiFilter = (filter: Filter) =>
    useStore.setState({ ui: { ...useStore.getState().ui, filter } });
  const setUiSeverity = (severity: SeverityKey | null) =>
    useStore.setState({ ui: { ...useStore.getState().ui, severity } });

  beforeEach(() => {
    h.derived = mkDerived([disaster, ackedAvg, warningA, warningB], timeline);
    setFilter.mockReset();
    openProblem.mockReset();
    acknowledge.mockClear();
    unacknowledge.mockClear();
    setUiFilter('active');
    setUiSeverity(null);
    clearSeverity.mockReset();
    useStore.setState({ setFilter, openProblem, acknowledge, unacknowledge, clearSeverity });
  });
  afterEach(cleanup);

  it('shows the title, the coloured roll-up line and the three segments with counts', () => {
    render(<ProblemsScreen />);
    expect(screen.getByRole('heading', { name: 'Problems' })).toBeTruthy();
    const sub = screen.getByText('2 systems degraded · 10/12 healthy');
    expect(sub.style.color).toBe('var(--sev-average)');
    expect(screen.getByRole('button', { name: 'Active · 3' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: 'Acked · 1' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByRole('button', { name: 'Timeline' })).toBeTruthy();
  });

  it('switches the filter through the store when a segment is tapped', () => {
    render(<ProblemsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Acked · 1' }));
    expect(setFilter).toHaveBeenCalledWith('acked');
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    expect(setFilter).toHaveBeenCalledWith('timeline');
  });

  it('groups active problems by severity, Disaster first, with counts', () => {
    render(<ProblemsScreen />);
    const groups = screen.getAllByRole('region');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Disaster', 'Warning']);
    expect(within(groups[1]!).getByText('2')).toBeTruthy();
    expect(within(groups[1]!).getByText('CPU above 85% for 10 min')).toBeTruthy();
    expect(within(groups[1]!).getByText('Web · web-01')).toBeTruthy();
    // the acknowledged problem is not in the active list
    expect(screen.queryByText('Volume at 91% used')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Forward power 0 W' }));
    expect(openProblem).toHaveBeenCalledWith('1');
  });

  it('quick-ack acknowledges from the active list', () => {
    render(<ProblemsScreen />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Acknowledge' })[0]!);
    expect(acknowledge).toHaveBeenCalledWith('1');
    expect(openProblem).not.toHaveBeenCalled();
  });

  it('shows the empty state when nothing is active', () => {
    h.derived = mkDerived([ackedAvg]);
    render(<ProblemsScreen />);
    expect(
      screen.getByText('Every problem is acknowledged, suppressed or in maintenance.'),
    ).toBeTruthy();
  });

  it('lists acknowledged problems without a quick-ack button, or says nothing is acknowledged', () => {
    setUiFilter('acked');
    render(<ProblemsScreen />);
    expect(screen.getByText('Volume at 91% used')).toBeTruthy();
    expect(screen.getByText('Acked · Ben O.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
    cleanup();
    h.derived = mkDerived([disaster]);
    render(<ProblemsScreen />);
    expect(screen.getByText('Nothing acknowledged or suppressed.')).toBeTruthy();
  });

  it('renders the timeline rail with today’s date, coloured kinds and a quiet-day empty state', () => {
    setUiFilter('timeline');
    render(<ProblemsScreen />);
    expect(screen.getByText(`Today · ${todayLabel(NOW)}`)).toBeTruthy();
    expect(screen.getByText('Link flapping')).toBeTruthy();
    expect(screen.getByText('Resolved').style.color).toBe('var(--ok)');
    expect(screen.getByText('Disaster').style.color).toBe('var(--sev-disaster)');
    expect(screen.getByText('Acknowledged').style.color).toBe('var(--color-accent)');
    cleanup();
    h.derived = mkDerived([disaster], []);
    render(<ProblemsScreen />);
    expect(screen.getByText('Quiet day · 0 events')).toBeTruthy();
  });
});

describe('helpers', () => {
  it('groupBySeverity keeps display order and drops empty groups', () => {
    const groups = groupBySeverity([warningA, disaster, warningB]);
    expect(groups.map((g) => g.key)).toEqual(['disaster', 'warning']);
    expect(groups[1]?.items.map((p) => p.eventid)).toEqual(['2', '3']);
    expect(groups[0]?.color).toBe('var(--sev-disaster)');
    expect(groupBySeverity([])).toEqual([]);
  });

  it('timelineColor / timelineGlow follow the tone', () => {
    expect(timelineColor({ tone: 'severity', severity: 4 })).toBe('var(--sev-high)');
    expect(timelineColor({ tone: 'severity', severity: null })).toBe('var(--color-neutral-500)');
    expect(timelineColor({ tone: 'ok', severity: null })).toBe('var(--ok)');
    expect(timelineColor({ tone: 'accent', severity: 3 })).toBe('var(--color-accent)');
    expect(timelineColor({ tone: 'neutral', severity: 3 })).toBe('var(--color-neutral-500)');
    expect(timelineGlow({ tone: 'severity', severity: 5 })).toBe(true);
    expect(timelineGlow({ tone: 'severity', severity: 3 })).toBe(false);
    expect(timelineGlow({ tone: 'accent', severity: 5 })).toBe(false);
  });

  it('todayLabel formats "Weekday, Mon D" in local time', () => {
    const local = new Date(2026, 8, 4, 12, 0, 0); // 4 Sep 2026 is a Friday
    expect(todayLabel(Math.floor(local.getTime() / 1000))).toBe('Fri, Sep 4');
  });
});
/**
 * Tapping a severity count on Status lands here. The count includes
 * acknowledged problems, so the list has to as well, or the number that led
 * you here is larger than what you are looking at.
 */
describe('ProblemsScreen narrowed to one severity', () => {
  const setFilter = vi.fn();
  const openProblem = vi.fn();
  const acknowledge = vi.fn(async () => {});
  const unacknowledge = vi.fn(async () => {});
  const clearSeverity = vi.fn();

  beforeEach(() => {
    h.derived = mkDerived([disaster, ackedAvg, warningA, warningB, ackedWarning], timeline);
    for (const f of [setFilter, openProblem, clearSeverity]) f.mockReset();
    useStore.setState({
      setFilter,
      openProblem,
      acknowledge,
      unacknowledge,
      clearSeverity,
      ui: { ...useStore.getState().ui, filter: 'active', severity: 'warning' },
    });
  });
  afterEach(cleanup);

  it('shows acknowledged problems too, so the list matches the count tapped', () => {
    render(<ProblemsScreen />);

    // Two unacked warnings and one acked: the Status count said 3.
    expect(screen.getByText('CPU above 85% for 10 min')).toBeTruthy();
    expect(screen.getByText('Certificate expires in 12 days')).toBeTruthy();
    expect(screen.getByText('Disk queue length high')).toBeTruthy();

    const unacked = screen.getByRole('region', { name: 'Unacknowledged' });
    expect(within(unacked).getByText('2')).toBeTruthy();
    const acked = screen.getByRole('region', { name: 'Acknowledged' });
    expect(within(acked).getByText('1')).toBeTruthy();
  });

  it('keeps the acknowledged ones in their own section rather than mixed in', () => {
    render(<ProblemsScreen />);

    const unacked = screen.getByRole('region', { name: 'Unacknowledged' });
    expect(within(unacked).queryByText('Disk queue length high')).toBeNull();
    const acked = screen.getByRole('region', { name: 'Acknowledged' });
    expect(within(acked).getByText('Disk queue length high')).toBeTruthy();
  });

  it('leaves out other severities entirely', () => {
    render(<ProblemsScreen />);

    expect(screen.queryByText('Forward power 0 W')).toBeNull();
    expect(screen.queryByText('Volume at 91% used')).toBeNull();
  });

  it('replaces the Active/Acked control, which would otherwise fight the narrowing', () => {
    render(<ProblemsScreen />);

    expect(screen.queryByRole('radiogroup', { name: 'Problem filter' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy();
  });

  it('Show all drops the narrowing', () => {
    render(<ProblemsScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));

    expect(clearSeverity).toHaveBeenCalledTimes(1);
  });

  it('drops the section headings when everything is on one side of the split', () => {
    // Only the acked Average problem at this severity: "ACKNOWLEDGED" would be
    // labelling a distinction that is not being made, and the row says it.
    useStore.setState({ ui: { ...useStore.getState().ui, severity: 'average' } });
    render(<ProblemsScreen />);

    expect(screen.getByText('Volume at 91% used')).toBeTruthy();
    // The headings are uppercased by CSS, so the DOM carries the real casing.
    expect(screen.queryByText('Acknowledged')).toBeNull();
    expect(screen.queryByText('Unacknowledged')).toBeNull();
  });

  it('keeps the headings when both sides have problems', () => {
    render(<ProblemsScreen />);

    expect(screen.getByText('Unacknowledged')).toBeTruthy();
    expect(screen.getByText('Acknowledged')).toBeTruthy();
  });

  it('says so plainly when the last problem at that severity resolved', () => {
    h.derived = mkDerived([disaster, ackedAvg], timeline);
    render(<ProblemsScreen />);

    expect(screen.getByText(/Nothing at this severity/)).toBeTruthy();
  });
});
