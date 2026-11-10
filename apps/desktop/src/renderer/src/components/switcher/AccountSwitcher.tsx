// Account switcher modal ⌘⇧A (DESIGN §6.2; A HvNQ4). Mounted by App from uiStore.switcher.
// Search header with a context chip · "Apply to" This session / Project default / All new sessions · CONNECTED ACCOUNTS (AccountRow)
// · ACCOUNT ACTIONS · an info footer that follows the highlighted row and scope · ↑↓ ↵ esc.
// This session -> #/s/<id>/handoff/<accountId>; Project default -> projects.update(defaultAccountId); All new sessions -> accounts.setDefault.

import { CornerDownLeft, FolderOpen, Info, MessageSquare, PencilLine, Plug, Plus, Settings2, UserRound, type LucideProps } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Account } from '@shared/models';
import { ALIAS_RE, signInEndInfo } from '@shared/accounts';
import { api, errorMessage } from '../../lib/api';
import { accountFill, accountStroke, accountText } from '../../lib/accountColor';
import { cn } from '../../lib/cn';
import { findModelOption, modelAvailableOn, modelOptionName } from '../../lib/models';
import { formatRoute } from '../../lib/router';
import { showSessionWindow } from '../../lib/sessionWindows';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProject, useProjectsStore, useSummary } from '../../state/projectsStore';
import { bestSwitchTarget, nextSelectable, switcherRows, useSwitcherStore, type SwitchScope, type SwitcherRow } from '../../state/switcherStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { hostsHere } from '../../state/windowsStore';
import { AccountMonogram } from '../ui/Account';
import { SegmentedControl } from '../ui/Controls';
import { Dialog, DialogContextChip, DialogSearchHeader } from '../ui/Dialog';
import { Spinner } from '../ui/Spinner';
import { Skeleton } from '../ui/Surfaces';
import { UsageMini } from '../ui/UsageMini';
import { consumeKey, isOtherControl, keepInputFocus } from '../palette/listKeys';
import { accountInfo, actionInfo, scopeHint, type SwitcherActionId, type SwitcherInfo } from './switcherInfo';

export interface AccountSwitcherProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Session the switch applies to ("This session"); undefined outside a session (defaults only). */
  conversationId?: string;
}

/** Design mid-tones between the text tokens (HvNQ4: #A6A9AE action labels, #DCDDDE info title). */
const TEXT_MUTED = 'text-[color-mix(in_srgb,var(--mux-text)_17%,var(--mux-text-2))]';

type Item =
  | { kind: 'account'; row: SwitcherRow }
  | { kind: 'action'; id: SwitcherActionId; icon: ComponentType<LucideProps>; label: string };

const SCOPE_OPTIONS: { value: SwitchScope; label: string }[] = [
  { value: 'session', label: 'This session' },
  { value: 'project', label: 'Project default' },
  { value: 'global', label: 'All new sessions' },
];

