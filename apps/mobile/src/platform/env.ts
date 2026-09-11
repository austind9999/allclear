/**
 * Typed view of the build-time environment. Everything is optional; the
 * defaults give a working dev setup with the Vite proxy and no push relay.
 */
export interface AppEnv {
  /** Vite dev server (import.meta.env.DEV) */
  dev: boolean;
  /** Path prefix the web build posts to instead of the Zabbix origin. */
  proxyPath: string;
  /** VITE_ZABBIX_PROXY_PATH was set explicitly (production web build behind a reverse proxy). */
  proxyPathConfigured: boolean;
  /**
   * VITE_ZABBIX_PROXY_TARGET was set, so the Vite dev/preview server is
   * actually forwarding /zabbix-proxy. Without it there is no proxy to use,
   * and a server that sends its own CORS headers can be called directly.
   */
  proxyTargetConfigured: boolean;
  /** Base URL of the push relay, without trailing slash, or null when not configured. */
  pushRelayUrl: string | null;
}

export const DEFAULT_PROXY_PATH = '/zabbix-proxy';

const trimSlashes = (s: string): string => s.replace(/\/+$/, '');

export function readEnv(): AppEnv {
  const env = import.meta.env;
  const path = (env.VITE_ZABBIX_PROXY_PATH ?? '').trim();
  const relay = trimSlashes((env.VITE_PUSH_RELAY_URL ?? '').trim());
  return {
    dev: Boolean(env.DEV),
    proxyPath: path ? trimSlashes(path) || DEFAULT_PROXY_PATH : DEFAULT_PROXY_PATH,
    proxyPathConfigured: path.length > 0,
    proxyTargetConfigured: (env.VITE_ZABBIX_PROXY_TARGET ?? '').trim().length > 0,
    pushRelayUrl: relay.length > 0 ? relay : null,
  };
}
