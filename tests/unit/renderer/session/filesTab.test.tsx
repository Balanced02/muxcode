// @vitest-environment jsdom
// Files tab editor (DESIGN §6.1 Files · ARCHITECTURE §6 Files tab): the tree opens files in tabs, edits mark them unsaved and ⌘S saves; new
// files and folders are typed in place, F2 renames (the tab follows), Move to Trash asks first (the tab closes); closing an unsaved tab asks to
// save; a change on disk reloads an untouched tab and puts a banner on an edited one; git changes colour the tree. Monaco is replaced by a
// textarea editor that keeps a buffer like the real one; the files are the browser mock's, in memory.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/renderer/src/lib/api';
import { resetBuffers } from '../../../../src/renderer/src/lib/editorBuffers';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { useEditorStore, type EditorTab } from '../../../../src/renderer/src/state/editorStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { FilesTab } from '../../../../src/renderer/src/components/session/files/FilesTab';
import { HARBOR, installDomShims, resetSessionStore } from './fixtures';

vi.mock('../../../../src/renderer/src/components/editor/CodeEditor', async () => {
  const { useEffect, useState } = await import('react');
  const { setBuffer } = await import('../../../../src/renderer/src/lib/editorBuffers');
  const { useEditorStore } = await import('../../../../src/renderer/src/state/editorStore');
  /** Per open file, like a Monaco model: its text, the saved text, and its path (renames move it). */
  const models = new Map<string, { text: string; saved: string; path: string }>();
  let repaint = () => undefined as void;
  return {
    default: function FakeEditor({ cwd, tab, onSave, onCursor }: { cwd: string; tab: EditorTab; onSave(): void; onCursor(i: unknown): void }) {
      const [, setTick] = useState(0);
      const key = `${cwd}|${tab.path}`;
      let model = models.get(key);
      if (!model) {
        const m = { text: tab.file?.content ?? '', saved: tab.file?.content ?? '', path: tab.path };
        model = m;
        models.set(key, m);
        setBuffer(cwd, tab.path, {
          getText: () => m.text,
          setText: (t) => {
            m.text = t;
            m.saved = t;
            useEditorStore.getState().setDirty(cwd, m.path, false);
            repaint();
          },
          markSaved: () => {
            m.saved = m.text;
          },
          rename: (p) => {
            models.delete(`${cwd}|${m.path}`);
            m.path = p;
            models.set(`${cwd}|${p}`, m);
          },
          dispose: () => {
            models.delete(`${cwd}|${m.path}`);
          },
        });
      }
      useEffect(() => {
        repaint = () => setTick((n) => n + 1);
        onCursor({ path: tab.path, line: 1, column: 1, selected: 0, tabSize: 2, insertSpaces: true, eol: 'LF', language: 'TypeScript' });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once per shown file
      }, [tab.path]);
      const m = model;
      return (
        <textarea
          aria-label="Code editor"
          value={m.text}
          onChange={(e) => {
            m.text = e.target.value;
            setTick((n) => n + 1);
            useEditorStore.getState().setDirty(cwd, m.path, m.text !== m.saved);
          }}
          onKeyDown={(e) => {
            if (e.key === 's' && e.metaKey) {
              e.preventDefault();
              onSave();
            }
          }}
        />
      );
    },
  };
});

const CONV = 'conv-carer-home';

