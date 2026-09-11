import { fileURLToPath, URL } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Zabbix sends no CORS headers, so a browser build cannot call the API directly.
 * For local development set VITE_ZABBIX_PROXY_TARGET=https://zabbix.example.com
 * in apps/mobile/.env.local; the app then posts to /zabbix-proxy/api_jsonrpc.php
 * and Vite forwards it. Production web builds need the same rule on your reverse
 * proxy (see docs/DEPLOY.md). Native builds call the server directly.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_ZABBIX_PROXY_TARGET;

  /**
   * Shared by `vite` and `vite preview`, so testing the production build on a
   * phone over the LAN reaches a real server the same way `pnpm dev` does.
   */
  const zabbixProxy = proxyTarget
    ? {
        '/zabbix-proxy': {
          target: proxyTarget,
          changeOrigin: true,
          secure: env.VITE_ZABBIX_PROXY_INSECURE !== 'true',
          rewrite: (path: string) => path.replace(/^\/zabbix-proxy/, ''),
        },
      }
    : undefined;

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icons/*.svg', 'icons/*.png'],
        manifest: {
          name: 'Allclear',
          short_name: 'Allclear',
          description: 'Problems, hosts and maintenance from your Zabbix server — on your phone.',
          theme_color: '#161826',
          background_color: '#161826',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // The default globs stop at js/css/html, which leaves the self-hosted
          // Inter subsets out of the precache: offline the app would fall back to
          // a system font and every row would reflow. Host names arrive from the
          // user's Zabbix in whatever script they use, so all subsets ship.
          globPatterns: ['**/*.{js,css,html,woff2}'],
          navigateFallbackDenylist: [/^\/zabbix-proxy/, /api_jsonrpc\.php/],
          runtimeCaching: [],
          // Drop precaches from older builds. Without this an installed app can
          // keep serving a cached page whose hashed script no longer exists on
          // the server, and it simply fails to start until it is reinstalled.
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
        },
      }),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      port: 5173,
      proxy: zabbixProxy,
    },
    preview: {
      port: 4173,
      proxy: zabbixProxy,
    },
    test: {
      name: 'mobile',
      environment: 'jsdom',
      setupFiles: ['./test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    },
  };
});
