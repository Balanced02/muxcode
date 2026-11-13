#!/usr/bin/env node
// Smoke test for fake-claude.mjs. Plain node, no deps:  node tests/fixtures/fake-claude.smoke.mjs
// Everything runs in temp HOMEs under os.tmpdir(); real profiles are never touched.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  FAKE_CLAUDE_BIN,
  addProfile,
  fakeClaudeEnv,
  listTranscripts,
  makeTempDir,
  makeTempHome,
  makeUsage,
  projectSlug,
  readInvocationLog,
  readJsonl,
  setAuthFailure,
  setScenario,
  setUsage,
  stripOsc8,
  writeBrowserCapture,
  writeDefaultProfile,
  writeTranscript,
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

// ---------------------------------------------------------------------------------------------------------------
// tiny process driver

class Fake {
  /** `stateEvents` (default on): the env opts in to session_state_changed (TF 5.3), which `turn()` waits for; MuxCode's never does. */
  constructor(args, { env, cwd, stdin = 'pipe', stateEvents = true }) {
    const childEnv = stateEvents ? { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', ...env } : env;
    this.child = spawn(FAKE_CLAUDE_BIN, args, { env: childEnv, cwd, stdio: [stdin, 'pipe', 'pipe'] });
    this.frames = [];
    this.stdout = '';
    this.stderr = '';
    this.buf = '';
    this.waiters = new Set();
    this.nextId = 0;
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (d) => {
      this.stdout += d;
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        try {
          this.frames.push(JSON.parse(line));
        } catch {
          /* text output */
        }
      }
      this.poke();
    });
    this.child.stderr.on('data', (d) => {
      this.stderr += d;
      this.poke();
    });
    this.exited = new Promise((resolve) => this.child.on('exit', (code, signal) => resolve({ code, signal })));
    this.exited.then(() => this.poke());
    this.child.stdin?.on('error', () => {});
  }
  poke() {
    for (const w of [...this.waiters]) w();
  }
  until(check, label, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const tryIt = () => {
        if (done) return;
        const v = check();
        if (v) {
          done = true;
          this.waiters.delete(tryIt);
          clearTimeout(timer);
          clearInterval(poll);
          resolve(v);
        }
      };
      const poll = setInterval(tryIt, 25);
      const timer = setTimeout(() => {
        done = true;
        clearInterval(poll);
        this.waiters.delete(tryIt);
        reject(new Error(`timeout waiting for ${label}\nstdout tail: ${this.stdout.slice(-800)}\nstderr: ${this.stderr.slice(-800)}`));
      }, timeoutMs);
      this.waiters.add(tryIt);
      tryIt();
    });
  }
  frame(pred, label, from = 0, timeoutMs) {
    return this.until(() => this.frames.slice(from).find(pred), label, timeoutMs);
  }
  send(obj) {
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }
  async request(subtype, payload = {}) {
    const request_id = `req-${++this.nextId}`;
    this.send({ type: 'control_request', request_id, request: { subtype, ...payload } });
    const f = await this.frame((x) => x.type === 'control_response' && x.response?.request_id === request_id, `control_response ${subtype}`);
    return f.response;
  }
  sendUser(text) {
    this.send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
  }
  /** Sends a user frame; resolves with the frames of that turn, up to and including session_state_changed idle. */
  async turn(text, timeoutMs) {
    const from = this.frames.length;
    this.sendUser(text);
    await this.frame((f) => f.type === 'system' && f.subtype === 'session_state_changed' && f.state === 'idle', `idle after "${text}"`, from, timeoutMs);
    return this.frames.slice(from);
  }
  close() {
    this.child.stdin.end();
  }
  async closeAndWait() {
    this.close();
    return this.exited;
  }
}

function run(args, { env, cwd, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(FAKE_CLAUDE_BIN, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

const SESSION_ARGS = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'];
const sessionArgs = (...extra) => [...SESSION_ARGS, '--permission-mode', 'default', ...extra];

function tempHome() {
  const h = makeTempHome();
  cleanups.push(h.cleanup);
  return h.home;
}
function project(home, name = 'proj') {
  const dir = path.join(home, 'code', name);
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync.native(dir);
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const exists = (p) => fs.existsSync(p);
const types = (frames) => frames.map((f) => (f.type === 'system' ? `system/${f.subtype}` : f.type === 'stream_event' ? `stream_event/${f.event.type}` : f.type));

// ---------------------------------------------------------------------------------------------------------------

await test('--version', async () => {
  const home = tempHome();
  const r = await run(['--version'], { env: fakeClaudeEnv(home) });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '2.1.322 (Claude Code)\n');
});

await test('auth status: signed out, signed in, custom dir, --text, logged-out marker', async () => {
  const home = tempHome();
  let r = await run(['auth', 'status'], { env: fakeClaudeEnv(home), cwd: home });
  assert.equal(r.code, 1);
  let s = JSON.parse(r.stdout);
  assert.deepEqual(s, {
    loggedIn: false,
    authMethod: 'none',
    apiProvider: 'firstParty',
    analyticsDisabled: false,
    projectsDirectory: path.join(home, '.claude', 'projects'),
    configDirectory: path.join(home, '.claude'),
    loginExpiresAt: null,   // 2.1.318+ (TF 1.6): always there, null with no claude.ai login to date
  });
  r = await run(['auth', 'status', '--text'], { env: fakeClaudeEnv(home), cwd: home });
  assert.equal(r.code, 1);
  assert.equal(r.stdout, 'Not logged in. Run claude auth login to authenticate.\n');

  const personal = writeDefaultProfile(home, { account: { email: 'me@personal.example', orgType: 'claude_max' } });
  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home), cwd: home });
  assert.equal(r.code, 0);
  s = JSON.parse(r.stdout);
  assert.equal(s.loggedIn, true);
  assert.equal(s.authMethod, 'claude.ai');
  assert.equal(s.email, 'me@personal.example');
  assert.equal(s.orgId, personal.oauthAccount.organizationUuid);
  assert.equal(s.orgName, "me@personal.example's Organization");
  assert.equal(s.subscriptionType, 'max');
  assert.equal(s.apiKeySource, undefined);
  assert.equal(s.loginExpiresAt, '2099-06-15T12:00:00.000Z', 'the fixed placeholder end of a claude.ai login');
  fs.writeFileSync(path.join(personal.dir, '.fake-login-expires-at'), '2026-12-09T15:45:00.000Z\n');
  assert.equal(JSON.parse((await run(['auth', 'status'], { env: fakeClaudeEnv(home), cwd: home })).stdout).loginExpiresAt, '2026-12-09T15:45:00.000Z');
  fs.writeFileSync(path.join(personal.dir, '.fake-login-expires-at'), 'none\n');
  assert.equal(JSON.parse((await run(['auth', 'status'], { env: fakeClaudeEnv(home), cwd: home })).stdout).loginExpiresAt, null);
  fs.rmSync(path.join(personal.dir, '.fake-login-expires-at'));
  // 2.1.318's ended login (TF 1.6): the CLI blanked the stored login, so it reads signed out and undated, exit 1.
  setAuthFailure(personal.dir, 'time_limit');
  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home), cwd: home });
  assert.equal(r.code, 1);
  s = JSON.parse(r.stdout);
  assert.deepEqual([s.loggedIn, s.authMethod, s.loginExpiresAt, s.email], [false, 'none', null, undefined]);
  setAuthFailure(personal.dir, null);

  const work = addProfile(home, 'work', { account: { email: 'me@work.example', orgType: 'claude_team', orgName: 'Work Ltd' } });
  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd: home });
  assert.equal(r.code, 0);
  s = JSON.parse(r.stdout);
  assert.equal(s.email, 'me@work.example');
  assert.equal(s.subscriptionType, 'team');
  assert.equal(s.configDirectory, work.dir);

  r = await run(['auth', 'status', '--text'], { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd: home });
  assert.match(r.stdout, /Email: me@work\.example/);

  fs.writeFileSync(path.join(work.dir, '.fake-logged-out'), '');
  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd: home });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).loggedIn, false);

  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home, { extra: { ANTHROPIC_API_KEY: 'FAKE' } }), cwd: home });
  s = JSON.parse(r.stdout);
  assert.equal(s.apiKeySource, 'ANTHROPIC_API_KEY');
  assert.equal(s.subscriptionType, null);
  assert.equal(s.authMethod, 'claude.ai', 'stored creds + ANTHROPIC_API_KEY still read claude.ai (TF 1.5)');

  // A key alone (no stored creds) still counts as logged in: auth status is a local presence check (TF 1.6).
  r = await run(['auth', 'status'], { env: fakeClaudeEnv(home, { configDir: work.dir, extra: { ANTHROPIC_API_KEY: 'FAKE' } }), cwd: home });
  s = JSON.parse(r.stdout);
  assert.equal(r.code, 0);
  assert.equal(s.loggedIn, true);
  assert.equal(s.authMethod, 'api_key');
  assert.equal(s.email, undefined);
});

await test('auth login: BROWSER capture + auto complete writes oauthAccount', async () => {
  const home = tempHome();
  const dir = path.join(home, '.claude-new');
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ keepMe: 1 }));
  fs.writeFileSync(path.join(dir, '.fake-logged-out'), '');
  setAuthFailure(dir, 'time_limit');                   // a login 2.1.318 ended: the new one replaces it (TF 1.6)
  const browser = writeBrowserCapture(path.join(home, 'login'));
  const env = fakeClaudeEnv(home, {
    configDir: dir,
    extra: { BROWSER: browser.script, FAKE_LOGIN_AUTO_COMPLETE_MS: '300', FAKE_LOGIN_EMAIL: 'added@example.com' },
  });
  const p = new Fake(['auth', 'login', '--claudeai', '--email', 'hint@example.com'], { env, cwd: home });
  await p.until(() => p.stdout.includes('Paste code here if prompted > '), 'prompt');
  const lines = p.stdout.split('\n');
  assert.equal(lines[0], 'Opening browser to sign in…');
  const manual = stripOsc8(p.stdout).match(/If the browser didn't open, visit: (\S+)/)[1];
  assert.equal(stripOsc8(p.stdout), p.stdout, 'no OSC-8 without triggers');
  assert.ok(p.stdout.endsWith('Paste code here if prompted > ') || p.stdout.includes('Login successful.'));
  const mu = new URL(manual);
  assert.equal(mu.origin + mu.pathname, 'https://claude.com/cai/oauth/authorize');
  assert.equal(mu.searchParams.get('code'), 'true');
  assert.equal(mu.searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
  assert.equal(mu.searchParams.get('redirect_uri'), 'https://platform.claude.com/oauth/code/callback');
  assert.equal(mu.searchParams.get('login_hint'), 'hint@example.com');
  assert.match(manual, /scope=org%3Acreate_api_key\+user%3Aprofile/);
  await p.until(() => exists(browser.urlFile) && fs.readFileSync(browser.urlFile, 'utf8').includes('\n'), 'browser url file');
  const auto = new URL(fs.readFileSync(browser.urlFile, 'utf8').trim());
  assert.match(auto.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+\/callback$/);
  assert.equal(auto.searchParams.get('state'), mu.searchParams.get('state'));
  assert.equal(auto.searchParams.get('code_challenge'), mu.searchParams.get('code_challenge'));
  const { code } = await p.exited;
  assert.equal(code, 0);
  assert.match(p.stdout, /Login successful\.\n$/);
  const gc = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
  assert.equal(gc.keepMe, 1);
  assert.equal(gc.oauthAccount.emailAddress, 'added@example.com');
  assert.equal(gc.oauthAccount.organizationType, 'claude_max');
  assert.match(gc.oauthAccount.accountUuid, /^[0-9a-f-]{36}$/);
  assert.ok(!exists(path.join(dir, '.fake-logged-out')));
  assert.ok(!exists(path.join(dir, '.fake-auth-failure')));
  const st = await run(['auth', 'status'], { env: fakeClaudeEnv(home, { configDir: dir }), cwd: home });
  assert.equal(st.code, 0);
});

