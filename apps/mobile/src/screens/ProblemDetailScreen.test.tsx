// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Acknowledge, Problem, Session, Severity } from '@allclear/zabbix-client';
import { ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type { Derived, HostView, ProblemView } from '@/model/types';
import { severityKey, severityLabel } from '@/model/severity';
import { useStore } from '@/store';
import ProblemDetailScreen, {
  buildHistory,
  firstName,
  parseAssignMessage,
  problemDescription,
  statusLine,
  tagsLine,
} from './ProblemDetailScreen';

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
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    ...actual,
    clockHM: (clock: number) => {
      const d = new Date(clock * 1000);
      return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    },
    untilHint: (until: number | null) =>
      until === null ? 'until unsuppressed' : `→ +${until - NOW}s`,
  };
});

// ───────────────────────────── fixtures (invented sample data) ─────────────────────────────

function mkAck(id: string, action: number, o: Partial<Acknowledge> = {}): Acknowledge {
  return {
    id,
    userid: 'u1',
    username: 'ada',
    displayName: 'Ada Dawson',
    clock: NOW - 300,
    message: '',
    action,
    oldSeverity: null,
    newSeverity: null,
    suppressUntil: null,
    ...o,
  };
}

function mkHost(inMaintenance = false): HostView {
  return {
    host: {
      hostid: 'h1',
      host: 'kxyz-tx-01',
      name: 'kxyz-tx-01',
      enabled: true,
      inMaintenance,
      maintenanceid: inMaintenance ? 'm1' : null,
      maintenanceFrom: inMaintenance ? NOW - 100 : null,
      groups: [{ groupid: 'g1', name: 'KXYZ' }],
      templates: ['ICMP Ping'],
      interfaces: [],
    },
    hostid: 'h1',
    name: 'kxyz-tx-01',
    kind: 'Transmitter',
    boardId: 'kxyz',
    boardName: 'KXYZ',
    byPattern: false,
    problems: [],
    counted: [],
    worst: 5,
    status: 'Down',
    ok: false,
    inMaintenance,
    maintenanceTill: null,
    maintenanceLabel: null,
    primaryTemplate: 'ICMP Ping',
    address: '192.0.2.10',
    iface: 'SNMP',
  };
}

function mkView(
  o: Omit<Partial<ProblemView>, 'problem'> & { problem?: Partial<Problem> } = {},
): ProblemView {
  const host = o.host === undefined ? mkHost() : o.host;
  const severity: Severity = o.severity ?? 5;
  const problem: Problem = {
    eventid: '48213',
    triggerid: '9001',
    name: 'Forward power 0 W',
    severity,
    clock: NOW - 720,
    acknowledged: false,
    suppressed: false,
    suppressions: [],
    opdata: '0 W',
    tags: [
      { tag: 'scope', value: 'availability' },
      { tag: 'site', value: 'KXYZ' },
    ],
    acknowledges: [],
    hosts: [{ hostid: 'h1', host: 'kxyz-tx-01', name: 'kxyz-tx-01' }],
    manualClose: false,
    triggerDescription: 'RF output below threshold for 2 minutes.',
    triggerUrl: null,
    ...o.problem,
  };
  const { problem: _p, ...rest } = o;
  return {
    problem,
    eventid: problem.eventid,
    severity,
    sevKey: severityKey(severity),
    label: severityLabel(severity),
    host,
    hostid: host ? host.hostid : null,
    hostName: host ? host.name : 'Unknown host',
    boardId: host ? host.boardId : null,
    boardName: host ? host.boardName : 'Unassigned hosts',
    age: '12m',
    time: '09:29',
    state: 'unacked',
    stateText: 'Unacked',
    active: true,
    counted: true,
    linked: host !== null,
    assignee: null,
    messages: [],
    ackedBy: null,
    suppressedUntil: undefined,
    suppressLabel: null,
    canClose: false,
    severityChanged: false,
    ...rest,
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
    active: views.filter((v) => v.active),
    acked: views.filter((v) => !v.active),
    counted: views,
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: '', tone: 'ok', sub: '' },
    sevCounts: [],
    total: 1,
    healthy: 0,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 1,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };
}

