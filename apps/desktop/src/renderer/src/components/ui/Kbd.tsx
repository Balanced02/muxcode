import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface KbdProps {
  children: ReactNode;
  className?: string;
}

/** Shortcut pill (DESIGN §3): mono 10.5 in a 6-radius surface-2 pill with a border, text-3. */
export function Kbd({ children, className }: KbdProps) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center gap-0.5 rounded-chip border border-border bg-surface-2 px-1.5',
        'font-mono text-[10.5px] leading-none font-normal whitespace-nowrap text-text-3',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export interface ShortcutHintProps {
  /** Glyph, e.g. "⌘⇧N" (see lib/shortcuts.ts shortcutGlyph). */
  children: ReactNode;
  className?: string;
  /** `pill` = Kbd; `plain` = bare glyph in text-4 (sidebar rows, header chips, primary buttons). Default plain. */
  variant?: 'plain' | 'pill';
}

/** Trailing shortcut glyph. Hidden from screen readers (the control's label carries the meaning). */
export function ShortcutHint({ children, className, variant = 'plain' }: ShortcutHintProps) {
  if (variant === 'pill') return <Kbd className={className}>{children}</Kbd>;
  return (
    <span aria-hidden className={cn('shrink-0 text-[10.5px] leading-none font-normal whitespace-nowrap text-text-4', className)}>
      {children}
    </span>
  );
}

export interface KeyHintProps {
  keys: ReactNode;
  label: string;
  className?: string;
}

/** Footer hint "↑↓ Navigate" (DESIGN §4 modal footer hint bar): small key pill + label in text-3. */
export function KeyHint({ keys, label, className }: KeyHintProps) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[10.5px] text-text-4', className)}>
      <Kbd className="h-4 min-w-4 px-1 text-[10px] text-text-3">{keys}</Kbd>
      <span>{label}</span>
    </span>
  );
}
