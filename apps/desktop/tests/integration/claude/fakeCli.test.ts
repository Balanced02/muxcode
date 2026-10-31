// CLI core against the fake CLI in a temp HOME (ARCHITECTURE §5.2–§5.5, §7; TF 1.5, 4.7, 5.6).
// Real profiles are never touched: HOME/MUXCODE_HOME point at a temp dir and the fake CLI refuses real ~/.claude* paths.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandsProbeArgs, probeArgs, sessionArgs } from '../../../src/main/claude/args';
import { ClaudeProcess, ControlRequestError } from '../../../src/main/claude/ClaudeProcess';
import { probeAccount, probeCommands, ProbeTracker } from '../../../src/main/claude/probe';
import { buildChildEnv } from '../../../src/main/env/childEnv';
import {
  addProfile, FAKE_CLAUDE_BIN, fakeClaudeEnv, listTranscripts, makeTempHome, makeUsage, readInvocationLog, setScenario, setUsage,
  writeDefaultProfile, type InvocationLogLine, type TempHome,
} from '../../fixtures/home.mjs';

let h: TempHome;
let logFile: string;
let probeCwd: string;
let projectCwd: string;
let workDir: string;
let defaultDir: string;
const savedMuxHome = process.env.MUXCODE_HOME;
const NOW = Date.now();

/** Env a developer shell could leak into the app; every one of these must be scrubbed. */
const LEAK_BAIT = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'parent-session', ANTHROPIC_API_KEY: 'fake-not-a-key',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', CLAUDE_CODE_OAUTH_TOKEN: 'fake-not-a-token',
  CLAUDE_CODE_RETRY_WATCHDOG: '1', AI_AGENT: 'claude', NODE_OPTIONS: '--max-old-space-size=4096', DEBUG: '1',
  // TF 10.2: Grok's credential fallback, auth, home and leader overrides, Grove's token and CODEX_HOME reach no child either.
  XAI_API_KEY: 'fake-not-a-key', GROK_AUTH: '/Users/alex/fake-auth.json', GROK_HOME: '/Users/alex/.grok-other', GROK_LEADER_SOCKET: '/Users/alex/fake.sock',
  GROK_CONFIG: '{"models":{"default":"fake"}}', GROVE_AUTH_TOKEN: 'fake-not-a-token', CODEX_HOME: '/Users/alex/.codex-other',
};

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { ...LEAK_BAIT, ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extra } }) };
}

function logFor(pid: number | undefined): InvocationLogLine | undefined {
  return readInvocationLog(logFile).find((l) => l.pid === pid);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  h = makeTempHome();
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
  probeCwd = h.path('Library/Application Support/MuxCode/probe');
  projectCwd = h.path('Projects/harbor');
  mkdirSync(probeCwd, { recursive: true });
  mkdirSync(projectCwd, { recursive: true });
  defaultDir = writeDefaultProfile(h.home, {
    account: { email: 'alex@example.com', orgType: 'claude_max' },
    usage: makeUsage({ fiveHour: 12, sevenDay: 40, now: NOW }),
  }).dir;
  workDir = addProfile(h.home, 'work', {
    account: { email: 'work@example.com', orgType: 'claude_team', orgName: 'Acme Ltd' },
    usage: makeUsage({ fiveHour: 91, sevenDay: 63, sevenDayOpus: 100, now: NOW }),
  }).dir;
});

afterAll(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h?.cleanup();
});