await test('auth login: stdin code (invalid, then valid), bad code, callback without code, OSC-8', async () => {
  const home = tempHome();
  const dir = path.join(home, '.claude-x');
  fs.mkdirSync(dir);
  let p = new Fake(['auth', 'login', '--claudeai'], { env: fakeClaudeEnv(home, { configDir: dir, extra: { TERM_PROGRAM: 'iTerm.app' } }), cwd: home });
  await p.until(() => p.stdout.includes('Paste code here'), 'prompt');
  assert.ok(p.stdout.includes('\x1b]8;;https://claude.com/cai/oauth/authorize'), 'OSC-8 wrapper present');
  assert.match(stripOsc8(p.stdout), /visit: https:\/\/claude\.com\/cai\/oauth\/authorize\?\S+\n/);
  p.child.stdin.write('nohash\n');
  await p.until(() => p.stderr.includes('Invalid code. Please make sure the full code was copied.'), 'invalid code');
  p.child.stdin.write('abc123#whatever\n');
  let r = await p.exited;
  assert.equal(r.code, 0);
  assert.match(p.stdout, /Login successful\./);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).oauthAccount.emailAddress, 'new.user@example.com');

  p = new Fake(['auth', 'login'], { env: fakeClaudeEnv(home, { configDir: dir }), cwd: home });
  await p.until(() => p.stdout.includes('Paste code here'), 'prompt');
  p.child.stdin.write('badcode#x\n');
  r = await p.exited;
  assert.equal(r.code, 1);
  assert.match(p.stderr, /Login failed: Request failed with status code 400/);

  const browser = writeBrowserCapture(path.join(home, 'login'), 'b2.sh');
  p = new Fake(['auth', 'login'], { env: fakeClaudeEnv(home, { configDir: dir, extra: { BROWSER: browser.script } }), cwd: home });
  await p.until(() => exists(browser.urlFile) && fs.readFileSync(browser.urlFile, 'utf8').endsWith('\n'), 'browser url');
  const auto = new URL(fs.readFileSync(browser.urlFile, 'utf8').trim());
  const cb = new URL(auto.searchParams.get('redirect_uri'));
  cb.hostname = '127.0.0.1';
  const res404 = await fetch(new URL('/nope', cb));
  assert.equal(res404.status, 404);
  const res = await fetch(`${cb}?state=${auto.searchParams.get('state')}`);
  assert.equal(res.status, 400);
  assert.equal(await res.text(), 'Authorization code not found');
  r = await p.exited;
  assert.equal(r.code, 1);
  assert.match(p.stderr, /Login failed: No authorization code received/);

  // callback with code + state completes
  p = new Fake(['auth', 'login'], { env: fakeClaudeEnv(home, { configDir: dir, extra: { BROWSER: browser.script, FAKE_LOGIN_EMAIL: 'cb@example.com' } }), cwd: home });
  fs.rmSync(browser.urlFile);
  await p.until(() => exists(browser.urlFile) && fs.readFileSync(browser.urlFile, 'utf8').endsWith('\n'), 'browser url 2');
  const auto2 = new URL(fs.readFileSync(browser.urlFile, 'utf8').trim());
  const cb2 = new URL(auto2.searchParams.get('redirect_uri'));
  cb2.hostname = '127.0.0.1';
  const ok = await fetch(`${cb2}?code=goodcode&state=${auto2.searchParams.get('state')}`);
  assert.equal(ok.status, 200);
  r = await p.exited;
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).oauthAccount.emailAddress, 'cb@example.com');

  r = await run(['auth', 'logout'], { env: fakeClaudeEnv(home, { configDir: dir }), cwd: home });
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).oauthAccount, undefined);
});

// shared state for the resume/fork chain
const chain = {};

await test('stream-json session: initialize, get_usage, turn, sessions/<pid>.json, close stdin -> exit 0', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home, { account: { email: 'me@personal.example' } });
  const cwd = project(home);
  const logFile = path.join(home, 'invocations.jsonl');
  const sid = crypto.randomUUID();
  const env = fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_LOG: logFile, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', ANTHROPIC_BASE_URL: 'http://leak' } });
  const p = new Fake(sessionArgs('--model', 'haiku', '--session-id', sid, '--include-partial-messages'), { env, cwd });

  const init = await p.request('initialize');
  assert.equal(init.subtype, 'success');
  assert.deepEqual(init.response.account, { apiProvider: 'firstParty', email: 'me@personal.example', organization: "me@personal.example's Organization", subscriptionType: 'Claude Max' });
  assert.ok(init.response.models.length >= 3);
  assert.ok(Array.isArray(init.response.commands));
  assert.equal(init.response.current_permission_mode, 'default');

  const usage = await p.request('get_usage', { skip_behaviors: true });
  assert.equal(usage.response.rate_limits.five_hour.utilization, 12);
  assert.equal(usage.response.rate_limits.seven_day.utilization, 40);
  assert.ok(Date.parse(usage.response.rate_limits.five_hour.resets_at.replace('000+00:00', 'Z')) > Date.now());
  assert.match(usage.response.rate_limits.five_hour.resets_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}\+00:00$/);
  assert.equal(usage.response.rate_limits.extra_usage.is_enabled, false);
  assert.ok(Array.isArray(usage.response.rate_limits.limits));
  assert.equal(JSON.parse(fs.readFileSync(personal.globalConfigPath, 'utf8')).cachedUsageUtilization.accountUuid, personal.oauthAccount.accountUuid);

  const liveFile = path.join(home, '.claude', 'sessions', `${p.child.pid}.json`);
  const live = JSON.parse(fs.readFileSync(liveFile, 'utf8'));
  assert.equal(live.sessionId, sid);
  assert.equal(live.cwd, cwd);
  assert.equal(live.kind, 'sdk');

  const frames = await p.turn('Hello there. Remember the codeword PINEAPPLE42 for later.');
  const t = types(frames);
  const sysInit = frames.find((f) => f.type === 'system' && f.subtype === 'init');
  assert.equal(sysInit.session_id, sid);
  assert.equal(sysInit.cwd, cwd);
  assert.equal(sysInit.model, 'claude-haiku-5-5');   // the id the alias runs, as the real CLI names it (TF 5.6)
  assert.equal(sysInit.permissionMode, 'default');
  assert.equal(sysInit.apiKeySource, 'none');
  assert.equal(sysInit.claude_code_version, '2.1.322');
  assert.equal(sysInit.original_cwd, cwd);
  assert.deepEqual(sysInit.additional_directories, []);
  assert.equal(init.response.claude_code_version, '2.1.322');
  assert.equal(sysInit.memory_paths.auto, `${path.join(home, '.claude', 'projects', projectSlug(cwd), 'memory')}/`);
  assert.ok(t.includes('rate_limit_event'));
  const rle = frames.find((f) => f.type === 'rate_limit_event').rate_limit_info;
  assert.equal(rle.status, 'allowed');
  assert.equal(rle.unifiedWindows.five_hour.utilization, 0.12);
  assert.ok(rle.unifiedWindows.seven_day.resetsAt > Date.now() / 1000);
  assert.ok(t.includes('stream_event/content_block_delta'));
  assert.ok(t.indexOf('system/session_state_changed') < t.indexOf('system/init'));
  const assistant = frames.filter((f) => f.type === 'assistant');
  assert.equal(assistant.length, 1);
  assert.match(assistant[0].message.content[0].text, /Echo: Hello there/);
  const result = frames.find((f) => f.type === 'result');
  assert.equal(result.subtype, 'success');
  assert.equal(result.is_error, false);
  assert.equal(result.session_id, sid);
  assert.equal(typeof result.duration_ms, 'number');
  assert.ok(result.total_cost_usd > 0);
  for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) assert.equal(typeof result.usage[k], 'number');
  assert.equal(t[t.length - 1], 'system/session_state_changed');

  const transcript = path.join(home, '.claude', 'projects', projectSlug(cwd), `${sid}.jsonl`);
  assert.ok(exists(transcript));
  const raw = fs.readFileSync(transcript, 'utf8');
  assert.ok(!raw.includes('": "'), 'compact JSON');
  const recs = readJsonl(transcript);
  const user = recs.find((r) => r.type === 'user');
  const asst = recs.find((r) => r.type === 'assistant');
  assert.equal(user.parentUuid, null);
  assert.equal(asst.parentUuid, user.uuid);
  assert.equal(asst.uuid, assistant[0].uuid);
  assert.equal(user.sessionId, sid);
  assert.equal(user.cwd, cwd);
  assert.equal(user.version, '2.1.322');
  assert.equal(user.entrypoint, 'sdk-ts');

  const { code } = await p.closeAndWait();
  assert.equal(code, 0);
  assert.ok(!exists(liveFile), 'sessions/<pid>.json removed');

  const log = readInvocationLog(logFile);
  assert.equal(log.length, 1);
  assert.equal(log[0].CLAUDE_CONFIG_DIR, null);
  assert.equal(log[0].hasUser, true);
  assert.equal(log[0].hasHome, true);
  // The smoke driver's own opt-in to session_state_changed counts as leaked: a MuxCode child never carries it (buildChildEnv, TF 5.3).
  assert.deepEqual(log[0].leakedKeys, ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS']);
  assert.equal(log[0].CLAUDE_CODE_ENTRYPOINT, 'sdk-ts');
  assert.ok(log[0].argv.includes('--permission-mode'));

  Object.assign(chain, { home, cwd, sid, transcript });
});

await test('resume by id in the same profile: same session id, appends in place, codeword recall, switch-cost tokens', async () => {
  assert.ok(chain.sid, 'depends on previous test');
  const { home, cwd, sid, transcript } = chain;
  const before = readJsonl(transcript).length;
  const p = new Fake(sessionArgs('--resume', sid), { env: fakeClaudeEnv(home), cwd });
  const frames = await p.turn('What was the codeword?');
  assert.equal(frames.find((f) => f.subtype === 'init').session_id, sid);
  const result = frames.find((f) => f.type === 'result');
  assert.equal(result.result, 'The codeword is PINEAPPLE42.');
  assert.equal(result.usage.cache_creation_input_tokens, 9485);
  const frames2 = await p.turn('And again?');
  assert.ok(frames2.find((f) => f.type === 'result').usage.cache_creation_input_tokens < 9485);
  assert.equal((await p.closeAndWait()).code, 0);
  assert.equal(readJsonl(transcript).filter((r) => r.uuid).length, before - 1 + 4, 'chain grew by 4 records');
  assert.equal(listTranscripts(path.join(home, '.claude')).length, 1);
});

