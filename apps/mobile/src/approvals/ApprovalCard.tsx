// One pending request, answerable (DESIGN §6.1; docs/REMOTE.md §3.3, §3.4).
//
// The same component on both screens: the Approvals inbox mounts it in a list, and the session screen mounts it inline over the
// transcript. It picks one of the three bodies — an ordinary tool card, a plan card, a question card — and owns everything the
// three share: the two gates, the busy flag, and the sentence a failure leaves behind.
//
// Two rules it is built around. **The card is driven only by the request it is handed** (§6): a request answered at the Mac
// disappears from `pendingPermissions`, the parent stops rendering this, and nothing has to be cleaned up. And **a failure says
// what is still true** — whether the answer was sent, and whether the card is still waiting — because that is the owner's only
// real question (errors.ts).
//
// The phone canvas gives it three lines and no ornament: "Harbor · Fix auth redirect loop" with the account's monogram and the
// wait time on the right, the tool's name under it, then the body. A dangerous call is said with the card itself — a red
// hairline and a red payload — rather than with an icon, because the thing that must be noticed is the whole card, not a glyph.

import ArrowUp from 'lucide-react-native/icons/arrow-up';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import type { Account, PermissionRequest } from '@shared/models';

import { gate } from '../auth';
import { AccountBadge } from '../components/AccountBadge';
import { Card } from '../components/Card';
import { Text } from '../components/Text';
import { TranscriptProvider } from '../components/transcript/context';
import { controlFor, guardedControl, type ControlContext } from '../session/controls';
import { useAccess, useRemoteStatus, useRemoteStore, type RemoteAccess } from '../session/remote';
import { useNow } from '../session/useNow';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import { PlanApproval } from './PlanApproval';
import { QuestionApproval } from './QuestionApproval';
import { ToolApproval } from './ToolApproval';
import { sendAnswer } from './answer';
import { dangerOf, gatePrompt, type DangerKind } from './danger';
import { approvalKind, approvalQuestions, denyDecision, isSensitive, type PermissionDecision } from './decisions';
import { refusedNoteProblem, type AnswerProblem } from './errors';
import { requestDetail, requestTitle, requestVerb } from './present';

export interface AnsweredEvent {
  conversationId: string;
  requestId: string;
  behavior: 'allow' | 'deny';
  /** What was sent: the Inbox records it in the desktop's words ("Denied with note", "Always allowed"). */
  decision: PermissionDecision;
  /** The request was already gone at the Mac: nothing was sent, and the row should go. */
  gone?: boolean;
}

export interface ApprovalCardProps {
  conversationId: string;
  /** The request itself, straight from `LiveSessionState.pendingPermissions`. */
  request: PermissionRequest;
  /** How many requests that session has waiting; shows "1 of 3". Default 1. */
  waiting?: number;
  /** Which of them this card is. The inbox answers any of a session's queue, so the count has to say which one. Default 1. */
  position?: number;
  /** The session's working directory, so paths read relative as they do in the transcript. */
  cwd?: string;
  /** The plan Claude wrote, for an ExitPlanMode card: `latestPlanText(items)`. Absent in the inbox, which has no transcript. */
  planText?: string;
  /** A line above the heading — "Harbor · Carer home layout pass" in the inbox; the session screen already says it in its header. */
  context?: string;
  /** The account the session runs on, drawn as the canvas's 18 pt monogram beside the wait time. The inbox passes it. */
  account?: Account;
  /** How long it has waited, as the inbox words it ("Waiting 18m"). */
  waited?: string;
  /** Makes the context line a link to the session. The inbox sets it; the session screen is already there. */
  onOpenSession?(): void;
  /**
   * What the Mac said this device may do, and whether the socket is up. Both default to the live store, and both are props so a
   * screen that has already read them (the session screen reads them for its whole toolbar) passes one snapshot down rather than
   * letting two components disagree about the same clock.
   */
  access?: RemoteAccess;
  connected?: boolean;
  /** A text box elsewhere on the screen to use as "Keep planning" feedback — the session screen's composer draft. */
  feedback?: { text: string; onConsumed(): void };
  /** Fired once the Mac has taken the answer, or once the request turns out to be gone. */
  onAnswered?(event: AnsweredEvent): void;
  /**
   * Drawn without its own frame: the Inbox deck's question card sits straight on the deck card, as the sample draws it. A dangerous
   * tool card always keeps its frame, because the red frame is the warning.
   */
  bare?: boolean;
  /**
   * "Or deny with a note for Claude…" under an ordinary card (the Inbox deck; the desktop's deny note). The note belongs to the
   * request it was typed for: when that request is replaced, the typed text goes with it and is never sent to the new one.
   */
  denyNote?: boolean;
}

