/**
 * Clipboard + share + download. No plugin needed: the async Clipboard API works
 * inside Capacitor's WebView and in every current browser; the textarea
 * fallback covers insecure contexts and older engines, and the Blob download
 * gives the web build a route out when the clipboard is refused outright.
 */
export interface ClipboardPort {
  /** Resolves true when the text made it to the clipboard. */
  copy(text: string): Promise<boolean>;
  /** Native share sheet when the platform has one; resolves false when unavailable or dismissed. */
  share(text: string, title: string): Promise<boolean>;
  /** Save the text as a file through the browser; resolves false where that is impossible. */
  download(text: string, filename: string): Promise<boolean>;
}

function copyViaTextarea(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-1000px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  return copyViaTextarea(text);
}

export async function shareText(text: string, title: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ title, text });
      return true;
    }
  } catch {
    // user dismissed or the platform refused
  }
  return false;
}

/**
 * Last resort on the web: hand the text to the browser as a downloadable file.
 * The object URL is revoked straight away - the click has already started the
 * download by the time this returns.
 */
export async function downloadText(text: string, filename: string): Promise<boolean> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  let url: string | null = null;
  try {
    url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  } finally {
    if (url !== null) URL.revokeObjectURL(url);
  }
}

export const clipboard: ClipboardPort = {
  copy: copyText,
  share: shareText,
  download: downloadText,
};
