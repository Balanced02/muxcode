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
  constructor(args, { env, cwd, stdin = 'pipe' }) {
    this.child = spawn(FAKE_CLAUDE_BIN, args, { env, cwd, stdio: [stdin, 'pipe', 'pipe'] });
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
  assert.equal(r.stdout, '2.1.284 (Claude Code)\n');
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
  assert.equal(sysInit.model, 'claude-haiku-4-5-20251001');   // the id the alias runs, as the real CLI names it (TF 5.6)
  assert.equal(sysInit.permissionMode, 'default');
  assert.equal(sysInit.apiKeySource, 'none');
  assert.equal(sysInit.claude_code_version, '2.1.284');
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
  assert.equal(user.version, '2.1.284');
  assert.equal(user.entrypoint, 'sdk-ts');

  const { code } = await p.closeAndWait();
  assert.equal(code, 0);
  assert.ok(!exists(liveFile), 'sessions/<pid>.json removed');

  const log = readInvocationLog(logFile);
  assert.equal(log.length, 1);
  assert.equal(log[0].CLAUDE_CONFIG_DIR, null);
  assert.equal(log[0].hasUser, true);
  assert.equal(log[0].hasHome, true);
  assert.deepEqual(log[0].leakedKeys, ['ANTHROPIC_BASE_URL']);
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
  assert.equal(a.message.content[0].text, "You've hit your session limit · resets 3pm (UTC)");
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

await test('models: the 2.1.284 lineup (Fable keeping 2.1.280\'s [1m] value), each alias running its resolved id with that model\'s window and default effort (TF 5.6)', async () => {
  const home = tempHome();
  writeDefaultProfile(home);
  const cwd = project(home);
  const p = new Fake(sessionArgs(), { env: fakeClaudeEnv(home), cwd });
  const init = await p.request('initialize');
  assert.deepEqual(init.response.models.map((m) => [m.value, m.resolvedModel, m.displayName]), [
    ['default', 'claude-opus-5-5', 'Default (recommended)'], ['opus', 'claude-opus-5-5', 'Opus'],
    ['claude-fable-5-1[1m]', 'claude-fable-5-1[1m]', 'Fable'], ['sonnet', 'claude-sonnet-5-5', 'Sonnet'],
    ['haiku', 'claude-haiku-4-5-20251001', 'Haiku'],
  ]);
  assert.equal(init.response.models[3].description, 'Sonnet 5.5 · Efficient for routine tasks');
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
  assert.deepEqual(await runs('claude-fable-5-1[1m]'), ['claude-fable-5-1[1m]', 'high', 1_000_000, 967_000]);
  assert.deepEqual(await runs('haiku'), ['claude-haiku-4-5-20251001', null, 200_000, 167_000]);
  // `sonnet-5-5` is no alias: sent as the literal string, with the unknown-model defaults.
  assert.deepEqual(await runs('sonnet-5-5'), ['sonnet-5-5', 'high', 200_000, 167_000]);
  assert.equal((await p.closeAndWait()).code, 0);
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
  assert.equal((await p.request('initialize')).subtype, 'error');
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
  const haiku = 'claude-haiku-4-5-20251001';

  // A start on Haiku: requested, not available. The model alone turns it on at the session's own level, and off again.
  const p = new Fake(sessionArgs('--model', 'haiku'), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await p.request('initialize')).subtype, 'success');
  assert.deepEqual(await applied(p), [haiku, null, false, true, false]);
  assert.deepEqual(await step(p, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'medium', true, true, true]);
  assert.deepEqual(await step(p, 'set_model', { model: 'haiku' }), [haiku, null, false, true, false]);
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
  assert.deepEqual(await step(q, 'set_model', { model: 'haiku' }), [haiku, null, false, true, false]);
  assert.deepEqual(await step(q, 'apply_flag_settings', { settings: { effortLevel: 'high' } }), [haiku, null, false, false, false]);
  assert.deepEqual(await step(q, 'set_model', { model: 'sonnet' }), ['claude-sonnet-5-5', 'high', false, false, true]);
  assert.equal((await q.closeAndWait()).code, 0);

  // Turned off by hand, no model change brings it back.
  const r = new Fake(sessionArgs('--model', 'opus'), { env: fakeClaudeEnv(home), cwd });
  assert.equal((await r.request('initialize')).subtype, 'success');
  await step(r, 'apply_flag_settings', { settings: { ultracode: true, effortLevel: 'xhigh' } });
  assert.deepEqual(await step(r, 'apply_flag_settings', { settings: { ultracode: null } }), ['claude-opus-5-5', 'xhigh', false, false, true]);
  assert.deepEqual(await step(r, 'set_model', { model: 'haiku' }), [haiku, null, false, false, false]);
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
  assert.equal(frames.find((f) => f.type === 'assistant').error, 'authentication_failed');
  const r = frames.find((f) => f.type === 'result');
  assert.equal(r.is_error, true);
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
  assert.match(r.stdout, /You've hit your session limit/);
  const sid = r.stdout.match(/session ([0-9a-f-]{36})/)[1];
  const recs = readJsonl(path.join(personal.dir, 'projects', projectSlug(cwd), `${sid}.jsonl`));
  assert.equal(recs.find((x) => x.isApiErrorMessage).entrypoint, 'cli');
  assert.equal(fs.readdirSync(path.join(personal.dir, 'sessions')).length, 0);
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
