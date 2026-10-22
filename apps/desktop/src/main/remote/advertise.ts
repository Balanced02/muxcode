// Announcing this Mac on the local network (docs/REMOTE.md §2.2, §5.1 "The announcement"): the half of reconnecting that the Mac owns.
//
// While the listener is bound, and only then, the Mac registers one DNS-SD service, `_muxcode._tcp`, whose instance name carries an id
// derived from its static public key (`@protocol/discovery`). A phone that has lost the address in its QR — a new DHCP lease, another
// network, a restart that landed on another port — browses for that name instead of asking to be paired again. The announcement is a
// lookup and nothing more: anything on the network can announce any name, and the phone still runs Noise IK against the key it pinned,
// so a peer that is not this Mac fails the handshake before a payload byte is sent (§1.1). Nothing here is trusted, which is why it
// can be this plain.
//
// The registration is made by macOS's own `/usr/bin/dns-sd -R`, run as a child process, and not by a JavaScript mDNS library:
//
//   - **mDNSResponder already owns the multicast.** It follows the Mac's interfaces and addresses as they come and go — a new lease,
//     Wi-Fi to Ethernet, a VPN coming up — and re-announces on each, which is exactly the event this exists for. A library in Electron
//     main would have to notice every one of them and get each right; the system daemon already does.
//   - **It handles what a library would have to reimplement**: a name conflict (a second registration of the same name, say one
//     not yet torn down after a restart, is renamed `… (2)`, which the phone's matcher tolerates), the goodbye on exit that makes
//     the entry vanish at once rather than after its TTL, and the sleep proxy for a Mac that is asleep.
//   - **It adds no dependency** to ship, sign or audit, and a registration is one argv with no state to keep in step.
//   - **Electron main never sends multicast itself.** macOS's Local Network privacy is about who puts multicast on the wire; here
//     that is the system daemon, and the main process only starts and stops a child that asks it to.
//
// What that costs is a child that can die, and a child that can outlive MuxCode:
//
//   - A child that exits or errors while the Mac still wants to be found is started again, after 1 s, then 2 s, doubling to a
//     minute, and the wait starts over once a child has stayed up for a minute. Nothing is retried faster than that, so a Mac with no
//     `dns-sd` (or a broken mDNSResponder) costs one failed spawn a minute and one log line.
//   - If MuxCode crashes, its `dns-sd` keeps announcing a port nobody is listening on. The pid is kept in `<userData>/remote/advertise.pid`
//     (0600), and the next run stops that process first — but only when `ps` says it is still a `dns-sd -R MuxCode …` for this service
//     type, because a pid the system has handed to something else (including someone's own `dns-sd` in a terminal) must never be signalled.
//
// All of it is best-effort and none of it may throw: not finding the Mac by name is the failure the phone already handles (it falls
// back to the stored address and then to a fresh QR), whereas a throw here would take the listener down with it.
//
// Logging is `RemoteLogger`'s and nothing else (§5.5): a port and an error class. Never the id, the instance name or an address.

import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MDNS_INSTANCE_PREFIX, MDNS_SERVICE_TYPE, mdnsInstanceName } from '@protocol/discovery';
import { PROTOCOL_VERSION } from '@protocol/version';
import { buildChildEnv, CLI_ONLY_KEYS } from '../env/childEnv';
import { errorClass, type RemoteLogger } from './log';

/** macOS's own tool, by absolute path: nothing on `PATH` is ever resolved for it. */
export const DNS_SD = '/usr/bin/dns-sd';
/** Where the child's pid is kept, inside `<userData>/remote`. */
export const ADVERTISE_PID_FILE = 'advertise.pid';
/** The first wait before a dead child is started again, and the ceiling the doubling stops at. */
export const RESPAWN_MIN_MS = 1_000;
export const RESPAWN_MAX_MS = 60_000;
/** How long a child must stay up before the next failure starts the wait over from `RESPAWN_MIN_MS`. */
export const STABLE_MS = 60_000;

/** What the Mac announces: the live port, and the id its phones look for (`macDiscoveryId`). */
export interface AdvertiseTarget {
  port: number;
  id: string;
}

