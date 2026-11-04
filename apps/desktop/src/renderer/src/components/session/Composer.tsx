import { ArrowUp, AtSign, Clock3, CornerDownLeft, FileCode, GitBranch, ImageIcon, Paperclip, Pencil, Square, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { attachmentLabel } from '@shared/attachments';
import { isUltracodeChoice } from '@shared/effort';
import { imageMentions, isImagePath } from '@shared/mentions';
import type { SendOptions } from '@shared/ipc';
import type { Account, FileEntry, PromptAttachment, PromptHistoryEntry, QueuedMessage, SlashCommandInfo } from '@shared/models';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { pastedFiles } from '../../lib/fileDrop';
import { caretOnFirstLine, caretOnLastLine, caretRowEdges, historyStep, NOT_BROWSING, sameDraft, snapshotOf, type HistoryBrowse, type HistoryStep } from '../../lib/historyBrowse';
import { activeSlash, namesCommand, nativeSlashAction, rankSlashCommands, startsCommand } from '../../lib/slashCommands';
import { PROVIDER_CAPS, codexMessageRefusal, codexSlashMenu, copilotMessageRefusal, copilotSlashMenu, featureUnavailableReason, grokSlashMenu, grokSlashRefusal } from '@shared/providers';
import { useSessionProvider } from '../../lib/provider';
import { useAppStore } from '../../state/appStore';
import { useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/Popover';
import { Spinner } from '../ui/Spinner';
import { Tooltip } from '../ui/Tooltip';
import { ModeChip, type ModeChipHandle } from './ModeChip';
import { UsagePopover } from './UsagePopover';
import { activeMention, composePrompt } from './chat/mentions';
import { ChatSurfaceContext, DropOverlay } from './ChatSurface';
import { resolveAttachments } from './composerAttachments';
import { useFileDrop } from './useFileDrop';

/** An attachment chip, sent as an @-mention: cwd-relative for repository files, absolute for dropped/picked files. */
export type ComposerAttachment = PromptAttachment;
const NO_ATTACHMENTS: ComposerAttachment[] = [];
/** An image chip, or a file chip whose extension is an image's: refused when the provider has no images. */
const isImageChip = (a: ComposerAttachment): boolean => a.kind === 'image' || isImagePath(a.path);

export interface ComposerProps {
  conversationId: string;
  cwd?: string;
  account?: Account;
  /** "harbor" and "feature/carer-home" for the footer context. */
  repoName?: string;
  branch?: string;
  /** A turn is running or starting: ↵ queues (the send button reads Queue) and ⌘↵ sends now. */
  running?: boolean;
  /**
   * The CLI runs a turn (phase `running`): Stop shows beside the send button (it stops the turn, never the background agents); esc stops
   * it too. Not while the process is still starting: main's interrupt has no turn to stop then (§5.8). Default: `running`.
   */
  canStop?: boolean;
  /** A permission request is waiting (esc / ↵ on an empty composer belong to the prompt). */
  awaitingPermission?: boolean;
  /** Why the composer can't send (limited / switching / disconnected); disables it and replaces the placeholder. */
  disabledReason?: string;
  /** Show a spinner in the send button (switching account). */
  busy?: boolean;
  /** `session` (default): the centred column under the transcript. `embedded`: fills its container (Mission Control's reply box). */
  layout?: 'session' | 'embedded';
  /**
   * A notice above the card, inside the composer's column so it shares its width and centring (DESIGN §4 Composer): the session's
   * background time-limit notice on the Chat tab (BackgroundLimitNotice; it brings its own 8 px gap). Mission Control's box passes none.
   */
  notice?: ReactNode;
  /**
   * Esc (after closing an open mention / command list) calls this instead of interrupting. Mission Control passes "back to the queue":
   * there Esc means back (DESIGN R3), and leaving the reply box must never stop Claude.
   */
  onEscape?(): void;
}

/** Text before the caret ends in "@query": the mention being typed. Lives with the other mention helpers now (@shared/mentions),
 *  because the phone's composer opens the same picker on it; re-exported here so this module's callers and tests are unchanged. */
export { activeMention };

const SEARCH_LIMIT = 8;
/** uiStore.focusComposer requests already served: each focuses one composer once. */
const handledFocusRequests = new Set<number>();
const MAX_TEXTAREA_PX = 220;

/**
 * Composer (DESIGN §4; A SrMh4): surface card, placeholder "Ask Claude to change something…", attach / @ mention / image, mono
 * repo · branch, the session AccountLabel, and a send button with Stop beside it while a turn runs. ↵ sends, ⇧↵ adds a newline.
 * @ opens a files.search popover; picking a file adds a chip, and chips are sent as a trailing line of @-mentions. ↑ / ↓ on the first / last
 * row walk the messages sent before (prompts.history), like the Claude Code CLI.
 *
 * On a Grok session (ARCHITECTURE §2e, DESIGN §6.22) it speaks of Grok ("Ask Grok to change something…") and takes images the way a Claude
 * session does — main reads each image @mention and sends an ACP image block. It leaves the commands MuxCode refuses out of the "/" menu
 * and refuses them typed (grokSlashRefusal), and its mode chip offers Ask and Bypass only.
 */
export function Composer({ conversationId, cwd, account, repoName, branch, running, canStop = running, awaitingPermission, disabledReason, busy, layout = 'session', notice, onEscape }: ComposerProps) {
  const draft = useSessionStore((s) => s.drafts[conversationId] ?? '');
  const setDraft = useSessionStore((s) => s.setDraft);
  const send = useSessionStore((s) => s.send);
  const interrupt = useSessionStore((s) => s.interrupt);
  const sending = useSessionStore((s) => !!s.sending[conversationId]);
  const dequeue = useSessionStore((s) => s.dequeue);
  // §5.8 message queue: what was sent while the turn runs, waiting for it to end.
  const queued = useSessionStore((s) => s.sessions[conversationId]?.live?.queuedMessages);
  // In the session store, not this component: they stay across tab switches like the draft, and go with the session to another window.
  const attachments = useSessionStore((s) => s.attachments[conversationId] ?? NO_ATTACHMENTS);
  const setAttachments = useCallback((next: ComposerAttachment[] | ((list: ComposerAttachment[]) => ComposerAttachment[])) => {
    const store = useSessionStore.getState();
    const cur = store.attachments[conversationId] ?? NO_ATTACHMENTS;
    store.setAttachments(conversationId, typeof next === 'function' ? next(cur) : next);
  }, [conversationId]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const modeChipRef = useRef<ModeChipHandle>(null);
  const disabled = !!disabledReason;
  // The agent the session runs on: its name in the copy, and what it cannot take (PROVIDER_CAPS).
  const provider = useSessionProvider(conversationId, account);
  const agent = PROVIDER_CAPS[provider].name;
  const imagesOff = featureUnavailableReason('images', provider);

  // A new session's composer takes the focus once it renders (NewSessionPopover → focusComposer).
  const focusRequest = useUiStore((s) => (s.composerFocusRequest?.conversationId === conversationId ? s.composerFocusRequest.seq : 0));
  useEffect(() => {
    if (focusRequest === 0 || disabled || handledFocusRequests.has(focusRequest)) return;
    const frame = requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      handledFocusRequests.add(focusRequest);
      textareaRef.current.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, disabled]);

  // ---- prompt history: ↑ / ↓ (lib/historyBrowse; §5.18) ----
  const [historyEntries, setHistoryEntries] = useState<PromptHistoryEntry[]>([]);
  const [browse, setBrowse] = useState<HistoryBrowse>(NOT_BROWSING);
  /** The text a recalled message was shown with: while it is unchanged the "/" and @ menus stay closed (like the CLI). */
  const recalledText = useRef<string | null>(null);
  const historyFor = useRef(conversationId);
  historyFor.current = conversationId;
  const browsing = useRef(false);
  browsing.current = browse.index >= 0;
  /** Reloads the history, unless ↑ / ↓ are in the middle of it (a new list would shift what they step to). */
  const refreshHistory = useCallback(() => {
    const id = conversationId;
    api.prompts.history(id).then(
      (list) => {
        if (historyFor.current === id && !browsing.current) setHistoryEntries(list);
      },
      () => undefined,
    );
  }, [conversationId]);
  useEffect(() => {
    setHistoryEntries([]);
    setBrowse(NOT_BROWSING);
    recalledText.current = null;
    refreshHistory();
  }, [refreshHistory]);

  // ---- @ mention popover ----
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [results, setResults] = useState<FileEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const searchSeq = useRef(0);

  useEffect(() => {
    if (!mention || !cwd) {
      searchSeq.current++;   // an answer still in flight belongs to a closed mention
      setResults([]);
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    const t = setTimeout(() => {
      const request = mention.query
        ? api.files.search(cwd, mention.query, SEARCH_LIMIT)
        : api.files.list(cwd, '').then((entries) => entries.filter((e) => e.type === 'file').slice(0, SEARCH_LIMIT));
      request.then(
        (found) => {
          if (seq !== searchSeq.current) return;
          setResults(found);
          setHighlight(0);
          setSearching(false);
        },
        () => {
          if (seq !== searchSeq.current) return;
          setResults([]);
          setSearching(false);
        },
      );
    }, mention.query ? 80 : 0);
    return () => clearTimeout(t);
  }, [mention, cwd]);

  const updateMention = useCallback((text: string, caret: number) => {
    const next = recalledText.current === text ? null : activeMention(text, caret);
    setMention((prev) => (prev?.start === next?.start && prev?.query === next?.query ? prev : next));
  }, []);

  // ---- "/" command menu (the session's CLI commands; lib/slashCommands) ----
  const [slash, setSlash] = useState<{ query: string; end: number } | null>(null);
  const [commands, setCommands] = useState<SlashCommandInfo[] | null>(null);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const slashActive = slash !== null;

  useEffect(() => {
    if (!slashActive) return;
    let current = true;   // refetched each time the menu opens: the list follows the session process (commands_changed)
    setCommandsLoading(true);
    api.conversations.slashCommands(conversationId).then(
      (list) => {
        if (!current) return;
        setCommands(list);
        setCommandsLoading(false);
      },
      () => {
        if (!current) return;
        setCommands((c) => c ?? []);
        setCommandsLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [slashActive, conversationId]);

  // A Grok session's menu never offers a command MuxCode refuses there (main filters its list already; this is the client's own line).
  const slashResults = useMemo(
    () => (slash ? rankSlashCommands(provider === 'grok' ? grokSlashMenu(commands ?? []) : provider === 'copilot' ? copilotSlashMenu(commands ?? []) : provider === 'codex' ? codexSlashMenu(commands ?? []) : commands ?? [], slash.query) : []),
    [slash, commands, provider],
  );
  // Arrowing to an entry makes ↵ take it even when only its description matched (see onKeyDown).
  const [menuNavigated, setMenuNavigated] = useState(false);
  useEffect(() => {
    setHighlight(0);
    setMenuNavigated(false);
  }, [slash?.query]);

  // The draft the menu was dismissed on (esc): moving the caret doesn't bring it back, typing does.
  const slashDismissed = useRef<string | null>(null);
  // An Esc keydown is being handled. The first key after the textarea takes the focus also fires React's onSelect, AFTER onKeyDown and
  // in the same event: with the menus closed meanwhile (the focus had left, and the blur closes them), that onSelect reopened the "/"
  // menu on a "/" draft — Esc, of all keys, opened it. Esc never opens a menu.
  const escaping = useRef(false);
  const updateSlash = useCallback((text: string, caret: number, o: { typed?: boolean } = {}) => {
    if (o.typed) slashDismissed.current = null;
    const next = slashDismissed.current === text || recalledText.current === text ? null : activeSlash(text, caret);
    setSlash((prev) => (prev?.query === next?.query && prev?.end === next?.end ? prev : next));
  }, []);

  const pickCommand = (command: SlashCommandInfo) => {
    if (!slash) return;
    const head = `/${command.name} `;
    setDraft(conversationId, head + draft.slice(slash.end).replace(/^\s+/, ''));
    setSlash(null);
    const el = textareaRef.current;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(head.length, head.length);
    });
  };

  const addAttachment = (a: ComposerAttachment) => {
    setAttachments((list) => (list.some((x) => x.path === a.path) ? list : [...list, a]));
  };

  const pickResult = (entry: FileEntry) => {
    if (!mention) return;
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? draft.length;
    const next = draft.slice(0, mention.start) + draft.slice(caret);
    setDraft(conversationId, next);
    // A provider with no images: an image is judged by its extension, as main judges a mention, and refused here.
    if (imagesOff && isImagePath(entry.path)) {
      useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't attach ${entry.path.split('/').pop() || entry.path}`, detail: imagesOff });
    } else addAttachment({ path: entry.path, kind: 'file' });
    setMention(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(mention.start, mention.start);
    });
  };

  // A recalled message's caret goes where historyStep put it once the textarea shows the text (setting the value moves the caret to the end).
  const pendingCaret = useRef<{ text: string; pos: number } | null>(null);
  useLayoutEffect(() => {
    const el = textareaRef.current;
    const pending = pendingCaret.current;
    if (!el || !pending || el.value !== pending.text) return;
    pendingCaret.current = null;
    el.setSelectionRange(pending.pos, pending.pos);
  });

  // ---- autosize ----
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_PX)}px`;
  }, [draft]);

  const canSend = !disabled && !sending && (draft.trim() !== '' || attachments.length > 0);

  /** A message went out (or ran as a MuxCode command): into the history, newest first, and browsing starts over. */
  const recordPrompt = (text: string, sent: ComposerAttachment[]) => {
    setBrowse(NOT_BROWSING);
    recalledText.current = null;
    const entry = { text: text.trim(), ...(sent.length ? { attachments: sent } : {}) };
    setHistoryEntries((list) => {
      const newest = list[0];
      const repeat = newest?.conversationId === conversationId && sameDraft(snapshotOf(newest), { text: entry.text, attachments: sent });
      return repeat ? list : [{ ...entry, projectId: newest?.projectId ?? '', conversationId, at: Date.now() }, ...list];
    });
    api.prompts.record(conversationId, entry).then(refreshHistory, () => undefined);
  };

  const submit = async (opts?: SendOptions) => {
    if (!canSend) return;
    const typed = draft;
    const chips = attachments;
    // Grok: what it cannot take never leaves the composer, and the draft stays to be edited (main refuses both the same way).
    const refusal = provider === 'grok' ? grokSlashRefusal(draft) : provider === 'copilot' ? copilotMessageRefusal(draft) : provider === 'codex' ? codexMessageRefusal(draft) : undefined;
    if (refusal) {
      useAppStore.getState().pushNotice({ level: 'warn', message: refusal });
      return;
    }
    // A provider with no images: a chip or a typed @mention whose extension is an image's is refused before the send.
    if (imagesOff && (chips.some(isImageChip) || imageMentions(draft).length > 0)) {
      useAppStore.getState().pushNotice({ level: 'warn', message: `${imagesOff}. Remove the image to send this message.` });
      return;
    }
    // /model, /effort, /rename and /clear run through MuxCode's own controls; /exit is refused (lib/slashCommands).
    //
    // The chip guard is why the others are gated: "@src/app.ts /model opus" is a message, not a command. /clear is the exception,
    // because the rest of the line IS a message and the chips belong to it — gating it would send the whole thing to the CLI verbatim,
    // which clears the CLI's context while MuxCode's record does not follow: the exact drift §5.8d exists to prevent.
    const typedNative = nativeSlashAction(draft);
    const native = typedNative && (typedNative.kind === 'clear' || attachments.length === 0) ? typedNative : undefined;
    if (native) {
      if (native.kind === 'refuse') {
        useAppStore.getState().pushNotice({ level: 'warn', message: native.message });
        return;
      }
      // `/effort ultracode` on Grok: refused like any refused command, the draft kept and nothing recorded (DESIGN §6.22).
      if (native.kind === 'effort' && isUltracodeChoice(native.choice) && provider !== 'claude') {
        useAppStore.getState().pushNotice({ level: 'warn', message: featureUnavailableReason('ultracode', provider)! });
        return;
      }
      const store = useSessionStore.getState();
      if (native.kind === 'model') await store.setModel(conversationId, native.model);
      // The same pick the palette makes: "/effort low" sets the level and leaves ultracode as it is; "/effort ultracode" is xhigh with it on.
      else if (native.kind === 'effort') await store.setEffortChoice(conversationId, native.choice);
      else if (native.kind === 'clear') {
        // The rest of the line, with its chips folded in as @paths exactly as an ordinary send would: the clear costs the owner
        // nothing they had already written.
        const rest = native.message ? composePrompt(native.message, chips.map((a) => a.path)) : undefined;
        await store.clearContext(conversationId, rest ? { message: rest } : undefined);
        setAttachments([]);
      } else await store.rename(conversationId, native.title);
      setDraft(conversationId, '');
      setSlash(null);
      recordPrompt(typed, chips);
      return;
    }
    const text = composePrompt(draft, attachments.map((a) => a.path));
    const ok = await send(conversationId, text, opts);
    if (ok) {
      setDraft(conversationId, '');
      setAttachments([]);
      setMention(null);
      setSlash(null);   // clearing the draft programmatically fires no onChange
      recordPrompt(typed, chips);
    }
  };

  /** Shows a history step: the recalled text and chips, the caret at its start or end, the menus closed until it is edited. */
  const showHistory = (step: HistoryStep) => {
    setBrowse(step.browse);
    recalledText.current = step.show.text;
    pendingCaret.current = { text: step.show.text, pos: step.caret === 'end' ? step.show.text.length : 0 };
    setDraft(conversationId, step.show.text);
    setAttachments(step.show.attachments);
    setMention(null);
    setSlash(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // ⇧Tab cycles the permission mode while the composer has focus (like the Claude Code TUI). Plain Tab keeps its normal
    // behaviour (focus / file-mention pick), so we only intercept the shifted combo, and only when the composer is usable.
    if (e.key === 'Tab' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (disabled) return;
      e.preventDefault();
      modeChipRef.current?.cycle();
      return;
    }
    if (slash && !disabled && slashResults.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = slashResults.length;
        setHighlight((h) => (e.key === 'ArrowDown' ? (h + 1) % n : (h - 1 + n) % n));
        setMenuNavigated(true);
        return;
      }
      // Tab completes the highlighted entry. ↵ completes it when its name starts with what is typed (or it was arrowed to), and sends
      // otherwise: a fully typed name runs, and "/clear" must not turn into "/compact" because the latter's description mentions clearing.
      const command = slashResults[highlight];
      const enterCompletes = !!command && !namesCommand(command, slash.query) && (menuNavigated || startsCommand(command, slash.query));
      if (command && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && enterCompletes))) {
        e.preventDefault();
        pickCommand(command);
        return;
      }
    }
    const popoverOpen = !!mention && (results.length > 0 || searching);
    if (popoverOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = results.length || 1;
        setHighlight((h) => (e.key === 'ArrowDown' ? (h + 1) % n : (h - 1 + n) % n));
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && results[highlight]) {
        e.preventDefault();
        pickResult(results[highlight]!);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && searching) {
        e.preventDefault();   // the file list is still loading: ↵ must not send a half-typed mention
        return;
      }
    }
    if (e.key === 'Escape') {
      escaping.current = true;
      queueMicrotask(() => {
        escaping.current = false;
      });
      if (mention || slash) {
        e.preventDefault();
        if (slash) slashDismissed.current = draft;
        setMention(null);
        setSlash(null);
        return;
      }
      if (onEscape) {
        e.preventDefault();
        onEscape();
        return;
      }
      if (awaitingPermission) return;   // the permission prompt denies
      if (canStop) {
        e.preventDefault();
        void interrupt(conversationId);
      }
      return;
    }
    // ↑ / ↓ (and ⌃P / ⌃N, as in the CLI). With a menu open they moved its highlight above.
    const onlyCtrl = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const noModifiers = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const older = (e.key === 'ArrowUp' && noModifiers) || (onlyCtrl && e.key === 'p');
    const newer = (e.key === 'ArrowDown' && noModifiers) || (onlyCtrl && e.key === 'n');
    // ↑ on an empty composer takes the queued messages back for editing first (like the Claude Code TUI).
    if (older && draft === '' && attachments.length === 0 && queued?.length) {
      e.preventDefault();
      setBrowse(NOT_BROWSING);
      void editQueued();
      return;
    }
    // Then history: ↑ on the first row recalls the message sent before, ↓ on the last row the one after, and past the newest the draft.
    const menuShown = (slash && slashResults.length > 0) || (!!mention && (results.length > 0 || searching));
    if ((older || newer) && !disabled && !menuShown) {
      const el = e.currentTarget;
      const caret = el.selectionStart ?? 0;
      const collapsed = caret === (el.selectionEnd ?? caret);
      const edge = collapsed && (older ? caretOnFirstLine(draft, caret) && caretRowEdges(el).first : caretOnLastLine(draft, caret) && caretRowEdges(el).last);
      if (edge) {
        const step = historyStep(historyEntries, browse, { text: draft, attachments }, older ? 'older' : 'newer');
        if (step) {
          e.preventDefault();
          showHistory(step);
          return;
        }
        if (older && browse.index >= 0) {
          e.preventDefault();   // the oldest message: stay on it
          return;
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      if (draft.trim() === '' && attachments.length === 0) {
        if (!awaitingPermission) e.preventDefault();   // ↵ on an empty composer allows a waiting permission request
        return;
      }
      e.preventDefault();
      // While a turn runs ↵ queues the message (§5.8); ⌘↵ (and ⌃↵, the terminal's send now) sends it now. A slash command never goes
      // now (the CLI would not take it, TF 5.4): ⌘↵ on one queues like ↵.
      const now = (e.metaKey || e.ctrlKey) && !draft.trimStart().startsWith('/');
      void submit(now ? { interrupt: true } : undefined);
    }
  };

  /** Puts queued text back into the draft (after what is typed) and takes it out of the queue: one message, or all of them. */
  const editQueued = async (m?: QueuedMessage) => {
    const texts = await dequeue(conversationId, m?.id);
    if (!texts.length) return;
    const current = useSessionStore.getState().drafts[conversationId] ?? '';
    setDraft(conversationId, [current, ...texts].filter((t) => t.trim()).join('\n\n'));
    requestAnimationFrame(() => textareaRef.current?.focus());
  };
  const sendQueuedNow = async (m: QueuedMessage) => {
    const [text] = await dequeue(conversationId, m.id);
    if (text !== undefined) await send(conversationId, text, { interrupt: true });
  };

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(conversationId, e.target.value);
    updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
    updateSlash(e.target.value, e.target.selectionStart ?? e.target.value.length, { typed: true });
  };

  const onFiles = (e: ChangeEvent<HTMLInputElement>, kind: ComposerAttachment['kind']) => {
    for (const file of Array.from(e.target.files ?? [])) {
      const path = api.pathForFile(file) || file.name;
      const image = kind === 'image' || file.type.startsWith('image/');
      if ((image || isImagePath(file.name)) && imagesOff) {
        useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't attach ${file.name}`, detail: imagesOff });
        continue;
      }
      addAttachment({ path, kind: image ? 'image' : 'file' });
    }
    e.target.value = '';
    textareaRef.current?.focus();
  };

  // ---- files dropped or pasted in (DESIGN §4 Composer "Drag-to-upload"; useFileDrop, composerAttachments) ----
  // Every file becomes an attachment chip: a file from disk by its absolute path, one with no path on disk (a web-page image, a pasted
  // screenshot) by the path saveAttachment wrote it to. De-duped by addAttachment; a failure (too large, unreadable) is a notice.
  const mountedFor = useRef<string | null>(conversationId);
  useEffect(() => {
    mountedFor.current = conversationId;
    return () => {
      mountedFor.current = null;
    };
  }, [conversationId]);
  const attachFiles = async (files: File[]) => {
    if (disabled || files.length === 0) return;
    const id = conversationId;
    textareaRef.current?.focus();
    // A provider with no images refuses each one (a pasted screenshot too); the other files still attach.
    const accepted = imagesOff ? files.filter((f) => !f.type.startsWith('image/') && !isImagePath(f.name)) : files;
    if (imagesOff) {
      for (const f of files) {
        if (!accepted.includes(f)) useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't attach ${f.name || 'the pasted image'}`, detail: imagesOff });
      }
    }
    if (accepted.length === 0) return;
    const { added, failed } = await resolveAttachments(id, accepted);
    if (mountedFor.current !== id) return;   // another session by now: its chips are not this one's
    for (const a of added) addAttachment(a);
    for (const f of failed) useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't attach ${f.name}`, detail: f.message });
  };
  const attachRef = useRef(attachFiles);
  attachRef.current = attachFiles;

  // Inside a session's chat column the column is the drop zone (ChatSurface) and this composer registers with it; without one
  // (Mission Control's reply box) the card is its own zone, through the same hook. Never both.
  const surface = useContext(ChatSurfaceContext);
  const cardDrop = useFileDrop({ enabled: !surface && !disabled, onFiles: (files) => void attachRef.current(files) });
  useEffect(() => {
    if (!surface) return;
    return surface.register({
      disabled,
      attach: (files) => void attachRef.current(files),
      focusForTyping: () => {
        const el = textareaRef.current;
        if (!el || el.disabled) return false;
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);   // after the draft, nothing selected: the typed character is appended
        return document.activeElement === el;
      },
    });
  }, [surface, disabled]);

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    const files = pastedFiles(e.clipboardData);   // only a paste with no text: a copied screenshot
    if (files.length === 0) return;
    e.preventDefault();
    void attachFiles(files);
  };

  const insertAt = () => {
    const el = textareaRef.current;
    if (!el || disabled) return;
    const caret = el.selectionStart ?? draft.length;
    const needsSpace = caret > 0 && !/\s/.test(draft[caret - 1]!);
    const insert = `${needsSpace ? ' ' : ''}@`;
    const next = draft.slice(0, caret) + insert + draft.slice(caret);
    setDraft(conversationId, next);
    const pos = caret + insert.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
      updateMention(next, pos);
    });
  };

  const context = [repoName, branch].filter(Boolean).join(' · ');
  // "History 3/12" while a recalled message is shown unedited (the newest is 12/12), like the CLI's label.
  const shown = browse.index >= 0 ? historyEntries[browse.index] : undefined;
  const historyLabel = shown && sameDraft({ text: draft, attachments }, snapshotOf(shown))
    ? `History ${historyEntries.length - browse.index}/${historyEntries.length}`
    : undefined;
  const slashMenuOpen = !!slash && !disabled;
  const popoverOpen = slashMenuOpen || (!!mention && !disabled && (results.length > 0 || searching || mention.query !== ''));
  // While the popover fades out it keeps showing what it showed, rather than flipping to the other list's (empty) content.
  const popoverMode = useRef<'commands' | 'files'>('files');
  if (popoverOpen) popoverMode.current = slashMenuOpen ? 'commands' : 'files';
  const lastCommandMenu = useRef({ query: '', results: [] as SlashCommandInfo[], known: false });
  if (slashMenuOpen && slash) lastCommandMenu.current = { query: slash.query, results: slashResults, known: (commands?.length ?? 0) > 0 };

  return (
    <div className={layout === 'embedded' ? 'w-full shrink-0' : 'mx-auto w-full max-w-[832px] shrink-0 px-4 pt-2 pb-3.5'} data-testid="composer">
      {notice}
      <Popover
        open={popoverOpen}
        onOpenChange={(o) => {
          if (o) return;
          setMention(null);
          setSlash(null);
        }}
      >
        <PopoverAnchor asChild>
          <div
            className={cn(
              'relative flex flex-col gap-3 rounded-modal border border-border-strong bg-surface-2 pt-[11px] pr-3 pb-[9px] pl-3 transition-colors duration-150',
              // Light: the input card is white and lifted (surface-2 is a pressed fill there, which would sink it into the canvas).
              'light:bg-surface light:shadow-[0_1px_2px_rgb(20_20_18/0.04),0_6px_18px_-10px_rgb(20_20_18/0.14)]',
              'focus-within:border-[color-mix(in_srgb,var(--mux-primary)_45%,var(--mux-border-strong))]',
              disabled && 'opacity-80',
            )}
            onClick={(e) => {
              if (e.target === e.currentTarget) textareaRef.current?.focus();
            }}
            {...(surface ? {} : cardDrop.handlers)}
          >
            {cardDrop.active && <DropOverlay count={cardDrop.count} variant="card" />}
            {queued && queued.length > 0 && (
              <QueuedList
                messages={queued}
                canSendNow={!!running && !busy && !disabled}
                onSendNow={(m) => void sendQueuedNow(m)}
                onEdit={(m) => void editQueued(m)}
                onRemove={(m) => void dequeue(conversationId, m.id)}
              />
            )}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5" aria-label="Attached files">
                {attachments.map((a) => {
                  // An image chip the provider cannot send: marked, and the send says so.
                  const refused = isImageChip(a) ? imagesOff : undefined;
                  return (
                  <span
                    key={a.path}
                    className={cn(
                      'inline-flex h-[22px] max-w-[240px] min-w-0 items-center gap-[5px] rounded-chip border px-[7px] font-mono text-[10.5px]',
                      refused ? 'border-warning/40 bg-warning-soft text-warning-text' : 'border-border bg-surface text-text-2 light:bg-surface-2',
                    )}
                    title={refused ? `${a.path} — ${refused}` : a.path}
                    data-testid="composer-chip"
                    data-kind={a.kind}
                    data-unavailable={refused ? '' : undefined}
                  >
                    {a.kind === 'image' ? <ImageIcon size={11} aria-hidden className="shrink-0 text-text-3" /> : <FileCode size={11} aria-hidden className="shrink-0 text-text-3" />}
                    <span className="truncate">{attachmentLabel(a.path)}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${attachmentLabel(a.path)}`}
                      onClick={() => setAttachments((list) => list.filter((x) => x.path !== a.path))}
                      className="-mr-1 flex size-4 shrink-0 items-center justify-center rounded-[4px] text-text-3 hover:bg-surface-3 hover:text-text"
                    >
                      <X size={10} aria-hidden />
                    </button>
                  </span>
                  );
                })}
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={draft}
              rows={1}
              disabled={disabled}
              aria-label={`Message ${agent}`}
              data-permission-keys="composer"
              placeholder={disabledReason ?? (running ? `${agent} is working — ↵ queues a message, ⌘↵ sends now` : `Ask ${agent} to change something…`)}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onFocus={refreshHistory}   // messages sent from other sessions or windows meanwhile
              onSelect={(e) => {
                if (escaping.current) return;
                updateMention(e.currentTarget.value, e.currentTarget.selectionStart ?? 0);
                updateSlash(e.currentTarget.value, e.currentTarget.selectionStart ?? 0);
              }}
              onBlur={() => {
                // Close the file list / command menu once focus has really left (the @ button and a picked row hand focus straight back).
                setTimeout(() => {
                  if (document.activeElement === textareaRef.current) return;
                  setMention(null);
                  setSlash(null);
                }, 150);
              }}
              className="selectable block max-h-[220px] min-h-5 w-full resize-none bg-transparent text-[13.5px] leading-5 text-text outline-none placeholder:text-text-3 disabled:cursor-not-allowed"
            />
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <ToolbarIcon icon={Paperclip} label="Attach file" disabled={disabled} onClick={() => fileInputRef.current?.click()} />
                <ToolbarIcon icon={AtSign} label="Mention a file" disabled={disabled} onClick={insertAt} />
                <ToolbarIcon icon={ImageIcon} label="Attach image" disabled={disabled} unavailable={imagesOff} onClick={() => imageInputRef.current?.click()} />
                {context && (
                  <>
                    <span aria-hidden className="h-3 w-px shrink-0 bg-border" />
                    <span className="flex min-w-0 items-center gap-[5px]" title={context}>
                      <GitBranch size={11} aria-hidden className="shrink-0 text-text-4" />
                      <span className="truncate font-mono text-[10.5px] text-text-3">{context}</span>
                    </span>
                  </>
                )}
                {historyLabel && (
                  <span className="shrink-0 text-[10.5px] text-text-4 tabular" data-testid="history-position" aria-live="polite">
                    {historyLabel}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <ModeChip conversationId={conversationId} provider={provider} ref={modeChipRef} />
                {account && <UsagePopover conversationId={conversationId} account={account} />}
                {/* Stop sits LEFT of the send button, which never unmounts: a second click on Send / Queue (a double click, a turn that
                    started meanwhile) can never land on Stop. Stop stops this turn; background agents and workflows keep running (TF 5.8). */}
                {canStop && !busy && (
                  <Tooltip content="Stop this turn — background agents keep running" shortcut="esc">
                    <button
                      type="button"
                      aria-label="Stop"
                      onClick={() => void interrupt(conversationId)}
                      className="flex size-[26px] items-center justify-center rounded-control bg-surface-3 text-text transition-colors duration-150 hover:bg-surface-hover"
                    >
                      <Square size={10} fill="currentColor" aria-hidden />
                    </button>
                  </Tooltip>
                )}
                <Tooltip content={running && !busy ? 'Queue — sends when this turn ends (⌘↵ sends now)' : 'Send'} shortcut="↵">
                  <button
                    type="button"
                    aria-label={running && !busy ? 'Queue message' : 'Send'}
                    // Nothing to send (an empty draft, a send in flight): announced as unavailable but drawn at full strength (A SrMh4); a
                    // blocked session dims it.
                    disabled={disabled}
                    aria-disabled={!canSend || undefined}
                    onClick={() => void submit()}
                    className="flex size-[26px] items-center justify-center rounded-control bg-primary text-on-primary transition-colors duration-150 hover:bg-primary-hover disabled:opacity-40 aria-disabled:hover:bg-primary"
                    data-testid="composer-send"
                  >
                    {busy || sending ? <Spinner size={13} /> : <ArrowUp size={14} strokeWidth={2.4} aria-hidden />}
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="start"
          width="lg"
          sideOffset={6}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (textareaRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          className="p-1"
          data-testid={popoverMode.current === 'commands' ? 'slash-popover' : 'mention-popover'}
        >
          {popoverMode.current === 'commands' ? (
            <CommandMenu
              query={lastCommandMenu.current.query}
              results={lastCommandMenu.current.results}
              loading={commandsLoading}
              known={lastCommandMenu.current.known}
              highlight={highlight}
              onHighlight={setHighlight}
              onPick={pickCommand}
            />
          ) : (
          <>
          <div className="flex items-center gap-2 px-2 pt-1 pb-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase">
            <span className="flex-1">Files</span>
            {searching && <Spinner size={11} />}
          </div>
          {results.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-text-3">{searching ? 'Searching…' : `No files match “${mention?.query ?? ''}”`}</div>
          ) : (
            <ul role="listbox" aria-label="Files">
              {results.map((r, i) => {
                const dir = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '';
                return (
                  <li
                    key={r.path}
                    role="option"
                    aria-selected={i === highlight}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHighlight(i)}
                    onClick={() => pickResult(r)}
                    className={cn('flex h-8 min-w-0 cursor-default items-center gap-2.5 rounded-[7px] px-2', i === highlight && 'bg-surface-hover')}
                  >
                    <FileCode size={13} aria-hidden className="shrink-0 text-text-3" />
                    <span className="shrink-0 truncate text-[12.5px] font-medium text-text">{r.name}</span>
                    <span className="min-w-0 truncate font-mono text-[11px] text-text-3">{dir}</span>
                  </li>
                );
              })}
            </ul>
          )}
          </>
          )}
        </PopoverContent>
      </Popover>
      <input ref={fileInputRef} type="file" multiple hidden tabIndex={-1} onChange={(e) => onFiles(e, 'file')} />
      <input ref={imageInputRef} type="file" accept="image/*" multiple hidden tabIndex={-1} onChange={(e) => onFiles(e, 'image')} />
    </div>
  );
}

/**
 * The "/" menu (DESIGN §4 Composer): the session's CLI commands matching what is typed after "/" — the name in mono, its argument hint
 * dimmed, the description truncated. ↑↓ move, ↵ / Tab complete (↵ on a fully typed name sends), a click completes.
 */
function CommandMenu({ query, results, loading, known, highlight, onHighlight, onPick }: {
  query: string; results: SlashCommandInfo[]; loading: boolean; known: boolean; highlight: number; onHighlight(i: number): void;
  onPick(command: SlashCommandInfo): void;
}) {
  return (
    <>
      <div className="flex items-center gap-2 px-2 pt-1 pb-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase">
        <span className="flex-1">Commands</span>
        {loading && <Spinner size={11} />}
      </div>
      {results.length === 0 ? (
        <div className="px-2 py-2 text-[12px] text-text-3">
          {loading && !known ? 'Loading commands…' : known ? `No commands match “/${query}”` : 'Commands appear once the session has started'}
        </div>
      ) : (
        <ul role="listbox" aria-label="Commands" className="max-h-[300px] overflow-y-auto">
          {results.map((c, i) => (
            <li
              key={c.name}
              ref={i === highlight ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
              role="option"
              aria-selected={i === highlight}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHighlight(i)}
              onClick={() => onPick(c)}
              className={cn('flex h-8 min-w-0 cursor-default items-center gap-2.5 rounded-[7px] px-2', i === highlight && 'bg-surface-hover')}
            >
              <span className="shrink-0 font-mono text-[12.5px] font-medium text-text">/{c.name}</span>
              {c.argumentHint && <span className="max-w-[160px] shrink-0 truncate font-mono text-[11px] text-text-4">{c.argumentHint}</span>}
              {c.description && <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-3">{c.description}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * §5.8 message queue (DESIGN §4 Composer): one row per message waiting for the running turn, oldest first — "Next" for one an older CLI's
 * send now is sending ahead of the rest — with Send now (only while a turn runs, and never for a slash command, which the CLI does not
 * take now, TF 5.4), Edit (back into the draft) and Remove.
 */
function QueuedList({ messages, canSendNow, onSendNow, onEdit, onRemove }: {
  messages: QueuedMessage[]; canSendNow: boolean; onSendNow(m: QueuedMessage): void; onEdit(m: QueuedMessage): void; onRemove(m: QueuedMessage): void;
}) {
  return (
    <ul aria-label="Queued messages" className="flex flex-col gap-1" data-testid="queued-messages">
      {messages.map((m) => (
        <li
          key={m.id}
          className="flex h-[26px] min-w-0 items-center gap-2 rounded-[7px] border border-dashed border-border-strong bg-surface pr-1 pl-2 light:bg-surface-2"
          data-testid="queued-message"
        >
          {m.interrupt ? <CornerDownLeft size={11} aria-hidden className="shrink-0 text-primary" /> : <Clock3 size={11} aria-hidden className="shrink-0 text-text-3" />}
          <span className="shrink-0 text-[10.5px] font-medium text-text-3">{m.interrupt ? 'Next' : 'Queued'}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-text-2" title={m.text}>{m.text}</span>
          {canSendNow && !m.interrupt && !m.text.trimStart().startsWith('/') && <QueuedAction icon={CornerDownLeft} label="Send now" onClick={() => onSendNow(m)} />}
          <QueuedAction icon={Pencil} label="Edit queued message" onClick={() => onEdit(m)} />
          <QueuedAction icon={X} label="Remove from queue" onClick={() => onRemove(m)} />
        </li>
      ))}
    </ul>
  );
}

function QueuedAction({ icon: Icon, label, onClick }: { icon: typeof Paperclip; label: string; onClick(): void }) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-3 transition-colors duration-150 hover:bg-surface-3 hover:text-text"
      >
        <Icon size={11} strokeWidth={2.2} aria-hidden />
      </button>
    </Tooltip>
  );
}

/**
 * A footer icon button. `unavailable` (the provider lacks the control) keeps it hoverable — aria-disabled rather than
 * disabled, so its tooltip can give the reason — and dimmed, and a click does nothing.
 */
function ToolbarIcon({ icon: Icon, label, onClick, disabled, unavailable }: {
  icon: typeof Paperclip; label: string; onClick(): void; disabled?: boolean; unavailable?: string;
}) {
  return (
    <Tooltip content={unavailable ? `${label} — ${unavailable}` : label}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        aria-disabled={unavailable ? true : undefined}
        aria-description={unavailable}
        data-unavailable={unavailable ? '' : undefined}
        onClick={unavailable ? undefined : onClick}
        className="-m-1 flex size-[22px] shrink-0 items-center justify-center rounded-[6px] text-text-3 transition-colors duration-150 hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-40 aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3"
      >
        <Icon size={14} strokeWidth={2} aria-hidden />
      </button>
    </Tooltip>
  );
}
