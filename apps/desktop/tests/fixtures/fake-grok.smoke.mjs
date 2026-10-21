#!/usr/bin/env node
// Smoke test for fake-grok.mjs. Plain node, no deps:  node tests/fixtures/fake-grok.smoke.mjs [filter]
// Every exit 3 / 64 / 97 rule of the fake's header fires, and the ACP shapes later phases rely on hold (docs/ARCHITECTURE.md §7b).
// Everything runs in temp HOMEs under os.tmpdir(); a real Grok home is never touched (the exit-3 cases only NAME the real home, and the
// fake refuses before it stats anything).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  FAKE_GROK_BIN, GROK_COMPAT_CELLS, addGrokHome, approveGrokLogin, fakeGrokEnv, grokCwdDirName, grokSessionDirOf, makeTempHome,
  readGrokLog, readGrokOutcomes, readGrokStarts, readGrokUpdates, readGrokWire, setGrokBilling, setGrokLoggedOut, setGrokScenario,
} from './home.mjs';

const cleanups = [];
const results = [];
const only = process.argv[2];

async function test(name, fn) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name}\n     ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n     ')}`);
  }
}

function home() {
  const h = makeTempHome({ prefix: 'muxcode-fakegrok-' });
  cleanups.push(h.cleanup);
  return h;
}

