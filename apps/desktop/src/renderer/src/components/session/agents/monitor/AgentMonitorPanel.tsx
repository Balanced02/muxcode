// The big monitor for one agent (DESIGN §6.1 "Agents view styles"; graph-2d closeup.png), opened from a Graph card. Live monitor:
// the call on screen at full size — an edit as a real diff, a command with its output tail and test line, a read as an editor over the
// lines main read from disk (or why they are hidden; never invented), a search panel, a results page, a web fetch's browser frame —
// beside NOW / ACTIVITY / TESTS / DETAILS. Transcript: the agent's read-only transcript, fetched when opened, on Refresh, and once
// when the agent stops being live (never polled).
//
// Read-only: the only action is Stop, and only for a standalone live chat agent (a workflow has one Stop, in the header). Esc
// closes it (useEscapeToClose, captured so it never reaches the session) and focus goes back to the card.

import { ChevronLeft, ChevronRight, CircleStop, Eye, MessagesSquare, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { formatElapsed } from '@shared/format';
import { cn } from '../../../../lib/cn';
import { ConfirmDialog } from '../../../home/ConfirmDialog';
import { Button } from '../../../ui/Button';
import { SegmentedControl } from '../../../ui/Controls';
import { DiffView } from '../../../ui/DiffView';
import { IconButton } from '../../../ui/IconButton';
import { Kbd } from '../../../ui/Kbd';
import { agoText, formatAgentTokens, type AgentNode, type ScreenModel } from '@shared/agents/viewModel';
import { NodeMonogram, StatePill, agentStyle, nodeMetaParts } from '../graph/agentVisuals';
import { AgentTranscriptBody } from './AgentTranscriptBody';
import { hunksToPatch } from './hunksToPatch';
import { MonitorScreen } from './MonitorScreen';
import { MonitorSidebar } from './MonitorSidebar';
import { LargePlacard } from './Placard';
import { readHiddenPlacard, readMeterOf, readRangeText, screenLines } from './screenLines';

export interface AgentMonitorPanelProps {
  conversationId: string;
  node: AgentNode;
  now: number;
  /** The panel's own width (the sidebar stacks under the monitor below 1100 px). */
  width: number;
  onClose(): void;
  onPrev?(): void;
  onNext?(): void;
  onStop(taskId: string): Promise<void>;
}

type Tab = 'live' | 'transcript';

/** The large monitor body for the call on screen. */
function LargeMonitor({ screen, now }: { screen: ScreenModel; now: number }) {
  if (screen.kind === 'edit') {
    const n = screen.hunks.length;
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-terminal" data-testid="monitor-large" data-screen="edit">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-soft bg-inset px-3 font-mono text-[11.5px]">
          <span className="min-w-0 flex-1 truncate text-text-2" title={screen.path}>{screen.path}</span>
          <span className="shrink-0 text-success-text">+{screen.additions}</span>
          <span className="shrink-0 text-error-text">−{screen.deletions}</span>
          {n > 1 && <span className="shrink-0 rounded-[5px] border border-border px-1.5 text-[10.5px] text-text-3">hunk {n} of {n}</span>}
          {screen.running && <span className="shrink-0 text-[10.5px] text-primary-text">writing…</span>}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <DiffView patch={hunksToPatch(screen.path, screen.hunks)} header={false} collapseAfter={0} className="rounded-none border-0" />
          {screen.truncated && <p className="px-3 py-2 text-[11px] text-text-4">The preview keeps the first lines of the change.</p>}
        </div>
      </div>
    );
  }
  // A read with its lines from disk is an editor (the default branch below); without them, a centred card: why they are hidden,
  // "Reading…" while main looks, or the path and range alone.
  if (screen.kind === 'read' && screen.content?.state !== 'lines') {
    const { startLine, endLine, totalLines, content } = screen;
    const range = readRangeText(screen);
    const meter = totalLines && startLine != null ? { left: ((startLine - 1) / totalLines) * 100, width: (((endLine ?? startLine) - startLine + 1) / totalLines) * 100 } : undefined;
    const hidden = content?.state === 'hidden' ? content.reason : undefined;
    if (hidden) {
      // Hidden: the placard — the path, why (MuxCode's rule, not a guess about the file), the range and where it sits in the file.
      const c = readHiddenPlacard(hidden);
      const where = readMeterOf(screen);
      return (
        <div className="flex min-h-0 flex-1 rounded-card border border-border bg-terminal" data-testid="monitor-large" data-screen="read" data-read={`hidden:${hidden}`}>
          <LargePlacard
            c={{ icon: c.icon, tone: 'muted', title: screen.path, titleMono: true, text: c.text, ...(c.detail ? { detail: c.detail } : {}), ...(where ? { meter: where } : {}) }}
            className="min-h-0 flex-1 p-6"
            textProps={{ 'data-testid': 'read-hidden', 'data-reason': hidden }}
          >
            <span className="mt-1 font-mono text-[12px] text-text-3">{range}</span>
          </LargePlacard>
        </div>
      );
    }
    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-card border border-border bg-terminal p-6 text-center"
        data-testid="monitor-large"
        data-screen="read"
      >
        <span className="max-w-full truncate font-mono text-[13px] text-text">{screen.path}</span>
        <span className="text-[12px] text-text-3">{range}</span>
        {meter && (
          <span aria-hidden className="relative h-1.5 w-full max-w-[320px] overflow-hidden rounded-full bg-surface-3">
            <span className="absolute inset-y-0 rounded-full bg-[var(--agent-c)]" style={{ left: `${meter.left}%`, width: `${Math.max(1, meter.width)}%` }} />
          </span>
        )}
        <span className="text-[11px] text-text-4">{screen.running ? 'Reading…' : "Reading. The file's contents are not shown here."}</span>
      </div>
    );
  }
  const footer = screenLines(screen, 40, now).footer;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-border" data-testid="monitor-large" data-screen={screen.kind}>
      <MonitorScreen screen={screen} size="large" now={now} className="min-h-0 flex-1" />
      {footer && <div className="shrink-0 border-t border-border-soft bg-inset px-3 py-1.5 font-mono text-[11px] text-text-3">{footer}</div>}
    </div>
  );
}

