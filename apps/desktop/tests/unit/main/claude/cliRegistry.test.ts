// The crash registry (ARCHITECTURE §5.4, TF 5.4 Exit): the chat CLIs MuxCode started, stopped at the next start when a crash or a force-quit
// left them running. The CLIs here are harmless node sleepers started by this test (no claude binary, no profile); a pid is only ever
// signalled when it still runs the very process a record names.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLI_REGISTRY_FILE, CliRegistry, isRecordedProcess, parseLstart, parsePsLine, readArgs, readProcess, type CliRecord, type CliRegistryFile,
  type ProcessReader,
} from '../../../../src/main/claude/cliRegistry';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-cli-registry-');
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A sleeper: SIGTERM ends it at once (default), after `onTerm` ms, or never ('ignore'). Says "ready" once its handler is in place. */
const SLEEPER = String.raw`
const how = process.argv[1] || '';
if (how === 'ignore') process.on('SIGTERM', () => {});
else if (how) process.on('SIGTERM', () => setTimeout(() => process.exit(143), Number(how)));
setInterval(() => {}, 1000);
process.stdout.write('ready\n');
`;

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
});

function ready(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.stdout!.once('data', () => resolve(child.pid!));
    child.once('error', reject);
  });
}

function sleeper(onTerm: number | 'ignore' | '' = ''): Promise<number> {
  const child = spawn(process.execPath, ['-e', SLEEPER, String(onTerm)], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  return ready(child);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until(fn: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A pid that ran a moment ago and has gone. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((r) => child.once('exit', r));
  return child.pid!;
}

let dir: string;
let file: string;
let logs: string[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmp, 'userData-'));
  file = path.join(dir, CLI_REGISTRY_FILE);
  logs = [];
});

const registry = (o: { reader?: ProcessReader } = {}) => new CliRegistry({ file, now: () => 1_000, log: (line) => void logs.push(line), ...o });
const readFile = (): CliRegistryFile => JSON.parse(fs.readFileSync(file, 'utf8')) as CliRegistryFile;
const writePrevious = (processes: unknown[]) => fs.writeFileSync(file, JSON.stringify({ version: 1, processes }));

/** What the previous run wrote for `pid` (its start time read now, as record() reads it). */
async function recordOf(pid: number, binary = process.execPath): Promise<CliRecord> {
  const info = await readProcess(pid);
  if (!info) throw new Error(`pid ${pid} is not running`);
  return { pid, startedAt: info.startedAt, binary, recordedAt: 1 };
}

describe('reading ps (pure)', () => {
  it('parseLstart reads the C-locale UTC form and nothing else', () => {
    expect(parseLstart('Wed Oct  7 10:00:02 2026')).toBe(Date.UTC(2026, 9, 7, 10, 0, 2));
    expect(parseLstart(' Thu Dec 31 23:59:59 2026 ')).toBe(Date.UTC(2026, 11, 31, 23, 59, 59));
    for (const bad of ['', 'yesterday', 'Wed Foo  7 10:00:02 2026', 'mer.  7 oct 10:00:02 2026', 'Wed Oct  7 10:00 2026', '1791363118']) {
      expect(parseLstart(bad)).toBeUndefined();
    }
  });

  it('parsePsLine splits lstart from comm, a path with spaces included', () => {
    expect(parsePsLine('Wed Oct  7 10:00:02 2026     /Applications/My Tools/claude')).toEqual({
      startedAt: Date.UTC(2026, 9, 7, 10, 0, 2), comm: '/Applications/My Tools/claude',
    });
    expect(parsePsLine('Wed Oct  7 10:00:02 2026     node\n')).toEqual({ startedAt: Date.UTC(2026, 9, 7, 10, 0, 2), comm: 'node' });
    expect(parsePsLine('Wed Oct  7 10:00:02 2026')).toBeUndefined();
    expect(parsePsLine('garbage')).toBeUndefined();
  });

  it('isRecordedProcess: the same start time, and the binary as the executable or as the script its interpreter runs', () => {
    const record = { startedAt: 5_000, binary: '/Users/alex/bin/claude' };
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: '/Users/alex/bin/claude' })).toBe(true);
    expect(isRecordedProcess(record, { startedAt: 6_000, comm: '/Users/alex/bin/claude' })).toBe(false);   // the pid was handed on
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: '/usr/bin/vim' }, '/usr/bin/vim /Users/alex/notes.md')).toBe(false);   // exec'd away
    // a `#!/usr/bin/env node` script (the fake CLI): node is the executable, the script its first argument
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: 'node' }, 'node /Users/alex/bin/claude --output-format stream-json')).toBe(true);
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: 'node' }, 'node /Users/alex/bin/claude')).toBe(true);
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: 'node' }, 'node /Users/alex/bin/claude-other --x')).toBe(false);
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: 'node' }, 'node -e /Users/alex/bin/claude')).toBe(false);
    expect(isRecordedProcess(record, { startedAt: 5_000, comm: 'node' })).toBe(false);
    expect(isRecordedProcess({ startedAt: 5_000, binary: '' }, { startedAt: 5_000, comm: '' })).toBe(false);
  });
});