/** The announcement, as `RemoteService` sees it. Every method is safe to call at any time and none of them throws. */
export interface Advertiser {
  /** Announces the listener. The same port and id again is a no-op; a different one restarts the registration. */
  advertise(target: AdvertiseTarget): void;
  /** Takes the announcement down. Safe when nothing is announced. */
  withdraw(): void;
  /** Withdraws, and refuses to announce again. */
  dispose(): void;
  /**
   * Stops a `dns-sd` that a crash of an earlier run left announcing a port nobody listens on, if there is one, and announces
   * nothing. Called once at launch, whatever the master switch says (§5.1); safe to call again, and a later `advertise` waits for it.
   */
  sweep(): void;
}

/** The advertiser that does nothing: the default, so a fixture that builds a `RemoteService` never starts a process. */
export const noAdvertiser: Advertiser = {
  advertise: () => undefined,
  withdraw: () => undefined,
  dispose: () => undefined,
  sweep: () => undefined,
};

/** The argv `dns-sd` is started with: `-R <instance name> <type> <domain> <port> <TXT…>`. Pure. */
export function advertiseArgs(target: AdvertiseTarget): string[] {
  return ['-R', mdnsInstanceName(target.id), MDNS_SERVICE_TYPE, 'local', String(target.port), `v=${PROTOCOL_VERSION}`, `id=${target.id}`];
}

/** The part of a child process this file touches, so a test can stand one in. */
export type AdvertiserChild = Pick<ChildProcess, 'pid' | 'kill' | 'on' | 'unref'>;

export type AdvertiserSpawn = (command: string, args: string[], options: { env: Record<string, string>; stdio: 'ignore' }) => AdvertiserChild;

export interface AdvertiserTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface MdnsAdvertiserOptions {
  /** `<userData>/remote/advertise.pid`. */
  pidFile: string;
  log?: RemoteLogger;
  now?: () => number;
  /** Default: `node:child_process` `spawn`. */
  spawn?: AdvertiserSpawn;
  /** Default: `DNS_SD`. */
  command?: string;
  timers?: AdvertiserTimers;
  /** The environment the child's is built from (`buildChildEnv`, which drops every `CLAUDE*` and `ANTHROPIC_*`). Default: `process.env`. */
  baseEnv?: () => Record<string, string | undefined>;
  /** The child's `HOME`, as `buildChildEnv` takes it. Default: its own. */
  home?: string;
  /**
   * A running process's full command line (`ps -ww -o args= -p <pid>`), or undefined when it is not running or `ps` could not say.
   * Only ever used to confirm that a pid from the pid file is still our `dns-sd`.
   */
  readArgs?(pid: number): Promise<string | undefined>;
  /** Default: `process.kill`. */
  kill?(pid: number, signal: NodeJS.Signals): void;
}

const realTimers: AdvertiserTimers = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    // Neither the respawn wait nor the stability check is a reason to keep the process alive.
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const PS_TIMEOUT_MS = 3_000;

/** `ps -ww -o args= -p <pid>`, trimmed; undefined for a pid that is gone and for a `ps` that failed — neither is a reason to signal. */
function psArgs(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    // The C locale and nothing else: no part of MuxCode's environment goes to `ps` (as cliRegistry.ts does it).
    execFile('/bin/ps', ['-ww', '-o', 'args=', '-p', String(pid)], { env: { LC_ALL: 'C' }, timeout: PS_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8' }, (err, stdout) => {
      const out = !err && typeof stdout === 'string' ? stdout.trim() : '';
      resolve(out === '' ? undefined : out);
    });
  });
}

/** A pid worth signalling: a real process that is neither init nor this one. */
function usablePid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid;
}

/** The announcement through `dns-sd -R`, kept up for as long as it is wanted. */
export class MdnsAdvertiser implements Advertiser {
  private readonly pidFile: string;
  private readonly log: RemoteLogger;
  private readonly now: () => number;
  private readonly spawn: AdvertiserSpawn;
  private readonly command: string;
  private readonly timers: AdvertiserTimers;
  private readonly baseEnv: () => Record<string, string | undefined>;
  private readonly home: string | undefined;
  private readonly readArgs: (pid: number) => Promise<string | undefined>;
  private readonly kill: (pid: number, signal: NodeJS.Signals) => void;

  /** What is wanted right now. Undefined means nothing is, whatever state the child is in. */
  private want: AdvertiseTarget | undefined;
  /** The `dns-sd` child that is meant to be running. A child that has been replaced or withdrawn is no longer this one. */
  private child: AdvertiserChild | undefined;
  private respawnTimer: unknown;
  private stableTimer: unknown;
  private backoffMs = RESPAWN_MIN_MS;
  /** Bumped by every start and stop, so a start that was waiting on the sweep can tell it was overtaken. */
  private generation = 0;
  private swept = false;
  private sweeping: Promise<void> | undefined;
  private wrotePid = false;
  private disposed = false;

