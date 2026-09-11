/**
 * Scrolling screen container with optional pull-to-refresh.
 *
 * Pull-to-refresh is gesture-only (touch): when the list is scrolled to the top
 * and the finger drags down more than 70 px, `onRefresh` runs and a small
 * "Refreshing…" line shows until it resolves.
 */
import { useCallback, useRef, useState, type ReactNode, type TouchEvent } from 'react';

const THRESHOLD = 70;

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
  const startY = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const onTouchStart = useCallback(
    (e: TouchEvent) => {
      if (!onRefresh || refreshing) return;
      const el = ref.current;
      if (el && el.scrollTop <= 0) startY.current = e.touches[0]?.clientY ?? null;
      else startY.current = null;
    },
    [onRefresh, refreshing],
  );

  const onTouchMove = useCallback((e: TouchEvent) => {
    if (startY.current === null) return;
    const y = e.touches[0]?.clientY ?? 0;
    const delta = y - startY.current;
    setPull(delta > 0 ? Math.min(delta, THRESHOLD * 1.5) : 0);
  }, []);

  const onTouchEnd = useCallback(async () => {
    if (startY.current === null) return;
    const shouldRefresh = pull >= THRESHOLD;
    startY.current = null;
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
