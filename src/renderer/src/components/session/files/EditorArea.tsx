// Files tab editor area (DESIGN §6.1 Files · ARCHITECTURE §6 Files tab): the open files as tabs (unsaved dot, close, middle-click), a banner
// when a file changed or was deleted on disk while it had unsaved edits, the code editor (components/editor/CodeEditor, Monaco, loaded on
// first use) or why a file can't be edited here, and a status bar (cursor, indentation, line endings, encoding, language).

import { CircleAlert, File, FileCode, FolderSearch, RotateCw, X } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import type { EditorTab } from '../../../state/editorStore';
import { useEditorStore } from '../../../state/editorStore';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import type { CursorInfo } from '../../editor/CodeEditor';

const CodeEditor = lazy(() => import('../../editor/CodeEditor'));

const EMPTY_TABS: EditorTab[] = [];
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EditorArea({ cwd }: { cwd: string }) {
  const tabs = useEditorStore((s) => s.byCwd[cwd]?.tabs ?? EMPTY_TABS);
  const active = useEditorStore((s) => s.byCwd[cwd]?.active);
  const store = useEditorStore.getState;
  const tab = tabs.find((t) => t.path === active);
  const [cursor, setCursor] = useState<CursorInfo>();

  // Tabs that share a file name show their folder too.
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tabs) counts.set(basename(t.path), (counts.get(basename(t.path)) ?? 0) + 1);
    return counts;
  }, [tabs]);

  if (tabs.length === 0) {
    return (
      <EmptyState className="flex-1" icon={FileCode} title="Open a file to edit it">
        Pick a file on the left. ⌘S saves, ⌘W closes the tab.
      </EmptyState>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-terminal" data-testid="editor-area">
      <div role="tablist" aria-label="Open files" className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-border bg-surface">
        {tabs.map((t) => {
          const selected = t.path === active;
          const name = basename(t.path);
          const folder = (duplicateNames.get(name) ?? 0) > 1 && t.path.includes('/') ? t.path.slice(0, t.path.lastIndexOf('/')) : '';
          return (
            <div
              key={t.path}
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              data-testid="editor-tab"
              data-path={t.path}
              data-dirty={t.dirty || undefined}
              title={t.path}
              onClick={() => store().activate(cwd, t.path)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();   // no autoscroll
              }}
              onAuxClick={(e) => {
                if (e.button === 1) store().requestClose(cwd, t.path);
              }}
              className={cn(
                'group flex max-w-[240px] min-w-0 shrink-0 cursor-default items-center gap-1.5 border-r border-border pr-1 pl-3 text-[12px] transition-colors duration-150',
                selected ? 'bg-terminal text-text shadow-[inset_0_-2px_0_var(--mux-primary)]' : 'text-text-3 hover:bg-surface-2 hover:text-text-2',
              )}
            >
              <FileCode size={12} aria-hidden className="shrink-0 text-text-4" />
              <span className={cn('min-w-0 truncate', t.conflict === 'deleted' && 'line-through')}>{name}</span>
              {folder && <span className="min-w-0 truncate text-[10.5px] text-text-4">{folder}</span>}
              {t.conflict && <CircleAlert size={11} aria-label="Changed on disk" className="shrink-0 text-warning" />}
              <button
                type="button"
                aria-label={`Close ${name}${t.dirty ? ' (unsaved)' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  store().requestClose(cwd, t.path);
                }}
                className="relative flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-3 hover:bg-surface-3 hover:text-text"
              >
                {t.dirty && <span aria-hidden className="size-2 rounded-full bg-text-2 group-hover:hidden" data-testid="editor-tab-dirty" />}
                <X size={12} aria-hidden className={cn(t.dirty ? 'hidden group-hover:block' : selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')} />
              </button>
            </div>
          );
        })}
      </div>

      {tab && <ConflictBanner cwd={cwd} tab={tab} />}

      <div className="flex min-h-0 flex-1 flex-col">
        {!tab ? null : tab.status === 'loading' ? (
          <div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label="Loading file">
            <Skeleton lines={12} height={10} />
          </div>
        ) : tab.status === 'error' ? (
          <EmptyState
            className="flex-1"
            size="sm"
            icon={CircleAlert}
            tone="error"
            title="Couldn't open the file"
            action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => void store().open(cwd, tab.path)}>Try again</Button>}
          >
            <span className="selectable font-mono text-[11px]">{tab.error}</span>
          </EmptyState>
        ) : tab.file?.binary || tab.file?.tooLarge ? (
          <EmptyState
            className="flex-1"
            size="sm"
            icon={File}
            title={tab.file.binary ? "This file can't be edited here" : 'Too large to edit here'}
            action={<Button size="sm" variant="secondary" icon={FolderSearch} onClick={() => void api.app.revealPath(`${cwd.replace(/\/+$/, '')}/${tab.path}`)}>Reveal in Finder</Button>}
          >
            {formatSize(tab.file.version.size)} · {tab.file.binary ? 'binary or not UTF-8 text' : 'over 10 MB'}
          </EmptyState>
        ) : (
          <Suspense fallback={<div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label="Loading editor"><Skeleton lines={12} height={10} /></div>}>
            <CodeEditor
              key={cwd}
              cwd={cwd}
              tab={tab}
              onSave={() => void store().save(cwd, tab.path)}
              onCursor={setCursor}
            />
          </Suspense>
        )}
      </div>

      {tab && <StatusBar tab={tab} cursor={tab.status === 'ready' && cursor?.path === tab.path ? cursor : undefined} />}
      <CloseDialog />
    </div>
  );
}

function ConflictBanner({ cwd, tab }: { cwd: string; tab: EditorTab }) {
  const store = useEditorStore.getState;
  const name = basename(tab.path);
  if (tab.conflict === 'changed') {
    return (
      <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning-border bg-warning-soft px-3 py-1.5 text-[12px] text-text-2" data-testid="editor-conflict">
        <CircleAlert size={13} aria-hidden className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1" title={`“${name}” changed on disk while it had unsaved edits.`}>Changed on disk while you were editing.</span>
        <Button size="sm" variant="secondary" onClick={() => void store().reload(cwd, tab.path)}>Use the version on disk</Button>
        <Button size="sm" variant="secondary" onClick={() => void store().save(cwd, tab.path, { overwrite: true })}>Save mine over it</Button>
      </div>
    );
  }
  if (tab.conflict === 'deleted') {
    return (
      <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning-border bg-warning-soft px-3 py-1.5 text-[12px] text-text-2" data-testid="editor-conflict">
        <CircleAlert size={13} aria-hidden className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1" title={`“${name}” was deleted on disk.`}>Deleted on disk.</span>
        <Button size="sm" variant="secondary" onClick={() => void store().save(cwd, tab.path)}>Save to restore it</Button>
        <Button size="sm" variant="secondary" onClick={() => store().close(cwd, tab.path)}>Close</Button>
      </div>
    );
  }
  if (tab.file?.readOnly) {
    return (
      <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-[12px] text-text-3" data-testid="editor-readonly">
        <CircleAlert size={13} aria-hidden className="shrink-0" />
        Read-only: you don't have permission to change this file.
      </div>
    );
  }
  return null;
}

function StatusBar({ tab, cursor }: { tab: EditorTab; cursor?: CursorInfo }) {
  const file = tab.file;
  const items = [
    tab.saving ? 'Saving…' : tab.dirty ? 'Unsaved' : undefined,
    cursor && `Ln ${cursor.line}, Col ${cursor.column}${cursor.selected ? ` (${cursor.selected} selected)` : ''}`,
    cursor && (cursor.insertSpaces ? `Spaces: ${cursor.tabSize}` : `Tab Size: ${cursor.tabSize}`),
    file && !file.binary && !file.tooLarge && (cursor?.eol ?? (file.eol === 'crlf' ? 'CRLF' : 'LF')),
    file && !file.binary && !file.tooLarge && (file.bom ? 'UTF-8 with BOM' : 'UTF-8'),
    cursor?.language,
  ].filter(Boolean);
  return (
    <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-surface px-3 text-[10.5px] text-text-3 tabular" data-testid="editor-status">
      <span className="min-w-0 flex-1 truncate font-mono">{tab.path}</span>
      {items.map((item, i) => (
        <span key={i} className={cn('shrink-0', i === 0 && tab.dirty && !tab.saving && 'text-warning-text')}>{item}</span>
      ))}
    </div>
  );
}

/** "Save changes to “x”?" for a tab with unsaved edits that asked to close. */
function CloseDialog() {
  const ask = useEditorStore((s) => s.closeAsk);
  const store = useEditorStore.getState;
  const [busy, setBusy] = useState(false);
  const name = ask ? basename(ask.path) : '';
  return (
    <Dialog
      open={!!ask}
      onOpenChange={(o) => !o && store().cancelClose()}
      title={`Save changes to “${name}”?`}
      description="Your changes are lost if you don't save them."
      showTitle
      width={480}
      placement="center"
      actions={
        <>
          <Button variant="secondary" onClick={() => ask && store().close(ask.cwd, ask.path)} data-testid="editor-close-discard">Don't Save</Button>
          <span className="flex-1" />
          <Button variant="secondary" onClick={() => store().cancelClose()}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy}
            data-testid="editor-close-save"
            onClick={async () => {
              if (!ask) return;
              setBusy(true);
              const saved = await store().save(ask.cwd, ask.path);
              setBusy(false);
              if (saved) store().close(ask.cwd, ask.path);
              else store().cancelClose();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="px-5 pb-1 text-[12.5px] text-text-3">{ask?.path}</div>
    </Dialog>
  );
}
