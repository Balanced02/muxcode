// Mission Control's Inbox (DESIGN §6.8 Inbox): a triage queue, so the owner can act on sessions without opening them. Toolbar (Back,
// Inbox | Board, account usage, New session), the queue by urgency on the left and the selected item in full on the right (one pane
// below TWO_PANE_MIN: the queue, then the item, with a way back), and a status bar with the keys that work right now.
//
// Keyboard-first (inboxKeys.ts is the one key map): j / k move, the item's keys decide it, and every decision moves on to the next item
// that needs the owner — unless the owner moved first. Decision keys wait until a card has been on screen DECISION_ARM_MS, so a held
// or doubled key never answers a card nobody saw. Esc keeps its R3 meaning (back); at one-pane widths it first returns to the queue.

import { CircleAlert, LayoutGrid, Plus, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Account } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { useElementWidth } from '../../../lib/elementWidth';
import { formatResetTime } from '../../../lib/format';
import { EDITABLE_SELECTOR, shortcutGlyph, useShortcut } from '../../../lib/shortcuts';
import { useAccountsStore } from '../../../state/accountsStore';
import { useAppStore } from '../../../state/appStore';
import { useBackgroundStore } from '../../../state/backgroundStore';
import { useGitWatches } from '../../../state/gitStore';
import { useMissionStore } from '../../../state/missionStore';
import { useProjectsStore } from '../../../state/projectsStore';
import { useSessionStore, type PermissionDecision } from '../../../state/sessionStore';
import { bestSwitchTarget } from '../../../state/switcherStore';
import { selectAnyOverlayOpen, useUiStore } from '../../../state/uiStore';
import { useUsageStore } from '../../../state/usageStore';
import { hostsHere, useWindowsStore } from '../../../state/windowsStore';
import { formatRoute } from '../../../lib/router';
import { showSessionWindow } from '../../../lib/sessionWindows';
import { BackButton } from '../../layout/BackButton';
import { SplitPane } from '../../layout/ResizablePanes';
import { sessionAvailability } from '../../session/AvailabilityBanner';
import { editHunks } from '../../session/chat/toolInfo';
import { alwaysAllowLabel } from '../../session/permissionDecisions';
import { oneKeyApprove, questionsOf } from '@shared/permissionRequest';
import { Button } from '../../ui/Button';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import { MissionAlerts } from '../MissionAlerts';
import { accountAlerts } from '../missionModel';
import { todayEntries, type ClearedEntry } from '@shared/inbox/cleared';
import {
  archiveItem, cancelResume, clearedText, copyResumeCommand, dismissErrorItem, respondToItem, scheduleResume,
} from './inboxActions';
import { InboxContext, type CardHandle, type InboxContextValue, type QuestionInfo, type RowDescription } from './inboxContext';
import { InboxDetail } from './InboxDetail';
import { inboxKeyTarget, keyMapFor, legendFor, nativeEnterTarget, resolveKey, rowKeysFor, type InboxAction, type KeyBinding } from './inboxKeys';
import { DECISION_ARM_MS, KEY_ECHO_MS, OPEN_DEBOUNCE_MS, inboxLayout } from './inboxLayout';
import {
  JUST_CLEARED_MS, advanceTarget, afterDecision, cardIdentity, isRequestKind, itemAriaLabel, justCleared, navigationOrder,
  reconcileSelection, replyMode, rowLine, rowTime, sectionPosition, upNext, waitingLabel, type InboxItem, type InboxModel,
} from '@shared/inbox/model';
import { InboxQueue, optionId } from './InboxQueue';
import { InboxZero } from './InboxZero';
import type { KeyEchoState } from './KeyEcho';
import { KeyLegend } from './KeyLegend';
import { UsageMeters } from './UsageMeters';
import { useInboxKeys } from './useInboxKeys';
import { useNowTick } from './useInboxModel';

type FocusTarget = 'option' | 'title' | 'listbox' | 'primary';

interface PendingAdvance {
  decidedId: string;
  decidedRequestId?: string;
  target?: string;
  /** missionStore.selectionVersion when the decision started: a selection the owner made since wins over the advance. */
  version: number;
  text: string;
}

export interface MissionInboxViewProps {
  toggle: ReactNode;
  model: InboxModel;
  onShowBoard(): void;
}

