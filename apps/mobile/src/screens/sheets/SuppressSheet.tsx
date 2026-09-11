/**
 * "Suppress problem" sheet body: five durations written to Zabbix as an
 * event.acknowledge suppress action. Notifications resume when the
 * suppression ends.
 */
import { SheetHeader, SheetOption } from '@/components/Sheet';
import { tomorrowAt, untilHint } from '@/model';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/problems.css';

export interface SuppressOption {
  label: string;
  /** unix seconds, or null for indefinitely */
  until: number | null;
  hint: string;
}

export function suppressOptions(now: number): SuppressOption[] {
  const timed = (label: string, seconds: number): SuppressOption => {
    const until = now + seconds;
    return { label, until, hint: untilHint(until, now) };
  };
  const tomorrow = tomorrowAt(8, now);
  return [
    timed('30 minutes', 30 * 60),
    timed('1 hour', 3600),
    timed('4 hours', 4 * 3600),
    { label: 'Until 08:00 tomorrow', until: tomorrow, hint: untilHint(tomorrow, now) },
    { label: 'Indefinitely', until: null, hint: untilHint(null, now) },
  ];
}

export default function SuppressSheet({ eventid }: { eventid: string }) {
  const d = useDerived();
  const suppress = useStore((s) => s.suppress);
  const closeSheet = useStore((s) => s.closeSheet);
  const view = d.problemsById.get(eventid) ?? null;
  const options = suppressOptions(d.now);

  const pick = (o: SuppressOption): void => {
    void suppress(eventid, o.until, o.label);
    closeSheet();
  };

  return (
    <>
      <SheetHeader
        title="Suppress problem"
        sub={`${view?.hostName ?? `#${eventid}`} · re-notifies when the suppression ends`}
      />
      <div className="sheet-list">
        {options.map((o) => (
          <SheetOption key={o.label} onClick={() => pick(o)} hint={o.hint}>
            {o.label}
          </SheetOption>
        ))}
      </div>
    </>
  );
}
