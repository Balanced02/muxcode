// The DNS-SD announcement (docs/REMOTE.md §2.2, §5.1 "The announcement"): the argv `dns-sd` is started with, that it is started once and
// restarted only when the port or the id moves, that a child which dies while it is wanted comes back on a doubling wait, that it goes
// when it is withdrawn, and that a child orphaned by a crash is stopped by the next run — and nothing else is ever signalled.
//
// No process is started and no real timer is waited on: `spawn`, the timers, `ps` and `kill` are all stood in for. The pid file is real,
// in a temp directory. Placeholder data only (Harbor/Tempo, /Users/alex).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { macDiscoveryId } from '@protocol/discovery';
import { PROTOCOL_VERSION } from '@protocol/version';
import {
  ADVERTISE_PID_FILE, DNS_SD, MdnsAdvertiser, RESPAWN_MAX_MS, RESPAWN_MIN_MS, STABLE_MS, advertiseArgs, createMdnsAdvertiser,
  noAdvertiser, type AdvertiserChild, type AdvertiserSpawn, type MdnsAdvertiserOptions,
} from '../../../../src/main/remote/advertise';
import type { RemoteLogLine } from '../../../../src/main/remote/log';

const ID = macDiscoveryId(new Uint8Array(32).fill(1));
const OTHER_ID = macDiscoveryId(new Uint8Array(32).fill(2));

class FakeChild extends EventEmitter {
  readonly signals: string[] = [];
  constructor(readonly pid: number | undefined) {
    super();
  }
  kill(signal?: string): boolean {
    this.signals.push(signal ?? 'SIGTERM');
    return true;
  }
  unref(): void {}
  /** The child dies on its own. */
  die(code = 1): void {
    this.emit('exit', code, null);
  }
}

interface Spawned {
  command: string;
  args: string[];
  env: Record<string, string>;
  stdio: string;
  child: FakeChild;
}

/** Timers that only move when the test says so, and that fire in order, including ones set while firing. */
function fakeTimers() {
  let clock = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout(fn: () => void, ms: number): unknown {
        const id = (seq += 1);
        pending.set(id, { at: clock + ms, fn });
        return id;
      },
      clearTimeout(handle: unknown): void {
        pending.delete(handle as number);
      },
    },
    /** The waits currently scheduled, soonest first, as time from now. */
    waits: () => [...pending.values()].map((p) => p.at - clock).sort((a, b) => a - b),
    advance(ms: number): void {
      const end = clock + ms;
      for (;;) {
        const next = [...pending.entries()].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        pending.delete(next[0]);
        clock = next[1].at;
        next[1].fn();
      }
      clock = end;
    },
  };
}

