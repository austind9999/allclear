/**
 * App store contract. Screens depend on this file only; the implementation
 * lives in store/index.ts (+ data/, platform/).
 */
import type {
  Host,
  HostGroup,
  HistoryPoint,
  Item,
  Maintenance,
  Problem,
  Session,
  Severity,
  TimelineEvent,
  User,
} from '@allclear/zabbix-client';
import type { Board, KindRule, Prefs, SeverityKey } from '@/model/types';

export type AuthState =
  /** reading the keychain on launch */
  | 'boot'
  /** a session exists; biometric gate before showing data */
  | 'locked'
  | 'signin'
  /** user.login in flight */
  | 'authenticating'
  /** first hostgroup.get / problem.get / host.get in flight */
  | 'loading'
  /** authenticated but hostgroup.get returned nothing */
  | 'denied'
  | 'app';

export type Tab = 'status' | 'problems' | 'hosts' | 'settings';

export type StackEntry =
  | { type: 'problem'; id: string }
  | { type: 'host'; id: string }
  | { type: 'board'; id: string }
  | { type: 'boardEdit'; id: string };

export type Filter = 'active' | 'acked' | 'timeline';

export type Sheet =
  | { type: 'suppress'; eventid: string }
  | { type: 'assign'; eventid: string }
  | { type: 'message'; eventid: string }
  | { type: 'severity'; eventid: string }
  | { type: 'maintenance'; hostid: string };

export interface Toast {
  id: number;
  text: string;
  /** "Undo" button */
  undo?: () => void;
  /** any other single action, e.g. { label: 'Retry', run } after a failed write */
  action?: { label: string; run: () => void };
}

export interface Banner {
  eventid: string;
  /** "Disaster — KXYZ", or "Resolved — KXYZ" for a recovery */
  title: string;
  /** "host: problem name" */
  body: string;
  severity: Severity;
  /** True for a recovery push, which is drawn in the OK colour, not the severity's. */
  resolved?: boolean;
}

export interface ConnState {
  /** last poll succeeded */
  live: boolean;
  /** unix seconds of the last successful poll */
  lastOk: number | null;
  lastError: string | null;
  /** a user-initiated refresh is in flight */
  refreshing: boolean;
}

export type DemoScenario = 'all-clear' | 'degraded' | 'major';

export interface HostDetailData {
  items: Item[];
  /** the 3 most relevant items for this host's kind */
  latest: Item[];
  /** the item charted in the 24h sparkline */
  metric: { item: Item; points: HistoryPoint[] } | null;
  /** 0..1 availability over 30 days from the ping item's trends, or null when unknown */
  uptime30d: number | null;
  /** unix seconds of the newest item value, or null */
  lastSeen: number | null;
  loadedAt: number;
  loading: boolean;
  error: string | null;
}

export interface LoginForm {
  server: string;
  username: string;
  password: string;
}

export interface AppState {
  auth: AuthState;
  session: Session | null;
  /** which step the Signing-in screen is on */
  authStep: 'login' | 'groups' | null;
  authError: string | null;
  accessRequested: boolean;
  login: LoginForm;
  demo: { enabled: boolean; scenario: DemoScenario };
  /** true when biometric unlock is available and enabled for this install */
  biometrics: boolean;
  /**
   * Web builds only: keep the session across app launches. Off by default, so
   * the token lives in tab-scoped storage and an installed app asks for the
   * password each launch; on, it persists in localStorage. Native builds always
   * persist in the keychain and ignore this.
   */
  persistSession: boolean;

  tab: Tab;
  stack: StackEntry[];

  problems: Problem[];
  hosts: Host[];
  hostGroups: HostGroup[];
  users: User[];
  /** today's trigger events for the timeline */
  events: TimelineEvent[];
  /**
   * One resolved problem fetched on demand, for a deep link to an event that
   * `problem.get` has dropped and that is not in `events` either - anything
   * older than today, or past the 500-row ceiling on a busy day.
   *
   * Holds a single entry, not a cache: the only consumer is the detail screen
   * for the event the user is looking at right now, so there is nothing to
   * evict and no staleness to reason about.
   *
   * 'missing' means Zabbix answered and had nothing - housekeeping has deleted
   * it, or this user cannot see it. That is a different fact from 'error' (the
   * call itself failed) and the screen says so.
   */
  resolvedLookup: {
    eventid: string;
    status: 'loading' | 'ready' | 'missing' | 'error';
    events: TimelineEvent[];
  } | null;
  hostDetail: Record<string, HostDetailData>;
  /**
   * Maintenance windows by maintenanceid, for the hosts currently in
   * maintenance. `host.get` has no end time, so these come from maintenance.get
   * (and from the window the app created itself); the roll-up turns them into
   * "In maintenance · 4 hours".
   */
  maintenances: Record<string, Maintenance>;

  boards: Board[];
  kinds: KindRule[];
  prefs: Prefs;

