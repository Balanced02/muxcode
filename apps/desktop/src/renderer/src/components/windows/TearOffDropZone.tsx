// The tear-off's drop zone (DESIGN §6.20, direction B, samples png/b-2 and b-2b): while a session is dragged out of this window it covers
// the content area — everything right of the sidebar — with a dashed primary outline and a centred card: "Drop here to open in a new
// window", "“Fix flaky login test” moves with its chat, files, terminals and browser", "esc cancels". A drop on it opens the session in
// a window of its own, under the pointer. This is how a tear-off works with no "outside" to reach (the main window maximised or full
// screen), like Chrome detaching a tab inside its own window. Only the window the drag started in shows it (uiStore.sessionDrag is its
// own). Reduced motion: it appears without a fade.

import { useState, type DragEvent } from 'react';
import { cn } from '../../lib/cn';
import { isSessionDrag, SESSION_DRAG_TYPE } from '../../lib/fileDrop';
import { popOutSession } from '../../lib/sessionCarry';
import { useSummary } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { Kbd } from '../ui/Kbd';
import { AppWindowArrow } from './windowIcons';

export function TearOffDropZone() {
  const drag = useUiStore((s) => s.sessionDrag);
  const summary = useSummary(drag?.conversationId);
  const [over, setOver] = useState(false);
  if (!drag) return null;
  const title = summary?.conversation.title.trim() || 'This session';

  const accept = (e: DragEvent<HTMLDivElement>) => {
    if (!isSessionDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOver(true);
  };
  return (
    <div
      data-testid="tearoff-drop-zone"
      data-over={over || undefined}
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!isSessionDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const id = e.dataTransfer.getData(SESSION_DRAG_TYPE) || drag.conversationId;
        void popOutSession(id, { at: 'cursor' });
      }}
      className={cn(
        'absolute inset-0 z-40 flex items-center justify-center p-2 motion-safe:animate-fade-in',
        'bg-[color-mix(in_srgb,var(--mux-bg)_38%,transparent)]',
      )}
    >
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-2 rounded-[12px] border-[1.5px] border-dashed transition-colors duration-150',
          over ? 'border-primary bg-[color-mix(in_srgb,var(--mux-primary)_7%,transparent)]' : 'border-[color-mix(in_srgb,var(--mux-primary)_70%,transparent)]',
        )}
      />
      <div
        role="status"
        className="pointer-events-none relative flex w-[600px] max-w-[calc(100%-48px)] flex-col items-center gap-2 rounded-[14px] border border-border-strong bg-surface px-8 pt-6 pb-5 text-center shadow-float"
      >
        <span className="mb-1 flex size-10 items-center justify-center rounded-[10px] bg-primary-soft text-primary">
          <AppWindowArrow size={20} strokeWidth={2} aria-hidden />
        </span>
        <span className="text-[15px] font-semibold text-text">Drop here to open in a new window</span>
        <span className="text-[13px] text-text-2">
          “{title}” moves with its chat, files, terminals and browser
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-[12px] text-text-3">
          <Kbd>esc</Kbd> cancels
        </span>
      </div>
    </div>
  );
}
