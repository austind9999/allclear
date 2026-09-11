/**
 * Access denied - the account authenticated but hostgroup.get returned nothing,
 * so there is no host access. Offers to request access or switch account.
 */
import Screen from '@/components/Screen';
import { Avatar, SevMark } from '@/components/primitives';
import { initials } from '@/model';
import { useStore } from '@/store';
import { BrandRow, hostLabel, roleLabel } from './SignInScreen';
import '@/styles/auth.css';

export default function AccessDeniedScreen() {
  const session = useStore((s) => s.session);
  const login = useStore((s) => s.login);
  const accessRequested = useStore((s) => s.accessRequested);
  const requestAccess = useStore((s) => s.requestAccess);
  const switchAccount = useStore((s) => s.switchAccount);

  const username = session?.username || login.username.trim() || 'unknown';
  const name = session?.displayName.trim() || username;
  const host = hostLabel(session?.server || login.server);
  // Session carries no authentication type (LDAP / internal / SAML), so say "Zabbix".
  const authType = 'Zabbix';

  return (
    <Screen variant="auth" label="Access denied">
      <BrandRow />

      <div className="stack" style={{ gap: 24 }}>
        <div className="stack-12">
          <SevMark color="var(--sev-warning)" />
          <h1 className="auth-title">Signed in, but this account can’t see any hosts</h1>
          <p className="auth-body">
            Your Zabbix user isn’t in a <strong>user group with host access</strong>. Ask a Zabbix
            administrator to add you, or switch to a different account.
          </p>
        </div>

        <div className="account-card">
          <Avatar initials={initials(name)} size={36} />
          <div className="account-card__text">
            <div className="account-card__name">{name}</div>
            <div className="account-card__sub">
              {username} · {authType} · {roleLabel(session?.type)}
            </div>
          </div>
        </div>

        <div className="auth-actions">
          <button
            type="button"
            className="btn btn-primary btn-lg btn-block"
            onClick={() => void requestAccess()}
          >
            {accessRequested ? 'Request sent to Zabbix admins' : 'Request access'}
          </button>
          <button type="button" className="btn btn-ghost btn-block" onClick={switchAccount}>
            Switch account
          </button>
        </div>
      </div>

      <div className="auth-footer">
        <span>
          Signed in via {authType} · {host}
        </span>
      </div>
    </Screen>
  );
}
