// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Acknowledge } from '@allclear/zabbix-client';
import { ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type { Derived, ProblemView } from '@/model/types';
import { useStore } from '@/store';
import MessageSheet, { MESSAGE_PLACEHOLDER, messageHint } from './MessageSheet';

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
  return { ...actual, clockHM: (clock: number) => `T${clock - NOW}` };
});

function mkMsg(id: string, displayName: string, message: string, clock: number): Acknowledge {
  return {
    id,
    userid: id,
    username: displayName.toLowerCase().split(' ')[0] ?? null,
    displayName,
    clock,
    message,
    action: ZBX_ACK_ACTION.MESSAGE,
    oldSeverity: null,
    newSeverity: null,
    suppressUntil: null,
  };
}

function mkView(messages: Acknowledge[]): ProblemView {
  return {
    problem: {
      eventid: '48207',
      triggerid: 't1',
      name: 'Volume at 91% used',
      severity: 3,
      clock: NOW - 2000,
      acknowledged: messages.length > 0,
      suppressed: false,
      suppressions: [],
      opdata: '',
      tags: [],
      acknowledges: messages,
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
    state: 'unacked',
    stateText: 'Unacked',
    active: true,
    counted: true,
    linked: true,
    assignee: null,
    messages,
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
    worstActive: 3,
    timeline: [],
    lastResolvedTime: null,
  };
}

describe('MessageSheet', () => {
  const addMessage = vi.fn(async () => {});
  const setMessageDraft = vi.fn();
  const closeSheet = vi.fn();

  const setDraft = (messageDraft: string) =>
    useStore.setState({ ui: { ...useStore.getState().ui, messageDraft } });

  beforeEach(() => {
    addMessage.mockClear();
    setMessageDraft.mockReset();
    closeSheet.mockReset();
    h.derived = mkDerived([mkView([])]);
    setDraft('');
    useStore.setState({ addMessage, setMessageDraft, closeSheet });
  });
  afterEach(cleanup);

  it('with no messages: "Add a message", the empty line, a disabled Save and the placeholder', () => {
    render(<MessageSheet eventid="48207" />);
    expect(screen.getByText('Add a message')).toBeTruthy();
    expect(screen.getByText('nas-01 · stored as acknowledgement messages in Zabbix')).toBeTruthy();
    expect(screen.getByText('No messages on this problem yet.')).toBeTruthy();
    expect(screen.getByPlaceholderText(MESSAGE_PLACEHOLDER)).toBeTruthy();
    expect(screen.getByText('Visible in Zabbix under the event')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Save message' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it('lists existing messages with author and time under "Messages · N"', () => {
    h.derived = mkDerived([
      mkView([
        mkMsg('m1', 'Ada Dawson', 'Clearing old restore points.', NOW - 1800),
        mkMsg('m2', 'Ben Ortiz', 'Will re-check before the night jobs.', NOW - 600),
      ]),
    ]);
    render(<MessageSheet eventid="48207" />);
    expect(screen.getByText('Messages · 2')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Ada Dawson · T-1800')).toBeTruthy();
    expect(screen.getByText('Clearing old restore points.')).toBeTruthy();
    expect(screen.getByText('Ben Ortiz · T-600')).toBeTruthy();
  });

  it('typing updates the draft; Save writes the trimmed text, clears the draft and closes', () => {
    render(<MessageSheet eventid="48207" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Swapped the PSU' },
    });
    expect(setMessageDraft).toHaveBeenCalledWith('Swapped the PSU');
    cleanup();
    setDraft('  Swapped the PSU  ');
    render(<MessageSheet eventid="48207" />);
    expect(screen.getByText('15 characters')).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save message' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(addMessage).toHaveBeenCalledWith('48207', 'Swapped the PSU');
    expect(setMessageDraft).toHaveBeenCalledWith('');
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });
});

describe('messageHint', () => {
  it('shows where the message goes until something is typed', () => {
    expect(messageHint('')).toBe('Visible in Zabbix under the event');
    expect(messageHint('   ')).toBe('Visible in Zabbix under the event');
    expect(messageHint('a')).toBe('1 character');
    expect(messageHint(' hello ')).toBe('5 characters');
  });
});
