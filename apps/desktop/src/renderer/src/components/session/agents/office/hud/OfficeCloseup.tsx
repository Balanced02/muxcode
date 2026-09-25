// The Night shift close-up (DESIGN §6.1 "Agents view styles"; night-shift closeup.png): the camera looks over the agent's shoulder at
// its screen, and once it has settled a crisp DOM monitor is laid exactly over the Screen mesh with a CSS matrix3d (quadToMatrix3d),
// so the code is sharp text, not a texture. It shows the same rows the texture paints (screenLines), from the same ScreenModel.
//
// Glass chrome: "← Office", a breadcrumb (scope / phase / agent), the state, elapsed time and LIVE, previous / next desk, "Open
// transcript" (the tab's read-only transcript drawer) and, only for a standalone live chat agent, Stop agent behind a confirmation.
// Bottom right, ACTIVITY: the agent's recent calls from its own transcript, the tool-call count from the task, a tests line only
// when its output carried a runner's summary, and its tokens. The sample's "Follow edits", context meter and "next: hand off" have
// no data behind them and are not here. Esc (useEscapeToClose, in OfficeView) and "← Office" return to the room.

import { ArrowLeft, Ban, ChevronLeft, ChevronRight, CircleCheck, CircleStop, CircleX, MessagesSquare } from 'lucide-react';
import { useState, type Ref } from 'react';
import type { AgentToolStatus } from '@shared/transcript/agentActivity';
import { cn } from '../../../../../lib/cn';
import { ConfirmDialog } from '../../../../home/ConfirmDialog';
import { Button } from '../../../../ui/Button';
import { IconButton } from '../../../../ui/IconButton';
import { Kbd } from '../../../../ui/Kbd';
import { Spinner } from '../../../../ui/Spinner';
import { agoText, formatAgentTokens, lineText, testText, type AgentNode, type AgentsScope } from '@shared/agents/viewModel';
import { NodeMonogram, StateDot, StatePill, agentStyle } from '../../graph/agentVisuals';
import { MonitorScreen } from '../../monitor/MonitorScreen';
import { SCREEN_H, SCREEN_ROWS, SCREEN_W } from '../../monitor/screenGeometry';
import { screenLines } from '../../monitor/screenLines';
import { tagClock } from '../officeModel';
import { quadToMatrix3d, type Point } from '../quadToMatrix3d';
import { GLASS } from './OfficeHud';

/** The DOM monitor's own size: the texture's canvas (manifest `desk.screen.canvas`), so both lay out alike. */
const MONITOR_W = SCREEN_W;
const MONITOR_H = SCREEN_H;
const RECENT_MAX = 5;

const TONE_TEXT: Record<AgentNode['tone'], string> = {
  active: 'text-primary-text', warning: 'text-warning-text', queued: 'text-text-3', success: 'text-success-text', error: 'text-error-text', muted: 'text-text-3',
};

/** Keeps a path's end (its file name): "…/berths/schedule.ts". */
const startEllipsis = (s: string, n: number) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);

function CallStatus({ status }: { status: AgentToolStatus }) {
  if (status === 'running') return <Spinner size={12} className="text-primary" />;
  if (status === 'ok') return <CircleCheck size={12} aria-label="done" className="text-success" />;
  if (status === 'denied') return <Ban size={12} aria-label="denied" className="text-warning" />;
  return <CircleX size={12} aria-label="failed" className="text-error" />;
}

/** Screens whose title bar names what they work on (a path, a command, a pattern, a domain, a query), as the texture does. */
const TITLED: ReadonlySet<AgentNode['screen']['kind']> = new Set(['edit', 'bash', 'read', 'search', 'tool', 'web', 'websearch']);

