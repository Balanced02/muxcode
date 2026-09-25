// BrowserProfiles (ARCHITECTURE §5.19, TF 5.14): the agent Chrome profiles in <userData>/browser-profiles.json. Loading drops unreadable and
// duplicate entries; create cleans and checks the name, picks a colour and makes the 0700 Chrome folder; update renames (never onto another
// profile's name) and ignores invalid values; touch records use quietly; remove deletes the folder and, for the default userData folder, the
// ~/Library/Caches mirror — and nothing else — and keeps the profile when its folder can't be deleted; dirFor only accepts plain ids. A real
// JsonStore in a temp dir.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BROWSER_PROFILE_COLORS, BROWSER_PROFILE_NAME_MAX, type BrowserProfile } from '@shared/browser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../../../src/main/browser/BrowserProfiles';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

const ID_A = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const ID_B = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';

let home: string;
let file: string;
let clock: number;
let seq: number;
let stores: JsonStore<BrowserProfilesFile>[];

async function profiles(o: { root?: string; newId?: () => string; raw?: unknown; file?: string } = {}) {
  if (o.raw !== undefined) fs.writeFileSync(o.file ?? file, typeof o.raw === 'string' ? o.raw : JSON.stringify(o.raw));
  const store = new JsonStore<BrowserProfilesFile>({ path: o.file ?? file, defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 });
  stores.push(store);
  const root = o.root ?? path.join(home, 'userData', 'browser-profiles');
  const p = new BrowserProfiles({ store, root, home, now: () => clock, newId: o.newId ?? (() => `profile-${String(++seq).padStart(4, '0')}`) });
  const changes: BrowserProfile[][] = [];
  p.on('changed', (list: BrowserProfile[]) => changes.push(list));
  await p.load();
  return { p, store, root, changes };
}

const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8')) as BrowserProfilesFile;
const modeOf = (p: string) => fs.statSync(p).mode & 0o777;

