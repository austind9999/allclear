import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '@/platform/storage';
import { DEFAULT_KINDS } from '@/model';
import {
  BOARDS_EXPORT_FAILED,
  KINDS_EXPORT_FAILED,
  createAppStore,
  TOAST_MS,
} from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { fakeClient } from './fakeClient';
import type { FakeClient } from './fakeClient';
import { flush, testDeps } from './testDeps';
import type { TestDeps } from './testDeps';

vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model')>();
  const { modelOverrides } = await import('./modelMock');
  return { ...actual, ...modelOverrides };
});

let store: AppStoreApi;
let client: FakeClient;
let deps: TestDeps;

beforeEach(async () => {
  client = fakeClient();
  deps = testDeps(client);
  store = createAppStore(deps);
  await store.getState().boot();
  store.getState().setLoginField('server', 'https://zabbix.example.com');
  store.getState().setLoginField('username', 'ada');
  store.getState().setLoginField('password', 'secret');
  await store.getState().signIn();
});

afterEach(async () => {
  await store.getState().signOut();
});

const storedBoardIds = (): string[] => {
  const raw = deps.kv.dump()[STORAGE_KEYS.boards];
  if (!raw) return [];
  const parsed = JSON.parse(raw) as { boards: { id: string }[] };
  return parsed.boards.map((b) => b.id);
};

describe('boards', () => {
  it('add / update / delete persist immediately and drive navigation', async () => {
    store.getState().setTab('settings');
    store.getState().addBoard();
    const s = store.getState();
    const added = s.boards[s.boards.length - 1]!;
    expect(added.name).toBe('New board');
    expect(s.stack).toEqual([{ type: 'boardEdit', id: added.id }]);
    await flush();
    expect(storedBoardIds()).toContain(added.id);

    store.getState().updateBoard(added.id, { name: 'Studio A', air: true, id: 'hacked' } as never);
    const updated = store.getState().boards.find((b) => b.id === added.id);
    expect(updated).toMatchObject({ id: added.id, name: 'Studio A', air: true });
    await flush();
    expect(deps.kv.dump()[STORAGE_KEYS.boards]).toContain('Studio A');

    store.getState().deleteBoard(added.id);
    await flush();
    expect(store.getState().boards.find((b) => b.id === added.id)).toBeUndefined();
    expect(store.getState().stack).toEqual([]);
    expect(store.getState().ui.toast?.text).toBe('Board "Studio A" deleted');
    expect(storedBoardIds()).not.toContain(added.id);
  });

  it('resetBoardsPerGroup replaces the boards and Undo restores the previous set', async () => {
    const custom = [
      { id: 'a', name: 'Alpha', groups: ['KXYZ'], kinds: [], air: true },
      { id: 'b', name: 'Beta', groups: ['Network', 'UPS'], kinds: [], air: false },
    ];
    store.getState().importBoards(JSON.stringify({ version: 1, boards: custom }));
    await flush();
    expect(storedBoardIds()).toEqual(['a', 'b']);

    store.getState().resetBoardsPerGroup();
    await flush();
    expect(store.getState().boards.map((b) => b.id)).toEqual(['g:KXYZ', 'g:Network', 'g:UPS']);
    expect(storedBoardIds()).toEqual(['g:KXYZ', 'g:Network', 'g:UPS']);
    const toast = store.getState().ui.toast;
    expect(toast?.text).toBe('3 boards · one per host group');

    toast?.undo?.();
    await flush();
    expect(store.getState().boards).toEqual(custom);
    expect(storedBoardIds()).toEqual(['a', 'b']);
  });

  it('exportBoards copies the serialised file; importBoards reports bad input', async () => {
    await store.getState().exportBoards();
    expect(deps.copied).toHaveLength(1);
    expect(JSON.parse(deps.copied[0]!)).toMatchObject({ version: 1 });
    expect(store.getState().ui.toast?.text).toBe('boards.json copied to the clipboard');

    const before = store.getState().boards;
    store.getState().importBoards('{"nope":true}');
    expect(store.getState().boards).toBe(before);
    expect(store.getState().ui.toast?.text).toBe('Not a boards file');
  });

  it('shares on native before falling back to the clipboard', async () => {
    deps.native.value = true;
    await store.getState().exportBoards();
    expect(deps.shared).toHaveLength(1);
    expect(deps.copied).toHaveLength(0);
  });

  it('downloads the file when the clipboard is refused', async () => {
    deps.clipboardFails.value = true;
    await store.getState().exportBoards();

    expect(deps.copied).toHaveLength(0);
    expect(deps.downloaded).toHaveLength(1);
    expect(deps.downloaded[0]!.filename).toBe('boards.json');
    expect(JSON.parse(deps.downloaded[0]!.text)).toMatchObject({ version: 1 });
    expect(store.getState().ui.toast?.text).toBe('boards.json downloaded');
    expect(store.getState().ui.toast?.action).toBeUndefined();
  });

  it('on native, a refused clipboard sends the file back to the share sheet', async () => {
    deps.native.value = true;
    deps.clipboardFails.value = true;
    let shareAttempts = 0;
    // Unavailable the first time (as navigator.share is on an old WebView), then offered again.
    deps.clipboard.share = async (text) => {
      shareAttempts++;
      if (shareAttempts === 1) return false;
      deps.shared.push(text);
      return true;
    };

    await store.getState().exportBoards();
    expect(shareAttempts).toBe(2);
    expect(deps.shared).toHaveLength(1);
    expect(deps.downloaded).toHaveLength(0);
    expect(store.getState().ui.toast?.text).toBe('boards.json shared');
  });

  it('offers Retry only when every route out failed', async () => {
    deps.clipboardFails.value = true;
    deps.downloadFails.value = true;
    await store.getState().exportBoards();

    const toast = store.getState().ui.toast;
    expect(toast?.text).toBe(BOARDS_EXPORT_FAILED);
    expect(toast?.action?.label).toBe('Retry');

    deps.clipboardFails.value = false;
    toast?.action?.run();
    await flush();
    expect(deps.copied).toHaveLength(1);
    expect(store.getState().ui.toast?.text).toBe('boards.json copied to the clipboard');
  });

  it('a deleted board set stays deleted across a restart (seeded marker)', async () => {
    // The first sign-in seeded one board per host group and recorded the marker.
    expect(store.getState().boards.map((b) => b.id)).toEqual(['g:KXYZ', 'g:Network', 'g:UPS']);
    await flush();
    expect(deps.kv.dump()[STORAGE_KEYS.boardsSeeded]).toBe('1');

    for (const b of [...store.getState().boards]) store.getState().deleteBoard(b.id);
    await flush();
    expect(store.getState().boards).toEqual([]);
    await store.getState().signOut();

    const second = createAppStore(
      testDeps(fakeClient(), { storage: deps.storage, secure: deps.secure }),
    );
    await second.getState().boot();
    second.getState().setLoginField('server', 'https://zabbix.example.com');
    second.getState().setLoginField('username', 'ada');
    second.getState().setLoginField('password', 'secret');
    await second.getState().signIn();

    expect(second.getState().auth).toBe('app');
    expect(second.getState().boards).toEqual([]);
    await second.getState().signOut();
  });

  it('boards survive a restart through storage', async () => {
    store
      .getState()
      .importBoards(
        JSON.stringify([{ id: 'x', name: 'Xray', groups: [], kinds: ['Switches'], air: false }]),
      );
    await flush();
    await store.getState().signOut();

    const second = createAppStore(
      testDeps(fakeClient(), { storage: deps.storage, secure: deps.secure }),
    );
    await second.getState().boot();
    expect(second.getState().boards).toEqual([
      { id: 'x', name: 'Xray', groups: [], kinds: ['Switches'], air: false },
    ]);
  });
});