function mkSession(apiVersion: string): Session {
  return {
    server: 'https://zabbix.example.com',
    sessionid: 's1',
    userid: 'u1',
    username: 'ada',
    name: 'Ada',
    surname: 'Dawson',
    displayName: 'Ada Dawson',
    roleid: 'r1',
    type: 2,
    apiVersion,
  };
}

// ───────────────────────────── tests ─────────────────────────────

describe('ProblemDetailScreen', () => {
  const pop = vi.fn();
  const openHost = vi.fn();
  const openSheet = vi.fn();
  const acknowledge = vi.fn(async () => {});
  const unacknowledge = vi.fn(async () => {});
  const unsuppress = vi.fn(async () => {});
  const closeProblem = vi.fn(async () => {});
  const openInZabbix = vi.fn(async () => {});

  beforeEach(() => {
    h.derived = mkDerived([mkView()]);
    for (const f of [pop, openHost, openSheet]) f.mockReset();
    for (const f of [acknowledge, unacknowledge, unsuppress, closeProblem, openInZabbix])
      f.mockClear();
    useStore.setState({
      pop,
      openHost,
      openSheet,
      acknowledge,
      unacknowledge,
      unsuppress,
      closeProblem,
      openInZabbix,
      problemLink: (eventid: string) =>
        `https://zabbix.example.com/tr_events.php?eventid=${eventid}`,
      session: mkSession('7.0.3'),
      // Reset the resolved-problem sources too: a test that seeds today's
      // timeline would otherwise leak a resolved event into the next one.
      events: [],
      resolvedLookup: null,
    });
  });
  afterEach(cleanup);

  it('renders the header, severity, status line, title, host link, description and facts', () => {
    render(<ProblemDetailScreen eventid="48213" />);
    expect(screen.getByText('#48213 · Zabbix')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Forward power 0 W' })).toBeTruthy();
    expect(screen.getByText('Disaster')).toBeTruthy();
    const status = screen.getByText('Unacknowledged · on-call paged');
    expect(status.style.color).toBe('var(--sev-disaster)');
    // the trigger description appears as the description and again on the history rail
    expect(screen.getAllByText('RF output below threshold for 2 minutes.').length).toBeGreaterThan(
      0,
    );
    fireEvent.click(screen.getByRole('button', { name: /KXYZ · kxyz-tx-01/ }));
    expect(openHost).toHaveBeenCalledWith('h1');
    expect(screen.getByText('09:29 · 12m ago')).toBeTruthy();
    // the Trigger fact card shows the trigger description, not the raw id
    expect(screen.queryByText('#9001')).toBeNull();
    expect(screen.getByText('KXYZ · Transmitter')).toBeTruthy();
    expect(screen.getByText('Nobody yet')).toBeTruthy();
    expect(screen.getByText('#48213')).toBeTruthy();
    expect(screen.getByText('0 W')).toBeTruthy();
    expect(screen.getByText('scope: availability · site: KXYZ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Problems' }));
    expect(pop).toHaveBeenCalledTimes(1);
  });

  it('shows Close problem only when the trigger allows manual close', () => {
    render(<ProblemDetailScreen eventid="48213" />);
    expect(screen.queryByRole('button', { name: 'Close problem' })).toBeNull();
    cleanup();
    h.derived = mkDerived([mkView({ canClose: true })]);
    render(<ProblemDetailScreen eventid="48213" />);
    fireEvent.click(screen.getByRole('button', { name: 'Close problem' }));
    expect(closeProblem).toHaveBeenCalledWith('48213');
    expect(pop).toHaveBeenCalledTimes(1);
  });

  it('Open in Zabbix uses the store deep link', () => {
    render(<ProblemDetailScreen eventid="48213" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Zabbix' }));
    expect(openInZabbix).toHaveBeenCalledWith(
      'https://zabbix.example.com/tr_events.php?eventid=48213',
    );
  });

  /**
   * The regression build 35 shipped. A resolved problem reaches this screen by
   * two routes - today's timeline, already in memory, and the on-demand
   * lookup - and the link has to work on both. Build 35 built it from
   * `resolvedLookup` alone, so a problem that resolved today, which never
   * triggers a fetch, kept a dead button.
   */
  it('Open in Zabbix works for a problem resolved today, with no lookup fetched', () => {
    const eventLink = vi.fn(
      (eventid: string, triggerid: string | null) =>
        `https://zabbix.example.com/tr_events.php?triggerid=${triggerid}&eventid=${eventid}`,
    );
    // No OPEN problem with this id: problem.get has already dropped it.
    h.derived = mkDerived([]);
    useStore.setState({
      // No lookupResolved override: finding the event in today's timeline is
      // exactly what stops the fetch from being needed, so the real one must
      // stay in place for that to mean anything.
      eventLink,
      resolvedLookup: null,
      events: [
        {
          eventid: '48213',
          clock: NOW - 3600,
          kind: 'problem',
          severity: 5,
          name: 'Forward power 0 W',
          hosts: [{ hostid: 'h1', host: 'kxyz-tx-01', name: 'KXYZ' }],
          acknowledges: [],
          problemEventid: null,
          triggerid: '9001',
        },
        {
          eventid: '48214',
          clock: NOW - 60,
          kind: 'recovery',
          severity: 5,
          name: 'Forward power 0 W',
          hosts: [{ hostid: 'h1', host: 'kxyz-tx-01', name: 'KXYZ' }],
          acknowledges: [],
          problemEventid: '48213',
          triggerid: '9001',
        },
      ],
    });

    render(<ProblemDetailScreen eventid="48213" />);

    const button = screen.getByRole('button', { name: 'Open in Zabbix' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(eventLink).toHaveBeenCalledWith('48213', '9001');
    expect(openInZabbix).toHaveBeenCalledWith(
      'https://zabbix.example.com/tr_events.php?triggerid=9001&eventid=48213',
    );
  });

  it('acknowledge toggles and the other actions open their sheets', () => {
    render(<ProblemDetailScreen eventid="48213" />);
    const ack = screen.getByRole('button', { name: 'Acknowledge' });
    expect(ack.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(ack);
    expect(acknowledge).toHaveBeenCalledWith('48213');
    fireEvent.click(screen.getByRole('button', { name: 'Suppress' }));
    expect(openSheet).toHaveBeenCalledWith({ type: 'suppress', eventid: '48213' });
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(openSheet).toHaveBeenCalledWith({ type: 'assign', eventid: '48213' });
    fireEvent.click(screen.getByRole('button', { name: 'Message' }));
    expect(openSheet).toHaveBeenCalledWith({ type: 'message', eventid: '48213' });
    fireEvent.click(screen.getByRole('button', { name: 'Severity' }));
    expect(openSheet).toHaveBeenCalledWith({ type: 'severity', eventid: '48213' });
  });

  it('reflects applied actions: Acked, Suppressed (unsuppresses on tap), assignee first name, message count', () => {
    const ackRecord = mkAck('a1', ZBX_ACK_ACTION.ACKNOWLEDGE, {
      displayName: 'Ben Ortiz',
      username: 'ben',
    });
    const msg = mkAck('a2', ZBX_ACK_ACTION.MESSAGE, {
      message: 'Checking the exciter.',
      clock: NOW - 200,
    });
    h.derived = mkDerived([
      mkView({
        problem: { acknowledged: true, suppressed: true, acknowledges: [ackRecord, msg] },
        state: 'suppressed',
        active: false,
        ackedBy: 'Ben Ortiz',
        suppressedUntil: NOW + 3600,
        suppressLabel: '1 hour',
        assignee: {
          username: 'chidi',
          displayName: 'Chidi Okoro',
          clock: NOW - 100,
          byUserid: 'u1',
        },
        messages: [msg],
        severityChanged: true,
      }),
    ]);
    render(<ProblemDetailScreen eventid="48213" />);
    const status = screen.getByText('Suppressed · 1 hour');
    expect(status.style.color).toBe('var(--color-neutral-500)');
    expect(screen.getByRole('button', { name: 'Acked' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Acked' }));
    expect(unacknowledge).toHaveBeenCalledWith('48213');
    const sup = screen.getByRole('button', { name: 'Suppressed' });
    expect(sup.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(sup);
    expect(unsuppress).toHaveBeenCalledWith('48213');
    expect(openSheet).not.toHaveBeenCalledWith({ type: 'suppress', eventid: '48213' });
    expect(screen.getByRole('button', { name: 'Chidi' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Messages · 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Severity' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByText('Chidi Okoro')).toBeTruthy();
    // history: newest first
    expect(screen.getByText('History')).toBeTruthy();
    expect(screen.getByText('Checking the exciter.')).toBeTruthy();
    expect(screen.getByText('Acknowledgement message · Ada Dawson')).toBeTruthy();
    expect(screen.getByText('Acknowledged by Ben Ortiz')).toBeTruthy();
    expect(screen.getByText('Problem started')).toBeTruthy();
  });

  it('Trigger fact card shows the description, falling back to #<triggerid>', () => {
    render(<ProblemDetailScreen eventid="48213" />);
    // description, Trigger card and the history rail sub all carry it
    expect(screen.getAllByText('RF output below threshold for 2 minutes.').length).toBe(3);
    cleanup();
    h.derived = mkDerived([mkView({ problem: { triggerDescription: '  ' } })]);
    render(<ProblemDetailScreen eventid="48213" />);
    expect(screen.getByText('#9001')).toBeTruthy();
  });

  it('disables Suppress when the server predates manual suppression (Zabbix < 6.2)', () => {
    useStore.setState({ session: mkSession('6.0.19') });
    render(<ProblemDetailScreen eventid="48213" />);
    const sup = screen.getByRole('button', { name: 'Suppress' });
    expect((sup as HTMLButtonElement).disabled).toBe(true);
    expect(sup.getAttribute('title')).toBe('Needs Zabbix 6.2 or newer');
    fireEvent.click(sup);
    expect(openSheet).not.toHaveBeenCalled();
    cleanup();
    useStore.setState({ session: mkSession('6.2.0') });
    render(<ProblemDetailScreen eventid="48213" />);
    const ok = screen.getByRole('button', { name: 'Suppress' });
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    expect(ok.getAttribute('title')).toBeNull();
  });

  it('falls back gracefully when the problem is no longer in the list', () => {
    render(<ProblemDetailScreen eventid="404" />);
    expect(screen.getByText('#404 · Zabbix')).toBeTruthy();
    expect(screen.getByText(/no longer open/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Problems' }));
    expect(pop).toHaveBeenCalledTimes(1);
  });
});

describe('copy helpers', () => {
  it('statusLine covers the four states', () => {
    expect(statusLine(mkView())).toBe('Unacknowledged · on-call paged');
    expect(statusLine(mkView({ severity: 3 }))).toBe('Unacknowledged');
    expect(statusLine(mkView({ state: 'acked', ackedBy: 'Dana Ruiz' }))).toBe(
      'Acknowledged by Dana Ruiz · Zabbix',
    );
    expect(statusLine(mkView({ state: 'suppressed', suppressLabel: '58 minutes' }))).toBe(
      'Suppressed · 58 minutes',
    );
    expect(statusLine(mkView({ state: 'suppressed', suppressLabel: 'Indefinitely' }))).toBe(
      'Suppressed · Indefinitely',
    );
    expect(statusLine(mkView({ state: 'suppressed', suppressLabel: null }))).toBe(
      'Suppressed · Indefinitely',
    );
    expect(statusLine(mkView({ state: 'maintenance' }))).toBe('Suppressed by maintenance');
    expect(
      statusLine(
        mkView({ state: 'maintenance', suppressedUntil: NOW + 14400, suppressLabel: '4 hours' }),
      ),
    ).toBe('Suppressed by maintenance · 4 hours');
  });

  it('problemDescription prefers a distinct trigger description, then opdata', () => {
    expect(problemDescription(mkView())).toBe('RF output below threshold for 2 minutes.');
    expect(
      problemDescription(mkView({ problem: { triggerDescription: 'Forward power 0 W' } })),
    ).toBe('0 W');
    expect(problemDescription(mkView({ problem: { triggerDescription: '', opdata: '' } }))).toBe(
      '',
    );
  });

  it('tagsLine, firstName and parseAssignMessage', () => {
    expect(
      tagsLine([
        { tag: 'scope', value: 'availability' },
        { tag: 'prod', value: '' },
      ]),
    ).toBe('scope: availability · prod');
    expect(tagsLine([])).toBe('—');
    expect(firstName('Eli Novak')).toBe('Eli');
    expect(firstName('  Ada ')).toBe('Ada');
    expect(parseAssignMessage('@assign chidi — Chidi Okoro')).toBe('Chidi Okoro');
    expect(parseAssignMessage('@assign chidi')).toBe('chidi');
    expect(parseAssignMessage('Looking into it')).toBeNull();
  });
});

describe('buildHistory', () => {
  it('starts with the problem and lists every acknowledgement action, newest first', () => {
    const acks: Acknowledge[] = [
      mkAck('a1', ZBX_ACK_ACTION.ACKNOWLEDGE | ZBX_ACK_ACTION.MESSAGE, {
        clock: NOW - 600,
        message: 'On it.',
      }),
      mkAck('a2', ZBX_ACK_ACTION.MESSAGE, { clock: NOW - 500, message: '@assign ben — Ben Ortiz' }),
      mkAck('a3', ZBX_ACK_ACTION.CHANGE_SEVERITY, {
        clock: NOW - 400,
        oldSeverity: 5,
        newSeverity: 4,
      }),
      mkAck('a4', ZBX_ACK_ACTION.SUPPRESS, { clock: NOW - 300, suppressUntil: 0 }),
      mkAck('a5', ZBX_ACK_ACTION.UNSUPPRESS, { clock: NOW - 200 }),
      mkAck('a6', ZBX_ACK_ACTION.UNACKNOWLEDGE, { clock: NOW - 100 }),
      mkAck('a7', ZBX_ACK_ACTION.CLOSE, { clock: NOW - 50 }),
    ];
    const view = mkView({ problem: { acknowledges: acks } });
    const titles = buildHistory(view, NOW).map((e) => e.title);
    expect(titles).toEqual([
      'Closed',
      'Acknowledgement removed',
      'Unsuppressed',
      'Suppressed · Indefinitely',
      'Severity changed to High',
      'Assigned to Ben Ortiz',
      'On it.',
      'Acknowledged by Ada Dawson',
      'On-call notified',
      'Problem started',
    ]);
  });

  it('notifies on-call for High and Disaster only', () => {
    const paged = (severity: Severity) =>
      buildHistory(mkView({ severity }), NOW).find((e) => e.id === 'paged') ?? null;
    expect(paged(3)).toBeNull();
    expect(paged(4)?.title).toBe('On-call notified');
    expect(paged(5)?.title).toBe('On-call notified');
  });

  it('styles the entries and adds the maintenance record', () => {
    const view = mkView({
      host: mkHost(true),
      problem: { acknowledges: [mkAck('a1', ZBX_ACK_ACTION.ACKNOWLEDGE, { clock: NOW - 300 })] },
    });
    const history = buildHistory(view, NOW);
    expect(history.map((e) => e.title)).toEqual([
      'Host in maintenance',
      'Acknowledged by Ada Dawson',
      'On-call notified',
      'Problem started',
    ]);
    const [maint, ack, paged, start] = history;
    expect(maint?.color).toBe('var(--color-accent)');
    expect(maint?.sub).toBe('Suppressed by maintenance · notifications paused');
    expect(ack?.glow).toBe(true);
    expect(ack?.sub).toBe('Written to Zabbix · notifications paused');
    expect(paged?.sub).toBe('Zabbix action · Allclear push');
    expect(paged?.color).toBe('var(--color-neutral-600)');
    expect(paged?.glow).toBe(false);
    expect(paged?.time).toBe('09:29');
    expect(start?.color).toBe('var(--sev-disaster)');
    expect(start?.glow).toBe(true);
    expect(start?.sub).toBe('RF output below threshold for 2 minutes.');
    expect(start?.time).toBe('09:29');
  });
});
