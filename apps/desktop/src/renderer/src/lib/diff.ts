// Diff rows for DiffView: parse a unified patch (git.diff) or diff two strings (Edit tool old_string/new_string).
// The patch parser is `@shared/diff` (pure, shared with the mobile diff view); only `diffStrings` lives here, because it needs the
// `diff` package, which the renderer bundles and packages/shared may not depend on.

import { structuredPatch } from 'diff';
import { parseUnifiedPatch } from '@shared/diff';
import type { ParsedDiff } from '@shared/diff';

export { parseUnifiedPatch };
export type { DiffRow, DiffRowKind, ParsedDiff } from '@shared/diff';

/**
 * Diff two strings (Edit/MultiEdit `old_string` → `new_string`). `startLine` is the 1-based line where old_string starts in
 * the file, when known (else 1).
 */
export function diffStrings(oldText: string, newText: string, o: { context?: number; startLine?: number } = {}): ParsedDiff {
  // Edit tool strings rarely end with a newline; normalise so no "\ No newline at end of file" rows appear.
  const nl = (t: string) => (t === '' || t.endsWith('\n') ? t : `${t}\n`);
  const patch = structuredPatch('a', 'b', nl(oldText), nl(newText), undefined, undefined, { context: o.context ?? 3 });
  const offset = (o.startLine ?? 1) - 1;
  const out: ParsedDiff = { rows: [], additions: 0, deletions: 0, binary: false };
  patch.hunks.forEach((h, i) => {
    let oldNo = h.oldStart + offset;
    let newNo = h.newStart + offset;
    if (i > 0) out.rows.push({ kind: 'hunk', text: `@@ -${oldNo},${h.oldLines} +${newNo},${h.newLines} @@` });
    for (const line of h.lines) {
      const sign = line[0];
      const text = line.slice(1);
      if (sign === '+') {
        out.rows.push({ kind: 'add', text, newNo: newNo++ });
        out.additions++;
      } else if (sign === '-') {
        out.rows.push({ kind: 'del', text, oldNo: oldNo++ });
        out.deletions++;
      } else if (sign === '\\') {
        out.rows.push({ kind: 'note', text: line.slice(2) });
      } else {
        out.rows.push({ kind: 'context', text, oldNo: oldNo++, newNo: newNo++ });
      }
    }
  });
  return out;
}