await test('fork into a second config dir via absolute path with --fork-session --session-id', async () => {
  assert.ok(chain.sid, 'depends on previous test');
  const { home, cwd, sid, transcript } = chain;
  const work = addProfile(home, 'work', { account: { email: 'me@work.example', orgType: 'claude_team', orgName: 'Work Ltd' } });
  const srcHash = sha(transcript);
  const newSid = crypto.randomUUID();
  const p = new Fake(sessionArgs('--resume', transcript, '--fork-session', '--session-id', newSid, '--model', 'sonnet'), { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd });
  const init = await p.request('initialize');
  assert.equal(init.response.account.email, 'me@work.example');
  assert.equal(init.response.account.subscriptionType, 'Claude Team');
  assert.equal(JSON.parse(fs.readFileSync(path.join(work.dir, 'sessions', `${p.child.pid}.json`), 'utf8')).sessionId, newSid);
  const frames = await p.turn('Continue from where you left off. What was the codeword?');
  const sysInit = frames.find((f) => f.subtype === 'init');
  assert.equal(sysInit.session_id, newSid);
  assert.ok(sysInit.memory_paths.auto.startsWith(work.dir + path.sep));
  const result = frames.find((f) => f.type === 'result');
  assert.equal(result.result, 'The codeword is PINEAPPLE42.');
  assert.equal(result.session_id, newSid);
  assert.equal(result.usage.cache_creation_input_tokens, 9485);
  assert.equal((await p.closeAndWait()).code, 0);

  assert.equal(sha(transcript), srcHash, 'source untouched');
  const forked = path.join(work.dir, 'projects', projectSlug(cwd), `${newSid}.jsonl`);
  assert.ok(exists(forked));
  const srcChain = readJsonl(transcript).filter((r) => r.uuid);
  const recs = readJsonl(forked).filter((r) => r.uuid);
  assert.ok(recs.every((r) => r.sessionId === newSid && r.cwd === cwd));
  assert.deepEqual(recs.slice(0, srcChain.length).map((r) => r.uuid), srcChain.map((r) => r.uuid), 'uuids kept');
  assert.ok(recs.some((r) => r.type === 'attachment' && r.attachment.type === 'session_context' && r.attachment.context.userEmail === 'me@work.example'));
  assert.ok(!exists(path.join(home, '.claude', 'projects', projectSlug(cwd), `${newSid}.jsonl`)));
});

await test('resume by absolute path without fork appends in place; renamed basename writes <sid>.jsonl', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const work = addProfile(home, 'work', { account: { email: 'w@example.com', orgType: 'claude_team', orgName: 'W' } });
  const cwd = project(home);
  const t = writeTranscript(path.join(home, '.claude'), { cwd, turns: [{ user: 'The codeword is KIWI', assistant: 'ok' }] });
  let p = new Fake(sessionArgs('--resume', t.path), { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd });
  let frames = await p.turn('codeword please?');
  assert.equal(frames.find((f) => f.type === 'result').result, 'The codeword is KIWI.');
  assert.equal(frames.find((f) => f.subtype === 'init').session_id, t.sessionId);
  await p.closeAndWait();
  assert.ok(readJsonl(t.path).length > t.records.length + 1);
  assert.equal(listTranscripts(work.dir).length, 0, 'no transcript under the current profile');

  const renamed = path.join(path.dirname(t.path), 'renamed.jsonl');
  fs.copyFileSync(t.path, renamed);
  fs.rmSync(t.path);
  const renamedHash = sha(renamed);
  p = new Fake(sessionArgs('--resume', renamed), { env: fakeClaudeEnv(home), cwd });
  frames = await p.turn('hi');
  await p.closeAndWait();
  assert.equal(sha(renamed), renamedHash);
  assert.ok(exists(t.path), 'dirname/<sid>.jsonl created');
});

await test('limit_on_first_turn: rate_limit_event rejected, synthetic assistant, 429 result, JSONL quotaLimits', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'limit_on_first_turn');
  const fiveReset = Date.now() + 90 * 60e3;
  setUsage(personal.dir, makeUsage({ fiveHour: 97, fiveHourResetsAt: fiveReset }));
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const frames = await p.turn('hello');
  const rle = frames.find((f) => f.type === 'rate_limit_event').rate_limit_info;
  assert.equal(rle.status, 'rejected');
  assert.equal(rle.rateLimitType, 'five_hour');
  assert.equal(rle.resetsAt, Math.floor(fiveReset / 1000));
  assert.equal(rle.isUsingOverage, false);
  assert.equal(rle.unifiedWindows.five_hour.utilization, 1);
  const a = frames.find((f) => f.type === 'assistant');
  assert.equal(a.error, 'rate_limit');
  assert.equal(a.message.model, '<synthetic>');
  assert.equal(a.message.content[0].text, "You've hit your 5-hour limit · resets 3pm (UTC)");
  assert.equal(a.isApiErrorMessage, undefined, 'no isApiErrorMessage on the wire');
  const r = frames.find((f) => f.type === 'result');
  assert.equal(r.subtype, 'success');
  assert.equal(r.is_error, true);
  assert.equal(r.api_error_status, 429);
  assert.equal(r.terminal_reason, 'api_error');
  assert.equal(r.result, a.message.content[0].text);
  const sid = frames.find((f) => f.subtype === 'init').session_id;
  const recs = readJsonl(path.join(personal.dir, 'projects', projectSlug(cwd), `${sid}.jsonl`));
  const lim = recs.find((x) => x.isApiErrorMessage);
  assert.equal(lim.error, 'rate_limit');
  assert.equal(lim.apiErrorStatus, 429);
  assert.deepEqual([lim.quotaLimits.status, lim.quotaLimits.rateLimitType, lim.quotaLimits.resetsAt], ['rejected', 'five_hour', Math.floor(fiveReset / 1000)]);
  assert.equal(p.child.exitCode, null, 'stays alive after a limit');
  const u = await p.request('get_usage');
  assert.equal(u.response.rate_limits.five_hour.utilization, 100);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('limit_after_n: first turn ok, second limited (seven_day via FAKE_CLAUDE_LIMIT_TYPE)', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_SCENARIO: 'limit_after_n', FAKE_CLAUDE_LIMIT_TYPE: 'seven_day' } }), cwd });
  const f1 = await p.turn('one');
  assert.equal(f1.find((f) => f.type === 'result').is_error, false);
  const f2 = await p.turn('two');
  const r = f2.find((f) => f.type === 'result');
  assert.equal(r.api_error_status, 429);
  assert.equal(f2.find((f) => f.type === 'rate_limit_event').rate_limit_info.rateLimitType, 'seven_day');
  assert.match(r.result, /weekly limit/);
  await p.closeAndWait();
});

await test('todo: TodoWrite tool_use + successful tool_result + reply, recorded in the transcript', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'todo');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const frames = await p.turn('plan the work');
  const toolUse = frames.filter((f) => f.type === 'assistant').flatMap((f) => f.message.content).find((b) => b.type === 'tool_use');
  assert.equal(toolUse.name, 'TodoWrite');
  assert.deepEqual(toolUse.input.todos.map((t) => t.status), ['completed', 'in_progress', 'pending']);
  const result = frames.find((f) => f.type === 'user');
  assert.equal(result.message.content[0].tool_use_id, toolUse.id);
  assert.equal(result.message.content[0].is_error, undefined);
  assert.deepEqual(result.tool_use_result.newTodos, toolUse.input.todos);
  const r = frames.find((f) => f.type === 'result');
  assert.equal(r.is_error, false);
  assert.equal(r.num_turns, 2);
  const sid = frames.find((f) => f.subtype === 'init').session_id;
  const recs = readJsonl(path.join(personal.dir, 'projects', projectSlug(cwd), `${sid}.jsonl`));
  assert.ok(recs.some((x) => x.type === 'user' && x.toolUseResult?.newTodos?.length === 3));
  await p.closeAndWait();
});