beforeEach(() => {
  home = makeTempDir('muxcode-browser-profiles-');
  file = path.join(home, 'userData', 'browser-profiles.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  clock = 1_790_000_000_000;
  seq = 0;
  stores = [];
});
afterEach(async () => {
  for (const s of stores.splice(0)) {
    await s.flush().catch(() => undefined);
    s.dispose();
  }
  fs.rmSync(home, { recursive: true, force: true });
});

describe('BrowserProfiles.load', () => {
  it('starts empty with no file', async () => {
    const { p } = await profiles();
    expect(p.list()).toEqual([]);
  });

  it('keeps valid profiles and drops entries with a bad id, no usable name, a bad createdAt, or that are not objects', async () => {
    const valid = { id: ID_A, name: 'Harbor tools', color: '#6A9BCC', createdAt: 1_789_000_000_000, lastUsedAt: 1_789_500_000_000, showWindow: true };
    const { p } = await profiles({
      raw: {
        version: 1,
        profiles: [
          valid,
          { ...valid, id: 'short' },
          { ...valid, id: '../../../../Library/Keychains' },
          { ...valid, id: 'abcd/efgh' },
          { ...valid, id: 'abcd.efgh' },
          { ...valid, id: 'x'.repeat(65) },
          { ...valid, id: 12345678 },
          { ...valid, id: undefined },
          { ...valid, id: 'profile-name-empty', name: '   ' },
          { ...valid, id: 'profile-name-control', name: '\u0000\u0007\u001f' },
          { ...valid, id: 'profile-name-number', name: 42 },
          { ...valid, id: 'profile-name-missing', name: undefined },
          { ...valid, id: 'profile-created-string', createdAt: '2026-09-17T10:00:00Z' },
          { ...valid, id: 'profile-created-missing', createdAt: undefined },
          { ...valid, id: 'profile-created-null', createdAt: null },
          null, 'profile-0001', 42, [valid],
        ],
      },
    });
    expect(p.list()).toStrictEqual([valid]);
  });

  it('drops later duplicates of an id (the first readable entry wins)', async () => {
    const base = { name: 'Harbor tools', color: '#6A9BCC', createdAt: 1, showWindow: true };
    const { p } = await profiles({
      raw: {
        version: 1,
        profiles: [
          { ...base, id: ID_A, name: '' },               // unreadable: does not claim the id
          { ...base, id: ID_A, name: 'Client portal' },
          { ...base, id: ID_A, name: 'Harbor tools' },
          { ...base, id: ID_B, name: 'Tempo admin' },
          { ...base, id: ID_B, name: 'Tempo admin' },
        ],
      },
    });
    expect(p.list().map((x) => [x.id, x.name])).toEqual([[ID_A, 'Client portal'], [ID_B, 'Tempo admin']]);
  });

  it('normalises colour, showWindow, name and lastUsedAt, and drops unknown fields', async () => {
    const entry = (id: string, o: Record<string, unknown>) => ({ id, name: `Profile ${id.slice(-2)}`, createdAt: 5, ...o });
    const { p, store } = await profiles({
      raw: {
        version: 1,
        profiles: [
          entry('profile-color-01', { color: '#aBcDeF', showWindow: false }),
          entry('profile-color-02', { color: '#fff' }),
          entry('profile-color-03', { color: 'red', showWindow: 'false' }),
          entry('profile-color-04', { color: '#12345G', showWindow: 0 }),
          entry('profile-color-05', { color: ' #123456', showWindow: null }),
          entry('profile-color-06', { color: 0x123456, lastUsedAt: '2026-09-17' }),
          entry('profile-color-07', { name: '  Harbor\t\n tools  ', lastUsedAt: 9, token: 'secret', path: '/Users/alex' }),
        ],
      },
    });
    const [first, ...rest] = p.list();
    expect(first).toStrictEqual({ id: 'profile-color-01', name: 'Profile 01', color: '#aBcDeF', createdAt: 5, showWindow: false });
    expect(rest.map((x) => x.color)).toEqual(Array(6).fill(BROWSER_PROFILE_COLORS[0]));
    expect(rest.map((x) => x.showWindow)).toEqual([true, true, true, true, true, true]);
    expect(rest[4]).not.toHaveProperty('lastUsedAt');
    expect(rest[5]).toStrictEqual({ id: 'profile-color-07', name: 'Harbor tools', color: BROWSER_PROFILE_COLORS[0], createdAt: 5, lastUsedAt: 9, showWindow: true });

    // The cleaned list is what gets written back.
    await store.flush();
    expect(readFile()).toStrictEqual({ version: 1, profiles: p.list() });
  });

  it('treats a file of the wrong shape (or corrupt JSON) as no profiles', async () => {
    for (const [i, raw] of [[], { version: 1 }, { version: 1, profiles: { [ID_A]: { name: 'x' } } }, { profiles: 'none' }, 'null', '{"version":1,"profiles":[', '"text"'].entries()) {
      const { p } = await profiles({ raw, file: path.join(home, 'userData', `shape-${i}.json`) });
      expect(p.list(), JSON.stringify(raw)).toEqual([]);
    }
  });
});

describe('BrowserProfiles.create', () => {
  it('cleans the name, stamps id and createdAt, creates the 0700 folder, persists and emits changed', async () => {
    const { p, root, changes } = await profiles();
    const created = await p.create({ name: '  Harbor \u0000 tools\n' });
    expect(created).toStrictEqual({ id: 'profile-0001', name: 'Harbor tools', color: BROWSER_PROFILE_COLORS[0], createdAt: clock, showWindow: false });
    expect(p.list()).toStrictEqual([created]);
    expect(changes).toStrictEqual([[created]]);

    const dir = path.join(root, 'profile-0001');
    expect(p.dirFor(created.id)).toBe(dir);
    expect(fs.statSync(dir).isDirectory()).toBe(true);
    expect(modeOf(dir)).toBe(0o700);
    expect(fs.readdirSync(dir)).toEqual([]);

    await p.flush();
    expect(readFile()).toStrictEqual({ version: 1, profiles: [created] });
  });

  it('caps the name at BROWSER_PROFILE_NAME_MAX characters', async () => {
    const { p } = await profiles();
    const created = await p.create({ name: 'T'.repeat(200) });
    expect(created.name).toBe('T'.repeat(BROWSER_PROFILE_NAME_MAX));
  });

  it('rejects an empty or non-string name without creating anything', async () => {
    const { p, root, changes } = await profiles();
    for (const name of ['', '   ', '\t\n', '\u0000\u007f', undefined, null, 42, ['Harbor tools'], { name: 'Harbor tools' }]) {
      await expect(p.create({ name })).rejects.toThrow('A profile needs a name');
    }
    expect(p.list()).toEqual([]);
    expect(changes).toEqual([]);
    expect(fs.existsSync(root)).toBe(false);
    expect(seq).toBe(0);
  });

  it('rejects a name another profile has, ignoring case and extra whitespace', async () => {
    const { p, changes } = await profiles();
    await p.create({ name: 'Harbor tools' });
    for (const name of ['Harbor tools', 'HARBOR TOOLS', '  harbor   tools ', 'Harbor\ttools']) {
      await expect(p.create({ name })).rejects.toThrow('A profile named “');
    }
    await expect(p.create({ name: 'harbor TOOLS' })).rejects.toThrow('A profile named “harbor TOOLS” already exists');
    expect(p.list()).toHaveLength(1);
    expect(changes).toHaveLength(1);
    expect(seq).toBe(1);
  });

  it('rotates through the palette by profile count, and uses a valid custom colour instead', async () => {
    const { p } = await profiles();
    const colors: string[] = [];
    for (let i = 0; i < BROWSER_PROFILE_COLORS.length + 2; i++) colors.push((await p.create({ name: `Profile ${i}` })).color);
    expect(colors).toEqual([...BROWSER_PROFILE_COLORS, BROWSER_PROFILE_COLORS[0], BROWSER_PROFILE_COLORS[1]]);

    expect((await p.create({ name: 'Custom', color: '#00ff7F' })).color).toBe('#00ff7F');
    // An invalid colour falls back to the rotation (by how many profiles exist, custom ones included).
    for (const [i, color] of ['#0f0', 'green', '00ff7f', '#00ff7f00', 0x00ff7f, null, '#GGGGGG'].entries()) {
      const expected = BROWSER_PROFILE_COLORS[p.list().length % BROWSER_PROFILE_COLORS.length];
      expect((await p.create({ name: `Invalid colour ${i}`, color })).color).toBe(expected);
    }
  });

  it('a new profile is headless unless a window is asked for exactly: a visible Chrome is raised by every page popup', async () => {
    const { p } = await profiles();
    expect((await p.create({ name: 'Headless', showWindow: false })).showWindow).toBe(false);
    expect((await p.create({ name: 'Visible', showWindow: true })).showWindow).toBe(true);
    expect((await p.create({ name: 'Default' })).showWindow).toBe(false);
    expect((await p.create({ name: 'String', showWindow: 'true' })).showWindow).toBe(false);
    expect((await p.create({ name: 'One', showWindow: 1 })).showWindow).toBe(false);
  });

  it('uses random uuids by default, which dirFor accepts', async () => {
    const store = new JsonStore<BrowserProfilesFile>({ path: file, defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 });
    stores.push(store);
    const p = new BrowserProfiles({ store, root: path.join(home, 'userData', 'browser-profiles'), home });
    await p.load();
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b.id).not.toBe(a.id);
    expect(fs.statSync(p.dirFor(a.id)).isDirectory()).toBe(true);
    expect(typeof a.createdAt).toBe('number');
  });

  it('refuses an id that is not a plain folder name and stores nothing', async () => {
    const outside = path.join(home, 'outside');
    const { p, root, changes } = await profiles({ newId: () => '../../outside' });
    await expect(p.create({ name: 'Harbor tools' })).rejects.toThrow('Invalid browser profile id');
    expect(p.list()).toEqual([]);
    expect(changes).toEqual([]);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.existsSync(root)).toBe(false);
  });

  it('returns a copy', async () => {
    const { p } = await profiles();
    const created = await p.create({ name: 'Harbor tools' });
    created.name = 'Changed';
    created.color = '#000000';
    expect(p.get(created.id)).toMatchObject({ name: 'Harbor tools', color: BROWSER_PROFILE_COLORS[0] });
  });
});

