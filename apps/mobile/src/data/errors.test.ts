import { describe, expect, it } from 'vitest';
import { ZabbixApiError, ZabbixTransportError } from '@allclear/zabbix-client';
import { AUTH_ERROR, describeAuthError, describeConnError, isNotAuthorised } from './errors';

describe('describeAuthError', () => {
  /**
   * Zabbix names both causes in one sentence, so a plain typo must not be
   * reported as a lockout. This is the exact string Zabbix 6.0-7.4 returns.
   */
  it('reports the ambiguous Zabbix login failure without claiming a lockout', () => {
    const e = new ZabbixApiError('user.login', {
      code: -32602,
      message: 'Invalid params.',
      data: 'Incorrect user name or password or account is temporarily blocked.',
    });
    expect(describeAuthError(e)).toBe(AUTH_ERROR.credentials);
    expect(describeAuthError(e)).not.toBe(AUTH_ERROR.blocked);
  });

  it('reports a genuine lockout when the message says only that', () => {
    const e = new ZabbixApiError('user.login', {
      code: -32602,
      message: 'Invalid params.',
      data: 'Account is blocked for 30 seconds.',
    });
    expect(describeAuthError(e)).toBe(AUTH_ERROR.blocked);
  });

  it('passes any other Zabbix message through', () => {
    const e = new ZabbixApiError('user.login', { code: -32500, message: 'Application error.' });
    expect(describeAuthError(e)).toMatch(/^Zabbix said:/);
  });

  it('treats a network failure (null status) as unreachable', () => {
    expect(describeAuthError(new ZabbixTransportError('fetch failed'))).toBe(
      AUTH_ERROR.unreachable,
    );
    expect(describeAuthError(new ZabbixTransportError('fetch failed'), 'native')).toBe(
      AUTH_ERROR.unreachable,
    );
  });

  /**
   * A browser calling Zabbix directly is blocked by CORS, which surfaces as a
   * bare "Failed to fetch" - identical to a genuinely unreachable host. Only in
   * web-direct mode is CORS the likely cause, so only there do we say so.
   */
  it('names CORS when a browser calls Zabbix directly', () => {
    const e = new ZabbixTransportError('Failed to fetch');
    expect(describeAuthError(e, 'web-direct')).toBe(AUTH_ERROR.blockedByBrowser);
    expect(describeAuthError(e, 'web-direct')).toMatch(/CORS/);
  });

  it('treats 401 and 403 as credentials', () => {
    expect(describeAuthError(new ZabbixTransportError('nope', 401))).toBe(AUTH_ERROR.credentials);
    expect(describeAuthError(new ZabbixTransportError('nope', 403))).toBe(AUTH_ERROR.credentials);
  });

  /**
   * The failure this covers: `pnpm dev` without VITE_ZABBIX_PROXY_TARGET. The
   * app posts to /zabbix-proxy/api_jsonrpc.php, Vite's SPA fallback returns
   * index.html with HTTP 200, and the old copy blamed the server address.
   */
  it('blames the missing proxy, not the address, when the proxy returns the app shell', () => {
    const e = new ZabbixTransportError('Server returned a non-JSON response (HTTP 200)', 200, true);
    expect(describeAuthError(e, 'web-proxy')).toBe(AUTH_ERROR.proxyMissing);
    expect(describeAuthError(e, 'web-proxy')).toMatch(/VITE_ZABBIX_PROXY_TARGET/);
  });

  it('still blames the address when there is no proxy in the path', () => {
    const e = new ZabbixTransportError('Server returned a non-JSON response (HTTP 200)', 200, true);
    expect(describeAuthError(e, 'web-direct')).toBe(AUTH_ERROR.notZabbix);
    expect(describeAuthError(e, 'native')).toBe(AUTH_ERROR.notZabbix);
    expect(describeAuthError(e)).toBe(AUTH_ERROR.notZabbix);
  });

  it('a proxy that answers with a real HTTP error is not the missing-proxy case', () => {
    const e = new ZabbixTransportError('Bad gateway', 502);
    expect(describeAuthError(e, 'web-proxy')).toBe(AUTH_ERROR.notZabbix);
  });
});

describe('describeConnError', () => {
  it('summarises transport and API errors', () => {
    expect(describeConnError(new ZabbixTransportError('x'))).toBe('Server unreachable');
    expect(describeConnError(new ZabbixTransportError('x', 502))).toBe('HTTP 502');
    expect(
      describeConnError(new ZabbixApiError('problem.get', { code: -32500, message: 'Boom' })),
    ).toMatch(/Boom/);
  });
});

describe('isNotAuthorised', () => {
  it('is true only for a session-rejection API error', () => {
    const expired = new ZabbixApiError('problem.get', {
      code: -32602,
      message: 'Invalid params.',
      data: 'Session terminated, re-login, please.',
    });
    expect(isNotAuthorised(expired)).toBe(true);
    expect(isNotAuthorised(new ZabbixTransportError('x', 500))).toBe(false);
  });
});
