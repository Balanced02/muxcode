// Files tab editor store (state/editorStore; ARCHITECTURE §6 Files tab · §5.12 editing): tabs per folder, saving against the version the
// edits started from, conflicts with changes on disk (Claude's edits), reloads of untouched tabs, renames and deletes from the tree. Runs on
// the browser mock's in-memory files, with a fake buffer standing in for the Monaco model.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_CHANGED_MESSAGE } from '@shared/files';
import { api } from '../../../../src/renderer/src/lib/api';
import { bufferFor, resetBuffers, setBuffer, type EditorBuffer } from '../../../../src/renderer/src/lib/editorBuffers';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { HARBOR } from './fixtures';

const store = () => useEditorStore.getState();
const tab = (path: string) => store().byCwd[HARBOR]?.tabs.find((t) => t.path === path);

/** A buffer like the Monaco one: text, a saved marker, and the calls the store makes. */
function fakeBuffer(path: string, text: string) {
  const b = {
    text, saved: text, path, disposed: false,
    getText: () => b.text,
    setText: (t: string) => {
      b.text = t;
      b.saved = t;
    },
    markSaved: () => {
      b.saved = b.text;
    },
    rename: (p: string) => {
      b.path = p;
    },
    dispose: () => {
      b.disposed = true;
    },
    type(t: string) {
      b.text = t;
      store().setDirty(HARBOR, b.path, b.text !== b.saved);
    },
  };
  return b as typeof b & EditorBuffer;
}

async function openWithBuffer(path: string) {
  await store().open(HARBOR, path);
  const buffer = fakeBuffer(path, tab(path)!.file!.content);
  setBuffer(HARBOR, path, buffer);
  return buffer;
}

beforeEach(() => {
  useEditorStore.setState({ byCwd: {} });
  resetBuffers();
});
afterEach(() => vi.restoreAllMocks());