describe('probeAccount', () => {
  it('default profile: account, models and .fake-usage.json usage; clean env with CLAUDE_CONFIG_DIR unset', async () => {
    const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd: probeCwd, usage: true });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.durationMs).toBeGreaterThan(0);
    expect(r.account).toEqual({ email: 'alex@example.com', organization: "alex@example.com's Organization", subscriptionType: 'Claude Max', apiProvider: 'firstParty' });
    expect(r.models?.length).toBeGreaterThan(0);
    for (const m of r.models!) expect(typeof m.value).toBe('string');
    expect(r.usage?.rate_limits?.five_hour?.utilization).toBe(12);
    expect(r.usage?.rate_limits?.seven_day?.utilization).toBe(40);

    const lines = readInvocationLog(logFile).filter((l) => l.CLAUDE_CONFIG_DIR === null);
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line.argv).toEqual(probeArgs());
    expect(line.leakedKeys).toEqual([]);
    expect(line.hasUser).toBe(true);
    expect(line.hasHome).toBe(true);
    expect(line.CLAUDE_CODE_ENTRYPOINT).toBe('sdk-ts');
    expect(line.cwd).toBe(probeCwd);
    expect(listTranscripts(defaultDir)).toEqual([]);   // TF 4.7: a probe leaves no transcript
    expect(alive(line.pid)).toBe(false);
  });

  it('merges the list_models-only model (claude-opus-4-8) that initialize omits into the catalog (SPEC FEATURE 2)', async () => {
    const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd: probeCwd, usage: false });
    expect(r.ok).toBe(true);
    // The fake CLI's initialize lineup omits claude-opus-4-8; only its list_models advertises it, so its presence proves the merge ran.
    const opus48 = r.models?.find((m) => m.value === 'claude-opus-4-8');
    expect(opus48).toMatchObject({ value: 'claude-opus-4-8', displayName: 'Opus 4.8' });
    // The initialize models are still present (initialize wins for their display metadata); list_models only appends what it omits.
    expect(r.models?.map((m) => m.value)).toEqual(expect.arrayContaining(['default', 'sonnet', 'haiku', 'claude-opus-4-8']));
  });

  it('custom profile: exact CLAUDE_CONFIG_DIR, its own account and usage', async () => {
    const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: workDir, baseEnv: baseEnv(), cwd: probeCwd, usage: true });
    expect(r.ok).toBe(true);
    expect(r.account).toMatchObject({ email: 'work@example.com', organization: 'Acme Ltd', subscriptionType: 'Claude Team' });
    expect(r.usage?.rate_limits?.five_hour?.utilization).toBe(91);
    expect(r.usage?.rate_limits?.seven_day_opus?.utilization).toBe(100);

    const lines = readInvocationLog(logFile).filter((l) => l.CLAUDE_CONFIG_DIR === workDir);
    expect(lines).toHaveLength(1);
    expect(lines[0].leakedKeys).toEqual([]);
    expect(lines[0].hasUser && lines[0].hasHome).toBe(true);
    expect(listTranscripts(workDir)).toEqual([]);
  });

  it('initialize only (usage: false) sends no get_usage', async () => {
    setUsage(workDir, makeUsage({ fiveHour: 5, now: NOW }));
    const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: workDir, baseEnv: baseEnv({ FAKE_CLAUDE_HANG: 'get_usage' }), cwd: probeCwd, usage: false, timeoutMs: 5000 });
    expect(r.ok).toBe(true);
    expect(r.usage).toBeUndefined();
    expect(r.account?.email).toBe('work@example.com');
  });

  it('overall timeout -> ok:false, process killed, never throws', async () => {
    const before = readInvocationLog(logFile).length;
    const t0 = Date.now();
    const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv({ FAKE_CLAUDE_HANG: 'get_usage' }), cwd: probeCwd, usage: true, timeoutMs: 800 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out after 800 ms/);
    expect(r.account?.email).toBe('alex@example.com');    // initialize had answered
    expect(Date.now() - t0).toBeLessThan(5000);
    const line = readInvocationLog(logFile)[before];
    expect(alive(line.pid)).toBe(false);
  });

  it('startup failure, missing binary and invalid config dirs -> ok:false with a useful error', async () => {
    const crash = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, cwd: probeCwd, usage: true,
      baseEnv: baseEnv({ FAKE_CLAUDE_EXIT_ON_START: '2', FAKE_CLAUDE_EXIT_MESSAGE: 'fake startup failure' }) });
    expect(crash.ok).toBe(false);
    expect(crash.error).toMatch(/exited \(code 2\)/);
    expect(crash.error).toMatch(/fake startup failure/);

    // A start-up failure the CLI names (TF 5.15; buildChildEnv asks for it) is the probe's error in plain words, not the stderr tail.
    const tooOld = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, cwd: probeCwd, usage: true,
      baseEnv: baseEnv({ FAKE_CLAUDE_STARTUP_FAILURE: 'cli_version_too_old' }) });
    expect(tooOld).toMatchObject({ ok: false, error: "MuxCode's built-in Claude Code (2.1.316) is too old: Anthropic now requires version 2.1.300 or newer. Update MuxCode to start sessions again." });
    // A custom claude is updated where it lives: the probe says which one, not "Update MuxCode".
    const customTooOld = await probeAccount({ binary: FAKE_CLAUDE_BIN, binarySource: 'custom', configDir: null, cwd: probeCwd, usage: true,
      baseEnv: baseEnv({ FAKE_CLAUDE_STARTUP_FAILURE: 'cli_version_too_old' }) });
    expect(customTooOld.error).toBe(`The Claude Code at ${FAKE_CLAUDE_BIN} (2.1.316) is too old: Anthropic now requires version 2.1.300 or newer. Update it (\`claude update\` for a native install), or choose Bundled under Settings › Claude Code › Binary.`);
    // provider_not_allowed (2.1.292): the organisation's policy, with the CLI's first line naming the providers it allows.
    const provider = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, cwd: probeCwd, usage: true,
      baseEnv: baseEnv({ FAKE_CLAUDE_STARTUP_FAILURE: 'provider_not_allowed' }) });
    expect(provider).toMatchObject({ ok: false, error: "Your organisation's settings for this account stopped Claude Code from starting. Claude Code said: Your organization's managed settings allow Claude Code to use: Amazon Bedrock." });

    const missing = await probeAccount({ binary: h.path('no-such-claude'), configDir: null, cwd: probeCwd, usage: true, baseEnv: baseEnv() });
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/could not be started|ENOENT/);

    const before = readInvocationLog(logFile).length;
    for (const configDir of ['', '~/.claude-work', `${workDir}/`, h.path('.claude')]) {
      const r = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir, cwd: probeCwd, usage: false, baseEnv: baseEnv() });
      expect(r.ok, configDir).toBe(false);
      expect(r.error).toMatch(/CLAUDE_CONFIG_DIR/);
    }
    expect(readInvocationLog(logFile)).toHaveLength(before);   // nothing was spawned
  });
});

