/**
 * Settings tab: account, push notification preferences (right under the
 * account so the test button and switches are one scroll away), boards
 * (-> Board editor), device kinds, source details and, in demo mode, the
 * scenario switch.
 */
import { useEffect, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Bell, Check } from '@phosphor-icons/react';
import Screen from '@/components/Screen';
import { Avatar, Chevron, Dot, Kicker, Seg, SevMark, SwitchRow } from '@/components/primitives';
import { CRITICAL_SOUND_KEYS, CRITICAL_SOUND_LABEL, previewUrl } from '@/model/sounds';
import type { CriticalSoundKey } from '@/model/sounds';
import { APP_NAME, APP_VERSION } from '@/config';
import { clockHM, initials, serializeBoards } from '@/model';
import { SEV_KEY_LABEL, severityVar, statusVar } from '@/model/severity';
import { SEVERITY_KEYS } from '@/model/types';
import { useStore } from '@/store';
import { EXAMPLE_BOARDS } from '@/store/deps';
import { useDerived } from '@/store/hooks';
import type { DemoScenario } from '@/store/types';
import { hostLabel, roleLabel } from './SignInScreen';
import '@/styles/settings.css';

/**
 * Shown next to a severity switch while it is on. Silencing by time of day is
 * the phone's Focus mode, so no severity claims in-app quiet hours.
 *
 * Disaster is the one level that carries the Time Sensitive interruption level
 * on a new problem, so it says so rather than claiming Focus applies when it
 * does not.
 *
 * Neither label promises a sound on a silenced phone, and deliberately so: that
 * happens only for a new Disaster on the EAS transmitter groups, which a
 * per-severity row has no way of knowing. The note below the switches carries
 * that qualification instead.
 */
const NOTIF_RULE = 'Push · Focus applies';
const DISASTER_RULE = 'Push · breaks through Focus';

/**
 * Plays the chosen tone once, so picking is not guesswork.
 *
 * One element, reused: tapping down the list should replace the previous
 * preview rather than layer five of them. Best-effort - a browser that refuses
 * to play without a gesture, or a missing file, must not break the setting
 * itself, which is the part that matters.
 */
let preview: HTMLAudioElement | null = null;
function playPreview(key: CriticalSoundKey): void {
  const url = previewUrl(key);
  if (url === null) return; // the system sound; the app has no copy of it
  try {
    preview?.pause();
    preview = new Audio(url);
    void preview.play().catch(() => undefined);
  } catch {
    // no Audio in this environment
  }
}

const DEMO_OPTIONS: { key: DemoScenario; label: string }[] = [
  { key: 'all-clear', label: 'All clear' },
  { key: 'degraded', label: 'Degraded' },
  { key: 'major', label: 'Major' },
];

/** "7.0.3" -> "7.0" */
/**
 * What the native side sees of the status bar tap gesture.
 *
 * Tapping the status bar to return to the top shipped broken three times
 * (1.0.19, 1.0.21, 1.0.22) because the gesture cannot be triggered in the
 * Simulator - that was verified directly, not assumed - so there was no way to
 * tell whether iOS was ever asking the app about it. This renders what the
 * native side publishes so the question can be answered from a real phone:
 * `taps` counts the times iOS actually asked, and `seen` lists the scroll
 * views claiming the gesture.
 *
 * Renders nothing anywhere else. `window.__allclearDiag` is set only by the
 * iOS wrapper (ios/App/App/AppDelegate.swift), so on the web and under test
 * this is absent and the line never appears.
 */
function StatusTapDiagnostics(): ReactElement | null {
  const [diag, setDiag] = useState<string | null>(null);

  useEffect(() => {
    const read = (): void => {
      const value = (window as unknown as { __allclearDiag?: unknown }).__allclearDiag;
      setDiag(typeof value === 'string' ? value : null);
    };
    read();
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, []);

  if (diag === null) return null;
  return <div className="settings-footer">status bar · {diag}</div>;
}

function majorMinor(version: string): string {
  const parts = version.split('.');
  const major = parts[0] ?? version;
  const minor = parts[1];
  return minor ? `${major}.${minor}` : major;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const PASTE_PLACEHOLDER = '{"version": 1, "boards": [ ... ]}';
const KINDS_PASTE_PLACEHOLDER = '{"version": 1, "kinds": [ ... ]}';

/**
 * Boards come back in the way Export JSON sends them out. The read half of the
 * clipboard is refused far more often than the write half - no permission,
 * insecure context, engines that never shipped it - so null is routine here and
 * opens the paste box instead of failing.
 */
async function readClipboardText(): Promise<string | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // denied or unsupported: the paste box is the way in
  }
  return null;
}

