// Adversarial LoginRunner cases (TF 1.8): URL output without a newline or split across writes, the url-file write race, pasted-code
// framing, split stderr, invalid --email hints, concurrent attempts. Scripted fake binaries in a temp HOME; placeholder URLs only.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { LoginRunner, parseLoginStdout, stripTerminalEscapes } from '../../../src/main/accounts/LoginRunner';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempHome, readInvocationLog, type TempHome } from '../../fixtures/home.mjs';

let h: TempHome;
let cwd: string;
let logFile: string;
const savedMuxHome = process.env.MUXCODE_HOME;
const runners: LoginRunner[] = [];

beforeAll(() => {
  h = makeTempHome();
  process.env.MUXCODE_HOME = h.home;
  cwd = h.path('userData');
  mkdirSync(cwd, { recursive: true });
  logFile = h.path('fake-claude.log');
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.dispose()));
});
afterAll(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
});

const AUTH = 'https://claude.com/cai/oauth/authorize';

function script(name: string, body: string): string {
  const p = h.path(`${name}.sh`);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
}

function makeRunner(binary: string, extraEnv: Record<string, string> = {}) {
  const loginDir = h.path(`login-${runners.length}-${Date.now()}`);
  const env = fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extraEnv } });
  const runner = new LoginRunner({ binary: () => binary, baseEnv: () => env, loginDir, cwd });
  runners.push(runner);
  const events: LoginAttemptInfo[] = [];
  runner.on('changed', (e: LoginAttemptInfo) => events.push(e));
  const waitFor = (id: string, pred: (i: LoginAttemptInfo) => boolean, ms = 6000) => new Promise<LoginAttemptInfo>((resolve, reject) => {
    const now = runner.get(id);
    if (now && pred(now)) return resolve(now);
    const on = (e: LoginAttemptInfo) => {
      if (e.attemptId === id && pred(e)) { clearTimeout(timer); runner.off('changed', on); resolve(e); }
    };
    const timer = setTimeout(() => { runner.off('changed', on); reject(new Error(`timeout; state ${runner.get(id)?.state}`)); }, ms);
    runner.on('changed', on);
  });
  return { runner, events, loginDir, waitFor };
}

function profileDir(name: string): string {
  const dir = h.path(`.claude-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('stdout URL framing', () => {
  it('parseLoginStdout: whitespace completes a URL; end of output only with atEnd; BEL-less OSC-8 (ST) is stripped', () => {
    const url = `${AUTH}?state=s1`;
    expect(parseLoginStdout(`If the browser didn't open, visit: ${url} Paste code here if prompted > `).manualUrl).toBe(url);
    expect(parseLoginStdout(`If the browser didn't open, visit: ${url}`).manualUrl).toBeUndefined();
    expect(parseLoginStdout(`If the browser didn't open, visit: ${url}`, true).manualUrl).toBe(url);
    expect(stripTerminalEscapes(`visit: \x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\ then \x07`)).toBe(`visit: ${url} then \x07`);
  });

  it('a URL line without a trailing newline is picked up once the output settles', async () => {
    const bin = script('no-newline', `printf "Opening browser to sign in…\\nIf the browser didn't open, visit: ${AUTH}?state=s3"\nexec sleep 30`);
    const { runner, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('nonl') });
    const waiting = await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    expect(waiting.url).toBe(`${AUTH}?state=s3`);
    runner.cancel(info.attemptId);
  });

  it('a URL split across two quick writes is reported whole', async () => {
    const bin = script('split', [
      `printf "If the browser didn't open, visit: ${AUTH.slice(0, 30)}"`,
      'sleep 0.02',
      `printf "${AUTH.slice(30)}?state=s4\\nPaste code here if prompted > "`,
      'exec sleep 30',
    ].join('\n'));
    const { runner, events, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('split') });
    await waitFor(info.attemptId, (i) => i.url === `${AUTH}?state=s4`);
    await new Promise((r) => setTimeout(r, 400));
    expect(events.filter((e) => e.url !== undefined).pop()!.url).toBe(`${AUTH}?state=s4`);
    runner.cancel(info.attemptId);
  });

  it('a URL whose rest arrives after the settle time replaces the provisional one (and the paste uses its state)', async () => {
    const stdinLog = h.path('stdin-late.log');
    const gate = h.path('late.gate');
    const bin = script('late-rest', [
      `printf '%s' "If the browser didn't open, visit: ${AUTH}?code=true"`,
      `while [ ! -e '${gate}' ]; do sleep 0.05; done`,
      `printf '%s\\n%s' '&state=late7' 'Paste code here if prompted > '`,
      `while IFS= read -r line; do printf '%s\\n' "$line" >> '${stdinLog}'; done`,
    ].join('\n'));
    const { runner, events, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('late') });
    await waitFor(info.attemptId, (i) => i.url === `${AUTH}?code=true`);
    writeFileSync(gate, '');
    await waitFor(info.attemptId, (i) => i.url === `${AUTH}?code=true&state=late7`);
    expect(events.filter((e) => e.url !== undefined).map((e) => e.url).filter((u, i, all) => u !== all[i - 1]))
      .toEqual([`${AUTH}?code=true`, `${AUTH}?code=true&state=late7`]);
    runner.submitCode(info.attemptId, 'c0de');
    const deadline = Date.now() + 3000;
    while (!existsSync(stdinLog) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 50));
    expect(readFileSync(stdinLog, 'utf8')).toBe('c0de#late7\n');
    runner.cancel(info.attemptId);
  });
});