/** The crisp monitor: the texture's layout (64 px title bar, SCREEN_ROWS 28 px rows, 44 px footer) as DOM text. */
function StageMonitor({ node, now }: { node: AgentNode; now: number }) {
  const lines = screenLines(node.screen, SCREEN_ROWS, now);
  const titled = TITLED.has(node.screen.kind);
  const clock = node.live && node.counters.elapsedMs != null ? tagClock(node.counters.elapsedMs) : '';
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-terminal" style={agentStyle(node.color)}>
      <div className="flex h-16 shrink-0 items-center gap-4 border-b-2 border-border-soft bg-inset px-7">
        <NodeMonogram node={node} size={32} />
        <span className="shrink-0 text-[24px] font-semibold text-text">{node.name}</span>
        <StateDot tone={node.tone} className="size-3" />
        <span className={cn('shrink-0 text-[20px] font-medium', TONE_TEXT[node.tone])}>{node.stateLabel}</span>
        <span className="flex-1" />
        {titled && <span className="min-w-0 truncate font-mono text-[18px] text-text-3">{startEllipsis(lines.bar.title, 44)}</span>}
      </div>
      <MonitorScreen screen={node.screen} size="stage" now={now} bar={false} className="min-h-0 flex-1" />
      <div className="flex h-11 shrink-0 items-center gap-3 border-t-2 border-border-soft bg-inset px-6 font-mono text-[18px] text-text-3">
        <span className="min-w-0 flex-1 truncate">{lines.footer}</span>
        {clock && <span className="shrink-0 tabular">{clock}</span>}
      </div>
    </div>
  );
}

export interface OfficeCloseupProps {
  node: AgentNode;
  scope: AgentsScope;
  /** The Screen's projected corners (hudStore), once the camera has settled. */
  quad?: [Point, Point, Point, Point];
  /** The camera has arrived: the DOM monitor may appear. */
  settled: boolean;
  now: number;
  onBack(): void;
  onPrev?(): void;
  onNext?(): void;
  onOpenTranscript(): void;
  onStop(taskId: string): Promise<void>;
  backRef?: Ref<HTMLButtonElement>;
  /** A narrow stage: the breadcrumb shows only the agent, Open transcript and Stop are icon buttons, no esc hint. */
  compact?: boolean;
}

