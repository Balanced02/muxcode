// Groups ChatItems into transcript blocks (DESIGN §6.1). Pure and deterministic, so the grouping rules are unit-tested.
//
// Extracted from the renderer's components/session/chat/blocks.ts for docs/REMOTE.md §7: the phone renders the same transcript,
// and a turn that groups one way on the Mac and another on the phone would be two transcripts, not one. The renderer re-exports
// every name; the phone flattens these blocks into list rows (apps/mobile/src/session/rows.ts).
//
// The rules:
// - A user item, account switch, compact boundary or limit item ends the assistant turn and renders as its own block.
// - Assistant-side items (text, thinking, tools, notes) between them form one assistant turn; a turn_result closes it (footer).
// - Consecutive tool calls in a turn become one tool summary card; Edit/MultiEdit/Write calls that finished add a diff card and
//   Bash calls with output add an output block, right after their card.
// - The most recent task tool call (TodoWrite / TaskCreate / TaskUpdate) renders as the task checklist (latest state); older
//   task updates stay rows in their card.
// - Subagent items (parentToolUseId) are not top-level: they hang under their Task/Agent row (`children`).
// - The CLI's own error text for a usage limit (a red system_note, "You've hit your session limit · resets 3pm (UTC)") is dropped when
//   the limit item follows it (only notes and turn results between, same segment): the limit card says it once, in the app's time
//   format, and keeps the CLI text as its tooltip. An error note without a limit item after it stays (TF 4.2 false positives).

import type { ChatItem } from '../chat';
import { EDIT_TOOLS, TASK_TOOLS, bashOutput, type ToolItem } from './tools';

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;

export type TurnPart =
  | { kind: 'text'; key: string; item: Of<'assistant_text'> }
  | { kind: 'thinking'; key: string; item: Of<'thinking'> }
  | { kind: 'tools'; key: string; tools: ToolItem[] }
  | { kind: 'diff'; key: string; tool: ToolItem }
  | { kind: 'bash'; key: string; tool: ToolItem }
  | { kind: 'tasks'; key: string; tool: ToolItem }
  | { kind: 'note'; key: string; item: Of<'system_note'> };

export type TranscriptBlock =
  | { kind: 'user'; key: string; item: Of<'user'> }
  | { kind: 'assistant'; key: string; parts: TurnPart[]; result?: Of<'turn_result'>; ts: number }
  | { kind: 'switch'; key: string; item: Of<'account_switch'> }
  | { kind: 'compact'; key: string; item: Of<'compact_boundary'> }
  | { kind: 'limit'; key: string; item: Of<'limit'>; cliText?: string }
  | { kind: 'note'; key: string; item: Of<'system_note'> };

export interface TranscriptModel {
  blocks: TranscriptBlock[];
  /** Subagent items by their parent tool id, in order. */
  children: Map<string, ChatItem[]>;
}

/** A failed command that produced output (exit code ≠ 0), not a call the CLI rejected before running it. */
function hasCommandOutput(t: ToolItem): boolean {
  const s = t.result?.structured;
  if (s && typeof s === 'object' && ('stdout' in s || 'stderr' in s)) return true;
  const text = t.result?.text ?? '';
  return text !== '' && !/^<tool_use_error>|^Interrupted by user$/.test(text.trim());
}

/**
 * Error notes a limit card stands in for: an `error` system_note followed by a `limit` item in the same segment, with only other notes
 * or turn results between. `byLimit` maps the limit item id to the dropped note text(s).
 */
export function limitErrorNotes(top: readonly ChatItem[]): { dropped: Set<string>; byLimit: Map<string, string> } {
  const dropped = new Set<string>();
  const byLimit = new Map<string, string>();
  for (let i = 0; i < top.length; i++) {
    const note = top[i]!;
    if (note.kind !== 'system_note' || note.level !== 'error') continue;
    for (let j = i + 1; j < top.length; j++) {
      const next = top[j]!;
      if (next.segmentIndex !== note.segmentIndex) break;
      if (next.kind === 'limit') {
        dropped.add(note.id);
        const text = note.text.trim();
        if (text) byLimit.set(next.id, byLimit.has(next.id) ? `${byLimit.get(next.id)}\n${text}` : text);
        break;
      }
      if (next.kind !== 'system_note' && next.kind !== 'turn_result') break;
    }
  }
  return { dropped, byLimit };
}

