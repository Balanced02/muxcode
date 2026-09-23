// Modal (DESIGN §4): 620 px wide, elevated surface with a strong border, radius 12, large soft shadow, over a dark scrim;
// optional search header row and footer hint bar (↑↓ Navigate · ↵ Select · esc Close). Fade + scale 0.98 → 1 (§7).

import * as RadixDialog from '@radix-ui/react-dialog';
import { Asterisk, type LucideProps } from 'lucide-react';
import { forwardRef, type ComponentType, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { KeyHint } from './Kbd';

export const DialogClose = RadixDialog.Close;

export interface DialogHint {
  keys: string;
  label: string;
}

export const DEFAULT_DIALOG_HINTS: DialogHint[] = [
  { keys: '↑↓', label: 'Navigate' },
  { keys: '↵', label: 'Select' },
  { keys: 'esc', label: 'Close' },
];

export interface DialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Accessible title. Rendered visually only when `showTitle` (form dialogs); palette-style modals keep it screen-reader only. */
  title: string;
  description?: string;
  showTitle?: boolean;
  /** 620 (default, palette/switcher), 480 (forms), 720 (wide). */
  width?: 480 | 560 | 620 | 720;
  /** Offset from the top of the window; palette-style modals sit high (DESIGN A HvNQ4: y≈168 at 960). Default 'palette'. */
  placement?: 'palette' | 'center';
  children: ReactNode;
  /** Footer hint bar: label on the left (with the Claude mark) and key hints on the right. */
  footerLabel?: ReactNode;
  hints?: DialogHint[];
  /** Form-style footer (buttons) instead of the hint bar. */
  actions?: ReactNode;
  className?: string;
  onOpenAutoFocus?: (e: Event) => void;
  /**
   * Radix pass-through. Without a Radix trigger, closing leaves focus nowhere (on <body>); a dialog stacked over another calls
   * `e.preventDefault()` and focuses a control of the one below (the routine dialog's Project select after New project).
   */
  onCloseAutoFocus?: (e: Event) => void;
  /** Radix pass-throughs: call `e.preventDefault()` to keep the dialog open (e.g. an inline rename handles its own Esc). */
  onEscapeKeyDown?: (e: KeyboardEvent) => void;
  /** e.g. the sign-in dialog ignores background clicks while a sign-in is waiting. */
  onPointerDownOutside?: (e: Event) => void;
  onInteractOutside?: (e: Event) => void;
}

export function Dialog({
  open, onOpenChange, title, description, showTitle, width = 620, placement = 'palette', children, footerLabel, hints, actions, className, onOpenAutoFocus,
  onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, onInteractOutside,
}: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="no-drag fixed inset-0 z-50 bg-scrim data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
        {/* The wrapper's padding is the modal's margin: max-h-full keeps the whole modal (footer hints included) inside short windows. */}
        <div
          className={cn(
            'pointer-events-none fixed inset-0 z-50 flex justify-center px-4',
            placement === 'palette' ? 'items-start pt-[min(17.5vh,168px)] pb-6' : 'items-center py-10',
          )}
          data-testid="dialog-frame"
        >
          <RadixDialog.Content
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            onEscapeKeyDown={onEscapeKeyDown}
            onPointerDownOutside={onPointerDownOutside}
            onInteractOutside={onInteractOutside}
            {...(description ? {} : { 'aria-describedby': undefined })}
            className={cn(
              'no-drag pointer-events-auto flex max-h-full w-full flex-col overflow-hidden rounded-modal border border-border-strong bg-elevated text-text shadow-modal outline-none',
              'data-[state=open]:animate-modal-in data-[state=closed]:animate-modal-out',
              className,
            )}
            style={{ maxWidth: width }}
          >
            {showTitle ? (
              <div className="border-b border-border px-5 pt-4 pb-3.5">
                <RadixDialog.Title className="text-[15px] font-semibold text-text">{title}</RadixDialog.Title>
                {description && <RadixDialog.Description className="mt-1 text-[12.5px] text-text-2">{description}</RadixDialog.Description>}
              </div>
            ) : (
              <>
                <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
                {description ? <RadixDialog.Description className="sr-only">{description}</RadixDialog.Description> : null}
              </>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
            {actions && <DialogActions>{actions}</DialogActions>}
            {!actions && (footerLabel !== undefined || hints) && <DialogFooterHints label={footerLabel} hints={hints ?? DEFAULT_DIALOG_HINTS} />}
          </RadixDialog.Content>
        </div>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface DialogSearchHeaderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  icon: ComponentType<LucideProps>;
  /** Context chip on the right (session title, account). */
  context?: ReactNode;
}

/** Search header row: 16 px icon, 14–15 px input, context chip on the right (50 px, bottom border). */
export const DialogSearchHeader = forwardRef<HTMLInputElement, DialogSearchHeaderProps>(function DialogSearchHeader(
  { icon: Icon, context, className, ...rest },
  ref,
) {
  return (
    <div className="flex h-[50px] shrink-0 items-center gap-2.5 border-b border-border px-4">
      <Icon size={16} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
      <input
        ref={ref}
        className={cn('selectable h-full min-w-0 flex-1 bg-transparent text-[14.5px] text-text outline-none placeholder:text-text-3', className)}
        {...rest}
      />
      {context}
    </div>
  );
});

/** Context chip used in DialogSearchHeader (surface-3 pill, 11/500 text-2). */
export function DialogContextChip({ icon: Icon, children }: { icon?: ComponentType<LucideProps>; children: ReactNode }) {
  return (
    <span className="inline-flex h-[22px] max-w-[260px] shrink-0 items-center gap-1.5 rounded-chip bg-surface-3 px-2 text-[11px] font-medium text-text-2">
      {Icon && <Icon size={11} aria-hidden className="shrink-0 text-text-3" />}
      <span className="truncate">{children}</span>
    </span>
  );
}

export function DialogFooterHints({ label, hints = DEFAULT_DIALOG_HINTS, className }: { label?: ReactNode; hints?: DialogHint[]; className?: string }) {
  return (
    <div className={cn('flex h-9 shrink-0 items-center gap-3 border-t border-border bg-elevated-footer px-3.5', className)}>
      <Asterisk size={13} strokeWidth={2.5} aria-hidden className="shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate text-[11px] text-text-3">{label}</span>
      {hints.map((h) => (
        <KeyHint key={h.label} keys={h.keys} label={h.label} />
      ))}
    </div>
  );
}

export function DialogActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex h-[52px] shrink-0 items-center justify-end gap-2 border-t border-border bg-elevated-footer px-4', className)}>{children}</div>;
}

export function DialogSection({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex flex-col', className)}>
      {title && <div className="px-[18px] pt-3 pb-1.5 text-[10px] font-bold tracking-[0.08em] text-text-4 uppercase">{title}</div>}
      <div className="flex flex-col gap-0.5 px-2">{children}</div>
    </section>
  );
}