await test('permission flags (TF 5.5): the ask carries them as 2.1.292 does, keeps its suggestions, and the CLI strip spares setMode', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'permission');
  const flagsFile = path.join(personal.dir, '.fake-permission-flags');
  fs.writeFileSync(flagsFile, 'default_to_no');
  const cwd = project(home);
  const log = path.join(home, 'permission-answers.jsonl');
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_PERMISSIONS_LOG: log, FAKE_CLAUDE_PERMISSION_FLAGS: 'safety' } }), cwd });
  await p.request('initialize');

  // default_to_no comes with suppress and requires_user_interaction; the suggestions are not filtered by the flag.
  let from = p.frames.length;
  p.sendUser('write a file');
  let req = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'can_use_tool', from);
  assert.equal(req.request.suppress_always_allow_rule, true);
  assert.equal(req.request.default_to_no, true);
  assert.equal(req.request.requires_user_interaction, true);
  assert.equal(req.request.classifier_approvable, undefined, 'the file beats FAKE_CLAUDE_PERMISSION_FLAGS');
  assert.deepEqual(req.request.permission_suggestions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  // The CLI's own strip drops only the whole-tool allow rule for the asked tool: setMode still applies.
  const updates = [
    { type: 'addRules', rules: [{ toolName: 'Write' }, { toolName: 'Bash', ruleContent: 'echo probe:*' }], behavior: 'allow', destination: 'localSettings' },
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
  ];
  p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { behavior: 'allow', updatedInput: req.request.input, updatedPermissions: updates, toolUseID: req.request.tool_use_id } } });
  await p.frame((f) => f.type === 'system' && f.subtype === 'session_state_changed' && f.state === 'idle', 'idle', from);
  assert.deepEqual(readJsonl(log).map((l) => [l.toolName, l.decision.updatedPermissions]), [['Write', updates]]);
  const auto = await p.turn('again');
  assert.ok(!auto.some((f) => f.type === 'control_request'), 'acceptEdits applied: no ask');

  // safety (from the env once the file is gone): a safety check the classifier may not approve, which implies suppress.
  fs.rmSync(flagsFile);
  assert.equal((await p.request('set_permission_mode', { mode: 'default' })).subtype, 'success');
  from = p.frames.length;
  p.sendUser('write it again');
  req = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'can_use_tool 2', from);
  assert.equal(req.request.decision_reason_type, 'safetyCheck');
  assert.equal(req.request.classifier_approvable, false);
  assert.equal(req.request.suppress_always_allow_rule, true);
  assert.equal(req.request.default_to_no, undefined);
  assert.deepEqual(Object.keys(req.request).slice(-5), ['decision_reason', 'decision_reason_type', 'classifier_approvable', 'tool_use_id', 'suppress_always_allow_rule'],
    "2.1.292's emission order: the safety check's keys before tool_use_id, the flag after it");
  p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { behavior: 'deny', message: 'No', toolUseID: req.request.tool_use_id } } });
  await p.frame((f) => f.type === 'system' && f.subtype === 'session_state_changed' && f.state === 'idle', 'idle 2', from);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('permission: allow -> tool_result success; deny -> permission_denied + is_error tool_result', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'permission');
  const cwd = project(home);
  const p = new Fake(sessionArgs('--include-partial-messages'), { env: fakeClaudeEnv(home), cwd });
  await p.request('initialize');

  let from = p.frames.length;
  p.sendUser('write a file');
  let req = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'can_use_tool', from);
  assert.equal(req.request.tool_name, 'Write');
  assert.ok(req.request.tool_use_id.startsWith('toolu_'));
  assert.equal(req.request.input.file_path, path.join(cwd, 'fake-output.txt'));
  const before = p.frames.slice(from);
  const toolAssistant = before.filter((f) => f.type === 'assistant');
  assert.equal(toolAssistant.length, 2, 'one assistant frame per block');
  assert.equal(toolAssistant[0].message.id, toolAssistant[1].message.id, 'blocks share message.id');
  assert.ok(before.some((f) => f.subtype === 'session_state_changed' && f.state === 'requires_action'));
  p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { behavior: 'allow', updatedInput: req.request.input, toolUseID: req.request.tool_use_id } } });
  await p.frame((f) => f.type === 'system' && f.subtype === 'session_state_changed' && f.state === 'idle', 'idle', from);
  let turn = p.frames.slice(from);
  let tr = turn.find((f) => f.type === 'user').message.content[0];
  assert.equal(tr.type, 'tool_result');
  assert.equal(tr.tool_use_id, req.request.tool_use_id);
  assert.ok(!tr.is_error);
  let result = turn.find((f) => f.type === 'result');
  assert.equal(result.is_error, false);
  assert.equal(result.num_turns, 2);
  assert.equal(result.permission_denials.length, 0);

  from = p.frames.length;
  p.sendUser('write it again');
  req = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'can_use_tool 2', from);
  p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { behavior: 'deny', message: 'User said no', interrupt: false, toolUseID: req.request.tool_use_id } } });
  await p.frame((f) => f.type === 'system' && f.subtype === 'session_state_changed' && f.state === 'idle', 'idle 2', from);
  turn = p.frames.slice(from);
  const denied = turn.find((f) => f.type === 'system' && f.subtype === 'permission_denied');
  assert.deepEqual([denied.tool_name, denied.tool_use_id, denied.message], ['Write', req.request.tool_use_id, 'User said no']);
  tr = turn.find((f) => f.type === 'user').message.content[0];
  assert.equal(tr.is_error, true);
  assert.equal(tr.content, 'User said no');
  result = turn.find((f) => f.type === 'result');
  assert.equal(result.permission_denials[0].tool_use_id, req.request.tool_use_id);

  // interrupt while a permission request is pending -> control_cancel_request + error_during_execution
  from = p.frames.length;
  p.sendUser('third time');
  req = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'can_use_tool 3', from);
  const ir = await p.request('interrupt');
  assert.equal(ir.subtype, 'success');
  await p.frame((f) => f.type === 'control_cancel_request' && f.request_id === req.request_id, 'control_cancel_request', from);
  result = await p.frame((f) => f.type === 'result', 'interrupted result', from);
  assert.equal(result.subtype, 'error_during_execution');

  // set_permission_mode acceptEdits -> no prompt
  assert.equal((await p.request('set_permission_mode', { mode: 'acceptEdits' })).subtype, 'success');
  const auto = await p.turn('fourth');
  assert.ok(!auto.some((f) => f.type === 'control_request'));
  assert.equal(auto.find((f) => f.type === 'result').is_error, false);
  assert.equal((await p.request('set_permission_mode', { mode: 'bogus' })).subtype, 'error');
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('models: the 2.1.321 lineup (`fable` runs Fable 5.2), each alias running its resolved id with that model\'s window and default effort (TF 5.6)', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const init = await p.request('initialize');
  assert.deepEqual(init.response.models.map((m) => [m.value, m.resolvedModel, m.displayName]), [
    ['default', 'claude-opus-5-5', 'Default (recommended)'], ['opus', 'claude-opus-5-5', 'Opus'],
    ['fable', 'claude-fable-5-2', 'Fable'], ['sonnet', 'claude-sonnet-5-5', 'Sonnet'],
    ['haiku', 'claude-haiku-5-5', 'Haiku'],
  ]);
  // Fable 5.2 as the 2.1.321 binary's catalog lists it: every level (so ultracode), fast mode, $8/$40 (5.1's was $10/$50).
  assert.deepEqual(init.response.models[2], {
    value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable',
    description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks · $8/$40 per Mtok', supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true,
    supportsThinkingOff: false, supportsFastMode: true,
  });
  assert.equal(init.response.models[3].description, 'Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok');
  assert.ok(init.response.models.every((m) => m.supportsThinkingOff === false));
  // Haiku 5.5 has all five effort levels (so it can run ultracode); Haiku 4.5 is not listed.
  assert.deepEqual(init.response.models[4].supportedEffortLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.ok(!init.response.models.some((m) => m.value === 'claude-haiku-4-5-20251001'));
  /** What the session runs after set_model: get_settings' model and effort, get_context_usage's window. */
  const runs = async (model) => {
    assert.equal((await p.request('set_model', { model })).subtype, 'success');
    const a = (await p.request('get_settings')).response.applied;
    const c = (await p.request('get_context_usage', { detail: 'summary' })).response;
    return [a.model, a.effort, c.maxTokens, c.autoCompactThreshold];
  };
  assert.deepEqual(await runs('default'), ['claude-opus-5-5', 'medium', 1_000_000, 967_000]);
  assert.deepEqual(await runs('sonnet'), ['claude-sonnet-5-5', 'medium', 1_000_000, 967_000]);
  assert.deepEqual(await runs('sonnet[1m]'), ['claude-sonnet-5-5[1m]', 'medium', 1_000_000, 967_000]);
  assert.deepEqual(await runs('opus[1m]'), ['claude-opus-5-5[1m]', 'medium', 1_000_000, 967_000]);
  assert.deepEqual(await runs('claude-sonnet-5'), ['claude-sonnet-5', 'high', 1_000_000, 967_000]);
  assert.deepEqual(await runs('fable'), ['claude-fable-5-2', 'medium', 1_000_000, 967_000]);
  // A conversation stored on Fable 5.1 (2.1.280's [1m] row) names no row now: it runs as given, Fable 5.1 at its own default.
  assert.deepEqual(await runs('claude-fable-5-1[1m]'), ['claude-fable-5-1[1m]', 'high', 1_000_000, 967_000]);
  assert.deepEqual(await runs('haiku'), ['claude-haiku-5-5', 'medium', 1_000_000, 967_000]);
  // Naming Haiku 4.5 still works: it runs as given, with no effort.
  assert.deepEqual(await runs('claude-haiku-4-5-20251001'), ['claude-haiku-4-5-20251001', null, 200_000, 167_000]);
  // `sonnet-5-5` is no alias: sent as the literal string, with the unknown-model defaults.
  assert.deepEqual(await runs('sonnet-5-5'), ['sonnet-5-5', 'high', 200_000, 167_000]);
  assert.equal((await p.closeAndWait()).code, 0);

  // A session on a stored Fable 5.1 id lists a row of its own right after `fable`, as 2.1.321 does (TF 5.6); the lineup above has none.
  const fable51 = new Fake(sessionArgs('--model', 'claude-fable-5-1'), { env: fakeClaudeEnv(home), cwd });
  const rows = (await fable51.request('initialize')).response.models;
  assert.deepEqual(rows.map((m) => m.value), ['default', 'opus', 'fable', 'claude-fable-5-1', 'sonnet', 'haiku']);
  assert.deepEqual(rows[3], {
    value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1',
    description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks', supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true, supportsThinkingOff: false,
  });
  assert.ok((await fable51.request('list_models')).response.models.some((m) => m.value === 'claude-fable-5-1'));
  assert.equal((await fable51.closeAndWait()).code, 0);
  const fable51m = new Fake(sessionArgs('--model', 'claude-fable-5-1[1m]'), { env: fakeClaudeEnv(home), cwd });
  assert.deepEqual((await fable51m.request('initialize')).response.models.map((m) => [m.value, m.displayName]).slice(2, 4),
    [['fable', 'Fable'], ['claude-fable-5-1[1m]', 'Fable 5.1']]);
  assert.equal((await fable51m.closeAndWait()).code, 0);
});

await test('unknown control subtype -> error response, process keeps running; keep_alive/cancel ignored', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const r = await p.request('no_such_subtype');
  assert.deepEqual(r, { subtype: 'error', request_id: r.request_id, error: 'Unsupported control request subtype: no_such_subtype' });
  p.send({ type: 'keep_alive' });
  p.send({ type: 'control_cancel_request', request_id: 'whatever' });
  p.child.stdin.write('not json\n');
  assert.equal((await p.request('initialize')).subtype, 'success');
  assert.equal((await p.request('initialize')).subtype, 'success');   // a second one too, as the real CLI answers it (TF 5.14)
  assert.equal((await p.request('set_model', { model: 'opus' })).subtype, 'success');
  const f = await p.turn('model?');
  assert.equal(f.find((x) => x.subtype === 'init').model, 'claude-opus-5-5');
  assert.equal((await p.request('rename_session', { title: 'My title' })).subtype, 'success');
  const ctx = await p.request('get_context_usage');
  assert.ok(ctx.response.totalTokens > 0);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('apply_flag_settings: effortLevel and ultracode are coupled the way CLI 2.1.284 couples them (TF 5.10)', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  /** get_settings applied, narrowed to the two coupled flags. */
  const applied = async () => {
    const a = (await p.request('get_settings')).response.applied;
    return { effort: a.effort, ultracode: a.ultracode };
  };
  const set = async (settings) => {
    assert.equal((await p.request('apply_flag_settings', { settings })).subtype, 'success');
    return applied();
  };

  // Enabling ultracode keeps the session's level (2.1.280 raised it to xhigh); the same level again keeps it on.
  assert.deepEqual(await set({ effortLevel: 'low' }), { effort: 'low', ultracode: false });
  assert.deepEqual(await set({ ultracode: true }), { effort: 'low', ultracode: true });
  assert.deepEqual(await set({ effortLevel: 'low' }), { effort: 'low', ultracode: true });
  // A level that moves the session's level turns it off — 'xhigh' included; an unknown level changes neither.
  assert.deepEqual(await set({ effortLevel: 'xhigh' }), { effort: 'xhigh', ultracode: false });
  assert.deepEqual(await set({ ultracode: true, effortLevel: 'xhigh' }), { effort: 'xhigh', ultracode: true });
  assert.deepEqual(await set({ effortLevel: 'nonsense' }), { effort: 'xhigh', ultracode: true });
  // Turning it off keeps the level.
  assert.deepEqual(await set({ ultracode: null }), { effort: 'xhigh', ultracode: false });
  // Both keys in one request apply both (2.1.280: ultracode won and ran xhigh).
  assert.deepEqual(await set({ ultracode: true, effortLevel: 'low' }), { effort: 'low', ultracode: true });
  // null moves low to the model's default (medium: the session runs the plan default, Opus 5.5): off.
  assert.deepEqual(await set({ effortLevel: null }), { effort: 'medium', ultracode: false });
  // /effort ultracode: on at xhigh.
  assert.deepEqual(await set({ effortLevel: 'ultracode' }), { effort: 'xhigh', ultracode: true });
  assert.deepEqual(await set({ ultracode: null, effortLevel: 'low' }), { effort: 'low', ultracode: false });
  const a = (await p.request('get_settings')).response.applied;
  assert.equal(a.ultracodeRequested, false);
  assert.equal(a.ultracodeAvailable, true);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test("set_model keeps the session's level and ultracode flag; applied.ultracode follows the model (TF 5.10's set_model rows)", async () => {
  // The sequences run offline against the pinned 2.1.284 on 2026-09-30, with a settings.json of { "ultracode": true }.
  const home = tempHome();
  writeDefaultProfile(home, { settings: { ultracode: true } });
  const cwd = project(home);
  /** get_settings applied, narrowed to the model, the level and the three ultracode keys. */
  const applied = async (p) => {
    const a = (await p.request('get_settings')).response.applied;
    return [a.model, a.effort, a.ultracode, a.ultracodeRequested, a.ultracodeAvailable];
  };
  const step = async (p, subtype, body) => {
    assert.equal((await p.request(subtype, body)).subtype, 'success');
    return applied(p);
  };
  // Haiku 4.5, which 2.1.312 lists no longer but still runs when named: no effort levels, so no ultracode (Haiku 5.5 can run it).
  const haiku = 'claude-haiku-4-5-20251001';

  // A start on Haiku: requested, not available. The model alone turns it on at the session's own level, and off again.
  const p = new Fake(sessionArgs('--model', haiku), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  assert.deepEqual(await applied(p), [haiku, null, false, true, false]);
  assert.deepEqual(await step(p, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'medium', true, true, true]);
  assert.deepEqual(await step(p, 'set_model', { model: haiku }), [haiku, null, false, true, false]);
  // A level that does not move Haiku's (none) keeps the request; Sonnet 5.5 then runs it at medium.
  assert.deepEqual(await step(p, 'apply_flag_settings', { settings: { effortLevel: null } }), [haiku, null, false, true, false]);
  assert.deepEqual(await step(p, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'medium', true, true, true]);
  assert.equal((await p.closeAndWait()).code, 0);

  // A paired Opus start: set_model keeps xhigh and the flag; Haiku reports it off but still requested; a level that moves Haiku's clears
  // the request, and Sonnet 5.5 after it keeps that level with ultracode off.
  const q = new Fake(sessionArgs('--model', 'opus'), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await q.request('initialize')).subtype, 'success');
  assert.deepEqual(await applied(q), ['claude-opus-5-5', 'medium', true, true, true]);
  assert.deepEqual(await step(q, 'apply_flag_settings', { settings: { ultracode: true, effortLevel: 'xhigh' } }), ['claude-opus-5-5', 'xhigh', true, true, true]);
  assert.deepEqual(await step(q, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'xhigh', true, true, true]);
  assert.deepEqual(await step(q, 'set_model', { model: haiku }), [haiku, null, false, true, false]);
  assert.deepEqual(await step(q, 'apply_flag_settings', { settings: { effortLevel: 'high' } }), [haiku, null, false, false, false]);
  assert.deepEqual(await step(q, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'high', false, false, true]);
  assert.equal((await q.closeAndWait()).code, 0);

  // Turned off by hand, no model change brings it back.
  const r = new Fake(sessionArgs('--model', 'opus'), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await r.request('initialize')).subtype, 'success');
  await step(r, 'apply_flag_settings', { settings: { ultracode: true, effortLevel: 'xhigh' } });
  assert.deepEqual(await step(r, 'apply_flag_settings', { settings: { ultracode: null } }), ['claude-opus-5-5', 'xhigh', false, false, true]);
  assert.deepEqual(await step(r, 'set_model', { model: haiku }), [haiku, null, false, false, false]);
  assert.deepEqual(await step(r, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'xhigh', false, false, true]);
  assert.equal((await r.closeAndWait()).code, 0);
});

await test('apply_flag_settings: an unavailable ultracode answers success and stays off; `reject` refuses it instead (TF 5.10)', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: { ...fakeClaudeEnv(home), FAKE_CLAUDE_ULTRACODE_UNAVAILABLE: '1' }, cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  assert.equal((await p.request('apply_flag_settings', { settings: { ultracode: true } })).subtype, 'success');
  const a = (await p.request('get_settings')).response.applied;
  assert.deepEqual({ ultracode: a.ultracode, ultracodeRequested: a.ultracodeRequested, ultracodeAvailable: a.ultracodeAvailable },
    { ultracode: false, ultracodeRequested: true, ultracodeAvailable: false });
  assert.equal((await p.closeAndWait()).code, 0);

  const q = new Fake(sessionArgs(), { env: { ...fakeClaudeEnv(home), FAKE_CLAUDE_ULTRACODE_UNAVAILABLE: 'reject' }, cwd });
  assert.equal((await q.request('initialize')).subtype, 'success');
  const r = await q.request('apply_flag_settings', { settings: { ultracode: true } });
  assert.equal(r.subtype, 'error');
  assert.match(r.error, /ultracode is not available/);
  const b = (await q.request('get_settings')).response.applied;
  assert.equal(b.ultracode, false);
  assert.equal('ultracodeAvailable' in b, false);
  assert.equal((await q.closeAndWait()).code, 0);
});

