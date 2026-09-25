// An edit preview's hunks (AgentActivity current.preview, ARCHITECTURE §5.8e) as a unified patch for DiffView. Pure.
//
// The preview is capped (24 short lines at most), so a hunk's declared counts can be larger than the lines it still carries.
// DiffView's parser reads each hunk for exactly its declared counts (shared/diff.ts), so the counts are recounted from the lines
// here: a capped hunk then ends where its lines end instead of swallowing the next hunk's header.

import type { Hunk } from '@shared/transcript/tools';

/** `--- a/path` / `+++ b/path`, then each hunk with counts recounted from its lines. '' when there are no hunks. */
export function hunksToPatch(path: string, hunks: readonly Hunk[]): string {
  if (hunks.length === 0) return '';
  const out = [`--- a/${path}`, `+++ b/${path}`];
  for (const h of hunks) {
    const lines = h.lines.map((l) => (l === '' ? ' ' : l)).filter((l) => l[0] === ' ' || l[0] === '+' || l[0] === '-');
    const oldLines = lines.filter((l) => l[0] !== '+').length;
    const newLines = lines.filter((l) => l[0] !== '-').length;
    out.push(`@@ -${h.oldStart},${oldLines} +${h.newStart},${newLines} @@`, ...lines);
  }
  return `${out.join('\n')}\n`;
}
