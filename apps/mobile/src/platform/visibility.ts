/**
 * "Is the app in front of the user?" - combines the page Visibility API with
 * Capacitor's appStateChange so polling pauses in the background on every
 * target and resumes (with an immediate refresh) when the app comes back.
 */
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';

export interface VisibilitySource {
  isVisible(): boolean;
  /** Fires with true/false on every change; returns an unsubscribe function. */
  subscribe(cb: (visible: boolean) => void): () => void;
}

export function createVisibility(
  isNative: () => boolean = () => Capacitor.isNativePlatform(),
): VisibilitySource {
  let nativeActive = true;
  return {
    isVisible() {
      const docVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
      return docVisible && nativeActive;
    },
    subscribe(cb) {
      const onDoc = (): void => cb(document.visibilityState !== 'hidden' && nativeActive);
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onDoc);

      let handle: PluginListenerHandle | null = null;
      let disposed = false;
      if (isNative()) {
        App.addListener('appStateChange', ({ isActive }) => {
          nativeActive = isActive;
          cb(
            isActive && (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
          );
        })
          .then((h) => {
            if (disposed) void h.remove();
            else handle = h;
          })
          .catch(() => {
            /* plugin missing - the document listener still works */
          });
      }
      return () => {
        disposed = true;
        if (typeof document !== 'undefined')
          document.removeEventListener('visibilitychange', onDoc);
        if (handle) void handle.remove();
      };
    },
  };
}

/** Always-visible source for tests. */
export function alwaysVisible(): VisibilitySource {
  return { isVisible: () => true, subscribe: () => () => {} };
}
