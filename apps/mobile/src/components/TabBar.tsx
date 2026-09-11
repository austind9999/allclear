import { Bell, Gear, Pulse, Stack } from '@phosphor-icons/react';
import { useStore } from '@/store';
import { useDerived } from '@/store/hooks';
import type { Tab } from '@/store/types';

const TABS: { key: Tab; label: string }[] = [
  { key: 'status', label: 'Status' },
  { key: 'problems', label: 'Problems' },
  { key: 'hosts', label: 'Hosts' },
  { key: 'settings', label: 'Settings' },
];

function TabIcon({ tab, active }: { tab: Tab; active: boolean }) {
  const weight = active ? 'fill' : 'regular';
  switch (tab) {
    case 'status':
      return <Pulse size={22} weight="regular" aria-hidden />;
    case 'problems':
      return <Bell size={22} weight={weight} aria-hidden />;
    case 'hosts':
      return <Stack size={22} weight={weight} aria-hidden />;
    case 'settings':
      return <Gear size={22} weight={weight} aria-hidden />;
  }
}

export default function TabBar() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const d = useDerived();
  const badgeColor =
    d.worstActive !== null && d.worstActive >= 5
      ? 'var(--sev-disaster)'
      : d.worstActive !== null && d.worstActive >= 3
        ? 'var(--sev-average)'
        : 'var(--color-neutral-600)';

  return (
    <nav className="tabbar" aria-label="Tabs">
      {TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          className="tab"
          aria-current={tab === t.key ? 'page' : undefined}
          onClick={() => setTab(t.key)}
        >
          <TabIcon tab={t.key} active={tab === t.key} />
          <span>{t.label}</span>
          {t.key === 'problems' && d.active.length > 0 ? (
            <span
              className="tab__badge"
              style={{ background: badgeColor }}
              aria-label={`${d.active.length} active problems`}
            >
              {d.active.length}
            </span>
          ) : null}
        </button>
      ))}
    </nav>
  );
}
