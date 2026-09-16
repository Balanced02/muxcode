import { ShieldAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PermissionRequest } from '@shared/models';
import { cn } from '../../lib/cn';
import { useSessionStore, type PermissionDecision } from '../../state/sessionStore';
import { selectAnyOverlayOpen, useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { DiffView } from '../ui/DiffView';
import { useSessionChat } from './chat/SessionContext';
import { TOOL_TARGET_TONE, TOOL_VERB_TONE, toolIcon } from './chat/ToolCard';
import { EDIT_TOOLS, editHunks, hunksToPatch, inputOf, relativePath, toolTarget, toolVerb, type ToolItem } from './chat/toolInfo';

export interface PermissionPromptProps {
  conversationId: string;
  requests: PermissionRequest[];
}

/** A pending request as a tool item, so the transcript helpers (target, diff hunks) apply to it. */
function asToolItem(r: PermissionRequest): ToolItem {
  return { kind: 'tool_use', id: r.requestId, toolUseId: r.toolUseId, name: r.toolName, input: r.input, status: 'running', ts: 0, segmentIndex: 0 };
}

const DENY_MESSAGE = 'The user denied this tool use.';
/** A command preview is for reading, not for a heredoc of a whole file. */
const COMMAND_PREVIEW_CHARS = 4_000;

/** Marks the composer textarea: the only text field whose esc / empty ↵ answer a waiting permission request. */
export const PERMISSION_KEYS_ATTR = 'data-permission-keys';

/** Should a keydown reach the prompt? Not while typing, not inside an overlay/popover, not for a focused control. */
function promptKeyTarget(e: KeyboardEvent): boolean {
  // A held key auto-repeats: it must not answer the next request in the queue as well.
  if (e.defaultPrevented || e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  if (selectAnyOverlayOpen(useUiStore.getState())) return false;
  if (typeof document !== 'undefined') {
    // An open menu, popover or dialog owns Enter/Esc (a tooltip does not).
    if (document.querySelector('[role="dialog"]')) return false;
    for (const w of document.querySelectorAll('[data-radix-popper-content-wrapper]')) if (!w.querySelector('[role="tooltip"]')) return false;
  }
  const t = e.target as HTMLElement | null;
  if (!t || typeof t.closest !== 'function') return true;
  // Esc and ↵ in any other text field (the commit message, a search box, the terminal) belong to that field: leaving the commit box
  // with esc must not deny a tool, and ↵ there must not allow one. Only the composer hands them to the prompt.
  const editable = t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm');
  if (editable && !editable.closest(`[${PERMISSION_KEYS_ATTR}="composer"]`)) return false;
  if (e.key === 'Enter') {
    if (t.closest('button, a[href], [role="button"], [role="tab"], [role="menuitem"], select, [contenteditable="true"]')) return false;
    if ((t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement) && t.value.trim() !== '') return false;
  }
  return true;
}

/**
 * Inline permission card above the composer (DESIGN §6.1): tool + target, a diff preview for edits (a command preview for Bash),
 * Allow ↵ (primary) / Always allow (when the CLI offers suggestions) / Deny esc, and the queue count.
 */
export function PermissionPrompt({ conversationId, requests }: PermissionPromptProps) {
  const respond = useSessionStore((s) => s.respondPermission);
  const { cwd } = useSessionChat();
  const request = requests[0];
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const tool = useMemo(() => (request ? asToolItem(request) : undefined), [request]);

  const decide = async (decision: PermissionDecision) => {
    if (!request || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await respond(conversationId, request.requestId, decision);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
      e.preventDefault();
      void decideRef.current(e.key === 'Enter' ? { behavior: 'allow' } : { behavior: 'deny', message: DENY_MESSAGE });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  if (!request || !tool) return null;
  const Icon = toolIcon(request.toolName);
  const input = inputOf(tool);
  const suggestions = request.suggestions ?? [];
  const isEdit = EDIT_TOOLS.has(request.toolName);
  const command = request.toolName === 'Bash' && typeof input.command === 'string' ? input.command : '';
  const title = request.title?.trim() || `Allow Claude to use ${request.displayName ?? toolVerb(tool)}?`;
  const detail = request.description?.trim() || request.decisionReason?.trim() || (typeof input.description === 'string' ? input.description.trim() : '');

  return (
    <div className="mx-auto w-full max-w-[832px] shrink-0 px-4 pb-2" data-testid="permission-prompt">
      <div
        role="alertdialog"
        aria-modal={false}
        aria-labelledby="permission-title"
        // Light: a white card lifted by the soft two-layer popover shadow (a black 40 % drop reads as a smudge on white).
        className="relative flex flex-col gap-2.5 overflow-hidden rounded-card border border-border bg-tool-card py-2.5 pr-3 pl-4 shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)] light:bg-surface light:shadow-popover"
      >
        <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-warning" />
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert size={14} aria-hidden className="shrink-0 text-warning" />
          <span id="permission-title" className="min-w-0 flex-1 truncate text-[13px] font-semibold text-text">{title}</span>
          {requests.length > 1 && (
            <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${requests.length} requests waiting`}>
              1 of {requests.length}
            </span>
          )}
        </div>

        <div className="flex h-[22px] min-w-0 items-center gap-2">
          <Icon size={12} aria-hidden className="shrink-0 text-text-3" />
          <span className={cn('shrink-0 text-[11.5px] font-semibold', TOOL_VERB_TONE)}>{request.displayName ?? toolVerb(tool)}</span>
          {/* A blocked path inside the project reads relative, like the tool rows (an absolute temp or home path truncates away the file name). */}
          <span className={cn('min-w-0 flex-1 truncate font-mono text-[11px]', TOOL_TARGET_TONE)} title={request.blockedPath ?? toolTarget(tool, cwd)}>
            {request.blockedPath ? relativePath(request.blockedPath, cwd) : toolTarget(tool, cwd)}
          </span>
        </div>
        {detail && <p className="-mt-1 text-[12px] leading-snug text-text-2">{detail}</p>}

        {isEdit && <DiffView path={toolTarget(tool, cwd)} patch={hunksToPatch(editHunks(tool))} collapseAfter={8} maxHeight={260} />}
        {command.includes('\n') || command.length > 80 ? (
          <pre className="selectable max-h-[132px] overflow-auto rounded-[7px] border border-border-soft bg-terminal px-2.5 py-1.5 font-mono text-[11.5px] leading-[18px] whitespace-pre-wrap break-words text-text-2">
            {command.length > COMMAND_PREVIEW_CHARS ? `${command.slice(0, COMMAND_PREVIEW_CHARS)}\n…` : command}
          </pre>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <Button variant="primary" size="sm" shortcut="↵" disabled={busy} onClick={() => void decide({ behavior: 'allow' })}>
            Allow
          </Button>
          {suggestions.length > 0 && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void decide({ behavior: 'allow', updatedPermissions: suggestions })}>
              Always allow
            </Button>
          )}
          <Button variant="ghost" size="sm" shortcut="esc" disabled={busy} onClick={() => void decide({ behavior: 'deny', message: DENY_MESSAGE })}>
            Deny
          </Button>
        </div>
      </div>
    </div>
  );
}
