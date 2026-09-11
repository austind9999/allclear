# Sample fixtures

Everything in this folder is **invented**. The stations (KXYZ, KQRS), hosts, addresses
(172.16.0.0/12), people and problems do not describe any real deployment. The fixtures seed
the in-memory demo transport (`src/demo/transport.ts`) and the unit tests, and they double
as examples of the wire shapes the client normalises.

The shapes follow the Zabbix 7.x API (`hostgroups`, not the 6.0 `groups`). The demo
transport rewrites them for older versions when asked to emulate one.

## sample-hosts.json

```jsonc
{
  "hosts": [
    {
      // host.get output, 7.x keys
      "hostid": "10001",
      "host": "kxyz-tx-01", // technical name (unique, referenced by problems)
      "name": "KXYZ main transmitter", // visible name
      "status": "0", // '0' monitored, '1' disabled (host.get filters on it)
      "maintenance_status": "0",
      "maintenanceid": "0",
      "maintenance_from": "0",
      "hostgroups": [{ "groupid": "11", "name": "KXYZ Transmitter Site" }],
      "parentTemplates": [{ "templateid": "10101", "name": "Nautel NV by SNMP" }],
      "interfaces": [
        {
          "interfaceid": "1",
          "ip": "172.16.10.11",
          "dns": "",
          "type": "2",
          "main": "1",
          "useip": "1",
          "port": "161",
        },
      ],
    },
  ],
}
```

Host groups match `config/boards.example.json` (KXYZ, KXYZ Transmitter Site, KQRS, Streaming,
Network, Network Equipment, Firewalls, Virtual machines, Linux servers, Windows Server,
Storage, UPS). The `Office devices` group is claimed by no board, so those hosts land under
the automatic _Unassigned hosts_ board. Template names are chosen to trip the default rules in
`config/kinds.json` (transmitters, UPS, switches, routers, storage, servers, printers,
ping-only devices).

The demo transport synthesises items, 24 h history and 30-day trends per host from the
template names (transmitters: Forward power / Reflected power / PA temperature; UPS: Battery
charge / Load / Runtime; STL: Link capacity / RSL / Link SNR / Errors 24h; switches: CPU
utilization / ICMP loss / Uptime / Ports up; routers and firewalls: the same without Ports up;
storage: Volume used / Disk temperature; servers: CPU / Memory / Uptime; certificate-only
hosts: Days until certificate expires; printers: Black toner / Pages printed). Every host also
gets an `icmpping` item so 30-day availability works.

While a host has an open Disaster "unreachable / off air" problem, items that a real poller
could not read (SNMP and agent metrics, marked `stale` in `src/demo/synth.ts`) keep their last
pre-outage value and timestamp instead of inventing fresh readings; `icmpping`, `icmppingsec`
and `icmppingloss` keep updating, because Zabbix keeps pinging.

## sample-problems.json

Times are relative so the demo is always "happening now". Fields ending in `Offset` are
seconds **before** now; `untilOffset`, `tillOffset` and `suppressUntilOffset` are seconds
**after** now. The transport converts them to absolute unix clocks when it seeds a scenario.

```jsonc
{
  "problems": [
    {
      "eventid": "100001",
      "objectid": "500001", // triggerid
      "host": "nas-backup-01", // technical host name from sample-hosts.json
      "name": "Backup NAS is unreachable",
      "severity": "5", // 0–5
      "clockOffset": 3000, // problem started 50 minutes ago
      "opdata": "Down (5m)",
      "tags": [{ "tag": "scope", "value": "availability" }],
      "acknowledged": "0",
      "acknowledges": [
        {
          "userid": "2",
          "clockOffset": 2100,
          "message": "…",
          "action": "6",
          "old_severity": "0",
          "new_severity": "0",
          "suppressUntilOffset": 3600,
        },
      ],
      "suppression_data": [{ "maintenanceid": "1", "untilOffset": 10800, "userid": "1" }],
      "trigger": { "description": "…expanded description…", "manual_close": "0", "url": "" },
      // optional: the item this problem is about, so Latest data agrees with the trigger.
      // The item reaches `value` when the problem starts, ramping over `rampSeconds` before
      // that (0 = a step). `key` must exist on the host's synthesised kind.
      "synth": { "key": "vfs.fs.pused", "value": 86, "rampSeconds": 86400 },
      "scenarios": ["degraded", "major"], // which demo scenarios include it
    },
  ],
  "maintenances": [
    {
      "maintenanceid": "1",
      "host": "nas-backup-01",
      "name": "…",
      "sinceOffset": 3600,
      "tillOffset": 10800,
      "scenarios": ["degraded", "major"],
    },
  ],
  "resolved": [
    // problem + recovery event pairs for the timeline
    {
      "eventid": "100901",
      "r_eventid": "100902",
      "objectid": "500901",
      "host": "edge-rtr-01",
      "name": "Edge router is unreachable",
      "severity": "4",
      "clockOffset": 9000,
      "recoveryOffset": 6300,
      "scenarios": ["all-clear", "degraded", "major"],
    },
  ],
}
```

Scenarios: `all-clear` has no open problems; `degraded` has eight problems covering all six
severities (one acknowledged with a message, one suppressed for an hour, one suppressed by a
maintenance, and one unsuppressed Disaster on a host that is not on air, so the headline reads
"1 system down"); `major` adds a Disaster at each transmitter site, so the headline becomes
"KXYZ & KQRS off air".

## sample-users.json

`user.get` output for five invented users. `roleid` 1/2/3 maps to the `type` reported by
`user.login` (User / Admin / Super admin). Demo sign-in accepts any username with a non-empty
password; `ada` is the default demo account, `denied` signs in but can see no host groups.
