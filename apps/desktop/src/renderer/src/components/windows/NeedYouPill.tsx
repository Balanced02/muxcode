// "2 need you" (DESIGN §6.20): in a session window's title bar, the other sessions waiting on the owner — a permission, a plan, a
// question, a usage limit or an error, the Inbox's Needs you (Mission Control, §6.8) — so working in one window on one desktop never
// hides that another session is stuck. The pill opens a list; choosing a session raises the window that holds it (its own, its project's,
// or the main window), which is an act of the owner and may switch desktop. Hidden when nothing needs the owner. A project window
// (DESIGN §6.21) shows it too, for the sessions outside its project: its own are in its sidebar with their marks.

import { AppWindow, ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildInbox, formatWaited, rowLine, type InboxItem } from '@shared/inbox/model';
import { cn } from '../../lib/cn';
import { showSessionWindow } from '../../lib/sessionWindows';
import { useAccountsStore } from '../../state/accountsStore';
import { useMissionStore } from '../../state/missionStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { useWindowsStore } from '../../state/windowsStore';
import { MISSION_TIME_LIMIT_CARDS } from '../mission/inbox/inboxLayout';
import { useLiveOverrides, useNowTick } from '../mission/inbox/useInboxModel';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import { AccountMonogram } from '../ui/Account';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { SESSION_TITLEBAR_COMPACT_WIDTH } from './sessionWindowLayout';

/** The Inbox's Needs you, less `exclude` (this window's own session) and `excludeProject`'s sessions (this window's own project), in the Inbox's order. */
export function useNeedsYou(exclude?: string, excludeProject?: string): InboxItem[] {
  const summaries = useProjectsStore((s) => s.summaries);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const dismissed = useMissionStore((s) => s.dismissedErrors);
  const liveOverrides = useLiveOverrides();
  const now = useNowTick(15_000);
  return useMemo(() => {
    const model = buildInbox({ summaries, liveOverrides, usage, accounts, dismissedErrors: new Set(dismissed), timeLimitCards: MISSION_TIME_LIMIT_CARDS, now });
    return (model.sections.find((s) => s.id === 'needs')?.items ?? [])
      .filter((i) => i.conversationId !== exclude && (excludeProject === undefined || i.summary.conversation.projectId !== excludeProject));
  }, [summaries, liveOverrides, usage, accounts, dismissed, now, exclude, excludeProject]);
}

/** What the session waits for, in a few words: "Wants to run npm test", "Asked a question", "Has a plan ready". */
export function needLine(item: InboxItem, now: number): string {
  const waited = item.since !== undefined ? formatWaited(item.since, now) : '';
  const tail = waited && waited !== 'now' ? ` · ${waited}` : '';
  switch (item.kind) {
    case 'permission': {
      const line = rowLine(item, { now, cwd: item.summary.conversation.cwd });
      if (line.verb === 'Bash' && line.text) return `Wants to run ${line.text}${tail}`;
      const what = [line.verb, line.text].filter(Boolean).join(' ');
      return `${what ? `Wants to use ${what}` : 'Asks for permission'}${tail}`;
    }
    case 'plan': return `Has a plan ready${tail}`;
    case 'question': return `Asked a question${tail}`;
    case 'limit': return `Hit a usage limit${tail}`;
    case 'error': return `Stopped with an error${tail}`;
    default: return `Needs you${tail}`;
  }
}

export function NeedYouPill({ exclude, excludeProject }: { exclude?: string; excludeProject?: string }) {
  const items = useNeedsYou(exclude, excludeProject);
  const [open, setOpen] = useState(false);
  const compact = useUiStore((s) => s.windowWidth < SESSION_TITLEBAR_COMPACT_WIDTH);
  if (items.length === 0) return null;
  const n = items.length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${n} ${n === 1 ? 'session needs' : 'sessions need'} you`}
          className={cn(
            'no-drag inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-warning-soft text-[11.5px] font-semibold whitespace-nowrap text-warning-text',
            'shadow-[inset_0_0_0_1px_var(--mux-warning-border)] transition-shadow duration-150 hover:shadow-[inset_0_0_0_1px_var(--mux-warning)]',
            'data-[state=open]:shadow-[inset_0_0_0_1px_var(--mux-warning)]',
            compact ? 'px-2' : 'pr-[9px] pl-2',
          )}
          data-testid="need-you-pill"
        >
          <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-warning" />
          {compact ? n : n === 1 ? '1 needs you' : `${n} need you`}
          {!compact && <ChevronDown aria-hidden size={12} strokeWidth={2.2} />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" width="auto" className="w-[320px] p-1" data-testid="need-you-list">
        <NeedYouList items={items} onPick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function NeedYouList({ items, onPick }: { items: InboxItem[]; onPick(): void }) {
  const projects = useProjectsStore((s) => s.projects);
  const accounts = useAccountsStore((s) => s.accounts);
  const popped = useWindowsStore((s) => s.popped);
  const projectsOut = useWindowsStore((s) => s.projects);
  const now = Date.now();
  return (
    <div role="menu" aria-label="Sessions that need you">
      <div className="px-2.5 pt-2 pb-1.5 text-[10.5px] leading-[14px] font-semibold tracking-[0.06em] text-text-3 uppercase">
        {items.length} {items.length === 1 ? 'session needs' : 'sessions need'} you
      </div>
      {items.map((item) => {
        const c = item.summary.conversation;
        const project = projects.find((p) => p.id === c.projectId);
        const account = accounts.find((a) => a.id === item.accountId);
        return (
          <button
            key={item.conversationId}
            type="button"
            role="menuitem"
            onClick={() => {
              onPick();
              void showSessionWindow(item.conversationId);
            }}
            className="flex w-full items-start gap-2.5 rounded-[7px] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
            data-testid="need-you-row"
            data-conversation-id={item.conversationId}
          >
            <SessionStatusMark summary={item.summary} kind={item.kind === 'limit' ? 'limited' : 'awaiting'} className="mt-[3px]" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[12.5px] font-semibold text-text">{c.title}</span>
                {project && <span className="shrink-0 text-[11.5px] text-text-3">{project.name}</span>}
              </span>
              <span className="truncate text-[11.5px] text-text-3">{needLine(item, now)}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              {account && <AccountMonogram account={account} size={16} decorative />}
              <span className="text-[10.5px] text-text-4">
                {popped.includes(item.conversationId) ? 'Own window' : projectsOut.includes(c.projectId) ? 'Project window' : 'Main window'}
              </span>
            </span>
          </button>
        );
      })}
      <div className="-mx-1 mt-1 -mb-1 flex items-center gap-2 border-t border-border bg-elevated-footer px-3 py-2 text-[11px] leading-[1.4] text-text-3">
        <AppWindow aria-hidden size={13} className="shrink-0" />
        Choosing one brings its window forward
      </div>
    </div>
  );
}
