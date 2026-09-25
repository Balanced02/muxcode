// What a page asks the owner, drawn by MuxCode because the screencast cannot show it (ARCHITECTURE §5.19a, DESIGN §6.14; TF 5.14):
// JS dialogs (alert / confirm / prompt / beforeunload), the owner's file chooser, a single <select>'s popup — plus the pill that says
// Claude is working in another tab while the view is not following. Every answer goes through one channel (browser.answer).

import { Asterisk, EyeOff, FileUp, Frown, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { BrowserPrompt, BrowserPromptAnswer, BrowserSelectOption } from '@shared/browser';
import { cn } from '../../../lib/cn';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/Surfaces';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '../../ui/DropdownMenu';

type DialogPrompt = Extract<BrowserPrompt, { kind: 'dialog' }>;
type FilesPrompt = Extract<BrowserPrompt, { kind: 'files' }>;
type SelectPrompt = Extract<BrowserPrompt, { kind: 'select' }>;

/** The host a page's prompt names ("harbor.example.com says"); "This page" when the URL has none. */
export function promptHost(url: string | undefined): string {
  try {
    const host = url ? new URL(url).host : '';
    return host || 'This page';
  } catch {
    return 'This page';
  }
}

// Top centre, like a browser's own page dialogs. In the dock's short stage (down to ~118 px at its minimum height, and the stage clips)
// the offset shrinks to 8 px and the card scrolls inside the stage rather than losing its buttons below the edge.
const CARD = 'absolute top-[clamp(8px,4%,24px)] left-1/2 z-10 flex max-h-[calc(100%-16px)] w-[min(360px,calc(100%-24px))] -translate-x-1/2 flex-col gap-3 overflow-y-auto rounded-[12px] border border-border-strong bg-surface p-4 text-text shadow-popover';

/**
 * A JS dialog. Non-modal to MuxCode (aria-modal false: it belongs to the page, which is scrimmed under it), but it owns ↵ and Esc while
 * it has the focus — and stops them, so Esc never reaches a permission card or R3's Back. It takes the focus only when the owner was
 * already in the page (`autoFocus`): a dialog that Claude's action opened must not pull the keyboard out of the composer.
 */
export function DialogCard({ prompt, host, autoFocus, onAnswer }: {
  prompt: DialogPrompt; host: string; autoFocus: boolean; onAnswer(answer: Extract<BrowserPromptAnswer, { kind: 'dialog' }>): void;
}) {
  const [text, setText] = useState(prompt.defaultValue ?? '');
  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const leave = prompt.type === 'beforeunload';

  useEffect(() => {
    if (!autoFocus) return;
    (prompt.type === 'prompt' ? inputRef.current : okRef.current)?.focus({ preventScroll: true });
    if (prompt.type === 'prompt') inputRef.current?.select();
    // Once per dialog (keyed by its id): a re-render must not steal the focus back.
  }, [prompt.id]);

  const accept = () => onAnswer(prompt.type === 'prompt' ? { kind: 'dialog', accept: true, promptText: text } : { kind: 'dialog', accept: true });
  const dismiss = () => onAnswer({ kind: 'dialog', accept: false });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // An alert has only OK; Esc closes it the same way (the page just continues).
      if (prompt.type === 'alert') accept();
      else dismiss();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.target instanceof HTMLButtonElement && e.target !== okRef.current) return;   // ↵ on Cancel / Stay is that button's click
      e.preventDefault();
      e.stopPropagation();
      accept();
    }
  };

  const titleId = `browser-dialog-title-${prompt.id}`;
  const messageId = `browser-dialog-message-${prompt.id}`;
  return (
    <div
      ref={cardRef}
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      onKeyDown={onKeyDown}
      className={CARD}
      data-testid="browser-dialog"
      data-dialog-type={prompt.type}
    >
      {leave ? (
        <>
          <div id={titleId} className="text-[13px] font-semibold text-text">Leave site?</div>
          <p id={messageId} className="-mt-1.5 text-[12.5px] text-text-2">Changes you made may not be saved.</p>
        </>
      ) : (
        <>
          <div id={titleId} className="truncate text-[12px] font-medium text-text-2">{host} says</div>
          <p id={messageId} className="selectable -mt-1.5 max-h-[40vh] overflow-y-auto text-[13px] leading-relaxed break-words whitespace-pre-wrap text-text">
            {prompt.message}
          </p>
        </>
      )}
      {prompt.type === 'prompt' && (
        <input
          ref={inputRef}
          type="text"
          value={text}
          aria-label="Answer"
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          className="h-[33px] w-full rounded-input border border-input-border bg-surface-2 px-3 text-[13px] text-text outline-none focus:border-primary light:bg-surface"
          data-testid="browser-dialog-input"
        />
      )}
      <div className="flex items-center justify-end gap-2">
        {prompt.type !== 'alert' && (
          <Button size="sm" variant="secondary" onClick={dismiss} data-testid="browser-dialog-cancel">
            {leave ? 'Stay' : 'Cancel'}
          </Button>
        )}
        <Button ref={okRef} size="sm" variant="primary" onClick={accept} data-testid="browser-dialog-ok">
          {leave ? 'Leave' : 'OK'}
        </Button>
      </div>
      {prompt.from === 'agent' && (
        <p className="-mt-1 text-[11px] text-text-3">Claude's action opened this; Claude can answer it too.</p>
      )}
    </div>
  );
}

