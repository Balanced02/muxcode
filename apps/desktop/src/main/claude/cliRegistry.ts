// The crash registry: the chat CLIs MuxCode started, kept on disk so that the next run can stop the ones a crash or a force-quit left
// running (docs/ARCHITECTURE.md §5.4 "Crash registry", TF 5.4 Exit).
//
// From 2.1.292 a stream-json CLI whose host is gone does not exit while one of its background shells has a deadline ahead (30 min by
// default): it keeps the session's <profile>/sessions/<pid>.json, so MuxCode refuses the session ("open in another Claude Code process"),
// and at the deadline it makes one more model call on that account before it exits. 2.1.284 exited within seconds of losing its stdin.
// So:
// - every CLI SessionManager starts is recorded here (ClaudeProcess's `registry` option): its pid, its start time as `ps -o lstart=`
//   reads it, and the binary it was started as. It is forgotten when it exits.
// - At the next start, before any session starts (createServices), each entry of the previous run whose pid still runs THAT process (the
//   same start time, the same executable) gets SIGTERM, and every entry is forgotten. SIGTERM, never SIGKILL: every Bash tool command
//   leads its own process group, and only the CLI's own SIGTERM handling stops them; a SIGKILL would leave them orphaned (TF 5.4).
// - The "open in another Claude Code process (pid N)" refusal asks reapLeftover(N) first: a previous run's CLI that is still stopping is
//   waited for, and the check runs once more.
// Nothing that is not in the registry, or no longer matches its entry, is ever signalled: a pid the system has handed to another process
// is spared. The registry is one JSON file, <userData>/cli-processes.json, rewritten from memory one write at a time (writeJsonAtomic:
// tmp + fsync + rename, so a reader never sees half of it); until the sweep has handled the previous run's entries, every write keeps
// them. Missing or unreadable, it counts as empty.

import { execFile } from 'node:child_process';
import { readJsonFile, writeJsonAtomic } from '../store/jsonStore';

/** The registry's file name in MuxCode's user-data dir (paths.userDataDir(), MUXCODE_USER_DATA in tests). */
export const CLI_REGISTRY_FILE = 'cli-processes.json';
/** How long the refusal path waits for a previous run's CLI to finish stopping (an orphan whose pipes are gone took about 2 s, TF 5.4). */
export const LEFTOVER_WAIT_MS = 5_000;
const LEFTOVER_POLL_MS = 100;
const PS_BIN = '/bin/ps';
const PS_TIMEOUT_MS = 3_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One CLI MuxCode started. */
export interface CliRecord {
  pid: number;
  /** When the process started, as `ps -o lstart=` reads it (epoch ms, whole seconds). With the pid, it names the process. */
  startedAt: number;
  /** The binary it was started as (spawn's file, so its argv[0]). */
  binary: string;
  /** When MuxCode recorded it (epoch ms). */
  recordedAt: number;
}

export interface CliRegistryFile {
  version: 1;
  processes: CliRecord[];
}

/** A running process as ps reads it: its start time, and its executable as it was started (`comm`, argv[0] on macOS). */
export interface ProcessInfo {
  startedAt: number;
  comm: string;
}

/** What reapPrevious did: the pids it sent SIGTERM to, and those it left alone because they now name another process. */
export interface ReapReport {
  stopped: number[];
  spared: number[];
}

/** How a pid is read: null when no such process runs, undefined when ps could not tell. Defaults: readProcess / readArgs (ps). */
export interface ProcessReader {
  process(pid: number): Promise<ProcessInfo | null | undefined>;
  args(pid: number): Promise<string | null | undefined>;
}

export interface CliRegistryOptions {
  /** <userData>/cli-processes.json */
  file: string;
  now?: () => number;
  log?: (line: string) => void;
  /** Test seam (default: ps). */
  reader?: ProcessReader;
}

/** `ps -o lstart=` in the C locale and UTC ("Wed Oct  7 10:00:02 2026") as epoch ms; undefined for anything else. Pure. */
export function parseLstart(text: string): number | undefined {
  const m = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(text.trim());
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!);
  if (month < 0) return undefined;
  const t = Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isFinite(t) ? t : undefined;
}

/** One line of `ps -o lstart= -o comm=` (lstart is 24 characters in the C locale; comm, the last column, may hold spaces). Pure. */
export function parsePsLine(line: string): ProcessInfo | undefined {
  const m = /^\s*([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}) +(\S.*?)\s*$/.exec(line);
  if (!m) return undefined;
  const startedAt = parseLstart(m[1]!);
  return startedAt === undefined ? undefined : { startedAt, comm: m[2]! };
}

/**
 * Whether a running process is the one a record names: the same start time, and the recorded binary as its executable — or, for a `#!`
 * script (the fake CLI in tests: `node <script> …`), as the script its interpreter runs (argv[1] of `args`, ps's argument vector). Pure.
 */