  ui: {
    filter: Filter;
    /**
     * A severity picked by tapping a count on the Status screen.
     *
     * Deliberately NOT a fourth `Filter`: a severity narrows the problems you
     * are looking at, it does not replace Active / Acked / Timeline. And
     * deliberately transient - it is a navigation parameter, not a setting.
     * A severity filter you forget you set hides problems, which in a
     * monitoring app is the worst thing a filter can do, so every tab switch
     * clears it.
     */
    severity: SeverityKey | null;
    query: string;
    sheet: Sheet | null;
    toast: Toast | null;
    banner: Banner | null;
    messageDraft: string;
  };
  conn: ConnState;
  /** unix seconds; ticks so relative ages re-render */
  now: number;
}

export interface AppActions {
  // lifecycle
  boot(): Promise<void>;
  unlock(): Promise<void>;
  /**
   * Raise the biometric prompt by itself once the locked screen appears, so a
   * cold start does not need a tap. Runs at most once per launch; a cancelled
   * prompt leaves the Unlock button as the deliberate retry.
   */
  autoUnlock(): Promise<void>;

  // auth
  setLoginField(field: keyof LoginForm, value: string): void;
  /** Keep the session across launches (web). Applies immediately to any live session. */
  setPersistSession(enabled: boolean): Promise<void>;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  switchAccount(): void;
  requestAccess(): Promise<void>;

  // demo mode (no server needed)
  startDemo(scenario?: DemoScenario): Promise<void>;
  setDemoScenario(scenario: DemoScenario): Promise<void>;

  // navigation - each tab has its own push stack; switching tabs clears it
  setTab(tab: Tab): void;
  push(entry: StackEntry): void;
  pop(): void;
  openProblem(eventid: string): void;
  /**
   * Fetch a resolved problem the app does not hold, for a deep link to an
   * event that is neither open nor in today's `events`. Safe to call repeatedly
   * for the same id: a lookup already loading or finished is not repeated.
   */
  lookupResolved(eventid: string): Promise<void>;
  openHost(hostid: string): void;
  openBoard(boardId: string): void;
  openBoardEditor(boardId: string): void;
  goToProblems(filter?: Filter): void;

  // ui
  setFilter(filter: Filter): void;
  setQuery(query: string): void;
  openSheet(sheet: Sheet): void;
  closeSheet(): void;
  showToast(text: string, undo?: () => void): void;
  dismissToast(): void;
  showBanner(banner: Banner): void;
  dismissBanner(): void;
  openFromBanner(): void;
  setMessageDraft(text: string): void;

  // data
  /** pull-to-refresh: problems + hosts + events */
  refresh(): Promise<void>;
  loadHostDetail(hostid: string): Promise<void>;

  // writes - optimistic, toast with Undo where the handoff says so, revert on API error
  acknowledge(eventid: string): Promise<void>;
  unacknowledge(eventid: string): Promise<void>;
  addMessage(eventid: string, text: string): Promise<void>;
  changeSeverity(eventid: string, severity: Severity): Promise<void>;
  /** until: unix seconds, or null for indefinitely; label e.g. "1 hour" for the toast */
  suppress(eventid: string, until: number | null, label: string): Promise<void>;
  unsuppress(eventid: string): Promise<void>;
  closeProblem(eventid: string): Promise<void>;
  assign(eventid: string, user: User): Promise<void>;
  /** till: unix seconds, or null for "until removed"; label e.g. "4 hours" */
  startMaintenance(hostid: string, till: number | null, label: string): Promise<void>;
  endMaintenance(hostid: string): Promise<void>;

  // boards (local, saved immediately)
  addBoard(): void;
  updateBoard(id: string, patch: Partial<Omit<Board, 'id'>>): void;
  deleteBoard(id: string): void;
  /** one board per Zabbix host group, none on air; undoable via toast */
  resetBoardsPerGroup(): void;
  /** copies boards JSON to the clipboard (or shares it) */
  exportBoards(): Promise<void>;
  importBoards(json: string): void;

  // device kinds (local, saved immediately) - the roll-up rules are user data too
  setKinds(kinds: KindRule[]): void;
  /** back to the rules shipped in config/kinds.json; undoable via toast */
  resetKinds(): void;
  /** copies kinds JSON to the clipboard (or shares it) */
  exportKinds(): Promise<void>;
  importKinds(json: string): void;

  // preferences
  toggleNotif(key: SeverityKey): void;
  setPrefs(patch: Partial<Prefs>): void;
  previewNotification(): void;

  // external
  openInZabbix(url: string): Promise<void>;
  /**
   * Show one severity's problems: the Problems tab, narrowed to `key`.
   *
   * Lists everything `sevCounts` counted for that severity - acknowledged
   * problems included - so the list length always equals the number tapped.
   * Suppressed problems are excluded on both sides, as they are from the count.
   */
  showSeverity(key: SeverityKey): void;
  /** Drop the severity narrowing and go back to the normal Problems view. */
  clearSeverity(): void;
  problemLink(eventid: string): string | null;
  /** Deep link for an event that is no longer open; triggerid comes from the caller. */
  eventLink(eventid: string, triggerid: string | null): string | null;
  hostLink(hostid: string): string | null;
}

export type AppStore = AppState & AppActions;
