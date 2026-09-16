import type { LucideProps } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ComponentType } from 'react';
import { cn } from '../../lib/cn';
import { Tooltip } from '../ui/Tooltip';

export interface PanelIconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: ComponentType<LucideProps>;
  /** aria-label and tooltip. */
  label: string;
  shortcut?: string;
  /** Toggle state: primary icon (A SrMh4 terminal header), aria-pressed. */
  active?: boolean;
  /** Spin the icon (refresh in flight). */
  spinning?: boolean;
  iconClassName?: string;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
}

/**
 * 13 px header icon in a 22 px hit target (Changes header, terminal dock header): text-4 at rest, text on hover, primary when
 * active. IconButton's sizes are 12/13/15 px on text-3; the right column uses the quieter #55585E / #5E6167 icons.
 */
export const PanelIconButton = forwardRef<HTMLButtonElement, PanelIconButtonProps>(function PanelIconButton(
  { icon: Icon, label, shortcut, active, spinning, iconClassName, tooltipSide, className, type = 'button', ...rest },
  ref,
) {
  return (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide}>
      <button
        ref={ref}
        type={type}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          'inline-flex size-[22px] shrink-0 items-center justify-center rounded-[5px] transition-colors duration-150 ease-out',
          'hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40',
          active ? 'text-primary' : 'text-text-4 hover:text-text',
          className,
        )}
        {...rest}
      >
        <Icon size={13} strokeWidth={2} aria-hidden className={cn(spinning && 'animate-spin', iconClassName)} />
      </button>
    </Tooltip>
  );
});
