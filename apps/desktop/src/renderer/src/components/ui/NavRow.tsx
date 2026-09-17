import { forwardRef, type AnchorHTMLAttributes, type ComponentType, type ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface NavRowProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> {
  /** 15 px icon (lucide). Ignored when `leading` is set. */
  icon?: ComponentType<LucideProps>;
  /** Custom leading element (status dot, branch icon, ! icon) in a 13 px box. */
  leading?: ReactNode;
  label: ReactNode;
  /** Right side: count, shortcut glyph, monogram badge. */
  trailing?: ReactNode;
  selected?: boolean;
  /** `nav` = footer/nav rows (13/500, 30 px); `session` = sidebar session rows (12.5, 30 px, 600 when selected). */
  variant?: 'nav' | 'session';
  /** Renders a <button> when no href is given. */
  href?: string;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  disabled?: boolean;
}

/** DESIGN §4 NavItem / SidebarNavRow and Session row (sidebar chrome). Selected: chrome-selected fill (surface-3 in dark) + text colour. */
export const NavRow = forwardRef<HTMLElement, NavRowProps>(function NavRow(
  { icon: Icon, leading, label, trailing, selected, variant = 'nav', href, onClick, disabled, className, ...rest },
  ref,
) {
  const cls = cn(
    'group flex h-[30px] w-full min-w-0 items-center rounded-[7px] text-left transition-colors duration-150 ease-out',
    variant === 'nav' ? 'gap-[9px] px-[9px] text-[13px] font-medium' : 'gap-2 px-[7px] text-[12.5px] font-medium',
    selected ? 'bg-chrome-selected text-text' : 'text-text-2 hover:bg-chrome-hover hover:text-text',
    selected && variant === 'session' && 'font-semibold',
    disabled && 'pointer-events-none opacity-50',
    className,
  );
  const content = (
    <>
      {leading !== undefined ? (
        <span className="flex size-[13px] shrink-0 items-center justify-center">{leading}</span>
      ) : Icon ? (
        <Icon size={variant === 'nav' ? 15 : 13} strokeWidth={2} aria-hidden className={cn('shrink-0', selected ? 'text-text-2' : 'text-text-3')} />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing !== undefined && <span className="flex shrink-0 items-center gap-1.5 text-text-4">{trailing}</span>}
    </>
  );
  if (href !== undefined) {
    return (
      <a ref={ref as React.Ref<HTMLAnchorElement>} href={href} onClick={onClick} aria-current={selected ? 'page' : undefined} className={cls} {...rest}>
        {content}
      </a>
    );
  }
  return (
    <button
      ref={ref as React.Ref<HTMLButtonElement>}
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-current={selected ? 'page' : undefined}
      className={cls}
      {...(rest as React.ButtonHTMLAttributes<HTMLButtonElement>)}
    >
      {content}
    </button>
  );
});
