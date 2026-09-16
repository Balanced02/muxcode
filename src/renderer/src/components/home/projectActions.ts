// Project actions shared by the sidebar, home, the project overview and the New project dialog: add a folder (projects.add),
// pick + add, remove, the "paste a Git URL" draft that pre-fills New project, and where the New session popover anchors.

import { create } from 'zustand';
import type { Project } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';

/** Put a project returned by the API into the store right away (projects.changed follows, but the view shouldn't wait for it). */
export function upsertProject(p: Project): void {
  const s = useProjectsStore.getState();
  const exists = s.projects.some((x) => x.id === p.id);
  s.applyProjects(exists ? s.projects.map((x) => (x.id === p.id ? p : x)) : [...s.projects, p]);
}

/** projects.add(path); errors become a notice. Navigates to the project overview when asked. */
export async function addProjectPath(path: string, o: { navigate?: boolean } = {}): Promise<Project | undefined> {
  if (!path) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't read the dropped folder", detail: 'Drop a folder from Finder.' });
    return undefined;
  }
  try {
    const project = await api.projects.add(path);
    upsertProject(project);
    if (o.navigate) useUiStore.getState().navigate({ name: 'workspace', projectId: project.id });
    return project;
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't add the project", detail: errorMessage(err) });
    return undefined;
  }
}

/** app.pickDirectory → projects.add → project overview. */
export async function pickAndAddProject(): Promise<Project | undefined> {
  let dir: string | null;
  try {
    dir = await api.app.pickDirectory();
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't open the folder picker", detail: errorMessage(err) });
    return undefined;
  }
  return dir ? addProjectPath(dir, { navigate: true }) : undefined;
}

/** Folder paths of a drop (preload `pathForFile`; '' entries are skipped). */
export function droppedPaths(e: { dataTransfer: DataTransfer | null }): string[] {
  const files = Array.from(e.dataTransfer?.files ?? []);
  return files.map((f) => api.pathForFile(f)).filter(Boolean);
}

export function isFileDrag(e: { dataTransfer: DataTransfer | null }): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

/**
 * Add every dropped item; the last one that was added opens. A dropped file (not a folder) is refused by main ("Not a folder") and
 * shows a notice; the other items still go in.
 */
export async function addDroppedFolders(e: { dataTransfer: DataTransfer | null }): Promise<void> {
  const paths = droppedPaths(e);
  if (paths.length === 0) {
    await addProjectPath('');
    return;
  }
  let last: Project | undefined;
  for (const path of paths) last = (await addProjectPath(path)) ?? last;
  if (last) useUiStore.getState().navigate({ name: 'workspace', projectId: last.id });
}

/** projects.remove (app records only; files and Claude transcripts stay on disk). Leaves the project's routes. */
export async function removeProject(project: Project): Promise<boolean> {
  try {
    await api.projects.remove(project.id);
    const s = useProjectsStore.getState();
    const ui = useUiStore.getState();
    const route = ui.route;
    const onProject = (route.name === 'workspace' && route.projectId === project.id)
      || ((route.name === 'session' || route.name === 'handoff') && s.summaries.find((x) => x.conversation.id === route.conversationId)?.conversation.projectId === project.id);
    s.applyProjects(s.projects.filter((p) => p.id !== project.id));
    s.applySummaries(s.summaries.filter((x) => x.conversation.projectId !== project.id));
    if (onProject) ui.navigate({ name: 'home' }, { replace: true });
    useAppStore.getState().pushNotice({ level: 'success', message: `Removed ${project.name} from MuxCode` });
    return true;
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't remove the project", detail: errorMessage(err) });
    return false;
  }
}

// ---- "paste a Git URL with ⌘V" ------------------------------------------------------------------------------------------------

const GIT_HOSTS = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|dev\.azure\.com)$/i;

/** scp-style `user@host:path` (the user part can't start with "-", so it can never read as an ssh option). */
const SCP_URL = /^[\w][\w.-]*@[\w][\w.-]*:[\w~][\w./~-]*$/;
/** `scheme://[user@]host[:port]/path` for the transports MuxCode clones over (no file://, ext:: or fd::). */
const SCHEME_URL = /^(https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(\S+)$/i;

/**
 * Strict check for "paste a Git URL with ⌘V" on Home: single-line scheme URLs ending in .git or on a known host, or scp-style
 * `git@host:owner/repo(.git)`. Ordinary web links (`https://example.com/docs`) are not treated as clone URLs.
 */
export function looksLikeGitUrl(text: string): boolean {
  const t = text.trim();
  if (!isCloneUrl(t)) return false;
  if (SCP_URL.test(t)) return true;
  const [, , host, rest] = SCHEME_URL.exec(t)!;
  return /\.git\/?$/i.test(rest!) || (GIT_HOSTS.test(host!) && /^[^/]+\/[^/]+/.test(rest!));
}

/**
 * Lenient check for the New project clone field, where the user typed the URL on purpose: any http(s)/ssh/git URL with a repository
 * path (self-hosted servers often have no `.git` suffix), or scp-style. Whitespace, a leading "-", `ext::`/`fd::`/`file://` and local
 * paths are refused (main refuses them too: GitService.clone).
 */
export function isCloneUrl(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t) || t.length > 2048 || t.startsWith('-')) return false;
  if (SCP_URL.test(t)) return !!repoNameFromUrl(t);
  const m = SCHEME_URL.exec(t);
  if (!m) return false;
  const name = repoNameFromUrl(t);
  return !!name && name !== '.' && name !== '..' && !/[?#]/.test(m[3]!);
}

/** Directory name `git clone` creates for a URL ("harbor" for …/harbor.git). */
export function repoNameFromUrl(url: string): string {
  const parts = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).filter(Boolean);
  return parts.at(-1) ?? '';
}

interface NewProjectDraftState {
  /** Git URL to pre-fill the next time New project opens (consumed on open). */
  url?: string;
  setUrl(url: string | undefined): void;
}

export const useNewProjectDraft = create<NewProjectDraftState>()((set) => ({
  url: undefined,
  setUrl: (url) => set({ url }),
}));

/** Open New project on the clone tab with `url` filled in. */
export function openNewProjectWithUrl(url: string): void {
  useNewProjectDraft.getState().setUrl(url.trim());
  useUiStore.getState().setNewWorkspaceOpen(true);
}

/** CSS.escape where available (Chromium), else a quote/backslash escape good enough for attribute selectors (jsdom). */
export function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&');
}

// ---- New session popover anchor ------------------------------------------------------------------------------------------------

/**
 * Which element the New session popover anchors to: an element carrying `data-new-session-anchor="<key>"` (and optional
 * `data-new-session-side="right|bottom"`). Keys: `top` (sidebar row, default), `group:<projectId>` (a group's +), `workspace` (overview).
 */
let anchorKey = 'top';

export function setNewSessionAnchor(key: string): void {
  anchorKey = key;
}

export function newSessionAnchorKey(): string {
  return anchorKey;
}

/** Open New session for a project, anchored to `anchor`. */
export function openNewSessionFor(projectId: string | undefined, anchor = 'top'): void {
  setNewSessionAnchor(anchor);
  useUiStore.getState().openNewSession({ projectId });
}
