/**
 * Build-time variables the app reads from `import.meta.env`. Documented in
 * apps/mobile/.env.example; none of them is required.
 */
interface ImportMetaEnv {
  /** Dev-only: the Zabbix server Vite forwards `/zabbix-proxy` to (see vite.config.ts). */
  readonly VITE_ZABBIX_PROXY_TARGET?: string;
  /** Path prefix of the reverse proxy in front of api_jsonrpc.php for web builds. Default "/zabbix-proxy". */
  readonly VITE_ZABBIX_PROXY_PATH?: string;
  /** Dev-only: "true" to accept a self-signed certificate on the proxy target. */
  readonly VITE_ZABBIX_PROXY_INSECURE?: string;
  /** Base URL of the optional push relay (services/push-relay). Push registration is skipped when unset. */
  readonly VITE_PUSH_RELAY_URL?: string;
}
