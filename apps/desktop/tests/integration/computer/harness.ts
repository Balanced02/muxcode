// Shared set-up for the computer helper integration tests (docs/ARCHITECTURE.md §5.21): the fake helper on a short socket path in the
// OS temp dir, a world file the fake re-reads on every request, and its JSONL log. Nothing here touches a real profile or the real
// helper's socket.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { helperChildEnv } from '../../../src/main/computer/helperEnv';
import { HelperClient, type HelperClientOptions, type HelperTarget, type HelperTiming } from '../../../src/main/computer/HelperClient';

export const FAKE_HELPER = path.resolve(__dirname, '../../fixtures/fake-computer-helper.mjs');

/** Fast enough for tests, slow enough not to flake: pings are off unless a test turns them on. */
export const FAST: Partial<HelperTiming> = {
  connectBudgetMs: 4_000,
  connectRetryMs: 25,
  pingEveryMs: 3_600_000,
  pingTimeoutMs: 150,
  killGraceMs: 500,
  backoffMs: [20, 40, 80],
  maxFailures: 3,
  failureWindowMs: 60_000,
  quitWaitMs: 1_000,
};

export interface LogLine {
  t: number; pid: number; m?: string; p?: Record<string, unknown>; event?: string; leakedKeys?: string[]; code?: number;
  // Phase C: an input action the fake would have posted ({event: 'posted'})
  at?: { x: number; y: number }; from?: { x: number; y: number }; to?: { x: number; y: number }; button?: string; count?: number;
  mods?: string[]; dx?: number; dy?: number; expect?: Record<string, unknown>;
  /** Part of it went before the helper refused the rest (a double click's first click, a drag taken back). */
  partial?: boolean;
  // Phase C, menus: a menu choice the fake would have pressed ({event: 'pressed'})
  path?: string[];
}

export interface FakeWorld {
  build?: 'dev' | 'release'; helperVersion?: string; protocol?: number; responsibleSelf?: boolean | null; standalone?: boolean; features?: string[];
  tcc?: { screenRecording?: string; accessibility?: string }; fuses?: string; peerRefusals?: number;
  crashOn?: string; hang?: string | string[]; delay?: Record<string, number>; lateAnswer?: Record<string, number>; oversizeOn?: string;
  events?: { ev: string; d?: Record<string, unknown> }[];
  emitOn?: Record<string, { ev: string; d?: Record<string, unknown> }[]>;
  refuse?: boolean; idleExitMs?: number; exitDelayMs?: number;
  // Phase B (view only)
  displays?: { id: number; frame: Rect; visibleFrame: Rect; scale: number; main: boolean }[];
  apps?: { bundleId: string; name: string; teamId: string | null; pid: number; category?: string | null; signed?: boolean; platform?: boolean;
    cdhash?: string; active?: boolean; hidden?: boolean; running?: boolean; regular?: boolean; enclosing?: (string | null)[] }[];
  installed?: { bundleId: string; name: string; teamId: string | null; category?: string | null; signed?: boolean; platform?: boolean;
    cdhash?: string; regular?: boolean; enclosing?: (string | null)[] }[];
  windows?: { id: number; bundleId: string; pid?: number; frame: Rect; displayId?: number; title?: string; onScreen?: boolean; layer?: number }[];
  policy?: { never: { exact: Record<string, string>; prefix: [string, string][] } };
  keyWatch?: boolean; overlaySharing?: 0 | 1;
  /** An older helper that fits a screenshot's edge only, ignoring `maxTokens` (the review's finding 6). */
  ignoreMaxTokens?: boolean;
  emitNow?: { id: string; ev: string; d?: Record<string, unknown> }[];
  secureInput?: boolean;
  // Phase C (click)
  untrusted?: boolean; covered?: true | { bundleId: string; name?: string; pid?: number }; stale?: boolean;
  /** The helper's own 'changing' and 'slow' (Targeting.pointsRefusal), with what is at the point after its second look. */
  changesWhileChecked?: { change: 'changing' | 'slow'; hit?: 'none' | { bundleId: string; name?: string; pid?: number } };
  owner?: { active: boolean; mouseIdleMs?: number; keyIdleMs?: number; front?: { bundleId: string; name: string } | null };
  ownerButton?: boolean; ownerActiveAtPost?: boolean; changesMidAction?: boolean | { bundleId: string; name?: string; pid?: number; overStart?: boolean }; stopLetsGoOver?: { bundleId: string; name?: string; pid?: number }; patchChanges?: boolean; patchChangesAt?: { x: number; y: number }[]; elementLabels?: Record<string, string>; expectRejected?: boolean;
  /** The fifth review: a drag a `stop` cuts short during its drop's look in Finder, which found an empty spot of its own view: let go there. */
  stopLetsGoAtDrop?: boolean;
  finderItemsAt?: Record<string, 'app' | 'program' | 'never' | 'unreadable'>;
  /** The final review: in Finder, the item at that point changes once the action began (FinderRules.lookAgain); 'other': allowed but not the same. */
  finderChangesAt?: Record<string, 'app' | 'program' | 'never' | 'unreadable' | 'other' | 'moving'>;
  /** The final review's re-check: in Finder, another item under a drag's start when it is let go there (InputRun.letGo). */
  finderStartChangesAt?: Record<string, 'app' | 'program' | 'never' | 'unreadable' | 'other'>;
  /** The fourth to sixth reviews: in Finder, the window's own chrome at that point (FinderRead.chrome; 'title' its title). */
  finderChromeAt?: Record<string, 'chrome' | 'title'>;
  /** The sixth review: what a drag from chrome other than the title pressed didn't follow the pointer (FinderLookAgain.unmoved). */
  finderChromeUnmoved?: boolean;
  /** The re-check's review: in any app, the control that tracks the mouse at that point (ControlRules); a drag starting there is `control`. */
  controlsAt?: Record<string, string>;
  focused?: { pid?: number | null; bundleId?: string | null; role?: string; subrole?: string; secure?: boolean }; postEvents?: string;
  /** TF 5.17, 2026-09-29: posting and the owner tap as this fake process read them at its launch, `status.relaunch`, and `tcc` events. */
  grantsAtLaunch?: boolean; tccWatch?: boolean;
  /** With grantsAtLaunch: a faulty helper whose status and tcc events say `relaunch: true` whatever it read. */
  relaunch?: boolean;
  // Phase C, menus
  menus?: Record<string, FakeMenu[]>;
  menuItemsAt?: Record<string, { chain: string[]; menuBar?: boolean; menuBarIndex?: number; reachedTop?: boolean } | null>; menuHang?: boolean;
  /** The review's finding 15: what a point of a browser's window is (PageRules), "x,y" of its global point. */
  pagesAt?: Record<string, 'extension' | 'passwords' | 'manager' | 'unreadable'>;
}
export interface FakeMenu { title: string; enabled?: boolean; checked?: boolean; items?: FakeMenu[] }
type Rect = { x: number; y: number; w: number; h: number };

