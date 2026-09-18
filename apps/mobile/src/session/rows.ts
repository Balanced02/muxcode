// The transcript as a flat list of rows (docs/REMOTE.md phase 4, DESIGN §6.1).
//
// The grouping is the desktop's — `buildTranscript` from `@shared/transcript/blocks`, the same function the renderer's
// Transcript.tsx calls — so a turn that reads as one block on the Mac reads as one block here. What this module adds is the
// flattening, and it exists for one reason: **recycling**.
//
// The renderer renders an assistant turn as a single element containing every part. On a phone that would be one FlashList cell
// per turn, several screens tall, re-rendered in full on every 125 ms `items` flush of a streaming reply. Flattened, a turn is
// a handful of small cells, only the visible ones are mounted, and only the one whose text changed re-renders.
//
// The second half of that is `reuse`: every row object is kept across rebuilds when the items behind it are identical, so
// `React.memo` on a row component sees the same props and bails out. Without it, a new object per row per flush defeats memo
// and the whole list reconciles on every delta.
//
// Pure TypeScript: no React, no React Native.

import type { ChatItem, ToolResultImage } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import { buildTranscript } from '@shared/transcript/blocks';
import { AGENT_TOOLS, type ToolItem } from '@shared/transcript/tools';

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;

/**
 * `turnStart` marks the first row of an assistant turn, which is the one that draws the Claude mark in the gutter. Flattening a
 * turn into rows loses the container the renderer hangs that mark on, so the flag carries it instead.
 */
export type TranscriptRow = TranscriptRowBody & { turnStart?: boolean };

type TranscriptRowBody =
  /** "312 earlier messages" at the top of a windowed conversation (conversations.open `limit`). */
  | { kind: 'earlier'; key: string; earlier: EarlierHistory }
  | { kind: 'user'; key: string; item: Of<'user'> }
  | { kind: 'text'; key: string; item: Of<'assistant_text'> }
  | { kind: 'thinking'; key: string; item: Of<'thinking'> }
  /** One tool summary card. `children[i]` are the subagent items under `tools[i]` (empty for anything but Task/Agent). */
  | { kind: 'tools'; key: string; tools: readonly ToolItem[]; children: readonly (readonly ChatItem[])[] }
  | { kind: 'diff'; key: string; tool: ToolItem }
  | { kind: 'bash'; key: string; tool: ToolItem }
  | { kind: 'images'; key: string; tool: ToolItem; images: readonly ToolResultImage[] }
  | { kind: 'tasks'; key: string; tool: ToolItem }
  | { kind: 'note'; key: string; item: Of<'system_note'> }
  | { kind: 'switch'; key: string; item: Of<'account_switch'> }
  | { kind: 'compact'; key: string; item: Of<'compact_boundary'> }
  | { kind: 'limit'; key: string; item: Of<'limit'>; cliText?: string }
  | { kind: 'turn'; key: string; item: Of<'turn_result'> };

export type TranscriptRowKind = TranscriptRowBody['kind'];

export interface BuildRowsOptions {
  /** The history before this window, from `conversations.open` / `loadEarlier`. */
  earlier?: EarlierHistory;
  /** The previous result, so unchanged rows keep their object identity. */
  previous?: readonly TranscriptRow[];
}

const NO_CHILDREN: readonly ChatItem[] = Object.freeze([]);

/**
 * Rows for a window of items, in transcript order.
 *
 * A synthetic user item ("Continue from where you left off.") is kept: it is what the Mac shows, and on the phone it is often
 * the only explanation for why a turn started while the owner was nowhere near a keyboard.
 */