export function isRecordedProcess(record: Pick<CliRecord, 'startedAt' | 'binary'>, info: ProcessInfo, args?: string | null): boolean {
  if (info.startedAt !== record.startedAt || !record.binary) return false;
  if (info.comm === record.binary) return true;
  if (typeof args !== 'string' || !args.startsWith(`${info.comm} `)) return false;
  const rest = args.slice(info.comm.length + 1);
  return rest === record.binary || rest.startsWith(`${record.binary} `);
}

function usablePid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid;
}

/** kill(pid, 0): true while it exists (EPERM counts as existing). */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * `ps -ww -o <column>= -p <pid>`, trimmed: null when no such process runs, undefined when ps failed. The env is the C locale and UTC and
 * nothing else (a fixed lstart format, whatever the owner's locale and time zone; nothing of MuxCode's environment is passed on).
 */
function ps(pid: number, columns: string[]): Promise<string | null | undefined> {
  if (!usablePid(pid) || !exists(pid)) return Promise.resolve(null);
  const args = ['-ww', ...columns.flatMap((c) => ['-o', `${c}=`]), '-p', String(pid)];
  return new Promise((resolve) => {
    execFile(PS_BIN, args, { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: PS_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8' }, (err, stdout) => {
      const out = typeof stdout === 'string' ? stdout.trim() : '';
      if (out) resolve(out);
      // ps exits 1 with nothing printed for a pid that has gone; anything else (no ps, a timeout) says nothing either way.
      else resolve(!err || (err as { code?: unknown }).code === 1 ? null : undefined);
    });
  });
}

/** The start time and executable of a running pid (ps); null when it is not running, undefined when ps could not tell. */
export async function readProcess(pid: number): Promise<ProcessInfo | null | undefined> {
  const out = await ps(pid, ['lstart', 'comm']);
  if (typeof out !== 'string') return out;
  return parsePsLine(out.split('\n')[0]!) ?? undefined;
}

/** A running pid's argument vector, space-joined (ps `args`); null when it is not running, undefined when ps could not tell. */
export function readArgs(pid: number): Promise<string | null | undefined> {
  return ps(pid, ['args']);
}

const psReader: ProcessReader = { process: readProcess, args: readArgs };

function validRecord(raw: unknown): CliRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!usablePid(r.pid) || typeof r.startedAt !== 'number' || !Number.isFinite(r.startedAt) || typeof r.binary !== 'string' || !r.binary) return undefined;
  return { pid: r.pid, startedAt: r.startedAt, binary: r.binary, recordedAt: typeof r.recordedAt === 'number' && Number.isFinite(r.recordedAt) ? r.recordedAt : 0 };
}

type Verdict = 'same' | 'gone' | 'other' | 'unknown';

