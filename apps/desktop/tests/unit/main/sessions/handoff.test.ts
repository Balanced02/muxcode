// Handoff package, summary render, JSON parsing and the one-shot regenerate turn (ARCHITECTURE §5.16, DESIGN §6.3).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Conversation, GitStatus, HandoffPackage, TaskItem } from '@shared/models';
import { ClaudeProcess, type ClaudeProcessOptions } from '../../../../src/main/claude/ClaudeProcess';
import {
  buildHandoffPackage, HANDOFF_PREAMBLE, parseSectionsJson, recommendMode, regenerateWithClaude, renderHandoffSummary, SUMMARY_MODE_MIN_TOKENS,
  transcriptExcerpt,
} from '../../../../src/main/sessions/handoff';
import { makeTempDir } from '../../../fixtures/home.mjs';

const CWD = '/Users/alex/Projects/harbor';
const NOW = 1_789_000_000_000;

function conversation(over: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1', projectId: 'proj-1', title: 'Carer home layout pass', cwd: CWD, createdAt: NOW - 1000, updatedAt: NOW,
    permissionMode: 'default', segments: [], origin: 'app', ...over,
  };
}

let seq = 0;
const ts = () => NOW - 100_000 + ++seq;
const user = (text: string, o: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id: `u${++seq}`, text, ts: ts(), segmentIndex: 0, ...o });
const said = (text: string, o: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem => ({ kind: 'assistant_text', id: `a${++seq}`, text, ts: ts(), segmentIndex: 0, ...o });
const tool = (name: string, input: unknown): ChatItem => ({ kind: 'tool_use', id: `t${++seq}`, toolUseId: `toolu_${seq}`, name, input, status: 'done', ts: ts(), segmentIndex: 0 });

const ITEMS: ChatItem[] = [
  user('Fix the header overlap on the carer home screen. It breaks on small phones.'),
  said('I looked at the layout. We decided to extract the avatar into its own component.'),
  tool('Read', { file_path: `${CWD}/src/screens/CarerHome.tsx` }),
  tool('Edit', { file_path: `${CWD}/src/components/Avatar.tsx`, old_string: 'a', new_string: 'b' }),
  tool('Grep', { pattern: 'header', path: `${CWD}/src` }),
  said('Subagent chatter.', { parentToolUseId: 'toolu_x' }),
  user('Also make the greeting truncate.'),
  said('I switched the greeting to a single line with an ellipsis instead of wrapping. Should I add a compact snapshot test next?'),
  tool('Edit', { file_path: `${CWD}/src/screens/CarerHome.tsx`, old_string: 'c', new_string: 'd' }),
  user('Continue from where you left off.', { synthetic: true }),
];

const GIT: GitStatus = {
  isRepo: true, root: CWD, branch: 'feature/carer-home', head: 'abc1234', ahead: 0, behind: 0, additions: 42, deletions: 7,
  files: [
    { path: 'src/screens/CarerHome.tsx', status: 'M', staged: false, unstaged: true, additions: 30, deletions: 5 },
    { path: 'src/components/Avatar.tsx', status: '?', staged: false, unstaged: true, additions: 12, deletions: 0 },
  ],
};

const TASKS: TaskItem[] = [
  { id: '1', content: 'Extract avatar', status: 'completed' },
  { id: '2', content: 'Add compact snapshot test', status: 'in_progress' },
  { id: '3', content: 'Update the changelog', status: 'pending' },
];

describe('recommendMode', () => {
  it('full_history below 100k or unknown, summary at and above', () => {
    expect(SUMMARY_MODE_MIN_TOKENS).toBe(100_000);
    expect(recommendMode(undefined)).toBe('full_history');
    expect(recommendMode(Number.NaN)).toBe('full_history');
    expect(recommendMode(0)).toBe('full_history');
    expect(recommendMode(99_999)).toBe('full_history');
    expect(recommendMode(100_000)).toBe('summary');
    expect(recommendMode(420_000)).toBe('summary');
  });
});

describe('buildHandoffPackage', () => {
  it('is deterministic and fills the six items in order', () => {
    const a = buildHandoffPackage(conversation(), ITEMS, GIT, TASKS, NOW);
    const b = buildHandoffPackage(conversation(), structuredClone(ITEMS), structuredClone(GIT), structuredClone(TASKS), NOW);
    expect(b).toEqual(a);
    expect(a.items.map((i) => i.key)).toEqual(['objective', 'conversation', 'files', 'working_tree', 'decisions', 'tasks']);
    expect(a.items.every((i) => i.included)).toBe(true);
    expect(a.generatedBy).toBe('local');
    expect(a.generatedAt).toBe(NOW);
    // 2 human prompts (the synthetic continue prompt does not count) + 2 top-level assistant texts
    expect(a.messageCount).toBe(4);
    const detail = Object.fromEntries(a.items.map((i) => [i.key, i.detail]));
    expect(detail.objective).toBe('Carer home layout pass');
    expect(detail.conversation).toBe(`4 messages → ${a.wordCount} words`);
    expect(detail.files).toBe('3 files');
    expect(detail.working_tree).toBe('2 changed · feature/carer-home');
    expect(detail.decisions).toBe('2 entries');
    expect(detail.tasks).toBe('2 open');
  });

  it('writes the four sections from git, prompts, decisions and open tasks', () => {
    const pkg = buildHandoffPackage(conversation(), ITEMS, GIT, TASKS, NOW);
    const s = pkg.sections;
    expect(s.project.split('\n')[0]).toBe('harbor — Branch feature/carer-home, 2 files modified.');
    expect(s.project).toContain('Changed: src/screens/CarerHome.tsx, src/components/Avatar.tsx');
    // most recently used first, cwd-relative
    expect(s.project).toContain('Files: src/screens/CarerHome.tsx, src, src/components/Avatar.tsx');
    expect(s.objective.split('\n')[0]).toBe('Carer home layout pass');
    expect(s.objective).toContain('Initial request: Fix the header overlap on the carer home screen. It breaks on small phones.');
    expect(s.objective).toContain('Latest request: Also make the greeting truncate.');
    expect(s.objective).toMatch(/^Progress: /m);
    expect(s.objective).not.toContain('Subagent chatter');
    expect(s.decisions).toBe([
      '- We decided to extract the avatar into its own component.',
      '- I switched the greeting to a single line with an ellipsis instead of wrapping.',
    ].join('\n'));
    expect(s.next).toBe('- [~] Add compact snapshot test\n- [ ] Update the changelog');
    const words = Object.values(s).join(' ').split(/\s+/).filter(Boolean).length;
    expect(pkg.wordCount).toBe(words);
  });

  it('falls back to the last question, a clean tree, no repo and an unnamed session', () => {
    const clean: GitStatus = { ...GIT, files: [], additions: 0, deletions: 0, branch: 'main' };
    const pkg = buildHandoffPackage(conversation(), ITEMS, clean, [], NOW);
    expect(pkg.sections.next).toBe('Should I add a compact snapshot test next?');
    expect(pkg.sections.project).toBe('harbor — Branch main, working tree clean.\nFiles: src/screens/CarerHome.tsx, src, src/components/Avatar.tsx');
    expect(pkg.items.find((i) => i.key === 'working_tree')!.detail).toBe('clean · main');

    const bare = buildHandoffPackage(conversation({ title: 'New session' }), [], undefined, [], NOW);
    expect(bare.sections.project).toBe('harbor — not a git repository.');
    expect(bare.sections.objective).toBe('Continue the work in this repository.');
    expect(bare.sections.decisions).toBe('No decisions recorded.');
    expect(bare.sections.next).toBe('Review the current changes and decide the next step.');
    expect(bare.items.map((i) => i.detail)).toEqual([
      'Continue the work in this repository.', `0 messages → ${bare.wordCount} words`, '0 files', 'not a git repository', '0 entries', '0 open',
    ]);
    expect(bare.wordCount).toBe(Object.values(bare.sections).join(' ').split(/\s+/).filter(Boolean).length);
    expect(bare.messageCount).toBe(0);

    const unnamed = buildHandoffPackage(conversation({ title: 'New session' }), ITEMS, GIT, [], NOW);
    expect(unnamed.sections.objective.split('\n')[0]).toBe('Fix the header overlap on the carer home screen.');
    expect(unnamed.items[0]!.detail).toBe('Fix the header overlap on the carer home screen.');
  });
});

describe('renderHandoffSummary', () => {
  const pkg = buildHandoffPackage(conversation(), ITEMS, GIT, TASKS, NOW);
  const off = (p: HandoffPackage, ...keys: string[]): HandoffPackage => ({ ...p, items: p.items.map((i) => (keys.includes(i.key) ? { ...i, included: false } : i)) });

  it('renders the preamble, the four blocks and the message', () => {
    const text = renderHandoffSummary(pkg, '  Carry on with the snapshot test.  ');
    expect(text.startsWith(`${HANDOFF_PREAMBLE}\n\nPROJECT\nharbor — Branch feature/carer-home`)).toBe(true);
    const heads = text.split('\n').filter((l) => /^[A-Z]+$/.test(l));
    expect(heads).toEqual(['PROJECT', 'OBJECTIVE', 'DECISIONS', 'NEXT']);
    expect(text).toContain('\n\nNEXT\n- [~] Add compact snapshot test\n- [ ] Update the changelog\n\nCarry on with the snapshot test.');
    expect(text.endsWith('Carry on with the snapshot test.')).toBe(true);
    expect(renderHandoffSummary(pkg).endsWith('- [ ] Update the changelog')).toBe(true);
  });

  it('drops what excluded items contributed', () => {
    const text = renderHandoffSummary(off(pkg, 'files', 'working_tree', 'decisions', 'tasks', 'conversation'));
    expect(text).toContain('PROJECT\nharbor\n\nOBJECTIVE\nCarer home layout pass');
    expect(text).not.toContain('Files:');
    expect(text).not.toContain('Changed:');
    expect(text).not.toContain('Progress:');
    expect(text).not.toContain('DECISIONS');
    expect(text).not.toContain('NEXT');                 // only task lines were in it
    const noObjective = renderHandoffSummary(off(pkg, 'objective'));
    expect(noObjective).not.toContain('OBJECTIVE');
    expect(noObjective).toContain('Files: ');
  });

  it('renders edited sections verbatim', () => {
    const edited: HandoffPackage = { ...pkg, sections: { project: 'Harbor app', objective: 'Ship it', decisions: '- keep tabs', next: 'Write tests' } };
    expect(renderHandoffSummary(edited, 'Go')).toBe(`${HANDOFF_PREAMBLE}\n\nPROJECT\nHarbor app\n\nOBJECTIVE\nShip it\n\nDECISIONS\n- keep tabs\n\nNEXT\nWrite tests\n\nGo`);
  });
});

describe('transcriptExcerpt', () => {
  it('keeps the newest messages within the budget and reads oldest first', () => {
    const items = [user('one'), said('two'), tool('Bash', { command: 'npm test' }), user('three'), said('four', { parentToolUseId: 'x' })];
    expect(transcriptExcerpt(items)).toBe('User: one\n\nAssistant: two\n\nUser: three');
    expect(transcriptExcerpt(items, 'User: three'.length + 'Assistant: two'.length + 2)).toBe('Assistant: two\n\nUser: three');
    expect(transcriptExcerpt([user('x'.repeat(50))], 10)).toBe('User: xxxx');
    expect(transcriptExcerpt([user('summary', { handoffSummary: true })])).toBe('User (handoff summary): summary');
  });
});

describe('parseSectionsJson', () => {
  const json = { project: 'P', objective: 'O', decisions: 'D', next: 'N' };
  it('finds the first matching object leniently', () => {
    expect(parseSectionsJson(JSON.stringify(json))).toEqual(json);
    expect(parseSectionsJson(`Sure! Here it is:\n\`\`\`json\n${JSON.stringify(json, null, 2)}\n\`\`\`\nDone.`)).toEqual(json);
    expect(parseSectionsJson(`{"note": "not it"} then ${JSON.stringify({ ...json, objective: 'has } and { braces' })}`))
      .toEqual({ ...json, objective: 'has } and { braces' });
    expect(parseSectionsJson(JSON.stringify({ ...json, decisions: ['a', 'b'], next: '  N  ' }))).toEqual({ ...json, decisions: '- a\n- b', next: 'N' });
  });
  it('returns null when absent or malformed', () => {
    expect(parseSectionsJson('')).toBeNull();
    expect(parseSectionsJson('no json here')).toBeNull();
    expect(parseSectionsJson('{"project": "P", "objective": "O"}')).toBeNull();
    expect(parseSectionsJson('{"project": 1, "objective": "O", "decisions": "D", "next": "N"}')).toBeNull();
    expect(parseSectionsJson('{"project": "P", "objective": "O", "decisions": "D", "next": "N"')).toBeNull();
    expect(parseSectionsJson(undefined as unknown as string)).toBeNull();
  });
});

// A tiny protocol-speaking child (plain node): answers control requests, replies to the user frame according to SCRIPT_MODE and
// logs every stdin line to SCRIPT_LOG.
const SCRIPT = String.raw`
const fs = require('fs');
const readline = require('readline');
const mode = process.env.SCRIPT_MODE;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
if (mode === 'tooold') {
  // The remote kill switch (TF 5.15), as a start-up failure result, then stderr and exit 1.
  const text = 'It looks like your version of Claude Code (2.1.284) needs an update.\nA newer version (2.1.290 or higher) is required to continue.';
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: [text], startup_failure_reason: 'cli_version_too_old' }) + '\n', () => { process.stderr.write(text + '\n'); process.exit(1); });
}
if (mode === 'startup') {
  // A start-up failure (TF 5.15): the zeroed result only when the env asks for it, before any answer, then stderr and exit 1.
  const text = 'Invalid proxy URL in HTTPS_PROXY: "http://alex:fakeProxyPass1@bad host:8080" cannot be parsed as a URL.';
  const done = () => { process.stderr.write(text + '\n'); process.exit(1); };
  if (process.env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS === '1') {
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: [text], startup_failure_reason: 'proxy_invalid' }) + '\n', done);
  } else done();
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  fs.appendFileSync(process.env.SCRIPT_LOG, line + '\n');
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type !== 'user') return;
  if (mode === 'hang') return;
  if (mode === 'exit') { process.stderr.write('fake: the target account crashed\n'); process.exit(2); }
  if (mode === 'leak') {
    // A secret on the last stderr line, then a non-JSON stdout line (ClaudeProcess echoes it into the stderr tail), then exit.
    process.stderr.write('fake: proxy http://alex:fakeProxyPass1@proxy.example.com refused Authorization: Bearer fakeBearerValue123 key ' + process.env.HELPER_TOKEN + '\n');
    setTimeout(() => { process.stdout.write('stray sk-ant-api03-StdoutEchoValue_0123456789\n'); setTimeout(() => process.exit(2), 100); }, 100);
    return;
  }
  if (mode === 'errleak') {
    out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 sk-ant-api03-FakeKeyValue_0123456789 is invalid' });
    return;
  }
  if (mode === 'limit') {
    const text = "You've hit your session limit · resets 3pm (UTC)";
    out({ type: 'assistant', error: 'rate_limit', message: { model: '<synthetic>', content: [{ type: 'text', text }] }, parent_tool_use_id: null });
    out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: text });
    return;
  }
  if (mode === 'timelimit' || mode === 'revoked') {
    // A lost sign-in (TF 1.6): 2.1.318's ended login as an SDK host gets it (refused before any request), or a revoked token's 401.
    const q = String.fromCharCode(96);
    const text = mode === 'revoked' ? 'Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.'
      : 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run ' + q + 'claude auth login' + q
        + ' to sign in again, or use ' + q + 'claude setup-token' + q + ' and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';
    out({ type: 'assistant', error: 'authentication_failed', message: { model: '<synthetic>', content: [{ type: 'text', text }] }, parent_tool_use_id: null });
    out({ type: 'result', subtype: 'success', is_error: true, api_error_status: mode === 'revoked' ? 401 : null, result: text });
    return;
  }
  const text = mode === 'bad' ? 'I cannot summarise that.' : 'Here you go:\n' + JSON.stringify({ project: 'Harbor on feature/carer-home', objective: 'Fix the header', decisions: ['Extract avatar'], next: 'Add the snapshot test' });
  out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null });
  out({ type: 'result', subtype: 'success', is_error: false, result: text });
});
`;

describe('regenerateWithClaude', () => {
  let dir: string;
  let log: string;
  let captured: ClaudeProcessOptions[];
  let procs: ClaudeProcess[];
  const spawn = (opts: ClaudeProcessOptions): ClaudeProcess => {
    captured.push(opts);
    const p = ClaudeProcess.spawn({ ...opts, binary: process.execPath, args: ['-e', SCRIPT] });
    procs.push(p);
    return p;
  };
  const base = (mode: string) => ({ HOME: dir, USER: 'alex', PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`, SCRIPT_MODE: mode, SCRIPT_LOG: log,
    CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', ANTHROPIC_API_KEY: 'fake-not-a-key' });
  const pkg = () => buildHandoffPackage(conversation(), ITEMS, GIT, TASKS, NOW);
  const alive = (pid: number | undefined) => {
    if (pid === undefined) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  beforeEach(() => {
    dir = makeTempDir('muxcode-regen-');
    log = path.join(dir, 'stdin.log');
    captured = [];
    procs = [];
  });
  afterEach(async () => {
    await Promise.all(procs.map((p) => p.waitForExit(1000)));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs one tool-less, non-persisted turn on the target profile and returns the new sections', async () => {
    const local = pkg();
    const withExcluded: HandoffPackage = { ...local, items: local.items.map((i) => (i.key === 'files' ? { ...i, included: false } : i)) };
    const result = await regenerateWithClaude({
      binary: '/opt/claude', account: { configDir: '/Users/alex/.claude-work' }, baseEnv: base('ok'), cwd: dir, package: withExcluded,
      excerpt: transcriptExcerpt(ITEMS), now: () => NOW + 5, spawn,
    });
    expect(result.generatedBy).toBe('claude');
    expect(result.generatedAt).toBe(NOW + 5);
    expect(result.sections).toEqual({ project: 'Harbor on feature/carer-home', objective: 'Fix the header', decisions: '- Extract avatar', next: 'Add the snapshot test' });
    expect(result.wordCount).toBe(13);
    expect(result.items.find((i) => i.key === 'files')!.included).toBe(false);
    expect(result.items.find((i) => i.key === 'conversation')!.detail).toBe('4 messages → 13 words');
    expect(result.messageCount).toBe(local.messageCount);

    const [opts] = captured;
    expect(opts!.args).toEqual(['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--no-session-persistence',
      '--max-turns', '1', '--permission-mode', 'plan', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--model', 'sonnet']);
    expect(opts!.env.CLAUDE_CONFIG_DIR).toBe('/Users/alex/.claude-work');
    expect(opts!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(opts!.cwd).toBe(dir);

    await procs[0]!.waitForExit(2000);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const init = lines.find((l) => l.type === 'control_request' && l.request.subtype === 'initialize');
    expect(init.request).toEqual({ subtype: 'initialize' });
    const prompt = lines.find((l) => l.type === 'user').message.content as string;
    expect(prompt).toContain('"project", "objective", "decisions", "next"');
    expect(prompt).toContain('User: Also make the greeting truncate.');
    expect(prompt).toContain(JSON.stringify(local.sections));
  });

  it('never passes CLAUDE_CONFIG_DIR for the default profile', async () => {
    await regenerateWithClaude({ binary: '/opt/claude', account: { configDir: null }, baseEnv: base('ok'), cwd: dir, package: pkg(), excerpt: '', model: 'haiku', spawn });
    expect('CLAUDE_CONFIG_DIR' in captured[0]!.env).toBe(false);
    expect(captured[0]!.args.slice(-2)).toEqual(['--model', 'haiku']);
  });

  it('error texts that reach the handoff notice are redacted: no stderr secrets, no stdout echo (§0 rule 1)', async () => {
    const run = (mode: string) => regenerateWithClaude({
      binary: '/opt/claude', account: { configDir: null }, baseEnv: { ...base(mode), HELPER_TOKEN: 'fake-helper-secret-0123456789' }, cwd: dir, package: pkg(),
      excerpt: 'x', spawn,
    });
    const leak = await run('leak').then(() => '', (e: Error) => e.message);
    expect(leak).toMatch(/^Claude Code exited before replying \(code 2\): fake: proxy http:\/\/\[redacted\]@proxy\.example\.com refused Authorization: Bearer \[redacted\] key \[redacted\]$/);
    const errleak = await run('errleak').then(() => '', (e: Error) => e.message);
    expect(errleak).toBe('API Error: 401 sk-ant-[redacted] is invalid');
    // A start-up failure the CLI names (TF 5.15; buildChildEnv asks for it) is said in plain words, the proxy by its variable only.
    const startup = await run('startup').then(() => '', (e: Error) => e.message);
    expect(startup).toBe("Claude Code can't start: the proxy in HTTPS_PROXY isn't a valid URL. Fix or unset HTTPS_PROXY in your shell profile, then quit and reopen MuxCode.");
    // The kill switch names the claude that was run: a system one is updated where it lives, not by updating MuxCode.
    const tooOld = await regenerateWithClaude({
      binary: '/opt/claude', binarySource: 'system', account: { configDir: null }, baseEnv: base('tooold'), cwd: dir, package: pkg(), excerpt: 'x', spawn,
    }).then(() => '', (e: Error) => e.message);
    expect(tooOld).toBe('The Claude Code at /opt/claude (2.1.284) is too old: Anthropic now requires version 2.1.290 or newer. Update it (`claude update` for a native install), or choose Bundled under Settings › Claude Code › Binary.');
    // In a build with no bundled claude (a release build) there is no Bundled to point at.
    const tooOldRelease = await regenerateWithClaude({
      binary: '/opt/claude', binarySource: 'system', binaryBundled: false, account: { configDir: null }, baseEnv: base('tooold'), cwd: dir, package: pkg(), excerpt: 'x', spawn,
    }).then(() => '', (e: Error) => e.message);
    expect(tooOldRelease).toBe('The Claude Code at /opt/claude (2.1.284) is too old: Anthropic now requires version 2.1.290 or newer. Update it (`claude update` for a native install).');
    await Promise.all(procs.map((p) => p.waitForExit(3000)));
  });

  it('rejects on a limit, an unusable reply, an early exit and a timeout, and leaves no process', async () => {
    const run = (mode: string, timeoutMs?: number) => regenerateWithClaude({
      binary: '/opt/claude', account: { configDir: null }, baseEnv: base(mode), cwd: dir, package: pkg(), excerpt: 'x', timeoutMs, spawn,
    });
    await expect(run('limit')).rejects.toThrow(/limited: You've hit your session limit/);
    await expect(run('bad')).rejects.toThrow(/usable summary/);
    await expect(run('exit')).rejects.toThrow(/exited before replying \(code 2\): fake: the target account crashed/);
    await expect(run('hang', 300)).rejects.toThrow(/timed out/);
    await Promise.all(procs.map((p) => p.waitForExit(3000)));
    expect(procs.map((p) => alive(p.pid))).toEqual([false, false, false, false]);
  });

  it("a lost sign-in's text reaches the notice without 2.1.318's setup-token advice, which no MuxCode child can use (TF 1.6)", async () => {
    const run = (mode: string) => regenerateWithClaude({
      binary: '/opt/claude', account: { configDir: '/Users/alex/.claude-work' }, baseEnv: base(mode), cwd: dir, package: pkg(), excerpt: 'x', spawn,
    }).then(() => '', (e: Error) => e.message);
    expect(await run('timelimit')).toBe('Failed to authenticate: this login reached its time limit and cannot be renewed.');
    expect(await run('revoked')).toBe('Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.');
    await Promise.all(procs.map((p) => p.waitForExit(3000)));
  });

  it('rejects an invalid config dir before spawning', async () => {
    await expect(regenerateWithClaude({ binary: '/opt/claude', account: { configDir: '~/.claude-work' }, baseEnv: base('ok'), cwd: dir, package: pkg(), excerpt: '', spawn }))
      .rejects.toThrow(/~/);
    expect(captured).toHaveLength(0);
  });
});
