import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'zabbix-client',
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
  },
});
