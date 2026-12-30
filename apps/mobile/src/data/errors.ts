/**
 * Readable error copy for the sign-in screen and the connection state.
 * Zabbix returns generic JSON-RPC errors; the transport surfaces network
 * failures; anything else usually means the URL is not a Zabbix API endpoint.
 */
import { ZabbixApiError, ZabbixTransportError } from '@allclear/zabbix-client';
import type { ClientMode } from './client';

export const AUTH_ERROR = {
  fields: 'Enter the server address, your username and your password.',
  server: 'Enter a valid server address, for example https://zabbix.example.com',
  /**
   * Zabbix deliberately answers a failed login with one ambiguous sentence -
   * "Incorrect user name or password or account is temporarily blocked." - so
   * the app must not claim to know which it was.
   */
  credentials: 'Wrong username or password, or the account is temporarily blocked.',
  blocked: 'This account is temporarily blocked after too many attempts. Try again later.',
  unreachable: "Can't reach the server. Check the address and your connection.",
  notZabbix: "That address doesn't answer like a Zabbix server.",
  expired: 'Your session has expired. Sign in again.',
  /**
   * The keychain refused to store the session id. Sign-in itself SUCCEEDED -
   * Zabbix issued a session and the app is using it - so this must never be
   * reported as an authentication or address failure. The only thing lost is
   * persistence: the session is in memory and will not survive a restart.
   *
   * Before 1.1.1 a keychain write failure threw out of the sign-in path, skipped
   * the state update entirely, and fell through describeAuthError's catch-all to
   * `notZabbix` - so a successful login was reported as a wrong server address,
   * with no way forward on retry. That is the Apple review demo path.
   */
  storageNotPersisted:
    'Signed in, but this device would not save the session - you will need to sign in again ' +
    'next time you open the app.',
  /**
   * Web builds post to a proxy path because Zabbix sends no CORS headers. When
   * that path is not wired up, the dev server or web host answers with its own
   * HTML and the address is not at fault - so say what to fix instead.
   */
  proxyMissing:
    'The web build reaches Zabbix through a proxy, and that proxy is not set up. ' +
    'For local development set VITE_ZABBIX_PROXY_TARGET in apps/mobile/.env.local and restart. ' +
    'See docs/DEPLOY.md.',
  /**
   * Direct browser call that never got a response. Zabbix sends no
   * Access-Control-Allow-Origin header, so the browser blocks the read and
   * reports an indistinguishable network failure. Say what actually fixes it.
   */
  blockedByBrowser:
    'A browser cannot call Zabbix directly: Zabbix sends no CORS headers, so the request is ' +
    'blocked. Use the installed app, put Zabbix behind a proxy that adds the headers, or try ' +
    'sample data. See docs/DEPLOY.md.',
} as const;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function isNotAuthorised(e: unknown): boolean {
  return e instanceof ZabbixApiError && e.isNotAuthorised;
}

/**
 * Copy for a failed user.login. Pass the client mode so a proxy that is not
 * wired up is reported as such instead of as a bad server address.
 */
export function describeAuthError(e: unknown, mode?: ClientMode): string {
  if (e instanceof ZabbixApiError) {
    const text = `${e.message} ${e.data ?? ''}`;
    // Order matters: Zabbix's standard login failure names both causes in one
    // sentence, so match the credentials wording before the "blocked" wording.
    if (/incorrect|login name|user name|password/i.test(text)) return AUTH_ERROR.credentials;
    if (/blocked/i.test(text)) return AUTH_ERROR.blocked;
    if (/invalid|not authori[sz]ed/i.test(text)) return AUTH_ERROR.credentials;
    return `Zabbix said: ${e.message}`;
  }
  if (e instanceof ZabbixTransportError) {
    // No response at all. Calling Zabbix straight from a browser is blocked by
    // CORS and looks exactly like an unreachable host, so name the likely cause.
    if (e.status === null) {
      return mode === 'web-direct' ? AUTH_ERROR.blockedByBrowser : AUTH_ERROR.unreachable;
    }
    if (e.status === 401 || e.status === 403) return AUTH_ERROR.credentials;
    // Something answered, but not with JSON. In proxy mode that is the proxy.
    if (e.nonJson && mode === 'web-proxy') return AUTH_ERROR.proxyMissing;
    return AUTH_ERROR.notZabbix;
  }
  if (
    e instanceof SyntaxError ||
    /json|unexpected token|not a zabbix|jsonrpc/i.test(messageOf(e))
  ) {
    return AUTH_ERROR.notZabbix;
  }
  if (/fetch|network|timed? ?out|abort|ECONN|ENOTFOUND/i.test(messageOf(e)))
    return AUTH_ERROR.unreachable;
  return AUTH_ERROR.notZabbix;
}

/** Short text for ConnState.lastError. */
export function describeConnError(e: unknown): string {
  if (e instanceof ZabbixTransportError)
    return e.status === null ? 'Server unreachable' : `HTTP ${e.status}`;
  if (e instanceof ZabbixApiError) return e.message;
  return messageOf(e) || 'Unknown error';
}
