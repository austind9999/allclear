/**
 * Bottom sheet container: backdrop, drag handle, close ×, 260 ms slide.
 * Content components render <SheetHeader> + their body inside.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { CloseIcon } from './primitives';

export function Sheet({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** accessible name for the dialog */
  label: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Move focus into the panel while it is open and hand it back on close.
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    restoreRef.current = active instanceof HTMLElement ? active : null;
    panelRef.current?.focus();
    return () => {
      const previous = restoreRef.current;
      restoreRef.current = null;
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);

  return (
    <div
      className="sheet-root"
      data-open={open}
      style={{ pointerEvents: open ? 'auto' : 'none' }}
      aria-hidden={!open}
    >
      <button
        type="button"
        className="sheet-backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        <div className="sheet-handle" />
        <button type="button" className="sheet-close" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        {children}
      </div>
    </div>
  );
}

export function SheetHeader({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stack-2" style={{ paddingRight: 40 }}>
      <div className="sheet-title">{title}</div>
      {sub ? <div className="sheet-sub">{sub}</div> : null}
    </div>
  );
}

/** 48 px option row with an optional hint on the right. */
export function SheetOption({
  onClick,
  children,
  hint,
  mark,
  lead,
}: {
  onClick: () => void;
  children: ReactNode;
  hint?: ReactNode;
  /** accent text such as "Current" or "Assigned" */
  mark?: ReactNode;
  lead?: ReactNode;
}) {
  return (
    <button type="button" className="sheet-option" onClick={onClick}>
      {lead}
      <span className="grow">{children}</span>
      {hint ? <span className="sheet-option__hint">{hint}</span> : null}
      {mark ? <span className="sheet-option__mark">{mark}</span> : null}
    </button>
  );
}
