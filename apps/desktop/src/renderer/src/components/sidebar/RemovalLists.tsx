// The "what this deletes" lists shared by the two destructive session dialogs (DESIGN §0 R1): RemoveWorktreeDialog and
// RemoveSessionDialog both show mono, scrolling, counted lists of paths in a surface-2 box before anything is deleted.

import type { ReactNode } from 'react';

/** One row of a removal list: a path, plus an optional short note on the right (account alias, size). */
export interface RemovalRow {
  text: string;
  meta?: string;
}

/** Rows shown per list; the rest is counted. */
export const LIST_MAX = 50;

/**
 * A counted, scrolling mono list of what a removal deletes. `more` marks a list main already truncated (the count reads "50+"),
 * `countLabel` replaces the plain count (e.g. "3 files · 1.2 MB").
 */
export function RemovalList({ title, rows, more, countLabel }: {
  title: string; rows: RemovalRow[]; more?: boolean; countLabel?: string;
}) {
  const shown = rows.slice(0, LIST_MAX);
  const rest = rows.length - shown.length;
  const count = countLabel ?? `${rows.length}${more ? '+' : ''}`;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="text-[12px] font-semibold text-text">
        {title} <span className="font-mono text-[11px] font-normal text-text-3">{count}</span>
      </h3>
      <ul className="selectable max-h-40 overflow-y-auto rounded-input border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[11.5px] leading-[18px] text-text-2">
        {shown.map((r) => (
          <li key={r.text} className="flex items-baseline gap-2" title={r.text}>
            <span className="min-w-0 flex-1 truncate">{r.text}</span>
            {r.meta && <span className="shrink-0 text-text-3">{r.meta}</span>}
          </li>
        ))}
        {(rest > 0 || more) && <li className="text-text-3">…and more</li>}
      </ul>
    </section>
  );
}

/** The two lists `git worktree remove --force` deletes; enough of WorktreeRemovalPreview for both dialogs. */
export interface WorktreeLossLists {
  changedFiles: string[];
  ignoredFiles: string[];
  ignoredTruncated: boolean;
}

/** True when removing the worktree deletes files (the confirmation must list them, and main needs `force`). */
export function worktreeLoses(p: WorktreeLossLists | undefined): boolean {
  return !!p && (p.changedFiles.length > 0 || p.ignoredFiles.length > 0);
}

/** What goes with the worktree folder: uncommitted changes and ignored files (build output, .env files, node_modules). */
export function WorktreeLosses({ preview, empty }: { preview: WorktreeLossLists; empty?: ReactNode }) {
  if (!worktreeLoses(preview)) return <>{empty ?? <p>It has no changed or ignored files.</p>}</>;
  return (
    <>
      {preview.changedFiles.length > 0 && (
        <RemovalList title="Uncommitted changes that are lost" rows={preview.changedFiles.map((text) => ({ text }))} />
      )}
      {preview.ignoredFiles.length > 0 && (
        <RemovalList title="Ignored files that are deleted too" rows={preview.ignoredFiles.map((text) => ({ text }))} more={preview.ignoredTruncated} />
      )}
    </>
  );
}