await test('not-found resume: stderr + stream-json error_during_execution result, exit 1', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const id = crypto.randomUUID();
  const r = await run(sessionArgs('--resume', id), { env: fakeClaudeEnv(home), cwd });
  assert.equal(r.code, 1);
  assert.equal(r.stderr, `No conversation found with session ID: ${id}\n`);
  const res = JSON.parse(r.stdout.trim());
  assert.equal(res.type, 'result');
  assert.equal(res.subtype, 'error_during_execution');
  assert.equal(res.is_error, true);
  assert.equal(res.num_turns, 0);
  assert.equal(res.session_id, id);
  assert.deepEqual(res.errors, [`No conversation found with session ID: ${id}`]);

  // resume by id from another project dir is found by the cross-project scan (exactly one match)
  const other = project(home, 'other');
  const t = writeTranscript(path.join(home, '.claude'), { cwd: other, turns: [{ user: 'x', assistant: 'y' }] });
  const p = new Fake(sessionArgs('--resume', t.sessionId), { env: fakeClaudeEnv(home), cwd });
  const frames = await p.turn('found?');
  assert.equal(frames.find((f) => f.subtype === 'init').session_id, t.sessionId);
  await p.closeAndWait();

  // ... but not from another config dir
  const work = addProfile(home, 'work');
  const r2 = await run(sessionArgs('--resume', t.sessionId), { env: fakeClaudeEnv(home, { configDir: work.dir }), cwd });
  assert.equal(r2.code, 1);

  const r3 = await run(sessionArgs('--resume', t.sessionId, '--session-id', crypto.randomUUID()), { env: fakeClaudeEnv(home), cwd });
  assert.equal(r3.code, 1);
  assert.equal(r3.stderr, 'Error: --session-id can only be used with --continue or --resume if --fork-session is also specified.\n');
});

await test('auth_failed + signed-out profile: authentication_failed assistant + is_error result', async () => {
  const home = tempHome();
  writeDefaultProfile(home, { account: false });
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const init = await p.request('initialize');
  assert.equal(init.response.account.email, undefined);
  const u = await p.request('get_usage');
  assert.equal(u.response.rate_limits_available, false);
  const frames = await p.turn('hi');
  const a = frames.find((f) => f.type === 'assistant');
  assert.equal(a.error, 'authentication_failed');
  // No credential at all: 2.1.292 says so without an API call (TF 1.6), so no request id and a null api_error_status.
  assert.equal(a.message.content[0].text, 'Not logged in · Please run /login');
  assert.equal(a.request_id, undefined);
  const r = frames.find((f) => f.type === 'result');
  assert.equal(r.is_error, true);
  assert.equal(r.api_error_status, null);
  assert.ok(!frames.some((f) => f.type === 'rate_limit_event'));
  await p.closeAndWait();
});

await test('slow: streams deltas, interrupt ends the turn with error_during_execution', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'slow');
  const cwd = project(home);
  const p = new Fake(sessionArgs('--include-partial-messages'), { env: fakeClaudeEnv(home), cwd });
  const from = p.frames.length;
  const t0 = Date.now();
  p.sendUser('take your time');
  await p.until(() => p.frames.slice(from).filter((f) => f.event?.type === 'content_block_delta').length >= 3, '3 deltas');
  const ir = await p.request('interrupt');
  assert.deepEqual(ir.response, { still_queued: [] });
  const result = await p.frame((f) => f.type === 'result', 'result', from);
  assert.equal(result.subtype, 'error_during_execution');
  assert.ok(Date.now() - t0 < 3000, 'interrupted early');
  assert.ok(!p.frames.slice(from).some((f) => f.type === 'assistant'), 'no committed assistant block');
  await p.frame((f) => f.subtype === 'session_state_changed' && f.state === 'idle', 'idle', from);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('print mode, interactive (terminal) mode, .fake-scenario beats FAKE_CLAUDE_SCENARIO', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  const cwd = project(home);
  let r = await run(['-p', 'hello', '--permission-mode', 'default'], { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_SCENARIO: 'auth_failed' } }), cwd });
  assert.equal(r.code, 1);
  setScenario(personal.dir, 'ok');
  r = await run(['-p', 'hello', '--permission-mode', 'default'], { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_SCENARIO: 'auth_failed' } }), cwd });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'Echo: hello\n');

  setScenario(personal.dir, 'permission');
  r = await run(['--permission-mode', 'default', '--settings', '{"autoContinueAtUsageLimit":false}'], { env: fakeClaudeEnv(home), cwd, input: 'please write\n1\n/exit\n' });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Do you want to create fake-output\.txt\?/);
  assert.match(r.stdout, /File created successfully/);

  setScenario(personal.dir, 'limit_on_first_turn');
  r = await run(['--permission-mode', 'default'], { env: fakeClaudeEnv(home), cwd, input: 'hi\n' });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /You've hit your 5-hour limit/);
  const sid = r.stdout.match(/session ([0-9a-f-]{36})/)[1];
  const recs = readJsonl(path.join(personal.dir, 'projects', projectSlug(cwd), `${sid}.jsonl`));
  assert.equal(recs.find((x) => x.isApiErrorMessage).entrypoint, 'cli');
  assert.equal(fs.readdirSync(path.join(personal.dir, 'sessions')).length, 0);
});