/** The owner's own file chooser (the agent uses upload_file): MuxCode's open panel picks the file, as a sheet on its window. */
export function FilesCard({ prompt, host, onAnswer }: {
  prompt: FilesPrompt; host: string; onAnswer(answer: Extract<BrowserPromptAnswer, { kind: 'files' }>): void;
}) {
  const [busy, setBusy] = useState(false);
  const titleId = `browser-files-title-${prompt.id}`;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    onAnswer({ kind: 'files', pick: false });
  };
  return (
    <div role="alertdialog" aria-modal="false" aria-labelledby={titleId} onKeyDown={onKeyDown} className={CARD} data-testid="browser-file-chooser">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-surface-2 text-text-2">
          <FileUp size={14} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <div id={titleId} className="truncate text-[13px] font-semibold text-text">{host} wants {prompt.multiple ? 'files' : 'a file'}</div>
          <p className="mt-0.5 text-[12px] text-text-2">
            {prompt.multiple ? 'Choose files from your Mac to give this page.' : 'Choose a file from your Mac to give this page.'}
          </p>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAnswer({ kind: 'files', pick: false })} data-testid="browser-file-cancel">
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          onClick={() => {
            setBusy(true);
            onAnswer({ kind: 'files', pick: true });
          }}
          data-testid="browser-file-choose"
        >
          {prompt.multiple ? 'Choose files…' : 'Choose file…'}
        </Button>
      </div>
    </div>
  );
}

/**
 * A page's <select>, opened by the owner: its popup is a native surface the screencast never shows (TF 5.14), so MuxCode opens its own
 * menu under the select's box. `scale` is canvas CSS px per page CSS px; `origin` is where the canvas sits inside the stage.
 */
