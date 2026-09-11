/**
 * Session verification against the caller's OWN Zabbix server.
 *
 * The relay has no accounts. A device registration carries the Zabbix server
 * URL and a session id; the relay asks that server `user.checkAuthentication`
 * and only stores the device when Zabbix confirms the session. This file has
 * no dependency on the client package so the relay ships standalone.
 */

export interface VerifiedUser {
  username: string;
  userid: string;
}

export interface SessionVerifier {
  /**
   * @returns the user the session belongs to, or null when Zabbix rejects it.
   * @throws ZabbixUnreachableError when the server cannot be reached or answers nonsense.
   */
  verify(server: string, sessionid: string): Promise<VerifiedUser | null>;
}

export class ZabbixUnreachableError extends Error {
  constructor(server: string, cause: unknown) {
    super(`Could not verify the session with ${server}: ${describe(cause)}`);
    this.name = 'ZabbixUnreachableError';
  }
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.name === 'AbortError' ? 'timed out' : cause.message;
  return String(cause);
}

export interface NormaliseOptions {
  allowHttp: boolean;
}

/**
 * Turn whatever the app sent into `origin + path` with no trailing slash, no
 * query, no fragment and no credentials. Returns null for anything that is not
 * an absolute http(s) URL, or for http when it is not allowed.
 *
 *   https://zabbix.example.com/            -> https://zabbix.example.com
 *   https://zabbix.example.com/zabbix/     -> https://zabbix.example.com/zabbix
 *   https://zabbix.example.com/api_jsonrpc.php -> https://zabbix.example.com
 */
export function normaliseZabbixServer(input: string, opts: NormaliseOptions): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'http:' && !opts.allowHttp) return null;
  if (url.username || url.password) return null;

  let path = url.pathname.replace(/\/api_jsonrpc\.php$/i, '').replace(/\/+$/, '');
  if (path === '/') path = '';
  return `${url.origin}${path}`;
}

/** True when `server` (already normalised) has one of the allowed origins. `null` allows everything. */
export function isAllowedServer(server: string, allowedOrigins: readonly string[] | null): boolean {
  if (allowedOrigins === null) return true;
  return allowedOrigins.includes(new URL(server).origin);
}

interface RpcError {
  code: number;
  message: string;
  data?: string;
}

interface RpcResponse {
  jsonrpc?: string;
  result?: unknown;
  error?: RpcError;
  id?: number;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ZabbixVerifierOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function callRpc(
  fetchImpl: FetchLike,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<RpcResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json-rpc', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json: unknown = await res.json();
    if (!isRecord(json)) throw new Error('response is not a JSON object');
    return json as RpcResponse;
  } finally {
    clearTimeout(timer);
  }
}

function userFromResult(result: unknown): VerifiedUser | null {
  if (!isRecord(result)) return null;
  const { username, userid } = result;
  if (typeof username !== 'string' || typeof userid !== 'string') return null;
  if (username === '' || userid === '') return null;
  return { username, userid };
}

/**
 * Verifier that POSTs `user.checkAuthentication` to `<server>/api_jsonrpc.php`.
 *
 * Attempt 1 sends the session id in the request body (works on 6.0 and 7.x).
 * If Zabbix answers with a JSON-RPC error, attempt 2 repeats the call with the
 * 7.x `Authorization: Bearer <sessionid>` header for servers or proxies that
 * insist on it. Network failures and timeouts throw ZabbixUnreachableError;
 * a rejected session resolves to null.
 */
export function createZabbixVerifier(options: ZabbixVerifierOptions = {}): SessionVerifier {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 10_000;

  return {
    async verify(server, sessionid) {
      const url = `${server}/api_jsonrpc.php`;
      const request = {
        jsonrpc: '2.0',
        method: 'user.checkAuthentication',
        params: { sessionid },
        id: 1,
      };

      let first: RpcResponse;
      try {
        first = await callRpc(fetchImpl, url, request, {}, timeoutMs);
      } catch (err) {
        throw new ZabbixUnreachableError(server, err);
      }
      if (!first.error) return userFromResult(first.result);

      let second: RpcResponse;
      try {
        second = await callRpc(
          fetchImpl,
          url,
          request,
          { authorization: `Bearer ${sessionid}` },
          timeoutMs,
        );
      } catch (err) {
        throw new ZabbixUnreachableError(server, err);
      }
      if (second.error) return null;
      return userFromResult(second.result);
    },
  };
}
