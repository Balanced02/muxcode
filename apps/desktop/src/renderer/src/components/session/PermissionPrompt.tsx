import { ClipboardList, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ASK_USER_QUESTION, askQuestions } from '@shared/askUserQuestion';
import { isAgentBrowserTool } from '@shared/browser';
import type { ChatItem } from '@shared/chat';
import type { PermissionRequest } from '@shared/models';
import { isChromeTool } from '@shared/chrome';
import { suggestionsLabel } from '@shared/permissions';
import { cn } from '../../lib/cn';
import { useSessionStore, type PermissionDecision } from '../../state/sessionStore';
import { selectAnyOverlayOpen, useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { DiffView } from '../ui/DiffView';
import { Markdown } from '../ui/Markdown';
import { useSessionChat } from './chat/SessionContext';
import { QuestionCard } from './QuestionCard';
import { TOOL_TARGET_TONE, TOOL_VERB_TONE, toolIcon } from './chat/ToolCard';
import { plural } from '../../lib/format';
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

/** ExitPlanMode is answered with a plan CARD (host answers, PERMISSION_SPEC §C), not the generic tool prompt. */
const EXIT_PLAN_MODE = 'ExitPlanMode';
/** Approve the plan and auto-accept edits from here (allow + setMode acceptEdits, TF plan answers). */
const APPROVE_AUTO_ACCEPT: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
/** Approve the plan but keep asking before edits (allow + setMode default). */
const APPROVE_ASK: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };

/** Marks the composer textarea: the only text field whose esc / empty ↵ answer a waiting permission request. */
export const PERMISSION_KEYS_ATTR = 'data-permission-keys';

/** An open menu, popover or dialog (but not a tooltip) owns the keyboard: prompt shortcuts must not steal Enter/Esc from it. */
function promptLayerOpen(): boolean {
  if (selectAnyOverlayOpen(useUiStore.getState())) return true;
  if (typeof document !== 'undefined') {
    if (document.querySelector('[role="dialog"]')) return true;
    for (const w of document.querySelectorAll('[data-radix-popper-content-wrapper]')) if (!w.querySelector('[role="tooltip"]')) return true;
  }
  return false;
}

/** Should a keydown reach the prompt? Not while typing, not inside an overlay/popover, not for a focused control. */
function promptKeyTarget(e: KeyboardEvent): boolean {
  // A held key auto-repeats: it must not answer the next request in the queue as well.
  if (e.defaultPrevented || e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  if (promptLayerOpen()) return false;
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

/** ⌘↵ / Ctrl+↵ (the plan card's "approve & ask" accelerator): fires regardless of composer content, but never inside another layer. */
function planApproveAskKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key !== 'Enter') return false;
  if (promptLayerOpen()) return false;
  const t = e.target as HTMLElement | null;
  const editable = t?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm');
  // Allow it from the composer (feedback field) and from nowhere-in-particular; never from an unrelated input/terminal.
  return !editable || !!editable.closest(`[${PERMISSION_KEYS_ATTR}="composer"]`);
}

/** The plan Claude wrote right before ExitPlanMode: the most recent non-empty assistant text in the transcript (TF: the tool input carries no plan). */
function latestPlanText(items: ChatItem[] | undefined): string {
  if (!items) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'assistant_text' && it.text.trim()) return it.text;
  }
  return '';
}

/**
 * Inline permission card above the composer (DESIGN §6.1): tool + target, a diff preview for edits (a command preview for Bash),
 * Allow ↵ (primary) / Always allow (when the CLI offers suggestions) / Deny esc, and the queue count. When the pending request is
 * ExitPlanMode it renders a plan-approval card instead (PERMISSION_SPEC §C).
 */