describe('BrowserProfiles.update', () => {
  it('renames (cleaned), persists and emits changed', async () => {
    const { p, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    changes.length = 0;
    const updated = p.update(a.id, { name: '  Harbor\u0007admin  ' });
    expect(updated).toStrictEqual({ ...a, name: 'Harbor admin' });
    expect(p.get(a.id)).toStrictEqual(updated);
    expect(changes).toStrictEqual([[updated]]);
    await p.flush();
    expect(readFile().profiles).toStrictEqual([updated]);
  });

  it("rejects an empty name or another profile's name (any case) and changes nothing", async () => {
    const { p, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    changes.length = 0;
    for (const name of ['', '   ']) {
      expect(() => p.update(b.id, { name })).toThrow('A profile needs a name');
    }
    // A patch without a string name (undefined, or a non-string from IPC) is not a rename.
    for (const name of [undefined, 42]) {
      changes.length = 0;
      expect(p.update(b.id, { name: name as unknown as string }).name).toBe('Client portal');
    }
    changes.length = 0;
    expect(() => p.update(b.id, { name: 'HARBOR tools' })).toThrow('A profile named “HARBOR tools” already exists');
    expect(() => p.update(b.id, { name: 'harbor  tools', color: '#123456', showWindow: false })).toThrow('already exists');
    expect(p.list()).toStrictEqual([a, b]);
    expect(changes).toEqual([]);
  });

  it("allows a profile to keep its own name or change only its case", async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    expect(p.update(a.id, { name: 'Harbor tools' }).name).toBe('Harbor tools');
    expect(p.update(a.id, { name: 'HARBOR TOOLS' }).name).toBe('HARBOR TOOLS');
  });

  it('applies a valid colour and a boolean showWindow; ignores invalid ones', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools', color: '#111111' });
    expect(p.update(a.id, { color: '#ABCDEF' }).color).toBe('#ABCDEF');
    for (const color of ['blue', '#abc', '', 'ABCDEF', '#ABCDEF;', undefined, 123]) {
      expect(p.update(a.id, { color: color as unknown as string }).color).toBe('#ABCDEF');
    }
    expect(p.update(a.id, { showWindow: false }).showWindow).toBe(false);
    for (const showWindow of ['true', 1, null, undefined]) {
      expect(p.update(a.id, { showWindow: showWindow as unknown as boolean }).showWindow).toBe(false);
    }
    expect(p.update(a.id, { showWindow: true }).showWindow).toBe(true);
    expect(p.get(a.id)).toStrictEqual({ ...a, color: '#ABCDEF', showWindow: true });
  });

  it('an empty patch changes nothing; unknown fields cannot change id, createdAt or lastUsedAt', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    expect(p.update(a.id, {})).toStrictEqual(a);
    const hostile = { id: ID_B, createdAt: 0, lastUsedAt: 1, name: 'Harbor tools' } as unknown as Parameters<BrowserProfiles['update']>[1];
    expect(p.update(a.id, hostile)).toStrictEqual(a);
    expect(p.list()).toStrictEqual([a]);
  });

  it('rejects an unknown id', async () => {
    const { p, changes } = await profiles();
    await p.create({ name: 'Harbor tools' });
    changes.length = 0;
    for (const id of [ID_B, '', '../profile-0001', 'PROFILE-0001']) {
      expect(() => p.update(id, { name: 'Client portal' })).toThrow('Unknown browser profile');
    }
    expect(changes).toEqual([]);
  });

  it('returns a copy', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const updated = p.update(a.id, { name: 'Harbor admin' });
    updated.name = 'Changed';
    expect(p.get(a.id)!.name).toBe('Harbor admin');
  });
});

