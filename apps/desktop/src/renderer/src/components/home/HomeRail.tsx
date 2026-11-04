// Home right column (DESIGN §6.4; A J0H63 "Rail"): Accounts (monogram, mono alias, email, "Connected · 3 projects", status dot,
// "+ Connect another account"; B NR8vN "No additional accounts" when there is only one) and Recent activity (icon, text, time).

import {
  ArrowLeftRight, CalendarClock, CircleAlert, FileText, FolderPlus, GitCommitHorizontal, Hourglass, Monitor, MonitorSmartphone, Plus, ShieldCheck, ShieldOff,
  SquarePlus, UserCheck, UserMinus, UserPlus, type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { ActivityEntry, ActivityKind } from '@shared/models';
import { accountAvailability, signInLossLine } from '@shared/accounts';
import { cn } from '../../lib/cn';
import { timeAgo } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { AddAccountMenuItems, useGrokAccountsOffered } from '../accounts/AddAccountMenu';
import { Skeleton } from '../ui/Surfaces';
import { accountProjectIds } from './homeModel';

export const ACTIVITY_ICONS: Readonly<Record<ActivityKind, { icon: ComponentType<LucideProps>; className: string }>> = {
  account_switched: { icon: ArrowLeftRight, className: 'text-purple' },
  handoff_summarised: { icon: FileText, className: 'text-text-3' },
  committed: { icon: GitCommitHorizontal, className: 'text-success' },
  account_connected: { icon: UserCheck, className: 'text-text-3' },
  workspace_created: { icon: FolderPlus, className: 'text-text-3' },
  session_created: { icon: SquarePlus, className: 'text-text-3' },
  limit_hit: { icon: Hourglass, className: 'text-warning' },
  routine_ran: { icon: CalendarClock, className: 'text-primary' },
  account_disconnected: { icon: UserMinus, className: 'text-text-3' },
  // Remote control (docs/REMOTE.md §4). Arming carries the warning tone the capability switch does: it is the line that lets a
  // phone write, open a terminal or skip a prompt, and it should read differently from pairing one.
  device_paired: { icon: MonitorSmartphone, className: 'text-text-3' },
  device_allowed: { icon: ShieldCheck, className: 'text-warning' },
  device_revoked: { icon: ShieldOff, className: 'text-text-3' },
  // Computer control (§5.21): "Claude used your Mac in <session> · Figma (click), Preview (see) · 18 actions".
  computer_used: { icon: Monitor, className: 'text-primary' },
};

const DOT_TONE = {
  current: 'bg-success', available: 'bg-success', near_limit: 'bg-warning', limited: 'bg-warning', overridden: 'bg-warning', disconnected: 'bg-error',
} as const;

export function HomeRail({ now }: { now: number }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface" data-testid="home-rail">
      <AccountsSection now={now} />
      <ActivitySection now={now} />
    </div>
  );
}

