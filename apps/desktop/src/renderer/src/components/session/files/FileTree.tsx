// Files tab tree (DESIGN §6.1 Files · ARCHITECTURE §6 Files tab): the session's folder as a lazy tree (files.list), a name filter
// (files.search), and an editor's file actions — New File / New Folder typed in place, Rename (F2), Move to Trash (⌘⌫), Copy Path and Reveal
// in Finder — from the toolbar, the right-click menu and the keyboard. Names are coloured by their git change; the loaded folders list again
// quietly when files change on disk (`refreshSeq`).

import {
  ChevronRight, ChevronsDownUp, CircleAlert, Copy, File, FileCode, FilePlus, Folder, FolderOpen, FolderPlus, FolderSearch, Pencil, RotateCw,
  Search, SearchX, Trash2, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { joinPath, newPathError, parentOf, repoPathInCwd } from '@shared/files';
import type { FileEntry, GitFileChange } from '@shared/models';
import { api, errorMessage } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useEditorStore } from '../../../state/editorStore';
import { useGitStatus } from '../../../state/gitStore';
import { ConfirmDialog } from '../../home/ConfirmDialog';
import { Button } from '../../ui/Button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '../../ui/ContextMenu';
import { IconButton } from '../../ui/IconButton';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import { Spinner } from '../../ui/Spinner';

export interface FileTreeProps {
  cwd: string;
  /** The active editor tab's file: shown selected. */
  activePath?: string;
  /** Bumped when files changed on disk: the loaded folders list again, quietly. */
  refreshSeq: number;
  onOpen(path: string): void;
}

interface DirState {
  status: 'loading' | 'ready' | 'error';
  entries: FileEntry[];
  error?: string;
}

/** A name being typed in place: a new file or folder in `parent`, or a new name for `entry`. */
type Draft = { mode: 'file' | 'dir'; parent: string } | { mode: 'rename'; entry: FileEntry };

type Row =
  | { kind: 'entry'; entry: FileEntry; depth: number }
  | { kind: 'failed'; dir: string; error: string; depth: number }
  | { kind: 'draft'; mode: 'file' | 'dir'; parent: string; depth: number };

/** A git change as the tree shows it: the letter and its tone. */
interface Decoration { letter: string; tone: 'modified' | 'added' | 'conflict' }

function decorationOf(change: GitFileChange): Decoration | undefined {
  switch (change.status) {
    case 'M': return { letter: 'M', tone: 'modified' };
    case 'A': return { letter: 'A', tone: 'added' };
    case '?': return { letter: 'U', tone: 'added' };
    case 'R': case 'C': return { letter: 'R', tone: 'added' };
    case 'U': return { letter: '!', tone: 'conflict' };
    default: return undefined;   // deleted files are not in the tree
  }
}

const TONE_TEXT: Record<Decoration['tone'], string> = { modified: 'text-warning-text', added: 'text-success-text', conflict: 'text-error-text' };

