// Files tab, file preview and @-mention search (docs/ARCHITECTURE.md §5.12). Read-only.
// Path safety: every resolved path's realpath must stay inside realpath(cwd); anything else rejects.

import type { Dirent } from 'node:fs';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { FileEntry, FilePreview } from '@shared/models';
import type { GitService } from '../git/GitService';

export interface FileServiceOptions {
  git: GitService;
  maxReadBytes?: number;           // default 1_048_576 (FilePreview.truncated beyond)
  maxWalkEntries?: number;         // default 20_000 (non-repo walk cap)
  realpath?: (p: string) => Promise<string>;   // injectable; default fs.promises.realpath
}

/** Directory names skipped by the non-repo walk. */
export const WALK_SKIP_DIRS: readonly string[] = ['node_modules', '.git', 'dist', 'build', 'out', '.next', '.turbo', '.cache', 'coverage', 'target', 'DerivedData', '.venv'];

const BINARY_SNIFF_BYTES = 8_000;
/** `git ls-files` results are reused for this long, so expanding folders and typing a search do not re-run git per call. */
const LIST_CACHE_MS = 2_000;
const STAT_CONCURRENCY = 32;
/** `.git` is also a file in submodules and linked worktrees (`gitdir: …`). */
const WALK_SKIP_FILES = new Set(['.DS_Store', '.git']);

const toPosix = (p: string): string => p.split(path.sep).join('/');

/**
 * Bumped on every GitService 'changed' event (one listener per GitService, however many FileServices share it), so a cached
 * `ls-files` result never outlives a change the renderer is about to refetch for.
 */
const changeGenerations = new WeakMap<GitService, { gen: number }>();
function changeGeneration(git: GitService): { gen: number } {
  let g = changeGenerations.get(git);
  if (!g) {
    const counter = { gen: 0 };
    g = counter;
    changeGenerations.set(git, counter);
    if (typeof git.on === 'function') git.on('changed', () => { counter.gen++; });
  }
  return g;
}

