import { Pencil, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import type { Account, Conversation, InheritedPermissionMode, LiveSessionState } from '@shared/models';
import { inheritedModeSentence, modeLabel } from '@shared/permissionModes';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { useElementWidth } from '../../lib/elementWidth';
import { formatTokens } from '../../lib/format';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useBackgroundTasks } from '../../state/backgroundStore';
import { countMessages, useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { AccountChip } from '../ui/Account';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { runningPillSummary, runningPillText } from './agents/agentsModel';
import { ModelEffortPicker } from './ModelEffortPicker';
import { PermissionModeBadge } from './PermissionModeBadge';
import { Skeleton } from '../ui/Surfaces';

export interface SessionHeaderProps {
  conversationId: string;
  conversation?: Conversation;
  items: ChatItem[];
  /** History not loaded yet: its messages count too. */
  earlier?: EarlierHistory;
  live?: LiveSessionState;
  account?: Account;
  /** The transcript is still loading: no message count yet ("0 messages" would read as lost history). */
  loading?: boolean;
  /**
   * The agent the session runs on (SessionView's currentProviderOf). A Grok session's header drops what is Claude's alone (DESIGN §6.22):
   * "Saved locally" (Grok's own uploads are not known, TF 10.11 q11) and the running-agents pill (its background work is not shown), and
   * shows the inherited-mode warning when main reports one. Default Claude.
   */
  provider?: AgentProvider;
}

/**
 * Below this header width (a session window near its 560 px minimum, DESIGN §6.20) the running-agents pill steps aside — the Agents tab
 * counts them too — so the title keeps room to be read.
 */
export const SESSION_HEADER_NARROW_WIDTH = 640;

/** Header 52 (DESIGN §5, §6.1; A SrMh4): title (rename in place) + meta · model pill · Session account chip (⌘⇧A). */
export function SessionHeader({ conversationId, conversation, items, earlier, live, account, loading, provider = 'claude' }: SessionHeaderProps) {
  const openSwitcher = useUiStore((s) => s.openSwitcher);
  const messages = countMessages(items, earlier);
  const context = live?.contextTokens;
  const [ref, width] = useElementWidth<HTMLElement>();
  const narrow = width > 0 && width < SESSION_HEADER_NARROW_WIDTH;
  const caps = PROVIDER_CAPS[provider];
  const inherited = provider === 'grok' ? live?.inheritedPermissionMode : undefined;

  return (
    <header ref={ref} className="flex h-[52px] shrink-0 items-center gap-3 border-b border-border px-4" data-testid="session-header" data-narrow={narrow || undefined}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {conversation ? <EditableTitle conversationId={conversationId} title={conversation.title} /> : <Skeleton height={14} width={220} />}
        {/* It clips: squeezed by the chips, the meta line never runs under them. */}
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[11px] leading-[14px] whitespace-nowrap text-text-3" data-testid="session-header-meta">
          {loading ? (
            <span className="inline-flex items-center" aria-label="Loading messages" data-testid="session-header-messages-loading">
              <Skeleton height={10} width={64} />
            </span>
          ) : (
            <span>{messages === 1 ? '1 message' : `${messages} messages`}</span>
          )}
          {context !== undefined && (
            <>
              <span aria-hidden className="text-text-4">·</span>
              <span>{formatTokens(context)} context</span>
            </>
          )}
          {provider === 'claude' && (
            <>
              <span aria-hidden className="text-text-4">·</span>
              <span className="truncate">Saved locally</span>
            </>
          )}
        </div>
      </div>

      <PermissionModeBadge mode={live?.permissionMode ?? conversation?.permissionMode} provider={provider} pending={live?.permissionModePending} />
      {inherited && <InheritedModeChip inherited={inherited} iconOnly={narrow} />}

      {!narrow && caps.backgroundAgents && <AgentsPill conversationId={conversationId} />}

      {/* Model & effort (the model list and effort levels come from the session account's CLI initialize response, or Grok's session). */}
      <ModelEffortPicker conversationId={conversationId} conversation={conversation} live={live} account={account} provider={provider} />

      <AccountChip
        variant="session"
        account={account}
        shortcut={shortcutGlyph('switcher')}
        placeholder="No account"
        onClick={() => openSwitcher({ conversationId })}
        title="Switch account for this session"
      />
    </header>
  );
}

/**
 * The inherited-mode warning (DESIGN §6.22; grok design R1, TF 10.12): Claude settings' `permissions.defaultMode` applies to a Grok session
 * over ACP whatever MuxCode sends, so the header says Grok follows it too — `warning` tint, the mode's name, the whole sentence as its
 * tooltip and accessible name. Icon-only on a narrow header.
 */
export function InheritedModeChip({ inherited, iconOnly }: { inherited: InheritedPermissionMode; iconOnly?: boolean }) {
  const text = inheritedModeSentence(inherited);
  return (
    <span
      role="note"
      aria-label={text}
      title={text}
      data-testid="inherited-mode-chip"
      data-mode={inherited.mode}
      className={cn(
        'inline-flex h-[18px] max-w-[220px] shrink-0 items-center gap-1 rounded-chip border border-warning/30 bg-warning-soft text-[10.5px] font-semibold whitespace-nowrap text-warning-text',
        iconOnly ? 'size-[18px] justify-center px-0' : 'px-1.5',
      )}
    >
      <TriangleAlert size={10} strokeWidth={2.2} aria-hidden className="shrink-0 text-warning" />
      {!iconOnly && <span className="truncate">Also follows {inherited.source === 'project' ? '.claude' : '~/.claude'}: {modeLabel(inherited.mode)}</span>}
    </span>
  );
}

/**
 * Compact background-work pill (contract C): spinner + "N agents · M workflows", shown whenever any non-ambient background task
 * is running — even when the main turn is idle. Clicking it opens the Agents tab (⌘6).
 */
function AgentsPill({ conversationId }: { conversationId: string }) {
  const tasks = useBackgroundTasks(conversationId);
  const navigate = useUiStore((s) => s.navigate);
  const summary = useMemo(() => runningPillSummary(tasks), [tasks]);
  if (summary.total === 0) return null;
  const text = runningPillText(summary);
  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'session', conversationId, tab: 'agents' })}
      title="View background work"
      data-testid="agents-pill"
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-[11.5px] font-medium text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface-3 hover:text-text"
    >
      {/* DESIGN §5: a small `primary` spinner, the colour of running agents everywhere (the Agents tab's List, Graph and Office). */}
      <Spinner size={12} className="text-primary" label={`${text} running`} />
      <span className="whitespace-nowrap">{text}</span>
    </button>
  );
}