export function FileTree({ cwd, activePath, refreshSeq, onOpen }: FileTreeProps) {
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; status: 'loading' | 'ready' | 'error'; results: FileEntry[]; error?: string } | null>(null);
  const [focused, setFocused] = useState<FileEntry | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menuFor, setMenuFor] = useState<FileEntry | null>(null);
  const [trash, setTrash] = useState<FileEntry | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dirsRef = useRef(dirs);
  dirsRef.current = dirs;

  const loadDir = useCallback((dir: string, o: { quiet?: boolean } = {}) => {
    if (!o.quiet) setDirs((d) => ({ ...d, [dir]: { status: 'loading', entries: d[dir]?.entries ?? [] } }));
    return api.files.list(cwd, dir).then(
      (entries) => setDirs((d) => ({ ...d, [dir]: { status: 'ready', entries } })),
      (err) => {
        // A quiet refresh of a folder that is gone drops it; a first load says why.
        if (o.quiet) setDirs((d) => { const next = { ...d }; delete next[dir]; return next; });
        else setDirs((d) => ({ ...d, [dir]: { status: 'error', entries: [], error: errorMessage(err) } }));
      },
    );
  }, [cwd]);

  useEffect(() => {
    void loadDir('');
  }, [loadDir]);

  // Files changed on disk: every loaded folder lists again, without a loading state.
  useEffect(() => {
    if (refreshSeq === 0) return;
    for (const dir of Object.keys(dirsRef.current)) void loadDir(dir, { quiet: true });
  }, [refreshSeq, loadDir]);

  // Filter: files.search, debounced; stale answers are dropped.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setSearch(null);
      return;
    }
    let cancelled = false;
    setSearch((s) => ({ query: q, status: 'loading', results: s?.results ?? [] }));
    const t = setTimeout(() => {
      api.files.search(cwd, q, 200).then(
        (results) => !cancelled && setSearch({ query: q, status: 'ready', results }),
        (err) => !cancelled && setSearch({ query: q, status: 'error', results: [], error: errorMessage(err) }),
      );
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, cwd]);

  const expand = useCallback((dir: string) => {
    if (!dir) return;
    const chain: string[] = [];
    for (let d = dir; d; d = parentOf(d)) chain.push(d);
    setExpanded((prev) => new Set([...prev, ...chain]));
    for (const d of chain) if (!dirsRef.current[d] || dirsRef.current[d]!.status === 'error') void loadDir(d);
  }, [loadDir]);

  const toggle = (dir: string) => {
    const open = expanded.has(dir);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(dir);
      else next.add(dir);
      return next;
    });
    if (!open && (!dirs[dir] || dirs[dir]!.status === 'error')) void loadDir(dir);
  };

  // ---- git changes ----
  const git = useGitStatus(cwd);
  const decorations = useMemo(() => {
    const files = new Map<string, Decoration>();
    const folders = new Map<string, Decoration['tone']>();
    const status = git.status;
    if (!status?.isRepo) return { files, folders };
    for (const change of status.files) {
      // Git paths are relative to the repository root; the tree's to the session folder.
      const inCwd = repoPathInCwd(status.root, cwd, change.path);
      const decoration = inCwd === undefined ? undefined : decorationOf(change);
      if (!decoration || inCwd === undefined) continue;
      const path = inCwd.replace(/\/+$/, '');
      files.set(path, decoration);
      for (let d = parentOf(path); d; d = parentOf(d)) if (folders.get(d) !== 'conflict') folders.set(d, decoration.tone === 'conflict' ? 'conflict' : folders.get(d) ?? decoration.tone);
    }
    return { files, folders };
  }, [git.status, cwd]);

  // ---- rows ----
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (dir: string, depth: number) => {
      if (draft && draft.mode !== 'rename' && draft.parent === dir) out.push({ kind: 'draft', mode: draft.mode, parent: dir, depth });
      for (const entry of dirs[dir]?.entries ?? []) {
        out.push({ kind: 'entry', entry, depth });
        if (entry.type !== 'dir' || !expanded.has(entry.path)) continue;
        const child = dirs[entry.path];
        // A folder that fails to list (outside the project, permission denied, deleted) says so instead of looking empty.
        if (child?.status === 'error') out.push({ kind: 'failed', dir: entry.path, error: child.error ?? "Couldn't list this folder", depth: depth + 1 });
        else walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [dirs, expanded, draft]);

  // ---- actions ----
  const folderFor = (entry: FileEntry | null) => (!entry ? '' : entry.type === 'dir' ? entry.path : parentOf(entry.path));

  const startNew = (mode: 'file' | 'dir', parent: string) => {
    setQuery('');
    expand(parent);
    setDraft({ mode, parent });
  };

  /** Commits the typed name; resolves an error message to show (the input stays) or undefined when done. */
  const commitDraft = async (name: string): Promise<string | undefined> => {
    if (!draft) return undefined;
    const typed = name.trim();
    if (draft.mode === 'rename') {
      const { entry } = draft;
      const parent = parentOf(entry.path);
      const to = joinPath(parent, typed);
      if (!typed || to === entry.path) {
        setDraft(null);
        return undefined;
      }
      try {
        const moved = await api.files.rename(cwd, entry.path, to);
        useEditorStore.getState().moved(cwd, entry.path, moved.path);
        setDraft(null);
        setFocused(moved);
        await Promise.all([loadDir(parent, { quiet: true }), ...(parentOf(moved.path) !== parent ? [loadDir(parentOf(moved.path), { quiet: true })] : [])]);
        expand(parentOf(moved.path));
        return undefined;
      } catch (err) {
        return errorMessage(err);
      }
    }
    if (!typed) {
      setDraft(null);
      return undefined;
    }
    try {
      const created = await api.files.create(cwd, joinPath(draft.parent, typed), draft.mode);
      setDraft(null);
      setFocused(created);
      await loadDir(draft.parent, { quiet: true });
      expand(parentOf(created.path));
      if (created.type === 'file') onOpen(created.path);
      return undefined;
    } catch (err) {
      return errorMessage(err);
    }
  };

  const moveToTrash = async (entry: FileEntry) => {
    await api.files.remove(cwd, entry.path);
    useEditorStore.getState().deleted(cwd, entry.path);
    if (focused?.path === entry.path) setFocused(null);
    await loadDir(parentOf(entry.path), { quiet: true });
  };

  const absolute = (path: string) => (path ? `${cwd.replace(/\/+$/, '')}/${path}` : cwd);

  const onRowKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-row]') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const row = i >= 0 ? buttons[i]! : undefined;
    const entryOf = (b: HTMLButtonElement): FileEntry => ({ path: b.dataset.row!, name: b.dataset.row!.split('/').at(-1)!, type: b.dataset.type === 'dir' ? 'dir' : 'file' });
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[Math.min(buttons.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && row) {
      if (row.dataset.type !== 'dir') return;
      const open = expanded.has(row.dataset.row!);
      if ((e.key === 'ArrowRight') !== open) {
        e.preventDefault();
        toggle(row.dataset.row!);
      }
    } else if (e.key === 'F2' && row) {
      e.preventDefault();
      setDraft({ mode: 'rename', entry: entryOf(row) });
    } else if (((e.key === 'Backspace' && e.metaKey) || e.key === 'Delete') && row) {
      e.preventDefault();
      setTrash(entryOf(row));
    }
  };

  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const row = (e.target as Element).closest<HTMLElement>('[data-row]');
    const path = row?.dataset.row;
    setMenuFor(path ? { path, name: path.split('/').at(-1)!, type: row!.dataset.type === 'dir' ? 'dir' : 'file' } : null);
  };

  const root = dirs[''];
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface" data-testid="files-list">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control border border-border bg-surface-2 px-2 transition-colors focus-within:border-primary">
          <Search size={13} aria-hidden className="shrink-0 text-text-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault();
                setQuery('');
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                listRef.current?.querySelector<HTMLButtonElement>('button[data-row]')?.focus();
              }
            }}
            placeholder="Filter files"
            aria-label="Filter files"
            spellCheck={false}
            className="selectable h-full min-w-0 flex-1 bg-transparent text-[12.5px] text-text outline-none placeholder:text-text-3"
          />
          {search?.status === 'loading' && <Spinner size={12} className="text-text-3" />}
          {query && (
            <button type="button" aria-label="Clear filter" onClick={() => setQuery('')} className="flex size-4 items-center justify-center rounded-[4px] text-text-3 hover:text-text">
              <X size={11} aria-hidden />
            </button>
          )}
        </label>
        <IconButton icon={FilePlus} label="New file" size="sm" onClick={() => startNew('file', folderFor(focused))} />
        <IconButton icon={FolderPlus} label="New folder" size="sm" onClick={() => startNew('dir', folderFor(focused))} />
        <IconButton icon={ChevronsDownUp} label="Collapse folders" size="sm" onClick={() => setExpanded(new Set())} />
      </div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5" onKeyDown={onRowKeyDown} onContextMenu={onContextMenu}>
            {search ? (
              search.status === 'error' ? (
                <EmptyState size="sm" icon={CircleAlert} tone="error" title="Search failed">{search.error}</EmptyState>
              ) : search.status === 'ready' && search.results.length === 0 ? (
                <EmptyState size="sm" icon={SearchX} title="No matching files">Nothing matches “{search.query}”.</EmptyState>
              ) : (
                <div role="listbox" aria-label="Matching files">
                  {search.results.map((f) => (
                    <FileRow
                      key={f.path}
                      entry={f}
                      depth={0}
                      showDir
                      selected={f.path === activePath}
                      decoration={decorations.files.get(f.path)}
                      onClick={() => {
                        setFocused(f);
                        onOpen(f.path);
                      }}
                    />
                  ))}
                </div>
              )
            ) : !root || (root.status === 'loading' && root.entries.length === 0) ? (
              <div className="flex flex-col gap-1.5 p-1.5" aria-busy="true" aria-label="Loading files">
                {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} height={16} width={`${60 + ((i * 17) % 35)}%`} />)}
              </div>
            ) : root.status === 'error' ? (
              <EmptyState
                size="sm"
                icon={CircleAlert}
                tone="error"
                title="Couldn't list files"
                action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => void loadDir('')}>Try again</Button>}
              >
                {root.error}
              </EmptyState>
            ) : rows.length === 0 ? (
              <EmptyState size="sm" icon={Folder} title="Empty folder" />
            ) : (
              <div role="tree" aria-label="Files">
                {rows.map((row) => {
                  if (row.kind === 'failed') {
                    return (
                      <div
                        key={`error:${row.dir}`}
                        role="alert"
                        className="flex min-h-[26px] min-w-0 items-center gap-1.5 pr-1 text-[11.5px] text-error-text"
                        style={{ paddingLeft: 6 + row.depth * 14 + 18 }}
                        data-testid="files-dir-error"
                      >
                        <CircleAlert size={12} aria-hidden className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate" title={row.error}>{row.error}</span>
                        <button
                          type="button"
                          onClick={() => void loadDir(row.dir)}
                          className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-text-2 hover:bg-surface-3 hover:text-text"
                        >
                          Retry
                        </button>
                      </div>
                    );
                  }
                  if (row.kind === 'draft') {
                    return (
                      <NameInput
                        key={`draft:${row.parent}`}
                        depth={row.depth}
                        kind={row.mode}
                        initial=""
                        label={row.mode === 'dir' ? 'New folder name' : 'New file name'}
                        onCommit={commitDraft}
                        onCancel={() => setDraft(null)}
                      />
                    );
                  }
                  const { entry, depth } = row;
                  const dir = entry.type === 'dir';
                  const open = dir && expanded.has(entry.path);
                  if (draft?.mode === 'rename' && draft.entry.path === entry.path) {
                    return (
                      <NameInput
                        key={`rename:${entry.path}`}
                        depth={depth}
                        kind={entry.type}
                        initial={entry.name}
                        label={`Rename ${entry.name}`}
                        onCommit={commitDraft}
                        onCancel={() => setDraft(null)}
                      />
                    );
                  }
                  return (
                    <FileRow
                      key={entry.path}
                      entry={entry}
                      depth={depth}
                      expanded={dir ? open : undefined}
                      loading={open && dirs[entry.path]?.status === 'loading'}
                      selected={entry.path === activePath}
                      decoration={dir ? undefined : decorations.files.get(entry.path)}
                      folderTone={dir ? decorations.folders.get(entry.path) : undefined}
                      onClick={() => {
                        setFocused(entry);
                        if (dir) toggle(entry.path);
                        else onOpen(entry.path);
                      }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent data-testid="files-context-menu">
          {menuFor?.type === 'file' && <ContextMenuItem icon={FileCode} onSelect={() => onOpen(menuFor.path)}>Open</ContextMenuItem>}
          <ContextMenuItem icon={FilePlus} onSelect={() => startNew('file', folderFor(menuFor))}>New File…</ContextMenuItem>
          <ContextMenuItem icon={FolderPlus} onSelect={() => startNew('dir', folderFor(menuFor))}>New Folder…</ContextMenuItem>
          {menuFor && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem icon={Pencil} shortcut="F2" onSelect={() => setDraft({ mode: 'rename', entry: menuFor })}>Rename…</ContextMenuItem>
              <ContextMenuItem icon={Trash2} shortcut="⌘⌫" destructive onSelect={() => setTrash(menuFor)}>Move to Trash</ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          {menuFor && <ContextMenuItem icon={Copy} onSelect={() => void api.app.copyText(absolute(menuFor.path))}>Copy Path</ContextMenuItem>}
          {menuFor && <ContextMenuItem icon={Copy} onSelect={() => void api.app.copyText(menuFor.path)}>Copy Relative Path</ContextMenuItem>}
          <ContextMenuItem icon={FolderSearch} onSelect={() => void api.app.revealPath(absolute(menuFor?.path ?? ''))}>Reveal in Finder</ContextMenuItem>
          {!menuFor && <ContextMenuItem icon={RotateCw} onSelect={() => { for (const d of Object.keys(dirsRef.current)) void loadDir(d, { quiet: true }); }}>Refresh</ContextMenuItem>}
        </ContextMenuContent>
      </ContextMenu>
      <ConfirmDialog
        open={!!trash}
        onOpenChange={(o) => !o && setTrash(null)}
        title={`Move “${trash?.name ?? ''}” to the Trash?`}
        confirmLabel="Move to Trash"
        tone="danger"
        onConfirm={async () => {
          if (trash) await moveToTrash(trash);
        }}
      >
        {trash?.type === 'dir' ? 'The folder and everything in it can be restored from the Trash.' : 'You can restore it from the Trash.'}
      </ConfirmDialog>
    </div>
  );
}

function FileRow({ entry, depth, expanded, loading, selected, showDir, decoration, folderTone, onClick }: {
  entry: FileEntry; depth: number; expanded?: boolean; loading?: boolean; selected?: boolean; showDir?: boolean; decoration?: Decoration;
  folderTone?: Decoration['tone']; onClick(): void;
}) {
  const dir = entry.type === 'dir';
  const Icon = dir ? (expanded ? FolderOpen : Folder) : /\.(tsx?|jsx?|mjs|cjs|json|css|html|md|py|rs|go|swift|kt|rb|sh|ya?ml|toml)$/i.test(entry.name) ? FileCode : File;
  const parent = parentOf(entry.path);
  const tone = decoration?.tone ?? folderTone;
  return (
    <button
      type="button"
      data-row={entry.path}
      data-type={entry.type}
      data-git={decoration?.letter}
      role={showDir ? 'option' : 'treeitem'}
      aria-selected={selected}
      aria-expanded={expanded}
      aria-level={showDir ? undefined : depth + 1}
      onClick={onClick}
      title={entry.path}
      className={cn(
        'flex h-[26px] w-full min-w-0 items-center gap-1.5 rounded-[6px] pr-2 text-left text-[12.5px] transition-colors duration-150',
        selected ? 'bg-surface-3 text-text' : 'text-text-2 hover:bg-surface-2 hover:text-text',
        entry.ignored && 'opacity-70',
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      <span className="flex size-3 shrink-0 items-center justify-center text-text-4">
        {dir && (loading ? <Spinner size={10} /> : <ChevronRight size={12} aria-hidden className={cn('transition-transform duration-150', expanded && 'rotate-90')} />)}
      </span>
      <Icon size={13} aria-hidden className={cn('shrink-0', dir ? 'text-text-3' : 'text-text-4')} />
      <span className={cn('min-w-0 shrink truncate', tone && TONE_TEXT[tone])}>{entry.name}</span>
      {showDir && parent && <span className="min-w-0 truncate font-mono text-[10.5px] text-text-4">{parent}</span>}
      {decoration && (
        <span className={cn('ml-auto shrink-0 pl-2 font-mono text-[10.5px] font-semibold', TONE_TEXT[decoration.tone])} aria-label={`git ${decoration.letter}`}>
          {decoration.letter}
        </span>
      )}
      {!decoration && folderTone && <span aria-hidden className={cn('ml-auto size-1.5 shrink-0 rounded-full bg-current', TONE_TEXT[folderTone])} />}
    </button>
  );
}

/** A name typed in place (new file / folder, rename): ↵ commits, esc cancels, leaving the field commits a changed name. */
function NameInput({ depth, kind, initial, label, onCommit, onCancel }: {
  depth: number; kind: 'file' | 'dir'; initial: string; label: string; onCommit(name: string): Promise<string | undefined>; onCancel(): void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // A rename selects the name without its extension, like Finder and VS Code.
    const dot = kind === 'file' ? initial.lastIndexOf('.') : -1;
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, kind]);

  const commit = async () => {
    if (busy.current) return;
    const problem = value.trim() && value.trim() !== initial ? newPathError(value) : undefined;
    if (problem) {
      setError(problem);
      return;
    }
    busy.current = true;
    const failed = await onCommit(value);
    busy.current = false;
    if (failed) setError(failed);
  };

  const Icon = kind === 'dir' ? Folder : File;
  return (
    <div className="flex flex-col" style={{ paddingLeft: 6 + depth * 14 }} data-testid="files-name-input">
      <div className="flex h-[26px] min-w-0 items-center gap-1.5 pr-1">
        <span className="size-3 shrink-0" />
        <Icon size={13} aria-hidden className="shrink-0 text-text-3" />
        <input
          ref={ref}
          value={value}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            }
          }}
          onBlur={() => {
            if (busy.current) return;
            if (!value.trim() || value.trim() === initial || error) onCancel();
            else void commit();
          }}
          className={cn(
            'selectable h-[22px] min-w-0 flex-1 rounded-[5px] border bg-surface-2 px-1.5 text-[12.5px] text-text outline-none',
            error ? 'border-error' : 'border-primary',
          )}
        />
      </div>
      {error && (
        <p role="alert" className="mb-1 ml-[31px] rounded-[5px] bg-error-soft px-1.5 py-1 text-[11px] leading-snug text-error-text">
          {error}
        </p>
      )}
    </div>
  );
}
