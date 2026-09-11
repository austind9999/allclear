/**
 * "Open in Zabbix". `window.open(url, '_blank')` is enough on every target:
 * browsers open a new tab, and Capacitor's WebView delegates hand `_blank`
 * targets to the system browser (Safari / Chrome) on iOS and Android, so no
 * extra plugin is needed.
 */
export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (typeof window === 'undefined') return;
  const w = window.open(url, '_blank', 'noopener,noreferrer');
  if (!w) {
    // Popup blocked: navigate the current tab as a last resort.
    window.location.assign(url);
  }
}
