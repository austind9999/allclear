import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Session, Severity } from '@allclear/zabbix-client';
import { serializeBoards } from '@/model';
import type { Board, BoardView, Derived, HostView } from '@/model/types';
import { DEFAULT_PREFS } from '@/model/types';
import type * as Model from '@/model';
import { useStore } from '@/store';
import { EXAMPLE_BOARDS } from '@/store/deps';
import SettingsScreen from './SettingsScreen';

/**
 * The model is still a stub (derive / initials / clockHM throw), so the parts
 * this screen reads are replaced with a small, invented roll-up: two boards
 * plus the automatic Unassigned board, which Settings must not list.
 */
vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof Model>();

  const board = (
    id: string,
    name: string,
    worst: Severity | null,
    hostCount: number,
    ruleCount: number,
    isUnassigned = false,
  ): BoardView => ({
    board: { id, name, groups: [], kinds: [], air: false },
    id,
    name,
    air: false,
    isUnassigned,
    hosts: new Array<HostView>(hostCount).fill({} as HostView),
    problemHosts: [],
    worst,
    ok: worst === null,
    status: worst === null ? 'OK' : worst >= 5 ? 'Down' : 'Degraded',
    sections: [],
    summary: '',
    rulesLine: '',
    ruleCount,
    byPatternCount: 0,
  });

  const boards = [
    board('kxyz', 'KXYZ transmitter', 5, 6, 2),
    board('core', 'Core network', null, 12, 1),
    board('__unassigned', 'Unassigned hosts', null, 3, 0, true),
  ];

  // only `kind` is read here, by the Device kinds host counts
  const hostViews = [
    { kind: 'Transmitter' } as HostView,
    { kind: 'Transmitter' } as HostView,
    { kind: 'Server' } as HostView,
  ];

  const derived: Derived = {
    now: 1_700_000_000,
    hostViews,
    hostsById: new Map(),
    boards,
    boardsById: new Map(boards.map((b) => [b.id, b])),
    onAir: [],
    infra: [],
    problems: [],
    problemsById: new Map(),
    active: [],
    acked: [],
    counted: [],
    unknown: { systems: [], problems: [], unhealthy: 0, worst: null, note: null },
    headline: { text: 'All systems healthy', tone: 'ok', sub: '' },
    sevCounts: [],
    total: 21,
    healthy: 20,
    suppressedCount: 0,
    onAirSummary: '',
    groupCount: 4,
    worstActive: null,
    timeline: [],
    lastResolvedTime: null,
  };

  return {
    ...actual,
    derive: () => derived,
    initials: (name: string) =>
      name
        .split(/\s+/)
        .map((w) => w[0] ?? '')
        .join('')
        .slice(0, 2)
        .toUpperCase(),
    clockHM: () => '09:41',
  };
});

const session: Session = {
  server: 'https://zabbix.example.com/',
  sessionid: 'session-id',
  userid: '1',
  username: 'ada',
  name: 'Ada',
  surname: 'Dawson',
  displayName: 'Ada Dawson',
  roleid: '2',
  type: 2,
  apiVersion: '7.0.3',
};

const initial = useStore.getInitialState();

/** jsdom has no async clipboard; `null` stands for an engine that refuses to read. */
function stubClipboardRead(text: string | null): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: text === null ? undefined : { readText: vi.fn(async () => text) },
  });
}

/**
 * Stands in for the real store action: accepted JSON replaces `boards`, which
 * is how the screen tells an accepted import from a rejected one.
 */
function acceptingImport(): ReturnType<typeof vi.fn> {
  return vi.fn((json: string) => {
    const board: Board = {
      id: `imported-${json.length}`,
      name: 'Imported',
      groups: [],
      kinds: [],
      air: false,
    };
    useStore.setState({ boards: [board] });
  });
}