let dir: string;
let pidFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-remote-advertise-'));
  // The directory under it does not exist yet: the advertiser makes it, 0700, if `ensureSecretDir` has not.
  pidFile = path.join(dir, 'remote', ADVERTISE_PID_FILE);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function rig(o: Partial<MdnsAdvertiserOptions> & { spawnThrows?: () => Error | undefined } = {}) {
  const spawned: Spawned[] = [];
  const log: RemoteLogLine[] = [];
  const killed: [number, string][] = [];
  const clock = fakeTimers();
  let pid = 4000;
  const spawn: AdvertiserSpawn = (command, args, options) => {
    const failure = o.spawnThrows?.();
    if (failure) throw failure;
    const child = new FakeChild((pid += 1));
    spawned.push({ command, args, env: options.env, stdio: options.stdio, child });
    return child as unknown as AdvertiserChild;
  };
  const { spawnThrows: _unused, ...options } = o;
  const advertiser = new MdnsAdvertiser({
    pidFile, spawn, timers: clock.timers, log: (line) => log.push(line), now: () => 1_700_000_000_000,
    kill: (p, signal) => void killed.push([p, signal]),
    baseEnv: () => ({ PATH: '/usr/local/bin:/usr/bin', HOME: '/Users/alex' }),
    readArgs: async () => undefined,
    ...options,
  });
  return { advertiser, spawned, log, killed, clock };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('what is started', () => {
  it('runs /usr/bin/dns-sd -R with the instance name, the service type, the port and a v and id TXT record', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });

    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe('/usr/bin/dns-sd');
    expect(spawned[0]!.command).toBe(DNS_SD);
    expect(spawned[0]!.args).toEqual(['-R', `MuxCode ${ID}`, '_muxcode._tcp', 'local', '7845', `v=${PROTOCOL_VERSION}`, `id=${ID}`]);
    expect(spawned[0]!.args).toEqual(advertiseArgs({ port: 7845, id: ID }));
    // The instance name is ONE argument, spaces and all: no shell is involved.
    expect(spawned[0]!.args[1]).toBe(`MuxCode ${ID}`);
    expect(spawned[0]!.stdio).toBe('ignore');
  });

  it('uses the command it is given', () => {
    const { advertiser, spawned } = rig({ command: '/opt/fake/dns-sd' });
    advertiser.advertise({ port: 7845, id: ID });
    expect(spawned[0]!.command).toBe('/opt/fake/dns-sd');
  });

  it('builds the child environment with buildChildEnv: no CLAUDE*, no ANTHROPIC_*, none of the markers it adds for the CLI', () => {
    const { advertiser, spawned } = rig({
      baseEnv: () => ({
        PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/alex', LANG: 'en_US.UTF-8',
        CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'sk-test',
        ANTHROPIC_BASE_URL: 'https://example.invalid', AI_AGENT: 'x', NODE_OPTIONS: '--inspect', DEBUG: '*',
      }),
    });
    advertiser.advertise({ port: 7845, id: ID });

    const env = spawned[0]!.env;
    expect(Object.keys(env).filter((k) => /^(CLAUDE|ANTHROPIC_)/.test(k))).toEqual([]);
    for (const key of ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CLAUDE_AGENT_SDK_CLIENT_APP']) expect(env).not.toHaveProperty(key);
    expect(env.HOME).toBe('/Users/alex');
    expect(env.LANG).toBe('en_US.UTF-8');
    expect(env.PATH!.startsWith('/usr/bin')).toBe(true);
  });
});

describe('announcing again', () => {
  it('does nothing for the same port and id', () => {
    const { advertiser, spawned, log } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.advertise({ port: 7845, id: ID });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.child.signals).toEqual([]);
    expect(log.map((l) => l.event)).toEqual(['advertise']);
  });

  it('restarts the registration for a different port, stopping the old child first', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.advertise({ port: 51234, id: ID });

    expect(spawned).toHaveLength(2);
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(spawned[1]!.args[4]).toBe('51234');
    expect(spawned[1]!.child.signals).toEqual([]);
    // The old child dying after it was told to is not a failure and does not bring a third one.
    spawned[0]!.child.die(0);
    expect(spawned).toHaveLength(2);
  });

  it('restarts it for a different id', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.advertise({ port: 7845, id: OTHER_ID });
    expect(spawned).toHaveLength(2);
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(spawned[1]!.args).toEqual(advertiseArgs({ port: 7845, id: OTHER_ID }));
  });

  it('refuses a port that cannot be one, and says so', () => {
    const { advertiser, spawned, log } = rig();
    advertiser.advertise({ port: 0, id: ID });
    advertiser.advertise({ port: 70_000, id: ID });
    advertiser.advertise({ port: 7845.5, id: ID });
    expect(spawned).toHaveLength(0);
    expect(log.map((l) => [l.event, l.error])).toEqual([['advertise-failed', 'InvalidPort'], ['advertise-failed', 'InvalidPort'], ['advertise-failed', 'InvalidPort']]);
  });
});

