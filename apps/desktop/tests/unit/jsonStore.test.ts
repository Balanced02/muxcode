import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonStore, readJsonFile, writeJsonAtomic } from '../../src/main/store/jsonStore';
import { homeDir, loginDir, osUser, probeDir, userDataDir } from '../../src/main/paths';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'muxcode-jsonstore-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Doc { version: 1; items: string[] }
const defaults = (): Doc => ({ version: 1, items: [] });

describe('writeJsonAtomic / readJsonFile', () => {
  it('writes via a temp file and leaves no temp files behind', async () => {
    const file = path.join(dir, 'nested', 'a.json');
    await writeJsonAtomic(file, { hello: 'world' });
    expect(await readJsonFile(file)).toEqual({ hello: 'world' });
    expect(await readdir(path.dirname(file))).toEqual(['a.json']);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('returns undefined for a missing file and throws on invalid JSON', async () => {
    expect(await readJsonFile(path.join(dir, 'missing.json'))).toBeUndefined();
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{nope');
    await expect(readJsonFile(bad)).rejects.toBeInstanceOf(SyntaxError);
  });

  it('replaces existing content completely', async () => {
    const file = path.join(dir, 'b.json');
    await writeJsonAtomic(file, { items: ['a', 'b', 'c', 'd'] });
    await writeJsonAtomic(file, { items: [] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ items: [] });
  });
});

describe('JsonStore', () => {
  it('loads defaults when the file is missing', async () => {
    const store = new JsonStore<Doc>({ path: path.join(dir, 'doc.json'), defaults });
    expect(await store.load()).toEqual(defaults());
    expect(store.isLoaded).toBe(true);
    expect(store.isDirty).toBe(false);
  });

  it('debounces saves and coalesces multiple updates into one write', async () => {
    const file = path.join(dir, 'doc.json');
    const store = new JsonStore<Doc>({ path: file, defaults, debounceMs: 40 });
    await store.load();
    store.update((d) => { d.items.push('a'); });
    store.update((d) => { d.items.push('b'); });
    expect(store.isDirty).toBe(true);
    expect(await readJsonFile(file)).toBeUndefined();
    // Polled rather than a fixed 120 ms: a loaded machine (the full suite) can fire the 40 ms timer late and take a while over the
    // atomic write. It still has to land on its own, with both updates in it.
    await vi.waitFor(async () => expect(await readJsonFile(file)).toEqual({ version: 1, items: ['a', 'b'] }), { timeout: 5_000, interval: 10 });
    expect(store.isDirty).toBe(false);
  });

  it('flush() writes immediately and round-trips through load()', async () => {
    const file = path.join(dir, 'doc.json');
    const a = new JsonStore<Doc>({ path: file, defaults, debounceMs: 10_000 });
    await a.load();
    a.set({ version: 1, items: ['x'] });
    await a.flush();
    const b = new JsonStore<Doc>({ path: file, defaults });
    expect(await b.load()).toEqual({ version: 1, items: ['x'] });
  });

  it('update() may return a replacement value', async () => {
    const store = new JsonStore<Doc>({ path: path.join(dir, 'doc.json'), defaults, debounceMs: 10_000 });
    await store.load();
    const next = store.update((d) => ({ ...d, items: ['replaced'] }));
    expect(next.items).toEqual(['replaced']);
    await store.flush();
  });

  it('backs up a corrupt file and falls back to defaults', async () => {
    const file = path.join(dir, 'doc.json');
    await writeFile(file, '{"version":1,"items":[');
    const store = new JsonStore<Doc>({ path: file, defaults, now: () => 1234 });
    expect(await store.load()).toEqual(defaults());
    expect(await readFile(`${file}.corrupt-1234`, 'utf8')).toBe('{"version":1,"items":[');
  });

  it('applies migrate() and treats a throwing migrate like corruption', async () => {
    const file = path.join(dir, 'doc.json');
    await writeJsonAtomic(file, { items: ['legacy'] });
    const migrated = new JsonStore<Doc>({
      path: file,
      defaults,
      migrate: (raw) => ({ version: 1, items: (raw as { items: string[] }).items.map((s) => s.toUpperCase()) }),
    });
    expect((await migrated.load()).items).toEqual(['LEGACY']);

    const rejecting = new JsonStore<Doc>({ path: file, defaults, now: () => 99, migrate: () => { throw new Error('bad shape'); } });
    expect(await rejecting.load()).toEqual(defaults());
    expect(await readJsonFile(`${file}.corrupt-99`)).toEqual({ items: ['legacy'] });
  });

  it('serializes concurrent flushes; the last value wins', async () => {
    const file = path.join(dir, 'doc.json');
    const store = new JsonStore<Doc>({ path: file, defaults, debounceMs: 10_000 });
    await store.load();
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 10; i++) {
      store.set({ version: 1, items: [String(i)] });
      writes.push(store.flush());
    }
    await Promise.all(writes);
    expect(await readJsonFile(file)).toEqual({ version: 1, items: ['9'] });
    expect((await readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  it('flush() is a no-op when nothing changed', async () => {
    const file = path.join(dir, 'doc.json');
    const store = new JsonStore<Doc>({ path: file, defaults });
    await store.load();
    await store.flush();
    expect(await readJsonFile(file)).toBeUndefined();
  });
});

describe('paths env overrides', () => {
  const saved = { home: process.env.MUXCODE_HOME, userData: process.env.MUXCODE_USER_DATA, user: process.env.USER };

  afterEach(() => {
    const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('MUXCODE_HOME', saved.home);
    restore('MUXCODE_USER_DATA', saved.userData);
    restore('USER', saved.user);
  });

  it('homeDir honours MUXCODE_HOME and falls back to os.homedir()', () => {
    process.env.MUXCODE_HOME = path.join(dir, 'home');
    expect(homeDir()).toBe(path.join(dir, 'home'));
    delete process.env.MUXCODE_HOME;
    expect(homeDir()).toBe(os.homedir());
    process.env.MUXCODE_HOME = '';
    expect(homeDir()).toBe(os.homedir());
  });

  it('userDataDir, probeDir and loginDir live under MUXCODE_USER_DATA', async () => {
    const userData = path.join(dir, 'userData');
    process.env.MUXCODE_USER_DATA = userData;
    expect(userDataDir()).toBe(userData);

    expect(probeDir()).toBe(path.join(userData, 'probe'));
    expect((await stat(path.join(userData, 'probe'))).isDirectory()).toBe(true);

    expect(loginDir()).toBe(path.join(userData, 'login'));
    expect((await stat(path.join(userData, 'login'))).mode & 0o777).toBe(0o700);
  });

  it('osUser prefers $USER', () => {
    process.env.USER = 'someone';
    expect(osUser()).toBe('someone');
    delete process.env.USER;
    expect(osUser()).toBe(os.userInfo().username);
  });
});
