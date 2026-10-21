#!/usr/bin/env node
// Records the ACP fixtures beside this file from fake-grok.mjs (docs/ARCHITECTURE.md §3 "ACP to ChatItem", §7b). Plain node, no deps:
//
//   node tests/fixtures/acp/record.mjs        (from apps/desktop; rewrites live.jsonl, replay.jsonl, updates.jsonl and summary.json)
//
// One Grok session in a temp HOME, in TF 10.12's shapes as the fake emulates them:
//   process 1  session/new, then ten prompts: think, a two-block prompt, a write allowed (a diff), a shell command allowed, a write
//              rejected (failed toolNotRun:rejected, cancelled PermissionRejected), a web fetch answered `cancelled` (PermissionCancelled),
//              a title (session_info_update), an edit allowed, a long reply in eight chunks, and two parallel calls (a shell command
//              allowed, then a web fetch answered `cancelled` before the shell command ends: the replay sends the fetch first, TF 10.12);
//              then stdin EOF.
//              live.jsonl = every message the agent sent that has a method (notifications and its requests), in order.
//   process 2  session/load: replay.jsonl = its frames marked `_meta.isReplay`. Then one more write whose permission is never answered,
//              and stdin EOF: grok persists the call as failed and writes no turn_completed (TF 10.12).
//   updates.jsonl, summary.json: the session folder's files at the end.
// Then every id becomes a placeholder (the session 00000000-0000-7000-8000-000000000001, other UUIDs 00000000-0000-4000-8000-<n>, tool
// calls call-<n>-0), the temp HOME becomes /Users/alex, and every clock is moved to 2026-10-14 (agent ms and file seconds alike), so the
// files hold nothing of the machine that recorded them (ARCHITECTURE §0 rule 9).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAKE_GROK_BIN, addGrokHome, fakeGrokEnv, grokSessionDirOf, makeTempHome, setGrokScenario } from '../home.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SID = '00000000-0000-7000-8000-000000000001';
const BASE_MS = 1_792_000_000_000;
const PLACEHOLDER_HOME = '/Users/alex';