describe('preferences', () => {
  it('toggles persist and merge', async () => {
    store.getState().toggleNotif('warning');
    store.getState().setPrefs({ pollSeconds: 60 });
    await flush();
    const p = store.getState().prefs;
    expect(p.notif.warning).toBe(true);
    expect(p.pollSeconds).toBe(60);
    const stored = JSON.parse(deps.kv.dump()[STORAGE_KEYS.prefs]!) as typeof p;
    expect(stored.notif.warning).toBe(true);
    expect(stored.pollSeconds).toBe(60);
  });

  it('previewNotification shows the worst active problem as a banner', () => {
    store.getState().previewNotification();
    const banner = store.getState().ui.banner;
    expect(banner).toMatchObject({
      eventid: 'e1',
      severity: 5,
      title: 'Disaster — KXYZ',
      body: 'kxyz-tx-01: Forward power low',
    });
    store.getState().openFromBanner();
    expect(store.getState().tab).toBe('problems');
    expect(store.getState().stack).toEqual([{ type: 'problem', id: 'e1' }]);
    expect(store.getState().ui.banner).toBeNull();
  });

  it('previewNotification toasts when nothing is active', async () => {
    client.data.problems = [];
    await store.getState().refresh();
    store.getState().previewNotification();
    expect(store.getState().ui.banner).toBeNull();
    expect(store.getState().ui.toast?.text).toBe('No active problems to preview');
  });
});

