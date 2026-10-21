import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComputerLevel } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { useAppStore } from '../../state/appStore';
import { useSessionStore, type PermissionDecision } from '../../state/sessionStore';
import { selectAnyOverlayOpen, useUiStore } from '../../state/uiStore';
import { useSessionChat } from './chat/SessionContext';
import { PermissionCard } from './PermissionCard';
import { QuestionCard } from './QuestionCard';
import {
  APPROVE_ASK, APPROVE_AUTO_ACCEPT, allowDecision, answersDecision, computerAllowDecision, computerInitialLevel, denyDecision, keepPlanningDecision,
  skipQuestionsDecision,
} from './permissionDecisions';
import { denyNoteRefusal, EXIT_PLAN_MODE, oneKeyApprove, questionsOf } from '@shared/permissionRequest';
import { latestAssistantText } from '@shared/inbox/digest';

export interface PermissionPromptProps {
  conversationId: string;
  requests: PermissionRequest[];
}

/** Marks the composer textarea: the only text field whose esc / empty ↵ answer a waiting permission request. */
export const PERMISSION_KEYS_ATTR = 'data-permission-keys';

/**
 * An open menu, popover or dialog (but not a tooltip) owns the keyboard: prompt shortcuts must not steal Enter/Esc from it. Mission
 * Control's inbox keys (a / d / 1–9) use the same test.
 */
