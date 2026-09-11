/**
 * A Transport over the Fetch API with a timeout.
 *
 * Browser builds can only reach Zabbix through a reverse proxy (there are no
 * CORS headers on api_jsonrpc.php); native builds provide their own Transport
 * (Capacitor HTTP) from the app. Tests and demo mode use the in-memory demo
 * transport instead.
 */
import type { Transport, TransportResponse } from './types';
import { ZabbixTransportError } from './types';

export interface FetchTransportOptions {
  /** Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Abort the request after this many ms (default 20 000). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

export function createFetchTransport(options: FetchTransportOptions = {}): Transport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl: typeof fetch | undefined =
    options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);

  return {
    async post(url, body, headers): Promise<TransportResponse> {
      if (!fetchImpl) {
        throw new ZabbixTransportError('fetch is not available in this environment');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json-rpc',
            Accept: 'application/json',
            ...headers,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        if (isAbortError(e)) {
          throw new ZabbixTransportError(`Request timed out after ${timeoutMs} ms`);
        }
        const message = e instanceof Error ? e.message : String(e);
        throw new ZabbixTransportError(message || 'Network request failed');
      }

      let text: string;
      try {
        text = await response.text();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        throw new ZabbixTransportError(message || 'Could not read response body', response.status);
      } finally {
        clearTimeout(timer);
      }

      let json: unknown;
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        // An HTML body here almost always means something other than Zabbix
        // answered: a dev-server SPA fallback, a reverse proxy that is not
        // forwarding, or a login portal. Flag it so the app can say which.
        throw new ZabbixTransportError(
          `Server returned a non-JSON response (HTTP ${response.status})`,
          response.status,
          true,
        );
      }
      return { status: response.status, json };
    },
  };
}
