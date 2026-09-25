// The session's Chat tab as one surface (DESIGN §4 Composer "Drag-to-upload" and "Type to focus"): the whole main column — header,
// banners, transcript, permission card, queued messages, composer — is the drop zone for files, and a printable key pressed anywhere
// on it while the composer is not focused goes to the composer. The right panel (Changes, the terminal and browser docks), the sidebar
// and the other tabs are not part of it.
//
// The Composer inside registers itself (ComposerTarget) through ChatSurfaceContext and so keeps no drop zone of its own; a Composer with
// no ChatSurface around it (Mission Control's reply box) keeps its card-level zone, through the same useFileDrop. Neither feature runs
// while the composer is disabled (limited, switching, disconnected) or absent (any tab but Chat).

import { Paperclip } from 'lucide-react';
import { createContext, useCallback, useMemo, useState, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { dropLabel } from '../../lib/fileDrop';
import { CHAT_SURFACE_ATTR, useTypeToFocus } from '../../lib/typeToFocus';
import { useFileDrop } from './useFileDrop';

/** What the Composer offers the surface around it. */
export interface ComposerTarget {
  /** The composer can't send: no overlay, no drop, no type-to-focus. */
  disabled: boolean;
  /** Adds the files as attachment chips (saving those with no path on disk) and focuses the composer. */
  attach(files: File[]): void;
  /** Focuses the message field with the caret at the end of the draft (nothing selected). False when it could not. */
  focusForTyping(): boolean;
}

export interface ChatSurfaceHandle {
  /** Registers the composer; returns the unregister function (the composer's effect cleanup). */
  register(target: ComposerTarget): () => void;
}

export const ChatSurfaceContext = createContext<ChatSurfaceHandle | null>(null);

export interface ChatSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  /** The Chat tab is showing. Off on every other tab, whatever is registered. */
  enabled: boolean;
  children: ReactNode;
}

export function ChatSurface({ enabled, children, className, ...rest }: ChatSurfaceProps) {
  const [target, setTarget] = useState<ComposerTarget | null>(null);
  const register = useCallback((t: ComposerTarget) => {
    setTarget(t);
    return () => setTarget((cur) => (cur === t ? null : cur));
  }, []);
  const handle = useMemo<ChatSurfaceHandle>(() => ({ register }), [register]);

  const live = enabled && !!target && !target.disabled;
  const drop = useFileDrop({ enabled: live, onFiles: (files) => target?.attach(files) });
  useTypeToFocus(live, () => target?.focusForTyping() ?? false);

  return (
    <ChatSurfaceContext.Provider value={handle}>
      <div {...rest} {...{ [CHAT_SURFACE_ATTR]: '' }} className={cn('relative', className)} {...drop.handlers}>
        {children}
        {drop.active && <DropOverlay count={drop.count} variant="surface" />}
      </div>
    </ChatSurfaceContext.Provider>
  );
}

/**
 * The drop zone's overlay, the composer card's look at both sizes: a dashed `primary` outline over a `primary`-tinted `surface-2` wash
 * (light: `surface`), a paperclip and "Drop files to attach" (or "Drop 3 files to attach" when the drag says how many). `card` fills the
 * composer card. `surface` insets the outline 8 px into the chat column over a translucent, lightly blurred scrim of the column's own
 * `bg`, so the conversation stays faintly visible (you can see where the file is going) and the label sits on an `elevated` pill to
 * stay legible over it. Never takes pointer events: the drag keeps reaching the zone under it.
 */
export function DropOverlay({ count, variant }: { count?: number; variant: 'card' | 'surface' }) {
  const label = (
    <span className={cn('flex items-center gap-2 font-medium text-text', variant === 'card' ? 'text-[12.5px]' : 'text-[13px]')}>
      <Paperclip size={variant === 'card' ? 14 : 16} aria-hidden className="text-primary" />
      {dropLabel(count)}
    </span>
  );
  const zone = cn(
    'absolute flex items-center justify-center rounded-modal border border-dashed border-primary',
    'bg-[color-mix(in_srgb,var(--mux-primary)_8%,var(--mux-surface-2))] light:bg-[color-mix(in_srgb,var(--mux-primary)_8%,var(--mux-surface))]',
  );
  if (variant === 'card') {
    return (
      <div aria-hidden className={cn('pointer-events-none z-10 inset-0', zone)} data-testid="composer-dropzone" data-count={count}>
        {label}
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-30 bg-[color-mix(in_srgb,var(--mux-bg)_55%,transparent)] backdrop-blur-[3px]"
      data-testid="chat-dropzone"
      data-count={count}
    >
      <div
        className={cn(
          'absolute inset-2 flex items-center justify-center rounded-modal border border-dashed border-primary',
          'bg-[color-mix(in_srgb,var(--mux-primary)_7%,transparent)]',
        )}
      >
        <span className="rounded-full border border-border-strong bg-elevated px-4 py-2 shadow-popover">{label}</span>
      </div>
    </div>
  );
}
