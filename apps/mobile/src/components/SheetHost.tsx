/**
 * Mounts the active bottom sheet. The last sheet stays mounted for the close
 * animation, then unmounts.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@/store';
import type { Sheet as SheetState } from '@/store/types';
import { Sheet } from './Sheet';
import SuppressSheet from '@/screens/sheets/SuppressSheet';
import AssignSheet from '@/screens/sheets/AssignSheet';
import MessageSheet from '@/screens/sheets/MessageSheet';
import SeveritySheet from '@/screens/sheets/SeveritySheet';
import MaintenanceSheet from '@/screens/sheets/MaintenanceSheet';

const LABEL: Record<SheetState['type'], string> = {
  suppress: 'Suppress problem',
  assign: 'Assign to',
  message: 'Messages',
  severity: 'Change severity',
  maintenance: 'Put host in maintenance',
};

function SheetBody({ sheet }: { sheet: SheetState }) {
  switch (sheet.type) {
    case 'suppress':
      return <SuppressSheet eventid={sheet.eventid} />;
    case 'assign':
      return <AssignSheet eventid={sheet.eventid} />;
    case 'message':
      return <MessageSheet eventid={sheet.eventid} />;
    case 'severity':
      return <SeveritySheet eventid={sheet.eventid} />;
    case 'maintenance':
      return <MaintenanceSheet hostid={sheet.hostid} />;
  }
}

export default function SheetHost() {
  const sheet = useStore((s) => s.ui.sheet);
  const closeSheet = useStore((s) => s.closeSheet);
  const [rendered, setRendered] = useState<SheetState | null>(sheet);

  useEffect(() => {
    if (sheet) {
      setRendered(sheet);
      return;
    }
    const t = setTimeout(() => setRendered(null), 300);
    return () => clearTimeout(t);
  }, [sheet]);

  if (!rendered) return null;
  return (
    <Sheet open={sheet !== null} onClose={closeSheet} label={LABEL[rendered.type]}>
      <SheetBody sheet={rendered} />
    </Sheet>
  );
}
