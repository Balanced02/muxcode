// New project (⌘N; DESIGN §0 R1 wording, §6.4): add a folder that is already on this Mac (app.pickDirectory → projects.add) or clone
// a Git URL into a chosen parent folder (projects.clone). "Paste a Git URL with ⌘V" on home opens it pre-filled (projectActions).
// Mounted by App from uiStore.newWorkspaceOpen; the routine dialog (DESIGN §6.11) stacks its own locked to cloning (`lockMode`: a folder
// is only added when the routine is saved) and takes the new project through `onCreated` instead of the navigation to it.

import { FolderOpen, GitBranch, Link } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Project } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { InputField } from '../ui/InputField';
import { isCloneUrl, repoNameFromUrl, upsertProject, useNewProjectDraft } from './projectActions';

type Mode = 'folder' | 'clone';

export interface NewWorkspaceDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The tab it opens on (default 'folder'); a pasted Git URL draft still opens the clone tab. */
  initialMode?: Mode;
  /** Called with the added or cloned project (already in the projects store) instead of navigating to its overview. */
  onCreated?(project: Project): void;
  /** Only `initialMode`: no Add a folder / Clone switch, and the description speaks of that mode alone. */
  lockMode?: boolean;
  /** Dialog pass-through: where focus goes when it closes (a dialog under this one gives it to one of its controls). */
  onCloseAutoFocus?(e: Event): void;
}

const DESCRIPTION: Record<Mode | 'both', string> = {
  both: "Add a folder that's already on this Mac, or clone a repository.",
  folder: "Add a folder that's already on this Mac.",
  clone: 'Clone a repository to this Mac.',
};

export function NewWorkspaceDialog({ open, onOpenChange, initialMode = 'folder', onCreated, lockMode = false, onCloseAutoFocus }: NewWorkspaceDialogProps) {
  const appInfo = useAppStore((s) => s.appInfo);
  const settings = useAppStore((s) => s.settings);
  const navigate = useUiStore((s) => s.navigate);
  const home = appInfo?.home;

  const [mode, setMode] = useState<Mode>('folder');
  const [folder, setFolder] = useState('');
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submitting = useRef(false);   // Enter + click before the re-render must not start two clones

  // Reset once per open. Not on `home` changes: appInfo arriving while the dialog is open must not wipe a pasted URL (the draft is
  // consumed here).
  useEffect(() => {
    if (!open) return;
    // A pasted-URL draft switches to clone, unless the mode is locked to adding a folder (then it waits for the next New project).
    const draft = lockMode && initialMode === 'folder' ? undefined : useNewProjectDraft.getState().url;
    if (draft) useNewProjectDraft.getState().setUrl(undefined);
    setMode(draft ? 'clone' : initialMode);
    setUrl(draft ?? '');
    setFolder('');
    const app = useAppStore.getState();
    const appHome = app.appInfo?.home;
    setParent(app.settings?.reposRoots[0] ?? (appHome ? `${appHome}/Projects` : ''));
    setBusy(false);
    setError(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open (above); `initialMode` / `lockMode` are read then
  }, [open]);

  // Settings/appInfo that load after opening fill an empty "Clone into" without touching anything the user chose.
  const fallbackParent = settings?.reposRoots[0] ?? (home ? `${home}/Projects` : '');
  useEffect(() => {
    if (open && fallbackParent) setParent((prev) => prev || fallbackParent);
  }, [open, fallbackParent]);

  const pick = async (apply: (dir: string) => void) => {
    try {
      const dir = await api.app.pickDirectory();
      if (dir) apply(dir);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const trimmedUrl = url.trim();
  const urlError = trimmedUrl && !isCloneUrl(trimmedUrl) ? 'Enter a Git URL, e.g. https://git.example.com/acme/harbor.git or git@git.example.com:acme/harbor.git' : undefined;
  const repoName = trimmedUrl ? repoNameFromUrl(trimmedUrl) : '';
  const canSubmit = !busy && (mode === 'folder' ? !!folder : !!trimmedUrl && !urlError && !!parent && !!repoName);

  const submit = async () => {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const project = mode === 'folder' ? await api.projects.add(folder) : await api.projects.clone(trimmedUrl, parent);
      upsertProject(project);
      onOpenChange(false);
      if (onCreated) onCreated(project);
      else navigate({ name: 'workspace', projectId: project.id });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title="New project"
      description={DESCRIPTION[lockMode ? initialMode : 'both']}
      showTitle
      width={480}
      placement="center"
      onCloseAutoFocus={onCloseAutoFocus}
      actions={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit} loading={busy} shortcut="↵">
            {mode === 'folder' ? 'Add project' : busy ? 'Cloning…' : 'Clone and add'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {!lockMode && (
          <SegmentedControl<Mode>
            aria-label="How to add the project"
            value={mode}
            onValueChange={(m) => {
              setMode(m);
              setError(undefined);
            }}
            options={[
              { value: 'folder', label: 'Add a folder' },
              { value: 'clone', label: 'Clone from Git URL' },
            ]}
            className="self-start"
          />
        )}

        {mode === 'folder' ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-text-2">Folder</span>
            <div className="flex items-center gap-2">
              <div
                className="flex h-[38px] min-w-0 flex-1 items-center gap-2 rounded-input border border-border bg-surface-2 px-3"
                title={folder || undefined}
              >
                <FolderOpen aria-hidden size={14} className="shrink-0 text-text-3" />
                <span className={folder ? 'selectable truncate font-mono text-[12px] text-text' : 'truncate text-[13px] text-text-3'} data-testid="new-project-folder">
                  {folder ? tildify(folder, home) : 'No folder chosen'}
                </span>
              </div>
              <Button variant="secondary" onClick={() => void pick(setFolder)} autoFocus>
                Choose…
              </Button>
            </div>
            <p className="text-[12px] text-text-3">Any folder works; git features appear when it's a repository. You can also drop a folder on the sidebar.</p>
          </div>
        ) : (
          <>
            <InputField
              label="Git URL"
              icon={Link}
              mono
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="git@git.example.com:acme/harbor.git"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              error={urlError}
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-text-2">Clone into</span>
              <div className="flex items-center gap-2">
                <div className="flex h-[38px] min-w-0 flex-1 items-center gap-2 rounded-input border border-border bg-surface-2 px-3" title={parent || undefined}>
                  <FolderOpen aria-hidden size={14} className="shrink-0 text-text-3" />
                  <span className={parent ? 'selectable truncate font-mono text-[12px] text-text' : 'truncate text-[13px] text-text-3'}>
                    {parent ? tildify(parent, home) : 'Choose a folder'}
                  </span>
                </div>
                <Button variant="secondary" onClick={() => void pick(setParent)}>
                  Choose…
                </Button>
              </div>
              {repoName && parent && !urlError && (
                <p className="flex items-center gap-1.5 text-[12px] text-text-3">
                  <GitBranch aria-hidden size={12} className="shrink-0" />
                  <span className="truncate">
                    Creates <span className="font-mono text-text-2">{tildify(`${parent.replace(/\/+$/, '')}/${repoName}`, home)}</span>
                  </span>
                </p>
              )}
            </div>
          </>
        )}

        {settings && mode === 'clone' && settings.reposRoots.length === 0 && !parent && (
          <p className="text-[12px] text-text-3">Tip: set your project folders in Settings to pick a default location.</p>
        )}

        {error && (
          <p role="alert" className="selectable rounded-control border border-[color-mix(in_srgb,var(--mux-error)_30%,var(--mux-border))] bg-error-soft px-3 py-2 text-[12px] break-words text-error-text">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
