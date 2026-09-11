/**
 * A recording Transport for client tests: every call is captured (url, body,
 * headers) and answered from a per-method script.
 */
import type { Transport, TransportResponse, ZbxRpcError, ZbxRpcRequest } from '../../src/types';

export interface RecordedCall {
  url: string;
  body: ZbxRpcRequest;
  headers: Record<string, string>;
}

type Responder = unknown | ((params: unknown, call: RecordedCall) => unknown);

export interface MockTransportOptions {
  /** answer for apiinfo.version (default "7.0.9") */
  version?: string;
  /** method → result (value or function of params) */
  results?: Record<string, Responder>;
  /** method → JSON-RPC error to return instead of a result */
  errors?: Record<string, ZbxRpcError>;
  /** method → throw this (simulates a transport failure) */
  throws?: Record<string, Error>;
  /** HTTP status to report (default 200) */
  status?: number;
}

export interface MockTransport extends Transport {
  calls: RecordedCall[];
  /** calls for one method */
  of(method: string): RecordedCall[];
  /** the single call for a method (throws when 0 or >1) */
  only(method: string): RecordedCall;
  results: Record<string, Responder>;
  errors: Record<string, ZbxRpcError>;
}

export const NOT_AUTHORISED: ZbxRpcError = {
  code: -32602,
  message: 'Invalid params.',
  data: 'Session terminated, re-login, please.',
};

export const DEFAULT_LOGIN = {
  sessionid: 'sess-123',
  userid: '7',
  username: 'ada',
  name: 'Ada',
  surname: 'Dawson',
  roleid: '2',
  type: '2',
};

export function createMockTransport(options: MockTransportOptions = {}): MockTransport {
  const calls: RecordedCall[] = [];
  const results: Record<string, Responder> = {
    'apiinfo.version': options.version ?? '7.0.9',
    'user.login': DEFAULT_LOGIN,
    'user.checkAuthentication': DEFAULT_LOGIN,
    'user.logout': true,
    'event.acknowledge': (params: unknown) => ({
      eventids: (params as { eventids: string[] }).eventids,
    }),
    'maintenance.create': { maintenanceids: ['42'] },
    'maintenance.update': { maintenanceids: ['42'] },
    // read methods answer "nothing" unless a test scripts them
    'hostgroup.get': [],
    'host.get': [],
    'problem.get': [],
    'trigger.get': [],
    'event.get': [],
    'item.get': [],
    'history.get': [],
    'trend.get': [],
    'user.get': [],
    'maintenance.get': [],
    ...(options.results ?? {}),
  };
  const errors: Record<string, ZbxRpcError> = { ...(options.errors ?? {}) };
  const throws = options.throws ?? {};

  const transport: MockTransport = {
    calls,
    results,
    errors,
    of: (method) => calls.filter((c) => c.body.method === method),
    only(method) {
      const found = this.of(method);
      if (found.length !== 1) {
        throw new Error(`expected exactly one ${method} call, got ${found.length}`);
      }
      return found[0] as RecordedCall;
    },
    async post(url, body, headers): Promise<TransportResponse> {
      const req = body as ZbxRpcRequest;
      const call: RecordedCall = { url, body: req, headers: { ...headers } };
      calls.push(call);
      const method = req.method;
      if (throws[method]) throw throws[method];
      if (errors[method]) {
        return {
          status: options.status ?? 200,
          json: { jsonrpc: '2.0', error: errors[method], id: req.id },
        };
      }
      if (!(method in results)) {
        return {
          status: 200,
          json: {
            jsonrpc: '2.0',
            error: { code: -32601, message: 'Method not found.', data: method },
            id: req.id,
          },
        };
      }
      const responder = results[method];
      const result =
        typeof responder === 'function'
          ? (responder as (p: unknown, c: RecordedCall) => unknown)(req.params, call)
          : responder;
      return { status: options.status ?? 200, json: { jsonrpc: '2.0', result, id: req.id } };
    },
  };
  return transport;
}
