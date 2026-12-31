/**
 * The app store: auth state machine, polling, optimistic writes, boards and
 * preferences persistence, demo mode, push hand-off. One zustand store; the
 * screens only see the contract in store/types.ts.
 *
 * `createAppStore(deps)` builds a store over injectable platform adapters;
 * store/index.ts exports the singleton built over `defaultDeps()`.
 */
import { create } from 'zustand';
import type { StoreApi, UseBoundStore } from 'zustand';
import { FAR_FUTURE_SECONDS } from '@allclear/zabbix-client';
import type {
  Host,
  Item,
  Maintenance,
  Problem,
  Session,
  Severity,
  User,
  ZabbixClient,
} from '@allclear/zabbix-client';
import { APP_NAME } from '@/config';
import {
  DEFAULT_KINDS,
  DEFAULT_PREFS,
  OTHER_KIND,
  UNASSIGNED_BOARD_ID,
  UNASSIGNED_BOARD_NAME,
  assignBoards,
  boardId,
  boardsPerGroup,
  kindOf,
  newBoard,
  parseBoardsFile,
  serializeBoards,
  severityLabel,
  startOfToday,
} from '@/model';
import { SEV_KEY_LABEL } from '@/model/severity';
import { SEVERITY_KEYS } from '@/model/types';
import type { Board, KindRule, Prefs, SeverityKey } from '@/model/types';
import {
  ACCESS_REQUEST_FAILED_TOAST,
  ACCESS_REQUEST_TOAST,
  buildAccessRequest,
} from '@/data/accessRequest';
import { DEMO_SERVER, isDemoCredentials, isDemoServer } from '@/data/client';
import type { SessionClient } from '@/data/client';
import { AUTH_ERROR, describeAuthError, describeConnError, isNotAuthorised } from '@/data/errors';
import { KINDS_FILENAME, parseKindsFile, serializeKinds } from '@/data/kindsFile';
import {
  lastSeen,
  pickLatest,
  pickMetric,
  pickPingItem,
  uptimeFromTrends,
} from '@/data/latestPick';
import { shouldNotify } from '@/data/notifyFilter';
import { createPoller } from '@/data/poll';
import type { PollController } from '@/data/poll';
import type { PushIncoming, StopPush } from '@/platform/push';
import {
  LOCAL_MAINTENANCE_ID,
  WRITE_TOAST,
  ackPatch,
  actorFromSession,
  assignPatch,
  closePatch,
  endMaintenancePatch,
  maintenancePatch,
  messagePatch,
  severityPatch,
  suppressPatch,
  unackPatch,
  unsuppressPatch,
} from '@/data/writes';
import type { StoreDeps } from './deps';
import type {
  AppState,
  AppStore,
  Banner,
  DemoScenario,
  Filter,
  HostDetailData,
  StackEntry,
  Tab,
  Toast,
} from './types';
import type { PushPrefs } from '@/platform/push';

/** The severity a Settings switch stands for, for the test push. */
const SEVERITY_OF_KEY: Record<SeverityKey, Severity> = {
  disaster: 5,
  high: 4,
  average: 3,
  warning: 2,
  info: 1,
};

export const TOAST_MS = 3800;
export const BANNER_MS = 6000;
export const HOST_DETAIL_CACHE_SECONDS = 60;
export const OFFLINE_TOAST = 'Offline · retrying';
export const DEMO_LOGIN = { username: 'ada', password: 'demo' } as const;
export const BOARDS_FILENAME = 'boards.json';
export const BOARDS_EXPORT_FAILED = "Couldn't export boards.json";
export const KINDS_EXPORT_FAILED = "Couldn't export kinds.json";

const EMPTY_UI: AppState['ui'] = {
  filter: 'active',
  severity: null,
  query: '',
  sheet: null,
  toast: null,
  banner: null,
  messageDraft: '',
};

const EMPTY_CONN: AppState['conn'] = {
  live: false,
  lastOk: null,
  lastError: null,
  refreshing: false,
};

export function initialState(now: number): AppState {
  return {
    auth: 'boot',
    session: null,
    authStep: null,
    authError: null,
    accessRequested: false,
    login: { server: '', username: '', password: '' },
    demo: { enabled: false, scenario: 'degraded' },
    biometrics: false,
    persistSession: false,

    tab: 'status',
    stack: [],

    problems: [],
    hosts: [],
    hostGroups: [],
    users: [],
    events: [],
    resolvedLookup: null,
    hostDetail: {},
    maintenances: {},

    boards: [],
    kinds: DEFAULT_KINDS,
    prefs: DEFAULT_PREFS,

    ui: { ...EMPTY_UI },
    conn: { ...EMPTY_CONN },
    now,
  };
}

/** Server data + navigation, cleared on sign-out (boards/kinds/prefs/login stay). */
const clearedData = (): Pick<
  AppState,
  | 'problems'
  | 'hosts'
  | 'hostGroups'
  | 'users'
  | 'events'
  | 'resolvedLookup'
  | 'hostDetail'
  | 'maintenances'
  | 'stack'
  | 'tab'
  | 'ui'
  | 'conn'
> => ({
  problems: [],
  hosts: [],
  hostGroups: [],
  users: [],
  events: [],
  resolvedLookup: null,
  hostDetail: {},
  maintenances: {},
  stack: [],
  tab: 'status',
  ui: { ...EMPTY_UI },
  conn: { ...EMPTY_CONN },
});

