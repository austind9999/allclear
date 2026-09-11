---
name: Bug report
about: Something in Allclear does not work the way the README or the docs say it should
title: ''
labels: bug
assignees: ''
---

<!--
Before you paste anything: this is a public repository. Replace real host names, IP addresses,
server URLs, call signs, people and usernames with invented ones (kxyz-tx-01, zabbix.example.com,
Ada Dawson). Never include a session id, device token or webhook secret.
-->

## What happened

A clear description of the problem.

## What you expected

## Steps to reproduce

1.
2.
3.

If demo mode ("Try it with sample data") reproduces it, say so and name the scenario - that saves
everyone a lot of time.

## Environment

- Allclear version or commit:
- Platform: web (browser + version) / iOS (version, device) / Android (version, device) / push relay
- Zabbix version (`apiinfo.version`):
- Sign-in type: internal / LDAP / SAML
- Web builds: reverse proxy in front of `api_jsonrpc.php` (nginx, Caddy, Vite dev proxy...):

## Logs and screenshots

Browser console output, relay log lines (`LOG_LEVEL=debug` if needed) or a screenshot, with real
data redacted.

## Anything else

Workarounds, related issues, whether the Zabbix frontend shows the same thing.