describe('reading ps (a real process)', () => {
  it('readProcess gives the start time to the second and the executable as spawned; readArgs the argument vector', async () => {
    const before = Date.now();
    const pid = await sleeper();
    const info = await readProcess(pid);
    expect(info?.comm).toBe(process.execPath);
    expect(info!.startedAt).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(info!.startedAt).toBeLessThanOrEqual(Date.now());
    expect(info!.startedAt % 1000).toBe(0);
    expect((await readProcess(pid))?.startedAt).toBe(info!.startedAt);   // stable: the identity of the process
    expect(await readArgs(pid)).toMatch(new RegExp(`^${process.execPath.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} -e `));
  });

  it('a pid that is not running reads as null', async () => {
    const pid = await deadPid();
    expect(await readProcess(pid)).toBeNull();
    expect(await readArgs(pid)).toBeNull();
    expect(await readProcess(1)).toBeNull();             // never asked about launchd, a pid ≤ 1 …
    expect(await readProcess(process.pid)).toBeNull();   // … or MuxCode itself
  });
});

describe('CliRegistry', () => {
  it('records a CLI while it runs and forgets it when it exits: one JSON file, written whole', async () => {
    const reg = registry();
    const pid = await sleeper();
    await reg.record(pid, process.execPath);
    expect(readFile()).toEqual({ version: 1, processes: [await recordOf(pid).then((r) => ({ ...r, recordedAt: 1_000 }))] });
    await reg.forget(pid);
    expect(readFile()).toEqual({ version: 1, processes: [] });
    expect(fs.readdirSync(dir)).toEqual([CLI_REGISTRY_FILE]);   // no tmp file left behind
    expect(logs).toEqual([]);
  });

  it('a process that has already gone is not recorded, and bad input records nothing', async () => {
    const reg = registry();
    await reg.record(await deadPid(), process.execPath);
    await reg.record(process.pid, process.execPath);
    await reg.record(1, process.execPath);
    await reg.record(Number.NaN, process.execPath);
    await reg.forget(undefined);
    await reg.flush();
    expect(fs.existsSync(file)).toBe(false);
  });

  it("reapPrevious: SIGTERM to the previous run's CLIs that still run the same process; a pid handed on is spared; all are forgotten", async () => {
    const same = await sleeper();
    const reused = await sleeper();        // the recorded start time is not this process's: the pid was handed on
    const otherBinary = await sleeper();   // the pid runs another executable now
    const gone = await deadPid();
    const mine = await sleeper();          // this run's own: never touched by the sweep
    writePrevious([
      await recordOf(same),
      { ...(await recordOf(reused)), startedAt: (await recordOf(reused)).startedAt - 60_000 },
      await recordOf(otherBinary, '/Users/alex/.local/bin/claude'),
      { pid: gone, startedAt: Date.now() - 5_000, binary: process.execPath, recordedAt: 1 },
      await recordOf(mine),
    ]);
    const reg = registry();
    await reg.record(mine, process.execPath);
    const report = await reg.reapPrevious();
    expect(report).toEqual({ stopped: [same], spared: [reused, otherBinary] });
    await until(() => !alive(same), 2_000);
    expect([reused, otherBinary, mine].map(alive)).toEqual([true, true, true]);
    expect(readFile().processes.map((p) => p.pid)).toEqual([mine]);
    expect(logs.join('\n')).toMatch(new RegExp(`Claude Code \\(pid ${same}\\) was still running .*SIGTERM`));
  });

  it('a missing registry is nothing to do and stays missing', async () => {
    expect(await registry().reapPrevious()).toEqual({ stopped: [], spared: [] });
    expect(fs.existsSync(file)).toBe(false);
    expect(logs).toEqual([]);
  });

  it('a corrupt registry is tolerated: nothing is signalled, and it is replaced by a valid one', async () => {
    const pid = await sleeper();
    fs.writeFileSync(file, `{"version":1,"processes":[{"pid":${pid},"startedAt":`);
    expect(await registry().reapPrevious()).toEqual({ stopped: [], spared: [] });
    expect(alive(pid)).toBe(true);
    expect(readFile()).toEqual({ version: 1, processes: [] });
    expect(logs.join('\n')).toMatch(/cli-processes\.json could not be read/);
  });

  it('entries of the wrong shape are skipped; a valid one beside them is still handled', async () => {
    const pid = await sleeper();
    const ok = await recordOf(pid);
    writePrevious([null, 'x', { pid: 1, startedAt: ok.startedAt, binary: process.execPath }, { pid: process.pid, startedAt: 0, binary: process.execPath },
      { pid: String(pid), startedAt: ok.startedAt, binary: process.execPath }, { pid, startedAt: 'today', binary: process.execPath },
      { pid, startedAt: ok.startedAt }, { pid, startedAt: ok.startedAt, binary: '' }, ok, ok]);
    expect(await registry().reapPrevious()).toEqual({ stopped: [pid], spared: [] });
    await until(() => !alive(pid), 2_000);
    fs.writeFileSync(file, JSON.stringify({ version: 1, processes: { pid } }));
    expect(await registry().reapPrevious()).toEqual({ stopped: [], spared: [] });
  });

  it('concurrent records and forgets end with the file as the registry has it, one write at a time', async () => {
    const [a, b, c, d] = await Promise.all([sleeper(), sleeper(), sleeper(), sleeper()]);
    const reg = registry();
    const calls = [reg.record(a!, process.execPath), reg.record(b!, process.execPath), reg.forget(a), reg.record(c!, process.execPath),
      reg.record(d!, process.execPath), reg.forget(c), reg.record(a!, process.execPath), reg.forget(d), reg.record(d!, process.execPath)];
    await Promise.all(calls);
    await reg.flush();
    expect(readFile().processes.map((p) => p.pid).sort((x, y) => x - y)).toEqual([a!, b!, d!].sort((x, y) => x - y));
    expect(fs.readdirSync(dir)).toEqual([CLI_REGISTRY_FILE]);
  });

  it("a record made before the sweep keeps the previous run's entries in the file until the sweep has handled them", async () => {
    const previous = await sleeper();
    const mine = await sleeper();
    writePrevious([await recordOf(previous)]);
    const reg = registry();
    await reg.record(mine, process.execPath);
    expect(readFile().processes.map((p) => p.pid)).toEqual([previous, mine]);
    expect(await reg.reapPrevious()).toEqual({ stopped: [previous], spared: [] });
    expect(readFile().processes.map((p) => p.pid)).toEqual([mine]);
    await until(() => !alive(previous), 2_000);
  });

  it('a `#!` script is matched through its interpreter: an absolute interpreter, and `/usr/bin/env node` as the fake CLI has', async () => {
    const previous = registry();
    const pids: number[] = [];
    for (const [name, shebang] of [['abs-cli.mjs', `#!${process.execPath}`], ['env-cli.mjs', '#!/usr/bin/env node']] as const) {
      const script = path.join(tmp, name);
      fs.writeFileSync(script, `${shebang}\nsetInterval(() => {}, 1000);\nprocess.stdout.write('ready\\n');\n`, { mode: 0o755 });
      const child = spawn(script, [], { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` } });
      children.push(child);
      const pid = await ready(child);
      await previous.record(pid, script);   // as ClaudeProcess records it: the binary it was spawned as
      pids.push(pid);
    }
    expect(readFile().processes.map((p) => [p.pid, path.basename(p.binary)])).toEqual([[pids[0], 'abs-cli.mjs'], [pids[1], 'env-cli.mjs']]);
    expect(await registry().reapPrevious()).toEqual({ stopped: pids, spared: [] });   // the next run
    await until(() => pids.every((pid) => !alive(pid)), 2_000);
  });

  it('reapLeftover: a leftover still stopping is waited for and the caller looks again; any other pid is not touched', async () => {
    const slow = await sleeper(400);   // stops its "shells" for 400 ms after SIGTERM
    const mine = await sleeper();
    writePrevious([await recordOf(slow)]);
    const reg = registry();
    await reg.record(mine, process.execPath);
    expect((await reg.reapPrevious()).stopped).toEqual([slow]);
    expect(alive(slow)).toBe(true);
    const started = Date.now();
    expect(await reg.reapLeftover(slow, 3_000)).toBe(true);
    expect(alive(slow)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(await reg.reapLeftover(slow, 3_000)).toBe(false);   // forgotten once gone
    expect(await reg.reapLeftover(mine, 3_000)).toBe(false);   // this run's own CLI
    expect(await reg.reapLeftover(process.pid, 3_000)).toBe(false);
    expect(alive(mine)).toBe(true);
  });

  it('reapLeftover: one that does not act on SIGTERM is waited for waitMs only, and never SIGKILLed', async () => {
    const stubborn = await sleeper('ignore');
    writePrevious([await recordOf(stubborn)]);
    const reg = registry();
    expect((await reg.reapPrevious()).stopped).toEqual([stubborn]);
    const kill = vi.spyOn(process, 'kill');
    try {
      const started = Date.now();
      expect(await reg.reapLeftover(stubborn, 300)).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(290);
      expect(alive(stubborn)).toBe(true);
      expect(kill.mock.calls.filter(([, sig]) => sig !== 0 && sig !== undefined)).toEqual([]);   // already signalled at startup: no second signal
    } finally {
      kill.mockRestore();
    }
  });

  it('reapLeftover: a leftover whose pid names another process by now is not signalled', async () => {
    const pid = await sleeper('ignore');
    const record = await recordOf(pid);
    writePrevious([record]);
    let handedOn = false;
    const reader: ProcessReader = {
      process: async (p) => {
        const info = await readProcess(p);
        return info && handedOn ? { ...info, startedAt: info.startedAt + 1_000 } : info;
      },
      args: readArgs,
    };
    const reg = registry({ reader });
    expect((await reg.reapPrevious()).stopped).toEqual([pid]);
    handedOn = true;
    const kill = vi.spyOn(process, 'kill');
    try {
      expect(await reg.reapLeftover(pid, 1_000)).toBe(false);
      expect(kill.mock.calls.filter(([, sig]) => sig === 'SIGTERM' || sig === 'SIGKILL')).toEqual([]);
    } finally {
      kill.mockRestore();
    }
    expect(alive(pid)).toBe(true);
  });

  it('when ps cannot tell, nothing is signalled', async () => {
    const pid = await sleeper();
    writePrevious([await recordOf(pid)]);
    const reg = registry({ reader: { process: async () => undefined, args: async () => undefined } });
    expect(await reg.reapPrevious()).toEqual({ stopped: [], spared: [] });
    expect(alive(pid)).toBe(true);
    expect(logs.join('\n')).toMatch(new RegExp(`could not tell whether pid ${pid}`));
    expect(readFile().processes).toEqual([]);
  });
});
