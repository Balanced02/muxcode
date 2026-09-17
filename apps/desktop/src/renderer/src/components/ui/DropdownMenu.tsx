import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef, type ComponentType, type ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

export const DropdownMenu = RadixMenu.Root;
export const DropdownMenuTrigger = RadixMenu.Trigger;
export const DropdownMenuGroup = RadixMenu.Group;

export const DropdownMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof RadixMenu.Content>>(function DropdownMenuContent(
  { className, sideOffset = 6, collisionPadding = 8, align = 'start', ...rest },
  ref,
) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        align={align}
        className={cn(
          'no-drag z-[90] min-w-[200px] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 text-text shadow-popover outline-none',
          'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
          className,
        )}
        {...rest}
      />
    </RadixMenu.Portal>
  );
});

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof RadixMenu.Item> {
  icon?: ComponentType<LucideProps>;
  /** Leading custom element (monogram). */
  leading?: ReactNode;
  shortcut?: string;
  /** Right-aligned mono meta. */
  meta?: ReactNode;
  destructive?: boolean;
  checked?: boolean;
}

/** B SPkXQ row menu item: 15 px icon, 13/500 label, destructive items in the error colour. */
export const DropdownMenuItem = forwardRef<HTMLDivElement, DropdownMenuItemProps>(function DropdownMenuItem(
  { icon: Icon, leading, shortcut, meta, destructive, checked, className, children, ...rest },
  ref,
) {
  return (
    <RadixMenu.Item
      ref={ref}
      className={cn(
        'flex h-8 cursor-default select-none items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium outline-none',
        'data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        destructive ? 'text-error' : 'text-text',
        className,
      )}
      {...rest}
    >
      {leading ?? (Icon && <Icon size={15} strokeWidth={2} aria-hidden className={destructive ? 'text-error' : 'text-text-3'} />)}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {meta && <span className="shrink-0 font-mono text-[11px] text-text-3">{meta}</span>}
      {shortcut && <span className="shrink-0 text-[10.5px] text-text-4">{shortcut}</span>}
      {checked && <Check size={13} strokeWidth={2.5} aria-hidden className="shrink-0 text-primary" />}
    </RadixMenu.Item>
  );
});

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return <RadixMenu.Separator className={cn('mx-1 my-1 h-px bg-border', className)} />;
}

export function DropdownMenuLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <RadixMenu.Label className={cn('type-section px-2.5 pt-2 pb-1', className)}>{children}</RadixMenu.Label>;
}
