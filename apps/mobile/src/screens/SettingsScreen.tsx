/**
 * Settings tab: account, boards (-> Board editor), push notification
 * preferences, source details and, in demo mode, the scenario switch.
 */
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Bell } from '@phosphor-icons/react';
import Screen from '@/components/Screen';
import { Avatar, Chevron, Dot, Kicker, Seg, SevMark, SwitchRow } from '@/components/primitives';
import { APP_NAME, APP_VERSION } from '@/config';
import { clockHM, initials, serializeBoards } from '@/model';
import { SEV_KEY_LABEL, severityVar, statusVar } from '@/model/severity';
import { SEVERITY_KEYS, type SeverityKey } from '@/model/types';
import { useStore } from '@/store';
import { EXAMPLE_BOARDS } from '@/store/deps';
import { useDerived } from '@/store/hooks';
import type { DemoScenario } from '@/store/types';
import { hostLabel, roleLabel } from './SignInScreen';
import '@/styles/settings.css';

/** Delivery rule shown next to each severity switch while it is on. */
const NOTIF_RULE: Record<SeverityKey, string> = {
  disaster: 'Always · rings through quiet hours',
  high: 'Always',
  average: 'Business hours',
  warning: 'In-app only',
  info: 'In-app only',
};

const DEMO_OPTIONS: { key: DemoScenario; label: string }[] = [
  { key: 'all-clear', label: 'All clear' },
  { key: 'degraded', label: 'Degraded' },
  { key: 'major', label: 'Major' },
];

/** "7.0.3" -> "7.0" */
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
  // start === end is how both filters read "no quiet window" (see
  // data/notifyFilter.ts and the relay's copy), so the switch writes that
  // rather than adding a flag the relay would also have to learn.
  const quietOn = prefs.quietHours.start !== prefs.quietHours.end;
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
              right={<span className="meta">{on ? NOTIF_RULE[key] : 'Off'}</span>}
            />
          );
        })}
        <SwitchRow
          on={quietOn}
          onChange={(next) =>
            setPrefs({
              quietHours: next
                ? { start: '22:00', end: '07:00' }
                : { start: prefs.quietHours.start, end: prefs.quietHours.start },
            })
          }
          label="Quiet hours"
          hint={
            quietOn
              ? 'Lower severities stay silent in this window · Disaster still rings'
              : 'Off · every severity you have switched on notifies at any hour'
          }
          minHeight={52}
        />
        {quietOn ? (
          <div className="settings-quiet">
            <label className="settings-quiet__field">
              <span>From</span>
              <input
                type="time"
                className="input settings-quiet__time"
                value={prefs.quietHours.start}
                aria-label="Quiet hours start"
                onChange={(e) =>
                  setPrefs({ quietHours: { ...prefs.quietHours, start: e.target.value } })
                }
              />
            </label>
            <label className="settings-quiet__field">
              <span>To</span>
              <input
                type="time"
                className="input settings-quiet__time"
                value={prefs.quietHours.end}
                aria-label="Quiet hours end"
                onChange={(e) =>
                  setPrefs({ quietHours: { ...prefs.quietHours, end: e.target.value } })
                }
              />
            </label>
          </div>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost settings-preview"
          onClick={previewNotification}
        >
          <Bell size={16} weight="fill" aria-hidden />
          Preview a notification
        </button>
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
    </Screen>
  );
}