await test('shells: 2.1.292 run ids, the completion order, parents, effort, get_task_output, resume, the time limit and a restart (TF 5.8)', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'shells');
  const cwd = project(home);
  const extra = { FAKE_CLAUDE_SHELL_STEP_MS: '60', FAKE_CLAUDE_BG_LIMIT_MS: '700', FAKE_CLAUDE_SHELL_FLOOD: '20038', FAKE_CLAUDE_SHELL_TIMEOUT_MS: '360000' };
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra }), cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  // A turn's own result, not idle: with session-state events on, idle waits for the shells and agents (TF 5.8).
  const turn = async (text) => {
    const from = p.frames.length;
    p.sendUser(text);
    await p.frame((f) => f.type === 'result' && f.origin?.kind !== 'task-notification', `the result of "${text}"`, from);
    return p.frames.slice(from);
  };
  const frames = await turn('start the dev server');
  const sys = (sub, from = 0) => p.frames.slice(from).filter((f) => f.type === 'system' && f.subtype === sub);
  const started = sys('task_started');
  assert.equal(started.length, 4);
  const [agent, nested, build, dev] = started;
  for (const f of started) assert.match(f.run_id, /^[0-9a-z]{9}-[0-9a-f]{8}$/);
  assert.equal(agent.task_type, 'local_agent');
  assert.equal(nested.parent_task_id, agent.task_id);
  assert.equal(nested.spawn_depth, 2);
  assert.equal(build.parent_task_id, agent.task_id);
  assert.equal(build.owned_by_subagent, true);
  assert.match(dev.task_id, /^b[0-9a-z]{8}$/);
  assert.equal(dev.parent_task_id, undefined);
  // The level lists a starting task (with its run_id and parent) before its task_started.
  const order = types(frames).filter((t) => t === 'system/background_tasks_changed' || t === 'system/task_started');
  assert.deepEqual(order.slice(0, 2), ['system/background_tasks_changed', 'system/task_started']);
  const lastLevel = sys('background_tasks_changed').at(-1);
  assert.equal(lastLevel.tasks.length, 4);
  assert.equal(lastLevel.tasks.find((t) => t.task_id === build.task_id).parent_task_id, agent.task_id);
  assert.ok(lastLevel.tasks.every((t) => typeof t.run_id === 'string'));
  // The Agent call asks for high effort; the meta records it, and the nested agent's meta names its parent.
  const call = frames.find((f) => f.type === 'assistant' && f.message.content[0]?.name === 'Agent' && !f.parent_tool_use_id);
  assert.equal(call.message.content[0].input.effort, 'high');
  const subagents = path.join(personal.dir, 'projects', projectSlug(cwd), agent.session_id, 'subagents');
  assert.equal(JSON.parse(fs.readFileSync(path.join(subagents, `agent-${agent.task_id}.meta.json`), 'utf8')).effort, 'high');
  assert.equal(JSON.parse(fs.readFileSync(path.join(subagents, `agent-${nested.task_id}.meta.json`), 'utf8')).parentAgentId, agent.task_id);
  // The dev server's own `timeout` (FAKE_CLAUDE_SHELL_TIMEOUT_MS), and the launch line its result carries with the task's id.
  const devCall = frames.find((f) => f.type === 'assistant' && f.message.content[0]?.id === dev.tool_use_id).message.content[0];
  assert.deepEqual(devCall.input, { command: 'npm run dev', description: 'Start the dev server', run_in_background: true, timeout: 360000 });
  const devResult = frames.find((f) => f.type === 'user' && f.tool_use_result?.backgroundTaskId === dev.task_id);
  assert.match(devResult.message.content[0].content, /^Command running in background with ID: b[0-9a-z]{8}\. Output is being written to: /);
  const forwarded = frames.find((f) => f.type === 'assistant' && f.parent_tool_use_id === agent.tool_use_id);
  assert.equal(forwarded.agent_id, agent.task_id);
  assert.equal(forwarded.task_description, 'Survey the berths');

  // get_task_output: errors as 2.1.292 words them; an unknown shell-shaped id reads empty.
  assert.equal((await p.request('get_task_output', { task_id: 7 })).error, 'get_task_output: task_id must be a string');
  assert.equal((await p.request('get_task_output', { task_id: agent.task_id })).error, 'get_task_output: no shell or Monitor task with that task_id in this session');
  assert.deepEqual((await p.request('get_task_output', { task_id: 'bzzzzzzzz' })).response, { output: '', total_bytes: 0, truncated: false });

  // Completion in 2.1.292's order: task_updated → task_notification → background_tasks_changed; the build wakes the agent (run 2).
  await p.until(() => sys('task_notification').filter((f) => f.task_id === agent.task_id).length >= 2, "the researcher's second run ending", 5000);
  const ends = p.frames.filter((f) => f.type === 'system' && ['task_updated', 'task_notification', 'background_tasks_changed'].includes(f.subtype));
  const at = ends.findIndex((f) => f.subtype === 'task_updated' && f.task_id === nested.task_id);
  assert.deepEqual(ends.slice(at, at + 3).map((f) => f.subtype), ['task_updated', 'task_notification', 'background_tasks_changed']);
  assert.equal(ends[at].patch.status, 'completed');
  const runs = sys('task_started').filter((f) => f.task_id === agent.task_id);
  assert.equal(runs.length, 2);
  assert.ok(runs[1].run_id > runs[0].run_id, 'a new run sorts after the old one');
  const buildOut = (await p.request('get_task_output', { task_id: build.task_id })).response;
  assert.equal(buildOut.output, 'build ok\n\n[exited with code 0]\n');
  const devOut = (await p.request('get_task_output', { task_id: dev.task_id })).response;
  assert.equal(devOut.truncated, true);
  assert.equal(Buffer.byteLength(devOut.output), 8192);
  assert.ok(devOut.total_bytes > 20_038);

  // /resume/i: SendMessage starts a new run whose tool_use_id is the SendMessage call's.
  const before = p.frames.length;
  const resumed = await turn('please resume the survey');
  const send = resumed.find((f) => f.type === 'assistant' && f.message.content[0]?.name === 'SendMessage').message.content[0];
  assert.equal(send.input.recipient_kind, 'agent');
  const run3 = sys('task_started', before).find((f) => f.task_id === agent.task_id);
  assert.equal(run3.tool_use_id, send.id);
  assert.ok(run3.run_id > runs[1].run_id);
  assert.equal(resumed.find((f) => f.type === 'user' && f.tool_use_result?.resumedAgentId === agent.task_id).tool_use_result.success, true);

  // The time limit: killed → stopped with the 2.1.292 summary → level; then a turn the CLI starts on its own.
  const notif = await p.frame((f) => f.subtype === 'task_notification' && f.task_id === dev.task_id, 'the time-limit stop', 0, 5000);
  assert.equal(notif.status, 'stopped');
  assert.equal(notif.summary, 'Background command "Start the dev server" was stopped after reaching its background time limit');
  assert.equal(notif.reason, undefined);
  const woke = await p.frame((f) => f.type === 'result' && f.origin?.kind === 'task-notification', 'the woken turn');
  assert.equal(woke.origin.runId, dev.run_id);
  assert.match((await p.request('get_task_output', { task_id: dev.task_id })).response.output, /\n\[killed\]\n$/);
  const recs = readJsonl(path.join(personal.dir, 'projects', projectSlug(cwd), `${agent.session_id}.jsonl`));
  const rec = recs.find((r) => r.origin?.kind === 'task-notification');
  assert.match(rec.message.content, /<status>killed<\/status>/);
  assert.match(rec.message.content, /was stopped after reaching its background time limit<\/summary>/);

  // MuxCode's "Ask Claude to start it again": a new Bash call with the timeout the message names, a new task, and the level holds it.
  const from = p.frames.length;
  const again = await turn('Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.');
  const restart = again.find((f) => f.type === 'assistant' && f.message.content[0]?.name === 'Bash').message.content[0];
  assert.deepEqual(restart.input, { command: 'npm run dev', description: 'Start the dev server', run_in_background: true, timeout: 7200000 });
  const restarted = sys('task_started', from).find((f) => f.tool_use_id === restart.id);
  assert.equal(restarted.task_type, 'local_bash');
  assert.notEqual(restarted.task_id, dev.task_id);
  assert.equal(again.find((f) => f.type === 'user' && f.tool_use_result?.backgroundTaskId).tool_use_result.backgroundTaskId, restarted.task_id);
  assert.ok(sys('background_tasks_changed', from).at(-1).tasks.some((t) => t.task_id === restarted.task_id));
  assert.equal(again.find((f) => f.type === 'result').result, 'Started the dev server again.');
  // A live shell holds a closed stdin (below): stop it first, as the Agents view's Stop would.
  await p.request('stop_task', { task_id: restarted.task_id });
  await p.frame((f) => f.subtype === 'task_notification' && f.task_id === restarted.task_id && f.status === 'stopped', 'the restarted dev server stopped', from);
  await p.until(() => sys('background_tasks_changed').at(-1)?.tasks.length === 0, 'nothing left running', 5000);
  await p.closeAndWait();

  // 2.1.284 has no get_task_output: FAKE_CLAUDE_FAIL reproduces its refusal.
  const q = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_FAIL: 'get_task_output' } }), cwd });
  assert.equal((await q.request('get_task_output', { task_id: 'bzzzzzzzz' })).error, 'Unsupported control request subtype: get_task_output');
  await q.closeAndWait();
});

await test('shells: its tasks hold the idle and a closed stdin; an undeclared interrupt sweeps the agents and their shell, not the dev server', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'shells');
  const cwd = project(home);
  for (const close of [true, false]) {
    const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_SHELL_STEP_MS: '60000' } }), cwd });
    await p.request('initialize');
    p.sendUser('start the dev server');
    await p.frame((f) => f.type === 'result', 'result');
    const started = p.frames.filter((f) => f.subtype === 'task_started');
    assert.equal(started.length, 4);
    if (close) {
      p.close();
      const early = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r('held'), 600))]);
      assert.equal(early, 'held');
      assert.ok(!p.frames.some((f) => f.subtype === 'session_state_changed' && f.state === 'idle'), 'no idle while they run');
      p.child.kill('SIGTERM');
      assert.equal((await p.exited).code, 143);
      continue;
    }
    const from = p.frames.length;
    await p.request('interrupt');   // idle, no perTaskStopAffordance
    await p.frame((f) => f.subtype === 'background_tasks_changed' && f.tasks.length === 1, 'the sweep', from);
    const killed = p.frames.slice(from).filter((f) => f.subtype === 'task_updated' && f.patch?.status === 'killed').map((f) => f.task_id);
    const [agent, nested, build, dev] = started.map((f) => f.task_id);
    assert.deepEqual(killed.sort(), [agent, nested, build].sort());
    assert.equal(p.frames.slice(from).filter((f) => f.subtype === 'task_notification' && f.status === 'stopped').length, 3);
    assert.equal(p.frames.filter((f) => f.subtype === 'background_tasks_changed').at(-1).tasks[0].task_id, dev);
    p.child.kill('SIGTERM');
    await p.exited;
  }
});

await test('agents: stop_task settles in 2.1.292 order, with run ids', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'agents');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  // The turn's result, not idle: with session-state events on, 2.1.292 reports 'running' while background work runs (TF 5.4).
  p.sendUser('run the checks');
  await p.frame((f) => f.type === 'result', 'result');
  const agent = p.frames.find((f) => f.subtype === 'task_started' && f.task_type === 'local_agent');
  assert.match(agent.run_id, /^[0-9a-z]{9}-[0-9a-f]{8}$/);
  const from = p.frames.length;
  await p.request('stop_task', { task_id: agent.task_id });
  await p.frame((f) => f.subtype === 'background_tasks_changed', 'the level', from);
  const after = p.frames.slice(from).filter((f) => f.type === 'system');
  assert.deepEqual(after.map((f) => f.subtype), ['task_updated', 'task_notification', 'background_tasks_changed']);
  assert.equal(after[0].patch.status, 'killed');
  assert.equal(after[1].status, 'stopped');
  assert.equal(after[1].run_id, agent.run_id);
  assert.equal(after[2].tasks.length, 1); // the workflow still runs
  p.child.kill('SIGTERM');   // a closed stdin would hold while the workflow runs (TF 5.4 Exit)
  await p.exited;
});

await test('SIGTERM removes sessions/<pid>.json; real-profile guard; FAKE_CLAUDE_HANG', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_HANG: 'get_usage' } }), cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  const liveFile = path.join(home, '.claude', 'sessions', `${p.child.pid}.json`);
  assert.ok(exists(liveFile));
  p.send({ type: 'control_request', request_id: 'hang', request: { subtype: 'get_usage' } });
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!p.frames.some((f) => f.response?.request_id === 'hang'));
  p.child.kill('SIGTERM');
  const ex = await p.exited;
  assert.equal(ex.code, 143);
  assert.ok(!exists(liveFile));

  // HOME pointing at the real home must be refused before anything is read or written.
  const os = await import('node:os');
  const scratch = makeTempDir('muxcode-guard-');
  cleanups.push(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const r = await run(['auth', 'status'], { env: { ...fakeClaudeEnv(home), HOME: os.userInfo().homedir }, cwd: scratch });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /refusing to use real Claude profile/);
});