/** Session title, renamable by double-click or the pencil (DESIGN §0 R1): Enter saves, Esc cancels, blur saves. */
export function EditableTitle({ conversationId, title }: { conversationId: string; title: string }) {
  const rename = useSessionStore((s) => s.rename);
  const renameRequest = useUiStore((s) => s.renameRequest);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    el?.focus();
    el?.select();
  }, [editing]);

  const start = () => {
    done.current = false;
    setValue(title);
    setEditing(true);
  };

  // Session › Rename… in the native menu (uiStore.requestRename).
  const handledRequest = useRef(renameRequest?.seq ?? 0);
  useEffect(() => {
    if (!renameRequest || renameRequest.seq === handledRequest.current) return;
    handledRequest.current = renameRequest.seq;
    if (renameRequest.conversationId === conversationId) start();
  }, [renameRequest, conversationId]);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    if (save && value.trim() && value.trim() !== title) void rename(conversationId, value);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={value}
        aria-label="Session title"
        maxLength={200}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        }}
        className="selectable -mx-1.5 -my-px h-[19px] min-w-0 rounded-[5px] border border-primary bg-surface-2 px-1.5 text-[13.5px] leading-[17px] font-semibold text-text outline-none"
      />
    );
  }
  return (
    <div className="group/title flex min-w-0 items-center gap-1">
      <h1
        className={cn('type-session-title min-w-0 truncate leading-[17px]')}
        title={`${title} — double-click to rename`}
        onDoubleClick={start}
        data-testid="session-title"
      >
        {title}
      </h1>
      <IconButton
        icon={Pencil}
        label="Rename session"
        size="xs"
        onClick={start}
        className="-my-1 opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100"
      />
    </div>
  );
}
