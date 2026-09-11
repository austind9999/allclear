/**
 * Signing in - shown while user.login is in flight (authStep 'login'), then
 * while the first hostgroup.get / problem.get / host.get complete ('groups').
 */
import Screen from '@/components/Screen';
import { useStore } from '@/store';
import { hostLabel } from './SignInScreen';
import '@/styles/auth.css';

export default function AuthProgressScreen() {
  const auth = useStore((s) => s.auth);
  const authStep = useStore((s) => s.authStep);
  const login = useStore((s) => s.login);
  const session = useStore((s) => s.session);

  // authStep is authoritative; fall back to the auth state when the store has not set it
  const loginStep = authStep === 'login' || (authStep === null && auth === 'authenticating');
  const username = login.username.trim() || session?.username || '';
  const host = hostLabel(session?.server || login.server);
  const progress = loginStep ? 35 : 85;

  return (
    <Screen variant="auth" className="auth-center" label="Signing in">
      <span className="brand-dot" aria-hidden />
      <div className="stack-6">
        <h1 className="auth-progress__title">
          {loginStep ? 'Signing in to Zabbix…' : 'Loading your host groups…'}
        </h1>
        <p className="auth-progress__sub">
          {loginStep
            ? `user.login as ${username} · ${host}`
            : 'Fetching the problems, hosts and host groups your account can see.'}
        </p>
      </div>
      <div
        className="progress"
        role="progressbar"
        aria-label="Sign-in progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
      >
        <div className="progress__bar" style={{ width: `${progress}%` }} />
      </div>
    </Screen>
  );
}