await test("2.1.312's texts: a revoked, expired or failed sign-in, the Fable limit, the kill switch above VERSION and provider_not_allowed", async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  const cwd = project(home);
  setScenario(personal.dir, 'auth_failed');
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const frames = await p.turn('hi');
  const a = frames.find((f) => f.type === 'assistant');
  assert.equal(a.error, 'authentication_failed');
  assert.equal(a.message.content[0].text, 'Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.');
  // .fake-auth-failure (re-read per turn) beats FAKE_CLAUDE_AUTH_FAILURE; every kind keeps error authentication_failed, and each but
  // time_limit a 401 result.
  const texts = {
    expired: 'Failed to authenticate: OAuth session expired and could not be refreshed',
    failed: 'Failed to authenticate. API Error: 401 Invalid bearer token',
    revoked: 'Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.',
    // 2.1.318, an SDK host's wording (TF 1.6)
    time_limit: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, '
      + 'or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs',
  };
  for (const kind of ['expired', 'failed', 'time_limit', 'revoked']) {
    setAuthFailure(personal.dir, kind);
    const turn = await p.turn('again');
    const failed = turn.find((f) => f.type === 'assistant');
    assert.equal(failed.error, 'authentication_failed');
    assert.equal(failed.message.content[0].text, texts[kind]);
    assert.equal(failed.message.model, '<synthetic>');
    const result = turn.find((f) => f.type === 'result');
    assert.equal(result.is_error, true);
    assert.equal(result.result, texts[kind]);
    if (kind === 'time_limit') {
      // The ended login is refused before any request (TF 1.6): no request id, no API status, and no date (the CLI blanked the login).
      assert.equal(failed.request_id, undefined);
      assert.equal(result.api_error_status, null);
      assert.equal(result.credential_expires_at, undefined);
    } else {
      assert.match(failed.request_id, /^req_/);
      assert.equal(result.api_error_status, 401);
      assert.equal(result.credential_expires_at, '2099-06-15T12:00:00.000Z');   // 2.1.318+: a stored claude.ai login's end (TF 1.6)
    }
  }
  await p.closeAndWait();
  // An ended login fails every turn, whatever the scenario, until a new login replaces it.
  setScenario(personal.dir, null);
  setAuthFailure(personal.dir, 'time_limit');
  const ended = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await ended.turn('hi')).find((f) => f.type === 'result').result, texts.time_limit);
  await ended.closeAndWait();
  setScenario(personal.dir, 'auth_failed');
  setAuthFailure(personal.dir, null);
  const byEnv = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_AUTH_FAILURE: 'expired' } }), cwd });
  assert.equal((await byEnv.turn('hi')).find((f) => f.type === 'assistant').message.content[0].text, texts.expired);
  await byEnv.closeAndWait();
  // An API key's 401 (the API's "invalid x-api-key") is never an OAuth text: 2.1.292 says "Invalid API key · Fix external API key".
  const byKey = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { ANTHROPIC_API_KEY: 'FAKE' } }), cwd });
  const keyTurn = await byKey.turn('hi');
  assert.equal(keyTurn.find((f) => f.type === 'assistant').message.content[0].text, 'Invalid API key · Fix external API key');
  assert.equal(keyTurn.find((f) => f.type === 'result').api_error_status, 401);
  assert.equal(keyTurn.find((f) => f.type === 'result').credential_expires_at, undefined);   // an API key has no sign-in end
  await byKey.closeAndWait();
  setScenario(personal.dir, null);

  setScenario(personal.dir, 'limit_on_first_turn');
  const q = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_LIMIT_TYPE: 'seven_day_overage_included' } }), cwd });
  const limited = (await q.turn('hi')).find((f) => f.type === 'result');
  assert.equal(limited.result, "You've reached your Fable limit. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.");
  await q.closeAndWait();

  const env = (reason) => fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_STARTUP_FAILURE: reason, CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1' } });
  const tooOld = await run(sessionArgs(), { env: env('cli_version_too_old'), cwd });
  assert.equal(tooOld.code, 1);
  assert.match(tooOld.stderr, /version of Claude Code \(2\.1\.322\) needs an update\.\nA newer version \(2\.1\.300 or higher\) is required/);
  const provider = await run(sessionArgs(), { env: env('provider_not_allowed'), cwd });
  assert.equal(provider.code, 1);
  const res = JSON.parse(provider.stdout.trim());
  assert.equal(res.startup_failure_reason, 'provider_not_allowed');
  assert.equal(res.result_index, 0);
  assert.equal(res.errors[0].split('\n')[0], "Your organization's managed settings allow Claude Code to use: Amazon Bedrock.");
  for (const reason of ['org_config_required_unavailable', 'org_config_refused']) {
    const org = await run(sessionArgs(), { env: env(reason), cwd });
    assert.equal(org.code, 1);
    const r = JSON.parse(org.stdout.trim());
    assert.equal(r.startup_failure_reason, reason);
    assert.equal(r.result_index, 0);
    assert.match(org.stderr, /^\nYour organization(?:'s| requires its) policy limits and managed settings/);
  }
  const sandbox = await run(sessionArgs(), { env: env('sandbox_required_unavailable'), cwd });   // 2.1.314; the text is synthetic
  assert.equal(sandbox.code, 1);
  const sr = JSON.parse(sandbox.stdout.trim());
  assert.equal(sr.startup_failure_reason, 'sandbox_required_unavailable');
  assert.equal(sr.result_index, 0);
  assert.match(sandbox.stderr, /^\nA working sandbox is required, but it cannot run in this session/);
  assert.match(provider.stderr, /^\nYour organization's managed settings allow Claude Code to use: Amazon Bedrock\.\n.*\n\nTo continue: .*\nAdmins: add "anthropic" to allowedProviders to permit it\.\n$/);
});

/** Answers the fake's mcp_message requests as a tiny server would (`version` picks the initialize answer); records [server, method, params]. */
function serveMcp(p, version = (asked) => asked) {
  const seen = [];
  const tools = [{ name: 'tabs', description: 'tabs', inputSchema: { type: 'object', properties: {} } }];
  let at = 0;
  p.waiters.add(() => {
    for (; at < p.frames.length; at++) {
      const f = p.frames[at];
      if (f.type !== 'control_request' || f.request?.subtype !== 'mcp_message') continue;
      const { server_name: server, message } = f.request;
      seen.push([server, message.method, message.params]);
      const result = message.method === 'initialize'
        ? { protocolVersion: version(message.params.protocolVersion), capabilities: { tools: { listChanged: false } }, serverInfo: { name: server, version: '1.0.0' } }
        : { tools };
      const mcp_response = message.id === undefined ? {} : { jsonrpc: '2.0', id: message.id, result };
      p.send({ type: 'control_response', response: { subtype: 'success', request_id: f.request_id, response: { mcp_response } } });
    }
  });
  return seen;
}

await test('SDK MCP manifests as 2.1.292 takes them (TF 5.14): parked, mismatched and malformed; replay, live handshake, a second initialize', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  // A tool's _meta (MuxCode's alwaysLoad / searchHint) is kept as listed; one that is not an object fails the connect-time check.
  const tools = [{ name: 'tabs', description: 'tabs', inputSchema: { type: 'object', properties: {} }, _meta: { 'anthropic/alwaysLoad': true } }];
  const manifest = (protocolVersion, list = { tools }) => ({
    initializeResult: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'srv', version: '1.0.0' } }, toolsListResult: list,
  });
  const manifests = {
    parked: manifest('2025-11-25'),
    newer: manifest('2026-07-28'),
    bare: { toolsListResult: { tools } },
    badtools: manifest('2025-11-25', { tools: 'not-a-list' }),
    listless: manifest('2025-11-25', null),
    badmeta: manifest('2025-11-25', { tools: [{ ...tools[0], _meta: 'not-an-object' }] }),
  };
  const sdkMcpServers = ['parked', 'newer', 'bare', 'badtools', 'listless', 'badmeta', 'nomanifest'];
  const mcpLog = path.join(home, 'mcp.log');
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_MCP_LOG: mcpLog } }), cwd });
  const seen = serveMcp(p);
  const init = await p.request('initialize', { sdkMcpServers, sdkMcpServerManifests: manifests });
  assert.equal(init.subtype, 'success');
  // Only names with a manifest entry are reported; a bad tools list is still `parked` here (the connect-time check drops it later), and a
  // null toolsListResult counts as none.
  assert.deepEqual(init.response.sdk_mcp_manifests_parked, {
    parked: 'parked', newer: 'protocol_version_mismatch', bare: 'malformed', badtools: 'parked', listless: 'parked', badmeta: 'parked',
  });
  const live = ['newer', 'bare', 'badtools', 'badmeta', 'nomanifest'];
  await p.until(() => [...live, 'listless'].every((n) => seen.some(([s, m]) => s === n && m === 'tools/list')), 'the live handshakes');
  // A server counts as connected once its tools/list answer is read, a moment after the request went out.
  const statusOf = async () => (await p.request('mcp_status')).response.mcpServers;
  let status = await statusOf();
  for (let i = 0; i < 40 && !sdkMcpServers.every((n) => status.some((s) => s.name === n)); i++) {
    await new Promise((r) => setTimeout(r, 25));
    status = await statusOf();
  }
  for (const name of sdkMcpServers) assert.deepEqual(status.find((s) => s.name === name), { name, status: 'connected' }, name);
  // The parked manifest was replayed: no traffic at all. One without tools replayed its initialize and listed the tools over
  // mcp_message. The others asked 2025-11-25 with capabilities {}, then listed the tools.
  assert.ok(!seen.some(([s]) => s === 'parked'));
  assert.deepEqual(seen.filter(([s]) => s === 'listless').map(([, m]) => m), ['tools/list']);
  for (const name of live) {
    assert.deepEqual(seen.filter(([s]) => s === name).map(([, m]) => m), ['initialize', 'notifications/initialized', 'tools/list'], name);
    const asked = seen.find(([s, m]) => s === name && m === 'initialize')[2];
    assert.equal(asked.protocolVersion, '2025-11-25');
    assert.deepEqual(asked.capabilities, {});
  }
  // FAKE_CLAUDE_MCP_LOG: one line per connect, saying what went over mcp_message; the replayed tools keep their _meta.
  const connects = Object.fromEntries(fs.readFileSync(mcpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((c) => [c.server, c]));
  assert.deepEqual(Object.fromEntries(Object.entries(connects).map(([s, c]) => [s, c.handshake])), {
    parked: 'none', listless: 'tools/list', newer: 'full', bare: 'full', badtools: 'full', badmeta: 'full', nomanifest: 'full',
  });
  assert.deepEqual(connects.parked.tools, tools);

  // A second initialize answers success and connects nothing again: each well-formed manifest reads already_connected, a malformed one
  // still malformed (the CLI sorts those out first).
  const traffic = seen.length;
  const again = await p.request('initialize', { sdkMcpServers, sdkMcpServerManifests: manifests });
  assert.equal(again.subtype, 'success');
  assert.deepEqual(again.response.sdk_mcp_manifests_parked, {
    parked: 'already_connected', newer: 'already_connected', bare: 'malformed', badtools: 'already_connected', listless: 'already_connected',
    badmeta: 'already_connected',
  });
  await p.request('mcp_status');
  assert.equal(seen.length, traffic);
  await p.closeAndWait();

  // No manifests (null is none): no key. A server that answers 2026-07-28 is not supported by the legacy client and fails.
  const q = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  serveMcp(q, () => '2026-07-28');
  const plain = await q.request('initialize', { sdkMcpServers: ['newest'], sdkMcpServerManifests: null });
  assert.ok(!('sdk_mcp_manifests_parked' in plain.response));
  await q.until(() => q.frames.some((f) => f.request?.subtype === 'mcp_message'), 'the live initialize');
  let newest;
  for (let i = 0; i < 40 && !newest; i++) {
    newest = (await q.request('mcp_status')).response.mcpServers.find((s) => s.name === 'newest');
    if (!newest) await new Promise((r) => setTimeout(r, 25));
  }
  assert.deepEqual(newest, { name: 'newest', status: 'failed' });
  await q.closeAndWait();

  // FAKE_CLAUDE_MCP_CLIENT_PROTOCOL: a client that asks another version finds a 2025-11-25 manifest mismatched and handshakes asking its own.
  const r = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_MCP_CLIENT_PROTOCOL: '2025-06-18' } }), cwd });
  const rSeen = serveMcp(r);
  const rInit = await r.request('initialize', { sdkMcpServers: ['parked'], sdkMcpServerManifests: { parked: manifests.parked } });
  assert.deepEqual(rInit.response.sdk_mcp_manifests_parked, { parked: 'protocol_version_mismatch' });
  await r.until(() => rSeen.some(([, m]) => m === 'tools/list'), 'the live handshake');
  assert.equal(rSeen[0][2].protocolVersion, '2025-06-18');
  await r.closeAndWait();
});

