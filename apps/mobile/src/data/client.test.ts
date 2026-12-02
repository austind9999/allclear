import { describe, expect, it } from 'vitest';
import {
  DEMO_SERVER,
  createSessionClient,
  isDemoCredentials,
  isDemoServer,
  proxiedTransport,
  selectMode,
} from './client';
import type { PlatformInfo } from './client';
import type { AppEnv } from '@/platform/env';

const env = (over: Partial<AppEnv> = {}): AppEnv => ({
  dev: false,
  proxyPath: '/zabbix-proxy',
  proxyPathConfigured: false,
  proxyTargetConfigured: false,
  pushRelayUrl: null,
  ...over,
});

const platform = (isNative: boolean, e: AppEnv = env()): PlatformInfo => ({
  isNative: () => isNative,
  env: e,
});

describe('selectMode', () => {
  it('demo wins over everything', () => {
    expect(selectMode(platform(true), true)).toBe('demo');
    expect(selectMode(platform(false, env({ dev: true })), true)).toBe('demo');
  });

  it('native never uses a proxy', () => {
    expect(selectMode(platform(true), false)).toBe('native');
    expect(selectMode(platform(true, env({ proxyPathConfigured: true })), false)).toBe('native');
  });

  it('a configured proxy path routes through the proxy', () => {
    expect(selectMode(platform(false, env({ proxyPathConfigured: true })), false)).toBe(
      'web-proxy',
    );
  });

  /**
   * The dev server only forwards /zabbix-proxy when VITE_ZABBIX_PROXY_TARGET is
   * set. Without it there is no proxy to use, so going direct is correct - and
   * it works against any Zabbix that sends its own CORS headers.
   */
  it('dev uses the proxy only when a target is configured', () => {
    expect(
      selectMode(platform(false, env({ dev: true, proxyTargetConfigured: true })), false),
    ).toBe('web-proxy');
    expect(selectMode(platform(false, env({ dev: true })), false)).toBe('web-direct');
  });

  it('a plain web build with nothing configured goes direct', () => {
    expect(selectMode(platform(false), false)).toBe('web-direct');
  });
});

describe('isDemoServer', () => {
  it('matches the placeholder in any spelling', () => {
    expect(isDemoServer(DEMO_SERVER)).toBe(true);
    expect(isDemoServer('zabbix.demo.example')).toBe(true);
    expect(isDemoServer('HTTP://Zabbix.Demo.Example/')).toBe(true);
  });

  it('does not match a real server', () => {
    expect(isDemoServer('https://zabbix.example.com')).toBe(false);
    expect(isDemoServer('')).toBe(false);
  });
});

describe('proxiedTransport', () => {
  it('rewrites every request to the proxy path, whatever URL the client passes', async () => {
    const seen: string[] = [];
    const inner = {
      post: async (url: string) => {
        seen.push(url);
        return { status: 200, json: {} };
      },
    };
    const t = proxiedTransport(inner, '/zabbix-proxy');
    await t.post('https://zabbix.example.com/api_jsonrpc.php', {}, {});
    expect(seen).toEqual(['/zabbix-proxy/api_jsonrpc.php']);
  });
});

describe('isDemoCredentials', () => {
  it('accepts either demo username, case and padding insensitive', () => {
    expect(isDemoCredentials('ada', 'demo')).toBe(true);
    expect(isDemoCredentials('demo', 'demo')).toBe(true);
    expect(isDemoCredentials('  ADA  ', 'demo')).toBe(true);
    expect(isDemoCredentials('Demo', 'demo')).toBe(true);
  });

  it('requires the exact password - a real account must not fall into demo data', () => {
    expect(isDemoCredentials('ada', 'Demo')).toBe(false);
    expect(isDemoCredentials('ada', 'demo ')).toBe(false);
    expect(isDemoCredentials('ada', '')).toBe(false);
  });

  it('rejects any other username', () => {
    expect(isDemoCredentials('oncall', 'demo')).toBe(false);
    expect(isDemoCredentials('', 'demo')).toBe(false);
    // the denied-account demo still goes through the placeholder server
    expect(isDemoCredentials('denied', 'demo')).toBe(false);
  });
});

describe('demo client identity', () => {
  // The relay keys a registration on session.server. If a demo session ever
  // reported the empty string the user typed instead of the placeholder, the
  // relay would reject it and demo test pushes would silently stop working.
  it('reports the demo placeholder as the session server, whatever was typed', async () => {
    const { client, mode } = createSessionClient(
      { server: '', demo: { scenario: 'degraded' } },
      { isNative: () => true, env: env() },
    );
    expect(mode).toBe('demo');
    const session = await client.login('ada', 'demo');
    expect(session.server).toBe(DEMO_SERVER);
  });
});
