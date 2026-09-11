/**
 * "Messages" sheet body: the acknowledgement messages already on the event,
 * newest last, above a textarea that writes a new one.
 */
import { SheetHeader } from '@/components/Sheet';
import { clockHM } from '@/model';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/problems.css';

export const MESSAGE_PLACEHOLDER =
  'What did you find, or what should the next person know? Stored as the acknowledgement message.';

/** Footer hint: where the message goes, or how long it is. */
export function messageHint(draft: string): string {
  const n = draft.trim().length;
  return n === 0 ? 'Visible in Zabbix under the event' : `${n} character${n === 1 ? '' : 's'}`;
}

export default function MessageSheet({ eventid }: { eventid: string }) {
  const d = useDerived();
  const draft = useStore((s) => s.ui.messageDraft);
  const setMessageDraft = useStore((s) => s.setMessageDraft);
  const addMessage = useStore((s) => s.addMessage);
  const closeSheet = useStore((s) => s.closeSheet);
  const view = d.problemsById.get(eventid) ?? null;
  const messages = view?.messages ?? [];
  const text = draft.trim();

  const save = (): void => {
    if (!text) return;
    void addMessage(eventid, text);
    setMessageDraft('');
    closeSheet();
  };

  return (
    <>
      <SheetHeader
        title={messages.length > 0 ? `Messages · ${messages.length}` : 'Add a message'}
        sub={`${view?.hostName ?? `#${eventid}`} · stored as acknowledgement messages in Zabbix`}
      />
      {messages.length > 0 ? (
        <div className="msg-list" role="list">
          {messages.map((m) => (
            <div key={m.id} className="msg" role="listitem">
              <div className="msg__meta">
                <span>
                  {m.displayName} · {clockHM(m.clock)}
                </span>
              </div>
              <div className="msg__text">{m.message}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="msg-empty">No messages on this problem yet.</div>
      )}
      <textarea
        className="input msg-textarea"
        value={draft}
        onChange={(e) => setMessageDraft(e.target.value)}
        placeholder={MESSAGE_PLACEHOLDER}
        aria-label="Message"
        rows={4}
      />
      <div className="sheet-footer">
        <span className="sheet-footer__hint">{messageHint(draft)}</span>
        <div className="sheet-footer__actions">
          <button type="button" className="btn btn-ghost" onClick={closeSheet}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!text} onClick={save}>
            Save message
          </button>
        </div>
      </div>
    </>
  );
}
