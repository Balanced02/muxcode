// What the Night shift office shows for an agent (DESIGN §6.1 "Agents view styles"). Pure: no three, no React — the lazy scene poses
// its mannequins and lights its desks from this, and the HUD words its tags from it.
//
// The pose follows the node's state (agentsViewModel), which already combines the task side and the activity fold: an agent in a
// tool types, one reading or searching reads, one done leans back, and one queued or starting stands in a spawn beam beside its
// pushed-in chair. A finished, failed or halted agent's clip is HELD (paused at frame 0), so a room of finished work does not keep
// the render loop running; under reduced motion every clip is held.

import { formatElapsed, plural } from '@shared/format';
import { formatMSS, type AgentNode, type AgentsScope, type NodeState, type ToolKind } from '@shared/agents/viewModel';

/** The mannequin's clips (manifest.json `agent.clips`); also the chair placements (`agent.chair`). */
export type OfficeClip = 'typing' | 'reading' | 'done' | 'standing';

export interface DeskPose {
  clip: OfficeClip;
  /** Paused at frame 0: nothing about this agent moves. */
  held: boolean;
  /** Queued or starting: the translucent figure in a spawn beam. */
  beam: boolean;
  /** The collar's emissive intensity (manifest `agent.collar.emissiveIntensity` is the full value, 5). */
  collar: number;
  /** How bright the desk's screen, its glow on the desk and its screen light are, 0..1. */
  screen: number;
}

const TYPING_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'bash', 'agent', 'other']);

export function deskPose(state: NodeState, toolKind?: ToolKind): DeskPose {
  switch (state) {
    case 'queued':
    case 'starting':
      return { clip: 'standing', held: false, beam: true, collar: 5, screen: 0.35 };
    case 'working':
      return { clip: TYPING_KINDS.has(toolKind ?? 'other') ? 'typing' : 'reading', held: false, beam: false, collar: 5, screen: 1 };
    case 'thinking':
      return { clip: 'reading', held: false, beam: false, collar: 5, screen: 1 };
    case 'wrapping':
      return { clip: 'done', held: false, beam: false, collar: 5, screen: 1 };
    case 'quiet':
    case 'paused':
      return { clip: 'reading', held: true, beam: false, collar: 5, screen: 0.5 };
    case 'done':
    case 'cached':
      return { clip: 'done', held: true, beam: false, collar: 2, screen: 0.7 };
    case 'failed':
      return { clip: 'reading', held: true, beam: false, collar: 5, screen: 0.8 };
    case 'unfinished':
    case 'stopped':
    case 'ended':
      return { clip: 'done', held: true, beam: false, collar: 0.6, screen: 0.15 };
  }
}

/** "02:14" — the tag's elapsed clock (mm:ss, then h:mm:ss past an hour). */
export function tagClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface TagMeta {
  /** Short text beside the state: "02:14", "8✓ 1✗", "4m 12s", "0:42" (queued for). */
  text?: string;
  /** Spoken form, for the tag's aria-label. */
  spoken?: string;
  /** The text is a failing test count. */
  failing?: boolean;
}

/**
 * The tag's meta, from data the model has: test counts ONLY from the agent's own testSummary; elapsed time while live; the run's
 * duration once done; "queued" while waiting (with how long).
 */
export function tagMeta(node: AgentNode, now: number): TagMeta {
  const t = node.test;
  if (t && (node.live || node.state === 'done' || node.state === 'failed')) {
    const text = `${t.passed}✓${t.failed ? ` ${t.failed}✗` : ''}`;
    const spoken = `${plural(t.passed, 'test')} passed${t.failed ? `, ${t.failed} failed` : ''}`;
    return { text, spoken, failing: t.failed > 0 };
  }
  if (node.state === 'queued') {
    const q = node.timing.queuedAt;
    // The state already says "Queued": the meta is how long for.
    return q != null ? { text: formatMSS(now - q), spoken: `for ${formatElapsed(now - q)}` } : {};
  }
  const ms = node.counters.elapsedMs;
  if (ms == null) return {};
  if (node.live) return { text: tagClock(ms), spoken: `${formatElapsed(ms)} so far` };
  if (node.state === 'done' || node.state === 'cached') return { text: formatElapsed(ms), spoken: `took ${formatElapsed(ms)}` };
  return {};
}

/** The tag's accessible name: "Add the repeat helper, Writing, 02:14 elapsed. Open its monitor." */
export function tagLabel(node: AgentNode, now: number): string {
  const meta = tagMeta(node, now);
  return `${node.name}, ${node.stateLabel}${meta.spoken ? `, ${meta.spoken}` : ''}. Open its monitor.`;
}

/**
 * The sr-only line that stands in for the canvas: "Office view of Verify the release: 3 working, 1 queued, 1 done. Use the agent
 * tags to open a monitor." Zero counts are left out; agents without a desk are counted too, and said so.
 */
export function officeSummary(scope: AgentsScope, hiddenCount: number): string {
  const c = scope.counts;
  const parts = [
    c.working ? `${c.working} working` : undefined,
    c.quiet ? `${c.quiet} with no activity` : undefined,
    c.paused ? `${c.paused} paused` : undefined,
    c.queued ? `${c.queued} queued` : undefined,
    c.done ? `${c.done} done` : undefined,
    c.failed ? `${c.failed} failed` : undefined,
    c.stopped ? `${c.stopped} stopped` : undefined,
  ].filter(Boolean);
  const state = parts.length ? parts.join(', ') : 'no agents yet';
  const more = hiddenCount > 0 ? ` ${plural(hiddenCount, 'agent')} without a desk ${hiddenCount === 1 ? 'is' : 'are'} listed under "more agents".` : '';
  return `Office view of ${scope.title}: ${state}.${more} Use the agent tags to open a monitor.`;
}