describe('url file race', () => {
  it('a url file that is still being written is not used; the complete one is', async () => {
    // The script finds the url file path baked into the BROWSER helper and writes it in two steps (as a slow printf could).
    const gate = h.path('race.gate');
    const bin = script('slow-browser', [
      `urlfile=$(sed -n "s/.*> '\\(.*\\)'$/\\1/p" "$BROWSER")`,
      `printf '%s' '${AUTH}?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback&sta' > "$urlfile"`,
      `printf "If the browser didn't open, visit: ${AUTH}?state=manual\\nPaste code here if prompted > "`,
      `while [ ! -e '${gate}' ]; do sleep 0.05; done`,
      `printf 'te=auto\\n' >> "$urlfile"`,
      'exec sleep 30',
    ].join('\n'));
    const { runner, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('race') });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    await new Promise((r) => setTimeout(r, 400));                                    // several url-file polls see the partial write
    expect(runner.urlToOpen(info.attemptId)).toBe(`${AUTH}?state=manual`);        // partial file ignored, manual URL used meanwhile
    writeFileSync(gate, '');
    const deadline = Date.now() + 3000;
    while (!runner.urlToOpen(info.attemptId)?.includes('state=auto') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(runner.urlToOpen(info.attemptId)).toBe(`${AUTH}?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback&state=auto`);
    expect(runner.get(info.attemptId)!.url).toBe(`${AUTH}?state=manual`);            // info.url stays the manual (copyable) URL
    runner.cancel(info.attemptId);
    await runner.waitForExit(info.attemptId);
  });
});

describe('pasted codes and stderr', () => {
  it('only the first line is sent, with #state from the manual URL; a code with # is sent as is', async () => {
    const stdinLog = h.path('stdin.log');
    const bin = script('echo-stdin', [
      `printf '%s\\n%s' "If the browser didn't open, visit: ${AUTH}?code=true&state=st%2B5" 'Paste code here if prompted > '`,
      `while IFS= read -r line; do printf '%s\\n' "$line" >> '${stdinLog}'; done`,
    ].join('\n'));
    const { runner, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('stdin') });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    runner.submitCode(info.attemptId, '\n  first-code \nsecond line; rm -rf x\n');
    runner.submitCode(info.attemptId, 'abc#xyz');
    const deadline = Date.now() + 3000;
    while ((!existsSync(stdinLog) || readFileSync(stdinLog, 'utf8').split('\n').length < 3) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(readFileSync(stdinLog, 'utf8')).toBe('first-code#st+5\nabc#xyz\n');
    runner.cancel(info.attemptId);
  });

  it('"Invalid code" split across stderr writes gives awaiting_code with the whole message', async () => {
    const bin = script('split-stderr', [
      `printf "If the browser didn't open, visit: ${AUTH}?state=s6\\nPaste code here if prompted > "`,
      'while IFS= read -r line; do printf "Invalid co" >&2; sleep 0.05; printf "de. Please make sure the full code was copied.\\n" >&2; done',
    ].join('\n'));
    const { runner, waitFor } = makeRunner(bin);
    const info = runner.start({ configDir: profileDir('stderr') });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    runner.submitCode(info.attemptId, 'x#y');
    const again = await waitFor(info.attemptId, (i) => i.state === 'awaiting_code');
    expect(again.error).toBe('Invalid code. Please make sure the full code was copied.');
    runner.cancel(info.attemptId);
  });
});

