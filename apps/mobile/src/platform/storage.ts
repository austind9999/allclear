/**
 * Local persistence for user data that is NOT secret: boards, kind rules,
 * preferences, the remembered server + username, the biometrics flag and the
 * demo flag. Backed by @capacitor/preferences (UserDefaults / SharedPreferences
 * on device, localStorage on the web). The session id never goes here - see
 * secureStorage.ts.
 */
import { Preferences } from '@capacitor/preferences';
import { isCriticalSoundKey } from '@/model/sounds';
import type { Board, KindRule, Prefs } from '@/model/types';
import { DEFAULT_PREFS, SEVERITY_KEYS } from '@/model/types';
import type { DemoScenario } from '@/store/types';

/** The one primitive this module needs from the platform. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const preferencesStore: KeyValueStore = {
  async get(key) {
    const { value } = await Preferences.get({ key });
    return value;
  },
  async set(key, value) {
    await Preferences.set({ key, value });
  },
  async remove(key) {
    await Preferences.remove({ key });
  },
};

/** In-memory store for tests and as a last-resort fallback. */
export function memoryStore(
  seed: Record<string, string> = {},
): KeyValueStore & { dump(): Record<string, string> } {
  const map = new Map(Object.entries(seed));
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async remove(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map);
    },
  };
}

export const STORAGE_KEYS = {
  boards: 'allclear.boards',
  /** boards edited while in demo mode live apart so trying the demo never clobbers real boards */
  demoBoards: 'allclear.boards.demo',
  /**
   * Set once boards have been generated or saved for this mode. Without it an
   * empty board list is ambiguous: "nothing saved yet" (seed one board per host
   * group) versus "the user deleted every board" (leave it empty).
   */
  boardsSeeded: 'allclear.boards.seeded',
  demoBoardsSeeded: 'allclear.boards.demo.seeded',
  kinds: 'allclear.kinds',
  prefs: 'allclear.prefs',
  login: 'allclear.login',
  biometrics: 'allclear.biometrics',
  demo: 'allclear.demo',
  /** User chose to keep the session across launches (web builds; see secureStorage). */
  persistSession: 'allclear.session.persist',
} as const;

export interface PersistedLogin {
  server: string;
  username: string;
}

export interface PersistedDemo {
  enabled: boolean;
  scenario: DemoScenario;
}

export interface AppStorage {
  loadBoards(demo: boolean): Promise<Board[] | null>;
  saveBoards(boards: Board[], demo: boolean): Promise<void>;
  /** Have boards ever been generated or saved for this mode? */
  loadBoardsSeeded(demo: boolean): Promise<boolean>;
  saveBoardsSeeded(demo: boolean): Promise<void>;
  loadKinds(): Promise<KindRule[] | null>;
  saveKinds(kinds: KindRule[]): Promise<void>;
  loadPrefs(): Promise<Prefs>;
  savePrefs(prefs: Prefs): Promise<void>;
  loadLogin(): Promise<PersistedLogin>;
  saveLogin(login: PersistedLogin): Promise<void>;
  loadBiometrics(): Promise<boolean>;
  saveBiometrics(enabled: boolean): Promise<void>;
  /** Whether the session should survive closing the app (web builds). */
  loadPersistSession(): Promise<boolean>;
  savePersistSession(enabled: boolean): Promise<void>;
  loadDemo(): Promise<PersistedDemo>;
  saveDemo(demo: PersistedDemo): Promise<void>;
}

// ───────────────────────────── validation (defensive; never throw on stored junk) ─────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

