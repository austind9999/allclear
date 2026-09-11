/**
 * "Put host in maintenance" sheet body: four durations, each creating a
 * Zabbix maintenance period with data collection on.
 */
import { SheetHeader, SheetOption } from '@/components/Sheet';
import { tomorrowAt, untilHint } from '@/model';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';

export interface MaintenanceOption {
  label: string;
  /** unix seconds, or null for "until removed" */
  till: number | null;
  hint: string;
}

export function maintenanceOptions(now: number): MaintenanceOption[] {
  const oneHour = now + 3600;
  const fourHours = now + 4 * 3600;
  const tomorrow = tomorrowAt(8, now);
  return [
    { label: '1 hour', till: oneHour, hint: untilHint(oneHour, now) },
    { label: '4 hours', till: fourHours, hint: untilHint(fourHours, now) },
    { label: 'Until 08:00 tomorrow', till: tomorrow, hint: untilHint(tomorrow, now) },
    { label: 'Until removed', till: null, hint: 'one-time, no end' },
  ];
}

export default function MaintenanceSheet({ hostid }: { hostid: string }) {
  const d = useDerived();
  const startMaintenance = useStore((s) => s.startMaintenance);
  const closeSheet = useStore((s) => s.closeSheet);
  const host = d.hostsById.get(hostid) ?? null;
  const options = maintenanceOptions(d.now);

  const pick = (o: MaintenanceOption): void => {
    void startMaintenance(hostid, o.till, o.label);
    closeSheet();
  };

  return (
    <>
      <SheetHeader title="Put host in maintenance" sub={host?.name ?? hostid} />
      <div className="stack">
        {options.map((o) => (
          <SheetOption key={o.label} onClick={() => pick(o)} hint={o.hint}>
            {o.label}
          </SheetOption>
        ))}
      </div>
      <div className="sheet-note">
        Creates a Zabbix maintenance period with data collection on. Problems from this host stay
        visible but stop notifying and don’t count against the board.
      </div>
    </>
  );
}
