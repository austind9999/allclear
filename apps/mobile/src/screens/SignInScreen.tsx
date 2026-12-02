/**
 * Sign in - bottom-anchored brand + credentials form. Signs in with the user's
 * own Zabbix account (user.login); the store remembers server + username
 * between launches and never the password.
 *
 * Also exports the small pieces the other auth screens and Settings share
 * (brand row, host label, role word).
 */
import type { FormEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import type { Session } from '@allclear/zabbix-client';
import Screen from '@/components/Screen';
import { Dot, SwitchRow } from '@/components/primitives';
import { APP_NAME, APP_TAGLINE } from '@/config';
import { isDemoCredentials, selectMode } from '@/data/client';
import { readEnv } from '@/platform/env';
import { useStore } from '@/store';
import '@/styles/auth.css';

/**
 * How this build reaches Zabbix, shown under a sign-in error. Which of the
 * four routes is in play decides what a failure means, and it is invisible
 * otherwise - so a deployer chasing a connection problem can see it at a
 * glance instead of guessing.
 */
/** Native builds keep the session in the keychain; the web choice does not apply. */
export function isNativeBuild(): boolean {
  return Capacitor.isNativePlatform();
}

export function connectionHint(): string {
  const mode = selectMode({ isNative: () => Capacitor.isNativePlatform(), env: readEnv() }, false);
  switch (mode) {
    case 'native':
      return 'Connecting directly from the app.';
    case 'web-proxy':
      return 'Connecting through the web proxy path.';
    case 'web-direct':
      // Works when the Zabbix front end sends CORS headers; when it does not,
      // the error itself explains that - do not prejudge it here.
      return 'Connecting straight from the browser to the server.';
    case 'demo':
      return 'Using sample data.';
  }
}

/** "zabbix.example.com" for "https://zabbix.example.com/" - the server without scheme. */
export function hostLabel(server: string | null | undefined): string {
  const host = (server ?? '')
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '');
  return host || 'your Zabbix server';
}

/** Zabbix user type -> role word (1 user · 2 admin · 3 super admin). */
export function roleLabel(type: Session['type'] | null | undefined): string {
  switch (type) {
    case 3:
      return 'Zabbix Super Admin';
    case 2:
      return 'Zabbix Admin';
    default:
      return 'User';
  }
}

/** Compact brand row (8 px accent dot + 18 px app name) at the top of a screen. */
export function BrandRow() {
  return (
    <div className="brand">
      <Dot color="var(--color-accent)" glow />
      <span>{APP_NAME}</span>
    </div>
  );
}

export default function SignInScreen() {
  const login = useStore((s) => s.login);
  const authError = useStore((s) => s.authError);
  const setLoginField = useStore((s) => s.setLoginField);
  const signIn = useStore((s) => s.signIn);
  const startDemo = useStore((s) => s.startDemo);
  const persistSession = useStore((s) => s.persistSession);
  const setPersistSession = useStore((s) => s.setPersistSession);

  // The demo account is the one case that submits with no server at all - and
  // without this it could not, because the button would still be disabled.
  const canSubmit =
    login.username.trim() !== '' &&
    login.password !== '' &&
    (login.server.trim() !== '' || isDemoCredentials(login.username, login.password));

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (canSubmit) void signIn();
  };

  return (
    <Screen variant="auth" label="Sign in">
      {/* empty spacer: with space-between it keeps the stack low on the screen */}
      <div aria-hidden />

      <div className="auth-stack">
        <div className="auth-brand">
          <span className="brand-dot" aria-hidden />
          <h1 className="auth-brand__name">{APP_NAME}</h1>
          <p className="auth-brand__tagline">{APP_TAGLINE}</p>
        </div>

        <form className="auth-form" aria-label="Sign in form" onSubmit={onSubmit} noValidate>
          <div className="field">
            <label htmlFor="signin-server">Zabbix server</label>
            <input
              id="signin-server"
              className="input input-lg"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="url"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="https://zabbix.example.com"
              value={login.server}
              onChange={(e) => setLoginField('server', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="signin-username">Username</label>
            <input
              id="signin-username"
              className="input input-lg"
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="Username"
              value={login.username}
              onChange={(e) => setLoginField('username', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="signin-password">Password</label>
            <input
              id="signin-password"
              className="input input-lg"
              type="password"
              autoComplete="current-password"
              enterKeyHint="go"
              placeholder="Password"
              value={login.password}
              onChange={(e) => setLoginField('password', e.target.value)}
            />
          </div>

          {authError ? (
            <p className="auth-error" role="alert">
              {authError}
              <span className="auth-error__mode">{connectionHint()}</span>
            </p>
          ) : null}

          {/*
            Web only. Native keeps the session in the keychain behind Face ID,
            so there is nothing to ask; in a browser the choice is a real
            trade-off and belongs to the user, not to us.
          */}
          {isNativeBuild() ? null : (
            <SwitchRow
              on={persistSession}
              onChange={(next) => void setPersistSession(next)}
              label="Stay signed in on this device"
              hint={
                persistSession
                  ? 'Kept until you sign out. Anyone who opens this device gets straight in.'
                  : 'Signs out when the app closes, so you enter your password each time.'
              }
            />
          )}

          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={!canSubmit}>
            Sign in
          </button>
          {/*
            Accuracy matters here: `user.login` authenticates internal and LDAP
            accounts, but an account that signs in only through SAML cannot use
            it at all (no browser redirect in JSON-RPC), and every account needs
            a role with API access. See docs/ZABBIX.md.
          */}
          <p className="auth-helper">
            Sign in with your Zabbix account — internal or LDAP, with a role that has API access. An
            account that signs in only through SAML cannot be used here. Face ID unlocks the app
            after the first sign-in.
          </p>
        </form>

        <button
          type="button"
          className="btn btn-ghost btn-block"
          onClick={() => void startDemo('degraded')}
        >
          Try it with sample data
        </button>
      </div>

      <div className="auth-footer">
        <span>Open source · MIT</span>
        <span>Zabbix 6.0 or newer</span>
      </div>
    </Screen>
  );
}
