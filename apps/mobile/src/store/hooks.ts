/**
 * Read-side hooks shared by every screen.
 *
 * `useDerived()` memoises the roll-up over the store slices that feed it, so a
 * poll that changes nothing does not re-render every screen.
 */
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { derive } from '@/model';
import type { Derived } from '@/model/types';
import { useStore } from './index';
import type { StackEntry, Tab } from './types';

export function useDerived(): Derived {
  const { hosts, problems, events, boards, kinds, now, hostGroups, users, maintenances } = useStore(
    useShallow((s) => ({
      hosts: s.hosts,
      problems: s.problems,
      events: s.events,
      boards: s.boards,
      kinds: s.kinds,
      now: s.now,
      hostGroups: s.hostGroups,
      users: s.users,
      maintenances: s.maintenances,
    })),
  );
  return useMemo(
    () => derive({ hosts, problems, events, boards, kinds, now, hostGroups, users, maintenances }),
    [hosts, problems, events, boards, kinds, now, hostGroups, users, maintenances],
  );
}

export const TAB_LABEL: Record<Tab, string> = {
  status: 'Status',
  problems: 'Problems',
  hosts: 'Hosts',
  settings: 'Settings',
};

/** Top of the current tab's stack, or null on a root tab screen. */
export function useTopEntry(): StackEntry | null {
  return useStore((s) => s.stack[s.stack.length - 1] ?? null);
}

const clip = (s: string, n = 22): string => (s.length > n ? `${s.slice(0, n - 2)}…` : s);

const pad2 = (n: number): string => String(n).padStart(2, '0');
/** "HH:MM" local, without depending on the model's formatting helpers. */
const hhmm = (unixSeconds: number): string => {
  const d = new Date(unixSeconds * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** "Live · HH:MM" / "Offline · last HH:MM" / "Connecting…" from the connection state. */
export function connLabel(conn: { live: boolean; lastOk: number | null }): string {
  if (conn.lastOk === null) return 'Connecting…';
  return conn.live ? `Live · ${hhmm(conn.lastOk)}` : `Offline · last ${hhmm(conn.lastOk)}`;
}

/** Header connection text; re-renders when the poll state changes. */
export function useConnLabel(): string {
  const conn = useStore(useShallow((s) => ({ live: s.conn.live, lastOk: s.conn.lastOk })));
  return connLabel(conn);
}

/**
 * Label for the back button: the previous stack entry's name, or the tab label
 * when there is nothing underneath. "Problem" for a problem detail screen.
 */
export function useBackLabel(): string {
  const tab = useStore((s) => s.tab);
  const prev = useStore((s) => s.stack[s.stack.length - 2] ?? null);
  const d = useDerived();
  if (!prev) return TAB_LABEL[tab];
  switch (prev.type) {
    case 'problem':
      return 'Problem';
    case 'host':
      return clip(d.hostsById.get(prev.id)?.name ?? 'Host');
    case 'board':
    case 'boardEdit':
      return clip(d.boardsById.get(prev.id)?.name ?? 'Board');
  }
}
