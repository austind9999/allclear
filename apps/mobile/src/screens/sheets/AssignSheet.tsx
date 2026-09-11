/**
 * "Assign to" sheet body: pick a Zabbix user. Zabbix has no assignee field,
 * so the store writes an "@assign" acknowledgement message.
 */
import type { User } from '@allclear/zabbix-client';
import { SheetHeader, SheetOption } from '@/components/Sheet';
import { Avatar, EmptyState } from '@/components/primitives';
import { initials } from '@/model';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import '@/styles/problems.css';

export default function AssignSheet({ eventid }: { eventid: string }) {
  const d = useDerived();
  const users = useStore((s) => s.users);
  const assign = useStore((s) => s.assign);
  const closeSheet = useStore((s) => s.closeSheet);
  const view = d.problemsById.get(eventid) ?? null;
  const current = view?.assignee?.username ?? null;

  const pick = (user: User): void => {
    void assign(eventid, user);
    closeSheet();
  };

  return (
    <>
      <SheetHeader title="Assign to" sub="Zabbix users · stored as an acknowledgement message" />
      {users.length === 0 ? (
        <EmptyState>No Zabbix users to choose from yet.</EmptyState>
      ) : (
        <div className="sheet-list assign-list">
          {users.map((u) => (
            <SheetOption
              key={u.userid}
              onClick={() => pick(u)}
              lead={<Avatar initials={initials(u.displayName)} size={32} />}
              mark={u.username === current ? 'Assigned' : undefined}
            >
              <span className="assign-list__text">
                <span className="assign-list__name">{u.displayName}</span>
                <span className="assign-list__user">{u.username}</span>
              </span>
            </SheetOption>
          ))}
        </div>
      )}
    </>
  );
}
