/**
 * Transport for native builds: CapacitorHttp posts from the native layer, so
 * the missing CORS headers on api_jsonrpc.php do not matter and the app talks
 * to the Zabbix server directly.
 */
import { CapacitorHttp } from '@capacitor/core';
import { ZabbixTransportError } from '@allclear/zabbix-client';
import type { Transport, TransportResponse } from '@allclear/zabbix-client';

export interface CapacitorHttpTransportOptions {
  /** connect + read timeout, ms (default 20 s) */
  timeoutMs?: number;
}

function toJson(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

export function createCapacitorHttpTransport(
  options: CapacitorHttpTransportOptions = {},
): Transport {
  const timeoutMs = options.timeoutMs ?? 20_000;
  return {
    async post(url, body, headers): Promise<TransportResponse> {
      try {
        const res = await CapacitorHttp.post({
          url,
          headers: {
            'Content-Type': 'application/json-rpc',
            Accept: 'application/json',
            ...headers,
          },
          data: body,
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
          responseType: 'json',
        });
        return { status: res.status, json: toJson(res.data) };
      } catch (e) {
        if (e instanceof ZabbixTransportError) throw e;
        const message = e instanceof Error ? e.message : String(e);
        throw new ZabbixTransportError(message || 'Network request failed', null);
      }
    },
  };
}

/**
 * `fetch` for the push relay, posted from the native layer.
 *
 * The relay is a different origin from the WebView, and under
 * `capacitor://localhost` every call to it is cross-origin. The relay serves no
 * CORS headers at all - it answers the preflight `OPTIONS /devices` with 404 -
 * so a plain `fetch` never leaves the device. `registerDevice` catches that and
 * returns false, and nothing anywhere reports it, so push simply never starts.
 * Going through CapacitorHttp sidesteps CORS for the same reason the Zabbix
 * transport above does.
 *
 * Only the small part of the `fetch` contract the relay calls use is
 * implemented: a method, JSON headers, a string body, and a response whose
 * `ok`/`status` are read. `signal` is not honoured - CapacitorHttp has no
 * cancellation - but both call sites already tolerate a slow relay.
 */
export function createCapacitorFetch(timeoutMs = 20_000): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    // 204/205 must not carry a body, and DELETE /devices/:token answers 204.
    const empty = res.status === 204 || res.status === 205;
    const payload =
      empty || res.data === undefined || res.data === null
        ? null
        : typeof res.data === 'string'
          ? res.data
          : JSON.stringify(res.data);
    return new Response(payload, { status: res.status });
  };
}