describe('attempt isolation and argv safety', () => {
  it('an --email hint that could read as an option (or holds whitespace) fails without spawning', () => {
    const { runner } = makeRunner(FAKE_CLAUDE_BIN);
    const dir = profileDir('hint');
    const before = readInvocationLog(logFile).length;
    for (const emailHint of ['--console', '-x@example.com', 'alex@example.com --sso', 'alex\n@example.com', 'not-an-email']) {
      const info = runner.start({ configDir: dir, emailHint });
      expect(info.state).toBe('error');
      expect(info.error).toMatch(/not a usable email/);
    }
    expect(readInvocationLog(logFile).length).toBe(before);
  });

  it('two concurrent attempts have separate files and processes; cancelling one leaves the other running to success', async () => {
    const { runner, loginDir, waitFor } = makeRunner(FAKE_CLAUDE_BIN);
    const dirA = profileDir('iso-a');
    const dirB = profileDir('iso-b');
    const a = runner.start({ configDir: dirA });
    const b = runner.start({ configDir: dirB });
    expect(a.attemptId).not.toBe(b.attemptId);
    await Promise.all([waitFor(a.attemptId, (i) => i.state === 'awaiting_browser'), waitFor(b.attemptId, (i) => i.state === 'awaiting_browser')]);
    expect(runner.get(a.attemptId)!.url).not.toBe(runner.get(b.attemptId)!.url);    // each CLI has its own state
    expect(readdirSync(loginDir).filter((f) => f.endsWith('.sh')).sort()).toEqual([`${a.attemptId}.sh`, `${b.attemptId}.sh`].sort());
    runner.cancel(a.attemptId);
    await runner.waitForExit(a.attemptId);
    expect(runner.get(b.attemptId)!.state).toBe('awaiting_browser');
    expect(readdirSync(loginDir).some((f) => f.startsWith(a.attemptId))).toBe(false);
    runner.submitCode(b.attemptId, 'good');
    await waitFor(b.attemptId, (i) => i.state === 'success');
    await runner.waitForExit(b.attemptId);
    expect(runner.get(a.attemptId)!.state).toBe('cancelled');
    expect(existsSync(path.join(dirA, '.claude.json'))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(dirB, '.claude.json'), 'utf8')).oauthAccount).toBeTruthy();
    expect(readdirSync(loginDir)).toEqual([]);
  });
});

describe('static guarantees of src/main/accounts', () => {
  it('never opens network connections (the CLI callback port is never probed), never reads credentials, never runs security', () => {
    const dir = path.resolve(__dirname, '../../../src/main/accounts');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/from 'node:(http|https|net|tls|dgram)'|require\(['"](node:)?(http|https|net)['"]\)|\bfetch\(|XMLHttpRequest|WebSocket/);
      expect(src, f).not.toMatch(/\/usr\/bin\/security|['"]security['"]|find-generic-password|dump-keychain/);
      // `.credentials.json` may only be probed for presence (fs.access), never read
      for (const m of src.matchAll(/^.*\.credentials\.json.*$/gm)) expect(m[0], f).not.toMatch(/readFile|createReadStream|open\(/);
    }
  });
});
