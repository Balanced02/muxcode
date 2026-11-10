// Accounts (DESIGN §6.7; C GGacX table, B SPkXQ row menu, B NR8vN empty state): header counts + Add account; one row per account
// with monogram, mono alias (inline rename), default star, email, availability badge (a lost sign-in's reason, or the sign-in's end
// date, under it), usage mini, MCP chips (+N), sessions, projects and actions (rename, reconnect, set default, disconnect, more).
// Disconnect never logs out an imported profile (ARCHITECTURE §0 rule 4); an app-created one can be logged out and deleted after typing
// its alias. Footer: keychain note. An account whose naming step was interrupted (Account.needsNaming) gets a "Name <alias>" banner
// that opens SignInDialog at Name this account; the row menu offers "Add shell alias…" (ShellAliasDialog) when the profile has no shell
// alias and is not the default profile.
// Grok accounts (ARCHITECTURE §2e) share the list: the monogram's Grok pip, "email · tier", the Usage column's weekly credits with their
// reset, MCP "—", no plaintext badge, no default star (a Grok account can't be the default in v1). With a grok resolved (AppInfo.grokBinary)
// Add account opens a choice: Claude account (OAuth sign-in) or Grok account (device code), the latter disabled with why when none was
// found — DESIGN §6.7.

import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import {
  Check, ChevronDown, ChevronRight, CircleAlert, Ellipsis, FolderGit2, Lock, LogOut, Pencil, Plug, Plus, RefreshCw, RotateCw, SquareTerminal,
  Star, Trash2, UserPlus, X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Account, AccountUsageState, Project, SessionSummary } from '@shared/models';
import { accountAvailability, signInEndInfo, signInLossLine } from '@shared/accounts';
import { defaultAccountUnavailable, providerOf, runsOnDriver } from '@shared/providers';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatResetTime, tildify, usageWindows } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { accountProjectIds, accountSessionCount } from '../home/homeModel';
import { upsertProject } from '../home/projectActions';
import { AccountMonogram } from '../ui/Account';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { Tooltip } from '../ui/Tooltip';
import { ModelUsageMini, UsageMini } from '../ui/UsageMini';
import {
  accountsHeaderLine, aliasError, credentialsFooterText, disconnectOptions, plaintextCredentialsNote, statusTone, type DisconnectAction,
} from './accountsModel';
import { canAddShellAlias, ShellAliasDialog } from './ShellAliasDialog';
import { AddAccountMenuItems, useGrokAccountsOffered } from './AddAccountMenu';
import { BackButton } from '../layout/BackButton';

const MCP_CHIPS = 2;

