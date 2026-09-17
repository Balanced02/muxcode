// Editing files (ARCHITECTURE §5.12 editing · §6 Files tab): the limits and messages main and the renderer share, and the checks for a
// name typed into the file tree. Pure.

/** Editing files over this size is refused (files.open `tooLarge`, files.write). */
export const FILE_EDIT_MAX_BYTES = 10 * 1024 * 1024;

/** files.write's rejection when the file changed on disk since the version the editor has (the renderer offers overwrite or reload). */
export const FILE_CHANGED_MESSAGE = 'The file changed on disk since it was opened';

/** The IPC error for a stale save (Electron prefixes the message; match the text). */
export function isFileChangedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return message.includes(FILE_CHANGED_MESSAGE);
}

/**
 * Why a name typed for a new file or folder, or a rename, can't be used; undefined when it can. It may include folders ("src/new.ts"):
 * each part must be non-empty, not "." or "..", and without a backslash or NUL.
 */
export function newPathError(name: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a name';
  if (trimmed.startsWith('/')) return 'Use a name inside the folder, not an absolute path';
  const parts = trimmed.replace(/\/+$/, '').split('/');
  for (const part of parts) {
    if (part === '') return "A name can't contain empty folder names (//)";
    if (part === '.' || part === '..') return `“${part}” isn't a valid name`;
    if (/[\\\0]/.test(part)) return "A name can't contain \\ or NUL";
    if (part.length > 255) return 'A name is at most 255 characters';
  }
  return undefined;
}

/** "src/app.ts" -> "src"; "app.ts" -> "". */
export function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/**
 * A repository-root-relative path (git status) as a path inside the session folder `cwd`, or undefined when it lies outside it. `root` is the
 * repository root (GitStatus.root); without one, or when it is `cwd`, the path is unchanged.
 */
export function repoPathInCwd(root: string | undefined, cwd: string, path: string): string | undefined {
  const r = root?.replace(/\/+$/, '');
  const c = cwd.replace(/\/+$/, '');
  if (!r || r === c) return path;
  if (!c.startsWith(`${r}/`)) return undefined;
  const prefix = `${c.slice(r.length + 1)}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

/** Joins a folder ('' for the root) and a relative name. */
export function joinPath(dir: string, name: string): string {
  const clean = name.trim().replace(/\/+$/, '');
  return dir ? `${dir}/${clean}` : clean;
}
