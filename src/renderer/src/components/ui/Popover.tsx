import * as RadixPopover from '@radix-ui/react-popover';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;
export const PopoverClose = RadixPopover.Close;

export interface PopoverContentProps extends ComponentPropsWithoutRef<typeof RadixPopover.Content> {
  /** Default 'md' = 346 px (New session popover). */
  width?: 'sm' | 'md' | 'lg' | 'auto';
}

const widths = { sm: 'w-[260px]', md: 'w-[346px]', lg: 'w-[420px]', auto: '' } as const;

/**
 * Elevated surface (DESIGN §4/§7): #191B1F-style fill, strong border, radius 12, soft shadow, fade + 4 px rise.
 * Compose with PopoverHeader / PopoverBody / PopoverFooter.
 */
export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(function PopoverContent(
  { className, width = 'md', sideOffset = 6, collisionPadding = 12, children, ...rest },
  ref,
) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'no-drag z-[55] overflow-hidden rounded-modal border border-border-strong bg-elevated text-text shadow-popover outline-none',
          'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
          widths[width],
          className,
        )}
        {...rest}
      >
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
});

export function PopoverHeader({ icon, title, subtitle, aside, className }: { icon?: ReactNode; title: ReactNode; subtitle?: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-h-11 items-center gap-2.5 border-b border-border px-3.5 py-2', className)}>
      {icon && <span className="flex shrink-0 text-primary">{icon}</span>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-text">{title}</div>
        {subtitle && <div className="truncate text-[11px] text-text-3">{subtitle}</div>}
      </div>
      {aside && <span className="shrink-0 text-[10.5px] text-text-4">{aside}</span>}
    </div>
  );
}

export function PopoverBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-3.5 p-3.5', className)}>{children}</div>;
}

export function PopoverFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex h-[52px] items-center justify-end gap-2 border-t border-border bg-elevated-footer px-3.5', className)}>{children}</div>
  );
}