/** Runs the fake to completion; stdin is closed at once unless `input` lines are given. */
function run(args, { env, cwd, input = [], timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(FAKE_GROK_BIN, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    for (const line of input) child.stdin.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
    child.stdin.end();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timeout: grok ${args.join(' ')}\nstderr: ${stderr.slice(-600)}`));
    }, timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

/** A small ACP client over the fake (the agent's requests are answered by `answer`). */
class Acp {
  constructor({ env, cwd, answer }) {
    this.child = spawn(FAKE_GROK_BIN, ['agent', '--no-leader', 'stdio'], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.frames = [];
    this.stderr = '';
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Set();
    this.answer = answer;
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        this.frames.push(m);
        if (m.method === undefined && typeof m.id === 'number' && this.pending.has(m.id)) {
          this.pending.get(m.id)(m);
          this.pending.delete(m.id);
        } else if (m.method !== undefined && m.id !== undefined && m.id !== null && this.answer) {
          const reply = this.answer(m);
          if (reply !== undefined) this.write({ jsonrpc: '2.0', id: m.id, ...reply });
        }
      }
      this.poke();
    });
    this.child.stderr.on('data', (d) => { this.stderr += d; });
    this.child.stdin.on('error', () => {});
    this.exited = new Promise((resolve) => this.child.on('exit', (code, signal) => resolve({ code, signal })));
    this.exited.then(() => this.poke());
  }
  poke() {
    for (const w of [...this.waiters]) w();
  }
  write(obj) {
    this.child.stdin.write(`${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n`);
  }
  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  notify(method, params = {}) {
    this.write({ jsonrpc: '2.0', method, params });
  }
  until(pred, label, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const v = pred();
        if (v) {
          this.waiters.delete(check);
          clearTimeout(timer);
          resolve(v);
        }
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`timeout waiting for ${label}\nstderr: ${this.stderr.slice(-600)}`));
      }, timeoutMs);
      this.waiters.add(check);
      check();
    });
  }
  updates(kind) {
    return this.frames.filter((f) => f.params?.update?.sessionUpdate === kind);
  }
  eof() {
    this.child.stdin.end();
  }
}

const NEW = (cwd, sessionId, meta = {}) => ({ cwd, mcpServers: [], _meta: { sessionId, yoloMode: false, autoMode: false, ...meta } });
const SID = '0190a000-0000-7000-8000-000000000000';
const SID2 = '0190a000-0000-7000-8000-000000000001';

async function opened({ scenario, env: extra = {}, answer, cwdName = 'harbor', signedIn = true } = {}) {
  const h = home();
  const g = addGrokHome(h.home, null, { signedIn, scenario });
  const cwd = h.path(cwdName);
  fs.mkdirSync(cwd, { recursive: true });
  const log = h.path('grok.log');
  const wire = h.path('wire.log');
  const acp = new Acp({ env: fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, ...extra } }), cwd, answer });
  const init = await acp.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  return { h, g, cwd, log, wire, acp, init };
}

const lastRule = (log) => readGrokLog(log).filter((l) => l.event !== 'start').pop();

// ---------------------------------------------------------------------------------------------------------------
// CLI surface and the env rules

await test('--version prints the pinned version and writes nothing into its home', async () => {
  const h = home();
  const scratch = h.path('scratch-home');
  const r = await run(['--version'], { env: fakeGrokEnv(h.home, { grokHome: scratch }) });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'grok 1.0.62 (fake)\n');
  assert.equal(fs.existsSync(scratch), false);
});

await test('version --json prints {currentVersion, channel} and creates docs/', async () => {
  const h = home();
  const r = await run(['version', '--json'], { env: fakeGrokEnv(h.home) });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), { currentVersion: '1.0.62', channel: 'stable' });
  assert.ok(fs.existsSync(h.path('.grok/docs/user-guide')));
});

await test('the invocation log records argv, GROK_HOME and leaked keys (names only)', async () => {
  const h = home();
  const log = h.path('grok.log');
  const env = fakeGrokEnv(h.home, { grokHome: h.path('.grok-work'), extra: { FAKE_GROK_LOG: log, XAI_API_KEY: 'fake-not-a-key', OTEL_EXPORTER_OTLP_HEADERS: 'x', CODEX_HOME: '/tmp/x', CLAUDE_CONFIG_DIR: '/tmp/y', GROK_CONFIG: '{}' } });
  await run(['--version'], { env });
  const [line] = readGrokLog(log);
  assert.equal(line.event, 'start');
  assert.deepEqual(line.argv, ['--version']);
  assert.equal(line.grokHome, h.path('.grok-work'));
  assert.deepEqual(line.leakedKeys, ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_CONFIG', 'OTEL_EXPORTER_OTLP_HEADERS', 'XAI_API_KEY']);
  assert.equal(line.autoUpdaterOff, true);
  assert.equal(line.compatOff, true);
  assert.ok(!JSON.stringify(line).includes('fake-not-a-key'));
});

await test('exit 97: GROK_DISABLE_AUTOUPDATER missing or not 1', async () => {
  for (const value of [undefined, '0', 'true']) {
    const h = home();
    const env = fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: h.path('l') } });
    if (value === undefined) delete env.GROK_DISABLE_AUTOUPDATER;
    else env.GROK_DISABLE_AUTOUPDATER = value;
    const r = await run(['--version'], { env });
    assert.equal(r.code, 97, `GROK_DISABLE_AUTOUPDATER=${value}`);
    assert.match(lastRule(h.path('l')).rule, /GROK_DISABLE_AUTOUPDATER/);
  }
});

await test('exit 97: each of the ten compat cells missing or not false; any other cell not false', async () => {
  const h = home();
  for (const cell of GROK_COMPAT_CELLS) {
    for (const value of [undefined, 'true', '0']) {
      const env = fakeGrokEnv(h.home);
      if (value === undefined) delete env[cell];
      else env[cell] = value;
      const r = await run(['--version'], { env });
      assert.equal(r.code, 97, `${cell}=${value}`);
    }
  }
  const r = await run(['--version'], { env: fakeGrokEnv(h.home, { extra: { GROK_CODEX_SKILLS_ENABLED: 'true' } }) });
  assert.equal(r.code, 97);
  const ok = await run(['--version'], { env: fakeGrokEnv(h.home, { extra: { GROK_CODEX_SKILLS_ENABLED: 'false' } }) });
  assert.equal(ok.code, 0);
});

await test('exit 97: HOME or GROK_HOME outside the temp dir; FAKE_GROK_ALLOWED_ROOT widens it', async () => {
  const h = home();
  const outside = '/var/empty';
  let r = await run(['--version'], { env: { ...fakeGrokEnv(h.home), HOME: outside } });
  assert.equal(r.code, 97);
  r = await run(['--version'], { env: fakeGrokEnv(h.home, { grokHome: '/var/empty/grok-home' }) });
  assert.equal(r.code, 97);
  r = await run(['--version'], { env: fakeGrokEnv(h.home, { grokHome: '/var/empty/grok-home', extra: { FAKE_GROK_ALLOWED_ROOT: '/var/empty' } }) });
  assert.equal(r.code, 0);
});

await test('exit 3: a real Grok home is refused by name, before anything is stat\'ed', async () => {
  const realHome = os.userInfo().homedir;
  const h = home();
  for (const grokHome of [path.join(realHome, '.grok'), path.join(realHome, '.grok-work'), `${realHome}/./.grok`]) {
    const r = await run(['--version'], { env: fakeGrokEnv(h.home, { grokHome, extra: { FAKE_GROK_LOG: h.path('l3') } }) });
    assert.equal(r.code, 3, grokHome);
    assert.match(r.stderr, /refusing to use the real Grok home/);
  }
  // GROK_HOME unset with the real HOME: $HOME/.grok is the real one.
  const r = await run(['--version'], { env: { ...fakeGrokEnv(h.home), HOME: realHome } });
  assert.equal(r.code, 3);
  assert.equal(readGrokLog(h.path('l3')).filter((l) => l.event === 'real_profile').length, 3);
});

await test('exit 97: agent without --no-leader, with --leader / --leader-socket / another flag, or in another order', async () => {
  const h = home();
  addGrokHome(h.home);
  const env = fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: h.path('l') } });
  for (const args of [
    ['agent', 'stdio'],
    ['agent', '--leader', 'stdio'],
    ['agent', '--no-leader', '--leader', 'stdio'],
    ['agent', '--no-leader', '--leader-socket', '/tmp/x.sock', 'stdio'],
    ['agent', '--no-leader', '--leader-socket=/tmp/x.sock', 'stdio'],
    ['agent', '--no-leader', '-m', 'grok-4.7', 'stdio'],
    ['agent', '--no-leader', '--reasoning-effort', 'low', 'stdio'],
    ['agent', '--no-leader', '--always-approve', 'stdio'],
    ['agent', '--no-leader', '--yolo', 'stdio'],
    ['agent', '--no-leader', '--agent-profile', '/tmp/p', 'stdio'],
    ['agent', '--no-leader', '--plugin-dir', '/tmp/p', 'stdio'],
    ['agent', '--no-leader', '--reauth', 'stdio'],
    ['agent', 'stdio', '--no-leader'],
  ]) {
    const r = await run(args, { env });
    assert.equal(r.code, 97, args.join(' '));
    assert.equal(lastRule(h.path('l')).exit, 97);
  }
});

await test('exit 97: login without --device-auth (browser OAuth, D16)', async () => {
  const h = home();
  const r = await run(['login'], { env: fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: h.path('l') } }) });
  assert.equal(r.code, 97);
  assert.match(lastRule(h.path('l')).rule, /device-auth/);
  assert.equal(fs.existsSync(h.path('.grok/auth.json')), false);
});

await test('exit 64: the TUI, -p, -r, -c, agent without stdio, models, sessions, inspect', async () => {
  const h = home();
  addGrokHome(h.home);
  const env = fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: h.path('l') } });
  for (const args of [[], ['-p', 'hi'], ['-r', SID], ['-c'], ['agent', '--no-leader'], ['agent', '--no-leader', 'serve'], ['agent', '--no-leader', 'headless'],
    ['models'], ['sessions', 'list'], ['sessions', 'delete', SID], ['inspect', '--json'], ['leader', 'kill'], ['--help']]) {
    const r = await run(args, { env });
    assert.equal(r.code, 64, `grok ${args.join(' ')}`);
    assert.equal(lastRule(h.path('l')).event, 'not_emulated');
  }
});

// ---------------------------------------------------------------------------------------------------------------
// sign-in

await test('login --device-auth prints the URL and code, waits for approval, then writes auth.json (0600)', async () => {
  const h = home();
  const grokHome = h.path('.grok-new');
  const child = spawn(FAKE_GROK_BIN, ['login', '--device-auth'], { env: fakeGrokEnv(h.home, { grokHome, extra: { FAKE_GROK_LOGIN_CODE: 'ABCD-1234' } }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let errText = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { errText += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  for (let i = 0; i < 100 && !errText.includes('Waiting for authorization'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(errText, /https:\/\/accounts\.x\.ai\/oauth2\/device\?user_code=ABCD-1234/);
  assert.match(errText, /Confirm this code in your browser:\n\n {2}ABCD-1234/);
  assert.equal(fs.existsSync(path.join(grokHome, 'auth.json')), false);
  approveGrokLogin(grokHome);
  assert.equal(await exited, 0);
  assert.match(out, /✓ Signed in as alex@example\.com/);
  assert.equal(fs.statSync(path.join(grokHome, 'auth.json')).mode & 0o777, 0o600);
  assert.equal(readGrokStarts(grokHome).starts[0].cmd, 'login');
});

await test('logout removes auth.json', async () => {
  const h = home();
  const g = addGrokHome(h.home, 'work');
  const r = await run(['logout'], { env: fakeGrokEnv(h.home, { grokHome: g.dir }) });
  assert.equal(r.code, 0);
  assert.equal(fs.existsSync(path.join(g.dir, 'auth.json')), false);
});

// ---------------------------------------------------------------------------------------------------------------
// ACP: handshake and probes

await test('initialize: cached_token only when signed in; the probes; billing -32000 signed out', async () => {
  const a = await opened();
  assert.equal(a.init.result.protocolVersion, 1);
  assert.equal(a.init.result._meta.defaultAuthMethodId, 'cached_token');
  assert.deepEqual(a.init.result.authMethods.map((m) => m.id), ['cached_token', 'grok.com']);
  assert.equal(a.init.result.agentCapabilities.promptCapabilities.image, false);
  assert.equal(a.init.result._meta.modelState.currentModelId, 'grok-4.7');
  const sub = await a.acp.request('_x.ai/auth/check_subscription', {});
  assert.equal(sub.result.authenticated, true);
  assert.equal(sub.result.meta.email, 'alex@example.com');
  const info = await a.acp.request('_x.ai/auth/info', {});
  assert.equal(info.result.principalId, '00000000-0000-7000-8000-000000000001');
  const bill = await a.acp.request('_x.ai/billing', {});
  assert.equal(bill.result.config.currentPeriod.type, 'USAGE_PERIOD_TYPE_WEEKLY');
  assert.match(bill.result.config.currentPeriod.end, /\+00:00$/);
  setGrokBilling(a.g.dir, { error: 'meter_unavailable' });
  const failing = await a.acp.request('_x.ai/billing', {});
  assert.equal(failing.error.code, -32603);
  setGrokLoggedOut(a.g.dir, true);
  const out = await a.acp.request('_x.ai/billing', {});
  assert.equal(out.error.code, -32000);
  assert.deepEqual((await a.acp.request('_x.ai/auth/check_subscription', {})).result, { authenticated: false, meta: null });
  assert.equal((await a.acp.request('_x.ai/auth/info', {})).result.email, null);
  a.acp.eof();
  assert.equal((await a.acp.exited).code, 0);
});

await test('signed out: initialize says null; session/new is -32000 and still leaves summary.json', async () => {
  const a = await opened({ signedIn: false });
  assert.equal(a.init.result._meta.defaultAuthMethodId, null);
  assert.deepEqual(a.init.result.authMethods.map((m) => m.id), ['grok.com']);
  const r = await a.acp.request('session/new', NEW(a.cwd, SID));
  assert.equal(r.error.code, -32000);
  assert.ok(fs.existsSync(path.join(a.g.dir, 'sessions', encodeURIComponent(a.cwd), SID, 'summary.json')));
  a.acp.eof();
  await a.acp.exited;
});

await test('every agent start rewrites auth.json and is counted; an overlap is marked', async () => {
  const h = home();
  const g = addGrokHome(h.home);
  fs.utimesSync(path.join(g.dir, 'auth.json'), new Date(0), new Date(0));
  const env = fakeGrokEnv(h.home);
  const a = new Acp({ env, cwd: h.home });
  await a.request('initialize', { protocolVersion: 1 });
  assert.ok(fs.statSync(path.join(g.dir, 'auth.json')).mtimeMs > 1000);
  const b = new Acp({ env, cwd: h.home });
  await b.request('initialize', { protocolVersion: 1 });
  a.eof();
  b.eof();
  await Promise.all([a.exited, b.exited]);
  const starts = readGrokStarts(g.dir);
  assert.equal(starts.starts.length, 2);
  assert.equal(starts.overlaps.length, 1);
  assert.equal(starts.ends.length, 2);
});

// ---------------------------------------------------------------------------------------------------------------
// ACP: exit 97 rules on the wire

const wireRules = [
  ['request before initialize', async (acp) => acp.request('_x.ai/billing', {}), false],
  ['authenticate', async (acp) => acp.request('authenticate', { methodId: 'grok.com' })],
  ['_x.ai/auth/get_url', async (acp) => acp.request('_x.ai/auth/get_url', {})],
  ['_x.ai/auth/submit_code', async (acp) => acp.request('_x.ai/auth/submit_code', { code: 'x' })],
  ['x.ai/auth/get_url (the docs spelling)', async (acp) => acp.request('x.ai/auth/get_url', {})],
  ['session/new without yoloMode', async (acp, cwd) => acp.request('session/new', { cwd, mcpServers: [], _meta: { sessionId: SID, autoMode: false } })],
  ['session/new without autoMode', async (acp, cwd) => acp.request('session/new', { cwd, mcpServers: [], _meta: { sessionId: SID, yoloMode: false } })],
  ['session/new with a string yoloMode', async (acp, cwd) => acp.request('session/new', { cwd, mcpServers: [], _meta: { yoloMode: 'false', autoMode: false } })],
  ['session/new without _meta', async (acp, cwd) => acp.request('session/new', { cwd, mcpServers: [] })],
  ['session/resume without the mode flags', async (acp, cwd) => acp.request('session/resume', { sessionId: SID, cwd, mcpServers: [] })],
  ['session/load without the mode flags', async (acp, cwd) => acp.request('session/load', { sessionId: SID, cwd, mcpServers: [], _meta: {} })],
  ['_meta.systemPromptOverride', async (acp, cwd) => acp.request('session/new', NEW(cwd, SID, { systemPromptOverride: 'x' }))],
  ['_meta.rules', async (acp, cwd) => acp.request('session/new', NEW(cwd, SID, { rules: [] }))],
  ['_meta.agentProfile', async (acp, cwd) => acp.request('session/new', NEW(cwd, SID, { agentProfile: '/tmp/p' }))],
  ['_meta.pluginDirs', async (acp, cwd) => acp.request('session/new', NEW(cwd, SID, { pluginDirs: [] }))],
  ['_meta.rules on a prompt', async (acp) => acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'x' }], _meta: { rules: [] } })],
  ['a notification carrying _meta.pluginDirs', async (acp) => acp.notify('session/cancel', { sessionId: SID, _meta: { pluginDirs: [] } })],
  ['session/load of an id the home does not have', async (acp, cwd) => acp.request('session/load', { sessionId: SID2, cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } })],
  ['session/resume of an id the home does not have', async (acp, cwd) => acp.request('session/resume', { sessionId: SID2, cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } })],
];
for (const [name, act, init = true] of wireRules) {
  await test(`exit 97 on the wire: ${name}`, async () => {
    const h = home();
    addGrokHome(h.home);
    const cwd = h.path('harbor');
    fs.mkdirSync(cwd);
    const log = h.path('l');
    const acp = new Acp({ env: fakeGrokEnv(h.home, { extra: { FAKE_GROK_LOG: log } }), cwd });
    if (init) await acp.request('initialize', { protocolVersion: 1 });
    void act(acp, cwd);
    const { code } = await acp.exited;
    assert.equal(code, 97);
    assert.equal(lastRule(log).event, 'rule_break');
  });
}

await test('exit 97: a permission answered with an option that was not offered', async () => {
  const a = await opened({ scenario: 'write', answer: () => ({ result: { outcome: { outcome: 'selected', optionId: 'allow-always' } } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'write it' }] });
  assert.equal((await a.acp.exited).code, 97);
  assert.match(lastRule(a.log).rule, /not offered/);
});

// A reply with no {outcome}: an empty result, and the -32603 AcpProcess sends when its onRequest handler throws (§5.4b).
for (const [name, reply] of [['an empty result', { result: {} }], ['a JSON-RPC error', { error: { code: -32603, message: 'x' } }]]) {
  await test(`exit 97: a permission answered with ${name}, not an {outcome}`, async () => {
    const a = await opened({ scenario: 'write', answer: () => reply });
    await a.acp.request('session/new', NEW(a.cwd, SID));
    void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'write it' }] });
    assert.equal((await a.acp.exited).code, 97);
    assert.match(lastRule(a.log).rule, /without \{outcome/);
  });
}

await test('exit 97: fs/read_text_file answered with anything but -32601 (fs_request)', async () => {
  const a = await opened({ scenario: 'fs_request', answer: () => ({ result: { content: 'x' } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'read' }] });
  assert.equal((await a.acp.exited).code, 97);
});

await test('fs_request answered -32601 ends the turn normally', async () => {
  const a = await opened({ scenario: 'fs_request', answer: (m) => ({ error: { code: -32601, message: `MuxCode does not handle ${m.method}` } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'read' }] });
  assert.equal(r.result.stopReason, 'end_turn');
  a.acp.eof();
  assert.equal((await a.acp.exited).code, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// ACP: sessions and turns

await test('session/new honours _meta.sessionId, writes the session folder, and the plain turn has TF 10.5\'s order', async () => {
  const a = await opened();
  const r = await a.acp.request('session/new', NEW(a.cwd, SID));
  assert.equal(r.result.sessionId, SID);
  assert.deepEqual(r.result.configOptions.map((o) => o.id), ['model', 'reasoning_effort']);
  const dir = path.join(a.g.dir, 'sessions', encodeURIComponent(a.cwd), SID);
  assert.ok(fs.existsSync(path.join(dir, 'summary.json')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')).info.cwd, a.cwd);
  await a.acp.until(() => a.acp.updates('model_changed').length, 'model_changed');
  const from = a.acp.frames.length;
  const p = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'there' }] });
  assert.equal(p.result.stopReason, 'end_turn');
  const order = a.acp.frames.slice(from).map((f) => f.params?.update?.sessionUpdate ?? f.method ?? 'result');
  assert.deepEqual(order, ['_x.ai/sessions/changed', '_x.ai/queue/changed', '_x.ai/queue/changed', '_x.ai/models/update', '_x.ai/settings/update',
    '_x.ai/announcements/update', 'agent_message_chunk', 'response_completed', 'turn_completed', '_x.ai/session/prompt_complete', '_x.ai/sessions/changed', 'result']);
  // Every session update is nested (TF 10.12).
  for (const f of a.acp.frames) if (f.method === 'session/update' || f.method === '_x.ai/session_notification') assert.equal(typeof f.params.update.sessionUpdate, 'string');
  assert.equal(a.acp.frames.find((f) => f.method === '_x.ai/sessions/changed').params.upserted[0].yolo, false);
  const persisted = readGrokUpdates(a.g.dir, SID).map((l) => `${l.method} ${l.params.update.sessionUpdate}`);
  assert.deepEqual(persisted, ['session/update user_message_chunk', 'session/update user_message_chunk', 'session/update agent_message_chunk',
    '_x.ai/session/update turn_completed']);
  assert.ok(Number.isInteger(readGrokUpdates(a.g.dir, SID)[0].timestamp) && readGrokUpdates(a.g.dir, SID)[0].timestamp < 1e11);
  a.acp.eof();
  assert.equal((await a.acp.exited).code, 0);
});

await test('session/new rejects a non-UUID sessionId; FAKE_GROK_OTHER_ID answers another id', async () => {
  const a = await opened({ env: { FAKE_GROK_OTHER_ID: SID2 } });
  const bad = await a.acp.request('session/new', NEW(a.cwd, 'not-a-uuid'));
  assert.equal(bad.error.code, -32602);
  const r = await a.acp.request('session/new', NEW(a.cwd, SID));
  assert.equal(r.result.sessionId, SID2);
  a.acp.eof();
  await a.acp.exited;
});

await test('a cwd encoded past 255 bytes gets a slug plus a hash and a .cwd file', async () => {
  const a = await opened({ cwdName: `berths-${'x'.repeat(240)}` });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const dir = grokSessionDirOf(a.g.dir, SID);
  assert.ok(dir);
  const cwdDir = path.dirname(dir);
  assert.notEqual(path.basename(cwdDir), encodeURIComponent(a.cwd));
  assert.equal(path.basename(cwdDir), grokCwdDirName(a.cwd));
  assert.ok(Buffer.byteLength(path.basename(cwdDir)) <= 255);
  assert.equal(fs.readFileSync(path.join(cwdDir, '.cwd'), 'utf8'), a.cwd);
  a.acp.eof();
  await a.acp.exited;
});

for (const [choice, expect] of [
  ['reject-once', { stopReason: 'cancelled', category: 'PermissionRejected', notRun: 'rejected', written: false }],
  ['allow-once', { stopReason: 'end_turn', written: true }],
  ['cancelled', { stopReason: 'cancelled', category: 'PermissionCancelled', notRun: 'cancelled', written: false }],
]) {
  await test(`write: the first agent request is id 0; ${choice}`, async () => {
    const seen = [];
    const answer = (m) => {
      seen.push(m);
      return { result: { outcome: choice === 'cancelled' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: choice } } };
    };
    const a = await opened({ scenario: 'write', answer });
    await a.acp.request('session/new', NEW(a.cwd, SID));
    const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'write probe.txt' }] });
    assert.equal(seen[0].id, 0);
    assert.equal(seen[0].method, 'session/request_permission');
    assert.deepEqual(seen[0].params.options.map((o) => o.optionId), ['allow-edits-session', 'allow-once', 'reject-once']);
    assert.equal(r.result.stopReason, expect.stopReason);
    assert.equal(r.result._meta.cancellationCategory, expect.category);
    assert.equal(fs.existsSync(path.join(a.cwd, 'probe.txt')), expect.written);
    const failed = a.acp.updates('tool_call_update').find((f) => f.params.update.status === 'failed');
    assert.equal(failed?.params.update._meta.toolNotRun, expect.notRun);
    const wire = readGrokWire(a.wire).find((l) => l.id === 0 && 'result' in l);
    assert.ok(wire, 'the answer to id 0 is on the wire');
    assert.equal(readGrokOutcomes(a.g.dir).length, 1);
    a.acp.eof();
    await a.acp.exited;
  });
}

await test('allow-edits-session is a session grant: the second write asks nothing', async () => {
  let asked = 0;
  const a = await opened({ scenario: 'write', answer: () => {
    asked++;
    return { result: { outcome: { outcome: 'selected', optionId: 'allow-edits-session' } } };
  } });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'one' }] });
  await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'two' }] });
  assert.equal(asked, 1);
  assert.equal(a.acp.updates('interaction_resolved').length, 2);
  a.acp.eof();
  await a.acp.exited;
});

await test('yoloMode true: no permission request, yolo reported in sessions/changed', async () => {
  let asked = 0;
  const a = await opened({ scenario: 'write', answer: () => { asked++; return { result: {} }; } });
  await a.acp.request('session/new', NEW(a.cwd, SID, { yoloMode: true }));
  const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'w' }] });
  assert.equal(r.result.stopReason, 'end_turn');
  assert.equal(asked, 0);
  assert.equal(a.acp.frames.find((f) => f.method === '_x.ai/sessions/changed').params.upserted[0].yolo, true);
  a.acp.eof();
  await a.acp.exited;
});

await test('bash: always-allow is written into the home\'s permission.toml (not a session grant)', async () => {
  const a = await opened({ scenario: 'bash', answer: () => ({ result: { outcome: { outcome: 'selected', optionId: 'always-allow' } } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
  assert.equal(r.result.stopReason, 'end_turn');
  assert.ok(fs.existsSync(path.join(a.g.dir, 'sessions', encodeURIComponent(a.cwd), 'permission.toml')));
  const statuses = a.acp.updates('tool_call_update').map((f) => f.params.update.status).filter(Boolean);
  assert.deepEqual(statuses, ['in_progress', 'completed']);
  a.acp.eof();
  await a.acp.exited;
});

await test('slow + session/cancel: turn_completed cancelled with MidTurnAbort', async () => {
  const a = await opened({ scenario: 'slow' });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const p = a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
  await a.acp.until(() => a.acp.updates('agent_message_chunk').length >= 2, 'chunks');
  a.acp.notify('session/cancel', { sessionId: SID });
  const r = await p;
  assert.equal(r.result.stopReason, 'cancelled');
  assert.equal(r.result._meta.cancellationCategory, 'MidTurnAbort');
  a.acp.eof();
  await a.acp.exited;
});

await test('limit and overload: the candidates, and billing at 100 / 40', async () => {
  for (const [scenario, pct, text] of [['limit', 100, /You’ve hit the rate limit/], ['overload', 40, /temporarily overloaded/]]) {
    const a = await opened({ scenario });
    await a.acp.request('session/new', NEW(a.cwd, SID));
    await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    assert.equal(a.acp.updates('retry_state')[0].params.update.is_rate_limited, true);
    assert.equal(a.acp.frames.find((f) => f.method === '_x.ai/session/prompt_complete').params.errorKind, 'rate_limited');
    assert.match(a.acp.updates('agent_message_chunk').map((f) => f.params.update.content.text).join(''), text);
    assert.equal((await a.acp.request('_x.ai/billing', {})).result.config.creditUsagePercent, pct);
    a.acp.eof();
    await a.acp.exited;
  }
});

await test('auth_lost: -32000 on the prompt; crash: exit 1 mid-turn', async () => {
  const a = await opened({ scenario: 'auth_lost' });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
  assert.equal(r.error.code, -32000);
  setGrokScenario(a.g.dir, 'crash');
  void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
  assert.equal((await a.acp.exited).code, 1);
});

await test('set_config_option: an object value is -32602; a string persists in the home', async () => {
  const a = await opened();
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const bad = await a.acp.request('session/set_config_option', { sessionId: SID, configId: 'reasoning_effort', value: { value: 'high' } });
  assert.equal(bad.error.code, -32602);
  const ok = await a.acp.request('session/set_config_option', { sessionId: SID, configId: 'model', value: 'grok-4.5' });
  assert.equal(ok.result.configOptions[0].currentValue, 'grok-4.5');
  assert.equal(fs.readFileSync(path.join(a.g.dir, '.fake-model'), 'utf8').trim(), 'grok-4.5');
  assert.equal((await a.acp.request('session/nope', {})).error.code, -32601);
  a.acp.eof();
  await a.acp.exited;
});

await test('GROK_CONFIG: session/new opens on its model and effort, persists nothing, and is not a leaked key', async () => {
  const a = await opened({ env: { GROK_CONFIG: JSON.stringify({ models: { default: 'grok-4.5', default_reasoning_effort: 'low' } }) } });
  const r = await a.acp.request('session/new', NEW(a.cwd, SID));
  assert.equal(r.result.configOptions.find((c) => c.id === 'model').currentValue, 'grok-4.5');
  assert.equal(r.result.configOptions.find((c) => c.id === 'reasoning_effort').currentValue, 'low');
  assert.equal(fs.existsSync(path.join(a.g.dir, '.fake-model')), false);
  assert.equal(fs.existsSync(path.join(a.g.dir, '.fake-effort')), false);
  assert.deepEqual(readGrokLog(a.log)[0].leakedKeys, []);
  a.acp.eof();
  await a.acp.exited;
  // Anything else in it is not MuxCode's overlay: a leaked key, and ignored.
  const b = await opened({ env: { GROK_CONFIG: JSON.stringify({ models: { default: 'grok-4.5' }, ui: { permission_mode: 'always-approve' } }) } });
  const r2 = await b.acp.request('session/new', NEW(b.cwd, SID));
  assert.equal(r2.result.configOptions.find((c) => c.id === 'model').currentValue, 'grok-4.7');
  assert.deepEqual(readGrokLog(b.log)[0].leakedKeys, ['GROK_CONFIG']);
  b.acp.eof();
  await b.acp.exited;
});

await test('resume needs the same cwd string; resume_unsupported; load replays with isReplay', async () => {
  const a = await opened();
  await a.acp.request('session/new', NEW(a.cwd, SID));
  await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'one' }] });
  const closed = await a.acp.request('session/close', { sessionId: SID });
  assert.deepEqual(closed.result, { _meta: { 'x.ai/closeOutcome': 'closed' } });
  assert.deepEqual(a.acp.frames.filter((f) => f.method === '_x.ai/sessions/changed').pop().params, { upserted: [], removed: [SID] });
  a.acp.eof();
  await a.acp.exited;

  const env = fakeGrokEnv(a.h.home);
  const b = new Acp({ env, cwd: a.cwd });
  await b.request('initialize', { protocolVersion: 1 });
  const other = await b.request('session/resume', { sessionId: SID, cwd: `${a.cwd}/.`, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
  assert.deepEqual([other.error.code, other.error.message], [-32603, 'Path not found.']);
  const resumed = await b.request('session/resume', { sessionId: SID, cwd: a.cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
  assert.ok(resumed.result.configOptions);
  assert.equal(b.frames.filter((f) => f.params?._meta?.isReplay).length, 0);
  assert.equal(b.updates('background_tasks').length, 1);
  b.eof();
  await b.exited;

  setGrokScenario(a.g.dir, 'resume_unsupported');
  const c = new Acp({ env, cwd: a.cwd });
  await c.request('initialize', { protocolVersion: 1 });
  const unsupported = await c.request('session/resume', { sessionId: SID, cwd: a.cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
  assert.equal(unsupported.error.code, -32601);
  const loaded = await c.request('session/load', { sessionId: SID, cwd: a.cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
  assert.ok(loaded.result.configOptions);
  const replayed = c.frames.filter((f) => f.params?._meta?.isReplay);
  assert.deepEqual(replayed.map((f) => f.params.update.sessionUpdate), ['user_message_chunk', 'agent_message_chunk', 'turn_completed', 'background_tasks']);
  assert.equal(replayed[0].params.update._meta.promptIndex, 0);   // in the update's own _meta, as persisted (TF 10.12)
  c.eof();
  await c.exited;
});

await test('parallel: the shell call asked first ends last; load replays each call where its last frame was, its _meta merged', async () => {
  const answers = [{ outcome: { outcome: 'selected', optionId: 'allow-once' } }, { outcome: { outcome: 'cancelled' } }];
  const a = await opened({ scenario: 'parallel', answer: (m) => (m.method === 'session/request_permission' ? { result: answers.shift() } : { error: { code: -32601, message: 'Method not found' } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  const r = await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'both' }] });
  assert.deepEqual([r.result.stopReason, r.result._meta.cancellationCategory], ['cancelled', 'PermissionCancelled']);
  const [shell, fetch] = a.acp.updates('tool_call').map((f) => f.params.update.toolCallId);
  assert.match(shell, /^call-[0-9a-f]{8}-0$/);
  assert.equal(fetch, shell.replace(/-0$/, '-1'));
  const ends = a.acp.updates('tool_call_update').filter((f) => f.params.update.status === 'completed' || f.params.update.status === 'failed');
  assert.deepEqual(ends.map((f) => [f.params.update.toolCallId, f.params.update.status]), [[fetch, 'failed'], [shell, 'completed']]);
  // The first update names the tool too, with its input; the shell's in_progress has no envelope _meta and is not persisted (TF 10.12).
  const firstUpdate = a.acp.updates('tool_call_update').find((f) => f.params.update.toolCallId === shell);
  assert.deepEqual(firstUpdate.params.update._meta['x.ai/tool'].input, { command: 'printf hi', description: 'Print hi' });
  assert.equal(a.acp.updates('tool_call_update').find((f) => f.params.update.status === 'in_progress').params._meta, undefined);
  const persisted = readGrokUpdates(a.g.dir, SID);
  assert.equal(persisted.some((l) => l.params.update.status === 'in_progress'), false);
  assert.ok(persisted.filter((l) => /^tool_call/.test(l.params.update.sessionUpdate)).every((l) => typeof l.params._meta.totalTokens === 'number'));
  a.acp.eof();
  await a.acp.exited;

  const b = new Acp({ env: fakeGrokEnv(a.h.home), cwd: a.cwd });
  await b.request('initialize', { protocolVersion: 1 });
  await b.request('session/load', { sessionId: SID, cwd: a.cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
  const replayed = b.updates('tool_call').filter((f) => f.params._meta?.isReplay);
  assert.deepEqual(replayed.map((f) => [f.params.update.toolCallId, f.params.update.status]), [[fetch, 'failed'], [shell, 'completed']]);
  const lastOf = (id) => persisted.filter((l) => l.params.update.toolCallId === id).pop().params._meta;
  assert.deepEqual(replayed.map((f) => f.params._meta.eventId), [lastOf(fetch).eventId, lastOf(shell).eventId]);
  assert.deepEqual(replayed[0].params.update._meta, {
    'x.ai/tool': { version: 1, name: 'web_fetch', kind: 'web_fetch', namespace: 'grok_build', label: 'Fetch', read_only: true }, toolNotRun: 'cancelled',
  });
  assert.equal(replayed[1].params.update._meta['x.ai/tool'].input, undefined);
  assert.deepEqual(replayed[1].params.update.rawInput, { command: 'printf hi', block_until_ms: 30000, description: 'Print hi', variant: 'Bash', is_background: false });
  b.eof();
  await b.exited;
});

await test('stdin EOF with a permission pending: the call is persisted as failed, nothing more is written, exit 0', async () => {
  const a = await opened({ scenario: 'write', answer: () => undefined });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'w' }] });
  await a.acp.until(() => a.acp.frames.some((f) => f.method === 'session/request_permission'), 'the permission request');
  const count = a.acp.frames.length;
  a.acp.eof();
  assert.equal((await a.acp.exited).code, 0);
  assert.equal(a.acp.frames.length, count);
  const last = readGrokUpdates(a.g.dir, SID).pop();
  assert.equal(last.params.update.status, 'failed');
  assert.match(last.params.update.content[0].content.text, /Failed to request permission from user/);
});

await test('SIGTERM with a permission pending: the same, exit 143', async () => {
  const a = await opened({ scenario: 'write', answer: () => undefined });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  void a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'w' }] });
  await a.acp.until(() => a.acp.frames.some((f) => f.method === 'session/request_permission'), 'the permission request');
  a.acp.child.kill('SIGTERM');
  assert.equal((await a.acp.exited).code, 143);
  assert.equal(readGrokUpdates(a.g.dir, SID).pop().params.update.status, 'failed');
});

await test('FAKE_GROK_NESTING=flat puts the kind beside sessionId, for every session update (decoder tests only)', async () => {
  const a = await opened({ scenario: 'write', env: { FAKE_GROK_NESTING: 'flat' }, answer: () => ({ result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } }) });
  await a.acp.request('session/new', NEW(a.cwd, SID));
  // write: the permission's pending_interaction / interaction_resolved; title: session_summary_generated; limit: retry_state;
  // every turn: response_completed and turn_completed.
  for (const scenario of ['write', 'title', 'limit']) {
    setGrokScenario(a.g.dir, scenario);
    await a.acp.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: scenario }] });
  }
  const chunk = a.acp.frames.find((f) => f.params?.sessionUpdate === 'agent_message_chunk');
  assert.ok(chunk && chunk.params.update === undefined);
  const xai = a.acp.frames.filter((f) => f.method === '_x.ai/session_notification');
  const kinds = new Set(xai.map((f) => f.params.sessionUpdate));
  for (const kind of ['pending_interaction', 'interaction_resolved', 'session_summary_generated', 'retry_state', 'response_completed', 'turn_completed']) {
    assert.ok(kinds.has(kind), kind);
  }
  assert.deepEqual(a.acp.frames.filter((f) => f.params?.update !== undefined).map((f) => f.method), []);
  a.acp.eof();
  await a.acp.exited;
});

// ---------------------------------------------------------------------------------------------------------------

for (const c of cleanups) c();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