export function AgentMonitorPanel({ conversationId, node, now, width, onClose, onPrev, onNext, onStop }: AgentMonitorPanelProps) {
  const [tab, setTab] = useState<Tab>('live');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const wasLive = useRef(node.live);
  const narrow = width > 0 && width < 1100;

  // A new agent opens on its live monitor.
  useEffect(() => setTab('live'), [node.key]);

  // The transcript refetches once when the agent stops being live (its last records are in), never on a timer.
  useEffect(() => {
    if (wasLive.current && !node.live) setReload((r) => r + 1);
    wasLive.current = node.live;
  }, [node.live]);

  const meta = [
    ...nodeMetaParts(node),
    node.timing.startedAt != null ? `started ${agoText(node.timing.startedAt, now)}` : undefined,
    node.counters.tokens != null ? `${formatAgentTokens(node.counters.tokens)} tokens` : undefined,
  ].filter(Boolean).join(' · ');
  const liveNow = node.live && (node.activity?.state === 'tool' || node.activity?.state === 'thinking');

  const onNavKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' && onPrev) {
      e.preventDefault();
      onPrev();
    } else if (e.key === 'ArrowRight' && onNext) {
      e.preventDefault();
      onNext();
    }
  };

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-border bg-bg light:border-border-strong"
      aria-label={`Monitor: ${node.name}`}
      style={agentStyle(node.color)}
      data-testid="monitor-panel"
      data-node-key={node.key}
    >
      <header className="flex h-[62px] shrink-0 items-center gap-3 border-b border-border px-4">
        <NodeMonogram node={node} size={32} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="min-w-0 truncate text-[15px] font-semibold text-text">{node.name}</h2>
            <StatePill state={node.state} tone={node.tone} label={node.stateLabel} />
            {liveNow && (
              <span className="flex shrink-0 items-center gap-1 text-[10px] font-semibold tracking-[0.04em] text-primary-text">
                <span aria-hidden className="mux-live-pulse size-1.5 rounded-full bg-primary" />
                LIVE
              </span>
            )}
          </div>
          {meta && <span className="truncate font-mono text-[10.5px] text-text-4">{meta}</span>}
        </div>
        <SegmentedControl<Tab>
          size="sm"
          aria-label="Monitor"
          value={tab}
          onValueChange={setTab}
          options={[
            { value: 'live', label: <span className="inline-flex items-center gap-1.5"><Eye size={12} aria-hidden />Live monitor</span> },
            { value: 'transcript', label: <span className="inline-flex items-center gap-1.5"><MessagesSquare size={12} aria-hidden />Transcript</span> },
          ]}
        />
        <div role="group" aria-label="Other agents" className="flex items-center" onKeyDown={onNavKey}>
          <IconButton icon={ChevronLeft} label="Previous agent" size="sm" onClick={onPrev} disabled={!onPrev} />
          <IconButton icon={ChevronRight} label="Next agent" size="sm" onClick={onNext} disabled={!onNext} />
        </div>
        {node.stoppable && (
          <Button size="sm" variant="danger" icon={CircleStop} onClick={() => setConfirming(true)} data-testid="monitor-stop">
            Stop
          </Button>
        )}
        <IconButton icon={X} label="Close monitor" size="sm" onClick={onClose} data-testid="monitor-close" />
      </header>

      {tab === 'live' ? (
        <div className={cn('flex min-h-0 flex-1', narrow ? 'flex-col overflow-y-auto' : 'flex-row')} data-testid="monitor-live">
          <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col p-4', narrow && 'min-h-[320px]')}>
            <LargeMonitor screen={node.screen} now={now} />
          </div>
          <MonitorSidebar node={node} now={now} stacked={narrow} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="monitor-transcript">
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-soft px-4 text-[11.5px] text-text-3">
            Read-only transcript
            <span className="flex-1" />
            <IconButton icon={RotateCw} label="Refresh" size="sm" loading={loading} onClick={() => setReload((r) => r + 1)} />
          </div>
          {node.openable ? (
            <AgentTranscriptBody
              conversationId={conversationId}
              target={{ taskId: node.taskId, agentId: node.agentId, runId: node.runId }}
              reloadToken={reload}
              onStatus={(s) => setLoading(s === 'loading')}
            />
          ) : (
            <p className="p-6 text-[12px] text-text-3">This agent has not started, so it has no transcript yet.</p>
          )}
        </div>
      )}

      <footer className="flex h-10 shrink-0 items-center gap-3 border-t border-border px-4 text-[11.5px] text-text-3">
        <Eye size={13} aria-hidden />
        <span>{node.live ? 'Read-only · watching live' : 'Read-only'}</span>
        {node.counters.elapsedMs != null && <span className="font-mono text-[10.5px] text-text-4">{formatElapsed(node.counters.elapsedMs)}</span>}
        <span className="flex-1" />
        <span className="flex items-center gap-1.5">
          <Kbd>esc</Kbd>
          Back to graph
        </span>
      </footer>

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
    </section>
  );
}