describe('ProbeTracker (the quit ends the probes still running: ARCHITECTURE §5.5, §5.10)', () => {
  it('a probe on a tracker is registered while it runs and let go when it is done', async () => {
    const tracker = new ProbeTracker();
    const running = probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd: probeCwd, usage: true, tracker });
    expect(tracker.size).toBe(1);
    const r = await running;
    expect(r.ok).toBe(true);
    expect(tracker.size).toBe(0);
    expect(tracker.closed).toBe(false);
  });

  it('close() ends a probe still running (a get_usage that never answers): it returns ok:false at once and its process is gone', async () => {
    const tracker = new ProbeTracker();
    const before = readInvocationLog(logFile).length;
    const running = probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: workDir, baseEnv: baseEnv({ FAKE_CLAUDE_HANG: 'get_usage' }), cwd: probeCwd,
      usage: true, timeoutMs: 60_000, tracker });
    let pid: number | undefined;
    for (let i = 0; i < 200 && pid === undefined; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      pid = readInvocationLog(logFile)[before]?.pid;
    }
    expect(pid).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 300));   // well into the probe: initialize answered, get_usage hangs
    const t0 = Date.now();
    await tracker.close();
    expect(alive(pid!)).toBe(false);
    const r = await running;
    expect(Date.now() - t0).toBeLessThan(5_000);                 // not the 60 s the probe would have waited
    expect(r.ok).toBe(false);
    expect(tracker.size).toBe(0);
  });

  it('after close(), a probe starts nothing: ok:false, and no process was spawned', async () => {
    const tracker = new ProbeTracker();
    await tracker.close();
    const before = readInvocationLog(logFile).length;
    const account = await probeAccount({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd: probeCwd, usage: true, tracker });
    const commands = await probeCommands({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd: probeCwd, addDirs: [projectCwd], tracker });
    expect(account).toMatchObject({ ok: false, error: 'MuxCode is quitting' });
    expect(commands).toMatchObject({ ok: false, error: 'MuxCode is quitting' });
    expect(readInvocationLog(logFile)).toHaveLength(before);
  });
});

