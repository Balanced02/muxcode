import { ChevronDown, ChevronUp, CircleAlert, FilePen, GitCompareArrows, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { GitDiff, GitFileChange } from '@shared/models';
import { errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { printablePath, useGitStore } from '../../state/gitStore';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/Controls';
import { DiffView } from '../ui/DiffView';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { ChangePath, ChangeStats, StatusTile } from './ChangeRow';
import { PanelIconButton } from './PanelIconButton';

export type DiffScope = 'all' | 'staged' | 'unstaged';

export interface DiffDrawerProps {
  cwd: string;
  file: GitFileChange;
  /** The visible change list, for previous / next. */
  files: readonly GitFileChange[];
  /** Status version; the diff reloads when it changes (git.changed). */
  version: number;
  /** The right panel: the drawer opens against its left edge, over the main column. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Elements whose clicks do not close the drawer (the change list). */
  insideRefs?: RefObject<HTMLElement | null>[];
  onClose(): void;
  onSelect(path: string): void;
  onOpenInGitTab(path: string): void;
  /** Opens the file in the Files tab editor; absent when the file can't be edited there (deleted, outside the session folder). */
  onOpenInEditor?(path: string): void;
}

export const DIFF_DRAWER_MAX_WIDTH = 720;
export const DIFF_DRAWER_MIN_WIDTH = 380;

/** git.diff options for a scope: `all` = working tree vs HEAD (matches the row counts), `staged` = index, `unstaged` = working tree vs index. */
export function diffOptions(scope: DiffScope): { staged?: boolean } | undefined {
  return scope === 'all' ? undefined : { staged: scope === 'staged' };
}

interface Rect { left: number; right: number; top: number; bottom: number; width: number }

function useAnchorRect(ref: RefObject<HTMLElement | null>): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect((p) => (p && p.left === r.left && p.right === r.right && p.top === r.top && p.bottom === r.bottom ? p : { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }));
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [ref]);
  return rect;
}

/**
 * Non-modal diff preview for one change (MuxCode addition; DESIGN §4 diff card styling). It slides over the main column next to
 * the right panel (over the panel itself when the window is too narrow). Esc or a click outside closes it; ↑/↓ in the change
 * list move it along.
 */