export function PermissionPrompt({ conversationId, requests }: PermissionPromptProps) {
  const respond = useSessionStore((s) => s.respondPermission);
  const items = useSessionStore((s) => s.sessions[conversationId]?.items);
  const draft = useSessionStore((s) => s.drafts[conversationId] ?? '');
  const setDraft = useSessionStore((s) => s.setDraft);
  const { cwd } = useSessionChat();
  const request = requests[0];
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const tool = useMemo(() => (request ? asToolItem(request) : undefined), [request]);
  const isPlan = request?.toolName === EXIT_PLAN_MODE;
  const planText = useMemo(() => (isPlan ? latestPlanText(items) : ''), [isPlan, items]);
  // AskUserQuestion is answered with a question CARD (TF 5.5): the allow carries the answers. Unparseable input keeps the generic prompt.
  const questions = useMemo(() => (request?.toolName === ASK_USER_QUESTION ? askQuestions(request.input) : undefined), [request]);
  const answersRef = useRef<Record<string, string>>({});
  const onAnswersChange = useCallback((answers: Record<string, string>) => {
    answersRef.current = answers;
  }, []);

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
  // Latest feedback text for "Keep planning" without re-binding the listener on every keystroke.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // "Keep planning" sends the composer draft as the deny feedback, then clears it — otherwise the consumed text lingers in the composer
  // and can be accidentally re-sent as a normal message. (The generic Deny path uses a fixed message and never touches the draft.)
  const keepPlanning = async (): Promise<void> => {
    const message = draftRef.current.trim() || 'Keep planning — refine the plan first.';
    await decideRef.current({ behavior: 'deny', message });
    setDraft(conversationId, '');
  };
  const keepPlanningRef = useRef(keepPlanning);
  keepPlanningRef.current = keepPlanning;

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (questions) {
        // ↵ submits what is answered so far (nothing yet: nothing happens); esc skips, which tells Claude the user did not answer.
        if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
        if (e.key === 'Enter' && Object.keys(answersRef.current).length === 0) return;
        e.preventDefault();
        void decideRef.current({ behavior: 'allow', answers: e.key === 'Enter' ? answersRef.current : {} });
        return;
      }
      if (isPlan) {
        if (planApproveAskKey(e)) {
          e.preventDefault();
          void decideRef.current(APPROVE_ASK);
          return;
        }
        if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
        e.preventDefault();
        if (e.key === 'Enter') void decideRef.current(APPROVE_AUTO_ACCEPT);
        else void keepPlanningRef.current();
        return;
      }
      if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
      e.preventDefault();
      void decideRef.current(e.key === 'Enter' ? { behavior: 'allow' } : { behavior: 'deny', message: DENY_MESSAGE });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, isPlan, questions]);

  if (!request || !tool) return null;

  if (questions) {
    return (
      <QuestionCard
        key={request.requestId}
        questions={questions}
        waiting={requests.length}
        busy={busy}
        onAnswersChange={onAnswersChange}
        onSubmit={(answers) => void decide({ behavior: 'allow', answers })}
        onSkip={() => void decide({ behavior: 'allow', answers: {} })}
      />
    );
  }

  if (isPlan) {
    return (
      <div className="mx-auto w-full max-w-[832px] shrink-0 px-4 pb-2" data-testid="permission-prompt">
        <div
          role="alertdialog"
          aria-modal={false}
          aria-labelledby="permission-title"
          className="relative flex flex-col gap-2.5 overflow-hidden rounded-card border border-border bg-tool-card py-2.5 pr-3 pl-4 shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)] light:bg-surface light:shadow-popover"
          data-testid="plan-card"
        >
          <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-purple" />
          <div className="flex min-w-0 items-center gap-2">
            <ClipboardList size={14} aria-hidden className="shrink-0 text-purple" />
            <span id="permission-title" className="min-w-0 flex-1 truncate text-[13px] font-semibold text-text">
              {request.title?.trim() || 'Claude has a plan ready'}
            </span>
            {requests.length > 1 && (
              <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${requests.length} requests waiting`}>
                1 of {requests.length}
              </span>
            )}
          </div>

          {planText ? (
            <div className="max-h-[300px] overflow-y-auto rounded-[8px] border border-border-soft bg-surface px-3 py-2 light:bg-surface-2" data-testid="plan-body">
              <Markdown className="text-[12.5px] leading-[1.6]">{planText}</Markdown>
            </div>
          ) : (
            <p className="text-[12px] leading-snug text-text-2">Claude is ready to start. Approve the plan to let it act, or keep planning to refine it.</p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button variant="primary" size="sm" shortcut="↵" disabled={busy} onClick={() => void decide(APPROVE_AUTO_ACCEPT)} data-testid="plan-approve-auto">
              Approve &amp; auto-accept edits
            </Button>
            <Button variant="secondary" size="sm" shortcut="⌘↵" disabled={busy} onClick={() => void decide(APPROVE_ASK)} data-testid="plan-approve-ask">
              Approve &amp; ask before edits
            </Button>
            <Button variant="ghost" size="sm" shortcut="esc" disabled={busy} onClick={() => void keepPlanning()} data-testid="plan-keep-planning">
              Keep planning
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const Icon = toolIcon(request.toolName);
  const input = inputOf(tool);
  const suggestions = request.suggestions ?? [];
  const isEdit = EDIT_TOOLS.has(request.toolName);
  const command = request.toolName === 'Bash' && typeof input.command === 'string' ? input.command : '';
  // Claude in Chrome sends bare tool names ("navigate", TF 5.13): the card names Chrome, and the description says what on which site.
  // The agent browser's tools (TF 5.14) read "Browser", as their rows do.
  const verb = isChromeTool(request.toolName) ? 'Chrome' : isAgentBrowserTool(request.toolName) ? 'Browser' : (request.displayName ?? toolVerb(tool));
  const title = request.title?.trim() || `Allow Claude to use ${verb}?`;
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
          <span className={cn('shrink-0 text-[11.5px] font-semibold', TOOL_VERB_TONE)}>{verb}</span>
          {/* A blocked path inside the project reads relative, like the tool rows (an absolute temp or home path truncates away the file name). */}
          <span className={cn('min-w-0 flex-1 truncate font-mono text-[11px]', TOOL_TARGET_TONE)} title={request.blockedPath ?? toolTarget(tool, cwd)}>
            {request.paths?.length ? plural(request.paths.length, 'file') : request.blockedPath ? relativePath(request.blockedPath, cwd) : toolTarget(tool, cwd)}
          </span>
        </div>
        {detail && <p className="-mt-1 text-[12px] leading-snug text-text-2">{detail}</p>}

        {/* Files a call names (an agent browser upload): every path in full, one per line — the target row would truncate all but the first. */}
        {request.paths && request.paths.length > 0 && (
          <ul
            aria-label="Files"
            className="selectable flex max-h-[96px] flex-col gap-0.5 overflow-auto rounded-[7px] border border-border-soft bg-terminal px-2.5 py-1.5 font-mono text-[11px] leading-[16px] break-all text-text-2"
          >
            {request.paths.map((p, i) => <li key={`${p}-${i}`}>{relativePath(p, cwd)}</li>)}
          </ul>
        )}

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
              {suggestionsLabel(suggestions)}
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
