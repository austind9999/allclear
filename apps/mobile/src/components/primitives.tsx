/**
 * Small design-system primitives. Values match the design handoff; keep them
 * dumb and let screens compose them.
 */
import type { CSSProperties, ReactNode } from 'react';
import { CaretLeft, CaretRight, Check, X } from '@phosphor-icons/react';
import type { Severity } from '@allclear/zabbix-client';
import { glow, severityLabel, severityVar, tint } from '@/model/severity';

// ───────────────────────────── dots & marks ─────────────────────────────

export function Dot({
  color,
  glow: withGlow = false,
  size = 8,
  style,
}: {
  color: string;
  glow?: boolean;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <span
      className="dot"
      aria-hidden
      style={{
        width: size,
        height: size,
        background: color,
        boxShadow: withGlow ? `0 0 ${size + 2}px ${glow(color)}` : undefined,
        ...style,
      }}
    />
  );
}

export function SevMark({ color }: { color: string }) {
  return <span className="sev-mark" aria-hidden style={{ background: color }} />;
}

export function SevPill({ severity, large = false }: { severity: Severity; large?: boolean }) {
  const color = severityVar(severity);
  return (
    <span
      className={`sev-pill${large ? ' sev-pill--lg' : ''}`}
      style={{ color, background: tint(color) }}
    >
      {severityLabel(severity)}
    </span>
  );
}

// ───────────────────────────── text ─────────────────────────────

export function Kicker({
  children,
  right,
  className = '',
}: {
  children: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  if (right === undefined) return <div className={`kicker ${className}`}>{children}</div>;
  return (
    <div className={`row-baseline ${className}`}>
      <div className="kicker">{children}</div>
      <div className="meta">{right}</div>
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// ───────────────────────────── icons ─────────────────────────────

export function Chevron({ size = 12 }: { size?: number }) {
  return (
    <CaretRight
      size={size}
      weight="bold"
      color="var(--color-neutral-600)"
      style={{ flex: 'none' }}
      aria-hidden
    />
  );
}

export function CheckIcon({ size = 18 }: { size?: number }) {
  return <Check size={size} weight="bold" aria-hidden />;
}

// ───────────────────────────── controls ─────────────────────────────

export function Switch({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="switch"
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
    >
      <span className="switch__knob" />
    </button>
  );
}

/** A full-width row whose whole surface toggles the switch. */
export function SwitchRow({
  on,
  onChange,
  label,
  hint,
  lead,
  right,
  minHeight,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: ReactNode;
  lead?: ReactNode;
  right?: ReactNode;
  minHeight?: number;
}) {
  return (
    <button
      type="button"
      className="switch-row"
      style={minHeight ? { minHeight } : undefined}
      onClick={() => onChange(!on)}
      role="switch"
      aria-checked={on}
    >
      {lead}
      <span className="grow stack" style={{ gap: 1 }}>
        <span style={{ fontSize: 14 }}>{label}</span>
        {hint ? <span className="micro">{hint}</span> : null}
      </span>
      {right}
      <span className="switch" aria-hidden data-on={on} style={{ pointerEvents: 'none' }}>
        <span className="switch__knob" />
      </span>
    </button>
  );
}

export function Chip({
  selected,
  onClick,
  children,
  count,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
}) {
  return (
    <button type="button" className="chip" aria-pressed={selected} onClick={onClick}>
      {children}
      {count !== undefined ? <span className="chip__n">{count}</span> : null}
    </button>
  );
}

export function Seg<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { key: K; label: ReactNode }[];
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className="seg-opt"
          aria-pressed={o.key === value}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search hosts, templates, host groups',
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      className="input"
      type="search"
      inputMode="search"
      enterKeyHint="search"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      style={{ minHeight: 44 }}
    />
  );
}

// ───────────────────────────── header & cards ─────────────────────────────

export function BackHeader({
  label,
  onBack,
  right,
}: {
  label: string;
  onBack: () => void;
  right?: ReactNode;
}) {
  return (
    <div className="back-header">
      <button type="button" className="back-btn" onClick={onBack} aria-label={`Back to ${label}`}>
        <CaretLeft size={14} weight="bold" aria-hidden />
        <span>{label}</span>
      </button>
      {right !== undefined ? <span className="meta">{right}</span> : null}
    </div>
  );
}

export function Stat({
  label,
  value,
  color,
  text = false,
  className = '',
}: {
  label: string;
  value: ReactNode;
  color?: string;
  text?: boolean;
  className?: string;
}) {
  return (
    <div className={`stat ${className}`}>
      <div className="stat__label">{label}</div>
      <div className={`stat__value${text ? ' stat__value--text' : ''}`} style={{ color }}>
        {value}
      </div>
    </div>
  );
}

export function Avatar({
  initials,
  size = 36,
  accent = false,
}: {
  initials: string;
  size?: number;
  accent?: boolean;
}) {
  return (
    <div
      className={`avatar${accent ? ' avatar--accent' : ''}`}
      style={{ width: size, height: size, fontSize: Math.round(size / 3) }}
      aria-hidden
    >
      {initials}
    </div>
  );
}

export function CloseIcon({ size = 18 }: { size?: number }) {
  return <X size={size} weight="bold" aria-hidden />;
}
