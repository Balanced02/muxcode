// The selected item in full (DESIGN §6.8 Inbox): header (kind, pager, title, project · branch · account · mode · waiting), the last thing
// Claude said, the action card for its kind, the reply (a deny note, plan feedback, or the session's own composer — whose esc goes back
// to the queue here instead of interrupting, DESIGN R3), "In this session", "Up next", and the session bar.

import { useEffect, useMemo, useState, type Ref } from 'react';
import type { Account, Project } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { modelLabel } from '../../../lib/models';
import { providerOfSession } from '../../../lib/provider';
import { PROVIDER_CAPS } from '@shared/providers';
import { useAppStore } from '../../../state/appStore';
import { useMissionStore } from '../../../state/missionStore';
import { useSessionEntry, useSessionStore, useSessionTasks } from '../../../state/sessionStore';
import { useUiStore } from '../../../state/uiStore';
import { useSessionHost } from '../../../state/windowsStore';
import { showSessionWindow } from '../../../lib/sessionWindows';
import { PoppedReplyRow } from '../../windows/PoppedReplyRow';
import { composerDisabledReason, sessionAvailability } from '../../session/AvailabilityBanner';
import { SessionChatProvider } from '../../session/chat/SessionContext';
import { Composer } from '../../session/Composer';
import { denyDecision, keepPlanningDecision } from '../../session/permissionDecisions';
import { latestAssistantText } from '@shared/inbox/digest';
import { denyNoteRefusal } from '@shared/permissionRequest';
import { ActionCard } from './ActionCard';
import { ClaudeSaid } from './ClaudeSaid';
import { DecisionNote } from './DecisionNote';
import { DetailHeader } from './DetailHeader';
import { requestRecord } from './inboxActions';
import { useInbox } from './inboxContext';
import { replyMode, type InboxItem } from '@shared/inbox/model';
import { KeyEcho, type KeyEchoState } from './KeyEcho';
import { SessionBar } from './SessionBar';
import { SessionDigest } from './SessionDigest';
import { UpNext } from './UpNext';

export interface InboxDetailProps {
  item: InboxItem;
  project?: Project;
  account?: Account;
  best?: Account;
  titleId: string;
  titleRef: Ref<HTMLHeadingElement>;
  position?: { index: number; of: number };
  waiting?: string;
  goneNote?: string;
  onDismissNote(): void;
  upNext?: InboxItem;
  upNextViaJ: boolean;
  echo: KeyEchoState | null;
  onPrev(): void;
  onNext(): void;
  onOpen(): void;
  onCopyResume(): void;
  onArchive(): void;
  onCommitted(count: number): void;
  onBackToQueue?(): void;
}

const EMPTY: never[] = [];

