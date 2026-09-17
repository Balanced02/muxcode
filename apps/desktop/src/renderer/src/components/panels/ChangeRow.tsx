import { forwardRef, type ButtonHTMLAttributes } from 'react';
import type { GitFileChange, GitFileStatus } from '@shared/models';
import { cn } from '../../lib/cn';
import { changeStats, printablePath, splitChangePath, STATUS_LABEL } from '../../state/gitStore';
import { TEXT_MID } from './panelStyles';

/** DESIGN §4 Changes panel: M warning, A success, D error. Renames/copies blue, conflicts error, untracked neutral. */
const STATUS_TONE: Record<GitFileStatus, string> = {
  M: 'text-warning bg-[color-mix(in_srgb,var(--mux-warning)_13%,var(--mux-surface))]',
  A: 'text-success bg-[color-mix(in_srgb,var(--mux-success)_13%,var(--mux-surface))]',
  D: 'text-error bg-[color-mix(in_srgb,var(--mux-error)_13%,var(--mux-surface))]',
  R: 'text-blue bg-[color-mix(in_srgb,var(--mux-blue)_13%,var(--mux-surface))]',
  C: 'text-blue bg-[color-mix(in_srgb,var(--mux-blue)_13%,var(--mux-surface))]',
  U: 'text-error bg-[color-mix(in_srgb,var(--mux-error)_13%,var(--mux-surface))]',
  '?': 'text-text-2 bg-surface-3',
};

/** 15 px status letter tile (mono 9/700, radius 4). */
export function StatusTile({ status, className }: { status: GitFileStatus; className?: string }) {
  return (
    <span
      title={STATUS_LABEL[status]}
      className={cn('flex size-[15px] shrink-0 items-center justify-center rounded-[4px] font-mono text-[9px] leading-none font-bold', STATUS_TONE[status], className)}
    >
      <span aria-hidden>{status}</span>
      <span className="sr-only">{STATUS_LABEL[status]}</span>
    </span>
  );
}

/**
 * Mono path with the directory in text-4 and the file name brighter; the directory truncates first. Spaces are kept as typed
 * (whitespace-pre) and control characters show escaped, so a row stays one line.
 */
export function ChangePath({ path, selected, className }: { path: string; selected?: boolean; className?: string }) {
  const { dir, name } = splitChangePath(path);
  return (
    <span className={cn('flex min-w-0 items-center font-mono text-[11px] leading-4 whitespace-pre', className)}>
      {dir && <span className="min-w-0 shrink-[1000] truncate text-text-4">{printablePath(dir)}</span>}
      <span className={cn('min-w-0 truncate', selected ? 'text-text' : TEXT_MID)}>{printablePath(name)}</span>
    </span>
  );
}

/** "+18 −4" in success / error (mono 10); "bin" for binaries. */
export function ChangeStats({ file, className }: { file: Pick<GitFileChange, 'additions' | 'deletions' | 'binary'>; className?: string }) {
  const s = changeStats(file);
  return (
    <span className={cn('flex shrink-0 items-center gap-1.5 font-mono text-[10px] leading-none tabular', className)}>
      {s.binary && <span className="text-text-4">bin</span>}
      {s.add && <span className="text-success">{s.add}</span>}
      {s.del && <span className="text-error">{s.del}</span>}
    </span>
  );
}

export interface ChangeRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  file: GitFileChange;
  /** The file whose diff is open: surface-2 fill, file name in text. */
  selected?: boolean;
}

/** A SrMh4 change row: 32 px, radius 7, padding 0×8, gap 8 — status tile, path, stats. */
export const ChangeRow = forwardRef<HTMLButtonElement, ChangeRowProps>(function ChangeRow({ file, selected, className, ...rest }, ref) {
  const renamed = file.oldPath && file.oldPath !== file.path ? `\nRenamed from ${printablePath(file.oldPath)}` : '';
  return (
    <button
      ref={ref}
      type="button"
      aria-current={selected || undefined}
      title={`${printablePath(file.path)}${renamed}${file.staged ? '\nStaged' : ''}`}
      data-path={file.path}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left transition-colors duration-150 ease-out',
        selected ? 'bg-surface-2' : 'hover:bg-[color-mix(in_srgb,var(--mux-surface-2)_70%,transparent)]',
        className,
      )}
      {...rest}
    >
      <StatusTile status={file.status} />
      <ChangePath path={file.path} selected={selected} className="flex-1" />
      <ChangeStats file={file} />
    </button>
  );
});
