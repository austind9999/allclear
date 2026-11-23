/**
 * Scrolling screen container with optional pull-to-refresh.
 *
 * Pull-to-refresh is gesture-only (touch): when the list is scrolled to the top
 * and the finger drags down more than 70 px, `onRefresh` runs and a small
 * "Refreshing…" line shows until it resolves.
 *
 * Every gesture is classified once, on the first move that travels more than
 * SLOP, and the classification holds until the finger lifts. Anything that is
 * not an unambiguous downward drag from the very top is a scroll, and a scroll
 * is left entirely to the browser. This matters on iOS: WebKit takes a gesture
 * over as soon as it decides the container is scrolling and then sends
 * `touchcancel` instead of `touchend`, so a handler that only listens for
 * `touchend` never learns the gesture ended and carries its state into the next
 * one.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react';

const THRESHOLD = 70;
/** Movement below this is jitter, not an intent to pull. */
const SLOP = 8;

type Gesture = 'none' | 'undecided' | 'pull' | 'scroll';

export default function Screen({
  children,
  variant = 'root',
  onRefresh,
  className = '',
  label,
}: {
  children: ReactNode;
  /** root tabs use the default; detail screens sit a little higher */
  variant?: 'root' | 'detail' | 'auth' | 'no-tabs';
  onRefresh?: () => Promise<void> | void;
  className?: string;
  /** accessible name for the main region */
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Tapping the iOS status bar should return the list to the top. Nothing
  // dispatches `statusTap` on its own - not Capacitor, not the system. iOS
  // never delivers a touch under the status bar to the app at all, so the
  // native side cannot recognise the tap directly; it catches it the only way
  // there is, with a hidden `scrollsToTop` scroll view, and dispatches this
  // event from that view's delegate (ios/App/App/AppDelegate.swift, which
  // explains what the view has to look like for iOS to ask it). On every other
  // platform nothing dispatches it and this listener simply never fires.
  useEffect(() => {
    const toTop = (): void => {
      const el = ref.current;
      if (!el || el.scrollTop === 0) return;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      el.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    };
    window.addEventListener('statusTap', toTop);
    return () => window.removeEventListener('statusTap', toTop);
  }, []);
  const startY = useRef(0);
  const gesture = useRef<Gesture>('none');
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const onTouchStart = useCallback(
    (e: TouchEvent) => {
      // Reset first, unconditionally: the previous gesture may have ended in a
      // `touchcancel` that this component never saw.
      gesture.current = 'none';
      setPull(0);
      if (!onRefresh || refreshing) return;
      const el = ref.current;
      const y = e.touches[0]?.clientY;
      if (!el || y === undefined || el.scrollTop > 0) return;
      startY.current = y;
      gesture.current = 'undecided';
    },
    [onRefresh, refreshing],
  );

  const onTouchMove = useCallback((e: TouchEvent) => {
    const g = gesture.current;
    if (g !== 'undecided' && g !== 'pull') return;
    const y = e.touches[0]?.clientY;
    if (y === undefined) return;
    const delta = y - startY.current;
    if (delta <= 0) {
      // Upward at any point means the finger is scrolling the list. Stand
      // down for the rest of the gesture and never look at it again.
      gesture.current = 'scroll';
      setPull(0);
      return;
    }
    if (g === 'undecided' && delta < SLOP) return;
    gesture.current = 'pull';
    setPull(Math.min(delta, THRESHOLD * 1.5));
  }, []);

  const onTouchEnd = useCallback(async () => {
    const shouldRefresh = gesture.current === 'pull' && pull >= THRESHOLD;
    gesture.current = 'none';
    setPull(0);
    if (shouldRefresh && onRefresh) {
      setRefreshing(true);
      try {
        await onRefresh();
      } finally {
        setRefreshing(false);
      }
    }
  }, [pull, onRefresh]);

  const onTouchCancel = useCallback(() => {
    gesture.current = 'none';
    setPull(0);
  }, []);

  const variantClass =
    variant === 'detail'
      ? ' screen--detail'
      : variant === 'auth'
        ? ' screen--auth'
        : variant === 'no-tabs'
          ? ' screen--no-tabs'
          : '';

  return (
    <div
      ref={ref}
      className={`screen${variantClass} ${className}`}
      role="main"
      aria-label={label}
      onTouchStart={onRefresh ? onTouchStart : undefined}
      onTouchMove={onRefresh ? onTouchMove : undefined}
      onTouchEnd={onRefresh ? onTouchEnd : undefined}
      onTouchCancel={onRefresh ? onTouchCancel : undefined}
    >
      {/*
        Only while the gesture is live. A permanently mounted zero-height
        element still takes the screen's flex gap, which pushed the first row
        of every screen 22 px down the page.
      */}
      {onRefresh && (refreshing || pull > 0) ? (
        <div
          className="ptr"
          aria-live="polite"
          style={{ height: refreshing || pull >= THRESHOLD ? 24 : pull / 3 }}
        >
          {refreshing
            ? 'Refreshing…'
            : pull >= THRESHOLD
              ? 'Release to refresh'
              : 'Pull to refresh'}
        </div>
      ) : null}
      {children}
    </div>
  );
}
