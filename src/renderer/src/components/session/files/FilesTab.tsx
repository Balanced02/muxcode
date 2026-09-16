// Files tab (DESIGN §0 R2; ARCHITECTURE §4 files.*, §6.1 list | preview recipe): a lazy tree from files.list, a filter backed by
// files.search, and a preview from files.read with shiki highlighting and binary / truncated states. Paths are cwd-relative.

import { Check, ChevronRight, CircleAlert, Copy, File, FileCode, Folder, FolderOpen, RotateCw, Search, SearchX, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { FileEntry, FilePreview } from '@shared/models';
import { api, errorMessage } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { languageForPath } from '../../../lib/highlight';
import { PANE_SIZES } from '../../../state/uiStore';
import { SplitPane } from '../../layout/ResizablePanes';
import { Button } from '../../ui/Button';
import { useHighlighted } from '../../ui/CodeBlock';
import { IconButton } from '../../ui/IconButton';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import { Spinner } from '../../ui/Spinner';

export interface FilesTabProps {
  cwd?: string;
}

interface DirState {
  status: 'loading' | 'ready' | 'error';
  entries: FileEntry[];
  error?: string;
}

export function FilesTab({ cwd }: FilesTabProps) {
  const [selected, setSelected] = useState<string | undefined>();
  if (!cwd) return <EmptyState className="flex-1" icon={Folder} title="No folder for this session" />;
  return (
    <SplitPane
      key={cwd}
      direction="horizontal"
      side="start"
      storageKey="filesTab.list"
      defaultSize={PANE_SIZES.listPreview.default}
      minSize={PANE_SIZES.listPreview.min}
      maxSize={PANE_SIZES.listPreview.max}
      minOtherSize={240}
      label="Resize file list"
      className="min-h-0 flex-1"
    >
      <FileBrowser cwd={cwd} selected={selected} onSelect={setSelected} />
      <FilePreviewPane cwd={cwd} path={selected} />
    </SplitPane>
  );
}

// ---- list -------------------------------------------------------------------------------------------------------------

type Row = { entry: FileEntry; depth: number } | { failedDir: string; error: string; depth: number };

function FileBrowser({ cwd, selected, onSelect }: { cwd: string; selected?: string; onSelect(path: string): void }) {
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; status: 'loading' | 'ready' | 'error'; results: FileEntry[]; error?: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const loadDir = useCallback((dir: string) => {
    setDirs((d) => ({ ...d, [dir]: { status: 'loading', entries: d[dir]?.entries ?? [] } }));
    api.files.list(cwd, dir).then(
      (entries) => setDirs((d) => ({ ...d, [dir]: { status: 'ready', entries } })),
      (err) => setDirs((d) => ({ ...d, [dir]: { status: 'error', entries: [], error: errorMessage(err) } })),
    );
  }, [cwd]);

  useEffect(() => {
    loadDir('');
  }, [loadDir]);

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

  const toggle = (dir: string) => {
    const open = expanded.has(dir);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(dir);
      else next.add(dir);
      return next;
    });
    if (!open && (!dirs[dir] || dirs[dir]!.status === 'error')) loadDir(dir);
  };

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (dir: string, depth: number) => {
      for (const entry of dirs[dir]?.entries ?? []) {
        out.push({ entry, depth });
        if (entry.type !== 'dir' || !expanded.has(entry.path)) continue;
        const child = dirs[entry.path];
        // A folder that fails to list (outside the project, permission denied, deleted) says so instead of looking empty.
        if (child?.status === 'error') out.push({ failedDir: entry.path, error: child.error ?? "Couldn't list this folder", depth: depth + 1 });
        else walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [dirs, expanded]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-row]') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[Math.min(buttons.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && i >= 0) {
      const b = buttons[i]!;
      if (b.dataset.type !== 'dir') return;
      const open = expanded.has(b.dataset.row!);
      if ((e.key === 'ArrowRight') !== open) {
        e.preventDefault();
        toggle(b.dataset.row!);
      }
    }
  };

  const root = dirs[''];
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface" data-testid="files-list">
      <div className="flex h-10 shrink-0 items-center border-b border-border px-2">
        <label className="flex h-7 w-full min-w-0 items-center gap-2 rounded-control border border-border bg-surface-2 px-2 transition-colors focus-within:border-primary">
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
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5" onKeyDown={onKeyDown}>
        {search ? (
          search.status === 'error' ? (
            <EmptyState size="sm" icon={CircleAlert} tone="error" title="Search failed">{search.error}</EmptyState>
          ) : search.status === 'ready' && search.results.length === 0 ? (
            <EmptyState size="sm" icon={SearchX} title="No matching files">Nothing matches “{search.query}”.</EmptyState>
          ) : (
            <div role="listbox" aria-label="Matching files">
              {search.results.map((f) => (
                <FileRow key={f.path} entry={f} depth={0} showDir selected={f.path === selected} onClick={() => onSelect(f.path)} />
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
            action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => loadDir('')}>Try again</Button>}
          >
            {root.error}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState size="sm" icon={Folder} title="Empty folder" />
        ) : (
          <div role="tree" aria-label="Files">
            {rows.map((row) => {
              if ('failedDir' in row) {
                return (
                  <div
                    key={`error:${row.failedDir}`}
                    role="alert"
                    className="flex min-h-[26px] min-w-0 items-center gap-1.5 pr-1 text-[11.5px] text-error-text"
                    style={{ paddingLeft: 6 + row.depth * 14 + 18 }}
                    data-testid="files-dir-error"
                  >
                    <CircleAlert size={12} aria-hidden className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate" title={row.error}>{row.error}</span>
                    <button
                      type="button"
                      onClick={() => loadDir(row.failedDir)}
                      className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-text-2 hover:bg-surface-3 hover:text-text"
                    >
                      Retry
                    </button>
                  </div>
                );
              }
              const { entry, depth } = row;
              const dir = entry.type === 'dir';
              const open = dir && expanded.has(entry.path);
              return (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  depth={depth}
                  expanded={dir ? open : undefined}
                  loading={open && dirs[entry.path]?.status === 'loading'}
                  selected={entry.path === selected}
                  onClick={() => (dir ? toggle(entry.path) : onSelect(entry.path))}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function FileRow({ entry, depth, expanded, loading, selected, showDir, onClick }: {
  entry: FileEntry; depth: number; expanded?: boolean; loading?: boolean; selected?: boolean; showDir?: boolean; onClick(): void;
}) {
  const dir = entry.type === 'dir';
  const Icon = dir ? (expanded ? FolderOpen : Folder) : /\.(tsx?|jsx?|mjs|cjs|json|css|html|md|py|rs|go|swift|kt|rb|sh|ya?ml|toml)$/i.test(entry.name) ? FileCode : File;
  const parent = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
  return (
    <button
      type="button"
      data-row={entry.path}
      data-type={entry.type}
      role={showDir ? 'option' : 'treeitem'}
      aria-selected={selected}
      aria-expanded={expanded}
      aria-level={showDir ? undefined : depth + 1}
      onClick={onClick}
      title={entry.path}
      className={cn(
        'flex h-[26px] w-full min-w-0 items-center gap-1.5 rounded-[6px] pr-2 text-left text-[12.5px] transition-colors duration-150',
        selected ? 'bg-surface-3 text-text' : 'text-text-2 hover:bg-surface-2 hover:text-text',
        entry.ignored && 'opacity-55',
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      <span className="flex size-3 shrink-0 items-center justify-center text-text-4">
        {dir && (loading ? <Spinner size={10} /> : <ChevronRight size={12} aria-hidden className={cn('transition-transform duration-150', expanded && 'rotate-90')} />)}
      </span>
      <Icon size={13} aria-hidden className={cn('shrink-0', dir ? 'text-text-3' : 'text-text-4')} />
      <span className="min-w-0 shrink-0 truncate">{entry.name}</span>
      {showDir && parent && <span className="min-w-0 truncate font-mono text-[10.5px] text-text-4">{parent}</span>}
    </button>
  );
}

// ---- preview ----------------------------------------------------------------------------------------------------------

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FilePreviewPane({ cwd, path }: { cwd: string; path?: string }) {
  const [state, setState] = useState<{ path?: string; preview?: FilePreview; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    api.files.read(cwd, path).then(
      (preview) => !cancelled && setState({ path, preview }),
      (err) => !cancelled && setState({ path, error: errorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, path, attempt]);

  if (!path) {
    return <EmptyState className="flex-1" icon={FileCode} title="Select a file to preview">Browse the project on the left, or filter by name.</EmptyState>;
  }
  const current = state.path === path ? state : undefined;
  const preview = current?.preview;

  const copy = () => {
    if (!preview) return;
    void api.app.copyText(preview.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="file-preview">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
        <FileCode size={13} aria-hidden className="shrink-0 text-text-3" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-2" title={path}>{path}</span>
        {preview && (
          <span className="shrink-0 font-mono text-[10.5px] text-text-4">
            {[preview.language ?? languageForPath(path), formatSize(preview.size)].filter((x) => x && x !== 'text').join(' · ')}
          </span>
        )}
        <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy contents'} size="sm" disabled={!preview || preview.binary} onClick={copy} />
      </div>
      {!current ? (
        <div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label="Loading file">
          <Skeleton lines={12} height={10} />
        </div>
      ) : current.error ? (
        <EmptyState
          className="flex-1"
          size="sm"
          icon={CircleAlert}
          tone="error"
          title="Couldn't open the file"
          action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11px]">{current.error}</span>
        </EmptyState>
      ) : preview?.binary ? (
        <EmptyState className="flex-1" size="sm" icon={File} title="Binary file">
          {formatSize(preview.size)} · no preview
        </EmptyState>
      ) : preview ? (
        <>
          <CodeLines code={preview.content} language={preview.language ?? languageForPath(path)} />
          {preview.truncated && (
            <div className="shrink-0 border-t border-border bg-surface px-4 py-1.5 text-[11.5px] text-text-3" role="note">
              Showing the beginning of a {formatSize(preview.size)} file. Open it in an editor to see the rest.
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

/** Full-bleed code with a line-number gutter (CodeBlock styling without the card). */
function CodeLines({ code, language }: { code: string; language?: string }) {
  const text = code.replace(/\n$/, '');
  const highlighted = useHighlighted(text, language);
  const lines = text.split('\n');
  const width = String(lines.length).length;
  if (text === '') return <EmptyState className="flex-1" size="sm" icon={File} title="Empty file" />;
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-terminal">
      <pre className="selectable min-w-max py-2 font-mono text-[11.5px] leading-[19px] text-diff-context">
        <code>
          {lines.map((line, i) => {
            const tokens = highlighted?.[i];
            const match = tokens && tokens.tokens.map((t) => t.content).join('') === line;
            return (
              <div key={i} className="flex gap-3 pr-4">
                <span className="shrink-0 pl-4 text-right text-[10px] text-diff-gutter select-none" style={{ width: `calc(${width}ch + 16px)` }}>
                  {i + 1}
                </span>
                <span className="whitespace-pre">
                  {line !== '' && match
                    ? tokens!.tokens.map((t, j) => (
                      <span key={j} className="shiki-token" style={t.style}>
                        {t.content}
                      </span>
                    ))
                    : line || ' '}
                </span>
              </div>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
