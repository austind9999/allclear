/**
 * App shell: auth gate, then four tabs each with its own push stack.
 * Overlays (tab bar, sheet, banner, toast) sit above the current screen.
 */
import { useEffect } from 'react';
import { useStore } from '@/store';
import BannerHost from '@/components/BannerHost';
import SheetHost from '@/components/SheetHost';
import TabBar from '@/components/TabBar';
import ToastHost from '@/components/ToastHost';
import AccessDeniedScreen from '@/screens/AccessDeniedScreen';
import AuthProgressScreen from '@/screens/AuthProgressScreen';
import BoardEditorScreen from '@/screens/BoardEditorScreen';
import BoardScreen from '@/screens/BoardScreen';
import HostDetailScreen from '@/screens/HostDetailScreen';
import HostsScreen from '@/screens/HostsScreen';
import LockedScreen from '@/screens/LockedScreen';
import ProblemDetailScreen from '@/screens/ProblemDetailScreen';
import ProblemsScreen from '@/screens/ProblemsScreen';
import SettingsScreen from '@/screens/SettingsScreen';
import SignInScreen from '@/screens/SignInScreen';
import StatusScreen from '@/screens/StatusScreen';

function CurrentScreen() {
  const tab = useStore((s) => s.tab);
  const top = useStore((s) => s.stack[s.stack.length - 1] ?? null);

  if (top) {
    switch (top.type) {
      case 'problem':
        return <ProblemDetailScreen key={`p:${top.id}`} eventid={top.id} />;
      case 'host':
        return <HostDetailScreen key={`h:${top.id}`} hostid={top.id} />;
      case 'board':
        return <BoardScreen key={`b:${top.id}`} boardId={top.id} />;
      case 'boardEdit':
        return <BoardEditorScreen key={`e:${top.id}`} boardId={top.id} />;
    }
  }
  switch (tab) {
    case 'status':
      return <StatusScreen />;
    case 'problems':
      return <ProblemsScreen />;
    case 'hosts':
      return <HostsScreen />;
    case 'settings':
      return <SettingsScreen />;
  }
}

export default function App() {
  const auth = useStore((s) => s.auth);
  const boot = useStore((s) => s.boot);

  useEffect(() => {
    void boot();
  }, [boot]);

  switch (auth) {
    case 'boot':
      return <div className="app" aria-busy="true" />;
    case 'locked':
      return (
        <div className="app">
          <LockedScreen />
        </div>
      );
    case 'signin':
      return (
        <div className="app">
          <SignInScreen />
        </div>
      );
    case 'authenticating':
    case 'loading':
      return (
        <div className="app">
          <AuthProgressScreen />
        </div>
      );
    case 'denied':
      return (
        <div className="app">
          <AccessDeniedScreen />
        </div>
      );
    case 'app':
      return (
        <div className="app">
          <CurrentScreen />
          <TabBar />
          <SheetHost />
          <BannerHost />
          <ToastHost />
        </div>
      );
  }
}