interface WriteOp {
  /** Problems the patch touches; only these rows are put back when the write fails. */
  eventids?: string[];
  /** Hosts the patch touches; same rule. */
  hostids?: string[];
  patch(s: AppState): Partial<Pick<AppState, 'problems' | 'hosts'>>;
  call(client: ZabbixClient): Promise<void>;
  refetch: 'problems' | 'both';
  toast: { text: string; undo?: () => void };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** One row as it was before an optimistic patch, with where it sat in the list. */
interface RowSnapshot<T> {
  id: string;
  /** undefined when the row was not in the list to begin with */
  row: T | undefined;
  index: number;
}

export function snapshotRows<T>(
  rows: readonly T[],
  ids: readonly string[],
  idOf: (row: T) => string,
): RowSnapshot<T>[] {
  return ids.map((id) => {
    const index = rows.findIndex((row) => idOf(row) === id);
    return { id, row: index >= 0 ? rows[index] : undefined, index };
  });
}

/**
 * Undo an optimistic patch row by row, leaving everything else (a poll that
 * landed meanwhile, another write still in flight) alone. A row the patch
 * removed - the close patch does that - goes back where it was.
 */
export function restoreRows<T>(
  rows: readonly T[],
  snaps: readonly RowSnapshot<T>[],
  idOf: (row: T) => string,
): T[] {
  const out = [...rows];
  for (const snap of snaps) {
    const at = out.findIndex((row) => idOf(row) === snap.id);
    if (snap.row === undefined) {
      if (at >= 0) out.splice(at, 1);
    } else if (at >= 0) {
      out[at] = snap.row;
    } else {
      out.splice(Math.min(Math.max(snap.index, 0), out.length), 0, snap.row);
    }
  }
  return out;
}

/** Local midnight; the model's startOfToday when available. */
function safeStartOfToday(now: number): number {
  try {
    return startOfToday(now);
  } catch {
    const d = new Date(now * 1000);
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  }
}

export type AppStoreApi = UseBoundStore<StoreApi<AppStore>>;

export function createAppStore(deps: StoreDeps): AppStoreApi {
  return create<AppStore>()((set, get) => {
    // ───────────── per-store runtime (not state) ─────────────
    let live: SessionClient | null = null;
    let poller: PollController | null = null;
    let stopPush: StopPush | null = null;
    /** The push token, kept so a preference change can re-register the device. */
    let pushToken: string | null = null;
    let toastTimer: ReturnType<typeof setTimeout> | null = null;
    let bannerTimer: ReturnType<typeof setTimeout> | null = null;
    let toastSeq = 0;
    let outageNotified = false;
    /**
     * Have boards ever been generated or saved for the current mode? Without
     * it, "no boards" after a first sign-in and "the user deleted every board"
     * look identical and the one-board-per-group seed keeps coming back.
     */
    let boardsSeeded = false;

    /**
     * The automatic unlock prompt is fired once per launch. Without this the
     * locked screen remounting (a re-render, StrictMode's double effect) would
     * stack a second Face ID prompt on top of the first, which iOS rejects.
     */
    let autoUnlockFired = false;

    const client = (): ZabbixClient | null => live?.client ?? null;
    const ui = (patch: Partial<AppState['ui']>): void => set({ ui: { ...get().ui, ...patch } });
    const conn = (patch: Partial<AppState['conn']>): void =>
      set({ conn: { ...get().conn, ...patch } });

    // ───────────── toasts & banner ─────────────
    const pushToast = (t: Omit<Toast, 'id'>): void => {
      const id = ++toastSeq;
      if (toastTimer !== null) clearTimeout(toastTimer);
      ui({ toast: { id, ...t } });
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (get().ui.toast?.id === id) ui({ toast: null });
      }, TOAST_MS);
    };

    const showBanner = (banner: Banner): void => {
      if (bannerTimer !== null) clearTimeout(bannerTimer);
      ui({ banner });
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        if (get().ui.banner?.eventid === banner.eventid) ui({ banner: null });
      }, BANNER_MS);
    };

    // ───────────── roll-up helpers (tolerate a stubbed model) ─────────────
    const hostOf = (p: Problem): Host | undefined => {
      const ref = p.hosts[0];
      return ref ? get().hosts.find((h) => h.hostid === ref.hostid) : undefined;
    };

    const boardNameFor = (hostid: string): string => {
      const { hosts, boards, kinds } = get();
      try {
        const a = assignBoards(hosts, boards, kinds).get(hostid);
        if (a) {
          if (a.boardId === UNASSIGNED_BOARD_ID) return UNASSIGNED_BOARD_NAME;
          const b = boards.find((x) => x.id === a.boardId);
          if (b) return b.name;
        }
      } catch {
        // model not available: fall through to the host group
      }
      return hosts.find((h) => h.hostid === hostid)?.groups[0]?.name ?? 'Allclear';
    };

    const bannerFor = (p: Problem): Banner => {
      const ref = p.hosts[0];
      const hostName = ref?.name ?? 'Unknown host';
      const boardName = ref ? boardNameFor(ref.hostid) : 'Allclear';
      return {
        eventid: p.eventid,
        title: `${severityLabel(p.severity)} — ${boardName}`,
        body: `${hostName}: ${p.name}`,
        severity: p.severity,
      };
    };

    // ───────────── persistence helpers ─────────────
    const persistBoards = (boards: Board[]): void => {
      const demo = get().demo.enabled;
      boardsSeeded = true;
      void deps.storage.saveBoards(boards, demo).catch(() => undefined);
      void deps.storage.saveBoardsSeeded(demo).catch(() => undefined);
    };
    const persistPrefs = (prefs: Prefs): void => {
      void deps.storage.savePrefs(prefs).catch(() => undefined);
    };
    const setBoards = (boards: Board[]): void => {
      set({ boards });
      persistBoards(boards);
    };
    const applyKinds = (kinds: KindRule[]): void => {
      set({ kinds });
      void deps.storage.saveKinds(kinds).catch(() => undefined);
    };

    /** Hand a config file to the user: share sheet on native, clipboard on the web. */
    const exportJson = async (
      json: string,
      filename: string,
      failedText: string,
      retry: () => Promise<void>,
    ): Promise<void> => {
      const native = deps.isNative();
      // Native: the share sheet first (it can save to Files). Web: the clipboard.
      if (native && (await deps.clipboard.share(json, filename))) {
        pushToast({ text: `${filename} shared` });
        return;
      }
      if (await deps.clipboard.copy(json)) {
        pushToast({ text: `${filename} copied to the clipboard` });
        return;
      }
      // The clipboard refused (permission denied, insecure context): keep the
      // file reachable instead of leaving the user with nothing.
      if (!native && (await deps.clipboard.download(json, filename))) {
        pushToast({ text: `${filename} downloaded` });
        return;
      }
      if (native && (await deps.clipboard.share(json, filename))) {
        pushToast({ text: `${filename} shared` });
        return;
      }
      pushToast({ text: failedText, action: { label: 'Retry', run: () => void retry() } });
    };
    /** What the relay needs to apply this device's filtering server-side. */
    const currentPushPrefs = (): PushPrefs => ({
      notif: { ...get().prefs.notif },
      criticalSound: get().prefs.criticalSound,
    });

    /**
     * Re-register the device so the relay picks up changed preferences. The
     * relay upserts on the token, so this refreshes the stored preferences
     * without disturbing the registration. Best-effort: a filter that is one
     * change stale is far better than a sign-out.
     */
    const syncPushPrefs = (): void => {
      const relayUrl = deps.env.pushRelayUrl;
      const s = get().session;
      if (!relayUrl || !pushToken || !s || !deps.registerDevice) return;
      void deps
        .registerDevice(relayUrl, {
          deviceToken: pushToken,
          platform: deps.platform(),
          zabbixServer: s.server,
          sessionid: s.sessionid,
          prefs: currentPushPrefs(),
        })
        .catch(() => undefined);
    };

    const savePrefs = (prefs: Prefs): void => {
      set({ prefs });
      persistPrefs(prefs);
      syncPushPrefs();
    };

    // ───────────── polling ─────────────
    /**
     * Run one poll against the current client. Success marks the connection
     * live; failure marks it offline with one toast per outage; a rejected
     * session sends the user back to sign-in.
     */
    const runPoll = async (fn: (c: ZabbixClient) => Promise<Partial<AppState>>): Promise<void> => {
      const mine = live;
      if (!mine || get().auth !== 'app') return;
      try {
        const patch = await fn(mine.client);
        if (live !== mine) return;
        set({ ...patch, conn: { ...get().conn, live: true, lastOk: deps.now(), lastError: null } });
        outageNotified = false;
      } catch (e) {
        if (live !== mine) return;
        if (isNotAuthorised(e)) {
          await sessionExpired();
          return;
        }
        conn({ live: false, lastError: describeConnError(e) });
        if (!outageNotified) {
          outageNotified = true;
          pushToast({ text: OFFLINE_TOAST });
        }
      }
    };

    /**
     * Maintenance windows for the hosts that came back in maintenance.
     * `host.get` carries `maintenanceid` but no end time, so the windows behind
     * the ids are fetched once and kept: a poll only asks for ids that are not
     * cached yet, and a server that refuses maintenance.get simply leaves the
     * tag reading "In maintenance". Returns the state patch, or {} when there
     * is nothing new.
     */
    const maintenanceWindowsFor = async (
      c: ZabbixClient,
      hosts: Host[],
    ): Promise<Partial<Pick<AppState, 'maintenances'>>> => {
      const known = get().maintenances;
      const missing = [
        ...new Set(
          hosts
            .filter((h) => h.inMaintenance)
            .map((h) => h.maintenanceid)
            .filter(
              (id): id is string =>
                id !== null && id !== LOCAL_MAINTENANCE_ID && known[id] === undefined,
            ),
        ),
      ];
      if (missing.length === 0) return {};
      let windows: Maintenance[];
      try {
        windows = await c.getMaintenances(missing);
      } catch {
        // not essential: without it the maintenance tag stays bare
        return {};
      }
      if (windows.length === 0) return {};
      const next = { ...get().maintenances };
      for (const m of windows) next[m.maintenanceid] = m;
      return { maintenances: next };
    };

    const pollProblems = (): Promise<void> =>
      runPoll(async (c) => {
        const [problems, events] = await Promise.all([
          c.getProblems(),
          c.getEvents(safeStartOfToday(deps.now())),
        ]);
        return { problems, events };
      });

    const pollHosts = (): Promise<void> =>
      runPoll(async (c) => {
        const hosts = await c.getHosts();
        return { hosts, ...(await maintenanceWindowsFor(c, hosts)) };
      });

    const startPolling = (): void => {
      poller?.stop();
      poller = createPoller(
        {
          pollProblems,
          pollHosts,
          tick: (now) => set({ now }),
          intervals: () => ({
            pollSeconds: get().prefs.pollSeconds,
            hostsPollSeconds: get().prefs.hostsPollSeconds,
          }),
        },
        deps.visibility,
      );
      poller.start();
    };

    const stopPolling = (): void => {
      poller?.stop();
      poller = null;
    };

    // ───────────── push ─────────────
    /**
     * The one device-side notification decision: the per-severity switches
     * (data/notifyFilter). Returns the banner to show, or null when this push
     * must stay silent. platform/push uses it for the OS notification too, so a
     * switched-off severity never reaches the lock screen either. Whether the
     * phone sounds for it is the phone's Focus mode, not a decision made here.
     *
     * A `RESOLVED` payload is worded and coloured as a recovery instead of
     * repeating the severity of the problem that just cleared.
     */
    const pushBanner = (n: PushIncoming): Banner | null => {
      if (n.severity === null) return null;
      const resolved = n.status === 'RESOLVED';
      if (!shouldNotify(get().prefs, n.severity)) return null;
      // A test the user requested from Settings: say so, rather than inventing a
      // board for a host that does not exist.
      if (n.test) {
        return {
          eventid: n.eventid ?? '',
          title: `Test push — ${severityLabel(n.severity)}`,
          body: n.body || n.title,
          severity: n.severity,
        };
      }
      const host = n.hostname
        ? get().hosts.find((h) => h.name === n.hostname || h.host === n.hostname)
        : undefined;
      // The relay's boardHint beats the bare host name: a device that has not
      // polled yet still gets "Resolved — KXYZ" rather than "— kxyz-tx-01".
      const boardName = host ? boardNameFor(host.hostid) : (n.boardHint ?? n.hostname ?? APP_NAME);
      const text = n.title || n.body;
      return {
        eventid: n.eventid ?? '',
        title: `${resolved ? 'Resolved' : severityLabel(n.severity)} — ${boardName}`,
        body: n.hostname ? `${n.hostname}: ${text}` : text,
        severity: n.severity,
        ...(resolved ? { resolved: true } : {}),
      };
    };

    const onPushReceived = (n: PushIncoming): void => {
      const banner = pushBanner(n);
      if (!banner) return;
      showBanner(banner);
      void pollProblems();
    };

    /**
     * Text for an OS notification raised by the app itself, or null when the
     * preferences filter this push out. A payload without a severity cannot be
     * filtered, so it is passed through with whatever text it carried rather
     * than swallowed.
     */
    const alertForPush = (n: PushIncoming): { title: string; body: string } | null => {
      if (n.severity === null) {
        const text = n.title || n.body;
        return text ? { title: n.title || APP_NAME, body: n.body || text } : null;
      }
      const banner = pushBanner(n);
      return banner ? { title: banner.title, body: banner.body } : null;
    };

    /**
     * A notification was tapped. Land on the Problems tab with that problem on
     * top - exactly where openFromBanner lands - and refresh so the row exists
     * even when the push arrived while the app was in the background.
     */
    const openFromPush = (eventid: string): void => {
      if (bannerTimer !== null) clearTimeout(bannerTimer);
      bannerTimer = null;
      set({ tab: 'problems', stack: eventid ? [{ type: 'problem', id: eventid }] : [] });
      ui({ banner: null, sheet: null, messageDraft: '' });
      void pollProblems();
    };

    /** A tapped test push returns to Settings, where it was requested. */
    const openFromTestPush = (): void => {
      if (bannerTimer !== null) clearTimeout(bannerTimer);
      bannerTimer = null;
      set({ tab: 'settings', stack: [] });
      ui({ banner: null, sheet: null });
    };

    const startPushIfNative = async (): Promise<void> => {
      if (!deps.startPush || !deps.isNative()) return;
      try {
        await stopPushIfAny();
        stopPush = await deps.startPush({
          relayUrl: deps.env.pushRelayUrl,
          session: () => {
            const s = get().session;
            return s ? { server: s.server, sessionid: s.sessionid } : null;
          },
          onReceived: onPushReceived,
          alertFor: alertForPush,
          onOpen: openFromPush,
          onOpenTest: openFromTestPush,
          prefs: currentPushPrefs,
          onToken: (token) => {
            pushToken = token;
          },
        });
      } catch {
        stopPush = null;
      }
    };

    /**
     * Detach the push listeners and unregister the device from the relay, so a
     * phone that has left this account stops receiving its pages. Called on
     * every path out of a session (sign-out, switch account, expired session).
     */
    const stopPushIfAny = async (): Promise<void> => {
      const s = stopPush;
      stopPush = null;
      if (s) {
        try {
          await s();
        } catch {
          // already stopped, or the relay is unreachable: sign out regardless
        }
      }
    };

    // ───────────── auth machine ─────────────
    const toSignin = (patch: Partial<AppState> = {}): void => {
      stopPolling();
      // Unregister from the relay first; it needs the device token, not the
      // session, so it finishes fine after the session is cleared below.
      void stopPushIfAny();
      live = null;
      set({
        ...clearedData(),
        auth: 'signin',
        authStep: null,
        session: null,
        login: { ...get().login, password: '' },
        ...patch,
      });
    };

    const sessionExpired = async (): Promise<void> => {
      await deps.secure.clear().catch(() => undefined);
      toSignin({ authError: AUTH_ERROR.expired });
    };

    /** Everything after a valid session: host-group check, first load, polling, push. */
    const afterAuth = async (): Promise<void> => {
      const mine = live;
      if (!mine) return;
      set({ auth: 'loading', authStep: 'groups', authError: null });
      const groups = await mine.client.getHostGroups();
      if (live !== mine) return;
      if (groups.length === 0) {
        set({ hostGroups: [], auth: 'denied', authStep: null, accessRequested: false });
        return;
      }
      set({ hostGroups: groups });
      await loadAll();
      if (live !== mine) return;
      set({ auth: 'app', authStep: null, accessRequested: false });
      startPolling();
      void startPushIfNative();
    };

    const loadAll = async (): Promise<void> => {
      const mine = live;
      if (!mine) return;
      const c = mine.client;
      const now = deps.now();
      const [problems, hosts, users, events] = await Promise.all([
        c.getProblems(),
        c.getHosts(),
        c.getUsers().catch((): User[] => []),
        c.getEvents(safeStartOfToday(now)).catch(() => []),
      ]);
      if (live !== mine) return;
      const windows = await maintenanceWindowsFor(c, hosts);
      if (live !== mine) return;
      set({
        problems,
        hosts,
        users,
        events,
        ...windows,
        now,
        conn: { live: true, lastOk: now, lastError: null, refreshing: false },
      });
      outageNotified = false;
      const s = get();
      // Seed one board per host group on the very first load only. Once the
      // marker is set an empty list means "the user deleted them" and stays so.
      if (!s.demo.enabled && !boardsSeeded && s.boards.length === 0 && s.hostGroups.length > 0) {
        try {
          setBoards(boardsPerGroup(s.hostGroups));
        } catch {
          // model not available yet: leave boards empty
        }
      }
    };

    const resume = async (): Promise<void> => {
      set({ auth: 'loading', authStep: 'groups', authError: null });
      const sessionid = await deps.secure.get().catch(() => null);
      const { login, demo } = get();
      if (!sessionid || (!demo.enabled && !login.server)) {
        toSignin();
        return;
      }
      try {
        live = deps.clientFactory({
          server: demo.enabled ? DEMO_SERVER : login.server,
          sessionid,
          demo: demo.enabled ? { scenario: demo.scenario } : null,
        });
        const session = await live.client.resume(sessionid);
        if (!session) {
          await deps.secure.clear().catch(() => undefined);
          toSignin();
          return;
        }
        set({ session });
        await afterAuth();
      } catch (e) {
        if (isNotAuthorised(e)) {
          await sessionExpired();
          return;
        }
        // Network trouble: keep the keychain session for next launch, explain, and let the user retry.
        toSignin({ authError: describeAuthError(e, live?.mode) });
      }
    };

    // ───────────── writes ─────────────
    const write = async (op: WriteOp): Promise<void> => {
      const mine = live;
      if (!mine) return;
      // Only the rows this write touches are remembered, so a failure cannot
      // roll back a poll or another optimistic write that landed in between.
      const eventids = op.eventids ?? [];
      const hostids = op.hostids ?? [];
      const problemSnaps = snapshotRows(get().problems, eventids, (p) => p.eventid);
      const hostSnaps = snapshotRows(get().hosts, hostids, (h) => h.hostid);
      set(op.patch(get()));
      try {
        await op.call(mine.client);
      } catch (e) {
        if (live !== mine) return;
        if (isNotAuthorised(e)) {
          await sessionExpired();
          return;
        }
        const now = get();
        const revert: Partial<Pick<AppState, 'problems' | 'hosts'>> = {};
        if (eventids.length > 0)
          revert.problems = restoreRows(now.problems, problemSnaps, (p) => p.eventid);
        if (hostids.length > 0) revert.hosts = restoreRows(now.hosts, hostSnaps, (h) => h.hostid);
        set(revert);
        pushToast({
          text: WRITE_TOAST.failed,
          action: { label: 'Retry', run: () => void write(op) },
        });
        return;
      }
      if (live !== mine) return;
      pushToast(op.toast);
      void pollProblems();
      if (op.refetch === 'both') void pollHosts();
    };

    const findProblem = (eventid: string): Problem | undefined =>
      get().problems.find((p) => p.eventid === eventid);
    const findHost = (hostid: string): Host | undefined =>
      get().hosts.find((h) => h.hostid === hostid);

    // ───────────── host detail ─────────────
    const emptyDetail = (): HostDetailData => ({
      items: [],
      latest: [],
      metric: null,
      uptime30d: null,
      lastSeen: null,
      loadedAt: 0,
      loading: true,
      error: null,
    });

    const setDetail = (hostid: string, detail: HostDetailData): void =>
      set({ hostDetail: { ...get().hostDetail, [hostid]: detail } });

    // ───────────── the store ─────────────
    return {
      ...initialState(deps.now()),

      // lifecycle
      async boot() {
        autoUnlockFired = false;
        const st = deps.storage;
        const [login, biometrics, demo, prefs, kinds, persistSession] = await Promise.all([
          st.loadLogin().catch(() => ({ server: '', username: '' })),
          st.loadBiometrics().catch(() => false),
          st.loadDemo().catch(() => ({ enabled: false, scenario: 'degraded' as DemoScenario })),
          st.loadPrefs().catch(() => DEFAULT_PREFS),
          st.loadKinds().catch(() => null),
          st.loadPersistSession().catch(() => false),
        ]);
        // Point the session store at the right place BEFORE reading the session,
        // or a persisted one would be missed on the launch that matters.
        await deps.secure.setPersistent(persistSession).catch(() => undefined);
        const boards = await st.loadBoards(demo.enabled).catch(() => null);
        // Anything already written counts as seeded, so installs that predate
        // the marker do not regenerate boards after the user cleared them.
        boardsSeeded =
          boards !== null || (await st.loadBoardsSeeded(demo.enabled).catch(() => false));
        set({
          login: { server: login.server, username: login.username, password: '' },
          biometrics,
          persistSession,
          demo,
          prefs,
          kinds: kinds && kinds.length > 0 ? kinds : DEFAULT_KINDS,
          boards: boards ?? (demo.enabled ? deps.demoBoards : []),
        });

        const sessionid = await deps.secure.get().catch(() => null);
        if (!sessionid || (!demo.enabled && !login.server)) {
          if (demo.enabled) {
            // A stale demo flag without a session: come back as a normal sign-in.
            const real = await st.loadBoards(false).catch(() => null);
            boardsSeeded = real !== null || (await st.loadBoardsSeeded(false).catch(() => false));
            set({ demo: { ...demo, enabled: false }, boards: real ?? [] });
            void st.saveDemo({ enabled: false, scenario: demo.scenario }).catch(() => undefined);
          }
          set({ auth: 'signin', authStep: null });
          return;
        }
        if (biometrics && (await deps.biometrics.available().catch(() => false))) {
          set({ auth: 'locked', authStep: null });
          return;
        }
        await resume();
      },

      async unlock() {
        if (get().auth !== 'locked') return;
        const ok = await deps.biometrics.authenticate().catch(() => false);
        if (!ok) return;
        await resume();
      },

      async autoUnlock() {
        if (autoUnlockFired || get().auth !== 'locked') return;
        autoUnlockFired = true;

        const prompt = async (): Promise<void> => {
          // The state can have moved on while we waited for the app to come
          // to the front - a manual Unlock, or a sign-out from the locked screen.
          if (get().auth !== 'locked') return;
          await get().unlock();
        };

        // iOS refuses a LocalAuthentication prompt raised before the app is
        // frontmost, and that refusal is indistinguishable from the user
        // cancelling - so a prompt fired too early would silently consume the
        // single attempt and leave the user staring at the button anyway.
        if (deps.visibility.isVisible()) {
          await prompt();
          return;
        }
        const stop = deps.visibility.subscribe((visible) => {
          if (!visible) return;
          stop();
          void prompt();
        });
      },

      // auth
      setLoginField(field, value) {
        set({ login: { ...get().login, [field]: value }, authError: null });
      },

      async setPersistSession(enabled) {
        set({ persistSession: enabled });
        // Move any live session into the chosen store before recording the
        // choice, so a failure here cannot leave the token in the wrong place.
        await deps.secure.setPersistent(enabled).catch(() => undefined);
        await deps.storage.savePersistSession(enabled).catch(() => undefined);
      },

      async signIn() {
        const s = get();
        if (s.auth === 'authenticating' || s.auth === 'loading') return;
        const server = s.login.server.trim();
        const username = s.login.username.trim();
        const password = s.login.password;
        // The demo account opens demo mode with the server box left EMPTY, so
        // the app can be reviewed without handing out a real Zabbix server.
        // startDemo() is the single entry point - it also loads the demo
        // boards, which signing in straight through here would skip.
        if (!s.demo.enabled && !server && isDemoCredentials(username, password)) {
          await get().startDemo(s.demo.scenario);
          return;
        }
        if (!server || !username || !password) {
          set({ authError: AUTH_ERROR.fields });
          return;
        }
        // Typing the demo placeholder server (e.g. to try the "denied" account) selects the demo transport too.
        const demo = s.demo.enabled || isDemoServer(server);
        set({
          auth: 'authenticating',
          authStep: 'login',
          authError: null,
          ...(demo && !s.demo.enabled ? { demo: { ...s.demo, enabled: true } } : {}),
        });
        let mine: SessionClient;
        try {
          mine = deps.clientFactory({ server, demo: demo ? { scenario: s.demo.scenario } : null });
        } catch {
          set({ auth: 'signin', authStep: null, authError: AUTH_ERROR.server });
          return;
        }
        live = mine;
        try {
          const session: Session = await mine.client.login(username, password);
          if (live !== mine) return;
          // Persisting the session must NOT be able to fail the sign-in. The
          // login above already succeeded, so throwing here would discard a
          // valid session, bounce the user back to the sign-in screen, and -
          // because a keychain error matches none of describeAuthError's
          // branches - tell them the address is not a Zabbix server. Every
          // other persistence call below is deliberately non-fatal; this one
          // simply never got the same treatment. Losing the keychain costs
          // persistence, not access.
          let persisted = true;
          try {
            await deps.secure.set(session.sessionid);
          } catch {
            persisted = false;
          }
          if (demo) {
            void deps.storage
              .saveDemo({ enabled: true, scenario: s.demo.scenario })
              .catch(() => undefined);
          } else {
            void deps.storage
              .saveLogin({ server: session.server, username })
              .catch(() => undefined);
            void deps.storage
              .saveDemo({ enabled: false, scenario: s.demo.scenario })
              .catch(() => undefined);
          }
          // The password has done its job; only the session id is kept (in the keychain).
          set({
            session,
            login: { server: demo ? server : session.server, username, password: '' },
          });
          if (!demo && deps.isNative()) {
            const available = await deps.biometrics.available().catch(() => false);
            set({ biometrics: available });
            void deps.storage.saveBiometrics(available).catch(() => undefined);
          }
          await afterAuth();
          // Told only after the app has settled, so it reads as a notice about
          // this device rather than as a sign-in failure.
          if (!persisted) get().showToast(AUTH_ERROR.storageNotPersisted);
        } catch (e) {
          if (live !== mine) return;
          live = null;
          set({ auth: 'signin', authStep: null, authError: describeAuthError(e, mine.mode) });
        }
      },

      async signOut() {
        const c = client();
        const wasDemo = get().demo.enabled;
        stopPolling();
        await stopPushIfAny();
        if (c) {
          try {
            await c.logout();
          } catch {
            // the session may already be gone; sign out locally regardless
          }
        }
        await deps.secure.clear().catch(() => undefined);
        const scenario = get().demo.scenario;
        void deps.storage.saveDemo({ enabled: false, scenario }).catch(() => undefined);
        const login = wasDemo
          ? await deps.storage.loadLogin().catch(() => ({ server: '', username: '' }))
          : get().login;
        let boards = get().boards;
        if (wasDemo) {
          // Back to the real account: its boards and its own seeded marker.
          const real = await deps.storage.loadBoards(false).catch(() => null);
          boardsSeeded =
            real !== null || (await deps.storage.loadBoardsSeeded(false).catch(() => false));
          boards = real ?? [];
        }
        toSignin({
          authError: null,
          accessRequested: false,
          demo: { enabled: false, scenario },
          login: { server: login.server, username: login.username, password: '' },
          boards,
        });
      },

      switchAccount() {
        const c = client();
        if (c) void c.logout().catch(() => undefined);
        void deps.secure.clear().catch(() => undefined);
        const scenario = get().demo.scenario;
        void deps.storage.saveDemo({ enabled: false, scenario }).catch(() => undefined);
        toSignin({ authError: null, accessRequested: false, demo: { enabled: false, scenario } });
      },

      async requestAccess() {
        const s = get();
        const text = buildAccessRequest({
          username: s.session?.username ?? s.login.username,
          displayName: s.session?.displayName ?? s.login.username,
          server: s.session?.server ?? s.login.server,
          now: deps.now(),
        });
        const ok = await deps.clipboard.copy(text);
        set({ accessRequested: true });
        pushToast({ text: ok ? ACCESS_REQUEST_TOAST : ACCESS_REQUEST_FAILED_TOAST });
      },

      // demo
      async startDemo(scenario = 'degraded') {
        const saved = await deps.storage.loadBoards(true).catch(() => null);
        const boards = saved ?? deps.demoBoards;
        boardsSeeded =
          saved !== null || (await deps.storage.loadBoardsSeeded(true).catch(() => false));
        set({
          demo: { enabled: true, scenario },
          boards,
          login: {
            server: DEMO_SERVER,
            username: DEMO_LOGIN.username,
            password: DEMO_LOGIN.password,
          },
          authError: null,
        });
        await get().signIn();
      },

      async setDemoScenario(scenario) {
        const demo = get().demo;
        set({ demo: { ...demo, scenario } });
        void deps.storage.saveDemo({ enabled: demo.enabled, scenario }).catch(() => undefined);
        live?.demo?.setScenario(scenario);
        await get().refresh();
      },

      // navigation
      setTab(tab: Tab) {
        set({ tab, stack: [] });
        // A tab switch is a fresh start: no stale search results hiding the
        // headline, and no severity narrowing left over from a Status tap.
        // Clearing `severity` here is what keeps it transient - showSeverity
        // sets it after calling through, so arriving by tap still works.
        ui({ sheet: null, messageDraft: '', query: '', severity: null });
      },
      push(entry: StackEntry) {
        set({ stack: [...get().stack, entry] });
        ui({ sheet: null, messageDraft: '' });
      },
      pop() {
        set({ stack: get().stack.slice(0, -1) });
        ui({ sheet: null, messageDraft: '' });
      },
      openProblem(eventid) {
        get().push({ type: 'problem', id: eventid });
      },
      async lookupResolved(eventid) {
        const existing = get().resolvedLookup;
        // Already asked about this one - don't re-fetch on every re-render.
        if (existing !== null && existing.eventid === eventid) return;
        const mine = live;
        if (mine === null) {
          set({ resolvedLookup: { eventid, status: 'error', events: [] } });
          return;
        }
        set({ resolvedLookup: { eventid, status: 'loading', events: [] } });
        try {
          const events = await mine.client.getEventsByIds([eventid]);
          if (live !== mine) return;
          // Guard against a second deep link overtaking this one in flight.
          if (get().resolvedLookup?.eventid !== eventid) return;
          set({
            resolvedLookup: {
              eventid,
              // Zabbix answered with nothing: housekeeping has deleted the
              // event, or this user has no permission to it. Not an error.
              status: events.length === 0 ? 'missing' : 'ready',
              events,
            },
          });
        } catch {
          if (live !== mine) return;
          if (get().resolvedLookup?.eventid !== eventid) return;
          set({ resolvedLookup: { eventid, status: 'error', events: [] } });
        }
      },
      openHost(hostid) {
        get().push({ type: 'host', id: hostid });
      },
      openBoard(id) {
        get().push({ type: 'board', id });
      },
      openBoardEditor(id) {
        get().push({ type: 'boardEdit', id });
      },
      goToProblems(filter: Filter = 'active') {
        set({ tab: 'problems', stack: [] });
        ui({ filter, sheet: null, messageDraft: '', severity: null });
      },

      showSeverity(key) {
        set({ tab: 'problems', stack: [] });
        ui({ severity: key, sheet: null, messageDraft: '', query: '' });
      },
      clearSeverity() {
        ui({ severity: null });
      },

      // ui
      setFilter(filter) {
        ui({ filter });
      },
      setQuery(query) {
        ui({ query });
      },
      openSheet(sheet) {
        ui({ sheet });
      },
      closeSheet() {
        ui({ sheet: null, messageDraft: '' });
      },
      showToast(text, undo) {
        pushToast(undo ? { text, undo } : { text });
      },
      dismissToast() {
        if (toastTimer !== null) clearTimeout(toastTimer);
        toastTimer = null;
        ui({ toast: null });
      },
      showBanner,
      dismissBanner() {
        if (bannerTimer !== null) clearTimeout(bannerTimer);
        bannerTimer = null;
        ui({ banner: null });
      },
      openFromBanner() {
        const banner = get().ui.banner;
        if (bannerTimer !== null) clearTimeout(bannerTimer);
        bannerTimer = null;
        set({
          tab: 'problems',
          stack: banner?.eventid ? [{ type: 'problem', id: banner.eventid }] : [],
        });
        ui({ banner: null, sheet: null, messageDraft: '' });
      },
      setMessageDraft(text) {
        ui({ messageDraft: text });
      },

      // data
      async refresh() {
        const mine = live;
        if (!mine || get().auth !== 'app') return;
        conn({ refreshing: true });
        try {
          await runPoll(async (c) => {
            const [problems, hosts, events] = await Promise.all([
              c.getProblems(),
              c.getHosts(),
              c.getEvents(safeStartOfToday(deps.now())),
            ]);
            return {
              problems,
              hosts,
              events,
              ...(await maintenanceWindowsFor(c, hosts)),
              now: deps.now(),
            };
          });
        } finally {
          if (live === mine) conn({ refreshing: false });
        }
      },

      async loadHostDetail(hostid) {
        const c = client();
        if (!c) return;
        const now = deps.now();
        const cached = get().hostDetail[hostid];
        if (
          cached &&
          !cached.loading &&
          !cached.error &&
          now - cached.loadedAt < HOST_DETAIL_CACHE_SECONDS
        )
          return;
        if (cached?.loading) return;
        setDetail(hostid, { ...(cached ?? emptyDetail()), loading: true, error: null });
        const mine = live;
        try {
          const items: Item[] = await c.getItems(hostid);
          const host = findHost(hostid);
          let kind = OTHER_KIND;
          try {
            kind = host ? kindOf(host, get().kinds) : OTHER_KIND;
          } catch {
            kind = OTHER_KIND;
          }
          const latest = pickLatest(kind, items);
          const metricItem = pickMetric(latest, items);
          const ping = pickPingItem(items);
          const [points, trends] = await Promise.all([
            metricItem
              ? c.getHistory(metricItem, now - 24 * 3600, now, 200).catch(() => [])
              : Promise.resolve([]),
            ping
              ? c.getTrends(ping, now - 30 * 24 * 3600, now).catch(() => [])
              : Promise.resolve([]),
          ]);
          if (live !== mine) return;
          setDetail(hostid, {
            items,
            latest,
            metric: metricItem ? { item: metricItem, points } : null,
            uptime30d: ping ? uptimeFromTrends(trends) : null,
            lastSeen: lastSeen(items),
            loadedAt: now,
            loading: false,
            error: null,
          });
        } catch (e) {
          if (live !== mine) return;
          if (isNotAuthorised(e)) {
            await sessionExpired();
            return;
          }
          setDetail(hostid, {
            ...(get().hostDetail[hostid] ?? emptyDetail()),
            loading: false,
            error: messageOf(e),
          });
        }
      },

      // writes
      async acknowledge(eventid) {
        if (!findProblem(eventid)) return;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: ackPatch(s.problems, eventid, actorFromSession(s.session), deps.now()),
          }),
          call: (c) => c.acknowledge([eventid]),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.acknowledged, undo: () => void get().unacknowledge(eventid) },
        });
      },

      async unacknowledge(eventid) {
        if (!findProblem(eventid)) return;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: unackPatch(s.problems, eventid, actorFromSession(s.session), deps.now()),
          }),
          call: (c) => c.unacknowledge([eventid]),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.unacknowledged },
        });
      },

      async addMessage(eventid, text) {
        const message = text.trim();
        if (!message || !findProblem(eventid)) return;
        ui({ messageDraft: '' });
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: messagePatch(
              s.problems,
              eventid,
              message,
              actorFromSession(s.session),
              deps.now(),
            ),
          }),
          call: (c) => c.addMessage([eventid], message),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.message },
        });
      },

      async changeSeverity(eventid, severity: Severity) {
        const p = findProblem(eventid);
        if (!p || p.severity === severity) return;
        const previous = p.severity;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: severityPatch(
              s.problems,
              eventid,
              severity,
              actorFromSession(s.session),
              deps.now(),
            ),
          }),
          call: (c) => c.changeSeverity([eventid], severity),
          refetch: 'problems',
          toast: {
            text: WRITE_TOAST.severity(severityLabel(severity)),
            undo: () => void get().changeSeverity(eventid, previous),
          },
        });
      },

      async suppress(eventid, until, label) {
        if (!findProblem(eventid)) return;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: suppressPatch(
              s.problems,
              eventid,
              until,
              actorFromSession(s.session),
              deps.now(),
            ),
          }),
          call: (c) => c.suppress([eventid], until ?? 0),
          refetch: 'problems',
          toast: {
            text: WRITE_TOAST.suppressed(label),
            undo: () => void get().unsuppress(eventid),
          },
        });
      },

      async unsuppress(eventid) {
        if (!findProblem(eventid)) return;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: unsuppressPatch(s.problems, eventid, actorFromSession(s.session), deps.now()),
          }),
          call: (c) => c.unsuppress([eventid]),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.unsuppressed },
        });
      },

      async closeProblem(eventid) {
        if (!findProblem(eventid)) return;
        const top = get().stack[get().stack.length - 1];
        if (top && top.type === 'problem' && top.id === eventid) get().pop();
        await write({
          eventids: [eventid],
          patch: (s) => ({ problems: closePatch(s.problems, eventid) }),
          call: (c) => c.close([eventid]),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.closed },
        });
      },

      async assign(eventid, user: User) {
        if (!findProblem(eventid)) return;
        await write({
          eventids: [eventid],
          patch: (s) => ({
            problems: assignPatch(
              s.problems,
              eventid,
              user,
              actorFromSession(s.session),
              deps.now(),
            ),
          }),
          call: (c) => c.assign([eventid], user),
          refetch: 'problems',
          toast: { text: WRITE_TOAST.assigned(user.displayName) },
        });
      },

      async startMaintenance(hostid, till, label) {
        const host = findHost(hostid);
        if (!host) return;
        const since = deps.now();
        const end = till ?? since + FAR_FUTURE_SECONDS;
        const actor = actorFromSession(get().session).displayName;
        await write({
          hostids: [hostid],
          patch: (s) => ({ hosts: maintenancePatch(s.hosts, hostid, since) }),
          call: async (c) => {
            const m = await c.createMaintenance(
              { hostid: host.hostid, name: host.name },
              { since, till: end, actor },
            );
            // Keep the window, not just its id: it carries the end time
            // host.get never returns, so the tag can read "· 4 hours" at once.
            set({
              hosts: maintenancePatch(get().hosts, hostid, since, m.maintenanceid),
              maintenances: { ...get().maintenances, [m.maintenanceid]: m },
            });
          },
          refetch: 'both',
          toast: {
            text: WRITE_TOAST.maintenanceCreated(label),
            undo: () => void get().endMaintenance(hostid),
          },
        });
      },

      async endMaintenance(hostid) {
        const c = client();
        if (!c) return;
        let host = findHost(hostid);
        if (!host) return;
        if (!host.maintenanceid || host.maintenanceid === LOCAL_MAINTENANCE_ID) {
          // The id is not known yet (optimistic create or stale list): ask Zabbix first.
          try {
            set({ hosts: await c.getHosts() });
          } catch {
            // fall through: the check below handles a still-unknown id
          }
          host = findHost(hostid);
        }
        const maintenanceid = host?.maintenanceid;
        if (!host || !maintenanceid || maintenanceid === LOCAL_MAINTENANCE_ID) {
          pushToast({ text: 'No maintenance to end on this host' });
          return;
        }
        await write({
          hostids: [hostid],
          patch: (s) => ({ hosts: endMaintenancePatch(s.hosts, hostid) }),
          // maintenance.update replaces the host list, so it has to be sent.
          call: (cl) => cl.endMaintenance(maintenanceid, [hostid]),
          refetch: 'both',
          toast: { text: WRITE_TOAST.maintenanceEnded },
        });
      },

      // boards
      addBoard() {
        const board = newBoard(boardId(`board-${Date.now()}`));
        setBoards([...get().boards, board]);
        get().push({ type: 'boardEdit', id: board.id });
      },
      updateBoard(id, patch) {
        setBoards(get().boards.map((b) => (b.id === id ? { ...b, ...patch, id } : b)));
      },
      deleteBoard(id) {
        const s = get();
        const board = s.boards.find((b) => b.id === id);
        if (!board) return;
        setBoards(s.boards.filter((b) => b.id !== id));
        const top = s.stack[s.stack.length - 1];
        if (top && (top.type === 'boardEdit' || top.type === 'board') && top.id === id) get().pop();
        pushToast({ text: `Board "${board.name}" deleted` });
      },
      resetBoardsPerGroup() {
        const previous = get().boards;
        const next = boardsPerGroup(get().hostGroups);
        setBoards(next);
        pushToast({
          text: `${next.length} boards · one per host group`,
          undo: () => setBoards(previous),
        });
      },
      async exportBoards() {
        await exportJson(serializeBoards(get().boards), BOARDS_FILENAME, BOARDS_EXPORT_FAILED, () =>
          get().exportBoards(),
        );
      },
      importBoards(json) {
        try {
          const boards = parseBoardsFile(json);
          setBoards(boards);
          pushToast({ text: `${boards.length} boards imported` });
        } catch (e) {
          pushToast({ text: messageOf(e) || "Couldn't read that boards file" });
        }
      },

      // device kinds
      setKinds(kinds) {
        applyKinds(kinds);
      },
      resetKinds() {
        const previous = get().kinds;
        applyKinds(DEFAULT_KINDS);
        pushToast({
          text: `${DEFAULT_KINDS.length} device kinds · defaults restored`,
          undo: () => applyKinds(previous),
        });
      },
      async exportKinds() {
        await exportJson(serializeKinds(get().kinds), KINDS_FILENAME, KINDS_EXPORT_FAILED, () =>
          get().exportKinds(),
        );
      },
      importKinds(json) {
        try {
          const kinds = parseKindsFile(json);
          applyKinds(kinds);
          pushToast({ text: `${kinds.length} device kinds imported` });
        } catch (e) {
          pushToast({ text: messageOf(e) || "Couldn't read that kinds file" });
        }
      },

      // preferences
      toggleNotif(key: SeverityKey) {
        const prefs = get().prefs;
        savePrefs({ ...prefs, notif: { ...prefs.notif, [key]: !prefs.notif[key] } });
      },
      setPrefs(patch) {
        savePrefs({ ...get().prefs, ...patch });
      },
      previewNotification() {
        /** The in-app preview: a banner for a real problem, or a demo one. */
        const previewInApp = (): void => {
          const active = get()
            .problems.filter((p) => !p.suppressed && !(hostOf(p)?.inMaintenance ?? false))
            .sort((a, b) => b.severity - a.severity || b.clock - a.clock);
          const candidate = active.find((p) => p.severity >= 4) ?? active[0];
          if (candidate) {
            showBanner(bannerFor(candidate));
            return;
          }
          const demo = live?.demo;
          if (get().demo.enabled && demo) {
            const { eventid } = demo.injectProblem();
            void get()
              .refresh()
              .then(() => {
                const p = findProblem(eventid);
                showBanner(
                  p
                    ? bannerFor(p)
                    : {
                        eventid,
                        title: `${severityLabel(5)} — Demo`,
                        body: 'A new problem was injected into the demo data',
                        severity: 5,
                      },
                );
              });
            return;
          }
          pushToast({ text: 'No active problems to preview' });
        };

        // On a phone with push running, the button sends a REAL push to this
        // device through the relay (POST /devices/:token/test), at the highest
        // severity that is switched on, so it exercises delivery, Focus and the
        // force-quit path - none of which an in-app banner can show. The relay
        // applies this device's switches, so the answer is a truthful preview
        // even when it is "nothing".
        const relayUrl = deps.env.pushRelayUrl;
        const token = pushToken;
        if (deps.isNative() && relayUrl && token && deps.requestTestPush) {
          const on = SEVERITY_KEYS.find((k) => get().prefs.notif[k]);
          if (!on) {
            pushToast({
              text: 'Every severity is switched off — a real alert would not notify either',
            });
            return;
          }
          const severity = SEVERITY_OF_KEY[on];
          const label = SEV_KEY_LABEL[on];
          void deps.requestTestPush(relayUrl, token, severity).then((r) => {
            if (!r) {
              pushToast({
                text: 'Could not reach the push relay — showing an in-app preview instead',
              });
              previewInApp();
              return;
            }
            if (r.suppressed) {
              pushToast({ text: `Not sent: the relay applied your ${label} switch to this phone` });
              return;
            }
            if (r.sent === 0) {
              pushToast({
                text: 'The relay accepted the request but the push failed — check its log',
              });
              return;
            }
            pushToast({
              text: `Test push sent as ${label} — it arrives in a moment. Force-quit the app first to test that path too.`,
            });
          });
          return;
        }
        previewInApp();
      },

      // external
      async openInZabbix(url) {
        await deps.openExternal(url);
      },
      problemLink(eventid) {
        const p = findProblem(eventid);
        const c = client();
        return p && c ? c.links.problem(p) : null;
      },
      /**
       * The same deep link for an event that is no longer an open problem, and
       * so is not in `problems` for `problemLink` to find.
       *
       * The caller supplies the triggerid because the caller already holds the
       * resolved event - from today's timeline or from the on-demand lookup.
       * Re-deriving it here would mean choosing between those two sources a
       * second time, and getting that choice wrong is what made build 35's
       * attempt work only for the fetched half.
       */
      eventLink(eventid, triggerid) {
        const c = client();
        if (!c || triggerid === null || eventid === '') return null;
        return c.links.problem({ eventid, triggerid });
      },
      hostLink(hostid) {
        const h = findHost(hostid);
        const c = client();
        return h && c ? c.links.host(h) : null;
      },
    };
  });
}