describe('probeCommands', () => {
  it("lists a project's commands and skills from the neutral folder (--add-dir, hooks off), the profile's own too; no transcript", async () => {
    mkdirSync(`${projectCwd}/.claude/commands/fe`, { recursive: true });
    mkdirSync(`${projectCwd}/.claude/skills/deploy`, { recursive: true });
    mkdirSync(`${workDir}/commands`, { recursive: true });
    writeFileSync(`${projectCwd}/.claude/commands/fe/build.md`, '---\ndescription: Build the front end\nargument-hint: <target>\n---\nBuild $ARGUMENTS\n');
    writeFileSync(`${projectCwd}/.claude/commands/berth-report.md`, '# Berth report for a week\n');
    writeFileSync(`${projectCwd}/.claude/skills/deploy/SKILL.md`, '---\nname: ship-it\ndescription: Deploy the app\n---\nDeploy\n');
    writeFileSync(`${workDir}/commands/standup.md`, 'Write my standup notes\n');

    const before = readInvocationLog(logFile).length;
    const r = await probeCommands({ binary: FAKE_CLAUDE_BIN, configDir: workDir, baseEnv: baseEnv(), cwd: probeCwd, addDirs: [projectCwd] });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.commands?.slice(0, 4)).toEqual([
      { name: 'ship-it', description: 'Deploy the app (project)' },
      { name: 'berth-report', description: 'Berth report for a week (project)' },
      { name: 'fe:build', description: 'Build the front end (project)', argumentHint: '<target>' },
      { name: 'standup', description: 'Write my standup notes (user)' },
    ]);
    expect(r.commands?.map((c) => c.name)).toContain('compact');

    const [line, ...more] = readInvocationLog(logFile).slice(before);
    expect(more).toEqual([]);
    expect(line.argv).toEqual(commandsProbeArgs({ addDirs: [projectCwd] }));
    expect(line.cwd).toBe(probeCwd);
    expect(line.CLAUDE_CONFIG_DIR).toBe(workDir);
    expect(line.leakedKeys).toEqual([]);
    expect(listTranscripts(workDir)).toEqual([]);
    expect(alive(line.pid)).toBe(false);
  });

  it('an initialize that never answers times out: ok:false, never throws', async () => {
    const r = await probeCommands({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv({ FAKE_CLAUDE_HANG: 'initialize' }), cwd: probeCwd, addDirs: [], timeoutMs: 600 });
    expect(r).toMatchObject({ ok: false, error: 'probe timed out after 600 ms' });
    expect(r.commands).toBeUndefined();
  });
});