function parseJson(raw: string | null): unknown {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function toBoard(v: unknown): Board | null {
  if (!isRecord(v)) return null;
  if (typeof v.id !== 'string' || typeof v.name !== 'string') return null;
  const board: Board = {
    id: v.id,
    name: v.name,
    groups: isStringArray(v.groups) ? v.groups : [],
    kinds: isStringArray(v.kinds) ? v.kinds : [],
    air: v.air === true,
  };
  if (typeof v.pattern === 'string' && v.pattern.length > 0) board.pattern = v.pattern;
  return board;
}

function toBoards(v: unknown): Board[] | null {
  const list = isRecord(v) && Array.isArray(v.boards) ? v.boards : v;
  if (!Array.isArray(list)) return null;
  return list.map(toBoard).filter((b): b is Board => b !== null);
}

function toKinds(v: unknown): KindRule[] | null {
  const list = isRecord(v) && Array.isArray(v.kinds) ? v.kinds : v;
  if (!Array.isArray(list)) return null;
  const rules: KindRule[] = [];
  for (const r of list) {
    if (isRecord(r) && typeof r.kind === 'string' && typeof r.pattern === 'string') {
      rules.push({ kind: r.kind, pattern: r.pattern });
    }
  }
  return rules;
}

/** Merge stored prefs over the defaults so new keys pick up their default. */
export function toPrefs(v: unknown): Prefs {
  const out: Prefs = {
    ...DEFAULT_PREFS,
    notif: { ...DEFAULT_PREFS.notif },
  };
  if (!isRecord(v)) return out;
  if (isRecord(v.notif)) {
    for (const k of SEVERITY_KEYS) {
      const val = v.notif[k];
      if (typeof val === 'boolean') out.notif[k] = val;
    }
  }
  // A `quietHours` block written by an older build may still be in storage.
  // It is simply not copied over: silencing by time of day is the phone's
  // Focus mode now, not an app setting.
  if (typeof v.showEmptyBoards === 'boolean') out.showEmptyBoards = v.showEmptyBoards;
  // An unknown key - an older build, a hand-edited file - falls back to the
  // default rather than being stored, because the relay would answer silence.
  if (isCriticalSoundKey(v.criticalSound)) out.criticalSound = v.criticalSound;
  if (typeof v.pollSeconds === 'number' && v.pollSeconds >= 5) out.pollSeconds = v.pollSeconds;
  if (typeof v.hostsPollSeconds === 'number' && v.hostsPollSeconds >= 30) {
    out.hostsPollSeconds = v.hostsPollSeconds;
  }
  return out;
}

const SCENARIOS: readonly DemoScenario[] = ['all-clear', 'degraded', 'major'];
const isScenario = (v: unknown): v is DemoScenario =>
  typeof v === 'string' && (SCENARIOS as readonly string[]).includes(v);

export function createAppStorage(kv: KeyValueStore = preferencesStore): AppStorage {
  const boardsKey = (demo: boolean): string =>
    demo ? STORAGE_KEYS.demoBoards : STORAGE_KEYS.boards;
  const seededKey = (demo: boolean): string =>
    demo ? STORAGE_KEYS.demoBoardsSeeded : STORAGE_KEYS.boardsSeeded;
  return {
    async loadBoards(demo) {
      return toBoards(parseJson(await kv.get(boardsKey(demo))));
    },
    async saveBoards(boards, demo) {
      await kv.set(boardsKey(demo), JSON.stringify({ version: 1, boards }));
    },
    async loadBoardsSeeded(demo) {
      return (await kv.get(seededKey(demo))) === '1';
    },
    async saveBoardsSeeded(demo) {
      await kv.set(seededKey(demo), '1');
    },
    async loadKinds() {
      return toKinds(parseJson(await kv.get(STORAGE_KEYS.kinds)));
    },
    async saveKinds(kinds) {
      await kv.set(STORAGE_KEYS.kinds, JSON.stringify({ version: 1, kinds }));
    },
    async loadPrefs() {
      return toPrefs(parseJson(await kv.get(STORAGE_KEYS.prefs)));
    },
    async savePrefs(prefs) {
      await kv.set(STORAGE_KEYS.prefs, JSON.stringify(prefs));
    },
    async loadLogin() {
      const v = parseJson(await kv.get(STORAGE_KEYS.login));
      return {
        server: isRecord(v) && typeof v.server === 'string' ? v.server : '',
        username: isRecord(v) && typeof v.username === 'string' ? v.username : '',
      };
    },
    async saveLogin(login) {
      // The password is never part of this object - see PersistedLogin.
      await kv.set(
        STORAGE_KEYS.login,
        JSON.stringify({ server: login.server, username: login.username }),
      );
    },
    async loadBiometrics() {
      return (await kv.get(STORAGE_KEYS.biometrics)) === '1';
    },
    async saveBiometrics(enabled) {
      await kv.set(STORAGE_KEYS.biometrics, enabled ? '1' : '0');
    },
    async loadPersistSession() {
      return (await kv.get(STORAGE_KEYS.persistSession)) === '1';
    },
    async savePersistSession(enabled) {
      await kv.set(STORAGE_KEYS.persistSession, enabled ? '1' : '0');
    },
    async loadDemo() {
      const v = parseJson(await kv.get(STORAGE_KEYS.demo));
      return {
        enabled: isRecord(v) && v.enabled === true,
        scenario: isRecord(v) && isScenario(v.scenario) ? v.scenario : 'degraded',
      };
    },
    async saveDemo(demo) {
      await kv.set(STORAGE_KEYS.demo, JSON.stringify(demo));
    },
  };
}