export function promptLayerOpen(): boolean {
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

/** The session's key glyphs: ↵ allows / approves, esc denies / keeps planning, ⌘↵ approves and keeps asking (DESIGN §7). */
const SESSION_KEYS = { allow: '↵', always: undefined, deny: 'esc', approveAsk: '⌘↵', keepPlanning: 'esc' };
/** A request Claude Code marks default_to_no (TF 5.5): no key approves it — esc still denies, and ↵ stays the composer's. */
const DELIBERATE_SESSION_KEYS = { ...SESSION_KEYS, allow: undefined, approveAsk: undefined };

/**
 * Inline permission card above the composer (DESIGN §6.1): tool + target, a diff preview for edits (a command preview for Bash),
 * Allow ↵ (primary) / Always allow (when the CLI offers a lasting rule) / Deny esc, and the queue count — Deny esc first and Allow
 * without a key when the CLI marks the request default_to_no (TF 5.5). When the pending request is
 * ExitPlanMode it renders a plan-approval card instead (PERMISSION_SPEC §C). The card is PermissionCard; this container owns the
 * session's keys and the answering.
 *
 * A Grok request's deny ends the turn (denyEndsTurn, TF 10.5): its Deny — the button or esc — carries the composer's text as the note,
 * which main sends as the next message (grok design D26), and the draft is cleared once main has taken it, as Keep planning's is. A note
 * that is a command MuxCode refuses on Grok is refused as the composer's send refuses it (the `warn` toast, D12): nothing is answered, and
 * the card and the draft stay.
 */
export function PermissionPrompt({ conversationId, requests }: PermissionPromptProps) {
  const respond = useSessionStore((s) => s.respondPermission);
  const items = useSessionStore((s) => s.sessions[conversationId]?.items);
  const draft = useSessionStore((s) => s.drafts[conversationId] ?? '');
  const setDraft = useSessionStore((s) => s.setDraft);
  const { cwd, providerAt } = useSessionChat();
  const provider = providerAt?.() ?? 'claude';
  const request = requests[0];
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const isPlan = request?.toolName === EXIT_PLAN_MODE;
  const planText = useMemo(() => (isPlan ? latestAssistantText(items) : ''), [isPlan, items]);
  // AskUserQuestion is answered with a question CARD (TF 5.5): the allow carries the answers. Unparseable input keeps the generic prompt.
  const questions = useMemo(() => (request ? questionsOf(request) : undefined), [request]);
  const answersRef = useRef<Record<string, string>>({});
  const onAnswersChange = useCallback((answers: Record<string, string>) => {
    answersRef.current = answers;
  }, []);
  // A computer card (plan §6.2): ↵ allows the level the radio shows, so the choice lives here, per request.
  const [picked, setPicked] = useState<{ requestId: string; level: ComputerLevel }>();
  const computerLevel = request?.computer
    ? (picked?.requestId === request.requestId ? picked.level : computerInitialLevel(request))
    : undefined;
  const computerLevelRef = useRef(computerLevel);
  computerLevelRef.current = computerLevel;

  // Latest feedback text for "Keep planning" (and a Grok deny's note) without re-binding the listener on every keystroke.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const decide = async (decision: PermissionDecision) => {
    if (!request || busyRef.current) return;
    const refused = request.denyEndsTurn && decision.behavior === 'deny' ? denyNoteRefusal(decision.message) : undefined;
    if (refused) {
      useAppStore.getState().pushNotice({ level: 'warn', message: refused });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const ok = await respond(conversationId, request.requestId, decision);
      // A Grok deny took the composer's text as its note, and main sends it next: it must not stay behind to be sent a second time.
      const note = draftRef.current.trim();
      if (ok && request.denyEndsTurn && decision.behavior === 'deny' && note !== '' && decision.message === note) setDraft(conversationId, '');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;
  // "Keep planning" sends the composer draft as the deny feedback, then clears it — otherwise the consumed text lingers in the composer
  // and can be accidentally re-sent as a normal message. (The generic Deny path uses a fixed message and never touches the draft.)
  const keepPlanning = async (): Promise<void> => {
    await decideRef.current(keepPlanningDecision(draftRef.current));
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
        void decideRef.current(e.key === 'Enter' ? answersDecision(answersRef.current) : skipQuestionsDecision());
        return;
      }
      // default_to_no (TF 5.5): Claude Code wants this one confirmed deliberately, so ↵ and ⌘↵ approve nothing — the CLI's own dialog
      // hides its digit keys. ↵ does not deny either: the composer owns it, and a stray deny is a decision too. Both are still swallowed:
      // the empty composer leaves them to a waiting request, and would otherwise take ↵ as a new line. Esc still denies.
      const deliberate = !oneKeyApprove(request);
      if (isPlan) {
        if (planApproveAskKey(e)) {
          e.preventDefault();
          if (!deliberate) void decideRef.current(APPROVE_ASK);
          return;
        }
        if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
        e.preventDefault();
        if (e.key === 'Enter' && deliberate) return;
        if (e.key === 'Enter') void decideRef.current(APPROVE_AUTO_ACCEPT);
        else void keepPlanningRef.current();
        return;
      }
      if ((e.key !== 'Enter' && e.key !== 'Escape') || !promptKeyTarget(e)) return;
      if (e.key === 'Enter' && deliberate) {
        e.preventDefault();
        return;
      }
      if (request.computer) {
        // Never a plain allow: main answers that with "Pick what Claude may do". Nothing to give (no level offered): ↵ does nothing.
        const level = computerLevelRef.current;
        if (e.key === 'Enter' && !level) return;
        e.preventDefault();
        void decideRef.current(e.key === 'Enter' ? computerAllowDecision(request, level!) : denyDecision());
        return;
      }
      e.preventDefault();
      void decideRef.current(e.key === 'Enter' ? allowDecision() : denyDecision(request.denyEndsTurn ? draftRef.current : undefined));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, isPlan, questions]);

  if (!request) return null;

  if (questions) {
    return (
      <QuestionCard
        key={request.requestId}
        questions={questions}
        waiting={requests.length}
        busy={busy}
        onAnswersChange={onAnswersChange}
        onSubmit={(answers) => void decide(answersDecision(answers))}
        onSkip={() => void decide(skipQuestionsDecision())}
      />
    );
  }

  return (
    <PermissionCard
      request={request}
      waiting={requests.length}
      busy={busy}
      cwd={cwd}
      planText={planText}
      variant="session"
      keys={oneKeyApprove(request) ? SESSION_KEYS : DELIBERATE_SESSION_KEYS}
      conversationId={conversationId}
      provider={provider}
      {...(request.denyEndsTurn ? { denyNote: draft } : {})}
      computerLevel={computerLevel}
      onComputerLevel={(level) => setPicked({ requestId: request.requestId, level })}
      onDecide={(d) => void decide(d)}
      onKeepPlanning={() => void keepPlanning()}
    />
  );
}
