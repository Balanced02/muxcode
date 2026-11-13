// The composer: the phone's half of driving a session (DESIGN §4, ARCHITECTURE §5.8, docs/REMOTE.md §8 phase 5).
//
// Everything it does is a call on the desktop's own `MuxApi` — `conversations.send`, `interrupt`, `dequeue`, `slashCommands`,
// `files.search`, `prompts.history` / `record` — through the proxy the connection exposes. There is no phone-side wrapper and
// no second contract; what differs from the renderer's composer is the input device, and that is exactly what this file is.
//
// The four differences, each because a phone is not a keyboard:
//
//   - **↵ inserts a newline.** A phone's return key is a return key. Sending is the button, always, which also means a message
//     can never go out because the owner reached for a newline.
//   - **"Send now" is a visible control**, not ⌘↵: while a turn runs the send button queues, and a second button sends the message
//     into the running turn at once (it never stops background agents; nor does Stop, which stops the turn alone). The desktop's
//     modifier has no equivalent here. Stop sits next to Send and stays while a send is in flight, so nothing slides under a thumb.
//   - **The history is a sheet**, not ↑ (see `history.ts`).
//   - **"/" and "@" are buttons as well as characters.** Typing them still opens the lists — `activeSlash` and `activeMention`
//     are the desktop's own matchers — but a keyboard that hides its symbols behind a shift layer needs a tap route too. They
//     live one tap in, behind the canvas's "+", because the row this composer draws holds exactly three things across a 393 pt
//     phone: the "+", the field, and the send button. Nothing was removed — "+" opens the strip, and typing "@" or "/" still
//     opens the lists without it.
//
// The draft itself lives on the screen above, not here: the approval card's "Keep planning" sends it as deny feedback, and two
// components cannot own one string.

import ArrowUp from 'lucide-react-native/icons/arrow-up';
import AtSign from 'lucide-react-native/icons/at-sign';
import Clock3 from 'lucide-react-native/icons/clock-3';
import CornerDownLeft from 'lucide-react-native/icons/corner-down-left';
import Plus from 'lucide-react-native/icons/plus';
import FileCode from 'lucide-react-native/icons/file-code';
import Slash from 'lucide-react-native/icons/slash';
import Square from 'lucide-react-native/icons/square';
import X from 'lucide-react-native/icons/x';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import type { MuxHandlers } from '@protocol/channels';
import { basename, composePrompt } from '@shared/mentions';
import { rankSlashCommands, type NativeSlash } from '@shared/slashCommands';
import { PROVIDER_CAPS, codexSlashMenu, copilotSlashMenu, grokSlashMenu, type AgentProvider } from '@shared/providers';
import type { FileEntry, LiveSessionState, PromptAttachment, PromptHistoryEntry, QueuedMessage, SlashCommandInfo } from '@shared/models';
import type { SendOptions } from '@shared/ipc';

import { Text } from '../components';
import { CapabilityNote } from '../components/sheets/OptionRow';
import type { SessionControls } from '../session/controls';
import { useTheme } from '../theme';
import { HistorySheet } from './HistorySheet';
import { historyDraft, historyRows, recordedPrompt, type HistoryRow } from './history';
import {
  activeMention, activeSlash, addAttachment, attachRefusal, completeCommand, insertMentionTrigger,
  phoneSlashAction, pickMention, removeAttachment, sendRefusal,
} from './parsing';
import { QueuedMessages } from './QueuedMessages';
import {
  canInterrupt, canSend, composerPlaceholder, canSendQueuedNow,
  isRunning, queueLine, sendAction, sendBlocker, takeBackDraft, turnControls, type ComposerConditions,
} from './queue';
import { CommandSuggestions, FileSuggestions } from './Suggestions';

/** The desktop's own page size for the "@" list. Eight rows is already more than a phone shows without scrolling. */
const SEARCH_LIMIT = 8;
/** Long enough that typing a path does not fire a search per character; short enough that a pause feels answered. */
const SEARCH_DEBOUNCE_MS = 120;
/** The input stops growing here and scrolls, so the transcript never disappears behind the composer. */
const MAX_INPUT_HEIGHT = 160;