export function InboxDetail(props: InboxDetailProps) {
  const { item, project, account, best } = props;
  const inbox = useInbox();
  const id = item.conversationId;
  const c = item.summary.conversation;
  const entry = useSessionEntry(id);
  const tasks = useSessionTasks(id);
  const items = entry?.items ?? EMPTY;
  const said = useMemo(() => latestAssistantText(items, { topLevelOnly: true }), [items]);
  const planText = useMemo(() => (item.kind === 'plan' ? latestAssistantText(items) : ''), [item.kind, items]);
  const loading = !entry || entry.status === 'idle' || (entry.status === 'loading' && entry.items.length === 0);

  // The reply note belongs to the session shown (the parent keys this view by session). It outlives the request it was typed for: if
  // that request is answered elsewhere, the words are not lost — they can still go to Claude as a message. It never answers another
  // request: when the session asks again (the phone allowed the first, Claude wants something else), a note written for the old
  // request is stale — ↵ sends it as a message, `d` keeps planning without it — until the owner edits it for the one on screen.
  const [note, setNote] = useState('');
  const [noteFor, setNoteFor] = useState<string | undefined>(undefined);
  const [noteMode, setNoteMode] = useState<'denyNote' | 'planFeedback'>('denyNote');
  const [noteBusy, setNoteBusy] = useState(false);
  const mode = replyMode(item.kind);
  // In a window of its own (DESIGN §6.20): its reply box is there — one composer and one draft per session — and continuing on another
  // account happens there too. Answers to a request (allow, deny with a note, plan feedback, a question) still go from here.
  const popped = useSessionHost(id) === 'elsewhere';
  const answersRequest = mode === 'denyNote' || mode === 'planFeedback';
  const requestId = item.request?.requestId;
  const noteReplaced = answersRequest && note.trim() !== '' && noteFor !== requestId;
  const staleNote = (!answersRequest && note.trim() !== '') || noteReplaced;

  const usage = item.accountId ? inbox.usage[item.accountId] : undefined;
  const availability = sessionAvailability(account, usage, item.live, inbox.now);
  const disconnected = !!account && accountAvailability(account, usage, undefined, inbox.now).kind === 'disconnected';
  const phase = item.live?.phase;
  const running = phase === 'running' || phase === 'starting';
  const repoName = (project?.path ?? c.cwd).replace(/\/+$/, '').split('/').at(-1);
  const contextPct = item.live?.contextWindow && item.live.contextWindow > 0
    ? Math.max(0, Math.min(100, Math.round(((item.live.contextTokens ?? 0) / item.live.contextWindow) * 100)))
    : undefined;
  const model = modelLabel(c.model, item.live?.model, account?.models);
  const composerBlocked = composerDisabledReason(phase, availability, account?.alias);
  const modelText = contextPct !== undefined ? `${model} · context ${contextPct}%` : model;

  const submitNote = async () => {
    const text = note.trim();
    if (!text || noteBusy || staleNote) return;
    const plan = item.kind === 'plan';
    // A Grok deny's note goes out as the next message (D26): a command MuxCode refuses there is refused here, and the note stays.
    const refused = !plan && item.request?.denyEndsTurn ? denyNoteRefusal(text) : undefined;
    if (refused) {
      useAppStore.getState().pushNotice({ level: 'warn', message: refused });
      return;
    }
    setNoteBusy(true);
    try {
      const ok = await inbox.submitDecision(item, plan ? keepPlanningDecision(text) : denyDecision(text), {
        ...requestRecord(item, plan ? 'Kept planning' : 'Denied with note'),
      });
      if (ok) setNote('');
    } finally {
      setNoteBusy(false);
    }
  };
  const sendAsMessage = async () => {
    const text = note.trim();
    if (!text || noteBusy) return;
    setNoteBusy(true);
    try {
      if (await useSessionStore.getState().send(id, text)) setNote('');
    } finally {
      setNoteBusy(false);
    }
  };

  // A message sent from here (the reply composer, or a stale note sent as a message) is the owner's own move: when it takes the session
  // out of NEEDS YOU (an error replied to), the view must not report that as resolved elsewhere ("no longer waiting on you").
  const sendingHere = useSessionStore((s) => !!s.sending[id]);
  useEffect(() => {
    if (sendingHere) useMissionStore.getState().setLastDecision({ conversationId: id, at: Date.now() });
  }, [sendingHere, id]);

  // The agent the session runs on: a Grok request's card and its note speak of Grok (DESIGN §6.22).
  const provider = providerOfSession(item.live, c, account);
  const chatContext = useMemo(
    () => ({ conversationId: id, cwd: c.cwd, userInitial: 'Y', focusBanner: () => false, providerAt: () => provider }),
    [id, c.cwd, provider],
  );

  return (
    <SessionChatProvider value={chatContext}>
      <section aria-labelledby={props.titleId} className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-testid="inbox-detail" data-conversation-id={id} data-kind={item.kind}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[880px] flex-col px-8 pt-5 pb-8 @max-[640px]/body:px-5">
            <DetailHeader
              item={item}
              titleId={props.titleId}
              titleRef={props.titleRef}
              projectName={project?.name ?? 'Unknown project'}
              account={account}
              waiting={props.waiting}
              position={props.position}
              note={props.goneNote}
              onDismissNote={props.onDismissNote}
              onPrev={props.onPrev}
              onNext={props.onNext}
              onOpen={props.onOpen}
              onCopyResume={props.onCopyResume}
              onDismissError={item.kind === 'error' ? () => inbox.run('dismiss') : undefined}
              onBackToQueue={props.onBackToQueue}
            />
            <ClaudeSaid text={said} loading={loading} provider={provider} />
            <div className="mt-4">
              <ActionCard
                item={item}
                account={account}
                best={best}
                disconnected={disconnected}
                limited={availability?.kind === 'limited'}
                planText={planText}
                note={staleNote ? '' : note}
                onNoteUsed={() => setNote('')}
                nextTitle={item.section === 'needs' ? (props.upNext?.summary.conversation.title ?? '') : undefined}
                onCommitted={props.onCommitted}
              />
            </div>
            {answersRequest || staleNote ? (
              <DecisionNote
                mode={staleNote ? noteMode : mode === 'planFeedback' ? 'planFeedback' : 'denyNote'}
                value={note}
                onChange={(v) => {
                  setNote(v);
                  // Typing aims the note at the request on screen (and only while one can take it).
                  if (answersRequest) {
                    setNoteMode(mode === 'planFeedback' ? 'planFeedback' : 'denyNote');
                    setNoteFor(requestId);
                  }
                }}
                onSubmit={() => void submitNote()}
                onEscape={inbox.focusQueue}
                stale={staleNote}
                replaced={noteReplaced}
                agent={PROVIDER_CAPS[provider].name}
                endsTurn={item.request?.denyEndsTurn === true}
                onSendAsMessage={() => void sendAsMessage()}
                busy={noteBusy}
              />
            ) : null}
            {popped ? (
              <PoppedReplyRow conversationId={id} kind={item.kind} />
            ) : !(answersRequest || staleNote) && mode === 'composer' ? (
              <div className="mt-4" data-testid="inbox-composer">
                <div className="mb-2 flex items-center gap-2 text-[12px] font-semibold text-text-2">
                  Reply
                  {/* A disabled composer explains itself in its placeholder; the label never promises a send that cannot happen. */}
                  {!composerBlocked && (
                    <span className="text-[11.5px] font-normal text-text-3">
                      {running ? `${PROVIDER_CAPS[provider].name} is working: ↵ queues your message, ⌘↵ sends it now` : 'Sends a message in this session'}
                    </span>
                  )}
                </div>
                <Composer
                  conversationId={id}
                  cwd={c.cwd}
                  account={account}
                  repoName={repoName}
                  branch={item.summary.branch ?? c.worktree?.branch}
                  running={running}
                  canStop={phase === 'running'}
                  disabledReason={composerBlocked}
                  busy={phase === 'switching'}
                  layout="embedded"
                  onEscape={inbox.focusQueue}
                />
              </div>
            ) : null}
            <SessionDigest item={item} entry={entry} tasks={tasks} onRetry={() => void useSessionStore.getState().open(id, { force: true })} />
            <UpNext item={props.upNext} viaJ={props.upNextViaJ} />
          </div>
        </div>
        <KeyEcho echo={props.echo} />
        <SessionBar
          item={item}
          modelText={modelText}
          onInterrupt={() => void useSessionStore.getState().interrupt(id)}
          onStop={() => void useSessionStore.getState().stop(id)}
          onContinue={() => (popped ? void showSessionWindow(id) : useUiStore.getState().openSwitcher({ conversationId: id }))}
          onArchive={props.onArchive}
        />
      </section>
    </SessionChatProvider>
  );
}
