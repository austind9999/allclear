/**
 * "Change severity" sheet body: five rows, the event's current severity
 * marked. Changes the event only; the trigger keeps its configured severity.
 */
import { SheetHeader, SheetOption } from '@/components/Sheet';
import { SevMark } from '@/components/primitives';
import { SEVERITY_KEYS } from '@/model/types';
import type { SeverityKey } from '@/model/types';
import { SEV_KEY_LABEL, severityFromKey, severityVar } from '@/model/severity';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/problems.css';

export default function SeveritySheet({ eventid }: { eventid: string }) {
  const d = useDerived();
  const changeSeverity = useStore((s) => s.changeSeverity);
  const closeSheet = useStore((s) => s.closeSheet);
  const view = d.problemsById.get(eventid) ?? null;

  const pick = (key: SeverityKey): void => {
    void changeSeverity(eventid, severityFromKey(key));
    closeSheet();
  };

  return (
    <>
      <SheetHeader
        title="Change severity"
        sub={`${view?.hostName ?? `#${eventid}`} · currently ${view?.label ?? '—'}`}
      />
      <div className="sheet-list">
        {SEVERITY_KEYS.map((key) => (
          <SheetOption
            key={key}
            onClick={() => pick(key)}
            lead={<SevMark color={severityVar(key)} />}
            mark={view?.sevKey === key ? 'Current' : undefined}
          >
            {SEV_KEY_LABEL[key]}
          </SheetOption>
        ))}
      </div>
      <div className="sheet-note">
        Changes the severity of this event only — the trigger keeps its own.
      </div>
    </>
  );
}