describe('navigation and ui', () => {
  it('push/pop close sheets, setTab clears the stack, goToProblems sets the filter', () => {
    store.getState().openHost('h1');
    store.getState().openSheet({ type: 'maintenance', hostid: 'h1' });
    expect(store.getState().ui.sheet).not.toBeNull();
    store.getState().openProblem('e1');
    expect(store.getState().ui.sheet).toBeNull();
    expect(store.getState().stack).toEqual([
      { type: 'host', id: 'h1' },
      { type: 'problem', id: 'e1' },
    ]);
    store.getState().pop();
    expect(store.getState().stack).toEqual([{ type: 'host', id: 'h1' }]);
    store.getState().setTab('hosts');
    expect(store.getState().stack).toEqual([]);
    store.getState().goToProblems('acked');
    expect(store.getState().tab).toBe('problems');
    expect(store.getState().ui.filter).toBe('acked');
    store.getState().setMessageDraft('draft');
    store.getState().closeSheet();
    expect(store.getState().ui.messageDraft).toBe('');
  });

  it('toasts replace each other and auto-dismiss', () => {
    vi.useFakeTimers();
    try {
      store.getState().showToast('one');
      const first = store.getState().ui.toast!;
      store.getState().showToast('two');
      const second = store.getState().ui.toast!;
      expect(second.id).not.toBe(first.id);
      expect(second.text).toBe('two');
      vi.advanceTimersByTime(TOAST_MS - 1);
      expect(store.getState().ui.toast?.text).toBe('two');
      vi.advanceTimersByTime(2);
      expect(store.getState().ui.toast).toBeNull();
      store.getState().showToast('three');
      store.getState().dismissToast();
      expect(store.getState().ui.toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The roll-up vocabulary is a default, not a hard-code (README "Boards & kinds"),
 * so the rules have to survive an export/import round trip and a relaunch.
 */
describe('device kinds', () => {
  const storedKinds = (): { kind: string; pattern: string }[] => {
    const raw = deps.kv.dump()[STORAGE_KEYS.kinds];
    if (!raw) return [];
    return (JSON.parse(raw) as { kinds: { kind: string; pattern: string }[] }).kinds;
  };

  it('defaults to config/kinds.json until something is saved', () => {
    expect(store.getState().kinds).toEqual(DEFAULT_KINDS);
    expect(deps.kv.dump()[STORAGE_KEYS.kinds]).toBeUndefined();
  });

  it('setKinds persists immediately and survives a relaunch', async () => {
    const rules = [
      { kind: 'Pumps', pattern: 'pump|impeller' },
      { kind: 'Valves', pattern: 'valve' },
    ];
    store.getState().setKinds(rules);
    await flush();
    expect(store.getState().kinds).toEqual(rules);
    expect(storedKinds()).toEqual(rules);

    // A fresh store over the same storage boots with the edited rules.
    const relaunched = createAppStore(deps);
    await relaunched.getState().boot();
    expect(relaunched.getState().kinds).toEqual(rules);
  });

  it('exports and re-imports the same rules', async () => {
    await store.getState().exportKinds();
    const json = deps.copied[deps.copied.length - 1]!;
    expect(store.getState().ui.toast?.text).toBe('kinds.json copied to the clipboard');
    expect(JSON.parse(json)).toMatchObject({ version: 1, kinds: DEFAULT_KINDS });

    store.getState().setKinds([{ kind: 'Pumps', pattern: 'pump' }]);
    store.getState().importKinds(json);
    await flush();
    expect(store.getState().kinds).toEqual(DEFAULT_KINDS);
    expect(store.getState().ui.toast?.text).toBe(`${DEFAULT_KINDS.length} device kinds imported`);
    expect(storedKinds()).toEqual(DEFAULT_KINDS);
  });

  it('accepts a bare array and reports what is wrong with a bad file', async () => {
    store.getState().importKinds('[{ "kind": "Pumps", "pattern": "pump" }]');
    await flush();
    expect(store.getState().kinds).toEqual([{ kind: 'Pumps', pattern: 'pump' }]);

    const before = store.getState().kinds;
    store.getState().importKinds('{ nope');
    expect(store.getState().ui.toast?.text).toMatch(/^Kinds file is not valid JSON/);
    store.getState().importKinds('{ "version": 2, "kinds": [] }');
    expect(store.getState().ui.toast?.text).toBe('Unsupported kinds file version 2 (expected 1)');
    store.getState().importKinds('{ "kinds": [] }');
    expect(store.getState().ui.toast?.text).toBe('Kinds file has no rules');
    store.getState().importKinds('[{ "kind": "Pumps", "pattern": "pump(" }]');
    expect(store.getState().ui.toast?.text).toMatch(/^Rule 1 \("Pumps"\): /);
    store.getState().importKinds('[{ "kind": "Pumps", "pattern": "" }]');
    expect(store.getState().ui.toast?.text).toBe(
      'Rule 1 ("Pumps"): "pattern" must be a non-empty regular expression',
    );
    // None of that touched the rules in use.
    expect(store.getState().kinds).toEqual(before);
  });

  it('resetKinds goes back to the shipped defaults, undoably', async () => {
    store.getState().setKinds([{ kind: 'Pumps', pattern: 'pump' }]);
    store.getState().resetKinds();
    expect(store.getState().kinds).toEqual(DEFAULT_KINDS);
    const toast = store.getState().ui.toast;
    expect(toast?.text).toBe(`${DEFAULT_KINDS.length} device kinds · defaults restored`);
    toast?.undo?.();
    await flush();
    expect(store.getState().kinds).toEqual([{ kind: 'Pumps', pattern: 'pump' }]);
    expect(storedKinds()).toEqual([{ kind: 'Pumps', pattern: 'pump' }]);
  });

  it('offers a retry when the export cannot get out', async () => {
    deps.clipboardFails.value = true;
    deps.downloadFails.value = true;
    await store.getState().exportKinds();
    expect(store.getState().ui.toast?.text).toBe(KINDS_EXPORT_FAILED);
    expect(store.getState().ui.toast?.action?.label).toBe('Retry');
  });
});
