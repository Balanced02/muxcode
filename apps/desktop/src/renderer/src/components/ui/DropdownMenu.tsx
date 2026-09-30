import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { forwardRef, useId, type ComponentPropsWithoutRef, type ComponentType, type ReactNode } from 'react';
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
  /**
   * A line of explanation under the label (DESIGN §6.20, direction B: "Chat, files, terminals and browser go with it"): 12 px text-3,
   * the item grows to two lines and its icon and shortcut sit on the label's line. Part of the item's accessible description.
   */
  description?: ReactNode;
}

/** B SPkXQ row menu item: 15 px icon, 13/500 label, destructive items in the error colour; optionally a line of explanation under it. */
export const DropdownMenuItem = forwardRef<HTMLDivElement, DropdownMenuItemProps>(function DropdownMenuItem(
  { icon: Icon, leading, shortcut, meta, destructive, checked, description, className, children, ...rest },
  ref,
) {
  const descriptionId = useId();
  const icon = leading ?? (Icon && <Icon size={15} strokeWidth={2} aria-hidden className={destructive ? 'text-error' : 'text-text-3'} />);
  return (
    <RadixMenu.Item
      ref={ref}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        'flex cursor-default select-none gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium outline-none',
        description ? 'items-start py-[7px]' : 'h-8 items-center',
        'data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        destructive ? 'text-error' : 'text-text',
        className,
      )}
      {...rest}
    >
      {description && icon ? <span className="flex h-[18px] shrink-0 items-center">{icon}</span> : icon}
      {description ? (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate leading-[18px]">{children}</span>
          <span id={descriptionId} className="text-[12px] leading-4 font-normal text-text-3" data-menu-description>{description}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">{children}</span>
      )}
      {meta && <span className={cn('shrink-0 font-mono text-[11px] text-text-3', description && 'leading-[18px]')}>{meta}</span>}
      {shortcut && <span className={cn('shrink-0 text-[10.5px] text-text-4', description && 'leading-[18px]')}>{shortcut}</span>}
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
