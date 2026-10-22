// The main window's card for a session that is out in a window of its own (DESIGN §6.20, direction B · Explicit, sample png/b-4): the
// main window never shows a popped session a second time — no transcript, composer, terminal or browser of it is mounted here — so
// every way of opening that session in the main window (its row, a Mission Control card, the palette, a link, Back) lands on this card.
// It keeps the session's live status in view: what it waits for (a permission, a plan, a question, a limit, an error), or that it is
// working or idle, with its project, branch and account. Only the card's buttons act: [Show window] raises the window that holds it (an
// act of the owner, so macOS may switch to that window's desktop) and [Move back here] closes that window the guarded way, which puts
// the session back here. Nothing else on this card, and no key pressed in the main window, ever switches desktop.
// A session archived or deleted while it is out, whose window stays open for its unsaved edits (DESIGN §6.20 "Gone"), gives nothing
// back: its card says so, and offers only [Show window] — no [Move back here], and no "Closing that window brings it back here".
// A session out on its own whose project is out too (DESIGN §6.21), seen from the main window, goes back to its project's window, not
// here: the card says so, and offers only [Show window].

import { AppWindow, GitBranch } from 'lucide-react';
import { useMemo } from 'react';
import { classify, rowLine, rowTime, sinceOf, type InboxItem } from '@shared/inbox/model';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { moveBackHere, showSessionWindow } from '../../lib/sessionWindows';
import { useAccount, useAccountsStore } from '../../state/accountsStore';
import { useMissionStore } from '../../state/missionStore';
import { isProjectWindow } from '../../lib/windowMode';
import { useProject, useSummary } from '../../state/projectsStore';
import { useIsProjectOut } from '../../state/windowsStore';
import { useSessionStore } from '../../state/sessionStore';
import { useUsageStore } from '../../state/usageStore';
import { MISSION_TIME_LIMIT_CARDS } from '../mission/inbox/inboxLayout';
import { useNowTick } from '../mission/inbox/useInboxModel';
import { requestTitle } from '../session/permissionDecisions';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { ProviderMark } from '../ui/Surfaces';
import { providerOfSession } from '../../lib/provider';
import { useSessionGone, useWindowConversation } from './SessionWindowShell';
import { AppWindowArrowIn } from './windowIcons';

type Tone = 'warning' | 'error' | 'success' | 'purple' | 'muted';

/** What the card says about the session's state: the label over the live box, its tone, and the line under it (headline, detail). */
export interface PoppedStatus {
  label: string;
  tone: Tone;
  /** How long it has waited ("2m"), or the card time; '' when unknown. */
  time: string;
  headline?: string;
  /** A second line in mono (the command a permission would run). */
  detail?: string;
  /** It waits on the owner: the card's footer says where to act ("Answer it in its window"). */
  needsYou: boolean;
  /** The footer's words when it waits on the owner. */
  hint?: string;
}

/**
 * The card's status from the Inbox's classification of the session (one rule for both, @shared/inbox/model), in the words of the agent
 * it runs on (`provider`, providerOfSession): a Grok request asks "Allow Grok to use Write?" as its permission card does (DESIGN §6.22).
 */
