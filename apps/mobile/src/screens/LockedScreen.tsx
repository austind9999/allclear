/**
 * Locked - a session exists in the keychain; biometric gate before showing
 * data. "Unlock" runs the platform prompt; "Sign out" discards the session.
 */
import Screen from '@/components/Screen';
import { APP_NAME } from '@/config';
import { useStore } from '@/store';
import { BrandRow, hostLabel } from './SignInScreen';
import '@/styles/auth.css';

export default function LockedScreen() {
  const session = useStore((s) => s.session);
  const login = useStore((s) => s.login);
  const biometrics = useStore((s) => s.biometrics);
  const unlock = useStore((s) => s.unlock);
  const signOut = useStore((s) => s.signOut);

  const username = session?.username || login.username.trim() || 'your account';
  const host = hostLabel(session?.server || login.server);

  return (
    <Screen variant="auth" label="Locked">
      <BrandRow />

      <div className="stack" style={{ gap: 24 }}>
        <div className="stack-6">
          <h1 className="auth-title">Unlock {APP_NAME}</h1>
          <p className="auth-sub">
            Signed in as {username} · {host}
          </p>
        </div>
        <div className="auth-actions">
          <button
            type="button"
            className="btn btn-primary btn-lg btn-block"
            onClick={() => void unlock()}
          >
            {biometrics ? 'Unlock with biometrics' : 'Unlock'}
          </button>
          <button type="button" className="btn btn-ghost btn-block" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>

      <div className="auth-footer">
        <span>Session in the device keychain · the password is never stored</span>
      </div>
    </Screen>
  );
}
