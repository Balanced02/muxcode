// A context menu anchored at a point (right-click / Shift+F10 on a row). Radix has no context-menu package installed, so this is a
// DropdownMenu whose trigger is an invisible fixed 0×0 box at the pointer. Focus goes back to `returnFocus` when it closes.

import type { ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/DropdownMenu';

export interface MenuPoint {
  x: number;
  y: number;
}

export interface PointerMenuProps {
  point: MenuPoint | null;
  onClose(): void;
  /** Accessible name of the menu. */
  label: string;
  children: ReactNode;
  /** Element to focus after closing (the row the menu belongs to). Return false from `shouldReturnFocus` to skip (rename input). */
  returnFocus?: () => HTMLElement | null | undefined;
}

export function PointerMenu({ point, onClose, label, children, returnFocus }: PointerMenuProps) {
  return (
    <DropdownMenu open={!!point} onOpenChange={(o) => !o && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed size-0"
          style={{ left: point?.x ?? -9999, top: point?.y ?? -9999 }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={label}
        // The trigger is an invisible point, so name the menu itself instead of pointing at the trigger.
        aria-labelledby={undefined}
        align="start"
        side="bottom"
        sideOffset={2}
        className="min-w-[210px]"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const el = returnFocus?.();
          if (el && el.isConnected) el.focus({ preventScroll: true });
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Menu point for a keyboard-opened menu: the element's bottom-left corner. */
export function pointBelow(el: Element): MenuPoint {
  const r = el.getBoundingClientRect();
  return { x: r.left + 8, y: r.bottom };
}