// ---------------------------------------------------------------------------------------------------------------
// Turns, priorities and stopping (TF 5.4, 5.8; as 2.1.292 does them)

const userFrame = (text, o = {}) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', ...o });

await test('capabilities: 2.1.312\'s lists; FAKE_CLAUDE_NO_SEND_NOW drops send now; session_state_changed only with the env opt-in', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd, stateEvents: false });
  assert.deepEqual((await p.request('initialize', { perTaskStopAffordance: true })).response.capabilities, ['ui_surface_v1', 'mcp_call_result_not_for_model_v1', 'mcp_call_check_permissions_v1']);
  const from = p.frames.length;
  p.send(userFrame('hi', { uuid: crypto.randomUUID(), priority: 'later', origin: { kind: 'human' } }));
  const result = await p.frame((f) => f.type === 'result', 'result', from);
  const turn = p.frames.slice(from);
  assert.ok(turn.find((f) => f.subtype === 'init').capabilities.includes('interrupt_send_now_v1'));
  assert.equal(turn.find((f) => f.subtype === 'init').capabilities.length, 15);
  assert.ok(!turn.some((f) => f.subtype === 'session_state_changed'), 'no state events without the opt-in');
  assert.deepEqual(result.origin, { kind: 'human' });
  assert.equal(result.queued_turn_count, 0);
  assert.equal((await p.closeAndWait()).code, 0);

  const old = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_NO_SEND_NOW: '1' } }), cwd });
  await old.request('initialize');
  const frames = await old.turn('hi');
  assert.ok(!frames.find((f) => f.subtype === 'init').capabilities.includes('interrupt_send_now_v1'));
  assert.ok(frames.some((f) => f.subtype === 'session_state_changed'));
  await old.closeAndWait();
});

await test('bash: "now" from a person moves the command to the background, ends the turn aborted_tools, and its end wakes the CLI', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'bash');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_BASH_MS: '1500' } }), cwd, stateEvents: false });
  await p.request('initialize', { perTaskStopAffordance: true });
  const first = crypto.randomUUID();
  const now = crypto.randomUUID();
  const from = p.frames.length;
  p.send(userFrame('import the berths', { uuid: first, priority: 'later', origin: { kind: 'human' } }));
  const started = await p.frame((f) => f.subtype === 'task_started' && f.task_type === 'local_bash', 'task_started', from);
  assert.equal(started.is_backgrounded, false);
  setScenario(personal.dir, 'ok');
  p.send(userFrame('also check the README', { uuid: now, priority: 'now', origin: { kind: 'human' } }));
  const aborted = await p.frame((f) => f.type === 'result', 'the preempted result', from);
  assert.deepEqual([aborted.subtype, aborted.terminal_reason, aborted.user_message_uuids, aborted.queued_turn_count], ['success', 'aborted_tools', [first], 1]);
  const moved = p.frames.slice(from).find((f) => f.type === 'user' && f.tool_use_result?.backgroundedToDeliverMessage);
  assert.equal(moved.tool_use_result.backgroundTaskId, started.task_id);
  assert.match(moved.message.content[0].content, /^Command was moved to the background \(ID: b[0-9a-f]{8}\)/);
  assert.ok(p.frames.slice(from).some((f) => f.subtype === 'task_updated' && f.patch?.is_backgrounded === true));
  const second = await p.frame((f) => f.type === 'result' && f.user_message_uuids?.[0] === now, 'the "now" turn', from);
  assert.equal(second.queued_turn_count, 0);
  // The command finishes as a background task, and the CLI runs a turn by itself for it: no uuids, origin task-notification.
  await p.frame((f) => f.subtype === 'task_notification' && f.task_id === started.task_id && f.status === 'completed', 'the command finished', from, 5000);
  const wake = await p.frame((f) => f.type === 'result' && f.origin?.kind === 'task-notification', 'the wake turn', from, 5000);
  assert.equal(wake.user_message_uuids, undefined);
  // command_lifecycle as probed: the preempted command is cancelled, the "now" one starts after it and completes; the wake turn has none.
  const lifecycle = p.frames.slice(from).filter((f) => f.type === 'command_lifecycle').map((f) => [f.command_uuid === first ? 'first' : 'now', f.state]);
  assert.deepEqual(lifecycle, [['first', 'queued'], ['first', 'started'], ['now', 'queued'], ['first', 'cancelled'], ['now', 'started'], ['now', 'completed']], JSON.stringify(lifecycle));
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('bash: "now" with no origin (or from an older CLI) waits for the command, then ends the turn aborted_tools', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'bash');
  const cwd = project(home);
  for (const [extra, origin] of [[{}, undefined], [{ FAKE_CLAUDE_NO_SEND_NOW: '1' }, { kind: 'human' }]]) {
    const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_BASH_MS: '600', ...extra } }), cwd, stateEvents: false });
    await p.request('initialize', { perTaskStopAffordance: true });
    const from = p.frames.length;
    p.send(userFrame('import the berths', { uuid: crypto.randomUUID(), priority: 'later' }));
    await p.frame((f) => f.subtype === 'task_started', 'task_started', from);
    p.send(userFrame('also this', { uuid: crypto.randomUUID(), priority: 'now', ...(origin ? { origin } : {}) }));
    const r = await p.frame((f) => f.type === 'result', 'result', from);
    assert.equal(r.terminal_reason, 'aborted_tools');
    const done = p.frames.findIndex((f, i) => i >= from && f.type === 'user' && f.message?.content?.[0]?.content === '(Bash completed with no output)');
    assert.ok(done > 0);
    // Finished where it started: its task ends with a completed notification before the tool result (bash-now-292), so none stays live.
    const started = p.frames.slice(from).find((f) => f.subtype === 'task_started');
    const ended = p.frames.findIndex((f, i) => i >= from && f.subtype === 'task_notification' && f.task_id === started.task_id);
    assert.ok(ended > 0 && ended < done, 'the notification comes before the tool result');
    assert.deepEqual([p.frames[ended].status, p.frames[ended].summary, p.frames[ended].run_id], ['completed', 'Run the berth import', started.run_id]);
    assert.ok(!p.frames.slice(from).some((f) => f.subtype === 'task_updated'), 'nothing moved');
    await p.frame((f) => f.type === 'result' && f !== r, 'the "now" turn', from);
    await p.closeAndWait();
  }
});

await test('bash: an interrupt kills the foreground command, and its task ends with it', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'bash');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_BASH_MS: '5000' } }), cwd, stateEvents: false });
  await p.request('initialize', { perTaskStopAffordance: true });
  const from = p.frames.length;
  p.send(userFrame('import the berths', { uuid: crypto.randomUUID(), priority: 'later', origin: { kind: 'human' } }));
  const started = await p.frame((f) => f.subtype === 'task_started', 'task_started', from);
  await p.request('interrupt');
  await p.frame((f) => f.type === 'result', 'the interrupted result', from);
  const ends = p.frames.slice(from).filter((f) => f.task_id === started.task_id && (f.subtype === 'task_updated' || f.subtype === 'task_notification'));
  assert.deepEqual(ends.map((f) => [f.subtype, f.patch?.status ?? f.status, f.run_id]), [['task_updated', 'killed', started.run_id], ['task_notification', 'stopped', started.run_id]]);
  await p.closeAndWait();
});

await test('interrupt: without perTaskStopAffordance it kills background agents and workflows, at idle too; with it, only the turn', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'agents');
  const cwd = project(home);
  for (const declared of [false, true]) {
    const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd, stateEvents: false });
    await p.request('initialize', declared ? { perTaskStopAffordance: true } : {});
    const from = p.frames.length;
    p.sendUser('run the checks');
    await p.frame((f) => f.type === 'result', 'result', from);
    const ir = await p.request('interrupt');   // idle: no turn runs
    assert.deepEqual(ir.response, { still_queued: [] });
    await new Promise((r) => setTimeout(r, 100));
    const killed = p.frames.slice(from).filter((f) => f.subtype === 'task_updated' && f.patch?.status === 'killed');
    const stopped = p.frames.slice(from).filter((f) => f.subtype === 'task_notification' && f.status === 'stopped');
    assert.equal(killed.length, declared ? 0 : 2, `killed with the flag ${declared}`);
    assert.equal(stopped.length, declared ? 0 : 2);
    p.child.kill('SIGTERM');
    await p.exited;
  }
});

await test('background: the agent asks after the turn\'s result (agent_id), finishes once answered, and the CLI wakes for it', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'background');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_BG_MS: '200' } }), cwd, stateEvents: false });
  await p.request('initialize', { perTaskStopAffordance: true });
  const from = p.frames.length;
  p.send(userFrame('index with permission', { uuid: crypto.randomUUID(), priority: 'later', origin: { kind: 'human' } }));
  const result = await p.frame((f) => f.type === 'result', 'the turn', from);
  const started = p.frames.slice(from).find((f) => f.subtype === 'task_started');
  // 2.1.292's order and run ids: the level lists the starting agent (its run_id) before its task_started.
  const level = p.frames.slice(from).find((f) => f.subtype === 'background_tasks_changed');
  assert.ok(p.frames.indexOf(level) < p.frames.indexOf(started), 'the level first');
  assert.match(started.run_id, /^[0-9a-z]{9}-[0-9a-f]{8}$/);
  assert.equal(level.tasks[0].run_id, started.run_id);
  const ask = await p.frame((f) => f.type === 'control_request' && f.request.subtype === 'can_use_tool', 'the agent\'s ask', from);
  assert.ok(p.frames.indexOf(ask) > p.frames.indexOf(result), 'asked after the result');
  assert.equal(ask.request.agent_id, started.task_id);
  p.send({ type: 'control_response', response: { subtype: 'success', request_id: ask.request_id, response: { behavior: 'allow', updatedInput: ask.request.input } } });
  const completed = await p.frame((f) => f.subtype === 'task_notification' && f.status === 'completed', 'completed', from, 5000);
  assert.equal(completed.run_id, started.run_id);
  const wake = await p.frame((f) => f.type === 'result' && f.origin?.kind === 'task-notification', 'the wake turn', from, 5000);
  assert.match(p.frames.slice(p.frames.indexOf(ask)).find((f) => f.type === 'assistant').message.content[0].text, /^Noted: Index the berths finished/);
  assert.equal(wake.user_message_uuids, undefined);
  assert.equal((await p.closeAndWait()).code, 0);
});

await test('stdin closed while a background task runs: the process holds until a SIGTERM', async () => {
  const home = tempHome();
  const personal = writeDefaultProfile(home);
  setScenario(personal.dir, 'agents');
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd, stateEvents: false });
  await p.request('initialize', { perTaskStopAffordance: true });
  const from = p.frames.length;
  p.sendUser('run the checks');
  await p.frame((f) => f.type === 'result', 'result', from);
  p.close();
  const early = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r('held'), 600))]);
  assert.equal(early, 'held');
  p.child.kill('SIGTERM');
  assert.equal((await p.exited).code, 143);
});

// ---------------------------------------------------------------------------------------------------------------

for (const c of cleanups.reverse()) {
  try {
    c();
  } catch {
    /* ignore */
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