describe('a child that dies while it is wanted', () => {
  it('is started again after 1 s, then 2 s, doubling to a minute', () => {
    const { advertiser, spawned, clock } = rig();
    advertiser.advertise({ port: 7845, id: ID });

    const waited: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      spawned.at(-1)!.child.die();
      const [wait] = clock.waits();
      waited.push(wait!);
      // Not a moment before its time.
      const before = spawned.length;
      clock.advance(wait! - 1);
      expect(spawned).toHaveLength(before);
      clock.advance(1);
      expect(spawned).toHaveLength(before + 1);
    }
    expect(waited).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(RESPAWN_MIN_MS).toBe(1_000);
    expect(RESPAWN_MAX_MS).toBe(60_000);
    // The same registration each time.
    expect(new Set(spawned.map((s) => s.args.join(' '))).size).toBe(1);
  });

  it('starts the wait over once a child has stayed up for a minute', () => {
    const { advertiser, spawned, clock } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned.at(-1)!.child.die();
    clock.advance(1_000);
    spawned.at(-1)!.child.die();
    clock.advance(2_000);
    expect(spawned).toHaveLength(3);

    // This one lives a minute; the next failure is a first failure again.
    clock.advance(STABLE_MS);
    spawned.at(-1)!.child.die();
    expect(clock.waits()).toEqual([1_000]);
    clock.advance(1_000);
    expect(spawned).toHaveLength(4);
  });

  it('is started again after an error event too, once, even when exit follows it', () => {
    const { advertiser, spawned, clock, log } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    const child = spawned[0]!.child;
    child.emit('error', Object.assign(new Error('spawn /usr/bin/dns-sd ENOENT'), { code: 'ENOENT' }));
    child.die();
    clock.advance(1_000);
    expect(spawned).toHaveLength(2);
    expect(log.filter((l) => l.event === 'advertise-failed')).toHaveLength(1);
  });

  it('is started again when spawn itself throws', () => {
    let failing = true;
    const { advertiser, spawned, clock, log } = rig({ spawnThrows: () => (failing ? new Error('EAGAIN') : undefined) });
    advertiser.advertise({ port: 7845, id: ID });
    expect(spawned).toHaveLength(0);
    expect(log.map((l) => l.event)).toEqual(['advertise-failed']);

    failing = false;
    clock.advance(1_000);
    expect(spawned).toHaveLength(1);
  });

  it('is not started again after the announcement is withdrawn, however long the wait was', () => {
    const { advertiser, spawned, clock } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned[0]!.child.die();
    expect(clock.waits()).toEqual([1_000]);

    advertiser.withdraw();
    expect(clock.waits()).toEqual([]);
    clock.advance(10 * 60_000);
    expect(spawned).toHaveLength(1);
  });
});

describe('withdrawing', () => {
  it('sends SIGTERM to the child, removes the pid file, and does not bring it back', () => {
    const { advertiser, spawned, clock, log } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    expect(fs.existsSync(pidFile)).toBe(true);

    advertiser.withdraw();
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(fs.existsSync(pidFile)).toBe(false);

    // dns-sd answers SIGTERM by exiting; that exit is the end of it and is not a failure.
    spawned[0]!.child.die(0);
    clock.advance(10 * 60_000);
    expect(spawned).toHaveLength(1);
    expect(log.map((l) => l.event)).toEqual(['advertise', 'advertise-stopped']);
  });

  it('is safe when nothing is announced, and twice', () => {
    const { advertiser, spawned, log } = rig();
    advertiser.withdraw();
    advertiser.withdraw();
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.withdraw();
    advertiser.withdraw();
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(log.map((l) => l.event)).toEqual(['advertise', 'advertise-stopped']);
  });

  it('announces again afterwards, from a fresh wait', () => {
    const { advertiser, spawned, clock } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned[0]!.child.die();
    clock.advance(1_000);
    spawned[1]!.child.die();                   // the wait is now 2 s
    advertiser.withdraw();

    advertiser.advertise({ port: 7845, id: ID });
    expect(spawned).toHaveLength(3);
    spawned[2]!.child.die();
    expect(clock.waits()).toEqual([1_000]);
  });

  it('dispose stops the child and refuses to announce again', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.dispose();
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(fs.existsSync(pidFile)).toBe(false);

    advertiser.advertise({ port: 7845, id: ID });
    expect(spawned).toHaveLength(1);
  });

  it('survives a child that cannot be signalled', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned[0]!.child.kill = () => {
      throw new Error('ESRCH');
    };
    expect(() => advertiser.withdraw()).not.toThrow();
  });
});