export function AccountSwitcher({ open, onOpenChange, conversationId }: AccountSwitcherProps) {
  const summary = useSummary(conversationId);
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const projectId = summary?.conversation.projectId ?? selectedProjectId;
  const project = useProject(projectId);
  const sessionsInProject = useProjectsStore((s) => (projectId ? s.summaries.filter((x) => x.conversation.projectId === projectId).length : 0));
  const totalSessions = useProjectsStore((s) => s.summaries.length);
  const accounts = useAccountsStore((s) => s.accounts);
  const accountsStatus = useAccountsStore((s) => s.status);
  const usage = useUsageStore((s) => s.states);
  const settings = useAppStore((s) => s.settings);
  const grokSessions = useAppStore((s) => s.appInfo?.grokBinary !== undefined);
  const grokSignIn = useAppStore((s) => !!s.appInfo?.grokBinary?.path);   // a grok found: a Grok sign-in can run (D16)
  const copilotSessions = useAppStore((s) => s.appInfo?.copilotBinary !== undefined);
  const copilotSignIn = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);   // a copilot found: a Copilot sign-in can run
  const codexSessions = useAppStore((s) => s.appInfo?.codexBinary !== undefined);
  const codexSignIn = useAppStore((s) => !!s.appInfo?.codexBinary?.path);   // a codex found: a Codex sign-in can run
  const pushNotice = useAppStore((s) => s.pushNotice);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const navigate = useUiStore((s) => s.navigate);

  const scope = useSwitcherStore((s) => s.scope);
  const query = useSwitcherStore((s) => s.query);
  const renamingAccountId = useSwitcherStore((s) => s.renamingAccountId);
  const { setScope, setQuery, startRename, cancelRename } = useSwitcherStore.getState();

  const hasSession = !!conversationId;
  // The session's model, named from its current account's CLI model list; rows whose account lacks it say so.
  const sessionModel = summary?.live?.model ?? summary?.conversation.model;
  const sessionAccount = accounts.find((a) => a.id === (summary?.live?.accountId ?? summary?.accountId));
  const sessionModelName = sessionModel ? modelOptionName(findModelOption(sessionAccount?.models, sessionModel) ?? { value: sessionModel }) : undefined;
  const sessionAccountId = summary?.live?.accountId ?? summary?.accountId;
  const currentAccountId = scope === 'session' ? sessionAccountId : scope === 'project' ? project?.defaultAccountId : settings?.defaultAccountId;

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const [active, setActive] = useState(0);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  /** Synchronous twin of busyAccountId: two ↵ in one tick must not save twice. */
  const busyRef = useRef(false);

  // Fresh state for every open; the palette may ask for the inline rename.
  useEffect(() => {
    if (!open) return;
    const s = useSwitcherStore.getState();
    s.reset({ hasSession, hasProject: !!projectId });
    if (s.consumeRenameRequest()) {
      const target = sessionAccountId ?? useAppStore.getState().settings?.defaultAccountId ?? useAccountsStore.getState().accounts[0]?.id;
      if (target) s.startRename(target);
    }
    setBusyAccountId(null);
    busyRef.current = false;
  }, [open]);   // only on open: the scope and session are read once

  const rows = useMemo(
    () => switcherRows({ accounts, usage, scope, currentAccountId, query, allowedAccountIds: project?.allowedAccountIds, grokSessions, copilotSessions, codexSessions }),
    [accounts, usage, scope, currentAccountId, query, project?.allowedAccountIds, grokSessions, copilotSessions, codexSessions],
  );

  const renameTarget: Account | undefined = accounts.find((a) => a.id === (renamingAccountId ?? sessionAccountId ?? currentAccountId)) ?? accounts[0];

  const items: Item[] = useMemo(() => {
    const actions: Item[] = [
      { kind: 'action', id: 'connect', icon: Plus, label: 'Connect another account…' },
      ...(grokSignIn ? [{ kind: 'action' as const, id: 'connectGrok' as const, icon: Plus, label: 'Connect a Grok account…' }] : []),
      ...(copilotSignIn ? [{ kind: 'action' as const, id: 'connectCopilot' as const, icon: Plus, label: 'Connect a Copilot account…' }] : []),
      ...(codexSignIn ? [{ kind: 'action' as const, id: 'connectCodex' as const, icon: Plus, label: 'Connect a Codex account…' }] : []),
      ...(renameTarget ? [{ kind: 'action' as const, id: 'rename' as const, icon: PencilLine, label: `Rename alias for ${renameTarget.alias}` }] : []),
      ...(project && scope !== 'project' ? [{ kind: 'action' as const, id: 'projectDefault' as const, icon: Settings2, label: 'Set default account for this project' }] : []),
    ];
    const q = query.trim().toLowerCase();
    const visibleActions = q ? actions.filter((a) => a.kind === 'action' && a.label.toLowerCase().includes(q)) : actions;
    return [...rows.map((row): Item => ({ kind: 'account', row })), ...visibleActions];
  }, [rows, renameTarget, project, scope, query, grokSignIn, copilotSignIn, codexSignIn]);

  const selectable = useMemo(() => items.map((i) => (i.kind === 'account' ? i.row.selectable : true)), [items]);

  // "This session": the account the palette suggests too (bestSwitchTarget), so ⌘K, ⌘⇧A and the banner's Switch account agree.
  const recommendedId = useMemo(
    () => (scope === 'session' && hasSession ? bestSwitchTarget({ accounts, usage, currentAccountId, allowedAccountIds: project?.allowedAccountIds, grokSessions, copilotSessions })?.id : undefined),
    [scope, hasSession, accounts, usage, currentAccountId, project?.allowedAccountIds, grokSessions, copilotSessions, codexSessions],
  );

  // Highlight the recommended account (with no query), else the first selectable row, whenever the list itself changes.
  const listKey = `${scope}|${query}|${recommendedId ?? ''}|${rows.map((r) => `${r.account.id}:${r.selectable}`).join(',')}`;
  useLayoutEffect(() => {
    const recommended = !query.trim() && recommendedId ? items.findIndex((i) => i.kind === 'account' && i.row.account.id === recommendedId) : -1;
    setActive(recommended >= 0 && selectable[recommended] ? recommended : Math.max(0, nextSelectable(selectable, 0, 1)));
  }, [listKey, open]);

  const activeItem = items[active];
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  // esc while renaming cancels the rename instead of closing the modal (Dialog onEscapeKeyDown: a prevented Esc is not dismissed).
  const onEscapeKeyDown = (e: KeyboardEvent) => {
    if (!renamingAccountId) return;
    e.preventDefault();
    useSwitcherStore.getState().cancelRename();
    inputRef.current?.focus();
  };

  const close = () => onOpenChange(false);

  async function pickAccount(row: SwitcherRow) {
    if (!open || !row.selectable || busyRef.current) return;
    const a = row.account;
    if (scope === 'session') {
      if (!conversationId) return;
      close();
      const handoff = { name: 'handoff' as const, conversationId, toAccountId: a.id };
      // A session out in its own window (a popped row's Switch account…, here or in Routines › Runs) hands off there: this window
      // would only show its card (DESIGN §6.20). Picking an account is an explicit act, so raising that window may switch desktop.
      if (!hostsHere(conversationId)) void showSessionWindow(conversationId, formatRoute(handoff));
      else navigate(handoff);
      return;
    }
    if (scope === 'project' && !project) return;
    busyRef.current = true;
    setBusyAccountId(a.id);
    if (scope === 'project' && project) {
      try {
        const updated = await api.projects.update(project.id, { defaultAccountId: a.id });
        const store = useProjectsStore.getState();
        store.applyProjects(store.projects.map((p) => (p.id === updated.id ? updated : p)));
        pushNotice({ level: 'success', message: `New sessions in ${updated.name} start on ${a.alias}` });
        close();
      } catch (err) {
        pushNotice({ level: 'error', message: "Couldn't set the project default", detail: errorMessage(err) });
      } finally {
        busyRef.current = false;
        setBusyAccountId(null);
      }
      return;
    }
    await useAccountsStore.getState().setDefault(a.id);
    busyRef.current = false;
    setBusyAccountId(null);
    if (useAppStore.getState().settings?.defaultAccountId === a.id) {
      pushNotice({ level: 'success', message: `New sessions start on ${a.alias}` });
      close();
    }
  }

  function runAction(id: SwitcherActionId) {
    if (id === 'connect') return openSignIn();
    if (id === 'connectGrok') return openSignIn({ provider: 'grok' });
    if (id === 'connectCopilot') return openSignIn({ provider: 'copilot' });
    if (id === 'connectCodex') return openSignIn({ provider: 'codex' });
    if (id === 'rename') {
      if (renameTarget) startRename(renameTarget.id);
      return;
    }
    setScope('project');
    inputRef.current?.focus();
  }

  function activate(index: number) {
    const item = items[index];
    if (!item) return;
    if (item.kind === 'account') void pickAccount(item.row);
    else runAction(item.id);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    // The list keys belong to the search input; a focused control (the "Apply to" segments, the rename field) keeps its own ↵ and arrows.
    if (!open || isOtherControl(e.target, inputRef.current)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      consumeKey(e);
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const next = nextSelectable(selectable, active + dir, dir);
      if (next >= 0) setActive(next);
    } else if (e.key === 'Home' || e.key === 'End') {
      if (query) return;   // caret movement inside the search text
      consumeKey(e);
      const next = e.key === 'Home' ? nextSelectable(selectable, 0, 1) : nextSelectable(selectable, items.length - 1, -1);
      if (next >= 0) setActive(next);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      consumeKey(e);
      if (selectable[active]) activate(active);
    }
  }

  const info: SwitcherInfo | undefined = renamingAccountId
    ? actionInfo('rename', { scope, projectName: project?.name, renameAlias: renameTarget?.alias })
    : activeItem
    ? activeItem.kind === 'account'
      ? accountInfo(activeItem.row, { scope, projectName: project?.name })
      : actionInfo(activeItem.id, { scope, projectName: project?.name, renameAlias: renameTarget?.alias })
    : undefined;

  const placeholder =
    scope === 'session' ? 'Search accounts for this session…' : scope === 'project' ? `Search accounts for ${project?.name ?? 'this project'}…` : 'Search accounts for new sessions…';
  const contextChip = hasSession && summary ? (
    <DialogContextChip icon={MessageSquare}>{summary.conversation.title}</DialogContextChip>
  ) : project ? (
    <DialogContextChip icon={FolderOpen}>{project.name}</DialogContextChip>
  ) : null;

  const accountItems = items.map((item, index) => ({ item, index })).filter((x) => x.item.kind === 'account');
  const actionItems = items.map((item, index) => ({ item, index })).filter((x) => x.item.kind === 'action');
  const optionId = (index: number) => `${listboxId}-opt-${index}`;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onEscapeKeyDown={onEscapeKeyDown}
      title="Account switcher"
      footerLabel="Account switcher"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        if (!useSwitcherStore.getState().renamingAccountId) inputRef.current?.focus();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown} onMouseDown={keepInputFocus}>
        <DialogSearchHeader
          ref={inputRef}
          icon={UserRound}
          placeholder={placeholder}
          aria-label="Search accounts"
          role="combobox"
          aria-expanded
          aria-controls={listboxId}
          aria-activedescendant={activeItem ? optionId(active) : undefined}
          aria-autocomplete="list"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          context={contextChip}
        />

        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border bg-elevated-footer px-4">
          <span className="text-[11.5px] text-text-3">Apply to</span>
          <SegmentedControl<SwitchScope>
            aria-label="Apply to"
            value={scope}
            onValueChange={(v) => {
              setScope(v);
              // Back to the search input, which drives the list (↑↓ ↵) for the new scope.
              inputRef.current?.focus();
            }}
            options={SCOPE_OPTIONS.map((o) => ({
              ...o,
              disabled: (o.value === 'session' && !hasSession) || (o.value === 'project' && !project),
            }))}
          />
          <span className="min-w-0 flex-1" />
          <span className="truncate text-[10.5px] text-text-4" data-testid="switcher-scope-hint">
            {scopeHint(scope, { sessionsInProject, projectName: project?.name, totalSessions })}
          </span>
        </div>

        <div ref={listRef} id={listboxId} role="listbox" aria-label="Accounts and actions" className="min-h-0 flex-1 overflow-y-auto pb-2">
          <SectionTitle>Connected accounts</SectionTitle>
          <div className="flex flex-col gap-0.5 px-2">
            {accountsStatus === 'loading' && accounts.length === 0 && (
              <div className="flex flex-col gap-2 px-2.5 py-2" aria-busy="true">
                <Skeleton height={36} rounded="md" />
                <Skeleton height={36} rounded="md" />
              </div>
            )}
            {accountsStatus === 'error' && accounts.length === 0 && (
              <p role="alert" className="px-2.5 py-3 text-[12px] text-error">
                Couldn't load accounts. {useAccountsStore.getState().error}
              </p>
            )}
            {accountsStatus !== 'loading' && accountsStatus !== 'error' && accountItems.length === 0 && (
              <p className="px-2.5 py-3 text-[12px] text-text-3">
                {accounts.length === 0 ? 'No accounts connected yet.' : `No accounts match "${query.trim()}".`}
              </p>
            )}
            {accountItems.map(({ item, index }) =>
              item.kind === 'account' ? (
                <AccountRow
                  key={item.row.account.id}
                  id={optionId(index)}
                  index={index}
                  row={item.row}
                  scope={scope}
                  usage={usage[item.row.account.id]}
                  missingModel={scope === 'session' && !item.row.isCurrent && modelAvailableOn(item.row.account, sessionModel) === false ? sessionModelName : undefined}
                  recommended={item.row.account.id === recommendedId && item.row.selectable}
                  active={index === active}
                  busy={busyAccountId === item.row.account.id}
                  onHover={() => setActive(index)}
                  onPick={() => {
                    setActive(index);
                    void pickAccount(item.row);
                  }}
                />
              ) : null,
            )}
          </div>

          {actionItems.length > 0 && (
            <>
              <SectionTitle>Account actions</SectionTitle>
              <div className="flex flex-col gap-0.5 px-2">
                {actionItems.map(({ item, index }) =>
                  item.kind !== 'action' ? null : item.id === 'rename' && renamingAccountId && renameTarget ? (
                    <RenameRow key="rename" account={renameTarget} accounts={accounts} onDone={() => { cancelRename(); inputRef.current?.focus(); }} />
                  ) : (
                    <ActionRow
                      key={item.id}
                      id={optionId(index)}
                      index={index}
                      icon={item.icon}
                      label={item.label}
                      active={index === active}
                      onHover={() => setActive(index)}
                      onRun={() => {
                        setActive(index);
                        runAction(item.id);
                      }}
                    />
                  ),
                )}
              </div>
            </>
          )}
        </div>

        {info && (
          <div className="flex shrink-0 items-center gap-[9px] border-t border-border bg-surface-3/60 px-4 py-2.5" aria-live="polite" data-testid="switcher-info">
            <Info size={13} aria-hidden className={cn('shrink-0 self-start mt-0.5', info.tone === 'warning' ? 'text-warning' : 'text-text-3')} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[12px] font-semibold text-transcript">{info.title}</span>
              <span className="text-[11px] leading-snug text-text-3">{info.detail}</span>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <div className="px-[18px] pt-3 pb-1.5 text-[10px] font-bold tracking-[0.08em] text-text-4 uppercase">{children}</div>;
}

interface AccountRowProps {
  id: string;
  index: number;
  row: SwitcherRow;
  scope: SwitchScope;
  usage: Parameters<typeof UsageMini>[0]['usage'];
  /** Display name of the session's model when this account's CLI model list lacks it ("Fable"). */
  missingModel?: string;
  /** bestSwitchTarget for "This session": the account the palette suggests. */
  recommended?: boolean;
  active: boolean;
  busy: boolean;
  onHover(): void;
  onPick(): void;
}

/** DESIGN §4 AccountRow: 30 px monogram, mono alias + email (and compact usage), MCP chip, status, "↵ Continue here" when highlighted. */
function AccountRow({ id, index, row, scope, usage, missingModel, recommended, active, busy, onHover, onPick }: AccountRowProps) {
  const { account, availability, isCurrent, selectable } = row;
  const mcp = account.mcpServers ?? [];
  const warn = availability.kind === 'limited' || availability.kind === 'disconnected' || availability.kind === 'near_limit';
  const pickLabel = scope === 'session' ? 'Continue here' : scope === 'project' ? 'Set project default' : 'Set default';
  const dimmed = !selectable && !isCurrent;
  // DESIGN §6.2: only the warning (10 days out, TF 1.6) reaches this row; the Accounts page shows every known date.
  const signInEnd = signInEndInfo(account);
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={!selectable || undefined}
      aria-label={`${account.alias}${account.identity.email ? `, ${account.identity.email}` : ''}, ${isCurrent ? (scope === 'session' ? 'current' : 'default') : availability.label}${!selectable && !isCurrent && row.disabledReason ? `. ${row.disabledReason}` : ''}`}
      data-index={index}
      data-account-id={account.id}
      onMouseMove={onHover}
      onClick={onPick}
      className={cn(
        'group flex h-[52px] min-w-0 items-center gap-[11px] rounded-[9px] px-2.5 transition-colors duration-150 ease-out',
        active ? 'bg-surface-hover' : 'hover:bg-surface-hover/60',
      )}
    >
      <span className={cn('flex min-w-0 flex-1 items-center gap-[11px]', dimmed && 'opacity-50 light:opacity-60')}>
        <AccountMonogram account={account} size={30} decorative />
        <span className="flex min-w-[150px] flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-[13px] leading-tight font-medium text-text">{account.alias}</span>
            {recommended && (
              <span
                className="inline-flex shrink-0 items-center rounded-[5px] bg-primary-soft px-[6px] py-px text-[10px] leading-[13px] font-semibold text-primary-text"
                data-testid="switcher-recommended"
              >
                Recommended
              </span>
            )}
            {row.summaryOnly && (
              // DESIGN §6.2: a move to or from Grok carries a summary or nothing, never the whole conversation (ARCHITECTURE §2e).
              <span
                className="inline-flex shrink-0 items-center rounded-[5px] bg-surface-3 px-[6px] py-px text-[10px] leading-[13px] font-medium text-text-3"
                title="This session continues here from a summary or a clean start: the whole conversation can't move to this account"
                data-testid="switcher-summary-only"
              >
                Summary only
              </span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-2 text-[11.5px] leading-tight text-text-3">
            <span className="max-w-full shrink-0 truncate">{account.identity.email ?? account.planLabel ?? account.configDir ?? 'default profile'}</span>
            {usage?.snapshot && availability.kind !== 'limited' && availability.kind !== 'disconnected' && (
              <span className="min-w-0 overflow-hidden">
                <UsageMini usage={usage} provider={account.provider} bars={false} className="text-[10px] text-text-4" />
              </span>
            )}
            {missingModel && (
              <span className="shrink-0 text-[10.5px] whitespace-nowrap text-warning" title={`${account.alias}'s model list has no ${missingModel}: the session continues on its default model`}>
                No {missingModel}
              </span>
            )}
            {signInEnd?.tone === 'warning' && (
              <span className="shrink-0 text-[10.5px] whitespace-nowrap text-warning" title={signInEnd.detail} data-testid="switcher-signin-ends">
                {signInEnd.label}
              </span>
            )}
          </span>
        </span>
        {mcp.length > 0 && (
          <span className="hidden min-w-0 shrink items-center gap-[5px] rounded-chip border border-border px-[7px] py-[3px] sm:inline-flex" title={mcp.map((s) => s.name).join(', ')}>
            <Plug size={11} aria-hidden className="shrink-0 text-text-3" />
            <span className="shrink-0 text-[10.5px] whitespace-nowrap text-text-2">{mcp.length} MCP</span>
            <span className="max-w-[140px] truncate font-mono text-[9.5px] text-text-4">{mcp.map((s) => s.name).join(' · ')}</span>
          </span>
        )}
        {(!isCurrent || warn) && (
          <span className={cn('shrink-0 text-[11.5px] whitespace-nowrap', warn ? 'text-warning' : 'text-text-3')} data-testid="switcher-status">
            {availability.label}
          </span>
        )}
      </span>
      {isCurrent && <CurrentPill color={account.color} label={scope === 'session' ? 'Current' : 'Default'} />}
      {busy ? (
        <Spinner size={13} className="text-text-3" label="Saving" />
      ) : (
        active && selectable && (
          <span
            aria-hidden
            className={cn('inline-flex shrink-0 items-center gap-[5px] rounded-chip px-[7px] py-[3px] text-[11px] font-medium', TEXT_MUTED, 'bg-[color-mix(in_srgb,var(--mux-surface-3)_55%,var(--mux-border-strong))]')}
          >
            <CornerDownLeft size={11} strokeWidth={2} />
            {pickLabel}
          </span>
        )
      )}
    </div>
  );
}

function CurrentPill({ color, label }: { color: string; label: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-chip px-2 py-[3px] text-[11px] font-medium"
      style={{ backgroundColor: accountFill(color), boxShadow: `inset 0 0 0 1px ${accountStroke(color, '40%')}`, color: accountText(color) }}
      data-testid="switcher-current"
    >
      <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function ActionRow(props: { id: string; index: number; icon: ComponentType<LucideProps>; label: string; active: boolean; onHover(): void; onRun(): void }) {
  const { id, index, icon: Icon, label, active, onHover, onRun } = props;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      data-index={index}
      onMouseMove={onHover}
      onClick={onRun}
      className={cn(
        'flex h-[34px] items-center gap-[11px] rounded-control px-2.5 text-[12.5px] transition-colors duration-150 ease-out',
        TEXT_MUTED,
        active ? 'bg-surface-hover text-text' : 'hover:bg-surface-hover/60',
      )}
    >
      <Icon size={15} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active && <CornerDownLeft size={12} aria-hidden className="shrink-0 text-text-4" />}
    </div>
  );
}

/** Inline alias rename (ACCOUNT ACTIONS "Rename alias for …"): ↵ saves through accounts.update, esc cancels. */
function RenameRow({ account, accounts, onDone }: { account: Account; accounts: readonly Account[]; onDone(): void }) {
  const [value, setValue] = useState(account.alias);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const validate = (v: string): string | null => {
    if (!ALIAS_RE.test(v)) return 'Use lowercase letters, digits and dashes (up to 32), starting with a letter or digit.';
    if (accounts.some((a) => a.id !== account.id && a.alias === v)) return `${v} is already used by another account.`;
    return null;
  };

  const savingRef = useRef(false);
  async function save() {
    if (savingRef.current) return;
    const v = value.trim();
    if (v === account.alias) return onDone();
    const problem = validate(v);
    if (problem) return setError(problem);
    savingRef.current = true;
    setSaving(true);
    const updated = await useAccountsStore.getState().update(account.id, { alias: v });
    savingRef.current = false;
    setSaving(false);
    if (updated) {
      useAppStore.getState().pushNotice({ level: 'success', message: `Renamed ${account.alias} to ${updated.alias}` });
      onDone();
    }
  }

  return (
    <div className="flex flex-col gap-1 rounded-control bg-surface-hover px-2.5 py-1.5">
      <div className="flex h-[26px] items-center gap-[11px]">
        <PencilLine size={15} aria-hidden className="shrink-0 text-text-3" />
        <label className="sr-only" htmlFor={`rename-${account.id}`}>
          New alias for {account.alias}
        </label>
        <input
          id={`rename-${account.id}`}
          ref={ref}
          data-rename-input="true"
          value={value}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void save();
            }
          }}
          className="selectable h-full min-w-0 flex-1 rounded-chip border border-primary bg-surface-2 px-2 font-mono text-[12.5px] text-text outline-none focus-visible:outline-none"
        />
        {saving ? <Spinner size={13} className="text-text-3" label="Saving" /> : <span className="shrink-0 text-[10.5px] text-text-4">↵ Save · esc Cancel</span>}
      </div>
      {error && (
        <p role="alert" className="pl-[26px] text-[11px] text-error">
          {error}
        </p>
      )}
    </div>
  );
}
