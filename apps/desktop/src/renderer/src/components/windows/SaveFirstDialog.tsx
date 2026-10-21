// "Save first" (DESIGN §6.20, sample png/b-7): moving a session to a window of its own while the Files editor has unsaved edits in its
// folder. The edits live in this window's editor buffers and cannot travel, so the owner is asked first: [Save and open in new window]
// saves every unsaved file of the folder and then opens the window; [Cancel] (or Esc) moves nothing. A save that fails (the file changed
// on disk meanwhile, or could not be written) keeps the dialog open and the session where it is. Moving a whole project (DESIGN §6.21)
// asks the same about every folder of its sessions.

import { create } from 'zustand';
import { useState } from 'react';
import { useEditorStore } from '../../state/editorStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { AppWindowArrow } from './windowIcons';

interface SaveFirstAsk {
  /** The folder whose unsaved files are saved; a project's move lists every folder of its sessions in `cwds` instead. */
  cwd?: string;
  cwds?: string[];
  /** "Save 2 files in Harbor before moving “Fix flaky login test”?" */
  projectName: string;
  title: string;
  /** What moves: a session (default), or the whole project ("Save 2 files before moving Harbor to its own window?"). */
  moving?: 'session' | 'project';
  resolve(saved: boolean): void;
}

const folders = (ask: Pick<SaveFirstAsk, 'cwd' | 'cwds'>): string[] => [...(ask.cwds ?? []), ...(ask.cwd !== undefined ? [ask.cwd] : [])];

const useSaveFirstStore = create<{ ask: SaveFirstAsk | null }>(() => ({ ask: null }));

/**
 * Asks to save the folder's unsaved files before its session moves (popOutSession). Resolves true once they are all saved, false when
 * the owner cancels. A second ask replaces the first, which resolves false.
 */
export function askSaveFirst(o: Omit<SaveFirstAsk, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    useSaveFirstStore.getState().ask?.resolve(false);
    useSaveFirstStore.setState({ ask: { ...o, resolve } });
  });
}

/** The title the dialog asks with. */
export function saveFirstTitle(count: number, projectName: string, title: string, moving: 'session' | 'project' = 'session'): string {
  const files = count === 1 ? '1 file' : `${count} files`;
  return moving === 'project' ? `Save ${files} before moving ${projectName} to its own window?` : `Save ${files} in ${projectName} before moving “${title}”?`;
}

export function SaveFirstDialog() {
  const ask = useSaveFirstStore((s) => s.ask);
  const [saving, setSaving] = useState(false);
  useEditorStore((s) => s.byCwd);   // re-render as files are saved
  const cwds = ask ? folders(ask) : [];
  const dirty = ask ? useEditorStore.getState().dirtyTabs().filter((t) => cwds.includes(t.cwd)) : [];
  const project = ask?.moving === 'project';
  const finish = (saved: boolean) => {
    ask?.resolve(saved);
    useSaveFirstStore.setState({ ask: null });
  };
  return (
    <Dialog
      open={!!ask}
      onOpenChange={(o) => !o && !saving && finish(false)}
      title={ask ? saveFirstTitle(Math.max(dirty.length, 1), ask.projectName, ask.title, ask.moving) : ''}
      description={project
        ? 'The Files editor has unsaved changes in this project. They’re saved first, then the project opens in its own window.'
        : 'The Files editor has unsaved changes in this project. They’re saved first, then the session opens in its own window.'}
      showTitle
      width={480}
      placement="center"
      actions={
        <>
          <span className="flex-1" />
          <Button variant="secondary" disabled={saving} onClick={() => finish(false)} data-testid="save-first-cancel">Cancel</Button>
          <Button
            variant="primary"
            icon={AppWindowArrow}
            loading={saving}
            data-testid="save-first-save"
            onClick={async () => {
              if (!ask) return;
              setSaving(true);
              let saved = true;
              for (const cwd of folders(ask)) if (!(await useEditorStore.getState().saveAll(cwd))) saved = false;
              setSaving(false);
              if (saved) finish(true);
            }}
          >
            Save and open in new window
          </Button>
        </>
      }
    >
      <ul className="mx-5 mb-1 flex max-h-[200px] flex-col gap-1 overflow-y-auto rounded-control border border-border bg-bg px-3 py-2.5 font-mono text-[11.5px] text-text-2" data-testid="save-first-files">
        {dirty.map((t) => (
          <li key={`${t.cwd}/${t.path}`} className="flex items-center gap-2 truncate" title={`${t.cwd}/${t.path}`}>
            <span aria-hidden className="size-[5px] shrink-0 rounded-full bg-text-2" />
            {t.path}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** Tests: no question pending. */
export function resetSaveFirstForTests(): void {
  useSaveFirstStore.setState({ ask: null });
}
