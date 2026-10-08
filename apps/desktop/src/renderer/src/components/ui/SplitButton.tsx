import { ChevronDown, type LucideProps } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './DropdownMenu';

export interface SplitButtonProps {
  /** The main segment's label: it runs the default choice (`onClick`), which the menu lists first. */
  children: ReactNode;
  /** 11 px leading icon (lucide). */
  icon?: ComponentType<LucideProps>;
  onClick(): void;
  /** The menu's items (DropdownMenuItem, with descriptions), and any separator or footer note under them. */
  menu: ReactNode;
  /** Accessible name of the chevron segment ("More ways to restart"). */
  menuLabel: string;
  /** `xs` 24 px (a list row, beside Stop); `sm` 28 px. */
  size?: 'xs' | 'sm';
  /** The menu, controlled (a caller may open it on arrival); uncontrolled when omitted. */
  open?: boolean;
  onOpenChange?(open: boolean): void;
  disabled?: boolean;
  /**
   * The menu closed: by default focus goes back to the chevron. A choice that moved focus elsewhere (a new terminal tab) calls
   * `e.preventDefault()` here to keep it there.
   */
  onCloseAutoFocus?(e: Event): void;
  /** Width of the menu (default 376 px, room for two-line descriptions). */
  menuClassName?: string;
  className?: string;
  'data-testid'?: string;
}

/**
 * Split button (DESIGN §4): Button/Secondary with a default action on the left and a chevron that opens a DropdownMenu of the choices
 * on the right, one bordered `surface-2` pill with a hairline between the two. The chevron reads pressed (`surface-3`) while the menu is
 * open. The menu opens with its first item focused, so ↵ picks the default.
 */
export function SplitButton({
  children, icon: Icon, onClick, menu, menuLabel, size = 'xs', open, onOpenChange, disabled, onCloseAutoFocus, menuClassName, className, ...rest
}: SplitButtonProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const setOpen = (o: boolean) => {
    if (open === undefined) setOwnOpen(o);
    onOpenChange?.(o);
  };
  // Open with the first choice focused (and so highlighted), however the menu was opened: ↵ then picks the default.
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => content.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);
  const segment = cn(
    'inline-flex h-full items-center transition-colors duration-150 hover:bg-surface-3 disabled:pointer-events-none',
    'focus-visible:outline-2 focus-visible:-outline-offset-2',
  );
  return (
    <div
      className={cn(
        'inline-flex shrink-0 overflow-hidden rounded-chip border border-border bg-surface-2 font-medium text-text',
        size === 'xs' ? 'h-6 text-[11px]' : 'h-7 text-[12px]',
        disabled && 'opacity-50',
        className,
      )}
      data-testid={rest['data-testid']}
    >
      <button type="button" disabled={disabled} onClick={onClick} className={cn(segment, size === 'xs' ? 'gap-[5px] px-2' : 'gap-1.5 px-2.5')} data-split="main">
        {Icon && <Icon size={size === 'xs' ? 11 : 13} strokeWidth={2} aria-hidden />}
        {children}
      </button>
      <DropdownMenu open={isOpen} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button
            type="button"
            aria-label={menuLabel}
            className={cn(segment, 'border-l border-border text-text-2 data-[state=open]:bg-surface-3 data-[state=open]:text-text', size === 'xs' ? 'px-[5px]' : 'px-1.5')}
            data-split="menu"
          >
            <ChevronDown size={12} strokeWidth={2} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent ref={content} align="end" onCloseAutoFocus={onCloseAutoFocus} className={cn('w-[376px] max-w-[calc(100vw-16px)]', menuClassName)}>
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** A footer note under a menu's items (DESIGN §4 split button): 11 px text-4, after a separator. Not an item: it is never focused. */
export function MenuNote({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-1.5 pb-[7px] text-[11px] leading-[15px] text-text-4" data-menu-note>{children}</div>;
}
