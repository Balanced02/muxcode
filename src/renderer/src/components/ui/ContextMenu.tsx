// Right-click menus (DESIGN §4 menus): Radix ContextMenu with the DropdownMenu look — the same content surface, 32 px items with a 15 px icon,
// a right-aligned shortcut glyph and destructive items in the error colour.

import * as RadixContextMenu from '@radix-ui/react-context-menu';
import { forwardRef, type ComponentPropsWithoutRef, type ComponentType } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

export const ContextMenu = RadixContextMenu.Root;
export const ContextMenuTrigger = RadixContextMenu.Trigger;

export const ContextMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof RadixContextMenu.Content>>(function ContextMenuContent(
  { className, collisionPadding = 8, ...rest },
  ref,
) {
  return (
    <RadixContextMenu.Portal>
      <RadixContextMenu.Content
        ref={ref}
        collisionPadding={collisionPadding}
        className={cn(
          'no-drag z-[90] min-w-[210px] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 text-text shadow-popover outline-none',
          'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
          className,
        )}
        {...rest}
      />
    </RadixContextMenu.Portal>
  );
});

export interface ContextMenuItemProps extends ComponentPropsWithoutRef<typeof RadixContextMenu.Item> {
  icon?: ComponentType<LucideProps>;
  shortcut?: string;
  destructive?: boolean;
}

export const ContextMenuItem = forwardRef<HTMLDivElement, ContextMenuItemProps>(function ContextMenuItem(
  { icon: Icon, shortcut, destructive, className, children, ...rest },
  ref,
) {
  return (
    <RadixContextMenu.Item
      ref={ref}
      className={cn(
        'flex h-8 cursor-default select-none items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium outline-none',
        'data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        destructive ? 'text-error' : 'text-text',
        className,
      )}
      {...rest}
    >
      {Icon && <Icon size={15} strokeWidth={2} aria-hidden className={destructive ? 'text-error' : 'text-text-3'} />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="shrink-0 text-[10.5px] text-text-4">{shortcut}</span>}
    </RadixContextMenu.Item>
  );
});

export function ContextMenuSeparator({ className }: { className?: string }) {
  return <RadixContextMenu.Separator className={cn('mx-1 my-1 h-px bg-border', className)} />;
}
