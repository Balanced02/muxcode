import type { ComponentType, ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'error' | 'purple';

export interface BadgeProps {
  tone?: Tone;
  /**
   * `status` (DESIGN §4 Badge/Status): surface-2, 3×8, radius 6, 11/600 in the tone colour ("Connected", "Disconnected", "Current").
   * `soft`: tone-tinted fill, pill, 11/500 tone text ("Recommended").
   * `found`: tinted fill + icon, radius 6, 11/600 ("✓ Found" in the discovery rows).
   * `count`: surface-3, radius 5, mono 10 text-2 (panel header counts).
   */
  variant?: 'status' | 'soft' | 'found' | 'count';
  icon?: ComponentType<LucideProps>;
  /** Leading 6 px dot in the tone colour. */
  dot?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
}

const toneText: Record<Tone, string> = {
  neutral: 'text-text-3',
  primary: 'text-primary light:text-primary-text',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  purple: 'text-purple',
};

const softFill: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-text-2',
  primary: 'bg-primary-soft text-primary-text',
  success: 'bg-success-soft text-success-text',
  warning: 'bg-warning-soft text-warning-text ring-1 ring-inset ring-warning-border',
  error: 'bg-error-soft text-error-text',
  purple: 'bg-purple/15 text-purple-text',
};

const dotFill: Record<Tone, string> = {
  neutral: 'bg-text-3',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
  purple: 'bg-purple',
};

export function Badge({ tone = 'neutral', variant = 'status', icon: Icon, dot, className, children, title }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap leading-none',
        variant === 'status' && ['h-5 gap-1.5 rounded-chip bg-surface-2 px-2 text-[11px] font-semibold', toneText[tone]],
        variant === 'soft' && ['h-[18px] gap-1 rounded-full px-2 text-[10.5px] font-semibold', softFill[tone]],
        variant === 'found' && ['h-5 gap-1 rounded-chip pr-2 pl-1.5 text-[11px] font-semibold', softFill[tone]],
        variant === 'count' && 'h-4 rounded-[5px] bg-surface-3 px-1.5 font-mono text-[10px] text-text-2 tabular',
        className,
      )}
    >
      {dot && <span aria-hidden className={cn('size-1.5 rounded-full', dotFill[tone])} />}
      {Icon && <Icon size={11} strokeWidth={2.5} aria-hidden className={variant === 'found' ? toneText[tone] : undefined} />}
      {children}
    </span>
  );
}

export interface StatusDotProps {
  tone?: Tone;
  size?: 6 | 7 | 8;
  className?: string;
  /** Accessible status text; omit when adjacent text says it. */
  label?: string;
  /** Gentle opacity pulse (running). */
  pulse?: boolean;
}

export function StatusDot({ tone = 'success', size = 7, className, label, pulse }: StatusDotProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('inline-block shrink-0 rounded-full', dotFill[tone], pulse && 'animate-shimmer', className)}
      style={{ width: size, height: size }}
    />
  );
}
