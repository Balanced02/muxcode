// Agent browser profiles (ARCHITECTURE §5.19): the Chrome profiles MuxCode creates for agents, kept in <userData>/browser-profiles.json. Each
// profile's Chrome folder is <userData>/browser-profiles/<id> (0700), created and deleted only by MuxCode. Deleting a profile removes its
// folder and, for the default userData folder, the page caches Chrome keeps under ~/Library/Caches (TF 5.14).

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  BROWSER_PROFILE_COLORS, cleanProfileName, type BrowserProfile, type BrowserProfilePatch,
} from '@shared/browser';
import type { JsonStore } from '../store/jsonStore';

export interface BrowserProfilesFile { version: 1; profiles: BrowserProfile[] }

export interface BrowserProfilesOptions {
  store: JsonStore<BrowserProfilesFile>;
  /** <userData>/browser-profiles */
  root: string;
  /** The home folder, to find the caches Chrome mirrors under ~/Library/Caches for a folder under ~/Library/Application Support. */
  home: string;
  now?: () => number;
  newId?: () => string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function readProfile(v: unknown): BrowserProfile | undefined {
  if (!isObj(v) || typeof v.id !== 'string' || !ID_RE.test(v.id)) return undefined;
  const name = cleanProfileName(v.name);
  if (!name || typeof v.createdAt !== 'number') return undefined;
  const p: BrowserProfile = {
    id: v.id, name, color: typeof v.color === 'string' && COLOR_RE.test(v.color) ? v.color : BROWSER_PROFILE_COLORS[0],
    createdAt: v.createdAt, showWindow: v.showWindow !== false,
  };
  if (typeof v.lastUsedAt === 'number') p.lastUsedAt = v.lastUsedAt;
  return p;
}

export class BrowserProfiles extends EventEmitter {   // emits 'changed' (BrowserProfile[])
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly o: BrowserProfilesOptions) {
    super();
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
  }

  async load(): Promise<void> {
    const raw = (await this.o.store.load()) as unknown;
    const list = isObj(raw) && Array.isArray(raw.profiles) ? raw.profiles : [];
    const seen = new Set<string>();
    const profiles = list.map(readProfile).filter((p): p is BrowserProfile => !!p && !seen.has(p.id) && !!seen.add(p.id));
    this.o.store.set({ version: 1, profiles });
  }

  flush(): Promise<void> {
    return this.o.store.flush();
  }

  list(): BrowserProfile[] {
    return this.o.store.get().profiles.map((p) => ({ ...p }));
  }

  get(id: string): BrowserProfile | undefined {
    const p = this.o.store.get().profiles.find((x) => x.id === id);
    return p ? { ...p } : undefined;
  }

  /** The profile's Chrome folder (absolute, no trailing slash). */
  dirFor(id: string): string {
    if (!ID_RE.test(id)) throw new Error('Invalid browser profile id');
    return path.join(this.o.root, id);
  }

  async create(input: { name: unknown; color?: unknown; showWindow?: unknown }): Promise<BrowserProfile> {
    const name = cleanProfileName(input.name);
    if (!name) throw new Error('A profile needs a name');
    const profiles = this.o.store.get().profiles;
    if (profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new Error(`A profile named “${name}” already exists`);
    const color = typeof input.color === 'string' && COLOR_RE.test(input.color)
      ? input.color
      : BROWSER_PROFILE_COLORS[profiles.length % BROWSER_PROFILE_COLORS.length]!;
    // Headless unless asked otherwise (§5.19). A visible Chrome is raised by macOS whenever a PAGE opens a tab — a `target=_blank` link, a
    // `window.open`, every OAuth popup — even minimised, and nothing short of rewriting `window.open` (which breaks those popups' opener)
    // stops it. Headless has no window to raise; the Browser tab and dock (§5.19a) are how the owner watches it instead.
    const profile: BrowserProfile = { id: this.newId(), name, color, createdAt: this.now(), showWindow: input.showWindow === true };
    const dir = this.dirFor(profile.id);
    // Stored before the folder is made, so a second create running at the same time sees the name (and the next colour).
    this.o.store.update((f) => ({ ...f, profiles: [...f.profiles, profile] }));
    try {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      this.o.store.update((f) => ({ ...f, profiles: f.profiles.filter((p) => p.id !== profile.id) }));
      throw e;
    }
    this.emitChanged();
    return { ...profile };
  }

  update(id: string, patch: BrowserProfilePatch): BrowserProfile {
    const current = this.get(id);
    if (!current) throw new Error('Unknown browser profile');
    const next = { ...current };
    if (typeof patch.name === 'string') {
      const name = cleanProfileName(patch.name);
      if (!name) throw new Error('A profile needs a name');
      if (this.o.store.get().profiles.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`A profile named “${name}” already exists`);
      }
      next.name = name;
    }
    if ('color' in patch && typeof patch.color === 'string' && COLOR_RE.test(patch.color)) next.color = patch.color;
    if ('showWindow' in patch && typeof patch.showWindow === 'boolean') next.showWindow = patch.showWindow;
    this.o.store.update((f) => ({ ...f, profiles: f.profiles.map((p) => (p.id === id ? next : p)) }));
    this.emitChanged();
    return { ...next };
  }

  /** An agent used the profile (list order, "last used"). Not emitted as a change. */
  touch(id: string): void {
    const at = this.now();
    this.o.store.update((f) => ({ ...f, profiles: f.profiles.map((p) => (p.id === id ? { ...p, lastUsedAt: at } : p)) }));
  }

  /**
   * Deletes the profile's Chrome folder, then forgets the profile, then deletes Chrome's page caches for it (best effort). A folder that
   * can't be deleted rejects and keeps the profile, so its sign-ins are never left on disk with nothing pointing at them. The caller
   * stops its Chrome first.
   */
  async remove(id: string): Promise<void> {
    if (!this.get(id)) throw new Error('Unknown browser profile');
    const dir = this.dirFor(id);
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    this.o.store.update((f) => ({ ...f, profiles: f.profiles.filter((p) => p.id !== id) }));
    this.emitChanged();
    const caches = this.cacheDirFor(id);
    if (caches) await fsp.rm(caches, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }

  /** ~/Library/Caches/<same path> when the profile folder is under ~/Library/Application Support (Chrome mirrors it there). */
  cacheDirFor(id: string): string | undefined {
    const support = path.join(this.o.home, 'Library', 'Application Support') + path.sep;
    const dir = this.dirFor(id);
    if (!dir.startsWith(support)) return undefined;
    return path.join(this.o.home, 'Library', 'Caches', dir.slice(support.length));
  }

  private emitChanged(): void {
    this.emit('changed', this.list());
  }
}