function AccountsSection({ now }: { now: number }) {
  const accounts = useAccountsStore((s) => s.accounts);
  const status = useAccountsStore((s) => s.status);
  const usage = useUsageStore((s) => s.states);
  const projects = useProjectsStore((s) => s.projects);
  const summaries = useProjectsStore((s) => s.summaries);
  const navigate = useUiStore((s) => s.navigate);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const grokBinary = useGrokAccountsOffered();
  const copilotReady = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);
  const codexReady = useAppStore((s) => !!s.appInfo?.codexBinary?.path);

  return (
    <section aria-labelledby="home-accounts-title" className="flex shrink-0 flex-col">
      <div className="flex h-[42px] shrink-0 items-center gap-2 border-b border-border pr-2 pl-3.5">
        <h2 id="home-accounts-title" className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text">
          Accounts
        </h2>
        {grokBinary || copilotReady || codexReady ? (
          // With a grok resolved, the same choice as Accounts' Add account: Claude, Grok, or an existing Grok home (DESIGN §6.6).
          // A copilot or codex path alone opens the same menu so Add Copilot account and Add Codex account are reachable.
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <IconButton icon={Plus} size="sm" label="Connect another account" data-testid="home-add-account-menu" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[300px]">
              <AddAccountMenuItems {...(grokBinary ? { grokBinary } : {})} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <IconButton icon={Plus} size="sm" label="Connect another account" onClick={() => openSignIn()} />
        )}
      </div>
      <div className="flex flex-col gap-0.5 p-2" data-testid="account-list">
        {status === 'loading' && accounts.length === 0 && (
          <div className="flex flex-col gap-3 p-2" aria-busy="true" aria-label="Loading accounts">
            <Skeleton height={28} />
            <Skeleton height={28} />
          </div>
        )}
        {accounts.map((a) => {
          const info = accountAvailability(a, usage[a.id], undefined, now);
          const count = accountProjectIds(a.id, projects, summaries).length;
          // A lost sign-in says which instead of "Disconnected" (DESIGN §6.4): "Sign-in was revoked · 2 projects".
          const statusLine = `${signInLossLine(a) ?? info.label} · ${count} ${count === 1 ? 'project' : 'projects'}`;
          return (
            <button
              key={a.id}
              type="button"
              data-testid="account-row"
              onClick={() => navigate({ name: 'accounts' })}
              aria-label={`${a.alias}, ${a.identity.email ?? ''}, ${statusLine}`}
              className="flex w-full min-w-0 items-center gap-2.5 rounded-input p-[9px] text-left transition-colors duration-150 hover:bg-surface-2"
            >
              <AccountMonogram account={a} size={28} decorative />
              <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <span className="flex min-w-0 items-center gap-[7px]">
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] leading-4 font-medium text-text">{a.alias}</span>
                  <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT_TONE[info.kind])} />
                </span>
                {a.identity.email && <span className="truncate text-[10.5px] leading-[14px] text-text-3">{a.identity.email}</span>}
                <span className={cn('truncate text-[10px] leading-[13px]', info.kind === 'disconnected' ? 'text-warning' : 'text-text-4')}>{statusLine}</span>
              </span>
            </button>
          );
        })}
        {status !== 'loading' && accounts.length === 1 && (
          <div className="mx-1 my-1 flex flex-col items-center gap-2.5 rounded-card border border-border px-4 py-5 text-center">
            <span aria-hidden className="flex size-9 items-center justify-center rounded-card bg-surface-2 text-text-2">
              <UserPlus size={16} strokeWidth={1.8} />
            </span>
            <p className="text-[11.5px] leading-relaxed text-text-2">
              Connect another authorised Claude account when you need a separate work or personal identity.
            </p>
            <Button variant="primary" size="sm" onClick={() => openSignIn()}>
              Add account
            </Button>
          </div>
        )}
        {accounts.length !== 1 && (
          <button
            type="button"
            onClick={() => openSignIn()}
            className="mt-0.5 flex h-[34px] w-full items-center gap-2.5 rounded-control border border-border px-[9px] text-left text-[11.5px] font-medium text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface-2 hover:text-text"
          >
            <Plus aria-hidden size={14} className="shrink-0 text-text-3" />
            <span className="truncate">{accounts.length === 0 ? 'Connect an account' : 'Connect another account'}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function ActivitySection({ now }: { now: number }) {
  const activity = useProjectsStore((s) => s.activity);
  const status = useProjectsStore((s) => s.status.activity);
  const error = useProjectsStore((s) => s.errors.activity);
  const summaries = useProjectsStore((s) => s.summaries);
  const projects = useProjectsStore((s) => s.projects);
  const accounts = useAccountsStore((s) => s.accounts);
  const navigate = useUiStore((s) => s.navigate);

  // "Connected <alias>" is written when the sign-in succeeds, before Name this account: name a still-connected account by its alias.
  const entryText = (e: ActivityEntry) => {
    const account = e.kind === 'account_connected' && e.accountId ? accounts.find((a) => a.id === e.accountId) : undefined;
    return account && e.text.startsWith('Connected ') ? `Connected ${account.alias}` : e.text;
  };

  const target = (e: ActivityEntry) => {
    if (e.conversationId && summaries.some((s) => s.conversation.id === e.conversationId)) {
      return () => navigate({ name: 'session', conversationId: e.conversationId!, tab: 'chat' });
    }
    if (e.projectId && projects.some((p) => p.id === e.projectId)) return () => navigate({ name: 'workspace', projectId: e.projectId! });
    if (e.accountId && (e.kind === 'account_connected' || e.kind === 'limit_hit')) return () => navigate({ name: 'accounts' });
    return undefined;
  };

  return (
    <section aria-labelledby="home-activity-title" className="flex min-h-0 flex-col">
      <div className="flex h-[38px] shrink-0 items-center border-y border-border px-3.5">
        <h2 id="home-activity-title" className="text-[12px] font-semibold text-text-2">
          Recent activity
        </h2>
      </div>
      <div className="flex flex-col gap-1 px-2 py-2">
        {status === 'loading' && activity.length === 0 && (
          <div className="flex flex-col gap-3 px-1.5 py-1" aria-busy="true" aria-label="Loading activity">
            <Skeleton lines={2} height={9} />
            <Skeleton lines={2} height={9} />
          </div>
        )}
        {status === 'error' && activity.length === 0 && (
          <p role="alert" className="flex items-start gap-2 px-1.5 py-1 text-[11.5px] text-text-2">
            <CircleAlert aria-hidden size={13} className="mt-px shrink-0 text-error" />
            <span>Couldn't load activity. <span className="text-text-3">{error}</span></span>
          </p>
        )}
        {status === 'ready' && activity.length === 0 && <p className="px-1.5 py-1 text-[11.5px] text-text-3">Nothing yet. Sessions, commits and account changes show up here.</p>}
        {activity.slice(0, 12).map((e) => {
          const { icon: Icon, className } = ACTIVITY_ICONS[e.kind] ?? ACTIVITY_ICONS.session_created;
          const go = target(e);
          const body = (
            <>
              <Icon aria-hidden size={13} strokeWidth={2} className={cn('mt-px shrink-0', className)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[11.5px] leading-[15px] break-words text-text-2">{entryText(e)}</span>
                <span className="text-[10px] leading-3 text-text-4">{timeAgo(e.ts, now, 'short')}</span>
              </span>
            </>
          );
          return go ? (
            <button key={e.id} type="button" onClick={go} className="flex w-full items-start gap-[9px] rounded-control px-1.5 py-[5px] text-left transition-colors duration-150 hover:bg-surface-2">
              {body}
            </button>
          ) : (
            <div key={e.id} className="flex items-start gap-[9px] px-1.5 py-[5px]">
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}