export function MissionInboxView({ toggle, model, onShowBoard }: MissionInboxViewProps) {
  const summaries = useProjectsStore((s) => s.summaries);
  const projects = useProjectsStore((s) => s.projects);
  const status = useProjectsStore((s) => s.status.summaries);
  const error = useProjectsStore((s) => s.errors.summaries);
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const grokSessions = useAppStore((s) => s.appInfo?.grokBinary !== undefined);
  const copilotSessions = useAppStore((s) => s.appInfo?.copilotBinary !== undefined);
  const codexSessions = useAppStore((s) => s.appInfo?.codexBinary !== undefined);
  const now = useNowTick(1000);

  const selectedId = useMissionStore((s) => s.selectedId);
  const clearedAll = useMissionStore((s) => s.cleared);
  const announcement = useMissionStore((s) => s.announcement);
  const cleared = useMemo(() => todayEntries(clearedAll, now), [clearedAll, now]);
  const justCount = cleared.filter((e) => now - e.at <= JUST_CLEARED_MS).length;

  const [bodyRef, width] = useElementWidth<HTMLDivElement>();
  const layout = inboxLayout(width);
  const [pane, setPane] = useState<'queue' | 'detail'>('queue');
  const paneKind = layout === 'two' ? 'two' : pane;
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [goneNote, setGoneNote] = useState<{ id: string; text: string } | null>(null);
  const [echo, setEcho] = useState<KeyEchoState | null>(null);
  const [question, setQuestion] = useState<QuestionInfo | null>(null);
  const [pendingAdvance, setPendingAdvance] = useState<PendingAdvance | null>(null);
  const [syncedAt, setSyncedAt] = useState(() => Date.now());

  const rootRef = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const handleRef = useRef<CardHandle | null>(null);
  const pendingFocus = useRef<FocusTarget | null>(null);
  const hadFocus = useRef(false);
  const modelRef = useRef(model);
  modelRef.current = model;

  const loading = (status === 'loading' || status === 'idle') && summaries.length === 0;
  const selected = selectedId ? model.byId.get(selectedId) : undefined;
  const nav = useMemo(() => navigationOrder(model, { showAllIdle, selectedId }), [model, showAllIdle, selectedId]);

  useEffect(() => {
    if (useProjectsStore.getState().status.summaries === 'idle') void useProjectsStore.getState().loadSummaries();
    useMissionStore.getState().hydrate();
  }, []);
  // Review rows show the folder's changes: follow the folders while the inbox is open (as the board does).
  useGitWatches(summaries.map((s) => s.conversation.cwd));
  useEffect(() => {
    setSyncedAt(Date.now());
  }, [summaries]);

  // ---- lookups --------------------------------------------------------------------------------------------------------
  const accountOf = useCallback((item: InboxItem | undefined): Account | undefined => accounts.find((a) => a.id === item?.accountId), [accounts]);
  const projectOf = useCallback((item: InboxItem | undefined) => projects.find((p) => p.id === item?.summary.conversation.projectId), [projects]);
  const bestFor = useCallback(
    (item: InboxItem | undefined): Account | undefined => item && bestSwitchTarget({
      accounts, usage, currentAccountId: item.accountId, allowedAccountIds: projectOf(item)?.allowedAccountIds, grokSessions, copilotSessions, codexSessions, now,
    }),
    [accounts, usage, projectOf, grokSessions, copilotSessions, codexSessions, now],
  );
  const describe = useCallback((item: InboxItem): RowDescription => {
    const account = accountOf(item);
    const projectName = projectOf(item)?.name ?? 'Unknown project';
    const best = item.kind === 'limit' ? bestFor(item) : undefined;
    const cwd = item.summary.conversation.cwd;
    return {
      // The Myers line diff behind a proposed edit's "+12 −3" is the renderer's (the npm `diff` package packages/shared may not have).
      line: rowLine(item, { now, cwd, alias: account?.alias, bestAlias: best?.alias, editHunks }),
      time: rowTime(item, now),
      projectName,
      account,
      ariaLabel: itemAriaLabel(item, { projectName, accountAlias: account?.alias, now, cwd, bestAlias: best?.alias, editHunks }),
      justTag: justCleared(cleared, item.conversationId, now),
    };
  }, [accountOf, projectOf, bestFor, now, cleared]);

  // ---- the key map for the selected item ----------------------------------------------------------------------------
  const selectedAccount = accountOf(selected);
  // The session's own availability (what the composer is disabled by): an error on a limited account continues elsewhere.
  const selectedLimited = !!selected && sessionAvailability(selectedAccount, selectedAccount && usage[selectedAccount.id], selected.live, now)?.kind === 'limited';
  const selectedPopped = useWindowsStore((s) => !!selected && !hostsHere(selected.conversationId, s));
  const selectedBest = selected && (selected.kind === 'limit' || selected.kind === 'scheduled' || (selected.kind === 'error' && selectedLimited))
    ? bestFor(selected) : undefined;
  const questionCount = selected?.kind === 'question' && selected.request ? (questionsOf(selected.request)?.[0]?.options.length ?? 0) : 0;
  const bindings = useMemo(() => keyMapFor(selected, {
    alwaysLabel: selected?.request ? alwaysAllowLabel(selected.request) : undefined,
    oneKeyApprove: selected?.request ? oneKeyApprove(selected.request) : true,
    bestAlias: selectedBest?.alias,
    canResume: selected?.kind === 'limit' && typeof selected.resetsAt === 'number' && selected.resetsAt > now,
    resumeLabel: typeof selected?.resetsAt === 'number' ? formatResetTime(selected.resetsAt, now) : undefined,
    answered: question?.answered ?? false,
    optionCount: question?.optionCount ?? questionCount,
    accountDisconnected: !!selectedAccount && accountAvailability(selectedAccount, usage[selectedAccount.id], undefined, now).kind === 'disconnected',
    accountLimited: selectedLimited,
    pane: paneKind,
    popped: selectedPopped,
  }), [selected, selectedBest, now, question, questionCount, selectedAccount, selectedLimited, usage, paneKind, selectedPopped]);
  const bindingsRef = useRef<readonly KeyBinding[]>(bindings);
  bindingsRef.current = bindings;

  const up = useMemo(() => (selectedId ? upNext(model, selectedId, nav) : { viaJ: false }), [model, selectedId, nav]);
  const upItem = up.id ? model.byId.get(up.id) : undefined;
  const upTitleRef = useRef<string | null>(null);
  upTitleRef.current = upItem?.summary.conversation.title ?? null;

  // ---- selection and focus ------------------------------------------------------------------------------------------
  const select = useCallback((id: string | undefined, o: { byUser?: boolean; focus?: FocusTarget } = {}) => {
    useMissionStore.getState().select(id, { byUser: o.byUser });
    if (o.focus) pendingFocus.current = o.focus;
    setEcho(null);
  }, []);

  const focusNow = useCallback((what: FocusTarget) => {
    const id = useMissionStore.getState().selectedId;
    if (what === 'option') {
      const el = id ? document.getElementById(optionId(id)) : null;
      if (el) {
        el.focus({ preventScroll: true });
        el.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      listboxRef.current?.focus({ preventScroll: true });
      return;
    }
    if (what === 'listbox') return void listboxRef.current?.focus({ preventScroll: true });
    if (what === 'primary') {
      const primary = detailRef.current?.querySelector<HTMLElement>('[data-inbox-primary]:not(:disabled)');
      if (primary) return void primary.focus();
    }
    titleRef.current?.focus({ preventScroll: true });
  }, []);

  // Focus requested by the last action lands once the DOM shows it.
  useLayoutEffect(() => {
    const what = pendingFocus.current;
    if (!what) return;
    pendingFocus.current = null;
    focusNow(what);
  });
  // A focused control that vanished with a model change (a row moved section, a card button went) hands focus back to the queue.
  useLayoutEffect(() => {
    if (hadFocus.current && document.activeElement === document.body && rootRef.current?.isConnected) focusNow('option');
  });

  // Where focus goes when the selection moves under the owner (an advance, a vanished item): the item's title while the item pane is
  // what shows (one pane), else its queue row — never a title that is not on screen, which would leave the ring on the old row while
  // the keys act on the new one.
  const itemFocus: FocusTarget = paneKind === 'detail' ? 'title' : 'option';

  // First selection: ?select=, else the one kept from last time, else the first item that needs the owner.
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (initialized.current || model.flat.length === 0) return;
    initialized.current = true;
    const wanted = useUiStore.getState().query.select;
    const kept = useMissionStore.getState().selectedId;
    const id = wanted && model.byId.has(wanted) ? wanted : kept && model.byId.has(kept) ? kept : model.sections[0]!.items[0]?.conversationId;
    select(id);
    const active = document.activeElement;
    if (!(active instanceof Element && active.closest(EDITABLE_SELECTOR))) pendingFocus.current = id ? 'option' : 'listbox';
  }, [model, select]);

  // The list changed under the selection: keep the session (even in another section), take the neighbour when it is gone, and say so
  // when a request the owner was looking at was answered somewhere else (the phone, the CLI, another window) — never auto-advance then.
  const prevModel = useRef(model);
  useLayoutEffect(() => {
    const prev = prevModel.current;
    prevModel.current = model;
    if (prev === model) return;
    const sel = useMissionStore.getState().selectedId;
    if (!sel) {
      // Inbox zero, and now something needs the owner: it takes the detail, so "Nothing needs you" never stands beside a count that
      // says otherwise. Focus follows only from the empty listbox (where inbox zero leaves it); the card arms as any new card does.
      const first = model.sections[0]!.items[0];
      if (initialized.current && first) {
        select(first.conversationId, { focus: document.activeElement === listboxRef.current ? 'option' : undefined });
        useMissionStore.getState().announce(`${first.summary.conversation.title} needs you.`);
      }
      return;
    }
    const before = prev.byId.get(sel);
    const after = model.byId.get(sel);
    const last = useMissionStore.getState().lastDecision;
    if (before && after && isRequestKind(before.kind) && before.request) {
      const afterRequest = isRequestKind(after.kind) ? after.request?.requestId : undefined;
      if (afterRequest !== before.request.requestId) {
        const ours = last?.conversationId === sel && last.requestId === before.request.requestId;
        if (!ours) {
          setGoneNote({ id: sel, text: afterRequest ? 'The previous request is no longer waiting.' : 'This request is no longer waiting.' });
          useMissionStore.getState().announce(`${after.summary.conversation.title}: request no longer waiting.`);
        }
      }
    } else if (before?.section === 'needs' && after && after.section !== 'needs' && last?.conversationId !== sel) {
      setGoneNote({ id: sel, text: 'This session is no longer waiting on you.' });
      useMissionStore.getState().announce(`${after.summary.conversation.title}: no longer waiting.`);
    }
    const r = reconcileSelection(prev, model, sel);
    if (r.id !== sel) select(r.id, { focus: hadFocus.current ? itemFocus : undefined });
  }, [model, select, itemFocus]);

  // After a decision: move on (unless the owner already did), and tell a screen reader what happened and what is left.
  useLayoutEffect(() => {
    if (!pendingAdvance) return;
    setPendingAdvance(null);
    const ms = useMissionStore.getState();
    const left = model.needsCount;
    ms.announce(`${pendingAdvance.text}. ${left ? `${left} need you.` : 'Nothing needs you.'}`);
    if (ms.selectionVersion !== pendingAdvance.version) return;
    const next = afterDecision(model, pendingAdvance);
    if (next) {
      select(next, { focus: itemFocus });
    } else {
      select(undefined, { focus: 'listbox' });
      setPane('queue');
    }
  }, [model, pendingAdvance, select, itemFocus]);

  // The note belongs to the session it was about. (The question card reports and clears its own state as it mounts and unmounts.)
  useEffect(() => {
    setGoneNote((n) => (n && n.id !== selectedId ? null : n));
  }, [selectedId]);
  useEffect(() => {
    if (!echo) return;
    const t = setTimeout(() => setEcho(null), KEY_ECHO_MS);
    return () => clearTimeout(t);
  }, [echo]);

  // The selected session is opened (its fresh live state overlays the summary; its transcript feeds the detail) once the selection
  // settles; the next one is fetched as soon as this one is ready.
  useEffect(() => {
    if (!selectedId) return;
    const t = setTimeout(() => {
      void useSessionStore.getState().open(selectedId);
      void useBackgroundStore.getState().ensure(selectedId);
    }, OPEN_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [selectedId]);
  const selectedReady = useSessionStore((s) => (selectedId ? s.sessions[selectedId]?.status === 'ready' : false));
  useEffect(() => {
    if (selectedReady && up.id) void useSessionStore.getState().open(up.id);
  }, [selectedReady, up.id]);

  // A card is decided only once it has been on screen DECISION_ARM_MS — by a key or a click alike, so the second click of a double click
  // (or a request that replaced another under the pointer) never answers a card the auto-advance just put there. A new request of the
  // same session re-arms; at one pane the card is on screen only in the item pane, so opening it re-arms too.
  const identity = paneKind === 'queue' ? '' : cardIdentity(selected);
  const shown = useRef({ identity: '', at: 0 });
  useLayoutEffect(() => {
    shown.current = { identity, at: Date.now() };
  }, [identity]);
  const armedFor = useCallback((item: InboxItem | undefined): boolean => {
    const s = shown.current;
    return !!item && s.identity !== '' && s.identity === cardIdentity(item) && Date.now() - s.at >= DECISION_ARM_MS;
  }, []);

  // ---- actions ----------------------------------------------------------------------------------------------------------
  const advanceAfter = useCallback((item: InboxItem, text: string, target: string | undefined, version: number, requestId?: string) => {
    setPendingAdvance({ decidedId: item.conversationId, decidedRequestId: requestId, target, version, text });
  }, []);

  const submitDecision = useCallback(async (item: InboxItem, decision: PermissionDecision, record: Omit<ClearedEntry, 'id' | 'at'>) => {
    if (!armedFor(item)) return false;
    const target = advanceTarget(modelRef.current, item.conversationId);
    const version = useMissionStore.getState().selectionVersion;
    const requestId = item.request?.requestId;
    useMissionStore.getState().setLastDecision({ conversationId: item.conversationId, requestId, at: Date.now() });
    const ok = await respondToItem(item, decision, record);
    if (ok) advanceAfter(item, `${clearedText(record)} in ${item.summary.conversation.title}`, target, version, requestId);
    return ok;
  }, [advanceAfter, armedFor]);

  /**
   * A decision that is not a request answer (resume at reset, dismiss, archive): the same arm (a double click on Archive must not archive
   * the next session too), the same advance, its own spoken words.
   */
  const runOnItem = useCallback(async (item: InboxItem, text: string, act: () => Promise<boolean> | boolean) => {
    if (!armedFor(item)) return;
    const target = advanceTarget(modelRef.current, item.conversationId);
    const version = useMissionStore.getState().selectionVersion;
    useMissionStore.getState().setLastDecision({ conversationId: item.conversationId, at: Date.now() });
    if (await act()) advanceAfter(item, text, target, version);
  }, [advanceAfter, armedFor]);

  const backToQueue = useCallback(() => {
    setPane('queue');
    pendingFocus.current = 'option';
  }, []);

  const focusQueue = useCallback(() => {
    if (layout === 'one') setPane('queue');
    pendingFocus.current = 'option';
    focusNow('option');
  }, [layout, focusNow]);

  const move = (delta: number | 'first' | 'last') => {
    if (nav.length === 0) return;
    const i = selectedId ? nav.findIndex((x) => x.conversationId === selectedId) : -1;
    let next: number;
    if (delta === 'first') next = 0;
    else if (delta === 'last') next = nav.length - 1;
    else if (i < 0) next = 0;
    else next = Math.max(0, Math.min(nav.length - 1, i + delta));
    select(nav[next]!.conversationId, { byUser: true, focus: paneKind === 'detail' ? 'title' : 'option' });
  };

  const openItem = () => {
    if (!selected) return;
    if (layout === 'one') {
      setPane('detail');
      pendingFocus.current = 'title';
    } else {
      focusNow('primary');
    }
  };

  // A session out in a window of its own (DESIGN §6.20): "Show window" raises that window (an act of the owner, so macOS may switch
  // desktop); its reply box and its handoff are there, never a second composer here.
  const openSession = () => {
    if (!selected) return;
    if (!hostsHere(selected.conversationId)) void showSessionWindow(selected.conversationId);
    else useUiStore.getState().navigate({ name: 'session', conversationId: selected.conversationId, tab: 'chat' });
  };

  const focusIn = (selector: string) => {
    const el = detailRef.current?.querySelector<HTMLElement>(selector);
    if (el) el.focus();
  };

  const run = (action: InboxAction, binding?: KeyBinding) => {
    const item = selected;
    switch (action) {
      case 'next': return move(1);
      case 'prev': return move(-1);
      case 'first': return move('first');
      case 'last': return move('last');
      case 'help': return setHelpOpen((v) => !v);
      case 'open': return openSession();
      case 'openItem': return openItem();
      case 'focusReply': {
        if (!item) return;
        const mode = replyMode(item.kind);
        if (mode === 'denyNote' || mode === 'planFeedback') return focusIn('[data-inbox-reply]');
        if (mode === 'other') return focusIn(`[data-question-other="${question?.active ?? 0}"]`);
        if (mode === 'composer') {
          if (!hostsHere(item.conversationId)) return void showSessionWindow(item.conversationId);   // its reply box is in its window
          return focusIn('textarea[data-permission-keys="composer"]');
        }
        return;
      }
      case 'focusOther': return focusIn(`[data-question-other="${question?.active ?? 0}"]`);
      case 'focusCommit': return focusIn('textarea[aria-label="Commit message"]');
      case 'continueOn': {
        if (!item) return;
        const best = bestFor(item);
        if (!hostsHere(item.conversationId)) {
          // The handoff runs in the session's own window: raise it there, at the handoff to the best account when there is one.
          const route = best ? formatRoute({ name: 'handoff', conversationId: item.conversationId, toAccountId: best.id }) : undefined;
          return void showSessionWindow(item.conversationId, route);
        }
        if (best) useUiStore.getState().navigate({ name: 'handoff', conversationId: item.conversationId, toAccountId: best.id });
        else useUiStore.getState().openSwitcher({ conversationId: item.conversationId });
        return;
      }
      case 'reconnect': {
        const account = accountOf(item);
        if (account) useUiStore.getState().openSignIn({ reloginAccountId: account.id });
        return;
      }
      case 'resumeAtReset':
        if (item?.kind === 'limit') void runOnItem(item, `Resume scheduled for ${item.summary.conversation.title}`, () => scheduleResume(item));
        return;
      case 'cancelResume':
        if (item?.kind === 'scheduled') void cancelResume(item);
        return;
      case 'dismiss':
        if (item?.kind === 'error') void runOnItem(item, `Dismissed the error in ${item.summary.conversation.title}`, () => dismissErrorItem(item));
        return;
      default:
        handleRef.current?.run(action, binding);
    }
  };
  const runRef = useRef(run);
  runRef.current = run;

  const archive = () => {
    const item = selected;
    if (!item) return;
    void runOnItem(item, `${item.summary.conversation.title} archived`, () => archiveItem(item.summary.conversation));
  };

  // ---- keys -------------------------------------------------------------------------------------------------------------
  const ready = !loading && summaries.length > 0;
  useInboxKeys((e) => {
    const root = rootRef.current;
    const overlayOpen = selectAnyOverlayOpen(useUiStore.getState());
    if (e.key === 'Escape') {
      // One pane showing the item: esc is "back" to the queue first (still R3); claiming it keeps the global Esc-back from also running.
      if (layout === 'one' && pane === 'detail' && !e.shiftKey && inboxKeyTarget(e, root, { overlayOpen })) {
        e.preventDefault();
        backToQueue();
      }
      return;
    }
    if (!inboxKeyTarget(e, root, { overlayOpen })) return;
    // A held ↵ clicks a focused button on every repeat: Allow, then (↵ on the next row focuses its card) the next Allow, and so on down
    // the queue. Decisions ignore key-repeat, so the buttons that make them do too.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ') && nativeEnterTarget(e.target)) {
      e.preventDefault();
      return;
    }
    const t = e.target instanceof Element ? e.target : null;
    const inListbox = !!t && !!listboxRef.current?.contains(t);
    const onOption = inListbox && !!t?.closest('[role="option"]');
    if ((e.key === 'Enter' || e.key === 'ArrowRight') && onOption && !e.shiftKey) {
      // ↵ on a row goes to its card — except when a question already has an answer: then ↵ sends it, as the key echo promises.
      const sends = e.key === 'Enter' && selected?.kind === 'question' && !!question?.answered && paneKind !== 'queue';
      if (!sends) {
        e.preventDefault();
        openItem();
        return;
      }
    }
    if (e.key === 'Enter' && !onOption && nativeEnterTarget(e.target)) return;
    const binding = resolveKey(e, bindingsRef.current);
    if (!binding) return;
    if (binding.listboxOnly && !inListbox) return;
    e.preventDefault();
    if (binding.action !== 'pick') setEcho(null);
    if (binding.decision && (e.repeat || !armedFor(selected))) return;
    // A held digit would toggle a multi-select option on and off at the key-repeat rate: one press, one pick.
    if (binding.action === 'pick' && e.repeat) return;
    runRef.current(binding.action, binding);
  }, ready);

  // ⌘[ at one pane showing the item: back to the queue first; otherwise the global Back.
  useShortcut('back', () => {
    if (layout === 'one' && pane === 'detail') {
      backToQueue();
      return true;
    }
    return false;
  });

  // ---- context for the detail ---------------------------------------------------------------------------------------
  const registerHandle = useCallback((h: CardHandle | null) => {
    handleRef.current = h;
  }, []);
  const echoPick = useCallback((key: string, label: string, answered: boolean, on = true) => {
    setEcho({ key, picked: label, ...(on ? {} : { off: true }), next: answered ? upTitleRef.current : undefined });
    // The echo is decorative and focus stays on the queue row, so a screen reader hears what the digit did from the live region.
    useMissionStore.getState().announce(`${on ? 'Picked' : 'Removed'} ${label}.${answered ? ' Enter sends the answers.' : ''}`);
  }, []);
  const contextValue: InboxContextValue = {
    now, accounts, usage, projects, bindings, submitDecision,
    run: (action) => runRef.current(action),
    registerHandle,
    reportQuestion: setQuestion,
    echoPick,
    focusQueue,
    select: (id) => select(id, { byUser: true, focus: layout === 'two' ? 'option' : 'title' }),
    describe,
  };

  // ---- render -----------------------------------------------------------------------------------------------------------
  const alerts = useMemo(() => accountAlerts(accounts, usage, now), [accounts, usage, now]);
  const newSession = () => useUiStore.getState().openNewSession({ projectId: selectedProjectId });
  const position = selectedId ? sectionPosition(model, selectedId) : undefined;
  const waiting = selected?.section === 'needs' ? waitingLabel(selected.since, now) : undefined;

  const queue = (
    <InboxQueue
      model={model}
      selectedId={selectedId}
      selectedKeys={rowKeysFor(bindings)}
      now={now}
      cleared={cleared}
      justCount={justCount}
      showAllIdle={showAllIdle}
      onShowAllIdle={() => setShowAllIdle(true)}
      describe={describe}
      onSelect={(id) => {
        select(id, { byUser: true, focus: 'option' });
        if (layout === 'one') {
          setPane('detail');
          pendingFocus.current = 'title';
        }
      }}
      onSelectCleared={(id) => {
        // At one pane the queue is all that shows: picking a cleared row opens its item, as picking a queue row does.
        select(id, { byUser: true, focus: layout === 'two' ? 'option' : 'title' });
        if (layout === 'one') setPane('detail');
      }}
      listboxRef={listboxRef}
    />
  );
  const detail = selected ? (
    <div ref={detailRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <InboxDetail
        key={selected.conversationId}
        item={selected}
        project={projectOf(selected)}
        account={selectedAccount}
        best={selectedBest}
        titleId={titleId}
        titleRef={titleRef}
        position={position}
        waiting={waiting}
        goneNote={goneNote?.id === selected.conversationId ? goneNote.text : undefined}
        onDismissNote={() => setGoneNote(null)}
        upNext={upItem}
        upNextViaJ={up.viaJ}
        echo={echo}
        onPrev={() => move(-1)}
        onNext={() => move(1)}
        onOpen={openSession}
        onCopyResume={() => void copyResumeCommand(selected.conversationId)}
        onArchive={archive}
        onCommitted={(count) => {
          const item = selected;
          const target = advanceTarget(modelRef.current, item.conversationId);
          const files = `${count} ${count === 1 ? 'file' : 'files'}`;
          // CommitBox reports only the end of a commit, which can take a while (hooks): when the owner has moved to another item by then,
          // their selection stands (a version no selection has), and the commit is still announced.
          const ms = useMissionStore.getState();
          const version = ms.selectedId === item.conversationId ? ms.selectionVersion : -1;
          advanceAfter(item, `Committed ${files} in ${item.summary.conversation.title}`, target, version);
        }}
        onBackToQueue={layout === 'one' ? backToQueue : undefined}
      />
    </div>
  ) : (
    <InboxZero cleared={cleared.length} onShowBoard={onShowBoard} />
  );

  let body: ReactNode;
  if (loading) body = <InboxSkeleton />;
  else if (status === 'error' && summaries.length === 0) {
    body = (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        tone="error"
        title="Couldn't load sessions"
        action={<Button variant="secondary" icon={RotateCw} onClick={() => void useProjectsStore.getState().loadSummaries()}>Try again</Button>}
      >
        <span className="selectable">{error}</span>
      </EmptyState>
    );
  } else if (summaries.length === 0) {
    body = (
      <EmptyState
        className="flex-1"
        icon={LayoutGrid}
        title="No sessions yet"
        action={projects.length
          ? <Button variant="primary" icon={Plus} onClick={newSession}>New session</Button>
          : <Button variant="primary" onClick={() => useUiStore.getState().setNewWorkspaceOpen(true)}>Add project</Button>}
      >
        Sessions from every project show up here, grouped by what they need from you.
      </EmptyState>
    );
  } else if (layout === 'two') {
    // The sample's 520 px queue fits a limit's "continue on …, or resume at …" line beside the row's key caps; capping it at 42 % of
    // the body keeps the item the wider pane on smaller windows (433 px of 1032 at a 1280 px window) without a stored size.
    body = (
      <SplitPane
        direction="horizontal"
        side="start"
        storageKey="missionQueue"
        defaultSize={520}
        minSize={300}
        maxSize="42%"
        minOtherSize={440}
        label="Resize queue"
        className="flex-1"
        sizedClassName="border-r border-border"
      >
        {queue}
        {detail}
      </SplitPane>
    );
  } else {
    body = pane === 'detail' && selected ? detail : queue;
  }

  return (
    <InboxContext.Provider value={contextValue}>
      <div
        ref={rootRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-testid="mission-inbox"
        data-layout={layout}
        onFocus={() => {
          hadFocus.current = true;
        }}
        onBlur={(e) => {
          hadFocus.current = !!e.relatedTarget && !!rootRef.current?.contains(e.relatedTarget as Node);
        }}
      >
        <div className="@container/toolbar flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4" data-testid="mission-toolbar">
          <BackButton className="ml-0 max-w-[220px]" />
          <span aria-hidden className="h-5 w-px shrink-0 bg-border-soft light:bg-border" />
          {toggle}
          <span className="min-w-0 flex-1" />
          <UsageMeters accounts={accounts} usage={usage} now={now} />
          <span aria-hidden className="h-5 w-px shrink-0 bg-border-soft light:bg-border @max-[860px]/toolbar:hidden" />
          <Button
            variant="primary"
            size="sm"
            icon={Plus}
            shortcut={shortcutGlyph('newSession')}
            onClick={newSession}
            className="[&>span[aria-hidden]]:@max-[900px]/toolbar:hidden"
            data-testid="mission-new-session"
          >
            New session
          </Button>
        </div>

        <div ref={bodyRef} className="@container/body flex min-h-0 min-w-0 flex-1" data-testid="inbox-body">
          {body}
        </div>

        <footer
          className="@container/status flex h-8 shrink-0 items-center gap-3.5 overflow-hidden border-t border-border bg-surface px-4 text-[11px] whitespace-nowrap text-text-3"
          data-testid="mission-status"
        >
          {ready && <KeyLegend entries={legendFor(bindings)} helpOpen={helpOpen} onHelpOpenChange={setHelpOpen} />}
          <span className="min-w-0 flex-1" />
          <MissionAlerts alerts={alerts} />
          <span className="shrink-0 font-mono text-[10px] text-text-4 @max-[1000px]/status:hidden">
            synced {new Date(syncedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </footer>
        {/* Decisions and outside resolutions, spoken; the same text twice is re-announced by a zero-width suffix keyed to its sequence. */}
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="inbox-live">
          {announcement ? `${announcement.text}${announcement.seq % 2 ? '​' : ''}` : ''}
        </div>
      </div>
    </InboxContext.Provider>
  );
}

function InboxSkeleton() {
  return (
    <div className="flex min-h-0 flex-1" aria-busy="true" aria-label="Loading sessions" data-testid="inbox-skeleton">
      <div className="flex w-[min(520px,42%)] shrink-0 flex-col gap-2 border-r border-border p-4">
        <Skeleton height={26} width="40%" />
        <Skeleton height={5} className="mb-3" />
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={50} rounded="md" />)}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3 px-9 py-6">
        <Skeleton height={12} width="30%" />
        <Skeleton height={22} width="55%" />
        <Skeleton lines={2} height={12} />
        <Skeleton height={150} rounded="md" />
      </div>
    </div>
  );
}