function byName(a: FileEntry, b: FileEntry): number {
  if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

/** A cwd-relative request path in normalised posix form ('' for cwd itself); `..` segments are refused before touching disk. */
function relativeRequest(cwd: string, p: string): string {
  if (typeof p !== 'string' || p.includes('\0')) throw new Error('Invalid path');
  const rel = path.isAbsolute(p) ? toPosix(path.relative(cwd, p)) : p;
  if (rel.split('/').includes('..')) throw new Error(`Path is outside the project: ${p}`);
  const norm = path.posix.normalize(rel || '.').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  return norm === '.' ? '' : norm;
}

export class FileService {
  private readonly git: GitService;
  private readonly maxReadBytes: number;
  private readonly maxWalkEntries: number;
  private readonly realpath: (p: string) => Promise<string>;
  private readonly listCache = new Map<string, { at: number; gen: number; files: Promise<string[] | null> }>();
  private readonly changes: { gen: number };

  constructor(o: FileServiceOptions) {
    this.git = o.git;
    this.maxReadBytes = o.maxReadBytes ?? 1_048_576;
    this.maxWalkEntries = o.maxWalkEntries ?? 20_000;
    this.realpath = o.realpath ?? ((p) => fsp.realpath(p));
    this.changes = changeGeneration(o.git);
  }

  /** Tracked + untracked-not-ignored files relative to cwd, or null when cwd is not inside a work tree (fs walk instead). */
  private gitFiles(cwd: string): Promise<string[] | null> {
    const now = Date.now();
    const gen = this.changes.gen;
    const hit = this.listCache.get(cwd);
    if (hit && hit.gen === gen && now - hit.at < LIST_CACHE_MS) return hit.files;
    const files = (async () => {
      if (!(await this.git.repoRoot(cwd))) return null;
      try {
        const list = await this.git.listFiles(cwd);
        return list.length > 0 ? list : null;
      } catch {
        return null;
      }
    })();
    this.listCache.set(cwd, { at: now, gen, files });
    for (const [key, v] of this.listCache) if (v.gen !== gen || now - v.at >= LIST_CACHE_MS) this.listCache.delete(key);
    return files;
  }

  /**
   * files.list: direct children of `dir` (cwd-relative, default ''), dirs first then files, each alphabetical.
   * Inside a repo the listing comes from `git ls-files --cached --others --exclude-standard` (ignored files omitted);
   * outside, an fs readdir skipping WALK_SKIP_DIRS. `size` for files only.
   */
  async list(cwd: string, dir = ''): Promise<FileEntry[]> {
    const rel = relativeRequest(cwd, dir);
    const abs = await resolveInside(cwd, rel || '.', this.realpath);
    const st = await fsp.stat(abs);
    if (!st.isDirectory()) throw new Error(`Not a directory: ${dir}`);
    const prefix = rel ? `${rel}/` : '';

    const files = await this.gitFiles(cwd);
    const entries = files ? await this.gitChildren(files, abs, prefix) : [];
    // Nothing from git below a subdirectory means a nested repository or submodule (git lists it as one entry): read the disk.
    if (!files || (entries.length === 0 && rel !== '')) entries.push(...await this.fsChildren(abs, prefix, dir));
    return entries.sort(byName);
  }

  /** Immediate children of `prefix` derived from cwd-relative `ls-files` paths. */
  private async gitChildren(files: string[], abs: string, prefix: string): Promise<FileEntry[]> {
    const dirs = new Set<string>();
    const leaves = new Set<string>();
    for (const f of files) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      if (rest === '') continue;   // `nested/` itself when listing inside a nested repository
      const slash = rest.indexOf('/');
      if (slash === -1) leaves.add(rest);
      else if (slash > 0) dirs.add(rest.slice(0, slash));   // `nested/` (a nested repo) lands here too
    }
    const entries: FileEntry[] = [...dirs].map((name) => ({ path: prefix + name, name, type: 'dir' }));
    const stats = await mapLimit([...leaves].filter((n) => !dirs.has(n)), STAT_CONCURRENCY, async (name): Promise<FileEntry | null> => {
      const full = path.join(abs, name);
      const s = await fsp.lstat(full).catch(() => null);
      if (!s) return null;   // tracked but deleted in the working tree
      if (s.isSymbolicLink()) return symlinkEntry(prefix + name, name, full);
      if (s.isDirectory()) return { path: prefix + name, name, type: 'dir' };   // submodule
      return { path: prefix + name, name, type: 'file', size: s.size };
    });
    for (const e of stats) if (e) entries.push(e);
    return entries;
  }

  /** Immediate children from readdir, skipping WALK_SKIP_DIRS; capped at maxWalkEntries. */
  private async fsChildren(abs: string, prefix: string, dir: string): Promise<FileEntry[]> {
    let dirents: Dirent[];
    try {
      dirents = await fsp.readdir(abs, { withFileTypes: true });
    } catch (e) {
      throw new Error(`Cannot list ${dir || '.'}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const kept = dirents
      .filter((d) => !(WALK_SKIP_DIRS.includes(d.name) && (d.isDirectory() || d.isSymbolicLink())) && !WALK_SKIP_FILES.has(d.name))
      .slice(0, this.maxWalkEntries);
    const stats = await mapLimit(kept, STAT_CONCURRENCY, async (d): Promise<FileEntry | null> => {
      const p = prefix + d.name;
      if (d.isDirectory()) return { path: p, name: d.name, type: 'dir' };
      if (d.isSymbolicLink()) return symlinkEntry(p, d.name, path.join(abs, d.name));
      if (!d.isFile()) return null;   // sockets, fifos, devices
      const s = await fsp.lstat(path.join(abs, d.name)).catch(() => null);
      return s?.isFile() ? { path: p, name: d.name, type: 'file', size: s.size } : null;
    });
    return stats.filter((e): e is FileEntry => e !== null);
  }

  /** files.read: up to maxReadBytes; binary (NUL in the first 8 KB) -> content ''. language from languageForPath. */
  async read(cwd: string, p: string): Promise<FilePreview> {
    const rel = relativeRequest(cwd, p);
    if (!rel) throw new Error('Not a file: .');
    const abs = await resolveInside(cwd, rel, this.realpath);
    const pre = await fsp.stat(abs);
    if (!pre.isFile()) throw new Error(`Not a file: ${p}`);

    // `abs` is a realpath, so its last component is no symlink: O_NOFOLLOW refuses one swapped in since, O_NONBLOCK keeps a
    // swapped-in FIFO from blocking, and the checks below run on the opened handle itself.
    const fh = await fsp.open(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    let size = 0;
    let buf = Buffer.alloc(0);
    let got = 0;
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw new Error(`Not a file: ${p}`);
      size = st.size;
      const want = Math.min(size, this.maxReadBytes);
      buf = Buffer.alloc(want);
      while (got < want) {
        const { bytesRead } = await fh.read(buf, got, want - got, got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
    } finally {
      await fh.close();
    }
    const data = buf.subarray(0, got);
    const binary = data.subarray(0, BINARY_SNIFF_BYTES).includes(0);
    const preview: FilePreview = { path: rel, content: binary ? '' : data.toString('utf8'), truncated: size > this.maxReadBytes, binary, size };
    const language = binary ? undefined : languageForPath(rel);
    if (language) preview.language = language;
    return preview;
  }

  /** files.search: fuzzyScore over tracked + untracked files (or the walk), best first, files only; default limit 50. Empty query -> []. */
  async search(cwd: string, query: string, limit = 50): Promise<FileEntry[]> {
    if (typeof query !== 'string' || !query.trim() || limit <= 0) return [];
    const files = (await this.gitFiles(cwd))?.filter((f) => !f.endsWith('/')) ?? await this.walk(cwd);
    const scored: { path: string; score: number }[] = [];
    for (const f of files) {
      const score = fuzzyScore(query, f);
      if (score !== null) scored.push({ path: f, score });
    }
    scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    // The index still lists files deleted in the working tree: check only the best candidates until `limit` exist.
    const out: FileEntry[] = [];
    for (let i = 0; i < scored.length && out.length < limit; i += limit) {
      const batch = scored.slice(i, i + limit);
      const present = await mapLimit(batch, STAT_CONCURRENCY, (s) => fsp.lstat(path.join(cwd, s.path)).then(() => true, () => false));
      batch.forEach((s, k) => {
        if (present[k] && out.length < limit) out.push({ path: s.path, name: path.posix.basename(s.path), type: 'file' });
      });
    }
    return out;
  }

  /** Breadth-first walk of cwd outside a repo: files only, WALK_SKIP_DIRS skipped, symlinked dirs not followed, maxWalkEntries cap. */
  private async walk(cwd: string): Promise<string[]> {
    const root = await this.realpath(cwd);
    const out: string[] = [];
    let seen = 0;
    const queue = [''];
    while (queue.length > 0 && seen < this.maxWalkEntries) {
      const rel = queue.shift() as string;
      let dirents: Dirent[];
      try {
        dirents = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const d of dirents) {
        if (++seen > this.maxWalkEntries) break;
        const p = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) {
          if (!WALK_SKIP_DIRS.includes(d.name)) queue.push(p);
        } else if ((d.isFile() || d.isSymbolicLink()) && !WALK_SKIP_FILES.has(d.name)) {
          out.push(p);
        }
      }
    }
    return out;
  }
}

/**
 * A symlink is listed by name: a dir when it points at a directory, else a file. Never with `size`, which would be the target's
 * (possibly outside the project).
 */
async function symlinkEntry(p: string, name: string, full: string): Promise<FileEntry> {
  const target = await fsp.stat(full).catch(() => null);
  return target?.isDirectory() ? { path: p, name, type: 'dir' } : { path: p, name, type: 'file' };
}

/** Resolves `p` (relative to cwd, or absolute) and returns its realpath; rejects when it escapes realpath(cwd). */
export async function resolveInside(cwd: string, p: string, realpath: (p: string) => Promise<string> = (x) => fsp.realpath(x)): Promise<string> {
  if (typeof p !== 'string' || p.includes('\0')) throw new Error('Invalid path');
  const root = await realpath(cwd);
  const real = await realpath(path.resolve(cwd, p));
  const rel = path.relative(root, real);
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) return real;
  throw new Error(`Path is outside the project: ${p}`);
}

// ---- fuzzy matching ----

const MATCH = 16;
const SEGMENT_START = 10;      // first char of a path segment
const WORD_START = 8;          // after - _ . space or other punctuation
const CAMEL = 7;               // lower->Upper or letter->digit transition
const FIRST_CHAR_MULTIPLIER = 2;
const CONSECUTIVE = 6;
const IN_BASENAME = 4;
const GAP_OPEN = 3;
const GAP_EXTEND = 1;
const BASENAME_PREFIX = 20;
const BASENAME_EXACT = 40;

const OTHER = 0;
const LOWER = 1;               // lowercase or uncased letter
const UPPER = 2;
const DIGIT = 3;

/** Character class with an ASCII fast path (fuzzyScore runs over every file on each keystroke). */
function charClass(ch: string): number {
  const c = ch.charCodeAt(0);
  if (c >= 97 && c <= 122) return LOWER;
  if (c >= 65 && c <= 90) return UPPER;
  if (c >= 48 && c <= 57) return DIGIT;
  if (c < 128) return OTHER;
  if (/\p{Lu}/u.test(ch)) return UPPER;
  if (/\p{N}/u.test(ch)) return DIGIT;
  return /\p{L}/u.test(ch) ? LOWER : OTHER;
}

const NEG = -1e9;

/**
 * Subsequence fuzzy match of `query` against a cwd-relative path, case-insensitive. null = no match.
 * Higher is better: consecutive runs, matches at word/segment starts and in the basename score more; shorter paths win ties.
 * Best alignment by dynamic programming with affine gap penalties (whitespace in the query is ignored).
 */
export function fuzzyScore(query: string, path: string): number | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (!q) return 0;
  const n = path.length;
  const m = q.length;
  if (m > n) return null;
  let lower = path.toLowerCase();
  if (lower.length !== n) {   // a length-changing case map (e.g. U+0130): lower per code unit so indices stay aligned
    lower = Array.from({ length: n }, (_, i) => { const l = path[i].toLowerCase(); return l.length === 1 ? l : path[i]; }).join('');
  }
  for (let i = 0, k = 0; ; i++) {
    if (k === m) break;
    if (i === n) return null;
    if (lower[i] === q[k]) k++;
  }

  const baseStart = path.lastIndexOf('/') + 1;
  const bonus = new Float64Array(n);   // boundary bonus per position
  let prevClass = OTHER;
  for (let i = 0; i < n; i++) {
    const cls = charClass(path[i]);
    if (i === 0 || path[i - 1] === '/') bonus[i] = SEGMENT_START;
    else if (prevClass === OTHER && cls !== OTHER) bonus[i] = WORD_START;
    else if ((prevClass === LOWER && cls === UPPER) || ((prevClass === LOWER || prevClass === UPPER) && cls === DIGIT)) bonus[i] = CAMEL;
    prevClass = cls;
  }

  let prevM = new Float64Array(n);
  let prevE = new Float64Array(n);
  let curM = new Float64Array(n);
  let curE = new Float64Array(n);
  for (let j = 0; j < m; j++) {
    curM.fill(NEG);
    const qc = q[j];
    for (let i = j; i < n; i++) {
      if (lower[i] !== qc) continue;
      const own = MATCH + (i >= baseStart ? IN_BASENAME : 0) + bonus[i] * (j === 0 ? FIRST_CHAR_MULTIPLIER : 1);
      if (j === 0) { curM[i] = own; continue; }
      if (i === 0) continue;
      const from = Math.max(prevM[i - 1] + CONSECUTIVE, prevE[i - 1]);
      if (from > NEG / 2) curM[i] = own + from;
    }
    // curE[t]: q[j] matched at some k < t with the characters k+1..t skipped.
    curE[0] = NEG;
    for (let t = 1; t < n; t++) curE[t] = Math.max(curM[t - 1] - GAP_OPEN, curE[t - 1] - GAP_EXTEND);
    [prevM, curM] = [curM, prevM];
    [prevE, curE] = [curE, prevE];
  }

  let best = NEG;
  for (let i = 0; i < n; i++) if (prevM[i] > best) best = prevM[i];
  if (best <= NEG / 2) return null;
  const base = lower.slice(baseStart);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  if (base === q || stem === q) best += BASENAME_EXACT;
  else if (base.startsWith(q)) best += BASENAME_PREFIX;
  return best;
}

// ---- languages (shiki ids) ----

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', jsonc: 'jsonc', json5: 'json5', jsonl: 'jsonl', md: 'markdown', markdown: 'markdown', mdx: 'mdx',
  css: 'css', scss: 'scss', sass: 'sass', less: 'less', styl: 'stylus', html: 'html', htm: 'html', xhtml: 'html', vue: 'vue', svelte: 'svelte', astro: 'astro',
  py: 'python', pyw: 'python', rb: 'ruby', erb: 'erb', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala', groovy: 'groovy', gradle: 'groovy',
  swift: 'swift', m: 'objective-c', mm: 'objective-cpp', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  cs: 'csharp', fs: 'fsharp', php: 'php', sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', fish: 'fish', ps1: 'powershell', bat: 'bat', cmd: 'bat',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', xml: 'xml', plist: 'xml', svg: 'xml', xsl: 'xsl',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', prisma: 'prisma', proto: 'proto', lua: 'lua', dart: 'dart', ex: 'elixir', exs: 'elixir', erl: 'erlang',
  hs: 'haskell', ml: 'ocaml', mli: 'ocaml', clj: 'clojure', cljs: 'clojure', elm: 'elm', zig: 'zig', nim: 'nim', jl: 'julia', r: 'r', pl: 'perl', pm: 'perl',
  tf: 'terraform', tfvars: 'terraform', hcl: 'hcl', nix: 'nix', dockerfile: 'docker', mk: 'make', cmake: 'cmake', diff: 'diff', patch: 'diff',
  tex: 'latex', bib: 'bibtex', rst: 'rst', vim: 'viml', sol: 'solidity', wasm: 'wasm', wat: 'wasm', csv: 'csv', tsv: 'tsv', log: 'log', twig: 'twig',
  hbs: 'handlebars', pug: 'pug', liquid: 'liquid', glsl: 'glsl', wgsl: 'wgsl', env: 'dotenv',
};

const LANG_BY_NAME: Record<string, string> = {
  dockerfile: 'docker', containerfile: 'docker', makefile: 'make', gnumakefile: 'make', 'cmakelists.txt': 'cmake', justfile: 'just',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', brewfile: 'ruby', vagrantfile: 'ruby', 'build.gradle': 'groovy', jenkinsfile: 'groovy',
  '.bashrc': 'shellscript', '.bash_profile': 'shellscript', '.zshrc': 'shellscript', '.zprofile': 'shellscript', '.profile': 'shellscript',
  '.env': 'dotenv', '.gitconfig': 'ini', '.editorconfig': 'ini', '.npmrc': 'ini', codeowners: 'codeowners', 'nginx.conf': 'nginx',
};

/** Shiki language id from the extension/basename (`.tsx` -> 'tsx', `Dockerfile` -> 'docker'); undefined when unknown. */
export function languageForPath(p: string): string | undefined {
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  if (Object.hasOwn(LANG_BY_NAME, base)) return LANG_BY_NAME[base];   // not `LANG_BY_NAME[base]`: 'constructor' would return Object
  if (base.startsWith('.env.')) return 'dotenv';
  if (base.startsWith('dockerfile.')) return 'docker';
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) return undefined;
  return Object.hasOwn(LANG_BY_EXT, base.slice(dot + 1)) ? LANG_BY_EXT[base.slice(dot + 1)] : undefined;
}
