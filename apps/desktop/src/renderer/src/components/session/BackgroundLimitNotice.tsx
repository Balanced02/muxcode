// The background time-limit notice above the composer (DESIGN §6.1 "Background time limit"; ARCHITECTURE §5.2 · §6; TF 5.8): one compact
// Banner line about the chat session's background command that is about to reach, or has just reached, Claude Code's background time
// limit. Its state and words come from @shared/agents/backgroundLimit (pickLimitNotice), the same estimate the Agents List's time bar
// reads, so the two can never disagree; its restart paths are the List row's (backgroundLimitActions).
//   soon        warning · "The dev server stops in about 5 min" · Move it to a terminal, Let it stop (no ✕: Let it stop is the dismissal)
//   stopped     neutral · "The dev server stopped at its time limit" · Run it in a terminal, Ask Claude to start it again, Show in Agents, ✕
//   in-terminal neutral · "The dev server is ready in a terminal" · press ↵ there · ✕
//   several     one line for them all · "2 background commands stop in about 5 min" · Show in Agents, ✕
// On the Chat tab only (SessionView passes it into the Composer's notice slot, or above a waiting permission card); never in Mission
// Control's reply box.

import { CircleStop, Copy, Info, SquareTerminal, Timer } from 'lucide-react';
import { useMemo } from 'react';
import {
  limitNoticeTip, limitNoticeVerb, limitTimeoutText, pickLimitNotice, restartMessage, type LimitName, type LimitNotice,
} from '@shared/agents/backgroundLimit';
import { formatClock } from '@shared/format';
import { cn } from '../../lib/cn';
import { useBackgroundLimitStore, useLimitNoticeSets } from '../../state/backgroundLimitStore';
import { useBackgroundTasks } from '../../state/backgroundStore';
import { useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { Banner } from '../ui/Surfaces';
import { Tooltip } from '../ui/Tooltip';
import { askClaudeToRestart, copyCommand, openInTerminal, terminalPath, useBashCalls } from './backgroundLimitActions';
import { useNow } from './chat/SessionContext';

export interface BackgroundLimitNoticeProps {
  conversationId: string;
  /** Why the session's account can't send now (limited, needs sign-in, switching): "Ask Claude to start it again" is disabled with it. */
  sendBlock?: string;
  className?: string;
}

/** How often the notice re-reads the clock: the countdown changes once a minute, and the notice comes within this of its 5 minutes. */
const TICK_MS = 15_000;

export function BackgroundLimitNotice({ conversationId, sendBlock, className }: BackgroundLimitNoticeProps) {
  const tasks = useBackgroundTasks(conversationId);
  const calls = useBashCalls(conversationId);
  const now = useNow(TICK_MS);
  const { dismissed, inTerminal } = useLimitNoticeSets(conversationId);
  const handoffs = useBackgroundLimitStore((s) => s.handoffs[conversationId]);
  const notice = useMemo(
    () => (tasks.length ? pickLimitNotice({ tasks, calls, now, dismissed, inTerminal }) : undefined),
    [tasks, calls, now, dismissed, inTerminal],
  );
  if (!notice) return null;
  const moved = notice.state === 'in-terminal' && handoffs?.find((h) => h.taskId === notice.task.id)?.mode === 'move';
  return <NoticeLine conversationId={conversationId} notice={notice} moved={moved} sendBlock={sendBlock} className={className} />;
}

interface NoticeLineProps {
  conversationId: string;
  notice: LimitNotice;
  /** in-terminal: the command was moved there while its background copy still runs (the tab's ↵ stops it first). */
  moved: boolean;
  sendBlock?: string;
  className?: string;
}

function NoticeLine({ conversationId, notice, moved, sendBlock, className }: NoticeLineProps) {
  const dismiss = (ids: readonly string[]) => useBackgroundLimitStore.getState().dismiss(conversationId, ids);
  const showInAgents = (taskId: string) => useUiStore.getState().showAgentsTask(conversationId, taskId);
  const common = { size: 'compact' as const, className, 'data-testid': 'limit-notice', 'data-state': notice.state };

  if (notice.state === 'several') {
    return (
      <Banner
        {...common}
        tone={notice.tone}
        icon={notice.tone === 'warning' ? Timer : CircleStop}
        title={notice.title}
        actions={<Button size="sm" variant="secondary" onClick={() => showInAgents(notice.tasks[0]!.id)}>Show in Agents</Button>}
        onDismiss={() => dismiss(notice.tasks.map((t) => t.id))}
      />
    );
  }

  const { task, call, name } = notice;
  const path = terminalPath(call);
  const title = <NoticeTitle name={name} verb={limitNoticeVerb(notice)} />;

  if (notice.state === 'in-terminal') {
    return (
      <Banner {...common} tone="info" icon={SquareTerminal} title={title} onDismiss={() => dismiss([task.id])}>
        {moved ? 'press ↵ there: the background copy stops first' : 'press ↵ there to start it'}
        <Sep />no time limit in a terminal
      </Banner>
    );
  }

  // Run / move it to a terminal, or copy a command MuxCode won't type in (it says why); nothing when the command isn't known here.
  const terminalButton = (label: string, mode: 'run' | 'move') =>
    path.kind === 'type' ? (
      <Button size="sm" variant="secondary" icon={SquareTerminal} onClick={() => call && openInTerminal({ conversationId, task, call, mode })} data-testid="limit-terminal">
        {label}
      </Button>
    ) : path.kind === 'copy' ? (
      <Tooltip content={path.why}>
        <Button size="sm" variant="secondary" icon={Copy} onClick={() => copyCommand(path.command)} data-testid="limit-copy">Copy the command</Button>
      </Tooltip>
    ) : null;
  const command = path.kind === 'none' ? undefined : path.command;

  if (notice.state === 'soon') {
    const estimate = notice.status.estimate!;
    const tip = limitNoticeTip(estimate);
    return (
      <Banner
        {...common}
        tone="warning"
        icon={Timer}
        title={title}
        detailAside={
          <Tooltip content={<TwoLines text={tip.text} detail={tip.detail} />} side="top">
            <button type="button" aria-label="About this estimate" className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-text-4 hover:text-text-2" data-testid="limit-why">
              <Info size={12} strokeWidth={2} aria-hidden />
            </button>
          </Tooltip>
        }
        actions={
          <>
            {terminalButton('Move it to a terminal', 'move')}
            <Button size="sm" variant="ghost" onClick={() => dismiss([task.id])} className="hover:bg-[color-mix(in_srgb,var(--mux-warning)_10%,transparent)]" data-testid="limit-let-stop">
              Let it stop
            </Button>
          </>
        }
      >
        {!name.mono && command && <><Mono>{command}</Mono><Sep /></>}
        {estimate.moved ? 'moved to the background' : 'started'} {formatClock(estimate.startAt)}
        <Sep />{limitTimeoutText(estimate)}
      </Banner>
    );
  }

  // stopped: neutral now — nothing is urgent any more, the notice only offers the ways back. Its three actions take more than half of the
  // widest column, so they go under the title and the command below 900 px rather than cut them both.
  const message = restartMessage(name, call?.command);
  return (
    <Banner
      {...common}
      tone="info"
      icon={CircleStop}
      title={title}
      wrapBelow="wide"
      actions={
        <>
          {terminalButton('Run it in a terminal', 'run')}
          <Tooltip
            align="end"
            content={sendBlock ?? <TwoLines text="Sends Claude this message:" detail={`“${message}” It waits in the queue if a turn is running.`} />}
          >
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={sendBlock ? true : undefined}
              className={cn(sendBlock && 'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-text-2')}
              onClick={() => {
                if (!sendBlock) void askClaudeToRestart(conversationId, task, call, name);
              }}
              data-testid="limit-ask"
            >
              Ask Claude to start it again
            </Button>
          </Tooltip>
          <Button size="sm" variant="ghost" onClick={() => showInAgents(task.id)} data-testid="limit-show">Show in Agents</Button>
        </>
      }
      onDismiss={() => dismiss([task.id])}
    >
      {!name.mono && command && <Mono>{command}</Mono>}
    </Banner>
  );
}

/** "The dev server stops in about 5 min", or "`npm run dev` stops in about 5 min" with the command in mono. */
function NoticeTitle({ name, verb }: { name: LimitName; verb: string }) {
  return name.mono ? <><Mono strong>{name.title}</Mono> {verb}</> : <>{name.title} {verb}</>;
}

function Mono({ children, strong }: { children: string; strong?: boolean }) {
  // One line of the command; the banner truncates the rest.
  const line = children.split(/\r?\n/, 1)[0];
  return <span className={cn('font-mono', strong ? 'text-[12px]' : 'text-[11px] text-text-2')}>{line}</span>;
}

function Sep() {
  return <span aria-hidden className="px-1.5 text-text-4">·</span>;
}

function TwoLines({ text, detail }: { text: string; detail: string }) {
  return (
    <span className="block">
      {text}
      <span className="mt-[3px] block font-normal text-text-3">{detail}</span>
    </span>
  );
}