/** A slash command MuxCode runs itself, minus the refusals — those are a notice, not an action. */
export type NativeCommand = Exclude<NativeSlash, { kind: 'refuse' }>;

/** One frozen empty array, so a session with nothing queued hands the memoised list the same props every render. */
const NO_QUEUE: readonly QueuedMessage[] = Object.freeze([]);

export interface ComposerProps {
  conversationId: string;
  cwd: string;
  live?: LiveSessionState;
  connected: boolean;
  /** `Conversation.archived`: the session is read-only until it is restored, so the composer says so rather than sending (REMOTE.md §3.3). */
  archived?: boolean;
  controls: SessionControls;
  api: MuxHandlers | null;
  draft: string;
  onDraftChange(text: string): void;
  /** A permission card is on screen; the placeholder says so rather than the composer pretending to be the answer. */
  awaitingPermission?: boolean;
  /** Something the owner must read: a refusal from the Mac, a slash command MuxCode will not run. */
  onNotice(message: string): void;
  /** `/model`, `/effort` and `/rename` go through MuxCode's own controls, which the screen owns. */
  onNativeCommand(action: NativeCommand): Promise<void>;
  now: number;
  /**
   * The agent the session runs on (ARCHITECTURE §2e): its name in the copy, and on Grok the commands MuxCode refuses there are left out of
   * "/" and refused typed, with the Mac's sentence (grokMessageRefusal). Images attach as on Claude. Default Claude.
   */
  provider?: AgentProvider;
  /**
   * The side padding inside the composer's full-width footer: the card gutter on a phone, and on a wide pane whatever lines the
   * field up with the transcript's readable column (src/layout `readableGutter`). The footer's fill and hairline still run edge to edge.
   */
  gutter?: number;
}