export function buildRows(items: readonly ChatItem[], o: BuildRowsOptions = {}): TranscriptRow[] {
  const model = buildTranscript([...items]);
  const rows: TranscriptRow[] = [];

  if (o.earlier && o.earlier.count > 0) rows.push({ kind: 'earlier', key: 'earlier', earlier: o.earlier });

  for (const block of model.blocks) {
    switch (block.kind) {
      case 'user':
        rows.push({ kind: 'user', key: block.key, item: block.item });
        break;
      case 'switch':
        rows.push({ kind: 'switch', key: block.key, item: block.item });
        break;
      case 'compact':
        rows.push({ kind: 'compact', key: block.key, item: block.item });
        break;
      case 'limit':
        rows.push(block.cliText === undefined
          ? { kind: 'limit', key: block.key, item: block.item }
          : { kind: 'limit', key: block.key, item: block.item, cliText: block.cliText });
        break;
      case 'note':
        rows.push({ kind: 'note', key: block.key, item: block.item });
        break;
      case 'assistant': {
        const startedAt = rows.length;
        for (const part of block.parts) {
          switch (part.kind) {
            case 'text':
              rows.push({ kind: 'text', key: part.key, item: part.item });
              break;
            case 'thinking':
              rows.push({ kind: 'thinking', key: part.key, item: part.item });
              break;
            case 'tools': {
              rows.push({
                kind: 'tools',
                key: part.key,
                tools: part.tools,
                children: part.tools.map((t) => (AGENT_TOOLS.has(t.name) ? (model.children.get(t.toolUseId) ?? NO_CHILDREN) : NO_CHILDREN)),
              });
              // Screenshots a tool returned get their own row rather than an expandable area inside the card: an image is the
              // one cell whose height the list cannot guess, and keeping it separate means a card of six rows never becomes a
              // cell three screens tall (docs/REMOTE.md §2.4 step 5 — the bytes arrive on tap, through a `muxblob://` ref).
              for (const tool of part.tools) {
                const images = tool.status === 'done' ? tool.result?.images : undefined;
                if (images && images.length > 0) rows.push({ kind: 'images', key: `images:${tool.id}`, tool, images });
              }
              break;
            }
            case 'diff':
              rows.push({ kind: 'diff', key: part.key, tool: part.tool });
              break;
            case 'bash':
              rows.push({ kind: 'bash', key: part.key, tool: part.tool });
              break;
            case 'tasks':
              rows.push({ kind: 'tasks', key: part.key, tool: part.tool });
              break;
            case 'note':
              rows.push({ kind: 'note', key: part.key, item: part.item });
              break;
          }
        }
        // The first row this turn produced wears the mark. A turn whose only part rendered nothing (an empty note) leaves no
        // row, and then no mark is drawn — which is right: there is nothing for it to open.
        const lead = rows[startedAt];
        if (lead) rows[startedAt] = { ...lead, turnStart: true };
        if (block.result) rows.push({ kind: 'turn', key: `turn:${block.result.id}`, item: block.result });
        break;
      }
    }
  }

  return o.previous ? reuse(o.previous, rows) : rows;
}

/**
 * Replaces each new row with the previous row of the same key when nothing behind it changed.
 *
 * Keyed rather than positional, because a retraction (`removedIds`) shifts every row after it and a positional compare would
 * then report every one of them as changed.
 */
export function reuse(previous: readonly TranscriptRow[], next: TranscriptRow[]): TranscriptRow[] {
  if (previous.length === 0) return next;
  const before = new Map<string, TranscriptRow>();
  for (const row of previous) before.set(row.key, row);
  for (let i = 0; i < next.length; i++) {
    const old = before.get(next[i]!.key);
    if (old && sameRow(old, next[i]!)) next[i] = old;
  }
  return next;
}

/** Whether two rows with the same key are backed by the same items. Items are immutable, so identity is the whole test. */
export function sameRow(a: TranscriptRow, b: TranscriptRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.turnStart !== b.turnStart) return false;
  switch (a.kind) {
    case 'earlier':
      return b.kind === 'earlier' && a.earlier === b.earlier;
    case 'tools': {
      if (b.kind !== 'tools' || a.tools.length !== b.tools.length) return false;
      for (let i = 0; i < a.tools.length; i++) {
        if (a.tools[i] !== b.tools[i]) return false;
        if (!sameItems(a.children[i], b.children[i])) return false;
      }
      return true;
    }
    case 'diff':
    case 'bash':
    case 'tasks':
      return 'tool' in b && a.tool === b.tool;
    case 'images':
      return b.kind === 'images' && a.tool === b.tool;
    case 'limit':
      return b.kind === 'limit' && a.item === b.item && a.cliText === b.cliText;
    default:
      return 'item' in b && a.item === b.item;
  }
}

function sameItems(a: readonly ChatItem[] | undefined, b: readonly ChatItem[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * FlashList's `getItemType`. Recycling only reuses a cell for the same type, and a tool card and a paragraph share no layout,
 * so telling them apart is what keeps a scroll from re-measuring every cell.
 */
export function rowType(row: TranscriptRow): TranscriptRowKind {
  return row.kind;
}

/**
 * Minimum time between re-renders of a streaming text row, by its length. A short reply updates every frame; a 40 KB one about
 * five times a second, because laying it out costs tens of milliseconds and a delta arrives every few.
 *
 * The renderer has the same rule (components/session/chat/TurnBlocks.tsx `streamingInterval`) with a gentler floor: it lays out
 * on a desktop GPU with a fixed 33 ms flush behind it, while the phone is also decoding, decompressing and unsealing each
 * frame. The numbers differ on purpose; the policy does not.
 */
export function streamingInterval(chars: number): number {
  return Math.min(250, Math.max(33, Math.round(chars / 150)));
}
