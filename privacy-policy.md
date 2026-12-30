---
layout: default
title: Privacy Policy
description: Privacy policy for the Allclear Monitoring app
---

# Privacy Policy — Allclear Monitoring

**Effective date: 30 December 2026**

Allclear Monitoring ("the app") is an iOS and Android client for
[Zabbix](https://www.zabbix.com/), published by Austin Dickson ("the developer"). This policy
describes exactly what the app does with information. It is specific to the app; it is not a
general website policy, and no other privacy policy applies to it.

## Summary

The app contains no analytics, no crash reporting, no advertising and no tracking of any kind. The
developer does not collect, receive or have access to information about how you use the app, what
device you use, or what version you are running. No information is sold, rented or shared for
marketing purposes.

The app connects directly to a Zabbix server that **you** specify. Your monitoring data stays
between your device and that server.

## Information stored on your device

The app stores a **Zabbix session identifier** issued by your Zabbix server when you sign in. On
iOS and Android it is held in the operating system keychain or keystore; in a web browser it is
held in browser storage.

**Your password is not stored.** It is sent once to your own Zabbix server to obtain a session
identifier, and is not retained afterwards.

If you enable "stay signed in", the session identifier persists between launches. If you do not, it
is discarded when the session ends. Signing out erases it.

Your notification preferences — which severity levels you wish to be alerted about, and your chosen
alert sound — are also stored on the device.

If you enable biometric unlock, authentication is performed entirely by the operating system. The
app receives only a success or failure result. Your fingerprint or face data is never available to
the app and never leaves your device.

## Information sent to your Zabbix server

The app communicates directly with the Zabbix server address you enter. Your username, password at
sign-in, session identifier and all monitoring queries go to that server and to no other
destination.

That server is operated by you or your organisation. This policy does not govern it; its operator
determines how it handles your information.

## Information sent to the push relay

Push notifications are optional. If you do not enable them, nothing described in this section
occurs and the app contacts no server other than your Zabbix server.

If you do enable them, the app registers with a **push relay** — a self-hosted companion service.
The relay is not operated by the developer as a public service; it is deployed and run by the
organisation that uses it, on infrastructure that organisation controls. The operator of your relay
is the party responsible for the information it holds.

At registration, the app sends the relay:

- the push token issued to the app by Apple or Google;
- the platform (`ios` or `android`);
- the address of your Zabbix server;
- your Zabbix session identifier, used once to verify who you are;
- your notification preferences.

The relay verifies that session identifier against your Zabbix server to confirm your identity, and
then stores:

- the push token;
- the platform;
- your Zabbix server address;
- your Zabbix username and user ID, which are required to route an alert to the correct person;
- a **SHA-256 hash** of the session identifier — never the identifier itself;
- the date you registered and the date the relay last heard from your device;
- your notification preferences.

The relay stores nothing else. It does not record your device model, operating system version, app
version, IP-derived location, or any measure of how you use the app.

## Information handled by Apple and Google

Delivering a push notification necessarily involves Apple's Push Notification service on iOS, or
Firebase Cloud Messaging on Android. These services receive the push token and the content of the
notification, which may include a host name, a problem description and a severity level.

This is inherent to push notifications on these platforms and cannot be avoided while the feature
is enabled. Apple and Google handle that information under their own privacy policies. If you would
prefer that no alert content pass through them, disable push notifications; the app remains fully
usable without them.

## What the app does not collect

- No analytics or usage measurement.
- No crash or error reporting.
- No advertising identifiers, advertising networks or marketing trackers.
- No location data.
- No contacts, photos, calendar or other device content.
- No device model, operating system version or app version.
- No third-party software development kits that collect data.

## Demonstration mode

The app includes a demonstration mode that generates fictitious monitoring data on the device for
evaluation purposes. The data is synthetic. No real monitoring system is contacted.

## Retention and deletion

Information held by the relay persists only while your device remains registered.

- Signing out unregisters your device, and its record is deleted.
- If Apple or Google reports that a push token is no longer valid, the relay deletes that record
  automatically.
- Deleting the app removes everything stored on the device.

To have a relay record removed directly, contact the operator of that relay.

## Security

The session identifier is stored using the operating system's own protected storage. Communication
with the relay uses HTTPS. The relay stores a hash of your session identifier rather than the
identifier itself, so the stored value cannot be used to access your Zabbix account.

No system can be guaranteed to be completely secure, and no such guarantee is made here.

## Children

The app is a technical tool intended for professional use. It is not directed at children, and no
information is knowingly collected from children.

## Changes to this policy

This policy may be updated. The effective date above will change when it is, and the full revision
history is public in the repository that hosts this file.

## Contact

Questions about this policy may be raised at
<https://github.com/austind9999/allclear/issues>.

Questions about a particular relay deployment, including requests to delete a device record, should
be directed to the organisation that operates that relay.