function SourceRow({
  color,
  name,
  mapping,
  meta,
}: {
  color: string;
  name: string;
  mapping: string;
  meta: string;
}) {
  return (
    <div className="source-row rule-bottom">
      <Dot color={color} />
      <div className="source-row__text">
        <span className="source-row__name">{name}</span>
        <span className="source-row__mapping">{mapping}</span>
      </div>
      <span className="source-row__meta">{meta}</span>
    </div>
  );
}

export default function SettingsScreen() {
  const session = useStore((s) => s.session);
  const demo = useStore((s) => s.demo);
  const prefs = useStore((s) => s.prefs);
  const conn = useStore((s) => s.conn);
  const signOut = useStore((s) => s.signOut);
  const openBoardEditor = useStore((s) => s.openBoardEditor);
  const addBoard = useStore((s) => s.addBoard);
  const resetBoardsPerGroup = useStore((s) => s.resetBoardsPerGroup);
  const exportBoards = useStore((s) => s.exportBoards);
  const importBoards = useStore((s) => s.importBoards);
  const showToast = useStore((s) => s.showToast);
  const toggleNotif = useStore((s) => s.toggleNotif);
  const setPrefs = useStore((s) => s.setPrefs);
  const previewNotification = useStore((s) => s.previewNotification);
  const setDemoScenario = useStore((s) => s.setDemoScenario);
  const kinds = useStore((s) => s.kinds);
  const resetKinds = useStore((s) => s.resetKinds);
  const exportKinds = useStore((s) => s.exportKinds);
  const importKinds = useStore((s) => s.importKinds);
  const d = useDerived();
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState('');
  const [kindsPasteOpen, setKindsPasteOpen] = useState(false);
  const [kindsPaste, setKindsPaste] = useState('');

  /** Hands the JSON to the store; false means it was rejected and already toasted why. */
  const applyImport = (json: string): boolean => {
    const before = useStore.getState().boards;
    importBoards(json);
    return useStore.getState().boards !== before;
  };

  const onImport = async (): Promise<void> => {
    const text = (await readClipboardText()) ?? '';
    if (text.trim() !== '' && applyImport(text)) return;
    // Nothing usable on the clipboard, or it would not parse: let them paste
    // and fix it by hand, starting from whatever the clipboard did hold.
    setPaste(text);
    setPasteOpen(true);
  };

  const onPasteSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (!applyImport(paste)) return; // keep the text so the reported problem can be fixed
    setPasteOpen(false);
    setPaste('');
  };

  /** Same two-step import as boards, against the kinds vocabulary. */
  const applyKindsImport = (json: string): boolean => {
    const before = useStore.getState().kinds;
    importKinds(json);
    return useStore.getState().kinds !== before;
  };

  const onKindsImport = async (): Promise<void> => {
    const text = (await readClipboardText()) ?? '';
    if (text.trim() !== '' && applyKindsImport(text)) return;
    setKindsPaste(text);
    setKindsPasteOpen(true);
  };

  const onKindsPasteSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (!applyKindsImport(kindsPaste)) return; // keep the text so the reported problem can be fixed
    setKindsPasteOpen(false);
    setKindsPaste('');
  };

  /** Demo only: puts config/boards.example.json back after the editor has been played with. */
  const restoreSample = (): void => {
    if (!applyImport(serializeBoards(EXAMPLE_BOARDS))) return;
    setPasteOpen(false);
    setPaste('');
    showToast(`${plural(EXAMPLE_BOARDS.length, 'sample board', 'sample boards')} restored`);
  };

  const username = session?.username ?? '';
  const name = session?.displayName.trim() || username || 'Zabbix user';
  const host = hostLabel(session?.server);
  const boards = d.boards.filter((b) => !b.isUnassigned);
  const kindCounts = new Map<string, number>();
  for (const h of d.hostViews) kindCounts.set(h.kind, (kindCounts.get(h.kind) ?? 0) + 1);

  const lastOk = conn.lastOk !== null ? clockHM(conn.lastOk) : null;
  const connText = conn.live ? (lastOk ? `Connected · ${lastOk}` : 'Connected') : 'Offline';

  return (
    <Screen label="Settings">
      <h1 className="screen-title">Settings</h1>

      <section className="settings-account" aria-label="Account">
        <div className="row">
          <Avatar initials={initials(name)} size={40} accent />
          <div className="settings-account__text">
            <div className="settings-account__name">{name}</div>
            <div className="settings-account__sub">
              {[username, host].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
        {/*
          The handoff draws three tags here: role, "LDAP" and "On call until
          Mon 08:00". Zabbix exposes neither - user.get returns no
          authentication source, and there is no on-call schedule in the API -
          so rather than invent them the role tag is joined by the API version
          (and, in demo mode, the sample-data tag).
        */}
        <div className="settings-tags">
          {session ? <span className="tag tag-accent">{roleLabel(session.type)}</span> : null}
          {session ? (
            <span className="tag tag-neutral">Zabbix {majorMinor(session.apiVersion)}</span>
          ) : null}
          {demo.enabled ? <span className="tag tag-neutral">Demo data</span> : null}
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void signOut()}>
          Sign out
        </button>
      </section>

      <section className="settings-section" aria-label="Push notifications">
        <Kicker>Push notifications</Kicker>
        {SEVERITY_KEYS.map((key) => {
          const on = prefs.notif[key];
          return (
            <SwitchRow
              key={key}
              on={on}
              onChange={() => toggleNotif(key)}
              label={SEV_KEY_LABEL[key]}
              lead={<SevMark color={severityVar(key)} />}
              right={
                <span className="meta">
                  {on ? (key === 'disaster' ? DISASTER_RULE : NOTIF_RULE) : 'Off'}
                </span>
              }
            />
          );
        })}
        <p className="settings-note">
          Silencing follows the Focus mode on your iPhone. There are no in-app quiet hours: a
          severity that is switched on pushes at any hour. A new Disaster problem breaks through a
          Focus; every other severity, and every recovery, waits for it. A new Disaster on the EAS
          transmitter groups goes further and sounds even when this phone is muted; a Disaster
          anywhere else does not. The button below sends a real push to this phone through the
          relay, at the highest severity you have switched on; on the web it shows an in-app
          preview.
        </p>
        <button
          type="button"
          className="btn btn-ghost settings-preview"
          onClick={previewNotification}
        >
          <Bell size={16} weight="fill" aria-hidden />
          Send a test notification
        </button>
      </section>

      <section className="settings-section" aria-label="Critical alert sound">
        <Kicker right="EAS transmitters only">Critical alert sound</Kicker>
        {CRITICAL_SOUND_KEYS.map((key) => {
          const { label, hint } = CRITICAL_SOUND_LABEL[key];
          const on = prefs.criticalSound === key;
          return (
            <button
              key={key}
              type="button"
              className="tap-row"
              aria-pressed={on}
              onClick={() => {
                setPrefs({ criticalSound: key });
                playPreview(key);
              }}
            >
              <span className="grow stack-2" style={{ textAlign: 'left' }}>
                <span>{label}</span>
                <span className="meta">{hint}</span>
              </span>
              {on ? <Check size={18} weight="bold" aria-hidden /> : null}
            </button>
          );
        })}
        <p className="settings-note">
          The sound a Disaster on the EAS transmitter groups makes when it rings through the
          ring/silent switch. It changes nothing else: every other notification uses the system
          sound and obeys Focus. Takes effect on the next alert, not on the test button above, which
          never sends a critical alert.
        </p>
      </section>

      <section className="settings-section" aria-label="Boards">
        <Kicker right="how host groups roll up">Boards · {boards.length}</Kicker>
        {boards.map((b) => (
          <button
            key={b.id}
            type="button"
            className="tap-row"
            onClick={() => openBoardEditor(b.id)}
          >
            <Dot color={statusVar(b.worst)} />
            <span className="settings-board__name">{b.name}</span>
            <span className="settings-board__meta">
              {plural(b.ruleCount, 'rule', 'rules')} · {plural(b.hosts.length, 'host', 'hosts')}
            </span>
            <Chevron />
          </button>
        ))}
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={addBoard}>
            Add board
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={resetBoardsPerGroup}>
            One board per host group
          </button>
          {demo.enabled ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={restoreSample}>
              Restore sample boards
            </button>
          ) : null}
          {/* two sections offer "Export JSON", so the accessible name says which */}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Export boards JSON"
            onClick={() => void exportBoards()}
          >
            Export JSON
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Import boards JSON"
            onClick={() => void onImport()}
          >
            Import JSON
          </button>
        </div>
        {pasteOpen ? (
          <form className="settings-paste" onSubmit={onPasteSubmit}>
            <label className="settings-paste__label" htmlFor="settings-paste-json">
              Paste the boards JSON
            </label>
            <textarea
              id="settings-paste-json"
              className="input settings-paste__field"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={PASTE_PLACEHOLDER}
              rows={4}
            />
            <div className="settings-actions">
              <button
                type="submit"
                className="btn btn-secondary btn-sm"
                disabled={paste.trim() === ''}
              >
                Import
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setPasteOpen(false);
                  setPaste('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}
        <SwitchRow
          on={prefs.showEmptyBoards}
          onChange={(next) => setPrefs({ showEmptyBoards: next })}
          label="Show empty boards"
          hint="On the Hosts tab. A board that matches no host is hidden until this is on."
          minHeight={52}
        />
      </section>

      {/*
        The device vocabulary is user data like the boards are, so the rules
        that decide what a host *is* get the same export / import / reset as
        the boards above. There is no per-rule editor: a regex is easier to fix
        in the JSON than behind a form.
      */}
      <section className="settings-section" aria-label="Device kinds">
        <Kicker right="how a host is classified">Device kinds · {kinds.length}</Kicker>
        {kinds.map((rule) => (
          <div key={rule.kind} className="source-row rule-bottom">
            <div className="source-row__text">
              <span className="source-row__name">{rule.kind}</span>
              <span className="source-row__mapping">{rule.pattern}</span>
            </div>
            <span className="source-row__meta">
              {plural(kindCounts.get(rule.kind) ?? 0, 'host', 'hosts')}
            </span>
          </div>
        ))}
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={resetKinds}>
            Reset to defaults
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Export kinds JSON"
            onClick={() => void exportKinds()}
          >
            Export JSON
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Import kinds JSON"
            onClick={() => void onKindsImport()}
          >
            Import JSON
          </button>
        </div>
        {kindsPasteOpen ? (
          <form className="settings-paste" onSubmit={onKindsPasteSubmit}>
            <label className="settings-paste__label" htmlFor="settings-paste-kinds">
              Paste the kinds JSON
            </label>
            <textarea
              id="settings-paste-kinds"
              className="input settings-paste__field"
              value={kindsPaste}
              onChange={(e) => setKindsPaste(e.target.value)}
              placeholder={KINDS_PASTE_PLACEHOLDER}
              rows={4}
            />
            <div className="settings-actions">
              <button
                type="submit"
                className="btn btn-secondary btn-sm"
                disabled={kindsPaste.trim() === ''}
              >
                Import
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setKindsPasteOpen(false);
                  setKindsPaste('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="settings-section" aria-label="Source">
        <Kicker>Source</Kicker>
        <SourceRow
          color="var(--ok)"
          name={session ? `Zabbix ${session.apiVersion}` : 'Zabbix'}
          mapping="Six-level severity · acks and notes write back"
          meta={`${d.total} hosts · ${d.groupCount} groups`}
        />
        <SourceRow
          color={conn.live ? 'var(--ok)' : 'var(--color-neutral-600)'}
          name="Session"
          mapping={`Signed in as ${username} · your own Zabbix permissions apply · token in the device keychain`}
          meta={connText}
        />
        <SourceRow
          color="var(--color-neutral-600)"
          name="Poll interval"
          mapping={`Problems every ${prefs.pollSeconds} s in the foreground · push wakes the app otherwise`}
          meta={`${prefs.pollSeconds} s`}
        />
        <p className="settings-note">
          Acknowledgements, messages, severity changes, suppression, closing and maintenance all go
          through the Zabbix API, so the desktop frontend and the app always agree.
        </p>
      </section>

      {demo.enabled ? (
        <section className="settings-section settings-demo" aria-label="Demo">
          <Kicker right="sample data · no server">Demo</Kicker>
          <Seg
            options={DEMO_OPTIONS}
            value={demo.scenario}
            onChange={(k) => void setDemoScenario(k)}
            label="Demo scenario"
          />
        </section>
      ) : null}

      <div className="settings-footer">
        {APP_NAME} {APP_VERSION} · native wrapper for push · {host}
      </div>

      <StatusTapDiagnostics />
    </Screen>
  );
}
