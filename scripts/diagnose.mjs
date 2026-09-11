#!/usr/bin/env node
/**
 * Allclear roll-up diagnostic.
 *
 * Answers "why does the app show numbers that disagree with my Zabbix?" without
 * anyone having to hand over their inventory. It signs in with your own
 * account, pulls exactly what the app pulls, and prints AGGREGATE COUNTS ONLY -
 * no host names, no addresses, no user names, no problem text.
 *
 *   node scripts/diagnose.mjs --server https://zabbix.example.com/zabbix --user alice
 *
 * The password is read from the ZABBIX_PASSWORD environment variable, or
 * prompted for with the echo turned off. It is never written to disk, never
 * printed, and never included in any output file.
 *
 * With --fixture <path> it also writes an ANONYMISED copy of the data - every
 * name replaced by a generated one, addresses replaced by documentation-range
 * IPs - which reproduces a roll-up problem without disclosing anything real.
 * Read the file before sharing it; the mapping is not kept.
 */
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';

// ───────────────────────────── arguments ─────────────────────────────

function parseArgs(argv) {
  const out = { server: '', user: '', fixture: null, insecure: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--server') out.server = argv[++i] ?? '';
    else if (a === '--user') out.user = argv[++i] ?? '';
    else if (a === '--fixture') out.fixture = argv[++i] ?? null;
    else if (a === '--insecure') out.insecure = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown argument "${a}". Try --help.`);
  }
  return out;
}

const USAGE = `
Allclear roll-up diagnostic - prints counts only, never names.

  node scripts/diagnose.mjs --server <url> --user <username> [options]

  --server <url>      Zabbix front end, including any subpath, e.g.
                      https://zabbix.example.com/zabbix
  --user <username>   your Zabbix account
  --fixture <path>    also write an anonymised copy of the data
  --insecure          accept a self-signed certificate
  -h, --help          this text

The password comes from ZABBIX_PASSWORD, or is prompted for.
`;

/** Prompt without echoing the password back to the terminal. */
function askPassword(prompt) {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // Suppress echo: swallow the output writes while the answer is typed.
    const output = rl.output;
    let muted = false;
    rl._writeToOutput = (s) => {
      if (!muted) output.write(s);
    };
    rl.question(prompt, (answer) => {
      muted = false;
      output.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
    rl.on('SIGINT', () => {
      rl.close();
      reject(new Error('cancelled'));
    });
  });
}

// ───────────────────────────── JSON-RPC ─────────────────────────────

function normalizeServer(input) {
  const t = (input ?? '').trim();
  if (!t) throw new Error('--server is required');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  const url = new URL(withScheme);
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api_jsonrpc\.php$/i, '');
  return `${url.origin}${path}`;
}

function makeRpc(endpoint, state) {
  let id = 1;
  return async function rpc(method, params, withAuth = true) {
    const body = { jsonrpc: '2.0', method, params, id: id++ };
    const headers = { 'Content-Type': 'application/json-rpc' };
    if (withAuth && state.sessionid) {
      if (state.bearer) headers.Authorization = `Bearer ${state.sessionid}`;
      else body.auth = state.sessionid;
    }
    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${method}: server did not return JSON (HTTP ${res.status}). Wrong subpath?`);
    }
    if (json.error) {
      const d = json.error.data ? ` - ${json.error.data}` : '';
      throw new Error(`${method}: ${json.error.message}${d}`);
    }
    return json.result;
  };
}

// ───────────────────────────── helpers ─────────────────────────────

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const flag = (v) => v === '1' || v === 1 || v === true;
const SEV_NAME = ['Not classified', 'Information', 'Warning', 'Average', 'High', 'Disaster'];
const pct = (n, d) => (d === 0 ? '0%' : `${Math.round((n / d) * 100)}%`);

function line(label, value, note = '') {
  const pad = label.padEnd(46, ' ');
  console.log(`  ${pad}${String(value)}${note ? `   ${note}` : ''}`);
}

function heading(text) {
  console.log(`\n${text}\n${'-'.repeat(text.length)}`);
}

// ───────────────────────────── anonymisation ─────────────────────────────

/**
 * Stable pseudonyms. The mapping lives only for the run, so the same real name
 * gets the same fake name inside one file and nothing links back afterwards.
 */
