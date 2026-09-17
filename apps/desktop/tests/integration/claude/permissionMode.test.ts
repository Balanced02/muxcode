// Permission modes against the fake CLI (PERMISSION_SPEC §E; research §Bypass / §2 / §6). Drives ClaudeProcess directly to
// verify the wire facts the host relies on: the bypass availability GATE gates a mid-session set_permission_mode, auto/dontAsk
// are no-op modes (dontAsk denies a tool), and a plan scenario raises a real ExitPlanMode request offering both setMode answers.
// Real profiles are never touched: HOME points at a temp dir and the fake CLI refuses real ~/.claude* paths.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sessionArgs } from '../../../src/main/claude/args';
import { ClaudeProcess, ControlRequestError } from '../../../src/main/claude/ClaudeProcess';
import { buildChildEnv } from '../../../src/main/env/childEnv';
import {
  fakeClaudeEnv, FAKE_CLAUDE_BIN, makeTempHome, makeUsage, readInvocationLog, setScenario, writeDefaultProfile, type TempHome,
} from '../../fixtures/home.mjs';

let h: TempHome;
let logFile: string;
let projectCwd: string;
let defaultDir: string;
const savedMuxHome = process.env.MUXCODE_HOME;

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extra } }) };
}

/** The `plan` scenario is not in the typed FakeScenario union; write the control file directly (setScenario handles the typed ones). */
function setPlanScenario(dir: string): void {
  writeFileSync(path.join(dir, '.fake-scenario'), 'plan');
}

function spawnSession(args: string[], onFrame: (f: any) => void, extra: Record<string, string> = {}): ClaudeProcess {
  return ClaudeProcess.spawn({
    binary: FAKE_CLAUDE_BIN, cwd: projectCwd, env: buildChildEnv(baseEnv(extra), { configDir: null }),
    args, onFrame,
  });
}

async function waitFor(cond: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeAll(() => {
  h = makeTempHome({ prefix: 'muxcode-permmode-' });
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
  projectCwd = h.path('Projects/harbor');
  mkdirSync(projectCwd, { recursive: true });
  defaultDir = writeDefaultProfile(h.home, {
    account: { email: 'alex@example.com', orgType: 'claude_max' },
    usage: makeUsage({ fiveHour: 12, sevenDay: 40 }),
  }).dir;
});

afterEach(() => setScenario(defaultDir, null));

afterAll(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h?.cleanup();
});

