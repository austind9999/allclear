/**
 * "Request access" on the Access-denied screen: Zabbix has no API for asking
 * an administrator for host access, so the app writes a ready-to-send text to
 * the clipboard for the user to paste into mail or chat.
 */
export interface AccessRequestInput {
  username: string;
  displayName: string;
  server: string;
  /** unix seconds */
  now: number;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** "2026-09-05 10:41" in local time. */
export function formatLocalStamp(now: number): string {
  const d = new Date(now * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function buildAccessRequest(input: AccessRequestInput): string {
  const who =
    input.displayName && input.displayName !== input.username
      ? `${input.displayName} (${input.username})`
      : input.username;
  return [
    'Hello,',
    '',
    'Could you add my Zabbix account to a user group with host access? I can sign in, but I cannot see any hosts yet.',
    '',
    `Account: ${who}`,
    `Server: ${input.server}`,
    `Requested: ${formatLocalStamp(input.now)}`,
    '',
    'Thank you.',
    '',
    'Sent from Allclear',
  ].join('\n');
}

export const ACCESS_REQUEST_TOAST = 'Request text copied — send it to your Zabbix administrator';
export const ACCESS_REQUEST_FAILED_TOAST = "Couldn't copy the request text";
