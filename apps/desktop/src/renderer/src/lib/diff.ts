// Diff rows for DiffView: parse a unified patch (git.diff) or diff two strings (Edit tool old_string/new_string).

import { structuredPatch } from 'diff';

export type DiffRowKind = 'add' | 'del' | 'context' | 'hunk' | 'note';

export interface DiffRow {
  kind: DiffRowKind;
  text: string;
  /** Line number in the old file (del/context). */
  oldNo?: number;
  /** Line number in the new file (add/context). */
  newNo?: number;
}

export interface ParsedDiff {
  rows: DiffRow[];
  additions: number;
  deletions: number;
  /** Paths from `--- a/…` / `+++ b/…` when present. */
  oldPath?: string;
  newPath?: string;
  binary: boolean;
  /** What a patch without content lines changes (a file mode, an empty file added or deleted, a rename): shown instead of "No changes". */
  headerNotes?: string[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * Parse a unified diff. Metadata lines (diff --git, index, ---/+++) are dropped; "\ No newline" becomes a note row.
 * Each hunk is read for exactly the line counts its header declares (a missing count is 1), so a following file's `--- a/…` /
 * `+++ b/…` headers are never taken for removed/added lines, even without a `diff --git` separator (plain `diff -u` output).
 */
export function parseUnifiedPatch(patch: string): ParsedDiff {
  const out: ParsedDiff = { rows: [], additions: 0, deletions: 0, binary: false };
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const header = { oldMode: '', newMode: '', created: false, deleted: false, renamedOnly: false };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      oldLeft = newLeft = 0;   // a truncated hunk (git.diff `truncated`) ends at the next file header
      continue;
    }
    const inHunk = oldLeft > 0 || newLeft > 0;
    const hunk = inHunk ? null : HUNK_RE.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      out.rows.push({ kind: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('\\')) {
      // "\ No newline at end of file" follows the last line of a hunk, when its counts are already used up.
      if (out.rows.length > 0) out.rows.push({ kind: 'note', text: line.slice(2) });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith('--- ')) out.oldPath = stripPrefix(line.slice(4));
      else if (line.startsWith('+++ ')) out.newPath = stripPrefix(line.slice(4));
      else if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) out.binary = true;
      else if (line.startsWith('old mode ')) header.oldMode = line.slice(9).trim();
      else if (line.startsWith('new mode ')) header.newMode = line.slice(9).trim();
      else if (line.startsWith('new file mode ')) header.created = true;
      else if (line.startsWith('deleted file mode ')) header.deleted = true;
      else if (line === 'similarity index 100%') header.renamedOnly = true;
      continue;
    }
    const sign = line[0];
    const text = line.slice(1);
    if (sign === '+' && newLeft > 0) {
      out.rows.push({ kind: 'add', text, newNo: newNo++ });
      out.additions++;
      newLeft--;
    } else if (sign === '-' && oldLeft > 0) {
      out.rows.push({ kind: 'del', text, oldNo: oldNo++ });
      out.deletions++;
      oldLeft--;
    } else {
      // Context (' '), or an empty line from a tool that strips the trailing space of blank context lines.
      out.rows.push({ kind: 'context', text: sign === ' ' ? text : line, oldNo: oldNo++, newNo: newNo++ });
      oldLeft--;
      newLeft--;
    }
  }
  const notes: string[] = [];
  const empty = out.rows.length === 0 && !out.binary;
  if (header.renamedOnly) notes.push('Renamed with no content changes');
  if (header.created && empty) notes.push('New empty file');
  if (header.deleted && empty) notes.push('Deleted an empty file');
  if (header.oldMode && header.newMode) notes.push(modeNote(header.oldMode, header.newMode));
  if (notes.length > 0) out.headerNotes = notes;
  return out;
}

/** "Made executable (100644 → 100755)" for a chmod-only change. */
function modeNote(from: string, to: string): string {
  const executable = (mode: string) => mode === '100755';
  const modes = `(${from} → ${to})`;
  if (!executable(from) && executable(to)) return `Made executable ${modes}`;
  if (executable(from) && !executable(to)) return `No longer executable ${modes}`;
  return `File mode changed ${modes}`;
}

function stripPrefix(p: string): string | undefined {
  const s = p.trim();
  if (s === '/dev/null') return undefined;
  return s.replace(/^[ab]\//, '');
}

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
