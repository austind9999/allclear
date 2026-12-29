/**
 * Keeps the Zabbix self-monitoring template honest.
 *
 * zabbix/allclear-relay-template.yaml collects every metric by JSONPath out of
 * one GET /healthz response. If a field here is renamed or moved, the template
 * does not fail loudly - the dependent item just goes unsupported on a server
 * nobody is looking at, and the trigger that was meant to catch a dead APNs key
 * silently never fires again.
 *
 * So: pull the JSONPaths straight out of the template and assert each one still
 * resolves against a real response from the running app.
 *
 * The file is read as text rather than parsed, because the relay has no YAML
 * dependency and is not worth adding one for; the paths appear in exactly one
 * shape (`- '$.a.b'`) and nothing else in the file looks like that.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeApp } from './helpers.js';

const TEMPLATE = fileURLToPath(
  new URL('../../../zabbix/allclear-relay-template.yaml', import.meta.url),
);

function templatePaths(): string[] {
  const text = readFileSync(TEMPLATE, 'utf8');
  const found = [...text.matchAll(/^\s*-\s*'(\$\.[A-Za-z0-9_.]+)'\s*$/gm)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
  return [...new Set(found)];
}

/** Resolves the `$.a.b` subset of JSONPath the template actually uses. */
function resolve(body: unknown, path: string): unknown {
  return path
    .replace(/^\$\./, '')
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      body,
    );
}

async function healthz(): Promise<unknown> {
  const t = makeApp({ apnsCritical: true, easHostGroups: ['EAS Transmitters'] });
  const res = await t.app.inject({ method: 'GET', url: '/healthz' });
  await t.app.close();
  return res.json();
}

describe('the Zabbix template matches what /healthz actually returns', () => {
  it('extracts the JSONPaths the template collects', () => {
    const paths = templatePaths();
    // A regex that silently matched nothing would make every assertion below
    // vacuously pass, so pin the count and a couple of known entries.
    expect(paths.length).toBe(14);
    expect(paths).toContain('$.apns');
    expect(paths).toContain('$.eas.critical');
    expect(paths).toContain('$.zabbixServers.restricted');
    expect(paths).toContain('$.uptimeKuma.enabled');
    expect(paths).toContain('$.uptimeKuma.easMonitors');
  });

  it('resolves every one of them against a real response', async () => {
    const body = await healthz();
    const missing = templatePaths().filter((p) => resolve(body, p) === undefined);
    expect(missing).toEqual([]);
  });

  it('polls the route the app actually serves', () => {
    const text = readFileSync(TEMPLATE, 'utf8');
    expect(text).toContain("url: '{$ALLCLEAR.RELAY_URL}/healthz'");
  });

  it('reports counts, never the names behind them', async () => {
    const body = await healthz();
    // The endpoint is unauthenticated. `groups` and `count` are numbers; the
    // group names and origins must not travel with them.
    expect(JSON.stringify(body)).not.toContain('EAS Transmitters');
    expect(resolve(body, '$.eas.groups')).toBe(1);
  });
});