describe('ClaudeProcess session against the fake CLI', () => {
  it('a turn yields system/init, stream_event, assistant, result; unknown control subtype rejects; closing stdin exits 0', async () => {
    const sessionId = randomUUID();
    const frames: any[] = [];
    const env = buildChildEnv(baseEnv(), { configDir: workDir });
    const proc = ClaudeProcess.spawn({
      binary: FAKE_CLAUDE_BIN, cwd: projectCwd, env,
      args: sessionArgs({ permissionMode: 'default', sessionId, includePartialMessages: true, model: 'sonnet' }),
      onFrame: (f) => frames.push(f),
    });
    try {
      const init = await proc.request('initialize');
      expect(init.account.email).toBe('work@example.com');
      expect(init.current_permission_mode).toBe('default');

      proc.sendUser('hello from Harbor');
      const t0 = Date.now();
      while (!frames.some((f) => f.type === 'result')) {
        if (Date.now() - t0 > 10_000) throw new Error(`no result; frames: ${frames.map((f) => f.type).join(',')}`);
        await new Promise((r) => setTimeout(r, 10));
      }
      const types = frames.map((f) => (f.type === 'system' ? `system/${f.subtype}` : f.type));
      for (const t of ['system/init', 'stream_event', 'assistant', 'result']) expect(types).toContain(t);
      expect(types.indexOf('system/init')).toBeLessThan(types.indexOf('assistant'));
      expect(types).not.toContain('keep_alive');
      expect(types).not.toContain('control_response');
      const initFrame = frames.find((f) => f.type === 'system' && f.subtype === 'init');
      expect(initFrame.session_id).toBe(sessionId);
      const text = frames.filter((f) => f.type === 'assistant').flatMap((f) => f.message.content).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
      expect(text).toBe('Echo: hello from Harbor');
      expect(frames.find((f) => f.type === 'result').is_error).toBe(false);

      const err = await proc.request('no_such_subtype').catch((e) => e);
      expect(err).toBeInstanceOf(ControlRequestError);
      expect(err.message).toBe('Unsupported control request subtype: no_such_subtype');
      const ctx = await proc.request('get_context_usage');
      expect(ctx.totalTokens).toBeGreaterThan(0);

      proc.closeInput();
      expect(await proc.waitForExit(5000)).toEqual({ code: 0, signal: null });
      expect(listTranscripts(workDir).map((t) => t.sessionId)).toContain(sessionId);
      const line = logFor(proc.pid);
      expect(line?.leakedKeys).toEqual([]);
      expect(line?.CLAUDE_CONFIG_DIR).toBe(workDir);
      expect(line?.CLAUDE_CODE_ENTRYPOINT).toBe('sdk-ts');
    } finally {
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  });

  it('get_settings has an `errors` key only when a settings file was skipped, as CLI 2.1.280 and 2.1.284 answer (TF 5.6)', async () => {
    const dir = addProfile(h.home, 'settings-lab', { account: { email: 'lab@example.com', orgType: 'claude_max' } }).dir;
    const settingsFile = `${dir}/settings.json`;
    const getSettings = async (): Promise<Record<string, unknown>> => {
      const proc = ClaudeProcess.spawn({
        binary: FAKE_CLAUDE_BIN, cwd: projectCwd, env: buildChildEnv(baseEnv(), { configDir: dir }),
        args: sessionArgs({ permissionMode: 'default', sessionId: randomUUID() }), onFrame: () => {},
      });
      try {
        await proc.request('initialize');
        return await proc.request('get_settings');
      } finally {
        proc.closeInput();
        await proc.waitForExit(5000);
      }
    };
    expect(Object.keys(await getSettings())).not.toContain('errors');   // no settings.json
    writeFileSync(settingsFile, JSON.stringify({ cleanupPeriodDays: 30 }));
    expect(Object.keys(await getSettings())).not.toContain('errors');   // it loaded: no key, not `null`
    writeFileSync(settingsFile, JSON.stringify({ cleanupPeriodDays: 'soon' }));
    expect((await getSettings()).errors).toEqual([{ file: settingsFile, path: 'cleanupPeriodDays', message: 'Expected number, but received undefined' }]);
  });

  it('permission round trip: can_use_tool arrives via onFrame and respond() continues the turn; keep_alive is dropped', async () => {
    setScenario(defaultDir, 'permission');
    const frames: any[] = [];
    let proc!: ClaudeProcess;
    proc = ClaudeProcess.spawn({
      binary: FAKE_CLAUDE_BIN, cwd: projectCwd, env: buildChildEnv(baseEnv({ FAKE_CLAUDE_SLOW_MS: '1600' }), { configDir: null }),
      args: sessionArgs({ permissionMode: 'default', sessionId: randomUUID() }),
      onFrame: (f) => {
        frames.push(f);
        if (f.type === 'control_request' && f.request.subtype === 'can_use_tool') {
          proc.respond(f.request_id, { behavior: 'allow', updatedInput: f.request.input, toolUseID: f.request.tool_use_id });
        }
      },
    });
    try {
      await proc.request('initialize');
      proc.sendUser('please write the file');
      const t0 = Date.now();
      while (!frames.some((f) => f.type === 'result')) {
        if (Date.now() - t0 > 10_000) throw new Error('no result');
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(frames.some((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool')).toBe(true);
      const final = frames.filter((f) => f.type === 'assistant').at(-1);
      expect(final.message.content[0].text).toBe('Created fake-output.txt.');

      setScenario(defaultDir, 'slow');
      frames.length = 0;
      proc.sendUser('slowly');
      const t1 = Date.now();
      while (!frames.some((f) => f.type === 'result')) {
        if (Date.now() - t1 > 10_000) throw new Error('no slow result');
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(frames.map((f) => f.type)).not.toContain('keep_alive');
      proc.closeInput();
      expect((await proc.waitForExit(5000)).code).toBe(0);
    } finally {
      setScenario(defaultDir, null);
      proc.kill('SIGKILL');
      await proc.waitForExit(1000);
    }
  }, 20_000);
});

describe('the golden-trace switches (§7: FAKE_CLAUDE_STDIN_LOG, FAKE_CLAUDE_HOLD_TURNS)', () => {
  it('logs every stdin line verbatim, blank and unparsable ones too; a held turn waits while control requests are answered', async () => {
    const stdinLog = h.path('golden-switches', 'stdin.log');
    const hold = h.path('golden-switches', 'hold');
    mkdirSync(h.path('golden-switches'), { recursive: true });
    writeFileSync(hold, '');
    const env = buildChildEnv(baseEnv({ FAKE_CLAUDE_STDIN_LOG: stdinLog, FAKE_CLAUDE_HOLD_TURNS: hold }), { configDir: workDir });
    const args = sessionArgs({ permissionMode: 'default', sessionId: randomUUID(), includePartialMessages: true });
    const child = spawn(process.execPath, [FAKE_CLAUDE_BIN, ...args], { cwd: projectCwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const frames: any[] = [];
    createInterface({ input: child.stdout! }).on('line', (l) => frames.push(JSON.parse(l)));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    const waitFor = async (what: string, ok: () => boolean) => {
      const t0 = Date.now();
      while (!ok()) {
        if (Date.now() - t0 > 10_000) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const answered = (id: string) => frames.some((f) => f.type === 'control_response' && f.response?.request_id === id);
    const lines = [
      JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } }),
      '',
      'not json {',
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Hello from Harbor' }, parent_tool_use_id: null, session_id: '' }),
      JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'get_settings' } }),
    ];
    try {
      child.stdin!.write(`${lines.join('\n')}\n`);
      await waitFor('the get_settings answer', () => answered('r2'));
      await new Promise((r) => setTimeout(r, 150));
      expect(frames.some((f) => f.type === 'result' || (f.type === 'system' && f.subtype === 'init'))).toBe(false);   // the turn is held
      expect(readFileSync(stdinLog, 'utf8')).toBe(`${lines.join('\n')}\n`);

      rmSync(hold);
      await waitFor('the released turn', () => frames.some((f) => f.type === 'result'));
      child.stdin!.end();
      expect(await exited).toBe(0);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
