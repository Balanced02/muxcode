// Atomic JSON persistence (docs/ARCHITECTURE.md §5.1b): write tmp + fsync + rename, debounced saves,
// load with defaults. Used for accounts.json, projects.json, conversations.json, settings.json.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/** Reads and parses a JSON file. Returns undefined when the file does not exist. Throws on invalid JSON. */
export async function readJsonFile<T = unknown>(file: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  return JSON.parse(text) as T;
}

/**
 * Writes JSON atomically: `<file>.tmp-<pid>-<rand>` is written and fsynced, then renamed over `file`.
 * Creates the parent directory. Readers never observe a partially written file.
 */
export async function writeJsonAtomic(file: string, data: unknown, o: { mode?: number; pretty?: boolean } = {}): Promise<void> {
  // Serialize first so later in-place mutations can't leak into this write.
  const body = JSON.stringify(data, null, o.pretty === false ? undefined : 2) + '\n';
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const handle = await fsp.open(tmp, 'w', o.mode ?? 0o600);
  try {
    await handle.writeFile(body, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

export interface JsonStoreOptions<T> {
  /** Absolute path of the JSON file. */
  path: string;
  /** Value used when the file is missing or unreadable. Called each time a fresh default is needed. */
  defaults: () => T;
  /** Optional upgrade/validation of the parsed file contents. Throwing here is treated like corrupt JSON. */
  migrate?: (raw: unknown) => T;
  /** Debounce for scheduleSave()/set()/update(). Default 250 ms. */
  debounceMs?: number;
  /** File mode for writes. Default 0o600. */
  mode?: number;
  /** Clock for corrupt-file backup names (tests). */
  now?: () => number;
}

/**
 * In-memory value backed by one JSON file.
 * - `load()` reads the file; missing -> defaults; corrupt -> the file is copied to `<path>.corrupt-<ts>` and defaults are used.
 * - `set()` / `update()` change the value and schedule a debounced save.
 * - `flush()` writes pending changes now (call on app quit). Writes are serialized.
 */
export class JsonStore<T> {
  private value: T;
  private loaded = false;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();
  private readonly debounceMs: number;

  constructor(private readonly o: JsonStoreOptions<T>) {
    this.value = o.defaults();
    this.debounceMs = o.debounceMs ?? 250;
  }

  get path(): string {
    return this.o.path;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  /** True when a change has not been written yet. */
  get isDirty(): boolean {
    return this.dirty;
  }

  async load(): Promise<T> {
    let raw: unknown;
    try {
      raw = await readJsonFile(this.o.path);
    } catch (err) {
      if (err instanceof SyntaxError) {
        await this.backupCorrupt();
        raw = undefined;
      } else {
        throw err;
      }
    }
    if (raw === undefined) {
      this.value = this.o.defaults();
    } else if (this.o.migrate) {
      try {
        this.value = this.o.migrate(raw);
      } catch {
        await this.backupCorrupt();
        this.value = this.o.defaults();
      }
    } else {
      this.value = raw as T;
    }
    this.loaded = true;
    return this.value;
  }

  get(): T {
    return this.value;
  }

  set(value: T): void {
    this.value = value;
    this.scheduleSave();
  }

  /** Mutate in place (return nothing) or return a replacement value. */
  update(fn: (current: T) => T | void): T {
    const next = fn(this.value);
    if (next !== undefined) this.value = next as T;
    this.scheduleSave();
    return this.value;
  }

  scheduleSave(): void {
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch(() => { /* surfaced on the next explicit flush() */ });
    }, this.debounceMs);
    // Never keep the process alive just for a pending save.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Writes the current value if there are unsaved changes. Resolves after the write finished. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const run = async (): Promise<void> => {
      if (!this.dirty) return;
      this.dirty = false;
      const snapshot = this.value;
      try {
        await writeJsonAtomic(this.o.path, snapshot, { mode: this.o.mode });
      } catch (err) {
        this.dirty = true;
        throw err;
      }
    };
    const next = this.writing.then(run, run);
    this.writing = next.catch(() => undefined);
    return next;
  }

  /** Cancels a pending debounced save without writing. */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async backupCorrupt(): Promise<void> {
    const ts = (this.o.now ?? Date.now)();
    try {
      await fsp.copyFile(this.o.path, `${this.o.path}.corrupt-${ts}`);
    } catch {
      /* best effort */
    }
  }
}