describe('set_permission_mode bypass gate (research §2 / §Bypass)', () => {
  it('rejects bypass mid-session when the process was NOT launched with the gate flag, using the real error text', async () => {
    const frames: any[] = [];
    const proc = spawnSession(sessionArgs({ permissionMode: 'default', sessionId: randomUUID() }), (f) => frames.push(f));
    try {
      await proc.request('initialize');
      const err = await proc.request('set_permission_mode', { mode: 'bypassPermissions' }).catch((e) => e);
      expect(err).toBeInstanceOf(ControlRequestError);
      expect(err.message).toBe('Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions');
      // auto and dontAsk are accepted no-op modes even without the gate flag.
      await expect(proc.request('set_permission_mode', { mode: 'auto' })).resolves.toBeTruthy();
      await expect(proc.request('set_permission_mode', { mode: 'dontAsk' })).resolves.toBeTruthy();
      await expect(proc.request('set_permission_mode', { mode: 'acceptEdits' })).resolves.toBeTruthy();
    } finally {
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  });

  it('accepts bypass mid-session when launched WITH --allow-dangerously-skip-permissions', async () => {
    const proc = spawnSession(sessionArgs({ permissionMode: 'default', allowBypass: false, sessionId: randomUUID() }).concat(), () => {});
    // Spawn a second process WITH the gate flag (allowBypass on + bypass mode gives the flag).
    const withGate = ClaudeProcess.spawn({
      binary: FAKE_CLAUDE_BIN, cwd: projectCwd, env: buildChildEnv(baseEnv(), { configDir: null }),
      args: sessionArgs({ permissionMode: 'bypassPermissions', allowBypass: true, sessionId: randomUUID() }),
      onFrame: () => {},
    });
    try {
      const init = await withGate.request('initialize');
      expect(init.current_permission_mode).toBe('bypassPermissions');
      // Switching to bypass again (and to default and back) all succeed on a process launched with the flag.
      await expect(withGate.request('set_permission_mode', { mode: 'default' })).resolves.toBeTruthy();
      await expect(withGate.request('set_permission_mode', { mode: 'bypassPermissions' })).resolves.toBeTruthy();
    } finally {
      for (const p of [proc, withGate]) {
        p.kill('SIGKILL');
        await p.waitForExit(1000);
      }
    }
  });

  it('a forced set-mode error (FAKE_CLAUDE_SET_MODE_ERROR) rejects with that exact text (host revert path)', async () => {
    const message = 'bypassPermissions not supported in restricted mode';
    const proc = spawnSession(sessionArgs({ permissionMode: 'default', sessionId: randomUUID() }), () => {}, { FAKE_CLAUDE_SET_MODE_ERROR: message });
    try {
      await proc.request('initialize');
      const err = await proc.request('set_permission_mode', { mode: 'acceptEdits' }).catch((e) => e);
      expect(err).toBeInstanceOf(ControlRequestError);
      expect(err.message).toBe(message);
    } finally {
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  });
});

describe('dontAsk denies a tool (research §dontAsk)', () => {
  it('emits system/permission_denied for the tool and records it in result.permission_denials', async () => {
    setScenario(defaultDir, 'permission');
    const frames: any[] = [];
    const proc = spawnSession(sessionArgs({ permissionMode: 'dontAsk', sessionId: randomUUID() }), (f) => frames.push(f));
    try {
      await proc.request('initialize');
      proc.sendUser('write the file');
      await waitFor(() => frames.some((f) => f.type === 'result'), 'the result frame');
      const denied = frames.find((f) => f.type === 'system' && f.subtype === 'permission_denied');
      expect(denied?.tool_name).toBe('Write');
      // No can_use_tool prompt was ever raised (dontAsk denies without prompting).
      expect(frames.some((f) => f.type === 'control_request' && f.request?.subtype === 'can_use_tool')).toBe(false);
      const result = frames.find((f) => f.type === 'result');
      expect(result.permission_denials.map((d: any) => d.tool_name)).toContain('Write');
    } finally {
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  });
});

describe('plan scenario raises a real ExitPlanMode request (research §6)', () => {
  it('offers BOTH setMode answers, and approving with acceptEdits continues the turn', async () => {
    setPlanScenario(defaultDir);
    const frames: any[] = [];
    let proc!: ClaudeProcess;
    proc = spawnSession(sessionArgs({ permissionMode: 'plan', sessionId: randomUUID() }), (f) => {
      frames.push(f);
      if (f.type === 'control_request' && f.request?.subtype === 'can_use_tool' && f.request.tool_name === 'ExitPlanMode') {
        proc.respond(f.request_id, {
          behavior: 'allow', toolUseID: f.request.tool_use_id,
          updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
        });
      }
    });
    try {
      await proc.request('initialize');
      proc.sendUser('plan the header work');
      await waitFor(() => frames.some((f) => f.type === 'result'), 'the plan result');
      const req = frames.find((f) => f.type === 'control_request' && f.request?.subtype === 'can_use_tool')?.request;
      expect(req.tool_name).toBe('ExitPlanMode');
      expect(req.permission_suggestions).toEqual([
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        { type: 'setMode', mode: 'default', destination: 'session' },
      ]);
      // The written plan arrives as an assistant text block before the ExitPlanMode tool_use.
      const planText = frames.filter((f) => f.type === 'assistant').flatMap((f) => f.message.content).find((b: any) => b.type === 'text')?.text;
      expect(planText).toContain('plan');
      // After approving with acceptEdits the follow-up reply confirms the new mode.
      const reply = frames.filter((f) => f.type === 'assistant').at(-1).message.content[0].text;
      expect(reply).toContain('acceptEdits');
    } finally {
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  }, 20_000);
});

describe('FAKE_CLAUDE_LOG records the permission mode and the gate flag', () => {
  it('logs permissionMode and allowBypass per invocation', async () => {
    const before = readInvocationLog(logFile).length;
    const bypass = spawnSession(sessionArgs({ permissionMode: 'bypassPermissions', allowBypass: true, sessionId: randomUUID() }), () => {});
    const plain = spawnSession(sessionArgs({ permissionMode: 'acceptEdits', sessionId: randomUUID() }), () => {});
    try {
      await bypass.request('initialize');
      await plain.request('initialize');
      await waitFor(() => readInvocationLog(logFile).length >= before + 2, 'both log lines');
      const lines = readInvocationLog(logFile).slice(before) as unknown as { permissionMode: string | null; allowBypass: boolean; pid: number }[];
      const byPid = new Map(lines.map((l) => [l.pid, l]));
      expect(byPid.get(bypass.pid!)).toMatchObject({ permissionMode: 'bypassPermissions', allowBypass: true });
      expect(byPid.get(plain.pid!)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false });
    } finally {
      for (const p of [bypass, plain]) {
        p.kill('SIGKILL');
        await p.waitForExit(1000);
      }
    }
  });
});
