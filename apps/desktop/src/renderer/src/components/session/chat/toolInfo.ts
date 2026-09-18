// Display helpers for tool_use items (DESIGN §4 tool summary card, diff card; §6.1 transcript).
//
// The wording lives in `@shared/transcript/tools` now — the verb, the mono target, the "142 lines" / "+18 −4" meta, the Bash
// output and the error line — because the phone draws the same rows (docs/REMOTE.md §7), and a tool that reads one way on the
// Mac and another on the phone is exactly the divergence that package exists to prevent.
//
// What stays here is the one thing packages/shared may not have: the npm `diff` package's Myers line diff. `editHunks` takes a
// `StringDiff` argument, so the renderer injects the real one and keeps its per-item cache; anything without that dependency
// gets `replacementDiff`, the same whole-block shape this file already fell back to when a change was too large to diff.
//
// Every other name is re-exported, so the renderer's call sites are unchanged.

import { structuredPatch } from 'diff';
import { formatLineStats } from '@shared/format';
import {
  editHunks as sharedEditHunks,
  toolMeta as sharedToolMeta,
  EDIT_TOOLS,
  type Hunk,
  type ToolItem,
  type ToolMeta,
} from '@shared/transcript/tools';

export {
  AGENT_TOOLS,
  EDIT_TOOLS,
  TASK_TOOLS,
  agentBrowserTarget,
  bashOutput,
  chromeTarget,
  hunksToPatch,
  inputOf,
  parseMcpName,
  patchStats,
  relativePath,
  replacementDiff,
  stripAnsi,
  structuredOf,
  toolErrorLine,
  toolTarget,
  toolVerb,
} from '@shared/transcript/tools';
export type { Hunk, StringDiff, ToolItem, ToolMeta, ToolMetaOptions } from '@shared/transcript/tools';

/** "+18 −4"; zero sides omitted. The shared formatter, under the name this file has always used. */
export function formatStats(additions = 0, deletions = 0): string {
  return formatLineStats(additions, deletions);
}

// ---- diffs ----------------------------------------------------------------------------------------------------------

const withNewline = (t: string) => (t === '' || t.endsWith('\n') ? t : `${t}\n`);
const splitLines = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));

/** Line diffs beyond this edit distance are not computed (Myers is O(N·D): a 5k-line rewrite takes seconds). */
export const MAX_DIFF_EDITS = 1_500;

/** The renderer's real line diff. Too different to diff cheaply falls back to a replacement, as it always did. */
function stringHunks(oldText: string, newText: string): Hunk[] {
  const a = withNewline(oldText);
  const b = withNewline(newText);
  if (a === b) return [];
  const patch = structuredPatch('a', 'b', a, b, undefined, undefined, { context: 3, maxEditLength: MAX_DIFF_EDITS, timeout: 250 });
  if (!patch) {
    const del = splitLines(a).map((l) => `-${l}`);
    const add = splitLines(b).map((l) => `+${l}`);
    return [{ oldStart: del.length ? 1 : 0, oldLines: del.length, newStart: add.length ? 1 : 0, newLines: add.length, lines: [...del, ...add] }];
  }
  return patch.hunks.map((h) => ({ ...h, lines: h.lines.filter((l) => !l.startsWith('\\')) }));
}

/** Items are immutable (a store update replaces the object), so their hunks are computed once per item. */
const hunkCache = new WeakMap<ToolItem, Hunk[]>();

/**
 * Hunks for an Edit / MultiEdit / Write call, with the Myers diff and the cache: the shared rules, the renderer's dependency.
 */
export function editHunks(item: ToolItem): Hunk[] {
  const cached = hunkCache.get(item);
  if (cached) return cached;
  const hunks = sharedEditHunks(item, stringHunks);
  hunkCache.set(item, hunks);
  return hunks;
}

/**
 * Right-aligned mono meta: "142 lines", "3 matches", "+18 −4" (additions/deletions), "4 tool uses".
 *
 * `hunks` is passed for an edit so the shared meta counts the cached Myers diff rather than computing a second, dependency-free
 * one — the numbers beside the row and inside the diff card are then the same numbers by construction.
 */
export function toolMeta(item: ToolItem, childCount = 0): ToolMeta {
  return sharedToolMeta(item, { childCount, ...(EDIT_TOOLS.has(item.name) ? { hunks: editHunks(item) } : {}) });
}