export function poppedStatus(item: InboxItem, now: number, provider: AgentProvider = 'claude'): PoppedStatus {
  const line = rowLine(item, { now, cwd: item.summary.conversation.cwd });
  const time = rowTime(item, now);
  const agent = PROVIDER_CAPS[provider].name;
  switch (item.kind) {
    case 'permission':
      return {
        label: 'Awaiting you · permission', tone: 'warning', time, needsYou: true, hint: 'Answer it in its window',
        headline: item.request ? requestTitle(item.request, provider) : `${agent} asks for permission`, detail: line.text || undefined,
      };
    case 'plan':
      return { label: 'Awaiting you · plan', tone: 'warning', time, needsYou: true, hint: 'Answer it in its window', headline: `${agent} has a plan ready`, detail: undefined };
    case 'question':
      return { label: 'Awaiting you · question', tone: 'warning', time, needsYou: true, hint: 'Answer it in its window', headline: line.text || `${agent} asked a question` };
    case 'limit':
      return { label: 'Hit a usage limit', tone: 'warning', time, needsYou: true, hint: 'Continue it in its window', headline: line.text || undefined };
    case 'error':
      return { label: 'Stopped with an error', tone: 'error', time, needsYou: true, hint: 'Reply in its window', headline: undefined, detail: line.text || undefined };
    case 'review':
      return { label: 'Ready to review', tone: 'purple', time, needsYou: false, headline: `Finished · ${line.text}${line.tail ? ` ${line.tail}` : ''}` };
    case 'running':
      return { label: 'Working', tone: 'success', time, needsYou: false, detail: line.text || undefined };
    case 'scheduled':
      return { label: 'Resume scheduled', tone: 'muted', time, needsYou: false, headline: line.text || undefined };
    case 'idle':
    default: {
      const text = line.text.replace(/^Idle( · )?/, '');
      return { label: 'Idle', tone: 'muted', time, needsYou: false, headline: text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined };
    }
  }
}

const DOT: Record<Tone, string> = {
  warning: 'bg-warning', error: 'bg-error', success: 'animate-shimmer bg-success', purple: 'bg-purple', muted: 'bg-text-3/70 light:bg-text-4',
};
const LABEL: Record<Tone, string> = {
  warning: 'text-warning-text', error: 'text-error-text', success: 'text-success-text', purple: 'text-purple-text', muted: 'text-text-3',
};

/** The session's classification, from the same live state the Inbox reads (this window's, else the summary's), re-read every 15 s. */
export function usePoppedItem(conversationId: string): InboxItem | undefined {
  const summary = useSummary(conversationId);
  const live = useSessionStore((s) => s.sessions[conversationId]?.live);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const dismissed = useMissionStore((s) => s.dismissedErrors);
  const now = useNowTick(15_000);
  return useMemo(() => {
    if (!summary) return undefined;
    const item = classify(summary, live ?? summary.live, { accounts, usage, dismissedErrors: new Set(dismissed), timeLimitCards: MISSION_TIME_LIMIT_CARDS, now });
    return { ...item, since: sinceOf(item, usage) };
  }, [summary, live, accounts, usage, dismissed, now]);
}

/** The agent a classified session runs on (its live state's tag, its latest segment, else its account's): the card's mark and words. */
export function usePoppedProvider(item: InboxItem | undefined): AgentProvider {
  const account = useAccount(item?.accountId);
  return providerOfSession(item?.live, item?.summary.conversation, account);
}

export function PoppedPlaceholder({ conversationId }: { conversationId: string }) {
  const summary = useSummary(conversationId);
  const item = usePoppedItem(conversationId);
  const provider = usePoppedProvider(item);
  const now = Date.now();
  const status = item ? poppedStatus(item, now, provider) : undefined;
  // Archived or deleted while out (no longer listed once the list has loaded, or archived as this window knows it): its window is open
  // only for its unsaved edits, and it keeps the name this window last knew.
  const gone = useSessionGone(conversationId) !== null;
  const known = useWindowConversation(conversationId);
  const title = (gone ? known : summary?.conversation)?.title.trim();
  // Its project is out in a window of its own: that is where it goes back, not this (main) window.
  const project = useProject(summary?.conversation.projectId);
  const homeElsewhere = useIsProjectOut(summary?.conversation.projectId) && !isProjectWindow();
  const heading = gone
    ? (title ? `“${title}” is no longer open in MuxCode` : 'This session is no longer open in MuxCode')
    : (title ? `“${title}” is in its own window` : 'This session is in its own window');

  return (
    <main
      className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
      data-testid="popped-placeholder"
      data-conversation-id={conversationId}
      {...(gone ? { 'data-gone': 'true' } : {})}
    >
      <section aria-label={heading} className="w-full max-w-[610px] overflow-hidden rounded-[14px] border border-border bg-surface shadow-float">
        <div className="flex items-start gap-3.5 px-5 pt-[18px] pb-3.5">
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-card bg-primary-soft text-primary-text shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_30%,transparent)]"
          >
            <AppWindow size={20} strokeWidth={1.8} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <h2 className="text-[15px] leading-[1.35] font-semibold text-text">{heading}</h2>
            <p className="mt-1 text-[12.5px] leading-[1.55] text-text-2" data-testid="popped-lede">
              {gone
                ? 'It was archived or deleted while it was out. Its window stays open for its unsaved edits, and nothing of it comes back here. Archived sessions are in Settings › Storage.'
                : homeElsewhere
                  ? `Its chat, files, terminals and browser are there. Closing that window brings it back to ${project?.name.trim() ? `${project.name.trim()}’s` : 'its project’s'} window.`
                  : 'Its chat, files, terminals and browser are there. Closing that window brings it back here.'}
            </p>
          </div>
        </div>

        {status && <PoppedStatusBox conversationId={conversationId} status={status} />}

        <div className="flex flex-wrap items-center gap-2 px-5 pt-3.5 pb-4">
          <Button variant="primary" icon={AppWindow} onClick={() => void showSessionWindow(conversationId)} data-testid="popped-show-window">
            Show window
          </Button>
          {!gone && !homeElsewhere && (
            <Button variant="secondary" icon={AppWindowArrowIn} onClick={() => void moveBackHere(conversationId)} data-testid="popped-move-back">
              Move back here
            </Button>
          )}
          <span className="flex-1" />
          {status?.needsYou && status.hint && <span className="text-[11.5px] text-text-3" data-testid="popped-hint">{status.hint}</span>}
        </div>
      </section>
    </main>
  );
}

