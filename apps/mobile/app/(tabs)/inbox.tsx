// Inbox — one decision at a time (docs/REMOTE.md §7; the owner's chosen direction, "One by one").
//
// The Approvals tab grew into this. The Inbox is a deck: the oldest thing that needs the owner fills the screen, with the context the
// desktop's detail pane gives it — what Claude last said, the session's latest calls, where it runs — and acting on it slides the next
// one in (a cut under Reduce motion). The kinds are the desktop inbox's: a permission (a dangerous one is held), a plan, a question, a
// limit (continue on another account, or resume at the reset), a failed turn, and a finished session to review and commit — plus one
// of the phone's own, a background command near or at its time limit (let it stop, or ask Claude to start it again). Running and idle
// sessions stay on Sessions. The old Approvals list survives as the queue sheet behind the list button.
//
// Which sessions are in the deck and in what order is the desktop's own inbox model (`@shared/inbox/model`), so the phone and the Mac
// cannot disagree about it. What the phone cannot do the way the Mac does, it says where it matters:
//   - no push: the deck fills only while the app is open and on the Mac's network (the empty state says so);
//   - a card's full context costs one `conversations.open` (REMOTE.md §2.4); until it lands, the card shows the summary's line;
//   - "Always allow" and Commit need the Mac's grants ("Permission rules", "Files and Git"), drawn disabled with the Mac's sentence;
//   - a dangerous call is held, and may ask for Face ID (src/approvals);
//   - a command at its time limit is never moved to a terminal from here: that is the Mac's, and the card says so;
//   - "cleared today" is this phone's own record (src/inbox/memory.ts).
//
// On a tablet (the regular window class, src/layout; DESIGN §6.17 "On a tablet") the queue is not a sheet but a column beside the
// deck, as the desktop's Mission Control keeps its list beside the detail pane, and the deck itself is held to a page's column in the
// room left over. "Open session" opens the session in the Sessions split rather than pushing a copy of it.

import { useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { cardIdentity, type InboxItem } from '@shared/inbox/model';
import { timeAgo } from '@shared/format';
import type { BackgroundTask } from '@shared/transcript/background';

import { asTasks } from '../../src/agents/decode';
import { ApprovalCard, DENY_MESSAGE, type AnsweredEvent } from '../../src/approvals';
import { Notice, Screen } from '../../src/components';
import { SwitchSheet } from '../../src/components/session/SwitchSheet';
import { useReduceMotion } from '../../src/components/useReduceMotion';
import { COLUMN_WIDTH, Column, RAIL_WIDTH, listPaneWidth, useOpenSession, useTabBarInset, useWindowClass } from '../../src/layout';
import { DeckCard } from '../../src/inbox/DeckCard';
import { DeckHeader } from '../../src/inbox/DeckHeader';
import {
  actionRecord, bestAccount, buildDeck, cardContext, cardMeta, commandFor, confirmation, decisionRecord, decisionTarget, errorCard,
  footerAction, isCountdown, kicker, limitCard, nextCard, pickCard, positionLine, queueModel, reviewCard, runningAgents, stripSegments,
  timeLimitCard, waitedText, type ClearedRecord, type Deck, type Decided,
} from '../../src/inbox/deck';
import { ErrorAction, LimitAction, ReviewAction, TimeLimitAction } from '../../src/inbox/KindActions';
import { deckMemory } from '../../src/inbox/memory';
import { CONFIRMATION_MS, cardEntrance } from '../../src/inbox/motion';
import { QueuePanel, QueueSheet } from '../../src/inbox/QueueSheet';
import { useDeckMemory } from '../../src/inbox/useDeck';
import { controlFor, type ControlContext } from '../../src/session/controls';
import { askBlocker } from '../../src/session/limitNotice';
import { LiveRemote } from '../../src/session/live';
import { useAccess, useCatalogue, useRemoteStatus, useRemoteStore, type ConversationView } from '../../src/session/remote';
import { useNow } from '../../src/session/useNow';
import { useTheme } from '../../src/theme';

export default function InboxScreen() {
  return (
    <LiveRemote>
      <InboxView />
    </LiveRemote>
  );
}

/**
 * The card's session, opened while it is on screen: its transcript is the card's context, and its live state is fresher than the
 * debounced summary. One `conversations.open` per card (REMOTE.md §2.4 streams the focused conversation and one previous).
 */
function useCardConversation(id: string | undefined): ConversationView | undefined {
  const store = useRemoteStore();
  useEffect(() => (id ? store.watch(id) : undefined), [store, id]);
  const get = useCallback(() => (id ? store.conversation(id) : undefined), [store, id]);
  return useSyncExternalStore(store.subscribe, get, get);
}

function InboxView() {
  const theme = useTheme();
  const router = useRouter();
  const openSession = useOpenSession();
  const bottomInset = useTabBarInset();
  const { regular, width } = useWindowClass();
  // The queue's column on a tablet, and the deck's: the card slides in from a quarter of the room it is drawn in, not the window's.
  const queueWidth = regular ? listPaneWidth(width - RAIL_WIDTH) : 0;
  const deckWidth = regular ? Math.min(COLUMN_WIDTH, width - RAIL_WIDTH - queueWidth) : width;
  const reduceMotion = useReduceMotion();
  const store = useRemoteStore();
  const status = useRemoteStatus();
  const catalogue = useCatalogue();
  const access = useAccess();
  const memory = useDeckMemory();
  const now = useNow(10_000);
  const connected = status.phase === 'connected';

  const currentId = memory.currentId;
  const conv = useCardConversation(currentId);
  const settling = useMemo(() => deckMemory.settling(now), [memory.settling, now]);

  const deck = useMemo(
    () => buildDeck({
      summaries: catalogue.summaries, accounts: catalogue.accounts, usage: catalogue.usage, answered: memory.answered,
      dismissedErrors: memory.dismissedErrors, dismissedLimits: memory.dismissedLimits, settling, now,
      ...(conv?.live && conv.live.conversationId === currentId ? { live: conv.live } : {}),
    }),
    [catalogue.summaries, catalogue.accounts, catalogue.usage, memory.answered, memory.dismissedErrors, memory.dismissedLimits, settling, conv?.live, currentId, now],
  );

  // ---- which card is on screen -------------------------------------------------------------------------------------------
  const previousDeck = useRef<Deck | undefined>(undefined);
  const decided = useRef<Decided | undefined>(undefined);
  useEffect(() => {
    const next = pickCard(previousDeck.current, deck, deckMemory.get().currentId, decided.current);
    decided.current = undefined;
    previousDeck.current = deck;
    deckMemory.show(next);
  }, [deck]);

  // Forget answered requests once the Mac no longer lists them.
  useEffect(() => deckMemory.prune(catalogue.summaries), [catalogue.summaries]);

  const item = deck.cards.find((c) => c.conversationId === currentId);

  // ---- the slide ----------------------------------------------------------------------------------------------------------
  const x = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const shown = useRef<string | undefined>(undefined);
  const order = useMemo(() => deck.cards.map((c) => c.conversationId), [deck.cards]);
  useLayoutEffect(() => {
    const entrance = cardEntrance({ reduceMotion, width: deckWidth, from: shown.current, to: item?.conversationId, order });
    shown.current = item?.conversationId;
    if (entrance.kind === 'cut') {
      x.setValue(0);
      fade.setValue(1);
      return;
    }
    x.setValue(entrance.fromX);
    fade.setValue(0);
    Animated.parallel([
      Animated.timing(x, { toValue: 0, duration: entrance.durationMs, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(fade, { toValue: 1, duration: entrance.durationMs, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    ]).start();
    // `order` is read, not reacted to: only the card changing moves anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.conversationId, reduceMotion, deckWidth]);

  // ---- the confirmation over the next card ---------------------------------------------------------------------------------
  const [confirmed, setConfirmed] = useState<ReturnType<typeof confirmation> | undefined>(undefined);
  useEffect(() => {
    if (!confirmed) return;
    const t = setTimeout(() => setConfirmed(undefined), CONFIRMATION_MS);
    return () => clearTimeout(t);
  }, [confirmed]);

  /** Everything a decision does here: move on by the desktop's rule, record it on this phone, and say so. */
  const settle = useCallback((card: InboxItem, record: ClearedRecord | undefined, o: { requestId?: string; answered?: boolean } = {}) => {
    decided.current = { id: card.conversationId, ...(o.requestId ? { requestId: o.requestId } : {}), target: decisionTarget(deck, card.conversationId) };
    if (record) {
      deckMemory.record(record);
      setConfirmed(confirmation(record));
    }
    if (o.answered && o.requestId) deckMemory.answered(card.conversationId, o.requestId);
    else if (!o.answered) deckMemory.settle(cardIdentity(card));
  }, [deck]);

  const onAnswered = useCallback((card: InboxItem) => (event: AnsweredEvent) => {
    if (event.gone) {
      // Answered at the Mac a moment ago: nothing was sent from here, so nothing is recorded as this phone's decision.
      setConfirmed({ verb: 'Already answered', title: card.summary.conversation.title, note: 'At your Mac' });
      settle(card, undefined, { requestId: event.requestId, answered: true });
      return;
    }
    settle(card, decisionRecord(card, event.decision, DENY_MESSAGE), { requestId: event.requestId, answered: true });
  }, [settle]);

  // ---- the sheets --------------------------------------------------------------------------------------------------------
  const [queueOpen, setQueueOpen] = useState(false);
  const [switchFor, setSwitchFor] = useState<InboxItem | undefined>(undefined);

  const control: ControlContext = useMemo(
    () => ({ connected, caps: access.caps, ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}), now }),
    [connected, access, now],
  );
  const today = useMemo(() => deckMemory.today(now), [memory.cleared, now]);
  const queue = useMemo(
    () => queueModel(deck, currentId, {
      projects: catalogue.projects, accounts: catalogue.accounts, usage: catalogue.usage, now, grokSessions: catalogue.grokSessions === true,
      copilotSessions: catalogue.copilotSessions === true,
      codexSessions: catalogue.codexSessions === true,
    }),
    [deck, currentId, catalogue.projects, catalogue.accounts, catalogue.usage, catalogue.grokSessions, catalogue.copilotSessions, catalogue.codexSessions, now],
  );

  const strip = stripSegments(today.length, deck, currentId);
  const position = positionLine(deck, currentId);
  const empty = deck.cards.length === 0;

  const header = (
    <DeckHeader
      count={deck.needs}
      strip={strip}
      {...(position ? { position } : {})}
      cleared={today.length}
      {...(confirmed ? { confirmation: confirmed } : {})}
      // On a tablet the queue is already on screen, beside the card.
      {...(regular ? {} : { onOpenQueue: () => setQueueOpen(true) })}
      {...(!connected ? { status: `${status.title}${catalogue.syncedAt ? ` · last synced ${timeAgo(catalogue.syncedAt, now, 'long')}` : ''}` } : {})}
    />
  );

  const cards = (
    <View style={[styles.deck, { paddingHorizontal: theme.layout.cardGutter, paddingBottom: bottomInset + 12 }]}>
      {empty ? (
        <EmptyDeck connected={connected} synced={catalogue.syncedAt !== undefined} status={status} />
      ) : item ? (
        <>
          {/* The two cards peeking under this one: there is more behind it. */}
          {deck.cards.length > 1 ? (
            <>
              <View style={[styles.peek, styles.peekFar, { bottom: bottomInset, backgroundColor: theme.colours.surface, borderColor: theme.colours.borderSoft }]} />
              <View style={[styles.peek, styles.peekNear, { bottom: bottomInset + 6, backgroundColor: theme.colours.surface, borderColor: theme.colours.borderSoft }]} />
            </>
          ) : null}
          <Animated.View style={[styles.fill, { opacity: fade, transform: [{ translateX: x }] }]}>
            <Card
              key={cardIdentity(item)}
              item={item}
              deck={deck}
              conv={conv}
              control={control}
              now={now}
              onAnswered={onAnswered(item)}
              onSettle={settle}
              onSwitch={() => setSwitchFor(item)}
              onOpenSession={() => openSession(item.conversationId)}
              onWatchAgents={() => router.push(`/agents/${item.conversationId}`)}
              onNext={(id) => deckMemory.show(id)}
            />
          </Animated.View>
        </>
      ) : null}
    </View>
  );

  return (
    <Screen>
      {regular ? (
        <View style={styles.split}>
          <View style={[styles.queuePane, { width: queueWidth, borderRightColor: theme.colours.borderSoft }]}>
            <QueuePanel
              model={queue}
              cleared={today}
              accounts={catalogue.accounts}
              onPick={(id) => deckMemory.show(id)}
              onSessions={() => router.navigate('/')}
              bottomInset={bottomInset}
            />
          </View>
          <View style={styles.deckPane}>
            <Column max={COLUMN_WIDTH}>
              {header}
              {cards}
            </Column>
          </View>
        </View>
      ) : (
        <>
          {header}
          {cards}
        </>
      )}

      <QueueSheet
        open={queueOpen && !regular}
        onClose={() => setQueueOpen(false)}
        model={queue}
        cleared={today}
        accounts={catalogue.accounts}
        onPick={(id) => {
          deckMemory.show(id);
          setQueueOpen(false);
        }}
        onSessions={() => {
          setQueueOpen(false);
          router.navigate('/');
        }}
      />

      <SwitchSheet
        open={switchFor !== undefined}
        onClose={() => setSwitchFor(undefined)}
        conversationId={switchFor?.conversationId ?? ''}
        api={store.api()}
        accounts={catalogue.accounts}
        usage={catalogue.usage}
        {...(switchFor?.accountId ? { fromAccountId: switchFor.accountId } : {})}
        {...(catalogue.settings?.confirmCrossOrgSwitch !== undefined ? { confirmCrossOrgSwitch: catalogue.settings.confirmCrossOrgSwitch } : {})}
        grokSessions={catalogue.grokSessions === true}
        copilotSessions={catalogue.copilotSessions === true}
        codexSessions={catalogue.codexSessions === true}
        control={controlFor('conversations:continueOn', control)}
        onDone={() => {
          const card = switchFor;
          setSwitchFor(undefined);
          if (card) settle(card, actionRecord(card, 'Continued'));
        }}
        onNotice={() => {}}
        now={now}
      />
    </Screen>
  );
}

interface CardProps {
  item: InboxItem;
  deck: Deck;
  conv: ConversationView | undefined;
  control: ControlContext;
  now: number;
  onAnswered(event: AnsweredEvent): void;
  onSettle(card: InboxItem, record: ClearedRecord | undefined): void;
  onSwitch(): void;
  onOpenSession(): void;
  onWatchAgents(): void;
  onNext(id: string): void;
}

/** One card, remounted per card (its busy flags, typed text and fetched status belong to the item they were for). */
function Card({ item, deck, conv, control, now, onAnswered, onSettle, onSwitch, onOpenSession, onWatchAgents, onNext }: CardProps) {
  const store = useRemoteStore();
  const catalogue = useCatalogue();
  const access = useAccess();
  const c = item.summary.conversation;
  const loaded = conv !== undefined && conv.conversation?.id === c.id && (!conv.loading || conv.items.length > 0);
  const context = useMemo(
    () => (loaded && conv ? cardContext(conv.items, { cwd: c.cwd, ...(item.request?.toolUseId ? { excludeToolUseId: item.request.toolUseId } : {}), earlier: !!conv.earlier }) : undefined),
    [loaded, conv, c.cwd, item.request?.toolUseId],
  );

  // The footer counts agents from the session's task list, fetched once for a card whose session has background work.
  const [tasks, setTasks] = useState<BackgroundTask[] | undefined>(undefined);
  const busyAgents = runningAgents(item) > 0;
  useEffect(() => {
    const api = store.api();
    if (!busyAgents || !api) return;
    let live = true;
    api.conversations.backgroundTasks(item.conversationId).then((list) => live && setTasks(asTasks(list)), () => {});
    return () => {
      live = false;
    };
  }, [store, busyAgents, item.conversationId]);
  const footer = footerAction(item, tasks);
  const next = nextCard(deck, item.conversationId);
  const account = catalogue.accounts.find((a) => a.id === item.accountId);
  const best = item.kind === 'limit' || item.kind === 'error'
    ? bestAccount(item, catalogue.accounts, catalogue.usage, catalogue.projects, now, catalogue.grokSessions === true, catalogue.copilotSessions === true, catalogue.codexSessions === true)
    : undefined;

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const run = useCallback(async (work: () => Promise<ClearedRecord | undefined>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const record = await work();
      onSettle(item, record);
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'Your Mac did not take that. Nothing changed.');
    } finally {
      setBusy(false);
    }
  }, [item, onSettle]);

  // The review card reads the folder's changes once (`git.status` is free); the summary's count stands in until it lands.
  const [git, setGit] = useState<{ files: { path: string; additions?: number; deletions?: number }[] } | undefined>(undefined);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const api = store.api();
    if (item.kind !== 'review' || !api) return;
    let live = true;
    api.git.status(c.cwd).then((s) => live && setGit({ files: s.files }), () => live && setGit(undefined));
    return () => {
      live = false;
    };
  }, [store, item.kind, c.cwd]);

  const api = () => {
    const a = store.api();
    if (!a) throw new Error('Not connected to your Mac. Nothing was sent.');
    return a;
  };

  let body: React.ReactNode = null;
  if (item.request) {
    body = (
      <ApprovalCard
        conversationId={item.conversationId}
        request={item.request}
        waiting={item.waiting}
        cwd={c.cwd}
        access={access}
        connected={control.connected}
        {...(item.kind === 'plan' && context?.planText ? { planText: context.planText } : {})}
        bare={item.kind === 'question'}
        denyNote={item.kind === 'permission'}
        onOpenSession={onOpenSession}
        onAnswered={onAnswered}
      />
    );
  } else if (item.kind === 'limit') {
    body = (
      <LimitAction
        model={limitCard(item, { ...(account ? { account } : {}), ...(best ? { best } : {}), now })}
        busy={busy}
        {...(problem ? { problem } : {})}
        control={controlFor('conversations:continueOn', control)}
        onContinue={onSwitch}
        onResume={() => void run(async () => {
          await api().conversations.scheduleResumeAtReset(item.conversationId);
          return actionRecord(item, 'Resume scheduled');
        })}
      />
    );
  } else if (item.kind === 'error') {
    const model = errorCard(item, { ...(account ? { account } : {}), ...(best ? { best } : {}), usage: catalogue.usage, now });
    body = (
      <ErrorAction
        model={model}
        busy={busy}
        control={controlFor('conversations:continueOn', control)}
        onWayOn={model.wayOn.kind === 'continue' ? onSwitch : onOpenSession}
        onDismiss={() => {
          if (item.errorKey) deckMemory.dismiss(item.errorKey);
          onSettle(item, actionRecord(item, 'Dismissed'));
        }}
      />
    );
  } else if (item.kind === 'timeLimit' && item.timeLimit) {
    // The card's own transcript holds the Bash call's full command, where the summary carries none (one longer than it sends).
    const command = commandFor(loaded ? conv?.items : undefined, item.timeLimit.taskId);
    const model = timeLimitCard(item, { now, ...(command ? { command } : {}) });
    const message = model?.message;
    const blocked = askBlocker({
      connected: control.connected, ...(item.live?.phase ? { phase: item.live.phase } : {}), ...(c.archived ? { archived: true } : {}),
      send: controlFor('conversations:send', control),
    });
    body = model ? (
      <TimeLimitAction
        model={model}
        busy={busy}
        {...(problem ? { problem } : {})}
        {...(blocked ? { askBlocked: blocked } : {})}
        // One ordinary send, ↵ semantics: never `interrupt`, so main queues it while a turn runs (and stamps it the owner's, TF 5.4).
        onAsk={() => void run(async () => {
          if (!message) throw new Error('There is no message to send.');
          await api().conversations.send(item.conversationId, message);
          deckMemory.dismissLimits(item.conversationId, model.taskIds);
          return actionRecord(item, 'Asked Claude');
        })}
        onDismiss={() => {
          deckMemory.dismissLimits(item.conversationId, model.taskIds);
          onSettle(item, actionRecord(item, model.dismissVerb));
        }}
      />
    ) : null;
  } else if (item.kind === 'review') {
    body = (
      <ReviewAction
        model={reviewCard(item, git)}
        loading={git === undefined && control.connected}
        message={message}
        onMessage={setMessage}
        busy={busy}
        {...(problem ? { problem } : {})}
        commit={controlFor('git:commit', control)}
        archive={controlFor('conversations:archive', control)}
        onCommit={() => void run(async () => {
          const result = await api().git.commit(c.cwd, message.trim());
          if (!result.ok) throw new Error(result.error ?? 'git did not commit. Nothing changed.');
          return actionRecord(item, 'Committed', result.summary);
        })}
        onArchive={() => void run(async () => {
          await api().conversations.archive(item.conversationId);
          return actionRecord(item, 'Archived');
        })}
      />
    );
  }

  const meta = cardMeta(item, catalogue.projects, catalogue.accounts);
  const waited = waitedText(item, now);
  return (
    <DeckCard
      title={c.title}
      kicker={kicker(item)}
      {...(waited ? { waited } : {})}
      {...(isCountdown(item) ? { countdown: true } : {})}
      meta={meta}
      {...(context ? { context } : {})}
      {...(item.summary.activity?.text ? { activityLine: item.summary.activity.text } : {})}
      showSaid={item.kind !== 'plan'}
      footer={footer}
      {...(next ? { nextTitle: next.summary.conversation.title } : {})}
      onFooter={footer.kind === 'agents' ? onWatchAgents : onOpenSession}
      {...(next ? { onNext: () => onNext(next.conversationId) } : {})}
      now={now}
    >
      {body}
    </DeckCard>
  );
}

function EmptyDeck({ connected, synced, status }: { connected: boolean; synced: boolean; status: ReturnType<typeof useRemoteStatus> }) {
  if (!connected) {
    return (
      <Notice
        title={status.title}
        detail={status.detail ?? 'Nothing can be answered from here until this phone can reach your Mac.'}
        meta={synced ? 'The deck is what this phone last saw.' : 'This phone has not synced with your Mac yet.'}
      />
    );
  }
  if (!synced) {
    return (
      <Notice
        title="Checking with your Mac…"
        detail="Nothing can be said about what needs you until this phone has heard back. It is one round trip."
      />
    );
  }
  return (
    <Notice
      title="Nothing needs you"
      detail="A request to allow, a plan, a question, a limit, a failed turn, a command at its time limit or a finished session to review comes here, one at a time."
      meta="There is no push: this phone fills the deck only while it is open and on the same Wi-Fi as your Mac. A session that needs you while the app is closed simply waits."
    />
  );
}

const styles = StyleSheet.create({
  split: { flex: 1, flexDirection: 'row' },
  queuePane: { borderRightWidth: StyleSheet.hairlineWidth },
  deckPane: { flex: 1, minWidth: 0 },
  deck: { flex: 1 },
  fill: { flex: 1, zIndex: 2 },
  peek: { position: 'absolute', height: 40, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  peekNear: { left: 22, right: 22, opacity: 0.75 },
  peekFar: { left: 30, right: 30, opacity: 0.45 },
});
