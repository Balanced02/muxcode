#!/usr/bin/env node
// Runs the interactive fake CLI (apps/desktop/tests/fixtures/fake-claude-interactive.mjs) through the real node-pty, the way TerminalManager's
// kind 'claude' does (docs/ARCHITECTURE.md §5.9): terminalArgs-style argv, a terminal env without any CLAUDE*/ANTHROPIC_* key,
// a new session on the default profile, then a fork of that transcript into a second profile (TF 3.5). Prints the banners.
// Temp HOME only (never the real profiles); removed at the end.
// Run under Electron's Node:  ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/check-terminal.cjs   (plain node works too)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const desktop = path.resolve(__dirname, '..', 'apps', 'desktop');
const FAKE = path.join(desktop, 'tests', 'fixtures', 'fake-claude.mjs');
const SETTINGS = ['--settings', '{"autoContinueAtUsageLimit":false}'];
const TIMEOUT_MS = 15000;

const runtime = process.versions.electron
  ? `electron ${process.versions.electron} (node ${process.versions.node}, modules ${process.versions.modules})`
  : `node ${process.versions.node} (modules ${process.versions.modules})`;

function log(msg) {
  console.log(`[check-terminal] ${msg}`);
}

function fail(msg) {
  console.error(`[check-terminal] FAILED: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

/** The fake is a `#!/usr/bin/env node` script, so a real `node` must be on the child PATH (Electron's execPath is not one). */
function findNodeDir() {
  if (!process.versions.electron) return path.dirname(process.execPath);
  for (const dir of (process.env.PATH || '').split(':')) {
    if (!dir || !path.isAbsolute(dir)) continue;
    try {
      fs.accessSync(path.join(dir, 'node'), fs.constants.X_OK);
      return dir;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Spawns one pty and collects its output; `waitFor(text)` resolves once the (CR-stripped) output contains it. */
function startPty(pty, args, o) {
  const term = pty.spawn(FAKE, args, { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
  const state = { out: '', exit: null, waiters: [] };
  const check = () => {
    const text = state.out.replace(/\r/g, '');
    state.waiters = state.waiters.filter((w) => {
      if (!text.includes(w.needle)) return true;
      clearTimeout(w.timer);
      w.resolve(text);
      return false;
    });
  };
  term.onData((d) => {
    state.out += d;
    check();
  });
  const exited = new Promise((resolve) => {
    term.onExit((e) => {
      state.exit = e;
      for (const w of state.waiters) {
        clearTimeout(w.timer);
        w.reject(new Error(`process exited (${JSON.stringify(e)}) before printing ${JSON.stringify(w.needle)}; output:\n${state.out}`));
      }
      state.waiters = [];
      resolve(e);
    });
  });
  const waitFor = (needle) =>
    new Promise((resolve, reject) => {
      const w = { needle, resolve, reject, timer: setTimeout(() => reject(new Error(`timed out waiting for ${JSON.stringify(needle)}; output:\n${state.out}`)), TIMEOUT_MS) };
      state.waiters.push(w);
      check();
    });
  const waitExit = () =>
    Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for exit')), TIMEOUT_MS))]);
  return { term, state, waitFor, waitExit, text: () => state.out.replace(/\r/g, '') };
}

function bannerOf(text, sid) {
  const end = text.indexOf(`session ${sid}`);
  return text.slice(0, end + `session ${sid}`.length).split('\n').map((l) => `    ${l}`).join('\n');
}

async function main() {
  let pty;
  try {
    pty = require('node-pty');
  } catch (err) {
    fail(`node-pty does not load under ${runtime}: ${err && err.message}`);
  }
  log(`node-pty loaded under ${runtime}`);
  const nodeDir = findNodeDir();
  if (!nodeDir) fail('no `node` on PATH (the fake CLI is a node script)');

  const fixtures = await import(pathToFileURL(path.join(desktop, 'tests', 'fixtures', 'home.mjs')).href);
  const h = fixtures.makeTempHome({ prefix: 'muxcode-check-terminal-' });
  try {
    fixtures.writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
    const work = fixtures.addProfile(h.home, 'work', { account: { email: 'work@example.com', orgName: 'Acme Ltd', orgType: 'claude_team' } });
    fs.mkdirSync(h.path('Projects', 'Harbor'), { recursive: true });
    const cwd = fs.realpathSync.native(h.path('Projects', 'Harbor'));
    const baseEnv = {
      HOME: h.home, USER: process.env.USER || 'alex', LOGNAME: process.env.USER || 'alex', PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${nodeDir}`,
      TMPDIR: process.env.TMPDIR || '/tmp', LANG: 'en_US.UTF-8', TERM: 'xterm-256color', COLORTERM: 'truecolor',
      MUXCODE_SESSION_ID: 'check-terminal', FAKE_CLAUDE_DELAY_MS: '0',
    };

    // 1. New session on the default profile (CLAUDE_CONFIG_DIR unset).
    const sidA = '00000000-0000-4000-8000-00000000000a';
    const a = startPty(pty, ['--session-id', sidA, '--model', 'claude-sonnet-4-5', '--permission-mode', 'default', ...SETTINGS],
      { cols: 100, rows: 30, cwd, env: baseEnv });
    let text = await a.waitFor(`session ${sidA}`);
    log(`default profile banner (pid ${a.term.pid}):\n${bannerOf(text, sidA)}`);
    if (!text.includes('config: default profile (CLAUDE_CONFIG_DIR unset)')) fail('the default profile banner does not say CLAUDE_CONFIG_DIR is unset');
    if (!text.includes('resume: none (new session)')) fail('expected a new session');
    if (!text.includes('MUXCODE_SESSION_ID=check-terminal 100x30')) fail('expected the terminal env and the 100x30 pty size in the banner');
    await a.waitFor('> ');
    a.term.write('the codeword is lighthouse\r');
    await a.waitFor('Echo: the codeword is lighthouse');
    a.term.resize(120, 40);
    await a.waitFor('[resized 120x40]');
    a.term.write('exit\r');
    const exitA = await a.waitExit();
    if (exitA.exitCode !== 0) fail(`"exit" should exit 0, got ${JSON.stringify(exitA)}`);
    const transcriptA = path.join(h.home, '.claude', 'projects', fixtures.projectSlug(cwd), `${sidA}.jsonl`);
    if (!fs.existsSync(transcriptA)) fail('no transcript for the default profile session');
    log(`echo, resize and "exit" OK (exit ${JSON.stringify(exitA)}); transcript has ${fixtures.readJsonl(transcriptA).length} records`);

    // 2. Continue on the work profile: --resume <absolute transcript> --fork-session --session-id (TF 3.5).
    const sidB = '00000000-0000-4000-8000-00000000000b';
    const b = startPty(pty, ['--resume', transcriptA, '--fork-session', '--session-id', sidB, '--model', 'claude-sonnet-4-5', '--permission-mode', 'default', ...SETTINGS],
      { cols: 100, rows: 30, cwd, env: { ...baseEnv, CLAUDE_CONFIG_DIR: work.dir } });
    text = await b.waitFor(`session ${sidB}`);
    log(`work profile banner (pid ${b.term.pid}):\n${bannerOf(text, sidB)}`);
    if (!text.includes(`config: CLAUDE_CONFIG_DIR=${work.dir}`)) fail('the work banner does not show CLAUDE_CONFIG_DIR');
    if (!text.includes(`resume: ${transcriptA} (fork)`)) fail('the work banner does not show the fork of the absolute transcript');
    await b.waitFor('> ');
    b.term.write('what was the codeword?\r');
    await b.waitFor('The codeword is lighthouse.');
    b.term.kill('SIGHUP');
    const exitB = await b.waitExit();
    const transcriptB = path.join(work.dir, 'projects', fixtures.projectSlug(cwd), `${sidB}.jsonl`);
    if (!fs.existsSync(transcriptB)) fail('no forked transcript in the work profile');
    log(`fork recalled the history; SIGHUP ended it (exit ${JSON.stringify(exitB)})`);
    log('OK');
  } finally {
    h.cleanup();
  }
}

const timer = setTimeout(() => {
  console.error('[check-terminal] FAILED: overall timeout');
  process.exit(1);
}, 4 * TIMEOUT_MS);

main().then(
  () => {
    clearTimeout(timer);
    process.exit(process.exitCode || 0);
  },
  (err) => {
    clearTimeout(timer);
    if (!process.exitCode) console.error(`[check-terminal] FAILED: ${err && err.stack ? err.stack : err}`);
    process.exit(1);
  },
);