export function AccountsView() {
  const accounts = useAccountsStore((s) => s.accounts);
  const status = useAccountsStore((s) => s.status);
  const error = useAccountsStore((s) => s.error);
  const usage = useUsageStore((s) => s.states);
  const projects = useProjectsStore((s) => s.projects);
  const summaries = useProjectsStore((s) => s.summaries);
  const defaultAccountId = useAppStore((s) => s.settings?.defaultAccountId);
  const home = useAppStore((s) => s.appInfo?.home);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const [renaming, setRenaming] = useState<string>();
  const [pending, setPending] = useState<{ account: Account; action: DisconnectAction } | null>(null);
  const [shellAliasId, setShellAliasId] = useState<string>();
  const now = Date.now();
  // Accounts whose Name this account step was interrupted (reload, crash, restart) before the user answered it (Account.needsNaming).
  const unnamed = accounts.filter((a) => a.needsNaming);

  // Account.mcpServers is only cached by a cwd-less accounts.mcpServers call (ARCHITECTURE §5.6), and the other callers always pass a cwd:
  // ask once per account here so the MCP column lists each profile's servers (AccountService emits accounts.changed when they changed).
  const accountIds = accounts.map((a) => a.id).join('\n');
  useEffect(() => {
    if (!accountIds) return;
    for (const id of accountIds.split('\n')) void api.accounts.mcpServers(id).catch(() => undefined);
  }, [accountIds]);

  const loading = status === 'loading' && accounts.length === 0;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="accounts-view">
      <div className="flex w-full flex-col gap-5 p-7">
        <BackButton className="-mb-2 self-start" />
        <header className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <h1 className="type-page-title">Accounts</h1>
            <p className="text-[12.5px] text-text-2">{loading ? 'Loading…' : accountsHeaderLine(accounts, usage, now)}</p>
          </div>
          <AddAccountButton />
        </header>

        {unnamed.map((a) => (
          <Banner
            key={a.id}
            tone="info"
            icon={Pencil}
            title={`${a.alias} hasn't been named yet`}
            className="py-2.5"
            actions={
              <Button size="sm" variant="secondary" onClick={() => openSignIn({ namingAccountId: a.id })}>
                Name <span className="font-mono">{a.alias}</span>
              </Button>
            }
          >
            {a.identity.email ? <span className="selectable">{a.identity.email}</span> : 'This account'} connected, but the naming step closed before you chose an alias.
          </Banner>
        ))}

        {status === 'error' && accounts.length === 0 ? (
          <div className="rounded-card border border-border bg-surface">
            <EmptyState
              icon={CircleAlert}
              tone="error"
              title="Couldn't load accounts"
              action={
                <Button variant="secondary" icon={RotateCw} onClick={() => void useAccountsStore.getState().load()}>
                  Try again
                </Button>
              }
            >
              <span className="selectable font-mono text-[11.5px]">{error}</span>
            </EmptyState>
          </div>
        ) : !loading && accounts.length === 0 ? (
          <div className="rounded-card border border-border bg-surface">
            <EmptyState
              icon={UserPlus}
              title="No accounts yet"
              action={
                <Button variant="primary" icon={Plus} onClick={() => openSignIn()}>
                  Add account
                </Button>
              }
            >
              Sign in with a Claude account. Claude Code keeps the credentials in the macOS Keychain.
            </EmptyState>
          </div>
        ) : (
          <div role="table" aria-label="Accounts" data-testid="account-list" className="overflow-hidden rounded-card border border-border bg-surface">
            <div role="row" className="flex items-center gap-4 border-b border-border-soft px-4 py-2.5">
              <HeaderCell className={COL.account}>Account</HeaderCell>
              <HeaderCell className={COL.status}>Status</HeaderCell>
              <HeaderCell className={COL.usage}>Usage</HeaderCell>
              <HeaderCell className={COL.mcp}>MCP servers</HeaderCell>
              <HeaderCell className={COL.sessions}>Sessions</HeaderCell>
              <HeaderCell className={COL.projects}>Projects</HeaderCell>
              <HeaderCell className={COL.actions}>Actions</HeaderCell>
            </div>
            {loading
              ? [0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-4 border-b border-border-soft px-4 py-3 last:border-b-0" aria-hidden>
                  <Skeleton height={28} width={28} rounded="md" />
                  <Skeleton height={12} width="30%" />
                </div>
              ))
              : accounts.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  accounts={accounts}
                  usage={usage[a.id]}
                  isDefault={defaultAccountId === a.id}
                  projects={projects}
                  summaries={summaries}
                  renaming={renaming === a.id}
                  now={now}
                  home={home}
                  onRename={() => setRenaming(a.id)}
                  onRenameDone={() => setRenaming(undefined)}
                  onAddShellAlias={() => setShellAliasId(a.id)}
                  onDisconnect={(action) => setPending({ account: a, action })}
                />
              ))}
          </div>
        )}

        {!loading && accounts.length === 1 && (
          <div className="rounded-card border border-border bg-surface">
            <EmptyState
              icon={UserPlus}
              action={
                <Button variant="primary" onClick={() => openSignIn()}>
                  Add account
                </Button>
              }
            >
              Connect another authorised Claude account when you need a separate work or personal identity.
            </EmptyState>
          </div>
        )}

        <p className="flex items-center gap-2 text-[11.5px] text-text-3" data-testid="accounts-credentials-note">
          <Lock aria-hidden size={12} className="shrink-0" />
          {credentialsFooterText(accounts)}
        </p>
      </div>

      <DisconnectDialogs pending={pending} onClose={() => setPending(null)} home={home} />
      <ShellAliasDialog account={accounts.find((a) => a.id === shellAliasId) ?? null} onClose={() => setShellAliasId(undefined)} />
    </div>
  );
}