/**
 * The live box under the card's heading: the session's state as the Inbox reads it — a label with its dot and how long, what it waits for,
 * then its project, branch, account and running agents. Shared with the main window's card for a session whose project is out
 * (ProjectOutPlaceholder).
 */
export function PoppedStatusBox({ conversationId, status }: { conversationId: string; status: PoppedStatus }) {
  const summary = useSummary(conversationId);
  const project = useProject(summary?.conversation.projectId);
  const item = usePoppedItem(conversationId);
  const account = useAccount(item?.accountId);
  const provider = usePoppedProvider(item);
  const agents = summary?.backgroundTasks?.running ?? 0;
  return (
    <div
      className="mx-5 flex flex-col gap-2 rounded-card border border-border-soft bg-bg px-3 py-[11px] light:border-border light:bg-surface-2"
      data-testid="popped-status"
      data-tone={status.tone}
    >
      <div className="flex items-center gap-2">
        <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', DOT[status.tone])} />
        <span className={cn('text-[10px] leading-3 font-semibold tracking-[0.06em] uppercase', LABEL[status.tone])}>{status.label}</span>
        <span className="flex-1" />
        {status.time && <span className="font-mono text-[11px] text-text-3">{status.time}</span>}
      </div>
      {status.headline && (
        <div className="flex min-w-0 items-center gap-2">
          <ProviderMark provider={provider} size={16} className="shrink-0" />
          <span className="truncate text-[12.5px] font-semibold text-text">{status.headline}</span>
        </div>
      )}
      {status.detail && (
        <div className={cn('truncate font-mono text-[11px] text-text-2', status.headline && 'pl-6')} title={status.detail}>{status.detail}</div>
      )}
      <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-text-3', (status.headline || status.detail) && 'pl-6')}>
        {project && <span>{project.name}</span>}
        {summary?.branch && (
          <>
            <span aria-hidden className="text-text-4">·</span>
            <span className="flex items-center gap-1 font-mono">
              <GitBranch aria-hidden size={11} strokeWidth={2} />
              {summary.branch}
            </span>
          </>
        )}
        {account && (
          <>
            <span aria-hidden className="text-text-4">·</span>
            <span className="flex items-center gap-[5px]">
              <AccountMonogram account={account} size={16} decorative />
              <span className="font-mono">{account.alias}</span>
            </span>
          </>
        )}
        {agents > 0 && (
          <>
            <span aria-hidden className="text-text-4">·</span>
            <span>{agents} {agents === 1 ? 'agent' : 'agents'}</span>
          </>
        )}
      </div>
    </div>
  );
}