export function OfficeCloseup({ node, scope, quad, settled, now, onBack, onPrev, onNext, onOpenTranscript, onStop, backRef, compact }: OfficeCloseupProps) {
  // The Stop confirmation belongs to the agent it was opened for: the close-up stays mounted while it steps between desks, so a
  // plain boolean would carry an open "Stop agent?" over to the next agent, and its Stop would stop that one instead.
  const [confirmingKey, setConfirmingKey] = useState<string>();
  const confirming = confirmingKey === node.key;
  const setConfirming = (open: boolean) => setConfirmingKey(open ? node.key : undefined);
  const matrix = settled && quad ? quadToMatrix3d(MONITOR_W, MONITOR_H, quad) : undefined;
  const act = node.activity;
  const recent = [...(act?.recent ?? [])].reverse().slice(0, RECENT_MAX);
  const liveNow = node.live && (act?.state === 'tool' || act?.state === 'thinking');
  // A running clock is for a live agent (as on the monitor's footer): a finished one says "Finished in 48s" on its screen, and a
  // floored "00:47" beside it read as a disagreement.
  const elapsed = node.live && node.counters.elapsedMs != null ? tagClock(node.counters.elapsedMs) : undefined;
  const phase = node.phaseTitle ? `${node.phaseIndex != null ? `Phase ${node.phaseIndex + 1} · ` : ''}${node.phaseTitle}` : undefined;
  const calls = node.counters.toolCalls;

  return (
    <div className="pointer-events-none absolute inset-0" data-testid="office-closeup" data-node-key={node.key} style={agentStyle(node.color)}>
      {matrix && (
        <div
          aria-hidden
          className="absolute top-0 left-0 origin-top-left animate-fade-in"
          style={{ width: MONITOR_W, height: MONITOR_H, transform: matrix }}
          data-testid="office-closeup-monitor"
        >
          <StageMonitor node={node} now={now} />
        </div>
      )}

      {/* A labelled group, not role="toolbar": its controls are separate Tab stops and Left/Right step between desks, which is not
          the ARIA toolbar pattern (one Tab stop, arrows moving between the controls). */}
      <div
        role="group"
        aria-label={`Close-up: ${node.name}`}
        className={cn(GLASS, 'pointer-events-auto absolute top-3 right-3 left-3 flex h-12 items-center gap-2.5 rounded-[12px] px-2 text-[12px]')}
      >
        <Button ref={backRef} size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack} data-testid="office-back">
          Office
        </Button>
        {/* The scope gives way first, then the phase; the agent's name keeps its room. */}
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-text-3">
          {!compact && (
            <>
              <span className="min-w-0 shrink-[4] truncate">{scope.title}</span>
              <span aria-hidden>/</span>
              {phase && (
                <>
                  <span className="min-w-0 shrink-[2] truncate whitespace-nowrap">{phase}</span>
                  <span aria-hidden>/</span>
                </>
              )}
            </>
          )}
          <NodeMonogram node={node} size={20} />
          <span className="min-w-[4rem] truncate font-semibold text-text" aria-current="page">{node.name}</span>
        </nav>
        <StatePill state={node.state} tone={node.tone} label={node.stateLabel} />
        {elapsed && <span className="shrink-0 font-mono text-[11px] text-text-3 tabular" aria-label={`Elapsed ${elapsed}`}>{elapsed}</span>}
        <span className="sr-only">{lineText(node.line)}</span>
        <span className="flex-1" />
        {liveNow && (
          <span className="flex shrink-0 items-center gap-1 text-[10.5px] font-semibold tracking-[0.04em] text-primary-text">
            <span aria-hidden className="mux-live-pulse size-1.5 rounded-full bg-primary" />
            LIVE
          </span>
        )}
        <div role="group" aria-label="Other desks" className="flex shrink-0 items-center">
          <IconButton icon={ChevronLeft} label="Previous desk" size="sm" onClick={onPrev} disabled={!onPrev} />
          <IconButton icon={ChevronRight} label="Next desk" size="sm" onClick={onNext} disabled={!onNext} />
        </div>
        {compact ? (
          <IconButton icon={MessagesSquare} label="Open transcript" size="sm" variant="outline" onClick={onOpenTranscript} disabled={!node.openable} data-testid="office-transcript" />
        ) : (
          <Button size="sm" variant="secondary" icon={MessagesSquare} onClick={onOpenTranscript} disabled={!node.openable} data-testid="office-transcript">
            Open transcript
          </Button>
        )}
        {node.stoppable && (compact ? (
          <IconButton icon={CircleStop} label="Stop agent" size="sm" variant="outline" iconClassName="text-error" onClick={() => setConfirming(true)} data-testid="office-stop" />
        ) : (
          <Button size="sm" variant="danger" icon={CircleStop} onClick={() => setConfirming(true)} data-testid="office-stop">
            Stop agent
          </Button>
        ))}
        {!compact && <Kbd className="shrink-0">esc</Kbd>}
      </div>

      <section
        aria-label="Activity"
        className={cn(GLASS, 'pointer-events-auto absolute right-3 bottom-3 flex w-[380px] max-w-[calc(100%-24px)] flex-col gap-2.5 rounded-[12px] p-4')}
        data-testid="office-closeup-activity"
      >
        <h3 className="flex items-center justify-between text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase">
          Activity
          {calls != null && <span className="font-mono font-normal tracking-normal normal-case text-text-4">{calls} tool {calls === 1 ? 'call' : 'calls'}</span>}
        </h3>
        {recent.length === 0 ? (
          <p className="text-[11.5px] text-text-4">{act ? 'No tool calls yet.' : node.screen.kind === 'prose' ? node.screen.text : 'No transcript seen for this agent yet.'}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {recent.map((c) => (
              <li key={c.toolUseId} className="flex min-w-0 items-center gap-2 text-[11.5px]">
                <span className="shrink-0"><CallStatus status={c.status} /></span>
                <span className="w-[52px] shrink-0 font-medium text-text-2">{c.tool}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-3" title={c.target}>{c.target}</span>
                <span className="shrink-0 font-mono text-[10px] text-text-4 tabular">{agoText(c.endedAt ?? c.at, now)}</span>
              </li>
            ))}
          </ul>
        )}
        {(node.test || node.counters.tokens != null) && (
          <div className="flex items-center justify-between gap-3 border-t border-border-soft pt-2 font-mono text-[10.5px] text-text-3">
            {node.test ? (
              <span className={node.test.failed > 0 ? 'text-error-text' : 'text-success-text'}>
                {node.test.framework} · {testText(node.test)}
              </span>
            ) : <span />}
            {node.counters.tokens != null && <span className="tabular">{formatAgentTokens(node.counters.tokens)} tok</span>}
          </div>
        )}
      </section>

      {node.stoppable && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Stop agent?"
          confirmLabel="Stop"
          tone="danger"
          onConfirm={() => onStop(node.taskId)}
        >
          Stopping <span className="font-medium text-text">{node.name}</span> ends it now. Work it has already finished is kept.
        </ConfirmDialog>
      )}
    </div>
  );
}