export class ComputerHarness {
  readonly dir = mkdtempSync(path.join(os.tmpdir(), 'mcc-'));
  /** Short on purpose: sun_path holds 104 bytes. */
  readonly socketPath = path.join(os.tmpdir(), `mcc-${randomBytes(4).toString('hex')}.sock`);
  readonly worldFile = path.join(this.dir, 'world.json');
  readonly logFile = path.join(this.dir, 'helper.jsonl');
  private readonly clients: HelperClient[] = [];

  constructor(world: FakeWorld = {}) {
    this.setWorld(world);
  }

  setWorld(world: FakeWorld): void {
    writeFileSync(this.worldFile, JSON.stringify(world));
  }

  get target(): Extract<HelperTarget, { kind: 'fake' }> {
    return { kind: 'fake', script: FAKE_HELPER, socketPath: this.socketPath, fakeEnv: { FAKE_HELPER_WORLD: this.worldFile, FAKE_HELPER_LOG: this.logFile } };
  }

  /** The env main would hand the helper, from a base that carries what must never reach it. */
  childEnv = (): Record<string, string> =>
    helperChildEnv({ ...process.env, CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work', ANTHROPIC_API_KEY: 'sk-fake-0123456789', NODE_OPTIONS: '--inspect' },
      this.dir);

  client(o: Partial<HelperClientOptions> = {}): HelperClient {
    const c = new HelperClient({ target: this.target, appVersion: '0.1.0', childEnv: this.childEnv, timing: FAST, ...o });
    this.clients.push(c);
    return c;
  }

  log(): LogLine[] {
    try {
      return readFileSync(this.logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine);
    } catch {
      return [];
    }
  }

  requests(method?: string): LogLine[] {
    return this.log().filter((l) => l.event === undefined && l.m !== undefined && (method === undefined || l.m === method));
  }

  async cleanup(): Promise<void> {
    for (const c of this.clients) await c.stop().catch(() => undefined);
    rmSync(this.dir, { recursive: true, force: true });
    rmSync(this.socketPath, { force: true });
  }
}

export async function waitFor(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
