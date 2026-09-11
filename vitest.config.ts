import { defineConfig } from 'vitest/config';

// One `vitest run` at the root exercises every workspace package.
export default defineConfig({
  test: {
    projects: ['packages/zabbix-client', 'apps/mobile', 'services/push-relay', 'scripts'],
  },
});
