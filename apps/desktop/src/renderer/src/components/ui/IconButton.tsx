import { forwardRef, type ButtonHTMLAttributes, type ComponentType } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Spinner } from './Spinner';
import { Tooltip } from './Tooltip';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: ComponentType<LucideProps>;
  /** Required: becomes aria-label and the tooltip text. */
  label: string;
  /** Shortcut glyph shown in the tooltip ("⌘⇧C"). */
  shortcut?: string;
  /** xs 20 px, sm 24 px (panel headers), md 28 px (default). */
  size?: 'xs' | 'sm' | 'md';
  variant?: 'ghost' | 'outline';
  /** Pressed/active state (toggles). */
  active?: boolean;
  loading?: boolean;
  tooltip?: boolean;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  /** Override the icon colour class (e.g. text-warning for "reconnect"). */
  iconClassName?: string;
}

const sizes = { xs: 'size-5 rounded-[5px]', sm: 'size-6 rounded-chip', md: 'size-7 rounded-control' } as const;
const iconPx = { xs: 12, sm: 13, md: 15 } as const;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, shortcut, size = 'md', variant = 'ghost', active, loading, tooltip = true, tooltipSide, iconClassName, className, disabled, type = 'button', ...rest },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 items-center justify-center text-text-3 transition-colors duration-150 ease-out',
        'hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-40',
        variant === 'outline' && 'border border-border bg-surface-2',
        active && 'bg-surface-3 text-text',
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size={iconPx[size]} /> : <Icon size={iconPx[size]} strokeWidth={2} aria-hidden className={iconClassName} />}
    </button>
  );
  return tooltip ? (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide}>
      {button}
    </Tooltip>
  ) : (
    button
  );
});
