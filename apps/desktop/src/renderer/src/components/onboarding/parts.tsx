// Small building blocks shared by the onboarding steps and the sign-in dialog (DESIGN §6.5, A AmE5L, B eXacd/ry65w/GFAXV).

import { Lock, type LucideProps } from 'lucide-react';
import { forwardRef, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { accountMonogram } from '@shared/accounts';
import { accountTintStyle } from '../../lib/accountColor';
import { cn } from '../../lib/cn';
import { useUiStore } from '../../state/uiStore';

/** Title-bar step dots (A AmE5L): 6 px, gap 7; current = primary, done = primary at 45 %, upcoming = border-strong. */
export function StepDots({ current, total, labels }: { current: number; total: number; labels?: readonly string[] }) {
  return (
    <span role="img" aria-label={`Step ${current + 1} of ${total}${labels?.[current] ? `: ${labels[current]}` : ''}`} className="flex items-center gap-[7px]" data-testid="onboarding-steps">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          aria-hidden
          data-state={i === current ? 'current' : i < current ? 'done' : 'upcoming'}
          className={cn(
            'size-1.5 rounded-full transition-colors duration-150',
            i === current ? 'bg-primary' : i < current ? 'bg-primary/45' : 'bg-border-strong light:bg-input-border',
          )}
        />
      ))}
    </span>
  );
}

export interface StepHeadingProps {
  /** Small uppercase kicker in primary (B eXacd "ACCOUNT DETECTED"). */
  kicker?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  /** A AmE5L 30/600 (-0.6 tracking) or B eXacd/ry65w 26/700. */
  size?: 'lg' | 'md';
  className?: string;
}

/** Step heading. Focused (tabIndex −1) when a step mounts, so screen readers announce the new step. */
export const StepHeading = forwardRef<HTMLHeadingElement, StepHeadingProps>(function StepHeading({ kicker, title, children, size = 'md', className }, ref) {
  return (
    <div className={cn('flex flex-col', size === 'lg' ? 'gap-2.5' : 'gap-2', className)}>
      {kicker && <div className="text-[11px] leading-4 font-semibold tracking-[0.055em] text-primary uppercase light:text-primary-text">{kicker}</div>}
      <h1
        ref={ref}
        tabIndex={-1}
        className={cn(
          'text-text outline-none',
          size === 'lg' ? 'text-[30px] leading-[1.2] font-semibold tracking-[-0.02em]' : 'text-[26px] leading-[1.25] font-bold tracking-[-0.01em]',
        )}
      >
        {title}
      </h1>
      {children && <p className={cn('text-text-2', size === 'lg' ? 'max-w-[560px] text-[14.5px] leading-[1.6]' : 'text-[14px] leading-normal')}>{children}</p>}
    </div>
  );
});

/** Focus the heading once when a step mounts (not on the first app render, where the window has no focus yet anyway). */
export function useFocusOnMount<T extends HTMLElement>(enabled = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (enabled) ref.current?.focus({ preventScroll: true });
  }, [enabled]);
  return ref;
}

/** "🔒 Credentials stay in the macOS Keychain, managed by Claude Code" (A AmE5L footer note). */
export function LockNote({ children, icon: Icon = Lock, className }: { children: ReactNode; icon?: ComponentType<LucideProps>; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-[7px] text-[11.5px] leading-4 text-text-3', className)}>
      <Icon size={12} strokeWidth={2} aria-hidden className="shrink-0 text-text-4" />
      <span>{children}</span>
    </span>
  );
}

export interface AccountAvatarProps {
  alias: string;
  color: string;
  size?: 28 | 40 | 48;
  className?: string;
}

/** Circular monogram (B eXacd 48 px avatar, ry65w 28 px rows) in the Variant A tint: account colour fill ~18 %, stroke ~45 %. */
export function AccountAvatar({ alias, color, size = 40, className }: AccountAvatarProps) {
  const font = size >= 48 ? 16 : size >= 40 ? 14 : 11;
  return (
    <span
      aria-hidden
      data-monogram={accountMonogram(alias || '?')}
      className={cn('inline-flex shrink-0 select-none items-center justify-center rounded-full leading-none font-bold tracking-[0.01em]', className)}
      style={{ width: size, height: size, fontSize: font, ...accountTintStyle(color, { stroke: true }) }}
    >
      {alias ? accountMonogram(alias) : '?'}
    </span>
  );
}

const INTERACTIVE = 'input, textarea, select, button, a[href], [role="switch"], [role="checkbox"], [role="button"], [contenteditable="true"]';

/**
 * ↵ outside any control runs the step's primary action (the "Continue ↵" hint). Ignored while the sign-in dialog (or any other
 * modal) is open, with modifiers, while composing text, or when focus is in a control (which handles Enter itself).
 */
export function useEnterKey(handler: () => void, enabled: boolean) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest(INTERACTIVE)) return;
      if (useUiStore.getState().signIn || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/**
 * Reveals `total` rows one after another once `active` turns on (the scan's progressive checkmarks). All at once with reduced
 * motion. Returns how many rows are revealed.
 */
export function useProgressiveReveal(total: number, active: boolean, stepMs = 110): number {
  const [count, setCount] = useState(() => (active && stepMs <= 0 ? total : 0));
  useEffect(() => {
    if (!active) {
      setCount(0);
      return;
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced || stepMs <= 0) {
      setCount(total);
      return;
    }
    let n = 0;
    setCount(0);
    const timer = setInterval(() => {
      n += 1;
      setCount(n);
      if (n >= total) clearInterval(timer);
    }, stepMs);
    return () => clearInterval(timer);
  }, [active, total, stepMs]);
  return active ? Math.min(count, total) : 0;
}

/** Key/value line in the advanced details panel. */
export function DetailLine({ label, children, mono = true, className }: { label: ReactNode; children: ReactNode; mono?: boolean; className?: string }) {
  return (
    <div className={cn('grid grid-cols-[132px_minmax(0,1fr)] items-baseline gap-3 py-[3px]', className)}>
      <dt className="text-[11.5px] text-text-3">{label}</dt>
      <dd className={cn('selectable min-w-0 break-words text-text-2', mono ? 'font-mono text-[11px]' : 'text-[12px]')}>{children}</dd>
    </div>
  );
}