function makeAnonymiser() {
  const maps = new Map();
  return (kind, real) => {
    if (real === undefined || real === null || real === '') return real;
    let m = maps.get(kind);
    if (!m) {
      m = new Map();
      maps.set(kind, m);
    }
    const existing = m.get(real);
    if (existing) return existing;
    const n = m.size + 1;
    const fake =
      kind === 'host'
        ? `host-${String(n).padStart(3, '0')}.example.net`
        : kind === 'group'
          ? `Group ${n}`
          : kind === 'template'
            ? `Template ${n}`
            : kind === 'trigger'
              ? `Trigger condition ${n}`
              : kind === 'problem'
                ? `Problem ${n}`
                : kind === 'user'
                  ? `user${n}`
                  : `${kind}-${n}`;
    m.set(real, fake);
    return fake;
  };
}

// ───────────────────────────── main ─────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const server = normalizeServer(args.server);
  const user = args.user.trim();
  if (!user) throw new Error('--user is required');
  if (args.insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const password = process.env.ZABBIX_PASSWORD ?? (await askPassword(`Password for ${user}: `));
  if (!password) throw new Error('no password given');

  const state = { sessionid: null, bearer: false };
  const rpc = makeRpc(`${server}/api_jsonrpc.php`, state);

  const version = await rpc('apiinfo.version', [], false);
  const [maj, min] = String(version).split('.').map(Number);
  state.bearer = maj > 7 || (maj === 7 && min >= 0);
  const selectGroupsKey = maj > 6 || (maj === 6 && min >= 2) ? 'selectHostGroups' : 'selectGroups';

  const login = await rpc('user.login', { username: user, password, userData: true }, false);
  state.sessionid = login.sessionid ?? login;

  try {
    const groups = await rpc('hostgroup.get', { output: ['groupid', 'name'], with_hosts: true });
    const hosts = await rpc('host.get', {
      output: ['hostid', 'host', 'name', 'status', 'maintenance_status', 'maintenanceid'],
      [selectGroupsKey]: ['groupid', 'name'],
      selectParentTemplates: ['name'],
      selectInterfaces: ['ip', 'dns', 'type', 'main'],
      filter: { status: 0 },
    });
    const rawProblems = await rpc('problem.get', {
      output: 'extend',
      selectTags: 'extend',
      selectAcknowledges: 'extend',
      selectSuppressionData: 'extend',
      recent: false,
      sortfield: ['eventid'],
      sortorder: 'DESC',
    });
    const problems = rawProblems.filter((p) => p.source === '0' && p.object === '0');
    const triggerids = [...new Set(problems.map((p) => p.objectid))];
    const triggers = triggerids.length
      ? await rpc('trigger.get', {
          triggerids,
          selectHosts: ['hostid', 'host', 'name'],
          expandDescription: true,
          output: ['triggerid', 'description', 'manual_close', 'priority', 'url'],
        })
      : [];
    const byTrigger = new Map(triggers.map((t) => [t.triggerid, t]));

    // ── the joins the app relies on ──
    const hostIds = new Set(hosts.map((h) => h.hostid));
    const inMaintenance = new Set(
      hosts.filter((h) => flag(h.maintenance_status)).map((h) => h.hostid),
    );

    let noTrigger = 0;
    let triggerNoHosts = 0;
    let hostNotInList = 0;
    let linked = 0;
    const unhealthyHosts = new Set();
    let counted = 0;
    let acknowledged = 0;
    let suppressed = 0;
    const countedBySev = new Map();

    for (const p of problems) {
      const t = byTrigger.get(p.objectid);
      const refs = t?.hosts ?? [];
      if (!t) noTrigger += 1;
      else if (refs.length === 0) triggerNoHosts += 1;

      const known = refs.filter((r) => hostIds.has(r.hostid));
      if (refs.length > 0 && known.length === 0) hostNotInList += 1;
      if (known.length > 0) linked += 1;

      const isSuppressed = flag(p.suppressed) || (p.suppression_data ?? []).length > 0;
      const hostInMaint = known.some((r) => inMaintenance.has(r.hostid));
      if (flag(p.acknowledged)) acknowledged += 1;
      if (isSuppressed) suppressed += 1;

      const sev = num(p.severity);
      if (!isSuppressed && !hostInMaint) {
        counted += 1;
        countedBySev.set(sev, (countedBySev.get(sev) ?? 0) + 1);
        // the app marks a host unhealthy from Warning (2) upward
        if (sev >= 2) for (const r of known) unhealthyHosts.add(r.hostid);
      }
    }

    const total = hosts.length;
    const healthy = total - unhealthyHosts.size;

    // ── report ──
    console.log(`\nAllclear diagnostic - counts only, no names\n${'='.repeat(44)}`);
    line('Zabbix version', version);
    line('Auth style the app will use', state.bearer ? 'Bearer header' : 'auth in body');
    line('Host-group select parameter', selectGroupsKey);

    heading('Inventory');
    line('Host groups visible', groups.length);
    line('Monitored hosts', total);
    line('Hosts in maintenance', inMaintenance.size);

    heading('Problems');
    line('Problems returned', rawProblems.length);
    line('Trigger problems (what the app keeps)', problems.length);
    line('Distinct triggers', triggerids.length);
    line('Triggers returned by trigger.get', triggers.length);
    line('Acknowledged', acknowledged, pct(acknowledged, problems.length));
    line('Suppressed or in maintenance', suppressed, pct(suppressed, problems.length));
    line('Counted (drive the headline and counts)', counted);
    for (const sev of [5, 4, 3, 2, 1, 0]) {
      const n = countedBySev.get(sev) ?? 0;
      if (n) line(`  counted ${SEV_NAME[sev]}`, n);
    }

    heading('Problem to host linking - where roll-ups break');
    line('Problems linked to a known host', linked, pct(linked, problems.length));
    line(
      'Problems whose trigger was not returned',
      noTrigger,
      noTrigger ? '<-- breaks roll-up' : '',
    );
    line('Triggers that named no host', triggerNoHosts, triggerNoHosts ? '<-- breaks roll-up' : '');
    line(
      'Hosts named but missing from host.get',
      hostNotInList,
      hostNotInList ? '<-- breaks roll-up' : '',
    );

    heading('What the Status screen should show');
    line('Hosts healthy', `${healthy} of ${total}`);
    line('Hosts unhealthy', unhealthyHosts.size);
    const down = countedBySev.get(5) ?? 0;
    const degraded = (countedBySev.get(4) ?? 0) + (countedBySev.get(3) ?? 0);
    line(
      'Headline',
      down
        ? `${down} system(s) down`
        : degraded
          ? `${degraded} system(s) degraded`
          : 'All systems healthy',
    );

    if (healthy === total && counted > 0) {
      console.log(
        '\n  NOTE: every host reads healthy while problems are counted. That is the\n' +
          '  contradiction being chased - the linking lines above say which join failed.',
      );
    }

    // ── optional anonymised fixture ──
    if (args.fixture) {
      const fake = makeAnonymiser();
      const out = {
        note: 'Anonymised Allclear diagnostic capture. Every name is generated; addresses are documentation-range.',
        version: String(version),
        hosts: hosts.map((h, i) => ({
          hostid: h.hostid,
          host: fake('host', h.host),
          name: fake('host', h.name),
          status: h.status,
          maintenance_status: h.maintenance_status,
          maintenanceid: h.maintenanceid,
          hostgroups: (h.hostgroups ?? h.groups ?? []).map((g) => ({
            groupid: g.groupid,
            name: fake('group', g.name),
          })),
          parentTemplates: (h.parentTemplates ?? []).map((t) => ({
            name: fake('template', t.name),
          })),
          interfaces: (h.interfaces ?? []).map((n) => ({
            ip: `198.51.100.${(i % 254) + 1}`,
            dns: '',
            type: n.type,
            main: n.main,
          })),
        })),
        problems: problems.map((p) => ({
          eventid: p.eventid,
          objectid: p.objectid,
          source: p.source,
          object: p.object,
          clock: p.clock,
          name: fake('problem', p.name),
          severity: p.severity,
          acknowledged: p.acknowledged,
          suppressed: p.suppressed,
          opdata: '',
          tags: (p.tags ?? []).map((t) => ({ tag: t.tag, value: '' })),
          acknowledges: (p.acknowledges ?? []).map((a) => ({
            acknowledgeid: a.acknowledgeid,
            userid: a.userid,
            clock: a.clock,
            action: a.action,
            message: '',
            old_severity: a.old_severity,
            new_severity: a.new_severity,
          })),
          suppression_data: p.suppression_data ?? [],
        })),
        triggers: triggers.map((t) => ({
          triggerid: t.triggerid,
          description: fake('trigger', t.description),
          priority: t.priority,
          manual_close: t.manual_close,
          hosts: (t.hosts ?? []).map((h) => ({
            hostid: h.hostid,
            host: fake('host', h.host),
            name: fake('host', h.name),
          })),
        })),
        hostgroups: groups.map((g) => ({ groupid: g.groupid, name: fake('group', g.name) })),
      };
      await writeFile(args.fixture, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
      console.log(
        `\n  Anonymised capture written to ${args.fixture}\n` +
          '  Every name in it is generated. Please skim it before sharing.',
      );
    }
    console.log('');
  } finally {
    await rpc('user.logout', []).catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(`\nDiagnostic failed: ${e.message}\n`);
  process.exit(1);
});
