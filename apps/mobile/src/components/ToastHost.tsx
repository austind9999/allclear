import { useEffect, useState } from 'react';
import { useStore } from '@/store';
import type { Toast } from '@/store/types';

/** Bottom-centre toast; the store owns the 3.8 s lifetime, this owns the fade. */
export default function ToastHost() {
  const toast = useStore((s) => s.ui.toast);
  const dismissToast = useStore((s) => s.dismissToast);
  const [rendered, setRendered] = useState<Toast | null>(toast);

  /** Undo / Retry are one-shot: dismiss first so a second tap cannot repeat the action. */
  const runOnce = (fn: () => void) => () => {
    dismissToast();
    fn();
  };

  useEffect(() => {
    if (toast) {
      setRendered(toast);
      return;
    }
    const t = setTimeout(() => setRendered(null), 250);
    return () => clearTimeout(t);
  }, [toast]);

  if (!rendered) return null;
  return (
    <div className="toast-root" data-open={toast !== null} role="status" aria-live="polite">
      <div className="toast">
        <span>{rendered.text}</span>
        {rendered.undo ? (
          <button type="button" className="toast__undo" onClick={runOnce(rendered.undo)}>
            Undo
          </button>
        ) : null}
        {rendered.action ? (
          <button type="button" className="toast__undo" onClick={runOnce(rendered.action.run)}>
            {rendered.action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}
