// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Derived, ProblemView } from '@/model/types';
import { useStore } from '@/store';
import SuppressSheet, { suppressOptions } from './SuppressSheet';

const NOW = 1_700_000_000;
const TOMORROW_8 = NOW + 50_000;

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
    tomorrowAt: () => TOMORROW_8,
    untilHint: (until: number | null) =>
      until === null
        ? 'until unsuppressed'
        : until === TOMORROW_8
          ? 'Sat 08:00'
          : `→ +${until - NOW}s`,
  };
});

function mkView(eventid: string, hostName: string): ProblemView {
  return {
    problem: {
      eventid,
      triggerid: 't1',
      name: 'On battery',
      severity: 4,
      clock: NOW - 240,
      acknowledged: false,
      suppressed: false,
      suppressions: [],
      opdata: '',
      tags: [],
      acknowledges: [],
      hosts: [{ hostid: 'h1', host: hostName, name: hostName }],
      manualClose: false,
      triggerDescription: '',
      triggerUrl: null,
    },
    eventid,
    severity: 4,
    sevKey: 'high',
    label: 'High',
    host: null,
    hostid: 'h1',
    hostName,
    boardId: 'studio',
    boardName: 'Studio A',
    age: '4m',
    time: '09:37',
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
    worstActive: 4,
    timeline: [],
    lastResolvedTime: null,
  };
}

describe('SuppressSheet', () => {
  const suppress = vi.fn(async () => {});
  const closeSheet = vi.fn();

  beforeEach(() => {
    suppress.mockClear();
    closeSheet.mockReset();
    h.derived = mkDerived([mkView('48219', 'ups-studio-a')]);
    useStore.setState({ suppress, closeSheet });
  });
  afterEach(cleanup);

  it('shows the title, host sub-line and five options with hints', () => {
    render(<SuppressSheet eventid="48219" />);
    expect(screen.getByText('Suppress problem')).toBeTruthy();
    expect(screen.getByText('ups-studio-a · re-notifies when the suppression ends')).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      '30 minutes→ +1800s',
      '1 hour→ +3600s',
      '4 hours→ +14400s',
      'Until 08:00 tomorrowSat 08:00',
      'Indefinitelyuntil unsuppressed',
    ]);
  });

  it('"Indefinitely" suppresses with a null end and closes the sheet', () => {
    render(<SuppressSheet eventid="48219" />);
    fireEvent.click(screen.getByText('Indefinitely'));
    expect(suppress).toHaveBeenCalledWith('48219', null, 'Indefinitely');
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it('timed options pass the computed end and label', () => {
    render(<SuppressSheet eventid="48219" />);
    fireEvent.click(screen.getByText('1 hour'));
    expect(suppress).toHaveBeenCalledWith('48219', NOW + 3600, '1 hour');
    fireEvent.click(screen.getByText('Until 08:00 tomorrow'));
    expect(suppress).toHaveBeenCalledWith('48219', TOMORROW_8, 'Until 08:00 tomorrow');
  });

  it('falls back to the event id when the problem is not in the roll-up', () => {
    render(<SuppressSheet eventid="999" />);
    expect(screen.getByText('#999 · re-notifies when the suppression ends')).toBeTruthy();
  });
});

describe('suppressOptions', () => {
  it('builds the five options in order', () => {
    const o = suppressOptions(NOW);
    expect(o.map((x) => x.label)).toEqual([
      '30 minutes',
      '1 hour',
      '4 hours',
      'Until 08:00 tomorrow',
      'Indefinitely',
    ]);
    expect(o.map((x) => x.until)).toEqual([NOW + 1800, NOW + 3600, NOW + 14400, TOMORROW_8, null]);
    expect(o[4]?.hint).toBe('until unsuppressed');
  });
});