describe('SettingsScreen', () => {
  beforeEach(() => {
    useStore.setState(
      {
        ...initial,
        auth: 'app',
        tab: 'settings',
        session,
        conn: { live: true, lastOk: 1_700_000_000, lastError: null, refreshing: false },
      },
      true,
    );
  });
  afterEach(() => {
    cleanup();
    stubClipboardRead(null);
  });

  it('shows the account card with role and version tags', () => {
    render(<SettingsScreen />);
    const account = screen.getByRole('region', { name: 'Account' });
    expect(within(account).getByText('Ada Dawson')).toBeTruthy();
    expect(within(account).getByText('ada · zabbix.example.com')).toBeTruthy();
    expect(within(account).getByText('Zabbix Admin')).toBeTruthy();
    expect(within(account).getByText('Zabbix 7.0')).toBeTruthy();
    expect(within(account).queryByText('Demo data')).toBeNull();
  });

  it('lists boards without the Unassigned board and opens the editor on tap', () => {
    const openBoardEditor = vi.fn();
    useStore.setState({ openBoardEditor });
    render(<SettingsScreen />);
    const boards = screen.getByRole('region', { name: 'Boards' });
    expect(within(boards).getByText('Boards · 2')).toBeTruthy();
    expect(within(boards).queryByText('Unassigned hosts')).toBeNull();

    const row = within(boards).getByRole('button', { name: /KXYZ transmitter/ });
    expect(row.textContent).toContain('2 rules · 6 hosts');
    fireEvent.click(row);
    expect(openBoardEditor).toHaveBeenCalledWith('kxyz');

    expect(within(boards).getByRole('button', { name: /Core network/ }).textContent).toContain(
      '1 rule · 12 hosts',
    );
  });

  it('wires the board action buttons', () => {
    const addBoard = vi.fn();
    const resetBoardsPerGroup = vi.fn();
    const exportBoards = vi.fn(async () => {});
    useStore.setState({ addBoard, resetBoardsPerGroup, exportBoards });
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Add board' }));
    fireEvent.click(screen.getByRole('button', { name: 'One board per host group' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export boards JSON' }));
    expect(addBoard).toHaveBeenCalledTimes(1);
    expect(resetBoardsPerGroup).toHaveBeenCalledTimes(1);
    expect(exportBoards).toHaveBeenCalledTimes(1);
  });

  it('Import JSON hands the clipboard contents to importBoards', async () => {
    const importBoards = acceptingImport();
    useStore.setState({ importBoards });
    const json = '{"version": 1, "boards": []}';
    stubClipboardRead(json);
    render(<SettingsScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Import boards JSON' }));
    await waitFor(() => expect(importBoards).toHaveBeenCalledWith(json));
    expect(importBoards).toHaveBeenCalledTimes(1);
    // accepted: nothing else to ask the user for
    expect(screen.queryByLabelText('Paste the boards JSON')).toBeNull();
  });

  it('offers a paste box when the clipboard cannot be read, and imports what is typed', async () => {
    const importBoards = acceptingImport();
    useStore.setState({ importBoards });
    stubClipboardRead(null);
    render(<SettingsScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Import boards JSON' }));
    const field = await screen.findByLabelText('Paste the boards JSON');
    expect(importBoards).not.toHaveBeenCalled();
    // nothing to import yet
    expect(screen.getByRole('button', { name: 'Import' }).hasAttribute('disabled')).toBe(true);

    const json = '{"version": 1, "boards": []}';
    fireEvent.change(field, { target: { value: json } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(importBoards).toHaveBeenCalledWith(json);
    // accepted, so the box closes
    expect(screen.queryByLabelText('Paste the boards JSON')).toBeNull();
  });

  it('keeps the paste box open, text and all, when the JSON is rejected', async () => {
    // a store action that toasts the problem and leaves the boards alone
    const importBoards = vi.fn();
    useStore.setState({ importBoards });
    stubClipboardRead('not json');
    render(<SettingsScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Import boards JSON' }));
    const field = await screen.findByLabelText('Paste the boards JSON');
    // the rejected clipboard text is kept so it can be fixed rather than retyped
    expect((field as HTMLTextAreaElement).value).toBe('not json');
    expect(importBoards).toHaveBeenCalledWith('not json');

    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(importBoards).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Paste the boards JSON')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Paste the boards JSON')).toBeNull();
  });

  it('restores the sample boards in demo mode only', () => {
    render(<SettingsScreen />);
    expect(screen.queryByRole('button', { name: 'Restore sample boards' })).toBeNull();
    cleanup();

    const importBoards = acceptingImport();
    const showToast = vi.fn();
    useStore.setState({ demo: { enabled: true, scenario: 'degraded' }, importBoards, showToast });
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore sample boards' }));
    expect(importBoards).toHaveBeenCalledWith(serializeBoards(EXAMPLE_BOARDS));
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('sample board'));
  });

  it('toggles a severity via toggleNotif and shows the rule text or Off', () => {
    const toggleNotif = vi.fn();
    useStore.setState({ toggleNotif });
    render(<SettingsScreen />);

    const disaster = screen.getByRole('switch', { name: /^Disaster/ });
    expect(disaster.getAttribute('aria-checked')).toBe('true');
    // the visual track is styled off data-on, so it must track the state
    expect(disaster.querySelector('.switch')?.getAttribute('data-on')).toBe('true');
    expect(disaster.textContent).toContain('Always · rings through quiet hours');
    fireEvent.click(disaster);
    expect(toggleNotif).toHaveBeenCalledWith('disaster');

    // DEFAULT_PREFS has warning + info off
    const warning = screen.getByRole('switch', { name: /^Warning/ });
    expect(warning.getAttribute('aria-checked')).toBe('false');
    expect(warning.querySelector('.switch')?.getAttribute('data-on')).toBe('false');
    expect(warning.textContent).toContain('Off');
    fireEvent.click(warning);
    expect(toggleNotif).toHaveBeenCalledWith('warning');

    fireEvent.click(screen.getByRole('switch', { name: /^Information/ }));
    expect(toggleNotif).toHaveBeenLastCalledWith('info');
    expect(toggleNotif).toHaveBeenCalledTimes(3);
  });

  it('previews a notification', () => {
    const previewNotification = vi.fn();
    useStore.setState({ previewNotification });
    render(<SettingsScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview a notification' }));
    expect(previewNotification).toHaveBeenCalledTimes(1);
  });

  describe('quiet hours', () => {
    it('edits each end of the window', () => {
      const setPrefs = vi.fn();
      useStore.setState({ setPrefs });
      render(<SettingsScreen />);

      const start = screen.getByLabelText('Quiet hours start') as HTMLInputElement;
      const end = screen.getByLabelText('Quiet hours end') as HTMLInputElement;
      expect(start.value).toBe('22:00');
      expect(end.value).toBe('07:00');

      fireEvent.change(start, { target: { value: '23:30' } });
      expect(setPrefs).toHaveBeenLastCalledWith({
        quietHours: { start: '23:30', end: '07:00' },
      });

      fireEvent.change(end, { target: { value: '06:00' } });
      expect(setPrefs).toHaveBeenLastCalledWith({
        quietHours: { start: '22:00', end: '06:00' },
      });
    });

    it('switching off collapses the window, which is how both filters read "no quiet hours"', () => {
      const setPrefs = vi.fn();
      useStore.setState({ setPrefs });
      render(<SettingsScreen />);

      fireEvent.click(screen.getByRole('switch', { name: /^Quiet hours/ }));
      expect(setPrefs).toHaveBeenLastCalledWith({
        quietHours: { start: '22:00', end: '22:00' },
      });
    });

    it('hides the time fields when the window is collapsed, and offers a default back', () => {
      const setPrefs = vi.fn();
      useStore.setState({
        setPrefs,
        prefs: { ...DEFAULT_PREFS, quietHours: { start: '09:00', end: '09:00' } },
      });
      render(<SettingsScreen />);

      expect(screen.queryByLabelText('Quiet hours start')).toBeNull();
      fireEvent.click(screen.getByRole('switch', { name: /^Quiet hours/ }));
      expect(setPrefs).toHaveBeenLastCalledWith({
        quietHours: { start: '22:00', end: '07:00' },
      });
    });
  });

  it('describes the source: version, counts, connection and poll interval', () => {
    render(<SettingsScreen />);
    const source = screen.getByRole('region', { name: 'Source' });
    expect(within(source).getByText('Zabbix 7.0.3')).toBeTruthy();
    expect(within(source).getByText('21 hosts · 4 groups')).toBeTruthy();
    expect(within(source).getByText('Connected · 09:41')).toBeTruthy();
    expect(within(source).getByText('30 s')).toBeTruthy();
    expect(
      within(source).getByText(
        'Signed in as ada · your own Zabbix permissions apply · token in the device keychain',
      ),
    ).toBeTruthy();
  });

  it('reports Offline when the connection is down', () => {
    useStore.setState({
      conn: { live: false, lastOk: 1_700_000_000, lastError: 'timeout', refreshing: false },
    });
    render(<SettingsScreen />);
    expect(screen.getByText('Offline')).toBeTruthy();
  });

  it('shows the demo scenario switch only in demo mode', () => {
    render(<SettingsScreen />);
    expect(screen.queryByRole('region', { name: 'Demo' })).toBeNull();
    cleanup();

    const setDemoScenario = vi.fn(async () => {});
    useStore.setState({ demo: { enabled: true, scenario: 'degraded' }, setDemoScenario });
    render(<SettingsScreen />);
    expect(screen.getByText('Demo data')).toBeTruthy();
    const demo = screen.getByRole('region', { name: 'Demo' });
    fireEvent.click(within(demo).getByRole('button', { name: 'Major' }));
    expect(setDemoScenario).toHaveBeenCalledWith('major');
  });

  it('lists the device kinds with the hosts each one claims', () => {
    useStore.setState({
      kinds: [
        { kind: 'Transmitter', pattern: 'tx|transmitter' },
        { kind: 'Server', pattern: 'srv' },
      ],
    });
    render(<SettingsScreen />);
    const section = screen.getByRole('region', { name: 'Device kinds' });
    expect(within(section).getByText('Device kinds · 2')).toBeTruthy();
    expect(within(section).getByText('tx|transmitter')).toBeTruthy();
    expect(within(section).getByText('2 hosts')).toBeTruthy();
    expect(within(section).getByText('1 host')).toBeTruthy();
  });

  it('imports an edited kinds file and can reset the vocabulary', async () => {
    stubClipboardRead('{"version":1,"kinds":[{"kind":"Router","pattern":"rtr"}]}');
    const importKinds = vi.fn((json: string) => {
      useStore.setState({ kinds: [{ kind: 'Router', pattern: json.length ? 'rtr' : '' }] });
    });
    const resetKinds = vi.fn();
    useStore.setState({ kinds: [{ kind: 'Server', pattern: 'srv' }], importKinds, resetKinds });
    render(<SettingsScreen />);
    const section = screen.getByRole('region', { name: 'Device kinds' });

    fireEvent.click(within(section).getByRole('button', { name: 'Import kinds JSON' }));
    await waitFor(() => expect(importKinds).toHaveBeenCalledTimes(1));
    // accepted, so the paste box never opens
    expect(screen.queryByLabelText('Paste the kinds JSON')).toBeNull();

    fireEvent.click(within(section).getByRole('button', { name: 'Reset to defaults' }));
    expect(resetKinds).toHaveBeenCalledTimes(1);
  });

  it('offers the kinds paste box when the clipboard cannot be read', async () => {
    stubClipboardRead(null);
    const importKinds = vi.fn(() => {
      useStore.setState({ kinds: [{ kind: 'Router', pattern: 'rtr' }] });
    });
    useStore.setState({ kinds: [{ kind: 'Server', pattern: 'srv' }], importKinds });
    render(<SettingsScreen />);
    const section = screen.getByRole('region', { name: 'Device kinds' });

    fireEvent.click(within(section).getByRole('button', { name: 'Import kinds JSON' }));
    const field = await screen.findByLabelText('Paste the kinds JSON');
    expect(importKinds).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '{"version":1,"kinds":[]}' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Import' }));
    expect(importKinds).toHaveBeenCalledWith('{"version":1,"kinds":[]}');
    await waitFor(() => expect(screen.queryByLabelText('Paste the kinds JSON')).toBeNull());
  });

  it('signs out from the account card and prints the footer', () => {
    const signOut = vi.fn(async () => {});
    useStore.setState({ signOut });
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('Allclear 0.1 · native wrapper for push · zabbix.example.com'),
    ).toBeTruthy();
  });
});