describe('the pid file', () => {
  it('names the child, 0600, in a directory it makes 0700 if there is none', () => {
    const { advertiser, spawned } = rig();
    advertiser.advertise({ port: 7845, id: ID });

    expect(fs.readFileSync(pidFile, 'utf8').trim()).toBe(String(spawned[0]!.child.pid));
    expect(fs.statSync(pidFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(pidFile)).mode & 0o777).toBe(0o700);
  });

  it('is rewritten for each child, and gone while none is running', () => {
    const { advertiser, spawned, clock } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned[0]!.child.die();
    expect(fs.existsSync(pidFile)).toBe(false);

    clock.advance(1_000);
    expect(fs.readFileSync(pidFile, 'utf8').trim()).toBe(String(spawned[1]!.child.pid));
  });

  it('stays at 0600 over a looser leftover', () => {
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, 'x', { mode: 0o644 });
    const { advertiser } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    expect(fs.statSync(pidFile).mode & 0o777).toBe(0o600);
  });
});

describe('a child the last run left behind', () => {
  /** What `ps` shows for one of this app's registrations, whichever pid it has. */
  const ours = (_pid: number) => `${DNS_SD} -R MuxCode ${ID} _muxcode._tcp local 7845 v=1 id=${ID}`;

  function leave(pid: number | string): void {
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, `${pid}\n`);
  }

  it('is sent SIGTERM before the first announcement, which waits for it', async () => {
    leave(31337);
    const asked: number[] = [];
    const { advertiser, spawned, killed } = rig({
      readArgs: async (pid) => {
        asked.push(pid);
        return ours(pid);
      },
    });
    advertiser.advertise({ port: 7845, id: ID });
    // The check is asynchronous, and the new child is not started over the old one.
    expect(spawned).toHaveLength(0);
    await flush();

    expect(asked).toEqual([31337]);
    expect(killed).toEqual([[31337, 'SIGTERM']]);
    expect(spawned).toHaveLength(1);
    // The file now names the new child, not the old one.
    expect(fs.readFileSync(pidFile, 'utf8').trim()).toBe(String(spawned[0]!.child.pid));
  });

  it('is looked for once per run, not at every announcement', async () => {
    leave(31337);
    const asked: number[] = [];
    const { advertiser, spawned } = rig({ readArgs: async (pid) => (asked.push(pid), ours(pid)) });
    advertiser.advertise({ port: 7845, id: ID });
    await flush();
    advertiser.advertise({ port: 51234, id: ID });
    advertiser.withdraw();
    advertiser.advertise({ port: 51234, id: ID });
    await flush();
    expect(asked).toEqual([31337]);
    expect(spawned).toHaveLength(3);
  });

  it('is found by a run that never announces anything, when it withdraws', async () => {
    leave(31337);
    const { advertiser, killed } = rig({ readArgs: async (pid) => ours(pid) });
    advertiser.withdraw();
    await flush();
    expect(killed).toEqual([[31337, 'SIGTERM']]);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it('is found by the sweep at launch alone, which announces nothing, and is swept once however often it is asked', async () => {
    leave(31337);
    const { advertiser, spawned, killed } = rig({ readArgs: async (pid) => ours(pid) });
    advertiser.sweep();
    advertiser.sweep();
    await flush();
    expect(killed).toEqual([[31337, 'SIGTERM']]);
    expect(fs.existsSync(pidFile)).toBe(false);
    expect(spawned).toEqual([]);
  });

  it('is not sent anything when the pid now belongs to another process', async () => {
    for (const args of [
      '/usr/bin/vim notes.txt',
      '/Applications/Harbor.app/Contents/MacOS/Harbor',
      // Someone's own dns-sd in a terminal: the right program, not our registration.
      `${DNS_SD} -B _muxcode._tcp local`,
      `${DNS_SD} -R Tempo _http._tcp local 8080`,
      // The right words in the wrong program.
      `/usr/bin/grep -R MuxCode ${ID} _muxcode._tcp local`,
      undefined,
    ]) {
      leave(31337);
      const { advertiser, spawned, killed } = rig({ readArgs: async () => args });
      advertiser.advertise({ port: 7845, id: ID });
      await flush();
      expect(killed, String(args)).toEqual([]);
      // Whatever it was, the announcement still goes ahead.
      expect(spawned).toHaveLength(1);
    }
  });

  it('is never sent anything for a pid that cannot be one', async () => {
    for (const content of ['not a pid', '', '0', '1', '-5', '2.5', String(process.pid)]) {
      leave(content);
      const asked: number[] = [];
      const { advertiser, spawned, killed } = rig({ readArgs: async (pid) => (asked.push(pid), ours(pid)) });
      advertiser.advertise({ port: 7845, id: ID });
      await flush();
      expect(killed, content).toEqual([]);
      expect(asked, content).toEqual([]);
      expect(spawned).toHaveLength(1);
    }
  });

  it('does not stop the announcement when ps or kill fails', async () => {
    leave(31337);
    const { advertiser, spawned, log } = rig({
      readArgs: async (pid) => ours(pid),
      kill: () => {
        throw new Error('ESRCH');
      },
    });
    advertiser.advertise({ port: 7845, id: ID });
    await flush();
    expect(spawned).toHaveLength(1);
    expect(log.map((l) => l.event)).toEqual(['advertise']);

    leave(31338);
    const rejecting = rig({ readArgs: () => Promise.reject(new Error('ps is not here')) });
    rejecting.advertiser.advertise({ port: 7845, id: ID });
    await flush();
    expect(rejecting.spawned).toHaveLength(1);
  });

  it('is not started over when the announcement is withdrawn while the old child is still being looked at', async () => {
    leave(31337);
    const { advertiser, spawned } = rig({ readArgs: async (pid) => ours(pid) });
    advertiser.advertise({ port: 7845, id: ID });
    advertiser.withdraw();
    await flush();
    expect(spawned).toHaveLength(0);
  });
});

describe('what it writes to the log', () => {
  it('is a port and an error class, and never the id, the instance name or an address', () => {
    const { advertiser, spawned, log } = rig();
    advertiser.advertise({ port: 7845, id: ID });
    spawned[0]!.child.die();
    advertiser.withdraw();

    expect(log.map((l) => l.event)).toEqual(['advertise', 'advertise-failed', 'advertise-stopped']);
    expect(log[0]).toEqual({ at: 1_700_000_000_000, event: 'advertise', port: 7845 });
    expect(log[1]).toEqual({ at: 1_700_000_000_000, event: 'advertise-failed', port: 7845, error: 'Exited' });
    for (const line of log) expect(Object.keys(line).every((k) => ['at', 'event', 'port', 'error'].includes(k))).toBe(true);
    const text = JSON.stringify(log);
    expect(text).not.toContain(ID);
    expect(text).not.toContain('MuxCode');
    expect(text).not.toContain('_muxcode');
  });
});

describe('the switch', () => {
  it('MUXCODE_MDNS=off gives the advertiser that does nothing at all', () => {
    const { spawn, spawned } = (() => {
      const list: Spawned[] = [];
      const fn: AdvertiserSpawn = (command, args, options) => {
        const child = new FakeChild(1);
        list.push({ command, args, env: options.env, stdio: options.stdio, child });
        return child as unknown as AdvertiserChild;
      };
      return { spawn: fn, spawned: list };
    })();
    const off = createMdnsAdvertiser({ pidFile, spawn, env: { MUXCODE_MDNS: 'off' } });
    expect(off).toBe(noAdvertiser);
    off.advertise({ port: 7845, id: ID });
    off.withdraw();
    off.dispose();
    expect(spawned).toHaveLength(0);
    expect(fs.existsSync(pidFile)).toBe(false);

    // Anything but "off" leaves it on.
    expect(createMdnsAdvertiser({ pidFile, spawn, env: {} })).toBeInstanceOf(MdnsAdvertiser);
    expect(createMdnsAdvertiser({ pidFile, spawn, env: { MUXCODE_MDNS: '1' } })).toBeInstanceOf(MdnsAdvertiser);
  });

  it('is off for every test file, by the test setup, so no suite announces anything on the network it runs on', () => {
    expect(process.env.MUXCODE_MDNS).toBe('off');
    expect(createMdnsAdvertiser({ pidFile })).toBe(noAdvertiser);
  });
});
