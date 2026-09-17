import { forwardRef, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** sm 28 px (rows, banners), md 32 px (default), lg 38 px (onboarding / handoff footers). */
  size?: ButtonSize;
  /** 14 px leading icon (lucide). */
  icon?: ComponentType<LucideProps>;
  /** Trailing mono shortcut glyph, e.g. "⌘N" or "↵". */
  shortcut?: string;
  loading?: boolean;
  children?: ReactNode;
}

const base =
  'relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-semibold transition-colors duration-150 ease-out ' +
  'disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-1';

/**
 * DESIGN §4 buttons. Primary uses the Variant A treatment: `primary` fill with dark #1C0E07 text (the .pen screens), which also
 * keeps contrast above 4.5:1; secondary = surface-2 + border; ghost = transparent text-2; danger = error text on surface-2.
 */
const variants: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover active:brightness-95',
  secondary: 'border border-border bg-surface-2 text-text hover:bg-surface-3 hover:border-border-strong',
  ghost: 'bg-transparent text-text-2 hover:bg-surface-2 hover:text-text',
  danger: 'border border-border bg-surface-2 text-error hover:border-error/50 hover:bg-error-soft',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 rounded-control px-2.5 text-[12px]',
  md: 'h-8 gap-2 rounded-input px-3.5 text-[12.5px]',
  lg: 'h-[38px] gap-2.5 rounded-card px-4 text-[13px]',
};

const iconSize: Record<ButtonSize, number> = { sm: 13, md: 14, lg: 14 };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, shortcut, loading, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(base, variants[variant], sizes[size], loading ? 'disabled:opacity-85' : 'disabled:opacity-50', className)}
      {...rest}
    >
      {loading ? <Spinner size={iconSize[size]} /> : Icon ? <Icon size={iconSize[size]} strokeWidth={2} aria-hidden /> : null}
      {children}
      {shortcut && (
        <span
          aria-hidden
          className={cn('font-sans text-[11.5px] font-normal', variant === 'primary' ? 'text-on-primary-2' : 'text-text-4')}
        >
          {shortcut}
        </span>
      )}
    </button>
  );
});