export function buildTranscript(items: ChatItem[]): TranscriptModel {
  const children = new Map<string, ChatItem[]>();
  const top: ChatItem[] = [];
  for (const it of items) {
    const parent = 'parentToolUseId' in it ? it.parentToolUseId : undefined;
    if (parent) {
      const list = children.get(parent) ?? [];
      list.push(it);
      children.set(parent, list);
    } else {
      top.push(it);
    }
  }

  const limitNotes = limitErrorNotes(top);

  let latestTaskTool: string | undefined;
  for (let i = top.length - 1; i >= 0 && !latestTaskTool; i--) {
    const it = top[i]!;
    if (it.kind === 'tool_use' && TASK_TOOLS.has(it.name) && it.status !== 'error' && it.status !== 'denied') latestTaskTool = it.id;
  }

  const blocks: TranscriptBlock[] = [];
  let turn: Extract<TranscriptBlock, { kind: 'assistant' }> | null = null;
  let group: ToolItem[] = [];

  const flushGroup = () => {
    if (!turn || group.length === 0) return;
    turn.parts.push({ kind: 'tools', key: `tools:${group[0]!.id}`, tools: group });
    for (const t of group) {
      if (EDIT_TOOLS.has(t.name) && t.status === 'done') turn.parts.push({ kind: 'diff', key: `diff:${t.id}`, tool: t });
      else if (t.name === 'Bash' && (t.status === 'done' || (t.status === 'error' && hasCommandOutput(t)))) {
        if (bashOutput(t).text) turn.parts.push({ kind: 'bash', key: `bash:${t.id}`, tool: t });
      }
    }
    group = [];
  };
  const closeTurn = () => {
    flushGroup();
    turn = null;
  };
  const openTurn = (it: ChatItem) => {
    if (!turn) {
      turn = { kind: 'assistant', key: `turn:${it.id}`, parts: [], ts: it.ts };
      blocks.push(turn);
    }
    return turn;
  };

  for (const it of top) {
    switch (it.kind) {
      case 'user':
        closeTurn();
        blocks.push({ kind: 'user', key: it.id, item: it });
        break;
      case 'account_switch':
        closeTurn();
        blocks.push({ kind: 'switch', key: it.id, item: it });
        break;
      case 'compact_boundary':
        closeTurn();
        blocks.push({ kind: 'compact', key: it.id, item: it });
        break;
      case 'limit': {
        closeTurn();
        const cliText = limitNotes.byLimit.get(it.id);
        blocks.push(cliText ? { kind: 'limit', key: it.id, item: it, cliText } : { kind: 'limit', key: it.id, item: it });
        break;
      }
      case 'turn_result': {
        const target: TranscriptBlock | undefined = turn ?? blocks.at(-1);
        if (target?.kind === 'assistant' && !target.result) target.result = it;
        closeTurn();
        break;
      }
      case 'system_note':
        if (limitNotes.dropped.has(it.id)) break;
        if (turn) {
          flushGroup();
          (turn as Extract<TranscriptBlock, { kind: 'assistant' }>).parts.push({ kind: 'note', key: it.id, item: it });
        } else {
          blocks.push({ kind: 'note', key: it.id, item: it });
        }
        break;
      case 'assistant_text':
        flushGroup();
        openTurn(it).parts.push({ kind: 'text', key: it.id, item: it });
        break;
      case 'thinking':
        flushGroup();
        openTurn(it).parts.push({ kind: 'thinking', key: it.id, item: it });
        break;
      case 'tool_use':
        if (it.id === latestTaskTool) {
          flushGroup();
          openTurn(it).parts.push({ kind: 'tasks', key: it.id, tool: it });
        } else {
          openTurn(it);
          group.push(it);
        }
        break;
    }
  }
  closeTurn();
  return { blocks, children };
}
