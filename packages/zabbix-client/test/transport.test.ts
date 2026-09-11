import { describe, expect, it } from 'vitest';
import { createFetchTransport } from '../src/transport';
import { ZabbixTransportError } from '../src/types';

interface Captured {
  url: string;
  init: RequestInit;
}

function fakeFetch(status: number, bodyText: string, captured: Captured[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({ url: String(input), init: init ?? {} });
    return {
      status,
      text: async () => bodyText,
    } as unknown as Response;
  }) as typeof fetch;
}

describe('createFetchTransport', () => {
  it('POSTs JSON with the json-rpc content type and returns parsed JSON', async () => {
    const captured: Captured[] = [];
    const transport = createFetchTransport({
      fetchImpl: fakeFetch(200, '{"jsonrpc":"2.0","result":"7.0.9","id":1}', captured),
    });
    const res = await transport.post(
      'https://zabbix.example.com/api_jsonrpc.php',
      { jsonrpc: '2.0', method: 'apiinfo.version', params: [], id: 1 },
      { Authorization: 'Bearer x' },
    );
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ jsonrpc: '2.0', result: '7.0.9', id: 1 });
    const call = captured[0];
    expect(call?.url).toBe('https://zabbix.example.com/api_jsonrpc.php');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers).toMatchObject({
      'Content-Type': 'application/json-rpc',
      Authorization: 'Bearer x',
    });
    expect(JSON.parse(String(call?.init.body))).toEqual({
      jsonrpc: '2.0',
      method: 'apiinfo.version',
      params: [],
      id: 1,
    });
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('non-JSON bodies become ZabbixTransportError carrying the HTTP status', async () => {
    const transport = createFetchTransport({
      fetchImpl: fakeFetch(502, '<html>Bad gateway</html>'),
    });
    const err = await transport.post('u', {}, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixTransportError);
    expect((err as ZabbixTransportError).status).toBe(502);
    expect((err as ZabbixTransportError).message).toMatch(/non-JSON/);
    expect((err as ZabbixTransportError).nonJson).toBe(true);
  });

  it('flags nonJson when a dev server or proxy answers 200 with the app shell', async () => {
    // Vite's SPA fallback serves index.html for an unproxied /zabbix-proxy path.
    const transport = createFetchTransport({
      fetchImpl: fakeFetch(200, '<!doctype html><html><body><div id="root"></div></body></html>'),
    });
    const err = await transport.post('u', {}, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixTransportError);
    expect((err as ZabbixTransportError).status).toBe(200);
    expect((err as ZabbixTransportError).nonJson).toBe(true);
  });

  it('a real JSON-RPC error body is not flagged as nonJson', async () => {
    const transport = createFetchTransport({
      fetchImpl: fakeFetch(200, '{"jsonrpc":"2.0","result":[],"id":1}'),
    });
    await expect(transport.post('u', {}, {})).resolves.toMatchObject({ status: 200 });
  });

  it('network failures become ZabbixTransportError with null status', async () => {
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const transport = createFetchTransport({ fetchImpl: failing });
    const err = await transport.post('u', {}, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixTransportError);
    expect((err as ZabbixTransportError).status).toBeNull();
    expect((err as ZabbixTransportError).message).toBe('Failed to fetch');
  });

  it('aborts after timeoutMs', async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      })) as unknown as typeof fetch;
    const transport = createFetchTransport({ fetchImpl: hanging, timeoutMs: 15 });
    const err = await transport.post('u', {}, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixTransportError);
    expect((err as ZabbixTransportError).message).toMatch(/timed out after 15 ms/);
  });

  it('fails clearly when no fetch is available', async () => {
    const transport = createFetchTransport({ fetchImpl: undefined as unknown as typeof fetch });
    // falls back to the global fetch when present (node 20+), so only assert the type
    const res = await transport
      .post('http://127.0.0.1:9/api_jsonrpc.php', {}, {})
      .catch((e: unknown) => e);
    expect(res).toBeInstanceOf(ZabbixTransportError);
  });
});