class Acp {
  constructor({ env, cwd, answer }) {
    this.child = spawn(FAKE_GROK_BIN, ['agent', '--no-leader', 'stdio'], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.frames = [];
    this.buf = '';
    this.stderr = '';
    this.nextId = 1;
    this.pending = new Map();
    this.answer = answer;
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d) => { this.stderr += d; });
    this.child.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.method === undefined) {
          this.pending.get(m.id)?.(m);
          this.pending.delete(m.id);
          continue;
        }
        this.frames.push(m);
        if (m.id !== undefined && m.id !== null) {
          const reply = this.answer?.(m);
          if (reply !== undefined) this.write({ jsonrpc: '2.0', id: m.id, ...reply });
        }
      }
    });
    this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
  }
  write(obj) {
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }
  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout: ${method}\n${this.stderr.slice(-600)}`)), 10_000);
      this.pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(`${method}: ${JSON.stringify(m.error)}`));
        else resolve(m.result);
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  async end() {
    this.child.stdin.end();
    const code = await this.exited;
    if (code !== 0) throw new Error(`fake-grok exited ${code}\n${this.stderr.slice(-600)}`);
  }
}

const INIT = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };
const OPEN = (cwd) => ({ cwd, mcpServers: [], _meta: { sessionId: SID, yoloMode: false, autoMode: false } });
const text = (t) => ({ type: 'text', text: t });

async function main() {
  const h = makeTempHome({ prefix: 'mg-acp-' });
  try {
    const grokHome = addGrokHome(h.home, null).dir;
    const cwd = h.path('Projects', 'harbor');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src', 'app.ts'), 'export const app = 1;\n');
    const env = fakeGrokEnv(h.home);

    // Process 1: the answers, in the order the permission requests come.
    const answers = [
      { outcome: { outcome: 'selected', optionId: 'allow-once' } },      // write
      { outcome: { outcome: 'selected', optionId: 'allow-once' } },      // bash
      { outcome: { outcome: 'selected', optionId: 'reject-once' } },     // write, rejected
      { outcome: { outcome: 'cancelled' } },                             // web fetch, cancelled
      { outcome: { outcome: 'selected', optionId: 'allow-once' } },      // edit
      { outcome: { outcome: 'selected', optionId: 'allow-once' } },      // parallel: bash
      { outcome: { outcome: 'cancelled' } },                             // parallel: web fetch, cancelled
    ];
    const one = new Acp({ env, cwd, answer: (m) => (m.method === 'session/request_permission' ? { result: answers.shift() } : { error: { code: -32601, message: 'Method not found' } }) });
    await one.request('initialize', INIT);
    await one.request('session/new', OPEN(cwd));
    const prompts = [
      ['think', [text('Plan the Tempo release')]],
      ['ok', [text('Part 1 of 2: the codeword is KIWI.'), text('Part 2 of 2: reply with the codeword.')]],
      ['write', [text('Create probe.txt containing hi')]],
      ['bash', [text('Print hi in the shell')]],
      ['write', [text('Create probe.txt again')]],
      ['cancelled_outcome', [text('Fetch example.com')]],
      ['title', [text('Name this session')]],
      ['edit', [text('Mark the first line of src/app.ts as edited')]],
      ['long', [text('Explain the berth screen')]],
      ['parallel', [text('Print hi in the shell and fetch example.com')]],
    ];
    for (const [scenario, prompt] of prompts) {
      setGrokScenario(grokHome, scenario);
      await one.request('session/prompt', { sessionId: SID, prompt });
    }
    await one.end();
    const live = one.frames;

    // Process 2: load (the replay), then a write left waiting at EOF.
    const two = new Acp({ env, cwd, answer: () => undefined });
    await two.request('initialize', INIT);
    await two.request('session/load', { sessionId: SID, cwd, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
    const replay = two.frames.filter((f) => f.params?._meta?.isReplay === true);
    setGrokScenario(grokHome, 'write');
    void two.request('session/prompt', { sessionId: SID, prompt: [text('Create probe.txt one more time')] }).catch(() => undefined);
    for (let i = 0; i < 200 && !two.frames.some((f) => f.method === 'session/request_permission'); i++) await new Promise((r) => setTimeout(r, 10));
    await two.end();

    const dir = grokSessionDirOf(grokHome, SID);
    const updates = fs.readFileSync(path.join(dir, 'updates.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));

    const scrub = scrubber(h.home, [live, replay, updates, summary]);
    const jsonl = (rows) => `${rows.map((r) => JSON.stringify(scrub(r))).join('\n')}\n`;
    fs.writeFileSync(path.join(HERE, 'live.jsonl'), jsonl(live));
    fs.writeFileSync(path.join(HERE, 'replay.jsonl'), jsonl(replay));
    fs.writeFileSync(path.join(HERE, 'updates.jsonl'), jsonl(updates));
    fs.writeFileSync(path.join(HERE, 'summary.json'), `${JSON.stringify(scrub(summary), null, 2)}\n`);
    console.log(`live ${live.length} · replay ${replay.length} · updates ${updates.length} lines`);
  } finally {
    h.cleanup();
  }
}

/**
 * A function that rewrites one value: UUIDs to placeholders in order of first sight (the session's own id kept), fake tool call ids to
 * call-<n>-0, the temp HOME (and its realpath, raw and percent-encoded) to /Users/alex, and clocks onto BASE_MS. The clock's origin is
 * the earliest epoch-ms number in all the values, so ms and the file's epoch seconds move by the same amount.
 */
function scrubber(home, all) {
  const real = fs.realpathSync(home);
  const homes = [...new Set([real, home])].sort((a, b) => b.length - a.length);
  const pairs = homes.flatMap((p) => [[encodeURIComponent(p), encodeURIComponent(PLACEHOLDER_HOME)], [p, PLACEHOLDER_HOME]]);
  const isMs = (n) => Number.isInteger(n) && n > 1_600_000_000_000 && n < 2_500_000_000_000;
  let origin = Infinity;
  const visit = (v) => {
    if (typeof v === 'number' && isMs(v)) origin = Math.min(origin, v);
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  all.forEach(visit);
  const originSec = Math.floor(origin / 1000);
  const uuids = new Map([[SID, SID]]);
  const calls = new Map();
  const uuidOf = (u) => {
    if (!uuids.has(u)) uuids.set(u, `00000000-0000-4000-8000-${String(uuids.size).padStart(12, '0')}`);
    return uuids.get(u);
  };
  const callOf = (c) => {
    if (!calls.has(c)) calls.set(c, `call-${String(calls.size + 1).padStart(8, '0')}`);
    return calls.get(c);
  };
  const str = (s) => {
    let out = s;
    for (const [from, to] of pairs) out = out.split(from).join(to);
    out = out.replace(/call-[0-9a-f]{8}(?=-\d)/g, callOf);
    out = out.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (u) => uuidOf(u.toLowerCase()));
    out = out.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '2026-10-14T00:00:00.000Z');
    return out;
  };
  const walk = (v, key) => {
    if (typeof v === 'string') return str(v);
    if (typeof v === 'number') {
      if (isMs(v)) return BASE_MS + (v - origin);
      if (key === 'timestamp' && Number.isInteger(v) && v > 1_600_000_000) return Math.floor(BASE_MS / 1000) + (v - originSec);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), walk(x, k)]));
    return v;
  };
  return (v) => walk(v);
}

await main();
