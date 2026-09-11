import { describe, expect, it } from 'vitest';
import {
  ZabbixUnreachableError,
  createZabbixVerifier,
  isAllowedServer,
  normaliseZabbixServer,
} from '../src/zabbix.js';

describe('normaliseZabbixServer', () => {
  const https = { allowHttp: false };

  it('keeps origin + path, drops trailing slashes, api_jsonrpc.php, query and fragment', () => {
    expect(normaliseZabbixServer('https://zabbix.example.com', https)).toBe(
      'https://zabbix.example.com',
    );
    expect(normaliseZabbixServer('https://zabbix.example.com/', https)).toBe(
      'https://zabbix.example.com',
    );
    expect(normaliseZabbixServer('https://zabbix.example.com/zabbix/', https)).toBe(
      'https://zabbix.example.com/zabbix',
    );
    expect(normaliseZabbixServer('https://zabbix.example.com/zabbix/api_jsonrpc.php', https)).toBe(
      'https://zabbix.example.com/zabbix',
    );
    expect(normaliseZabbixServer('https://zabbix.example.com/API_JSONRPC.PHP', https)).toBe(
      'https://zabbix.example.com',
    );
    expect(normaliseZabbixServer('  https://zabbix.example.com:8443/?x=1#frag ', https)).toBe(
      'https://zabbix.example.com:8443',
    );
  });

  it('rejects non-http(s), credentials and http when not allowed', () => {
    expect(normaliseZabbixServer('ftp://zabbix.example.com', https)).toBeNull();
    expect(normaliseZabbixServer('zabbix.example.com', https)).toBeNull();
    expect(normaliseZabbixServer('https://user:pw@zabbix.example.com', https)).toBeNull();
    expect(normaliseZabbixServer('http://zabbix.example.com', https)).toBeNull();
    expect(normaliseZabbixServer('http://zabbix.example.com', { allowHttp: true })).toBe(
      'http://zabbix.example.com',
    );
    expect(normaliseZabbixServer('', https)).toBeNull();
  });
});

describe('isAllowedServer', () => {
  it('allows everything when no list is configured and compares origins otherwise', () => {
    expect(isAllowedServer('https://anything.example.org', null)).toBe(true);
    expect(
      isAllowedServer('https://zabbix.example.com/zabbix', ['https://zabbix.example.com']),
    ).toBe(true);
    expect(isAllowedServer('https://zabbix.example.com:8443', ['https://zabbix.example.com'])).toBe(
      false,
    );
    expect(isAllowedServer('https://monitor.example.net', ['https://zabbix.example.com'])).toBe(
      false,
    );
  });
});

interface Call {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

type Answer = { status?: number; json?: unknown; throws?: Error; hang?: boolean };

/** fetch stub that answers in order; records every call. */
function stubFetch(answers: Answer[]) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({
      url,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
      headers: init.headers as Record<string, string>,
    });
    const answer = answers.shift();
    if (!answer) throw new Error('no more canned answers');
    if (answer.throws) throw answer.throws;
    if (answer.hang) {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return new Response(JSON.stringify(answer.json ?? {}), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, fetchImpl };
}

const SERVER = 'https://zabbix.example.com/zabbix';
const okResult = {
  jsonrpc: '2.0',
  result: { username: 'ada.dawson', userid: '11', sessionid: 'abc' },
  id: 1,
};
const rpcError = {
  jsonrpc: '2.0',
  error: { code: -32602, message: 'Invalid params.', data: 'Session terminated' },
  id: 1,
};

describe('createZabbixVerifier', () => {
  it('posts user.checkAuthentication to <server>/api_jsonrpc.php and returns the user', async () => {
    const { calls, fetchImpl } = stubFetch([{ json: okResult }]);
    const verifier = createZabbixVerifier({ fetch: fetchImpl });

    await expect(verifier.verify(SERVER, 'sess-1')).resolves.toEqual({
      username: 'ada.dawson',
      userid: '11',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://zabbix.example.com/zabbix/api_jsonrpc.php');
    expect(calls[0]?.body).toMatchObject({
      jsonrpc: '2.0',
      method: 'user.checkAuthentication',
      params: { sessionid: 'sess-1' },
    });
    expect(calls[0]?.headers).not.toHaveProperty('authorization');
  });

  it('retries with a Bearer header when the first attempt returns a JSON-RPC error', async () => {
    const { calls, fetchImpl } = stubFetch([{ json: rpcError }, { json: okResult }]);
    const verifier = createZabbixVerifier({ fetch: fetchImpl });

    await expect(verifier.verify(SERVER, 'sess-2')).resolves.toEqual({
      username: 'ada.dawson',
      userid: '11',
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.authorization).toBe('Bearer sess-2');
  });

  it('resolves null when both attempts are rejected by Zabbix', async () => {
    const { fetchImpl } = stubFetch([{ json: rpcError }, { json: rpcError }]);
    const verifier = createZabbixVerifier({ fetch: fetchImpl });
    await expect(verifier.verify(SERVER, 'sess-3')).resolves.toBeNull();
  });

  it('resolves null when the result has no usable username/userid', async () => {
    const { fetchImpl } = stubFetch([
      { json: { jsonrpc: '2.0', result: { sessionid: 'x' }, id: 1 } },
    ]);
    const verifier = createZabbixVerifier({ fetch: fetchImpl });
    await expect(verifier.verify(SERVER, 'sess-4')).resolves.toBeNull();
  });

  it('throws ZabbixUnreachableError on network failure, non-2xx and non-JSON answers', async () => {
    const network = stubFetch([{ throws: new TypeError('fetch failed') }]);
    await expect(
      createZabbixVerifier({ fetch: network.fetchImpl }).verify(SERVER, 's'),
    ).rejects.toBeInstanceOf(ZabbixUnreachableError);

    const gateway = stubFetch([{ status: 502, json: {} }]);
    await expect(
      createZabbixVerifier({ fetch: gateway.fetchImpl }).verify(SERVER, 's'),
    ).rejects.toThrow(/HTTP 502/);

    const nonsense = stubFetch([{ json: 'just a string' }]);
    await expect(
      createZabbixVerifier({ fetch: nonsense.fetchImpl }).verify(SERVER, 's'),
    ).rejects.toThrow(/not a JSON object/);
  });

  it('gives up after the timeout', async () => {
    const { fetchImpl } = stubFetch([{ hang: true }]);
    const verifier = createZabbixVerifier({ fetch: fetchImpl, timeoutMs: 20 });
    await expect(verifier.verify(SERVER, 's')).rejects.toThrow(/timed out/);
  });
});
