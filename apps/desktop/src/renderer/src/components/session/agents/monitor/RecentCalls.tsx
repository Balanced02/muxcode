// The ACTIVITY list (DESIGN §6.1 "Agents view styles"): an agent's recent calls — status, tool, target, age — as the big panel's side
// column (MonitorSidebar) and the Office close-up both draw them. The tool name sits in a fixed TOOL_COLUMN_PX column, wide enough for
// the longest built-in name a sub-agent calls (NotebookEdit and ExitPlanMode measure ~74 px at 11.5 px Geist medium; WebSearch 62), so
// every target starts at the same x after the same gap. A longer name — an MCP tool's mcp__server__tool — is cut with an ellipsis and
// shown whole on hover; it never runs into its target.

import { Ban, CircleCheck, CircleX } from 'lucide-react';
import type { AgentToolCall, AgentToolStatus } from '@shared/transcript/agentActivity';
import { agoText } from '@shared/agents/viewModel';
import { Spinner } from '../../../ui/Spinner';

/** The tool-name column's width (CSS px at 11.5 px Geist medium; the UI scale zooms it with the text). */
export const TOOL_COLUMN_PX = 76;

export function CallStatusIcon({ status }: { status: AgentToolStatus }) {
  if (status === 'running') return <Spinner size={12} className="text-primary" />;
  if (status === 'ok') return <CircleCheck size={12} aria-label="done" className="text-success" />;
  if (status === 'denied') return <Ban size={12} aria-label="denied" className="text-warning" />;
  return <CircleX size={12} aria-label="failed" className="text-error" />;
}

/** The rows, in the order given (callers pass newest first). */
export function RecentCallList({ calls, now, testId }: { calls: readonly AgentToolCall[]; now: number; testId?: string }) {
  return (
    <ul className="flex flex-col gap-1.5" data-testid={testId}>
      {calls.map((c) => (
        <li key={c.toolUseId} className="flex min-w-0 items-center gap-2 text-[11.5px]" data-testid="recent-call">
          <span className="shrink-0"><CallStatusIcon status={c.status} /></span>
          <span
            className="shrink-0 truncate font-medium text-text-2"
            style={{ width: TOOL_COLUMN_PX }}
            title={c.tool}
            data-testid="recent-call-tool"
          >
            {c.tool}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-3" title={c.target} data-testid="recent-call-target">{c.target}</span>
          <span className="shrink-0 font-mono text-[10px] text-text-4 tabular">{agoText(c.endedAt ?? c.at, now)}</span>
        </li>
      ))}
    </ul>
  );
}