export class CliRegistry {
  /** This run's CLIs. */
  private readonly own = new Map<number, CliRecord>();
  /** The previous run's entries reapPrevious has not handled yet: every write keeps them, so nothing recorded first can drop them. */
  private readonly unswept = new Map<number, CliRecord>();
  /** The previous run's CLIs reapPrevious found still running (and signalled), for the refusal path. */
  private readonly leftovers = new Map<number, CliRecord & { signalled: boolean }>();
  /** Per pid, record then forget in the order they were asked. */
  private readonly ops = new Map<number, Promise<void>>();
  /** The file as the previous run left it, read once (before the first write); true when there was one to read, readable or not. */
  private previous?: Promise<boolean>;
  private writing: Promise<void> = Promise.resolve();
  private readonly reader: ProcessReader;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly o: CliRegistryOptions) {
    this.reader = o.reader ?? psReader;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((line) => console.warn(line));
  }

  get file(): string {
    return this.o.file;
  }

  /** Records a CLI MuxCode just started (its start time is read now: a process that has already gone is not recorded). Never rejects. */
  record(pid: number, binary: string): Promise<void> {
    if (!usablePid(pid) || typeof binary !== 'string' || !binary) return Promise.resolve();
    return this.serial(pid, async () => {
      const info = await this.reader.process(pid);
      if (!info) return;
      this.own.set(pid, { pid, startedAt: info.startedAt, binary, recordedAt: this.now() });
      this.unswept.delete(pid);   // that pid runs this run's CLI now: the previous run's has gone
      this.leftovers.delete(pid);
      await this.persist();
    });
  }

  /** Forgets a CLI that exited (after its record, if that is still being written). Never rejects. */
  forget(pid: number | undefined): Promise<void> {
    if (!usablePid(pid)) return Promise.resolve();
    return this.serial(pid, async () => {
      if (this.own.delete(pid)) await this.persist();
    });
  }

  /**
   * At startup, before any session starts: every entry from a previous run whose pid still runs that same process gets SIGTERM (the CLI
   * stops its tool commands and exits); a pid that now names another process is spared, and one ps cannot read is left alone. Every entry
   * is forgotten. A missing or unreadable file counts as empty. Never rejects.
   */
  async reapPrevious(): Promise<ReapReport> {
    const report: ReapReport = { stopped: [], spared: [] };
    const existed = await this.readPrevious();
    for (const record of [...this.unswept.values()]) {
      const verdict = await this.check(record);
      if (!this.unswept.delete(record.pid)) continue;   // recorded by this run meanwhile
      if (verdict === 'same') {
        const signalled = this.terminate(record.pid);
        this.leftovers.set(record.pid, { ...record, signalled });
        report.stopped.push(record.pid);
        this.log(`[muxcode] Claude Code (pid ${record.pid}) was still running from before MuxCode last quit: sent SIGTERM`);
      } else if (verdict === 'other') {
        report.spared.push(record.pid);
      } else if (verdict === 'unknown') {
        this.log(`[muxcode] could not tell whether pid ${record.pid} is still the Claude Code MuxCode started; left alone`);
      }
    }
    // The file now holds this run's entries only; an unreadable one is replaced. A missing one stays missing.
    if (existed) await this.persist();
    return report;
  }

  /**
   * The refusal path (§0 rule 6): when `pid`, the process holding a session, is a previous run's CLI that is still the same process,
   * makes sure it was sent SIGTERM and waits up to `waitMs` for it to exit, and returns true (look again, once). False for any other pid —
   * this run's own CLIs included — and for one that now names another process or that ps cannot read. Never rejects.
   */
  async reapLeftover(pid: number, waitMs = LEFTOVER_WAIT_MS): Promise<boolean> {
    const entry = this.leftovers.get(pid);
    if (!entry) return false;
    const verdict = await this.check(entry);
    if (verdict === 'gone') {
      this.leftovers.delete(pid);
      return true;
    }
    if (verdict === 'other') this.leftovers.delete(pid);
    if (verdict !== 'same') return false;
    if (!entry.signalled) entry.signalled = this.terminate(pid);
    const deadline = Date.now() + Math.max(0, waitMs);
    while (exists(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, LEFTOVER_POLL_MS));
    if (!exists(pid)) this.leftovers.delete(pid);
    return true;
  }

  /** Resolves once every record, forget and write asked for so far is on disk (the quit sequence). */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.ops.values()]);
    await this.writing;
  }

  private async check(record: CliRecord): Promise<Verdict> {
    const info = await this.reader.process(record.pid);
    if (info === null) return 'gone';
    if (info === undefined) return 'unknown';
    if (info.startedAt !== record.startedAt) return 'other';
    if (info.comm === record.binary) return 'same';
    const args = await this.reader.args(record.pid);
    if (args === null) return 'gone';
    if (args === undefined) return 'unknown';
    return isRecordedProcess(record, info, args) ? 'same' : 'other';
  }

  /** SIGTERM to the CLI's own pid (never its group: its tool commands are not in it, and its handler stops them). */
  private terminate(pid: number): boolean {
    if (!usablePid(pid)) return false;
    try {
      process.kill(pid, 'SIGTERM');
      return true;
    } catch {
      return false;
    }
  }

  private serial(pid: number, fn: () => Promise<void>): Promise<void> {
    const prev = this.ops.get(pid) ?? Promise.resolve();
    const next = prev.then(fn).catch((err: unknown) => {
      this.log(`[muxcode] ${CLI_REGISTRY_FILE}: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.ops.set(pid, next);
    void next.then(() => {
      if (this.ops.get(pid) === next) this.ops.delete(pid);
    });
    return next;
  }

  /** Reads the previous run's entries into `unswept`, once. Resolves whether there was a file (readable or not). */
  private readPrevious(): Promise<boolean> {
    this.previous ??= (async () => {
      let raw: unknown;
      try {
        raw = await readJsonFile(this.o.file);
      } catch (err) {
        this.log(`[muxcode] ${CLI_REGISTRY_FILE} could not be read (${err instanceof Error ? err.message : String(err)}); no Claude Code process is stopped`);
        return true;
      }
      const list = raw && typeof raw === 'object' && Array.isArray((raw as { processes?: unknown }).processes) ? (raw as { processes: unknown[] }).processes : [];
      for (const item of list) {
        const record = validRecord(item);
        if (record && !this.own.has(record.pid) && !this.unswept.has(record.pid)) this.unswept.set(record.pid, record);
      }
      return raw !== undefined;
    })();
    return this.previous;
  }

  /**
   * Writes the registry, one write at a time: this run's entries, and the previous run's that reapPrevious has not handled yet. Each write
   * takes the lists as they are when it starts.
   */
  private persist(): Promise<void> {
    const write = this.writing.then(async () => {
      await this.readPrevious();
      const file: CliRegistryFile = { version: 1, processes: [...this.unswept.values(), ...this.own.values()] };
      return writeJsonAtomic(this.o.file, file);
    });
    this.writing = write.catch((err: unknown) => {
      this.log(`[muxcode] ${CLI_REGISTRY_FILE} could not be written (${err instanceof Error ? err.message : String(err)})`);
    });
    return this.writing;
  }
}