export function Composer({
  conversationId, cwd, live, connected, archived, controls, api, draft, onDraftChange, awaitingPermission, onNotice,
  onNativeCommand, now, provider = 'claude', gutter,
}: ComposerProps) {
  const agent = PROVIDER_CAPS[provider].name;
  const theme = useTheme();
  const inputRef = useRef<TextInput>(null);
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const [caret, setCaret] = useState(0);
  /** Set for exactly one render after a programmatic edit; RN moves the caret to the end otherwise. */
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [inputHeight, setInputHeight] = useState(0);
  /** The canvas's "+": the three tool buttons are one tap in rather than gone. */
  const [toolsOpen, setToolsOpen] = useState(false);

  const queued = live?.queuedMessages ?? NO_QUEUE;
  const conditions: ComposerConditions = {
    connected,
    ...(archived ? { archived } : {}),
    ...(live?.phase ? { phase: live.phase } : {}),
    ...(awaitingPermission ? { awaitingPermission } : {}),
    busy,
    draft,
    attachments,
    queued,
    agent,
  };
  const blocked = sendBlocker(conditions) ?? (controls.send.enabled ? undefined : controls.send.reason);

  // ---- the two menus ----------------------------------------------------------------------------------------------------
  const mention = useMemo(() => (controls.mentions.enabled ? activeMention(draft, caret) : null), [draft, caret, controls.mentions.enabled]);
  const slash = useMemo(() => (controls.slashCommands.enabled ? activeSlash(draft, caret) : null), [draft, caret, controls.slashCommands.enabled]);

  const [results, setResults] = useState<FileEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);
  const query = mention?.query ?? null;

  useEffect(() => {
    if (query === null || !api || !cwd) {
      searchSeq.current += 1;                                  // an answer still in flight belongs to a mention that is gone
      setResults([]);
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      const request = query
        ? api.files.search(cwd, query, SEARCH_LIMIT)
        : api.files.list(cwd, '').then((entries) => entries.filter((e) => e.type === 'file').slice(0, SEARCH_LIMIT));
      request.then(
        (found) => {
          if (seq !== searchSeq.current) return;
          setResults(found);
          setSearching(false);
        },
        () => {
          if (seq !== searchSeq.current) return;
          setResults([]);
          setSearching(false);
        },
      );
    }, query ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [query, api, cwd]);

  const [commands, setCommands] = useState<SlashCommandInfo[] | null>(null);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const slashOpen = slash !== null;

  useEffect(() => {
    if (!slashOpen || !api) return;
    // Refetched each time the menu opens: the list follows the session's process (`commands_changed`), and a session that has
    // just started has a different one from the account's probed fallback.
    let current = true;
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
  }, [slashOpen, api, conversationId]);

  // A Grok, Copilot or Codex session never offers a command MuxCode refuses there (the Mac filters what it sends; this is the phone's own line).
  const slashResults = useMemo(
    () => (slash ? rankSlashCommands(provider === 'grok' ? grokSlashMenu(commands ?? []) : provider === 'copilot' ? copilotSlashMenu(commands ?? []) : provider === 'codex' ? codexSlashMenu(commands ?? []) : commands ?? [], slash.query) : []),
    [slash, commands, provider],
  );

  // ---- editing ----------------------------------------------------------------------------------------------------------
  const applyEdit = useCallback(
    (edit: { text: string; caret: number }) => {
      onDraftChange(edit.text);
      setCaret(edit.caret);
      setSelection({ start: edit.caret, end: edit.caret });
      inputRef.current?.focus();
    },
    [onDraftChange],
  );

  const onChangeText = useCallback(
    (text: string) => {
      onDraftChange(text);
      setSelection(undefined);
      // `onSelectionChange` follows a text change, but not in the same commit, and the "/" and "@" menus are derived from the
      // draft *and* the caret. Typing at the end — which is nearly all typing — would otherwise match one render behind.
      setCaret((c) => (c >= draft.length ? text.length : c));
    },
    [onDraftChange, draft.length],
  );

  // ---- prompt history ---------------------------------------------------------------------------------------------------
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<readonly PromptHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | undefined>(undefined);

  const openHistory = useCallback(() => {
    setHistoryOpen(true);
    if (!api) return;
    setHistoryLoading(true);
    setHistoryError(undefined);
    api.prompts.history(conversationId).then(
      (list) => {
        setHistory(list);
        setHistoryLoading(false);
      },
      (e: unknown) => {
        setHistoryError(messageOf(e));
        setHistoryLoading(false);
      },
    );
  }, [api, conversationId]);

  const rows = useMemo(() => historyRows(history, conversationId), [history, conversationId]);
  const pickHistory = useCallback(
    (row: HistoryRow) => {
      const restored = historyDraft(row);
      setHistoryOpen(false);
      setAttachments(restored.attachments);
      applyEdit({ text: restored.text, caret: restored.text.length });
    },
    [applyEdit],
  );

  // ---- sending ----------------------------------------------------------------------------------------------------------
  const record = useCallback(
    (text: string, sent: readonly PromptAttachment[]) => {
      // Best effort: a history entry that was not recorded is worth strictly less than the message that did go out, so a
      // failure here is swallowed rather than shown.
      api?.prompts.record(conversationId, recordedPrompt(text, sent)).catch(() => undefined);
    },
    [api, conversationId],
  );

  const submit = useCallback(
    async (opts?: SendOptions) => {
      if (!api || !canSend(conditions)) return;
      const typed = draft;
      const chips = attachments;
      // A command MuxCode refuses on Grok, or an image mention, is refused here, before the round trip, and the draft stays (the Mac
      // refuses both the same way).
      const refused = sendRefusal(provider, typed, chips);
      if (refused) {
        onNotice(refused);
        return;
      }
      // MuxCode runs /model, /effort, /rename and /clear itself, so its record of the session agrees with the CLI's; /exit is
      // refused with the phone's own wording (composer/parsing.ts).
      //
      // The chip guard is why the others are gated: "@src/app.ts /model opus" is a message, not a command. /clear is the exception —
      // the rest of the line IS a message and the chips belong to it (§5.8d).
      const typedNative = phoneSlashAction(typed);
      const native = typedNative && (typedNative.kind === 'clear' || chips.length === 0) ? typedNative : undefined;
      setBusy(true);
      try {
        if (native) {
          if (native.kind === 'refuse') {
            onNotice(native.message);
            return;
          }
          // The chips fold into the rest of the line as @paths, exactly as an ordinary send would.
          const action = native.kind === 'clear' && native.message
            ? { kind: 'clear' as const, message: composePrompt(native.message, chips.map((a) => a.path)) }
            : native;
          await onNativeCommand(action);
          onDraftChange('');
          if (native.kind === 'clear') setAttachments([]);
          record(typed, native.kind === 'clear' ? chips : []);
          return;
        }
        await api.conversations.send(conversationId, composePrompt(typed, chips.map((a) => a.path)), opts);
        onDraftChange('');
        setAttachments([]);
        record(typed, chips);
      } catch (e) {
        // The draft is deliberately left alone: a send that failed must not also lose what was typed.
        onNotice(messageOf(e));
      } finally {
        setBusy(false);
      }
    },
    [api, conditions, draft, attachments, conversationId, onNativeCommand, onDraftChange, onNotice, record, provider],
  );

  const interrupt = useCallback(async () => {
    if (!api) return;
    setBusy(true);
    try {
      await api.conversations.interrupt(conversationId);
    } catch (e) {
      onNotice(messageOf(e));
    } finally {
      setBusy(false);
    }
  }, [api, conversationId, onNotice]);

  // ---- the queue --------------------------------------------------------------------------------------------------------
  const dequeue = useCallback(
    async (messageId?: string): Promise<string[]> => {
      if (!api) return [];
      try {
        return await api.conversations.dequeue(conversationId, messageId);
      } catch (e) {
        onNotice(messageOf(e));
        return [];
      }
    },
    [api, conversationId, onNotice],
  );

  const editQueued = useCallback(
    async (m: QueuedMessage) => {
      const texts = await dequeue(m.id);
      if (texts.length === 0) return;
      const next = takeBackDraft(draft, texts);
      applyEdit({ text: next, caret: next.length });
    },
    [dequeue, draft, applyEdit],
  );

  const sendQueuedNow = useCallback(
    async (m: QueuedMessage) => {
      const [text] = await dequeue(m.id);
      if (text === undefined || !api) return;
      try {
        await api.conversations.send(conversationId, text, { interrupt: true });
      } catch (e) {
        onNotice(messageOf(e));
      }
    },
    [dequeue, api, conversationId, onNotice],
  );

  // ---- render -----------------------------------------------------------------------------------------------------------
  const slashButtonUsable = controls.slashCommands.enabled && (draft === '' || draft.startsWith('/'));
  const action = sendAction(conditions);
  const sendable = canSend(conditions);
  const running = isRunning(conditions);
  const queueNote = queueLine(queued);

  return (
    <View style={[styles.wrap, { backgroundColor: theme.colours.elevatedFooter, borderTopColor: theme.colours.borderSoft, paddingHorizontal: gutter ?? theme.layout.cardGutter }]}>
      {slash && slashOpen ? (
        <CommandSuggestions
          query={slash.query}
          results={slashResults}
          loading={commandsLoading}
          known={(commands?.length ?? 0) > 0}
          onPick={(c) => applyEdit(completeCommand(draft, slash, c))}
        />
      ) : mention ? (
        <FileSuggestions
          query={mention.query}
          results={results}
          searching={searching}
          onPick={(entry) => {
            const refusedAttach = attachRefusal(provider, entry.path);
            if (refusedAttach) onNotice(refusedAttach);
            else setAttachments((list) => addAttachment(list, { path: entry.path, kind: 'file' }));
            applyEdit(pickMention(draft, caret, mention));
          }}
        />
      ) : null}

      <QueuedMessages
        messages={queued}
        canSendNow={queued.some((m) => canSendQueuedNow(conditions, m))}
        onSendNow={(m) => void sendQueuedNow(m)}
        onEdit={(m) => void editQueued(m)}
        onRemove={(m) => void dequeue(m.id)}
      />

      {attachments.length > 0 ? (
        <View accessibilityLabel="Attached files" style={styles.chips}>
          {attachments.map((a) => (
            <View key={a.path} style={[styles.chip, { backgroundColor: theme.colours.surface2, borderColor: theme.colours.border, borderRadius: theme.radii.chip }]}>
              <FileCode size={11} color={theme.colours.text3} />
              <Text variant="mono" numberOfLines={1} style={styles.chipText}>
                {basename(a.path)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${basename(a.path)}`}
                hitSlop={10}
                onPress={() => setAttachments((list) => removeAttachment(list, a.path))}
              >
                <X size={11} color={theme.colours.text3} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {/* The Mac's own refusal, when the composer is off for a reason a capability or the policy decided. A blocked composer
          from being offline says so in the placeholder instead: it is temporary and needs no instruction. */}
      {!controls.send.enabled && controls.send.reason && connected ? <CapabilityNote reason={controls.send.reason} /> : null}

      {/* What the composer is about to do, said before the row rather than inside it: a queue that is filling and, while a turn
          runs, the one sentence that explains why Send says "queue". The canvas draws neither, because it draws an idle
          session; both are load-bearing and neither may be inferred from a button. */}
      {queueNote || running ? (
        <View style={styles.notes}>
          {queueNote ? (
            <Text variant="meta" numberOfLines={1}>
              {queueNote}
            </Text>
          ) : null}
          {running ? (
            <Text variant="meta" tone="text4">
              {`${agent} is working. Send queues your message; the return arrow sends it now. Stop stops this turn; background agents keep running.`}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* The "+" strip. Disclosed, never removed: each button keeps its own label, its own disabled reason and its own route
          into the draft (composer/parsing.ts). */}
      {toolsOpen ? (
        <View style={styles.tools}>
          <ToolButton
            label="Mention a file"
            disabled={!controls.mentions.enabled || blocked !== undefined}
            onPress={() => applyEdit(insertMentionTrigger(draft, caret))}
          >
            <AtSign size={17} color={theme.colours.text2} />
          </ToolButton>
          <ToolButton
            label="Slash commands"
            // A command is only a command at the start of a message (`activeSlash`), so the button is offered only where one
            // could go. Prefixing "/" to a half-written sentence would produce a draft that is neither.
            disabled={!slashButtonUsable || blocked !== undefined}
            onPress={() => applyEdit({ text: draft.startsWith('/') ? draft : `/${draft}`, caret: 1 })}
          >
            <Slash size={17} color={theme.colours.text2} />
          </ToolButton>
          <ToolButton label="Recent messages" disabled={!controls.history.enabled} onPress={openHistory}>
            <Clock3 size={17} color={theme.colours.text2} />
          </ToolButton>
        </View>
      ) : null}

      <View style={styles.row}>
        <Round
          label={toolsOpen ? 'Hide the composer actions' : 'Composer actions'}
          expanded={toolsOpen}
          onPress={() => setToolsOpen((v) => !v)}
        >
          {/* The canvas's "+" is 12 points of arm at a 1.6 stroke, which in lucide's 24-unit box is a 20-point icon. */}
          {toolsOpen ? <X size={18} strokeWidth={1.9} color={theme.colours.text2} /> : <Plus size={20} strokeWidth={1.9} color={theme.colours.text2} />}
        </Round>

        <View
          style={[
            styles.field,
            { backgroundColor: theme.colours.surface, borderColor: theme.colours.border, borderRadius: FIELD_RADIUS },
          ]}
        >
          <TextInput
            ref={inputRef}
            value={draft}
            onChangeText={onChangeText}
            onSelectionChange={(e) => {
              setCaret(e.nativeEvent.selection.start);
              setSelection(undefined);
            }}
            {...(selection ? { selection } : {})}
            onContentSizeChange={(e) => setInputHeight(e.nativeEvent.contentSize.height)}
            multiline
            editable={blocked === undefined}
            accessibilityLabel={`Message ${agent}`}
            placeholder={composerPlaceholder(conditions)}
            placeholderTextColor={theme.colours.text4}
            style={[
              styles.input,
              {
                fontFamily: theme.type.paragraph.fontFamily,
                fontSize: theme.type.paragraph.fontSize,
                lineHeight: theme.type.paragraph.lineHeight,
                color: theme.colours.text,
                height: Math.min(Math.max(inputHeight, 20), MAX_INPUT_HEIGHT),
              },
            ]}
          />
        </View>

        {/* Send now left of Stop, Stop next to Send (turnControls): the one that comes and goes is never where Stop is. */}
        {turnControls(conditions).map((control) => control === 'sendNow' ? (
          <Round key="sendNow" label="Send this message now" onPress={() => void submit({ interrupt: true })}>
            <CornerDownLeft size={15} color={theme.colours.text} />
          </Round>
        ) : (
          <Round
            key="stop"
            label="Stop this turn"
            hint="Background agents keep running."
            disabled={!canInterrupt(conditions)}
            onPress={() => void interrupt()}
          >
            <Square size={11} color={theme.colours.text} fill={theme.colours.text} />
          </Round>
        ))}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action === 'queue' ? 'Queue this message' : 'Send'}
          accessibilityState={{ disabled: !sendable }}
          {...(blocked ? { accessibilityHint: blocked } : {})}
          disabled={!sendable}
          onPress={() => void submit()}
          hitSlop={6}
          style={({ pressed }) => [
            styles.send,
            {
              backgroundColor: pressed ? theme.colours.primaryHover : theme.colours.primary,
              // A disabled send keeps its shape and dims: a control that vanishes is a control the owner goes looking for.
              opacity: sendable ? 1 : 0.4,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={theme.colours.onPrimaryLabel} />
          ) : (
            // 9 points of white arrow at a 1.8 stroke: lucide's arrow fills 14 of its 24 units, so that is a 16-point icon.
            <ArrowUp size={16} strokeWidth={2.6} color={theme.colours.onPrimaryLabel} />
          )}
        </Pressable>
      </View>

      <HistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        rows={rows}
        loading={historyLoading}
        {...(historyError ? { error: historyError } : {})}
        now={now}
        onPick={pickHistory}
      />
    </View>
  );
}

/** One button in the "+" strip: square, quiet, and still 44 points to a thumb through `hitSlop`. */
function ToolButton({ label, onPress, disabled, children }: { label: string; onPress(): void; disabled?: boolean; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        styles.tool,
        {
          borderRadius: theme.radii.control,
          backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface,
          borderColor: theme.colours.borderSoft,
          opacity: disabled ? 0.4 : 1,
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

/**
 * A 32 pt circle on the composer's row — the canvas's "+" and its two turn controls. 32 is what the design draws; `hitSlop`
 * is what makes it the 44 points a thumb needs, which is the rule this app holds everywhere else too. A disabled one keeps its place
 * and dims, like Send.
 */
function Round({
  label, hint, onPress, expanded, disabled, children,
}: { label: string; hint?: string; onPress(): void; expanded?: boolean; disabled?: boolean; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(hint ? { accessibilityHint: hint } : {})}
      {...(expanded === undefined && disabled === undefined ? {} : { accessibilityState: { ...(expanded === undefined ? {} : { expanded }), ...(disabled === undefined ? {} : { disabled }) } })}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [
        styles.round,
        {
          backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface3,
          borderColor: theme.colours.borderStrong,
          opacity: disabled ? 0.4 : 1,
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Your Mac did not answer.';
}

const CIRCLE = 32;
/**
 * The field's own corner. The canvas draws 14 on a 40 pt field — softer than `radii.input` (9) and `radii.modal` (12), and not
 * the capsule a `radii.pill` would give once the draft runs to three lines. There is no 14 in the scale; this is the one place
 * that wants it.
 */
const FIELD_RADIUS = 14;

const styles = StyleSheet.create({
  wrap: { gap: 8, paddingTop: 10, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // The canvas's 40 pt field, which grows with the draft rather than scrolling a one-liner.
  field: { flex: 1, minWidth: 0, minHeight: 40, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 9, borderWidth: StyleSheet.hairlineWidth },
  // `textAlignVertical` is Android's; iOS needs the zero padding, or a multiline input sits one line low.
  input: { paddingTop: 0, paddingBottom: 0, textAlignVertical: 'top' },
  notes: { gap: 2 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tool: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  round: { width: CIRCLE, height: CIRCLE, borderRadius: CIRCLE / 2, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  send: { width: CIRCLE, height: CIRCLE, borderRadius: CIRCLE / 2, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 220, paddingHorizontal: 8, height: 26, borderWidth: StyleSheet.hairlineWidth },
  chipText: { flexShrink: 1 },
});
