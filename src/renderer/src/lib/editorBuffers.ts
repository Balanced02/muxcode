// The text of the files open in the Files tab editor (ARCHITECTURE §6 Files tab): one buffer per folder and path, created by the editor
// (components/editor/CodeEditor: a Monaco model each) and used by the editor store to save, reload and follow renames. Outside React, so
// a buffer outlives switching tabs, sessions and views; closing the tab disposes it.

export interface EditorBuffer {
  /** The current text, with the file's line endings. */
  getText(): string;
  /** Replaces the text with the file's text on disk (one undoable edit) and counts it as saved. */
  setText(text: string, eol?: 'lf' | 'crlf'): void;
  /** The current text is what is on disk now. */
  markSaved(): void;
  /** The file moved: `path` is its new folder-relative path (the language may change with the name). */
  rename(path: string): void;
  dispose(): void;
}

const buffers = new Map<string, EditorBuffer>();
const keyOf = (cwd: string, path: string) => JSON.stringify([cwd, path]);

export function setBuffer(cwd: string, path: string, buffer: EditorBuffer): void {
  const key = keyOf(cwd, path);
  const previous = buffers.get(key);
  if (previous && previous !== buffer) previous.dispose();
  buffers.set(key, buffer);
}

export function bufferFor(cwd: string, path: string): EditorBuffer | undefined {
  return buffers.get(keyOf(cwd, path));
}

export function disposeBuffer(cwd: string, path: string): void {
  const key = keyOf(cwd, path);
  const buffer = buffers.get(key);
  if (!buffer) return;
  buffers.delete(key);
  buffer.dispose();
}

export function renameBuffer(cwd: string, from: string, to: string): void {
  const buffer = buffers.get(keyOf(cwd, from));
  if (!buffer || from === to) return;
  buffers.delete(keyOf(cwd, from));
  disposeBuffer(cwd, to);
  buffer.rename(to);
  buffers.set(keyOf(cwd, to), buffer);
}

/** Tests: forget every buffer (disposing them). */
export function resetBuffers(): void {
  for (const buffer of buffers.values()) buffer.dispose();
  buffers.clear();
}