/** What the card is showing about the request it is showing it about. */
interface Outcome {
  requestId: string;
  sent?: { behavior: 'allow' | 'deny'; note?: string };
  problem?: AnswerProblem;
}

export function ApprovalCard(props: ApprovalCardProps) {
  const { conversationId, request, waiting = 1, position = 1, cwd, planText, context, account, waited, onOpenSession, onAnswered, feedback } = props;
  const theme = useTheme();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const liveAccess = useAccess();
  const access = props.access ?? liveAccess;
  const connected = props.connected ?? status.phase === 'connected';
  // A capability lapses on a clock, so the card re-reads it as one ticks rather than only when something arrives from the Mac.
  const now = useNow(30_000);

  // Everything the card remembers is tagged with the request it belongs to, and read only while that is still the request on
  // screen. The session screen hands this component the *head of the queue*, so answering the first of two swaps the request
  // underneath a mounted card — and untagged state would show "Allowed" over the one that is still waiting.
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [busyFor, setBusyFor] = useState<string | undefined>(undefined);
  const current = outcome?.requestId === request.requestId ? outcome : undefined;
  const sent = current?.sent;
  const problem = current?.problem;
  const busy = busyFor === request.requestId;
  // A second tap while the first answer is in flight would answer the same request twice, and the second would come back as the
  // "already answered" error. The ref is what a synchronous second press sees; `busyFor` is only what React draws.
  const inFlight = useRef<string | undefined>(undefined);

  const control = useMemo<ControlContext>(
    () => ({
      connected,
      caps: access.caps,
      ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}),
      ...(access.policy ? { policy: access.policy } : {}),
      now,
    }),
    [connected, access, now],
  );
  const respond = useMemo(() => controlFor('conversations:respondPermission', control), [control]);
  const rules = useMemo(() => guardedControl('conversations:respondPermission', 'rules', control), [control]);

  const kind = approvalKind(request);
  const questions = kind === 'question' ? approvalQuestions(request) : undefined;

  const answer = useCallback(
    (decision: PermissionDecision, o?: { danger?: DangerKind }) => {
      const requestId = request.requestId;
      if (inFlight.current === requestId) return;
      // A Grok deny's note goes out as the next message (D26): one that is a command MuxCode refuses stops here, the card and the note kept.
      const refused = refusedNoteProblem(request, decision);
      if (refused) {
        setOutcome({ requestId, problem: refused });
        return;
      }
      inFlight.current = requestId;
      setBusyFor(requestId);
      setOutcome(undefined);
      // Every hold-to-confirm action and every answer carrying `updatedPermissions` passes the phone's gate; a plain allow, a
      // deny and a question's answers do not (docs/REMOTE.md §3.4).
      const danger = o?.danger;
      const gated = danger !== undefined || isSensitive(decision);
      const what = kind === 'plan' ? 'this session' : requestVerb(request);
      void sendAnswer(
        { api: () => store.api(), gate },
        {
          conversationId,
          requestId,
          decision,
          device: access,
          ...(gated ? { prompt: gatePrompt(danger, what) } : {}),
        },
      ).then((result) => {
        if (inFlight.current === requestId) inFlight.current = undefined;
        setBusyFor((id) => (id === requestId ? undefined : id));
        if (result.ok) {
          setOutcome({ requestId, sent: { behavior: decision.behavior, ...(result.note !== undefined ? { note: result.note } : {}) } });
          // "Keep planning" consumed the screen's text box. Cleared only now: text cleared before the Mac took it would be text
          // the owner has to type again.
          // A Grok deny took it as its note (denyEndsTurn), which the Mac sends next: cleared the same way, once it is taken.
          if (decision.behavior === 'deny' && (kind === 'plan' || (request.denyEndsTurn === true && decision.message === feedback?.text.trim()))) feedback?.onConsumed();
          onAnswered?.({ conversationId, requestId, behavior: decision.behavior, decision });
          return;
        }
        setOutcome({ requestId, problem: result.problem });
        if (result.problem.gone) onAnswered?.({ conversationId, requestId, behavior: decision.behavior, decision, gone: true });
      });
    },
    [access, conversationId, feedback, kind, onAnswered, request, store],
  );

  // A single question heads its own card: the canvas puts the question itself where a tool's name goes, and the body draws it
  // there already, so "Claude has a question" above it would be the same sentence twice. It comes back for a card that really
  // does hold several — and for an answered card, whose body has been replaced by the outcome and has nothing left to name it.
  const named = kind !== 'question' || (questions?.length ?? 1) > 1 || sent !== undefined;
  const title = !named ? undefined : kind === 'question' ? questionTitle(questions?.length ?? 1) : requestTitle(request);
  const detail = kind === 'tool' ? requestDetail(request) : undefined;
  // The same pure classification the tool body makes for its own buttons (danger.ts), read here for the card's outline: the ring
  // and the held button have to be the same decision, and it is cheaper to ask twice than to thread it through the body props.
  const danger = kind === 'tool' ? dangerOf(request) : undefined;
  const transcript = useMemo(() => ({ cwd: cwd ?? '', userInitial: 'Y', accountAlias: (id: string) => id }), [cwd]);
  const body = {
    request,
    ...(cwd !== undefined ? { cwd } : {}),
    busy,
    rules,
    answer,
    ...(planText !== undefined ? { planText } : {}),
    ...(feedback ? { feedback } : {}),
    ...(onOpenSession ? { onOpenSession } : {}),
  };
  const header = context !== undefined || account !== undefined || waited !== undefined || waiting > 1;

  const bare = props.bare && !danger;
  const Frame = bare ? View : Card;
  const card = (
    <Frame
      {...(bare ? {} : { fill: 'surface' as const })}
      style={[
        bare ? styles.bare : styles.card,
        // The dangerous card, in the canvas's own numbers: a 6 % red wash under a 40 % red hairline. Nothing else on the screen
        // is tinted, so one card being red is the whole signal.
        danger ? { backgroundColor: alpha(theme.colours.error, 6), borderColor: alpha(theme.colours.error, 40) } : null,
      ]}
    >
      {header ? (
        <View style={styles.header}>
          {context ? (
            <Pressable
              accessibilityRole={onOpenSession ? 'link' : 'text'}
              accessibilityLabel={onOpenSession ? `Open ${context}` : context}
              disabled={!onOpenSession}
              onPress={onOpenSession}
              hitSlop={6}
              style={styles.context}
            >
              <Text variant="secondary" numberOfLines={1}>
                {onOpenSession ? `${context} ›` : context}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.context} />
          )}

          <View style={styles.aside}>
            {waiting > 1 ? (
              <Text variant="meta" tone="text3" accessibilityLabel={`${waiting} requests waiting`}>
                {`${position} of ${waiting}`}
              </Text>
            ) : null}
            {account ? <AccountBadge account={account} size="sm" /> : null}
            {waited ? (
              <Text variant="meta" tone="text3">
                {waited}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {title ? (
        <Text variant="ui" numberOfLines={2}>
          {title}
        </Text>
      ) : null}

      {detail ? <Text variant="secondary">{detail}</Text> : null}

      {sent ? (
        <View style={styles.sent}>
          <Text variant="secondary" tone={sent.behavior === 'allow' ? 'successText' : 'text2'}>
            {sent.behavior === 'allow' ? 'Allowed. Your Mac has it.' : 'Denied. Your Mac has it.'}
          </Text>
          {sent.note ? <Text variant="meta">{sent.note}</Text> : null}
        </View>
      ) : (
        // The card's own transcript context: a diff inside it reads relative to the session, exactly as the row it is about to
        // become will. The inbox has no surrounding provider at all, and the session screen's wraps only its list.
        <TranscriptProvider value={transcript}>
          {questions ? <QuestionApproval {...body} questions={questions} /> : kind === 'plan' ? <PlanApproval {...body} /> : <ToolApproval {...body} />}
        </TranscriptProvider>
      )}

      {problem ? (
        <View style={[styles.problem, { backgroundColor: alpha(theme.colours.warning, 8), borderRadius: theme.radii.control }]}>
          <Text variant="ui" style={{ color: theme.colours.warningText }}>
            {problem.title}
          </Text>
          <Text variant="secondary">{problem.detail}</Text>
        </View>
      ) : null}

      {/* Not connected, or a Mac whose policy has moved: the card still draws, and says why pressing anything would fail. */}
      {!respond.enabled && !sent ? <Text variant="meta">{respond.reason}</Text> : null}
    </Frame>
  );
  if (!props.denyNote || kind !== 'tool' || sent) return card;
  return (
    <View style={styles.withNote}>
      {card}
      <DenyNote
        requestId={request.requestId} busy={busy} disabled={!respond.enabled} endsTurn={request.denyEndsTurn === true} onDeny={(note) => answer(denyDecision(note))}
      />
    </View>
  );
}

/**
 * "Or deny with a note for Claude…": a deny carrying the owner's words, which is free under the `permissionAnswer` guard and so
 * never held. The text is tagged with the request it was typed for and read only while that request is still the one on the card,
 * so auto-advance can never send a note to the request that replaced it (the desktop's rule, ARCHITECTURE §6).
 */
function DenyNote({ requestId, busy, disabled, endsTurn, onDeny }: {
  requestId: string; busy: boolean; disabled: boolean; endsTurn: boolean; onDeny(note: string): void;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState<{ requestId: string; text: string }>({ requestId, text: '' });
  const text = draft.requestId === requestId ? draft.text : '';
  const ready = text.trim().length > 0 && !busy && !disabled;
  const type = theme.type.body;
  return (
    <View style={[styles.note, { backgroundColor: theme.colours.surface2, borderColor: theme.colours.inputBorder, borderRadius: theme.radii.input }]}>
      <TextInput
        value={text}
        onChangeText={(value) => setDraft({ requestId, text: value })}
        editable={!busy && !disabled}
        // A Grok deny ends its turn, and the note is sent as the next message (denyEndsTurn, grok design D26).
        placeholder={endsTurn ? 'Or deny with a note — it is sent as your next message…' : 'Or deny with a note for Claude…'}
        placeholderTextColor={theme.colours.text4}
        accessibilityLabel={endsTurn ? 'Deny with a note, sent as your next message' : 'Deny with a note for Claude'}
        multiline
        style={[styles.noteInput, { color: theme.colours.text, fontFamily: type.fontFamily, fontSize: type.fontSize - 0.5 }]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Deny with this note"
        accessibilityState={{ disabled: !ready }}
        disabled={!ready}
        onPress={() => onDeny(text)}
        hitSlop={6}
        style={[styles.noteSend, { backgroundColor: ready ? theme.colours.primary : theme.colours.surface3, borderRadius: theme.radii.control }]}
      >
        <ArrowUp size={16} strokeWidth={2.2} color={ready ? theme.colours.onPrimaryLabel : theme.colours.text4} />
      </Pressable>
    </View>
  );
}

function questionTitle(count: number): string {
  return count > 1 ? `Claude has ${count} questions` : 'Claude has a question';
}

const styles = StyleSheet.create({
  card: { paddingVertical: 12, paddingHorizontal: 14, gap: 10 },
  bare: { gap: 10 },
  withNote: { gap: 10 },
  // A 44 pt row at rest that grows with a longer note; the send button is 32 inside it, its target widened by the hit slop.
  note: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 50, paddingLeft: 12, paddingRight: 6, paddingVertical: 6, borderWidth: StyleSheet.hairlineWidth },
  noteInput: { flex: 1, minHeight: 36, maxHeight: 120, paddingVertical: 6 },
  noteSend: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  context: { flex: 1, minWidth: 0 },
  aside: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  sent: { gap: 4 },
  problem: { paddingVertical: 10, paddingHorizontal: 12, gap: 3 },
});