/**
 * "+ Add account" (DESIGN §6.7). With a grok resolved (AppInfo.grokBinary, ARCHITECTURE §5.3b) it opens a choice of Claude account, Grok
 * account or Import an existing Grok home… (AddAccountMenuItems); the Grok ones are disabled, with why, when no grok was found. A copilot
 * or codex path alone opens the same menu so Add Copilot account and Add Codex account are reachable. Without any, the plain button that
 * signs in to Claude.
 */
function AddAccountButton() {
  const openSignIn = useUiStore((s) => s.openSignIn);
  const grokBinary = useGrokAccountsOffered();
  const copilotReady = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);
  const codexReady = useAppStore((s) => !!s.appInfo?.codexBinary?.path);
  if (!grokBinary && !copilotReady && !codexReady) {
    return (
      <Button variant="primary" icon={Plus} onClick={() => openSignIn()}>
        Add account
      </Button>
    );
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="primary" icon={Plus} data-testid="add-account-menu">
          Add account
          <ChevronDown aria-hidden size={13} strokeWidth={2.2} className="-mr-1 ml-0.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[300px]">
        <AddAccountMenuItems {...(grokBinary ? { grokBinary } : {})} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Column widths (C GGacX: Account 260 · Status · MCP 240 · Sessions 70 · Projects 70 · Actions); narrow windows drop Usage and Projects. */
const COL = {
  account: 'w-[250px] min-w-0 shrink-0 @max-[900px]:w-[200px]',
  status: 'w-[150px] shrink-0',
  usage: 'hidden w-[132px] shrink-0 @min-[1080px]:flex',
  mcp: 'hidden min-w-[100px] flex-1 @min-[720px]:flex',
  sessions: 'w-[60px] shrink-0',
  projects: 'hidden w-[60px] shrink-0 @min-[900px]:flex',
  actions: 'ml-auto flex w-[150px] shrink-0 justify-end',
} as const;

function HeaderCell({ children, className }: { children: React.ReactNode; className: string }) {
  return (
    <div role="columnheader" className={cn('items-center text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase', className, !className.includes('hidden') && 'flex')}>
      {children}
    </div>
  );
}

interface AccountRowProps {
  account: Account;
  accounts: Account[];
  usage?: AccountUsageState;
  isDefault: boolean;
  projects: Project[];
  summaries: SessionSummary[];
  renaming: boolean;
  now: number;
  home?: string;
  onRename(): void;
  onRenameDone(): void;
  onAddShellAlias(): void;
  onDisconnect(action: DisconnectAction): void;
}

function AccountRow({ account: a, accounts, usage, isDefault, projects, summaries, renaming, now, home, onRename, onRenameDone, onAddShellAlias, onDisconnect }: AccountRowProps) {
  const setDefault = useAccountsStore((s) => s.setDefault);
  const refresh = useAccountsStore((s) => s.refresh);
  const refreshing = useAccountsStore((s) => !!s.refreshing[a.id]);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const info = accountAvailability(a, usage, undefined, now);
  const disconnected = info.kind === 'disconnected';
  const servers = a.mcpServers ?? [];
  const sessionCount = accountSessionCount(a.id, summaries);
  const projectIds = accountProjectIds(a.id, projects, summaries);
  const options = disconnectOptions(a);
  const rowProvider = providerOf(a);
  const grok = rowProvider === 'grok';
  const copilot = rowProvider === 'copilot';
  const codex = rowProvider === 'codex';
  // A Grok row reads "email · tier" (the tier verbatim, TF 10.3); its default home is GROK_HOME unset (§0 rule 2).
  const secondary = grok
    ? [a.identity.email ?? (a.configDir ? tildify(a.configDir, home) : 'Default Grok home'), a.planLabel].filter(Boolean).join(' · ')
    : copilot
      ? [a.identity.email ?? (a.configDir ? tildify(a.configDir, home) : 'Default Copilot home'), a.planLabel].filter(Boolean).join(' · ')
      : codex
        ? [a.identity.email ?? (a.configDir ? tildify(a.configDir, home) : 'Default Codex home'), a.planLabel].filter(Boolean).join(' · ')
        : a.identity.email ?? (a.configDir ? tildify(a.configDir, home) : 'Default profile');
  const plaintextNote = plaintextCredentialsNote(a.flags, a.provider);
  const lostSignIn = signInLossLine(a);   // DESIGN §6.7: a turn found the sign-in dead; ↻ Reconnect signs in again
  const signInEnd = signInEndInfo(a, now);   // DESIGN §6.7: when the CLI dates the sign-in's end (TF 1.6); amber from 10 days out
  // A Grok account can't be the default account in v1 (§2e); the star says why.
  const noDefault = defaultAccountUnavailable(a);
  // Grok's one window is its weekly credits. A Codex plan has one window or two (TF 13.11): the longer one's reset, whichever it has.
  const windows = usageWindows(usage);
  const credits = grok ? windows.week : codex ? windows.week ?? windows.fiveHour : undefined;

  return (
    <div role="row" data-account-row={a.id} data-testid="account-row" className="flex min-h-[56px] items-center gap-4 border-b border-border-soft px-4 py-3 transition-colors duration-150 last:border-b-0 hover:bg-[color-mix(in_srgb,var(--mux-surface-2)_55%,transparent)] light:hover:bg-surface-2">
      <div role="cell" className={cn('flex items-center gap-2.5', COL.account)}>
        <AccountMonogram account={a} size={28} variant="outline" decorative />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {renaming ? (
            <AliasInput account={a} accounts={accounts} onDone={onRenameDone} />
          ) : (
            <div className="flex min-w-0 items-center gap-[5px]">
              <span
                className="truncate font-mono text-[13px] leading-4 font-semibold text-text"
                title={a.configDir ?? (grok ? 'Default Grok home (GROK_HOME unset)' : copilot ? 'Default Copilot home (COPILOT_HOME unset)' : codex ? 'Default Codex home (CODEX_HOME unset)' : 'Default profile (CLAUDE_CONFIG_DIR unset)')}
              >
                {a.alias}
              </span>
              {isDefault && <Star role="img" aria-label="Default for new sessions" size={11} strokeWidth={2.2} className="shrink-0 fill-primary text-primary" />}
            </div>
          )}
          <span className="truncate text-[11.5px] leading-[15px] text-text-3">{secondary}</span>
        </div>
      </div>

      <div role="cell" className={cn('flex flex-col items-start gap-1', COL.status)}>
        <Badge tone={statusTone(info.kind)} title={a.statusDetail}>
          {info.kind === 'available' ? 'Connected' : info.label}
        </Badge>
        {lostSignIn && (
          <span data-testid="account-signin-reason" className="max-w-full truncate text-[11px] leading-[14px] text-warning">
            {lostSignIn}
          </span>
        )}
        {signInEnd && (
          <span
            data-testid="account-signin-ends"
            title={signInEnd.detail}
            className={cn('max-w-full truncate text-[11px] leading-[14px]', signInEnd.tone === 'warning' ? 'text-warning' : 'text-text-3')}
          >
            {signInEnd.label}
          </span>
        )}
        {plaintextNote && (
          <Badge tone="warning" title={plaintextNote}>
            Plaintext credentials
          </Badge>
        )}
        {!disconnected && <UsageMini usage={usage} provider={a.provider} now={now} bars={false} className="@min-[1080px]:hidden" />}
      </div>

      <div role="cell" className={cn('flex-col items-start justify-center gap-1', COL.usage)}>
        {disconnected ? (
          <span className="text-[12px] text-text-3">—</span>
        ) : (
          <>
            <UsageMini usage={usage} provider={a.provider} now={now} details />
            {grok || codex ? (
              credits?.resetsAt != null && credits.resetsAt > now && (
                <span className="font-mono text-[10px] leading-none text-text-4" data-testid="credits-reset">
                  resets {formatResetTime(credits.resetsAt, now)}
                </span>
              )
            ) : copilot ? null : (
              <ModelUsageMini usage={usage} now={now} className="max-w-full" />
            )}
          </>
        )}
      </div>

      <div role="cell" className={cn('min-w-0 items-center gap-1.5 overflow-hidden', COL.mcp)}>
        {servers.length === 0 || runsOnDriver(rowProvider) ? (
          <span className="text-[12px] text-text-3">—</span>
        ) : (
          <>
            {/* Two chips + "+N" (C GGacX); one chip + "+N" when the column is narrow. */}
            {servers.slice(0, MCP_CHIPS).map((s, i) => (
              <McpChip key={s.name} title={`${s.name} · ${s.source}`} className={cn('shrink', i > 0 ? 'hidden @min-[1000px]:inline-flex' : 'inline-flex')}>
                <Plug aria-hidden size={9} className="shrink-0 text-text-3" />
                <span className="truncate">{s.name}</span>
              </McpChip>
            ))}
            {servers.length > 1 && (
              <McpChip title={servers.slice(1).map((s) => s.name).join(', ')} className="inline-flex shrink-0 @min-[1000px]:hidden">+{servers.length - 1}</McpChip>
            )}
            {servers.length > MCP_CHIPS && (
              <McpChip title={servers.slice(MCP_CHIPS).map((s) => s.name).join(', ')} className="hidden shrink-0 @min-[1000px]:inline-flex">
                +{servers.length - MCP_CHIPS}
              </McpChip>
            )}
          </>
        )}
      </div>

      <div role="cell" className={cn('flex items-center font-mono text-[13px] font-semibold text-text tabular', COL.sessions)}>
        {sessionCount}
      </div>
      <div role="cell" className={cn('items-center font-mono text-[13px] font-semibold text-text tabular', COL.projects)}>
        {projectIds.length}
      </div>

      <div role="cell" className={cn('items-center gap-0.5', COL.actions)}>
        <IconButton icon={Pencil} size="sm" label={`Rename ${a.alias}`} onClick={onRename} />
        <IconButton
          icon={RefreshCw}
          size="sm"
          label={disconnected ? `Reconnect ${a.alias}` : `Reconnect ${a.alias} (sign in again)`}
          iconClassName={disconnected ? 'text-warning' : undefined}
          onClick={() => openSignIn({ reloginAccountId: a.id })}
        />
        <Tooltip content={noDefault ?? (isDefault ? 'Default for new sessions' : 'Set as default for new sessions')}>
          <button
            type="button"
            aria-label={isDefault ? `${a.alias} is the default for new sessions` : `Set ${a.alias} as default for new sessions`}
            aria-pressed={isDefault}
            aria-disabled={noDefault && !isDefault ? true : undefined}
            onClick={() => {
              if (noDefault && !isDefault) return;
              void setDefault(isDefault ? null : a.id);
            }}
            className={cn(
              'inline-flex size-6 shrink-0 items-center justify-center rounded-chip text-text-3 transition-colors duration-150 hover:bg-surface-3 hover:text-text',
              noDefault && !isDefault && 'cursor-not-allowed opacity-45 hover:bg-transparent hover:text-text-3',
            )}
          >
            <Star aria-hidden size={13} strokeWidth={2} className={cn(isDefault && 'fill-primary text-primary')} />
          </button>
        </Tooltip>
        <DropdownMenu modal={false}>
          <Tooltip content="Disconnect">
            <DropdownMenuTrigger asChild>
              <IconButton icon={LogOut} size="sm" label={`Disconnect ${a.alias}`} tooltip={false} />
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-[280px]">
            <RadixMenu.Label className="px-2.5 pt-1.5 pb-1 text-[11.5px] font-medium text-text-3">
              Disconnect <span className="font-mono text-text-2">{a.alias}</span>
            </RadixMenu.Label>
            {options.map((o) => (
              <DisconnectItem key={o.action} option={o} onSelect={() => onDisconnect(o.action)} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu modal={false}>
          <Tooltip content="More actions">
            <DropdownMenuTrigger asChild>
              <IconButton icon={Ellipsis} size="sm" label={`More actions for ${a.alias}`} tooltip={false} />
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent align="end" className="min-w-[230px]">
            <DropdownMenuItem icon={Pencil} onSelect={onRename}>Rename alias</DropdownMenuItem>
            {canAddShellAlias(a) && (
              <DropdownMenuItem icon={SquareTerminal} onSelect={onAddShellAlias}>Add shell alias…</DropdownMenuItem>
            )}
            <DropdownMenuItem icon={RefreshCw} onSelect={() => openSignIn({ reloginAccountId: a.id })}>Reconnect</DropdownMenuItem>
            <DropdownMenuItem icon={RotateCw} disabled={refreshing} onSelect={() => void refresh(a.id)}>Refresh status</DropdownMenuItem>
            <DropdownMenuItem
              icon={Star}
              checked={isDefault}
              disabled={!!noDefault && !isDefault}
              description={noDefault && !isDefault ? noDefault : undefined}
              onSelect={() => void setDefault(isDefault ? null : a.id)}
            >
              Set as default for new sessions
            </DropdownMenuItem>
            {!noDefault && <ProjectDefaultSub account={a} projects={projects} />}
            <DropdownMenuSeparator />
            <RadixMenu.Sub>
              <RadixMenu.SubTrigger className={SUB_TRIGGER_CLASS + ' text-error'}>
                <LogOut aria-hidden size={15} className="text-error" />
                <span className="flex-1">Disconnect</span>
                <ChevronRight aria-hidden size={13} className="text-text-3" />
              </RadixMenu.SubTrigger>
              <RadixMenu.Portal>
                <RadixMenu.SubContent sideOffset={4} className={SUB_CONTENT_CLASS + ' w-[280px]'}>
                  {options.map((o) => (
                    <DisconnectItem key={o.action} option={o} onSelect={() => onDisconnect(o.action)} />
                  ))}
                </RadixMenu.SubContent>
              </RadixMenu.Portal>
            </RadixMenu.Sub>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

const SUB_TRIGGER_CLASS =
  'flex h-8 cursor-default select-none items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium text-text outline-none data-[highlighted]:bg-surface-hover data-[state=open]:bg-surface-hover';
const SUB_CONTENT_CLASS =
  'no-drag z-[91] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 text-text shadow-popover outline-none data-[state=open]:animate-pop-in';

function DisconnectItem({ option, onSelect }: { option: ReturnType<typeof disconnectOptions>[number]; onSelect(): void }) {
  return (
    <RadixMenu.Item
      onSelect={onSelect}
      className="flex cursor-default items-start gap-2.5 rounded-[7px] px-2.5 py-2 outline-none select-none data-[highlighted]:bg-surface-hover"
    >
      {option.destructive ? (
        <Trash2 aria-hidden size={15} className="mt-px shrink-0 text-error" />
      ) : (
        <X aria-hidden size={15} className="mt-px shrink-0 text-text-3" />
      )}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={cn('text-[13px] font-medium', option.destructive ? 'text-error' : 'text-text')}>{option.label}</span>
        <span className="text-[11.5px] leading-snug text-text-3">{option.detail}</span>
      </span>
    </RadixMenu.Item>
  );
}

function ProjectDefaultSub({ account, projects }: { account: Account; projects: Project[] }) {
  if (projects.length === 0) return null;
  const setProjectDefault = async (p: Project) => {
    try {
      upsertProject(await api.projects.update(p.id, { defaultAccountId: p.defaultAccountId === account.id ? undefined : account.id }));
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't update the project", detail: errorMessage(err) });
    }
  };
  return (
    <RadixMenu.Sub>
      <RadixMenu.SubTrigger className={SUB_TRIGGER_CLASS}>
        <FolderGit2 aria-hidden size={15} className="text-text-3" />
        <span className="flex-1">Set as default for project</span>
        <ChevronRight aria-hidden size={13} className="text-text-3" />
      </RadixMenu.SubTrigger>
      <RadixMenu.Portal>
        <RadixMenu.SubContent sideOffset={4} className={SUB_CONTENT_CLASS + ' max-h-[320px] min-w-[200px] overflow-y-auto'}>
          {projects.map((p) => (
            <RadixMenu.Item
              key={p.id}
              onSelect={() => void setProjectDefault(p)}
              className="flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium text-text outline-none select-none data-[highlighted]:bg-surface-hover"
            >
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {p.defaultAccountId === account.id && <Check aria-label="Current default" size={13} strokeWidth={2.5} className="text-primary" />}
            </RadixMenu.Item>
          ))}
        </RadixMenu.SubContent>
      </RadixMenu.Portal>
    </RadixMenu.Sub>
  );
}

function McpChip({ children, title, className }: { children: React.ReactNode; title?: string; className?: string }) {
  return (
    <span
      title={title}
      // Display and flex-shrink come from the caller (cn is plain clsx: no conflicting utilities here).
      className={cn('h-[19px] max-w-[120px] min-w-0 items-center gap-1 rounded-[5px] border border-border bg-surface-2 px-[7px] font-mono text-[10px] leading-none text-text-2', className)}
    >
      {children}
    </span>
  );
}

function AliasInput({ account, accounts, onDone }: { account: Account; accounts: Account[]; onDone(): void }) {
  const update = useAccountsStore((s) => s.update);
  const [value, setValue] = useState(account.alias);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  // A ref, not the `saving` state: Enter and the blur that follows (disabling a focused input) can both call save() before a re-render.
  const inFlight = useRef(false);
  const error = aliasError(value.trim(), account.id, accounts);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const save = async () => {
    if (done.current || inFlight.current) return;
    const alias = value.trim();
    if (alias === account.alias) {
      done.current = true;
      return onDone();
    }
    if (error) return;
    inFlight.current = true;
    setSaving(true);
    const updated = await update(account.id, { alias });
    inFlight.current = false;
    setSaving(false);
    if (updated) {
      done.current = true;
      onDone();
    } else {
      // accountsStore.update already showed the error; keep editing.
      requestAnimationFrame(() => ref.current?.focus());
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <input
        ref={ref}
        value={value}
        aria-label={`New alias for ${account.alias}`}
        aria-invalid={error ? true : undefined}
        spellCheck={false}
        autoComplete="off"
        maxLength={32}
        disabled={saving}
        onChange={(e) => setValue(e.target.value.toLowerCase())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            done.current = true;
            onDone();
          }
        }}
        onBlur={() => {
          if (inFlight.current) return;
          if (!error) void save();
          else if (!done.current) {
            done.current = true;
            onDone();
          }
        }}
        className={cn(
          'selectable h-[22px] w-full max-w-[200px] rounded-[5px] border bg-bg px-1.5 font-mono text-[12.5px] font-semibold text-text outline-none',
          error ? 'border-error' : 'border-primary',
        )}
      />
      {error && value.trim() !== account.alias && (
        <span role="alert" className="text-[11px] text-error">
          {error}
        </span>
      )}
    </div>
  );
}

function DisconnectDialogs({ pending, onClose, home }: { pending: { account: Account; action: DisconnectAction } | null; onClose(): void; home?: string }) {
  const [last, setLast] = useState(pending);
  useEffect(() => {
    if (pending) setLast(pending);
  }, [pending]);
  const current = pending ?? last;
  const a = current?.account;
  const option = a ? disconnectOptions(a).find((o) => o.action === current!.action) : undefined;

  const run = async () => {
    if (!a || !current) return;
    if (current.action === 'forget') await api.accounts.forget(a.id);
    else {
      // Defence in depth (ARCHITECTURE §0 rule 4): re-check the latest record, not the snapshot the menu was opened with, so a profile
      // that isn't app-created can never be logged out or deleted from here (main refuses too).
      const latest = useAccountsStore.getState().accounts.find((x) => x.id === a.id);
      if (!latest?.appOwned || !a.appOwned) throw new Error(`MuxCode didn't create ${a.alias}, so it can only be removed from MuxCode.`);
      await api.accounts.removeAppOwned(a.id);
    }
    const store = useAccountsStore.getState();
    store.applyAccounts(store.accounts.filter((x) => x.id !== a.id));
    useAppStore.getState().pushNotice({
      level: 'success',
      message: current.action === 'forget' ? `Removed ${a.alias} from MuxCode` : `Logged out and deleted ${a.alias}`,
    });
  };

  return (
    <>
      <ConfirmDialog
        open={pending?.action === 'forget'}
        onOpenChange={(o) => !o && onClose()}
        title={a ? `Remove ${a.alias} from MuxCode?` : 'Remove account'}
        confirmLabel="Remove from MuxCode"
        tone="danger"
        onConfirm={run}
      >
        <p>{option?.detail}</p>
        {a && !a.appOwned && (
          <p className="mt-2 text-[12px] text-text-3">
            MuxCode never logs out or changes profiles it didn't create
            {a.configDir ? (
              <>
                {' '}(<span className="font-mono">{tildify(a.configDir, home)}</span>)
              </>
            ) : null}
            . Sessions that used it keep their history.
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.action === 'logout_delete'}
        onOpenChange={(o) => !o && onClose()}
        title={a ? `Log out and delete ${a.alias}?` : 'Log out and delete'}
        confirmLabel="Log out and delete"
        tone="danger"
        typedConfirmation={a?.alias ?? ''}
        onConfirm={run}
      >
        <p>{option?.detail}</p>
        {a?.configDir && (
          <p className="mt-2 text-[12px] text-text-3">
            Deletes <span className="selectable font-mono text-text-2">{tildify(a.configDir, home)}</span>. This can't be undone.
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