describe('BrowserProfiles.touch', () => {
  it('records lastUsedAt and persists it without emitting changed', async () => {
    const { p, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    changes.length = 0;
    clock += 60_000;
    p.touch(a.id);
    expect(p.get(a.id)).toStrictEqual({ ...a, lastUsedAt: clock });
    expect(p.get(b.id)).toStrictEqual(b);
    expect(changes).toEqual([]);
    clock += 1;
    p.touch(a.id);
    expect(p.get(a.id)!.lastUsedAt).toBe(clock);
    await p.flush();
    expect(readFile().profiles[0]).toStrictEqual({ ...a, lastUsedAt: clock });
  });

  it('ignores an unknown id', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    expect(() => p.touch(ID_B)).not.toThrow();
    expect(() => p.touch('../x')).not.toThrow();
    expect(p.list()).toStrictEqual([a]);
  });
});

describe('BrowserProfiles.remove', () => {
  it("forgets the profile, emits changed and deletes its folder with everything in it, leaving other profiles' folders", async () => {
    const { p, root, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    fs.mkdirSync(path.join(p.dirFor(a.id), 'Default', 'Network'), { recursive: true });
    fs.writeFileSync(path.join(p.dirFor(a.id), 'Default', 'Network', 'Cookies'), 'cookies');
    fs.symlinkSync(`alex-mbp.local-4242`, path.join(p.dirFor(a.id), 'SingletonLock'));
    fs.writeFileSync(path.join(p.dirFor(b.id), 'Local State'), '{}');
    changes.length = 0;

    await p.remove(a.id);
    expect(p.list()).toStrictEqual([b]);
    expect(p.get(a.id)).toBeUndefined();
    expect(changes).toStrictEqual([[b]]);
    expect(fs.existsSync(p.dirFor(a.id))).toBe(false);
    expect(fs.readFileSync(path.join(p.dirFor(b.id), 'Local State'), 'utf8')).toBe('{}');
    expect(fs.readdirSync(root)).toEqual([b.id]);
    await p.flush();
    expect(readFile().profiles).toStrictEqual([b]);
  });

  it("keeps the profile when its folder can't be deleted, and forgets it only once the folder is gone", async () => {
    const { p, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const locked = path.join(p.dirFor(a.id), 'Default');
    fs.mkdirSync(path.join(locked, 'Network'), { recursive: true });
    fs.writeFileSync(path.join(locked, 'Network', 'Cookies'), 'cookies');
    fs.writeFileSync(path.join(locked, 'Preferences'), '{}');
    fs.chmodSync(locked, 0o500);   // its entries can't be unlinked
    changes.length = 0;
    try {
      await expect(p.remove(a.id)).rejects.toThrow();
      expect(p.list()).toStrictEqual([a]);
      expect(changes).toEqual([]);
      expect(fs.readFileSync(path.join(locked, 'Network', 'Cookies'), 'utf8')).toBe('cookies');
      await p.flush();
      expect(readFile().profiles).toStrictEqual([a]);
    } finally {
      fs.chmodSync(locked, 0o700);
    }

    // Deleting again works, and the profile leaves the list only after its folder is gone.
    const folderAtChange: boolean[] = [];
    p.on('changed', () => folderAtChange.push(fs.existsSync(p.dirFor(a.id))));
    await p.remove(a.id);
    expect(folderAtChange).toEqual([false]);
    expect(p.list()).toEqual([]);
  });

  it("still forgets the profile when the ~/Library/Caches mirror can't be deleted", async () => {
    const root = path.join(home, 'Library', 'Application Support', 'MuxCode', 'browser-profiles');
    const { p, changes } = await profiles({ root });
    const a = await p.create({ name: 'Harbor tools' });
    const caches = p.cacheDirFor(a.id)!;
    fs.mkdirSync(path.join(caches, 'Default', 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(caches, 'Default', 'Cache', 'data_0'), 'x');
    fs.chmodSync(path.join(caches, 'Default', 'Cache'), 0o500);
    changes.length = 0;
    try {
      await expect(p.remove(a.id)).resolves.toBeUndefined();
      expect(p.list()).toEqual([]);
      expect(changes).toEqual([[]]);
      expect(fs.existsSync(p.dirFor(a.id))).toBe(false);
    } finally {
      fs.chmodSync(path.join(caches, 'Default', 'Cache'), 0o700);
    }
  });

  it('rejects an unknown id and deletes nothing', async () => {
    const { p, root, changes } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const stray = path.join(root, ID_B);
    fs.mkdirSync(stray);
    changes.length = 0;
    for (const id of [ID_B, '..', '', '../userData']) {
      await expect(p.remove(id)).rejects.toThrow('Unknown browser profile');
    }
    expect(fs.existsSync(stray)).toBe(true);
    expect(fs.existsSync(p.dirFor(a.id))).toBe(true);
    expect(changes).toEqual([]);
  });

  it('succeeds when the folder is already gone', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    fs.rmSync(p.dirFor(a.id), { recursive: true });
    await expect(p.remove(a.id)).resolves.toBeUndefined();
    expect(p.list()).toEqual([]);
  });

  it('never follows symlinks out of the profile folder', async () => {
    const outside = path.join(home, 'Projects', 'harbor');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'README.md'), 'keep');
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    fs.symlinkSync(outside, path.join(p.dirFor(a.id), 'Downloads'));
    // The profile folder itself replaced by a symlink.
    fs.rmSync(p.dirFor(b.id), { recursive: true });
    fs.symlinkSync(outside, p.dirFor(b.id));

    await p.remove(a.id);
    await p.remove(b.id);
    expect(fs.readFileSync(path.join(outside, 'README.md'), 'utf8')).toBe('keep');
    expect(fs.existsSync(p.dirFor(a.id))).toBe(false);
    expect(fs.existsSync(p.dirFor(b.id))).toBe(false);
  });

  it('also deletes the ~/Library/Caches mirror when the root is under <home>/Library/Application Support', async () => {
    const root = path.join(home, 'Library', 'Application Support', 'MuxCode', 'browser-profiles');
    const { p } = await profiles({ root });
    const a = await p.create({ name: 'Harbor tools' });
    const b = await p.create({ name: 'Client portal' });
    const cachesRoot = path.join(home, 'Library', 'Caches', 'MuxCode', 'browser-profiles');
    expect(p.cacheDirFor(a.id)).toBe(path.join(cachesRoot, a.id));
    for (const id of [a.id, b.id]) {
      fs.mkdirSync(path.join(cachesRoot, id, 'Default', 'Cache'), { recursive: true });
      fs.writeFileSync(path.join(cachesRoot, id, 'Default', 'Cache', 'data_0'), 'x');
    }
    fs.writeFileSync(path.join(home, 'Library', 'Caches', 'MuxCode', 'other.db'), 'keep');

    await p.remove(a.id);
    expect(fs.existsSync(p.dirFor(a.id))).toBe(false);
    expect(fs.existsSync(path.join(cachesRoot, a.id))).toBe(false);
    expect(fs.readdirSync(cachesRoot)).toEqual([b.id]);
    expect(fs.existsSync(path.join(home, 'Library', 'Caches', 'MuxCode', 'other.db'))).toBe(true);
    expect(fs.existsSync(p.dirFor(b.id))).toBe(true);
  });

  it('does not touch ~/Library/Caches when the root is elsewhere (including a look-alike "Application Support…" folder)', async () => {
    const plain = await profiles();
    const a = await plain.p.create({ name: 'Harbor tools' });
    expect(plain.p.cacheDirFor(a.id)).toBeUndefined();

    const lookalikeRoot = path.join(home, 'Library', 'Application SupportX', 'MuxCode', 'browser-profiles');
    const lookalike = await profiles({ root: lookalikeRoot, newId: () => a.id, file: path.join(home, 'userData', 'lookalike.json') });
    const b = await lookalike.p.create({ name: 'Harbor tools' });
    expect(lookalike.p.cacheDirFor(b.id)).toBeUndefined();

    // Where a prefix match without the separator would point, and the plain root's relative path under Caches.
    const decoys = [
      path.join(home, 'Library', 'Caches', 'X', 'MuxCode', 'browser-profiles', b.id),
      path.join(home, 'Library', 'Caches', 'userData', 'browser-profiles', a.id),
      path.join(home, 'Library', 'Caches', 'MuxCode', 'browser-profiles', a.id),
    ];
    for (const d of decoys) fs.mkdirSync(d, { recursive: true });
    await lookalike.p.remove(b.id);
    expect(fs.existsSync(lookalike.p.dirFor(b.id))).toBe(false);
    for (const d of decoys) expect(fs.existsSync(d), d).toBe(true);
  });

  it('a different home does not match: only <home>/Library/Application Support counts', async () => {
    const otherHome = path.join(home, 'other-user');
    const root = path.join(otherHome, 'Library', 'Application Support', 'MuxCode', 'browser-profiles');
    const { p } = await profiles({ root });
    const a = await p.create({ name: 'Harbor tools' });
    expect(p.cacheDirFor(a.id)).toBeUndefined();
  });
});