  constructor(o: MdnsAdvertiserOptions) {
    this.pidFile = o.pidFile;
    this.log = o.log ?? (() => undefined);
    this.now = o.now ?? Date.now;
    this.spawn = o.spawn ?? ((command, args, options) => nodeSpawn(command, args, options));
    this.command = o.command ?? DNS_SD;
    this.timers = o.timers ?? realTimers;
    this.baseEnv = o.baseEnv ?? (() => process.env);
    this.home = o.home;
    this.readArgs = o.readArgs ?? psArgs;
    this.kill = o.kill ?? ((pid, signal) => void process.kill(pid, signal));
  }

  advertise(target: AdvertiseTarget): void {
    if (this.disposed) return;
    try {
      const { want } = this;
      if (want && want.port === target.port && want.id === target.id) return;
      if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65_535) {
        this.log({ at: this.now(), event: 'advertise-failed', error: 'InvalidPort' });
        return;
      }
      this.stop();
      this.want = { port: target.port, id: target.id };
      this.backoffMs = RESPAWN_MIN_MS;
      this.begin();
    } catch (e) {
      this.log({ at: this.now(), event: 'advertise-failed', error: errorClass(e) });
    }
  }

  withdraw(): void {
    try {
      this.stop();
      // A run that never announced anything still owes the last run's orphan its SIGTERM: the owner who has remote access off
      // would otherwise keep a stale announcement on their network for as long as it stays off.
      this.sweepOnce();
    } catch (e) {
      this.log({ at: this.now(), event: 'advertise-failed', error: errorClass(e) });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.withdraw();
  }

  sweep(): void {
    try {
      void this.sweepOnce();
    } catch (e) {
      this.log({ at: this.now(), event: 'advertise-failed', error: errorClass(e) });
    }
  }

  // -------------------------------------------------------------------------------------------------------------------------
  // Starting and stopping the child
  // -------------------------------------------------------------------------------------------------------------------------

  /**
   * Starts the child, after the previous run's orphan has been dealt with. The first call of a run waits for that only when there
   * is something to wait for (a pid file naming a process), so the ordinary start is synchronous.
   */
  private begin(): void {
    const generation = ++this.generation;
    const sweeping = this.sweepOnce();
    if (!sweeping) {
      this.launch();
      return;
    }
    void sweeping.then(() => {
      if (this.generation === generation) this.launch();
    });
  }

  private launch(): void {
    const want = this.want;
    if (!want || this.child) return;
    let child: AdvertiserChild;
    try {
      child = this.spawn(this.command, advertiseArgs(want), { env: this.childEnv(), stdio: 'ignore' });
    } catch (e) {
      this.log({ at: this.now(), event: 'advertise-failed', port: want.port, error: errorClass(e) });
      this.scheduleRespawn();
      return;
    }
    this.child = child;
    child.unref?.();
    this.writePidFile(child.pid);
    this.log({ at: this.now(), event: 'advertise', port: want.port });
    this.stableTimer = this.timers.setTimeout(() => {
      this.stableTimer = undefined;
      this.backoffMs = RESPAWN_MIN_MS;
    }, STABLE_MS);

    let over = false;
    const ended = (error: string): void => {
      // An `error` and an `exit` can both arrive for one child, and a child that was withdrawn or replaced on purpose is not a failure.
      if (over) return;
      over = true;
      if (this.child !== child) return;
      this.child = undefined;
      if (this.stableTimer !== undefined) this.timers.clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
      this.removePidFile();
      this.log({ at: this.now(), event: 'advertise-failed', port: want.port, error });
      this.scheduleRespawn();
    };
    child.on('exit', () => ended('Exited'));
    // Always listened for, even after the child is let go: an `error` nobody listens to is thrown.
    child.on('error', (e: unknown) => ended(errorClass(e)));
  }

  private scheduleRespawn(): void {
    if (!this.want || this.respawnTimer !== undefined) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, RESPAWN_MAX_MS);
    this.respawnTimer = this.timers.setTimeout(() => {
      this.respawnTimer = undefined;
      this.launch();
    }, wait);
  }

  /** Stops announcing: SIGTERM to the child (so `dns-sd` sends its goodbye), no respawn, no pid file. Safe at any time. */
  private stop(): void {
    this.generation += 1;
    if (this.respawnTimer !== undefined) this.timers.clearTimeout(this.respawnTimer);
    this.respawnTimer = undefined;
    if (this.stableTimer !== undefined) this.timers.clearTimeout(this.stableTimer);
    this.stableTimer = undefined;
    const child = this.child;
    this.child = undefined;
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    // Only the file this run wrote: a pid file that is still the last run's belongs to the sweep, which has not read it yet.
    if (this.wrotePid) this.removePidFile();
    const was = this.want;
    this.want = undefined;
    if (was) this.log({ at: this.now(), event: 'advertise-stopped', port: was.port });
  }

  /** The child's environment: `buildChildEnv`'s (no inherited `CLAUDE*` or `ANTHROPIC_*`), without the keys it adds for the CLI. */
  private childEnv(): Record<string, string> {
    const env = buildChildEnv(this.baseEnv(), { configDir: null }, this.home !== undefined ? { home: this.home } : undefined);
    // `dns-sd` is not a claude process (GitService.env does the same): the SDK markers would mean nothing to it.
    for (const key of CLI_ONLY_KEYS) delete env[key];
    return env;
  }

  // -------------------------------------------------------------------------------------------------------------------------
  // The pid file, and the previous run's orphan
  // -------------------------------------------------------------------------------------------------------------------------

  /**
   * Looks at the previous run's pid file once per run. Undefined when there is nothing to do (the usual case, and then it is all
   * synchronous); otherwise a promise that settles when the orphan has been asked to stop and the file is gone.
   */
  private sweepOnce(): Promise<void> | undefined {
    if (this.swept) return this.sweeping;
    this.swept = true;
    let pid: number;
    try {
      const text = readFileSync(this.pidFile, 'utf8').trim();
      // Digits and nothing else: `parseInt` would read the 2 of "2.5" and the 31 of "31 garbage" as a pid.
      pid = /^\d{1,10}$/.test(text) ? Number(text) : Number.NaN;
    } catch {
      return undefined;
    }
    if (!usablePid(pid)) {
      this.removePidFile();
      return undefined;
    }
    const sweeping = (async () => {
      try {
        const args = await this.readArgs(pid);
        if (args !== undefined && this.isOurRegistration(args)) this.kill(pid, 'SIGTERM');
      } catch {
        /* a pid that is already gone, or one this user may not signal: nothing to stop */
      }
      this.removePidFile();
    })();
    this.sweeping = sweeping;
    void sweeping.then(() => {
      if (this.sweeping === sweeping) this.sweeping = undefined;
    });
    return sweeping;
  }

  /** Whether a command line is one of this app's registrations — `<dns-sd> -R MuxCode … _muxcode._tcp …` — and nothing else. */
  private isOurRegistration(args: string): boolean {
    return args.startsWith(`${this.command} -R ${MDNS_INSTANCE_PREFIX} `) && args.includes(` ${MDNS_SERVICE_TYPE} `);
  }

  private writePidFile(pid: number | undefined): void {
    if (pid === undefined) return;
    try {
      mkdirSync(path.dirname(this.pidFile), { recursive: true, mode: 0o700 });
      writeFileSync(this.pidFile, `${pid}\n`, { mode: 0o600 });
      // `mode` only applies when the file is created; a leftover one may have looser bits.
      chmodSync(this.pidFile, 0o600);
      this.wrotePid = true;
    } catch {
      /* without the file a crash leaves an orphan for the owner's next restart of the Mac to clear, which is the lesser evil */
    }
  }

  private removePidFile(): void {
    try {
      unlinkSync(this.pidFile);
    } catch {
      /* already gone */
    }
    this.wrotePid = false;
  }
}

export interface CreateAdvertiserOptions extends MdnsAdvertiserOptions {
  /** Where `MUXCODE_MDNS` is read from. Default: `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * The advertiser the app uses. `MUXCODE_MDNS=off` turns it into `noAdvertiser`, which is what the E2E harness and the test setup set so
 * that no run of the suite ever announces anything on the network it runs on (REMOTE.md §5.1).
 */
export function createMdnsAdvertiser(o: CreateAdvertiserOptions): Advertiser {
  const { env, ...options } = o;
  return (env ?? process.env).MUXCODE_MDNS === 'off' ? noAdvertiser : new MdnsAdvertiser(options);
}