beforeAll(installDomShims);
beforeEach(() => {
  resetSessionStore();
  resetBuffers();
  useEditorStore.setState({ byCwd: {}, closeAsk: undefined });
  window.location.hash = `#/s/${CONV}/files`;
  useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'files' }, query: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const tree = () => screen.getByRole('tree', { name: 'Files' });
const row = (path: string) => document.querySelector<HTMLButtonElement>(`button[data-row="${path}"]`)!;
const tabs = () => screen.queryAllByTestId('editor-tab').map((t) => [t.getAttribute('data-path'), t.hasAttribute('data-dirty')]);
const editor = () => screen.getByRole('textbox', { name: 'Code editor' }) as HTMLTextAreaElement;

async function renderFiles() {
  render(<FilesTab cwd={HARBOR} />);
  await screen.findByRole('tree', { name: 'Files' });
}

async function openFile(folder: string, path: string) {
  if (folder && !row(path)) {
    fireEvent.click(row(folder));
    await waitFor(() => expect(row(path)).toBeTruthy());
  }
  fireEvent.click(row(path));
  await waitFor(() => expect(editor()).toBeTruthy());
}

describe('Files tab editor', () => {
  it('a file opens in a tab; an edit marks it unsaved; ⌘S saves it to disk; the status bar describes the file', async () => {
    await renderFiles();
    expect(screen.getByText('Open a file to edit it')).toBeTruthy();
    await openFile('', 'README.md');
    expect(tabs()).toEqual([['README.md', false]]);
    expect(editor().value).toBe('# Harbor\n\nCarer scheduling app (placeholder project).\n');
    expect(row('README.md').getAttribute('aria-selected')).toBe('true');

    fireEvent.change(editor(), { target: { value: '# Harbor\n\nBerth scheduling for small marinas.\n' } });
    expect(tabs()).toEqual([['README.md', true]]);
    expect(screen.getByTestId('editor-status').textContent).toMatch(/README\.md.*Unsaved.*Ln 1, Col 1.*Spaces: 2.*LF.*UTF-8.*TypeScript/);
    const write = vi.spyOn(api.files, 'write');
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 's', metaKey: true });
    });
    await waitFor(() => expect(tabs()).toEqual([['README.md', false]]));
    expect(write).toHaveBeenCalledWith(HARBOR, 'README.md', '# Harbor\n\nBerth scheduling for small marinas.\n', { expected: expect.objectContaining({ hash: expect.any(String) }) });
    expect((await api.files.open(HARBOR, 'README.md')).content).toBe('# Harbor\n\nBerth scheduling for small marinas.\n');
  });

  it('New File is typed in place and opens; F2 renames (the tab follows); Move to Trash asks first and closes the tab', async () => {
    await renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'New file' }));
    const input = await screen.findByRole('textbox', { name: 'New file name' });
    fireEvent.change(input, { target: { value: 'docs/berths.md' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(tabs()).toEqual([['docs/berths.md', false]]));
    expect(row('docs')).toBeTruthy();

    fireEvent.change(await screen.findByRole('textbox', { name: 'Code editor' }), { target: { value: '# Berths\n' } });
    row('docs/berths.md').focus();
    fireEvent.keyDown(row('docs/berths.md'), { key: 'F2' });
    const rename = (await screen.findByRole('textbox', { name: 'Rename berths.md' })) as HTMLInputElement;
    expect([rename.selectionStart, rename.selectionEnd]).toEqual([0, 'berths'.length]);   // the name without its extension
    fireEvent.change(rename, { target: { value: 'marinas.md' } });
    await act(async () => {
      fireEvent.keyDown(rename, { key: 'Enter' });
    });
    await waitFor(() => expect(tabs()).toEqual([['docs/marinas.md', true]]));   // unsaved edits kept
    expect(row('docs/marinas.md')).toBeTruthy();

    fireEvent.change(await screen.findByRole('textbox', { name: 'Code editor' }), { target: { value: '' } });   // back to saved: nothing to lose
    await waitFor(() => expect(tabs()).toEqual([['docs/marinas.md', false]]));
    fireEvent.contextMenu(row('docs/marinas.md'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Move to Trash/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Move “marinas.md” to the Trash?' });
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Move to Trash' }));
    });
    await waitFor(() => expect(tabs()).toEqual([]));
    await expect(api.files.open(HARBOR, 'docs/marinas.md')).rejects.toThrow(/ENOENT/);

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const folder = await screen.findByRole('textbox', { name: 'New folder name' });
    fireEvent.change(folder, { target: { value: 'bad//name' } });
    fireEvent.keyDown(folder, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toContain('empty folder names');
    fireEvent.keyDown(folder, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'New folder name' })).toBeNull();
  });

  it('closing a tab with unsaved edits asks: Don\'t Save closes it, Save saves and closes; ⌘W closes the active tab', async () => {
    await renderFiles();
    await openFile('', 'package.json');
    fireEvent.change(editor(), { target: { value: '{ "name": "harbor" }\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close package.json (unsaved)' }));
    const ask = await screen.findByRole('dialog', { name: 'Save changes to “package.json”?' });
    await act(async () => {
      fireEvent.click(within(ask).getByTestId('editor-close-save'));
    });
    await waitFor(() => expect(tabs()).toEqual([]));
    expect((await api.files.open(HARBOR, 'package.json')).content).toBe('{ "name": "harbor" }\n');

    await openFile('', 'README.md');
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation: { id: CONV, cwd: HARBOR } as never } } });
    fireEvent.change(editor(), { target: { value: 'scratch\n' } });
    act(() => runMenuAction('closeTab'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Save changes to “README.md”?' })).getByTestId('editor-close-discard'));
    await waitFor(() => expect(tabs()).toEqual([]));
    expect((await api.files.open(HARBOR, 'README.md')).content).not.toBe('scratch\n');
  });

  it('a change on disk reloads an untouched tab and puts a banner on an edited one; git changes colour the tree', async () => {
    await renderFiles();
    await openFile('', 'package.json');
    await openFile('', 'README.md');
    fireEvent.change(editor(), { target: { value: '# mine\n' } });
    await api.files.write(HARBOR, 'README.md', '# Claude edited this\n');
    await api.files.write(HARBOR, 'package.json', '{ "name": "claude" }\n');
    await act(async () => {
      emitLocalMuxEvent({ type: 'git.changed', cwd: HARBOR });
      await new Promise((r) => setTimeout(r, 250));
    });
    const banner = await screen.findByTestId('editor-conflict');
    expect(banner.textContent).toContain('Changed on disk while you were editing.');
    expect(editor().value).toBe('# mine\n');
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Use the version on disk' }));
    });
    await waitFor(() => expect(editor().value).toBe('# Claude edited this\n'));
    expect(screen.queryByTestId('editor-conflict')).toBeNull();

    fireEvent.click(screen.getAllByTestId('editor-tab')[0]!);
    await waitFor(() => expect(editor().value).toBe('{ "name": "claude" }\n'));   // the untouched tab reloaded by itself

    await waitFor(() => expect(row('package.json').getAttribute('data-git')).toBe('M'));
    expect(within(tree()).getAllByRole('treeitem').length).toBeGreaterThan(3);
  });
});