describe('BrowserProfiles.dirFor, get and list', () => {
  it('dirFor accepts 8-64 letters, digits and dashes and joins them to the root', async () => {
    const { p, root } = await profiles();
    for (const id of ['abcdefgh', 'ABCD1234', 'x'.repeat(64), ID_A, '--------']) {
      expect(p.dirFor(id)).toBe(path.join(root, id));
      expect(path.dirname(p.dirFor(id))).toBe(root);
    }
  });

  it('dirFor rejects slashes, dots, whitespace, other characters and ids that are too short or too long', async () => {
    const { p } = await profiles();
    const bad = [
      '', 'abcdefg', 'x'.repeat(65), '..', '../../../..', '../abcdefgh', 'abcd/efgh', 'abcdefgh/', '/abcdefgh', 'abcd\\efgh', 'abcd.efgh',
      '.abcdefgh', 'abcdefgh.', '........', 'abcd efgh', ' abcdefgh', 'abcdefgh\n', 'abcdefgh\u0000', 'abcd_efgh', 'abcdéfgh', '~/abcdefgh',
    ];
    for (const id of bad) expect(() => p.dirFor(id), JSON.stringify(id)).toThrow('Invalid browser profile id');
  });

  it('get and list return copies; get of an unknown id is undefined', async () => {
    const { p } = await profiles();
    const a = await p.create({ name: 'Harbor tools' });
    const listed = p.list();
    listed[0]!.name = 'Changed';
    listed.push({ ...a, id: ID_B });
    const got = p.get(a.id)!;
    got.showWindow = false;
    expect(p.list()).toStrictEqual([a]);
    expect(p.get(a.id)).toStrictEqual(a);
    expect(p.get(ID_B)).toBeUndefined();
    expect(p.get('')).toBeUndefined();
  });
});

describe('BrowserProfiles concurrent creates', () => {
  it('two creates at the same time with names differing in case: the second is refused and colours differ', async () => {
    const dir = makeTempDir('muxcode-profiles-race-');
    try {
      const store = new JsonStore<BrowserProfilesFile>({ path: path.join(dir, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 });
      const p = new BrowserProfiles({ store, root: path.join(dir, 'browser-profiles'), home: dir });
      await p.load();
      const results = await Promise.allSettled([p.create({ name: 'Harbor tools' }), p.create({ name: 'harbor tools' }), p.create({ name: 'Client portal' })]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
      expect(p.list().map((x) => x.name)).toEqual(['Harbor tools', 'Client portal']);
      expect(new Set(p.list().map((x) => x.color)).size).toBe(2);
      await store.flush();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