export function SelectMenu({ prompt, scale, origin, onAnswer, onClosed }: {
  prompt: SelectPrompt; scale: number; origin: { left: number; top: number };
  onAnswer(answer: Extract<BrowserPromptAnswer, { kind: 'select' }>): void;
  /** After the menu closed, either way: the keyboard goes back to the page. */
  onClosed(): void;
}) {
  const answered = useRef(false);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    answered.current = false;
    setOpen(true);
  }, [prompt.id]);

  const anchor: CSSProperties = {
    position: 'absolute',
    left: origin.left + prompt.x * scale,
    top: origin.top + prompt.y * scale,
    width: Math.max(1, prompt.width * scale),
    height: Math.max(1, prompt.height * scale),
    pointerEvents: 'none',
  };
  const choose = (index: number | null) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer({ kind: 'select', index });
  };

  // Group headers come before the first option of each <optgroup>.
  const rows: Array<{ kind: 'group'; label: string } | { kind: 'option'; option: BrowserSelectOption; index: number }> = [];
  let group: string | undefined;
  prompt.options.forEach((option, index) => {
    if (option.group !== undefined && option.group !== group) rows.push({ kind: 'group', label: option.group });
    group = option.group;
    rows.push({ kind: 'option', option, index });
  });

  return (
    <DropdownMenu
      open={open}
      modal={false}
      onOpenChange={(next) => {
        if (next) return;
        setOpen(false);
        choose(null);
      }}
    >
      <DropdownMenuTrigger asChild>
        <span aria-hidden tabIndex={-1} style={anchor} data-testid="browser-select-anchor" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={2}
        style={{ minWidth: Math.max(120, prompt.width * scale) }}
        className="max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
        data-testid="browser-select"
      >
        {rows.map((row) => row.kind === 'group'
          ? <DropdownMenuLabel key={`g-${row.label}-${rows.indexOf(row)}`} className="text-[11px] text-text-3">{row.label}</DropdownMenuLabel>
          : (
            <DropdownMenuItem
              key={row.index}
              disabled={row.option.disabled}
              checked={row.index === prompt.selectedIndex}
              onSelect={() => choose(row.index)}
              className={cn('h-7 text-[12.5px]', row.option.group !== undefined && 'pl-4')}
              data-index={row.index}
            >
              {row.option.label || ' '}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Claude works in a tab the owner isn't looking at (not following): says where, and Follow brings the view there. Tab variant only. At the
 * stage's bottom centre, clear of a site's own header and account menu and of a page dialog (top centre). It floats on the page itself —
 * most often a white one, in either theme — so it takes the light float shadow, not the popover's deep drop (a dark smudge on white).
 */
export function AgentPill({ title, onFollow }: { title: string; onFollow(): void }) {
  return (
    <div
      className="absolute bottom-4 left-1/2 z-10 flex h-7 max-w-[min(420px,calc(100%-48px))] -translate-x-1/2 items-center gap-2 rounded-full border border-border-strong bg-surface pr-1 pl-2.5 text-[11.5px] text-text-2 shadow-float"
      data-testid="browser-agent-pill"
      role="status"
    >
      <Asterisk size={12} strokeWidth={2.6} aria-hidden className="mux-live-pulse shrink-0 text-primary light:text-primary-text" />
      <span className="min-w-0 truncate">Claude is working in “{title}”</span>
      <button
        type="button"
        onClick={onFollow}
        className="shrink-0 rounded-full px-2 py-0.5 font-semibold text-primary-text transition-colors duration-150 hover:bg-primary-soft"
        data-testid="browser-agent-pill-follow"
      >
        Follow
      </button>
    </div>
  );
}

/**
 * The viewed tab's page crashed (BrowserTab.crashed; Chrome's "Aw, Snap!"): no frame will come, so the stage says so, centred, with
 * Reload — which starts the page again (a navigation clears it too). Tokens only, like the other empty states.
 */
export function CrashedPage({ size, host, autoFocus, onReload }: { size: 'sm' | 'md'; host: string; autoFocus: boolean; onReload(): void }) {
  const reloadRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus) reloadRef.current?.focus({ preventScroll: true });
    // Once per crash (the component mounts with it).
  }, []);
  const name = promptHost(host);
  return (
    <div className="flex size-full items-center justify-center bg-surface" data-testid="browser-crashed">
      <EmptyState
        icon={Frown}
        size={size}
        title="This page crashed"
        action={(
          <Button ref={reloadRef} size="sm" variant="primary" icon={RotateCw} onClick={onReload} data-testid="browser-crashed-reload">
            Reload
          </Button>
        )}
      >
        Something went wrong while showing {name === 'This page' ? 'this page' : <span className="font-mono text-[0.95em] text-text">{name}</span>}.
        Reload to try again.
      </EmptyState>
    </div>
  );
}

/** The one sentence the in-app browser says for a visible window's background tab (TF 5.14 [E]). */
export const BACKGROUND_TAB_TEXT = "Chrome doesn't draw background tabs of a visible window.";

/**
 * The viewed tab is a background tab of a visible Chrome window (BrowserTab.background): Chrome draws no frame of it, so whatever the
 * surface still holds (the last tab's page, dimmed, or nothing) must not pass for it. Laid over the surface rather than replacing it, so
 * the surface is there to draw the tab's first frame the moment the owner brings it to the front in Chrome's own window. Nothing here
 * activates a window or a tab (§5.19 Focus).
 */
export function BackgroundTab({ size }: { size: 'sm' | 'md' }) {
  return (
    <div className="absolute inset-0 z-[5] flex items-center justify-center bg-surface" data-testid="browser-background-tab">
      <EmptyState icon={EyeOff} size={size} title={BACKGROUND_TAB_TEXT}>
        Bring this tab to the front in Chrome's window to see it here. With Show window off, every tab shows.
      </EmptyState>
    </div>
  );
}
