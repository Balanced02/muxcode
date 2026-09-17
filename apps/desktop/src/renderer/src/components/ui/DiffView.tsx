import { Check, Copy, FileCode } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { diffStrings, parseUnifiedPatch, type DiffRow, type ParsedDiff } from '../../lib/diff';
import { MINUS } from '../../lib/format';
import { IconButton } from './IconButton';

export interface DiffViewProps {
  /** Header path (mono). Falls back to the patch's +++ path. */
  path?: string;
  /** A unified patch (git.diff). */
  patch?: string;
  /** Or two strings (Edit/MultiEdit old_string → new_string). */
  oldString?: string;
  newString?: string;
  /** 1-based line where oldString starts in the file, when known. */
  startLine?: number;
  /** Collapse after N rows with "Show all" (DESIGN §6.1: 12). 0 = never. */
  collapseAfter?: number;
  defaultExpanded?: boolean;
  /** Hide the header row (embedded use). */
  header?: boolean;
  /** Text copied by the header copy button. Default: newString, else the patch. */
  copyText?: string;
  /** Scroll the body beyond this height (px) when expanded. */
  maxHeight?: number;
  className?: string;
}

export function computeDiff(p: Pick<DiffViewProps, 'patch' | 'oldString' | 'newString' | 'startLine'>): ParsedDiff {
  if (p.patch !== undefined) return parseUnifiedPatch(p.patch);
  return diffStrings(p.oldString ?? '', p.newString ?? '', { startLine: p.startLine });
}

const rowTone: Record<DiffRow['kind'], string> = {
  add: 'bg-diff-add text-diff-add-text',
  del: 'bg-diff-del text-diff-del-text',
  context: 'text-diff-context',
  hunk: 'text-text-4',
  note: 'text-text-4 italic',
};

/** Diff card (DESIGN §4): header (file icon, mono path, +x −y, copy), mono 11.5 body with a line-number gutter and tinted rows. */
export function DiffView({
  path, patch, oldString, newString, startLine, collapseAfter = 12, defaultExpanded = false, header = true, copyText, maxHeight, className,
}: DiffViewProps) {
  const diff = useMemo(() => computeDiff({ patch, oldString, newString, startLine }), [patch, oldString, newString, startLine]);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);
  const shownPath = path ?? diff.newPath ?? diff.oldPath ?? '';
  // Leading hunk header rows add nothing when the gutter already shows numbers.
  const rows = diff.rows[0]?.kind === 'hunk' ? diff.rows.slice(1) : diff.rows;
  const collapsible = collapseAfter > 0 && rows.length > collapseAfter + 2;
  const visible = collapsible && !expanded ? rows.slice(0, collapseAfter) : rows;
  // reduce, not Math.max(...rows): spreading a very long patch overflows the call stack.
  const numberWidth = Math.max(2, String(rows.reduce((n, r) => Math.max(n, r.newNo ?? r.oldNo ?? 0), 0)).length);

  const copy = () => {
    void api.app.copyText(copyText ?? newString ?? patch ?? '');
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={cn('overflow-hidden rounded-card border border-border bg-terminal', className)} data-testid="diff-view">
      {header && (
        <div className="flex h-8 items-center gap-2 border-b border-border-soft bg-inset pr-1.5 pl-2.5">
          <FileCode size={12} aria-hidden className="shrink-0 text-text-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-2" title={shownPath}>
            {shownPath}
          </span>
          {!diff.binary && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] tabular" aria-label={`${diff.additions} additions, ${diff.deletions} deletions`}>
              {(diff.additions > 0 || diff.deletions === 0) && <span className="text-success">+{diff.additions}</span>}
              {diff.deletions > 0 && (
                <span className="text-error">
                  {MINUS}
                  {diff.deletions}
                </span>
              )}
            </span>
          )}
          <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy'} size="xs" onClick={copy} />
        </div>
      )}
      {diff.binary ? (
        <div className="px-3 py-3 text-[12px] text-text-3">Binary file not shown</div>
      ) : rows.length === 0 ? (
        <div className="px-3 py-3 text-[12px] text-text-3">{diff.headerNotes?.join(' · ') ?? 'No changes'}</div>
      ) : (
        <div className="selectable overflow-auto py-1.5" style={expanded && maxHeight ? { maxHeight } : undefined}>
          <div className="min-w-max font-mono text-[11.5px] leading-[19px]">
            {visible.map((r, i) => (
              <div key={i} className={cn('flex h-[19px] items-center gap-2 px-2.5', rowTone[r.kind])} data-kind={r.kind}>
                <span className="shrink-0 text-right text-[10px] text-diff-gutter tabular select-none" style={{ width: `${numberWidth + 0.5}ch` }}>
                  {r.kind === 'del' ? r.oldNo : r.kind === 'hunk' || r.kind === 'note' ? '' : r.newNo}
                </span>
                <span aria-hidden className="w-[7px] shrink-0 text-[11px] select-none">
                  {r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : r.kind === 'hunk' ? '⋯' : ' '}
                </span>
                <span className="pr-4 whitespace-pre">{r.kind === 'hunk' ? r.text.replace(/^@@ (.*) @@.*$/, '$1') : r.text || ' '}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex h-7 w-full items-center justify-center border-t border-border-soft text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
        >
          {expanded ? 'Show less' : `Show all ${rows.length} lines`}
        </button>
      )}
    </div>
  );
}