export function DiffDrawer({ cwd, file, files, version, anchorRef, insideRefs, onClose, onSelect, onOpenInGitTab, onOpenInEditor }: DiffDrawerProps) {
  const loadDiff = useGitStore((s) => s.loadDiff);
  const [scope, setScope] = useState<DiffScope>('all');
  const [state, setState] = useState<{ key: string; diff?: GitDiff; error?: string; loading: boolean }>({ key: '', loading: true });
  const [attempt, setAttempt] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const rect = useAnchorRect(anchorRef);

  const effectiveScope: DiffScope = file.staged ? scope : 'all';
  const requestKey = `${cwd}\0${file.path}\0${effectiveScope}`;

  useEffect(() => {
    let cancelled = false;
    // Keep the previous diff on screen while the same file refreshes; show the skeleton for a different file or scope.
    setState((s) => (s.key === requestKey ? { ...s, loading: true, error: undefined } : { key: requestKey, loading: true }));
    loadDiff(cwd, file.path, diffOptions(effectiveScope)).then(
      (diff) => !cancelled && setState({ key: requestKey, diff, loading: false }),
      (err) => !cancelled && setState({ key: requestKey, error: errorMessage(err), loading: false }),
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, file.path, effectiveScope, requestKey, version, attempt, loadDiff]);

  // Esc (when focus is not in another field) and clicks outside close the drawer.
  useEffect(() => {
    const isInside = (node: Node | null) =>
      !!node && (!!rootRef.current?.contains(node) || !!insideRefs?.some((r) => r.current?.contains(node)));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const active = document.activeElement;
      if (active && active !== document.body && !isInside(active)) return;
      e.preventDefault();
      onClose();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (isInside(target)) return;
      if (target?.closest?.('[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [onClose, insideRefs]);

  const index = files.findIndex((f) => f.path === file.path);
  const prev = index > 0 ? files[index - 1] : undefined;
  const next = index >= 0 && index < files.length - 1 ? files[index + 1] : undefined;

  if (!rect || typeof document === 'undefined') return null;
  const room = rect.left - 16;
  const overPanel = room < DIFF_DRAWER_MIN_WIDTH;
  const width = overPanel ? rect.width : Math.min(DIFF_DRAWER_MAX_WIDTH, room);
  const right = overPanel ? window.innerWidth - rect.right : window.innerWidth - rect.left;
  const current = state.key === requestKey ? state : { key: requestKey, loading: true };

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal={false}
      aria-label={`Diff of ${printablePath(file.path)}`}
      data-testid="diff-drawer"
      className={cn(
        'no-drag fixed z-40 flex animate-fade-in flex-col border-border bg-surface shadow-popover',
        overPanel ? 'border-l' : 'border-x',
      )}
      style={{ top: rect.top, height: rect.bottom - rect.top, right, width }}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3">
        <StatusTile status={file.status} />
        <ChangePath path={file.path} selected className="min-w-0 flex-1 text-[11.5px]" />
        <ChangeStats file={file} className="text-[10.5px]" />
        <div className="ml-1 flex shrink-0 items-center gap-0.5">
          <PanelIconButton icon={ChevronUp} label="Previous file" disabled={!prev} onClick={() => prev && onSelect(prev.path)} />
          <PanelIconButton icon={ChevronDown} label="Next file" disabled={!next} onClick={() => next && onSelect(next.path)} />
          {onOpenInEditor && file.status !== 'D' && <PanelIconButton icon={FilePen} label="Edit file" onClick={() => onOpenInEditor(file.path)} />}
          <PanelIconButton icon={GitCompareArrows} label="Open in Git tab" onClick={() => onOpenInGitTab(file.path)} />
          <PanelIconButton icon={X} label="Close diff" shortcut="esc" onClick={onClose} />
        </div>
      </div>
      {(file.staged || (file.oldPath && file.oldPath !== file.path)) && (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-soft px-3">
          {file.oldPath && file.oldPath !== file.path && (
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-3">
              Renamed from <span className="font-mono whitespace-pre text-text-2">{printablePath(file.oldPath)}</span>
            </span>
          )}
          {file.staged && (
            <SegmentedControl<DiffScope>
              size="sm"
              aria-label="Diff scope"
              value={effectiveScope}
              onValueChange={setScope}
              className="ml-auto"
              options={[
                { value: 'all', label: 'All changes' },
                { value: 'staged', label: 'Staged' },
                { value: 'unstaged', label: 'Unstaged' },
              ]}
            />
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-bg p-3" data-testid="diff-drawer-body">
        {current.error ? (
          <EmptyState
            size="sm"
            tone="error"
            icon={CircleAlert}
            title="Couldn't load the diff"
            action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
          >
            <span className="selectable font-mono text-[11px] break-words">{current.error}</span>
          </EmptyState>
        ) : !current.diff ? (
          <div className="flex flex-col gap-2 rounded-card border border-border bg-terminal p-3" aria-busy="true" aria-label="Loading diff">
            <Skeleton height={10} width="42%" />
            <Skeleton lines={7} height={10} />
          </div>
        ) : current.diff.binary ? (
          <EmptyState size="sm" icon={GitCompareArrows} title="Binary file">
            Binary changes aren't shown here.
          </EmptyState>
        ) : !current.diff.patch.trim() ? (
          <EmptyState size="sm" icon={GitCompareArrows} title={effectiveScope === 'staged' ? 'Nothing staged in this file' : 'No changes to show'} />
        ) : (
          <>
            {current.diff.truncated && (
              <p className="mb-2 text-[11.5px] text-warning">This diff is large, so only its first part is shown.</p>
            )}
            <DiffView patch={current.diff.patch} path={file.path} header={false} collapseAfter={0} defaultExpanded className={cn(current.loading && 'opacity-80')} />
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