describe('editorStore', () => {
  it('opens a file in a tab (loading, then ready with its version); opening it again shows the same tab; a failed load retries', async () => {
    const opening = store().open(HARBOR, 'README.md');
    expect(tab('README.md')).toMatchObject({ status: 'loading', dirty: false });
    await opening;
    expect(tab('README.md')).toMatchObject({ status: 'ready', file: { content: '# Harbor\n\nCarer scheduling app (placeholder project).\n', binary: false } });
    expect(tab('README.md')!.version).toEqual(tab('README.md')!.file!.version);
    await store().open(HARBOR, 'package.json');
    await store().open(HARBOR, 'README.md');
    expect(store().byCwd[HARBOR]).toMatchObject({ active: 'README.md', tabs: [{ path: 'README.md' }, { path: 'package.json' }] });

    await store().open(HARBOR, 'src/nope.ts');
    expect(tab('src/nope.ts')).toMatchObject({ status: 'error', error: expect.stringContaining('ENOENT') });
    const open = vi.spyOn(api.files, 'open');
    await store().open(HARBOR, 'src/nope.ts');
    expect(open).toHaveBeenCalledWith(HARBOR, 'src/nope.ts');
  });

  it('saves the buffer against the version it started from; edits typed during the save stay unsaved', async () => {
    const buffer = await openWithBuffer('src/theme/colors.ts');
    buffer.type('export const primary = "#D97757";\n');
    expect(tab('src/theme/colors.ts')!.dirty).toBe(true);
    const write = vi.spyOn(api.files, 'write');
    expect(await store().save(HARBOR, 'src/theme/colors.ts')).toBe(true);
    expect(write).toHaveBeenCalledWith(HARBOR, 'src/theme/colors.ts', 'export const primary = "#D97757";\n', { expected: tab('src/theme/colors.ts')!.file!.version });
    expect(tab('src/theme/colors.ts')).toMatchObject({ dirty: false, saving: false });
    expect((await api.files.open(HARBOR, 'src/theme/colors.ts')).content).toBe('export const primary = "#D97757";\n');

    buffer.type('export const primary = "#8C7AE6";\n');
    write.mockImplementationOnce(async (...args) => {
      buffer.text = 'typed while saving\n';
      write.mockRestore();
      return api.files.write(...args);
    });
    await store().save(HARBOR, 'src/theme/colors.ts');
    expect(tab('src/theme/colors.ts')).toMatchObject({ dirty: true, saving: false });
  });

  it('a save over a change made on disk is refused with a conflict; overwrite saves; a deleted file conflicts as deleted', async () => {
    const buffer = await openWithBuffer('src/theme/spacing.ts');
    buffer.type('export const gap = 8;\n');
    await api.files.write(HARBOR, 'src/theme/spacing.ts', 'export const gap = 12; // Claude\n');
    expect(await store().save(HARBOR, 'src/theme/spacing.ts')).toBe(false);
    expect(tab('src/theme/spacing.ts')).toMatchObject({ conflict: 'changed', dirty: true, saving: false });
    expect((await api.files.open(HARBOR, 'src/theme/spacing.ts')).content).toBe('export const gap = 12; // Claude\n');

    expect(await store().save(HARBOR, 'src/theme/spacing.ts', { overwrite: true })).toBe(true);
    expect(tab('src/theme/spacing.ts')).toMatchObject({ dirty: false });
    expect(tab('src/theme/spacing.ts')!.conflict).toBeUndefined();
    expect((await api.files.open(HARBOR, 'src/theme/spacing.ts')).content).toBe('export const gap = 8;\n');

    buffer.type('export const gap = 4;\n');
    await api.files.remove(HARBOR, 'src/theme/spacing.ts');
    expect(await store().save(HARBOR, 'src/theme/spacing.ts')).toBe(false);
    expect(tab('src/theme/spacing.ts')!.conflict).toBe('deleted');
    expect(await store().save(HARBOR, 'src/theme/spacing.ts')).toBe(true);   // saving a deleted file creates it again
    expect((await api.files.open(HARBOR, 'src/theme/spacing.ts')).content).toBe('export const gap = 4;\n');

    vi.spyOn(api.files, 'write').mockRejectedValueOnce(new Error('EACCES: permission denied'));
    buffer.type('export const gap = 2;\n');
    expect(await store().save(HARBOR, 'src/theme/spacing.ts')).toBe(false);
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'error', message: "Couldn't save src/theme/spacing.ts", detail: 'EACCES: permission denied' });
    expect(FILE_CHANGED_MESSAGE).toBe('The file changed on disk since it was opened');
  });

  it('checkDisk: an untouched tab reloads, an edited one gets a conflict, a deleted file says so and clears when it is back', async () => {
    const clean = await openWithBuffer('src/components/Avatar.tsx');
    const edited = await openWithBuffer('src/components/ShiftCard.tsx');
    edited.type('// my edit\n');
    await api.files.write(HARBOR, 'src/components/Avatar.tsx', 'export const Avatar = () => null; // Claude\n');
    await api.files.write(HARBOR, 'src/components/ShiftCard.tsx', 'export const ShiftCard = () => null; // Claude\n');
    await store().checkDisk(HARBOR);
    expect(clean.text).toBe('export const Avatar = () => null; // Claude\n');
    expect(tab('src/components/Avatar.tsx')).toMatchObject({ dirty: false, file: { content: 'export const Avatar = () => null; // Claude\n' } });
    expect(tab('src/components/Avatar.tsx')!.conflict).toBeUndefined();
    expect(edited.text).toBe('// my edit\n');
    expect(tab('src/components/ShiftCard.tsx')).toMatchObject({ dirty: true, conflict: 'changed' });

    await store().reload(HARBOR, 'src/components/ShiftCard.tsx');                  // "Use the version on disk"
    expect(edited.text).toBe('export const ShiftCard = () => null; // Claude\n');
    expect(tab('src/components/ShiftCard.tsx')).toMatchObject({ dirty: false });

    await api.files.remove(HARBOR, 'src/components/Avatar.tsx');
    await store().checkDisk(HARBOR);
    expect(tab('src/components/Avatar.tsx')!.conflict).toBe('deleted');
    await api.files.create(HARBOR, 'src/components/Avatar.tsx', 'file');
    await api.files.write(HARBOR, 'src/components/Avatar.tsx', 'export const Avatar = () => null; // Claude\n');
    await store().checkDisk(HARBOR);
    expect(tab('src/components/Avatar.tsx')!.conflict).toBeUndefined();

    const open = vi.spyOn(api.files, 'open');
    await store().checkDisk(HARBOR);                                                 // nothing changed: nothing reopened
    expect(open).not.toHaveBeenCalled();
  });

  it('tree renames move tabs and buffers; deletes close untouched tabs and mark edited ones; close picks the neighbour', async () => {
    await openWithBuffer('src/routines/RoutineEditor.tsx');
    const repeat = await openWithBuffer('src/routines/repeat.ts');
    await openWithBuffer('README.md');
    store().activate(HARBOR, 'src/routines/repeat.ts');
    store().moved(HARBOR, 'src/routines', 'src/schedules');
    expect(store().byCwd[HARBOR]!.tabs.map((t) => t.path)).toEqual(['src/schedules/RoutineEditor.tsx', 'src/schedules/repeat.ts', 'README.md']);
    expect(store().byCwd[HARBOR]!.active).toBe('src/schedules/repeat.ts');
    expect(repeat.path).toBe('src/schedules/repeat.ts');
    expect(bufferFor(HARBOR, 'src/schedules/repeat.ts')).toBe(repeat);

    repeat.type('// unsaved\n');
    store().deleted(HARBOR, 'src/schedules');
    expect(store().byCwd[HARBOR]!.tabs.map((t) => [t.path, t.conflict])).toEqual([['src/schedules/repeat.ts', 'deleted'], ['README.md', undefined]]);
    expect(store().dirtyTabs()).toEqual([{ cwd: HARBOR, path: 'src/schedules/repeat.ts' }]);

    store().close(HARBOR, 'src/schedules/repeat.ts');
    expect(repeat.disposed).toBe(true);
    expect(store().byCwd[HARBOR]).toEqual({ tabs: [expect.objectContaining({ path: 'README.md' })], active: 'README.md' });
    expect(store().dirtyTabs()).toEqual([]);
  });

  it('saveAll saves every edited tab; binary files and tabs without a buffer are not saved', async () => {
    const a = await openWithBuffer('src/theme/colors.ts');
    const b = await openWithBuffer('src/hooks/useBreakpoint.ts');
    a.type('// a\n');
    b.type('// b\n');
    expect(await store().saveAll(HARBOR)).toBe(true);
    expect(store().dirtyTabs()).toEqual([]);
    await store().open(HARBOR, 'assets/carer-avatar.png');
    expect(tab('assets/carer-avatar.png')).toMatchObject({ status: 'ready', file: { binary: true } });
    expect(await store().save(HARBOR, 'assets/carer-avatar.png')).toBe(false);
  });
});
