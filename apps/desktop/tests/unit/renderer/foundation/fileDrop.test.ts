// @vitest-environment jsdom
// lib/fileDrop.ts: which drags are uploads (files from outside the app only), how many files a drag reports, the overlay's words and
// what a paste attaches; and dropGuard's tag on every drag that starts inside the window.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDropGuard, tagInternalDrag } from '../../../../src/renderer/src/lib/dropGuard';
import {
  INTERNAL_DRAG_TYPE, dragFileCount, dropLabel, isFileDrag, isInternalDrag, isUploadDrag, pastedFiles,
} from '../../../../src/renderer/src/lib/fileDrop';

const file = (name: string, type = '') => new File(['x'], name, { type });

describe('file drags', () => {
  it('a drag of files from outside is an upload; a text selection or a link is not', () => {
    expect(isUploadDrag({ types: ['Files'] })).toBe(true);
    expect(isUploadDrag({ types: ['text/uri-list', 'text/html', 'Files'] })).toBe(true);   // an image dragged out of a web page
    expect(isFileDrag({ types: ['text/plain'] })).toBe(false);
    expect(isUploadDrag({ types: ['text/plain', 'text/html'] })).toBe(false);
    expect(isUploadDrag({ types: ['text/uri-list'] })).toBe(false);
    expect(isUploadDrag({ types: [] })).toBe(false);
    expect(isUploadDrag(null)).toBe(false);
    expect(isUploadDrag({})).toBe(false);
  });

  it('a drag that started inside the window (tagged by dropGuard) is not an upload, even when Chromium lists it as Files', () => {
    const internal = { types: ['text/uri-list', 'Files', INTERNAL_DRAG_TYPE] };
    expect(isFileDrag(internal)).toBe(true);
    expect(isInternalDrag(internal)).toBe(true);
    expect(isUploadDrag(internal)).toBe(false);
    expect(isInternalDrag({ types: ['Files', INTERNAL_DRAG_TYPE.toUpperCase()] })).toBe(true);
  });

  it('counts the files when the drag says (items during dragenter, files on a synthetic event), else undefined', () => {
    expect(dragFileCount({ types: ['Files'], items: [{ kind: 'file' }, { kind: 'file' }, { kind: 'string' }] })).toBe(2);
    expect(dragFileCount({ types: ['Files'], items: [], files: [file('a.png'), file('b.png'), file('c.png')] })).toBe(3);
    expect(dragFileCount({ types: ['Files'], items: [], files: [] })).toBeUndefined();
    expect(dragFileCount({ types: ['Files'] })).toBeUndefined();
  });

  it('says how many files when it knows, in the composer overlay\'s words', () => {
    expect(dropLabel(undefined)).toBe('Drop files to attach');
    expect(dropLabel(1)).toBe('Drop 1 file to attach');
    expect(dropLabel(4)).toBe('Drop 4 files to attach');
  });
});

describe('pastedFiles', () => {
  const clipboard = (text: string, files: File[]) => ({ getData: (t: string) => (t === 'text/plain' ? text : ''), files });

  it('a pasted screenshot (files, no text) is attached', () => {
    const shot = file('image.png', 'image/png');
    expect(pastedFiles(clipboard('', [shot]))).toEqual([shot]);
  });

  it('a paste with text is left to the textarea, even with a file alongside', () => {
    expect(pastedFiles(clipboard('hello', [file('image.png', 'image/png')]))).toEqual([]);
    expect(pastedFiles(clipboard('hello', []))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });

  it('falls back to the items when `files` is empty', () => {
    const shot = file('image.png', 'image/png');
    const dt = {
      getData: () => '', files: [],
      items: [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => shot }],
    };
    expect(pastedFiles(dt)).toEqual([shot]);
  });
});

describe('dropGuard tags internal drags', () => {
  let uninstall: (() => void) | undefined;
  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    document.body.innerHTML = '';
  });

  it('every dragstart in the window gets INTERNAL_DRAG_TYPE, before the element\'s own handler', () => {
    uninstall = installDropGuard();
    const img = document.body.appendChild(document.createElement('img'));
    const setData = vi.fn();
    let seenFirst = false;
    img.addEventListener('dragstart', () => {
      seenFirst = setData.mock.calls.length === 1;
    });
    const e = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: [], setData } });
    img.dispatchEvent(e);
    expect(setData).toHaveBeenCalledWith(INTERNAL_DRAG_TYPE, '1');
    expect(seenFirst).toBe(true);
  });

  it('never throws on a read-only or missing DataTransfer', () => {
    const e = new Event('dragstart');
    expect(() => tagInternalDrag(e)).not.toThrow();
    Object.defineProperty(e, 'dataTransfer', { value: { setData: () => { throw new Error('read-only'); } } });
    expect(() => tagInternalDrag(e)).not.toThrow();
  });
});
