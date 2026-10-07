#!/usr/bin/env node
// Scripted stream-json "CLI" for SessionManager adversarial tests. It is not an emulation of the CLI (that is
// tests/fixtures/fake-claude.mjs): it plays exact frame sequences the fake cannot produce (API Error 429s, overage, model-scoped
// limits, control_cancel_request, session id changes, crashes with stderr).
//
// - Every host control_request gets a success response (`get_context_usage` -> { totalTokens: 1 }).
// - One scripted turn per host `user` frame, from the JSON file SCRIPT_TURNS (re-read on every user frame; turn i = the i-th user
//   frame of this process, the last turn repeats). A turn is an array of steps:
//     { "frame": {...} }    write the frame to stdout
//     { "stderr": "text" }  write to stderr
//     { "waitMs": n }       sleep
//     { "exit": code }      exit now
//   Placeholders in frames: "$SID" (session id), "$UUID" (a fresh uuid per occurrence), "$USER_UUID" (the uuid of the host user frame
//   the turn plays for, as result.user_message_uuids names it, TF 5.4), "$CFG" (profile dir), "$ROOT_SLUG_MEMORY"
//   (<profile>/projects/<slug(SCRIPT_MEMORY_ROOT)>/memory/).
// - The host user frame is appended as a compact JSONL record to <profile>/projects/<slug(realpath cwd)>/<sid>.jsonl.
// - FAKE_CLAUDE_LOG gets one line per invocation ({ argv, cwd, CLAUDE_CONFIG_DIR, leakedKeys, pid }).
// Safety: exits 3 when the profile dir is the real home's ~/.claude* (only temp HOMEs are used).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const env = process.env;
const argv = process.argv.slice(2);
const home = env.HOME || os.homedir();
const cfg = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const realHome = os.userInfo().homedir;
if (cfg === path.join(realHome, '.claude') || cfg.startsWith(`${path.join(realHome, '.claude')}`)) process.exit(3);

const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const resume = arg('--resume');
const sid = arg('--session-id') ?? (resume ? path.basename(resume, '.jsonl') : crypto.randomUUID());
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const cwd = process.cwd();

if (env.FAKE_CLAUDE_LOG) {
  const leakedKeys = Object.keys(env).filter((k) => (/^(CLAUDE|ANTHROPIC_)/.test(k)
    && !['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS'].includes(k)) || ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG'].includes(k));
  fs.appendFileSync(env.FAKE_CLAUDE_LOG, `${JSON.stringify({ argv, cwd, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR ?? null, leakedKeys, pid: process.pid })}\n`);
}

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fill(v, userUuid = '') {
  if (typeof v === 'string') {
    if (v === '$UUID') return crypto.randomUUID();
    if (v === '$USER_UUID') return userUuid;
    return v.replaceAll('$SID', sid).replaceAll('$CFG', cfg)
      .replaceAll('$ROOT_SLUG_MEMORY', `${path.join(cfg, 'projects', slug(env.SCRIPT_MEMORY_ROOT ?? cwd), 'memory')}/`);
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, userUuid));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, userUuid)]));
  return v;
}

let turn = 0;
let busy = Promise.resolve();

async function playTurn(userFrame) {
  const transcript = path.join(cfg, 'projects', slug(cwd), `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: userFrame.uuid ?? crypto.randomUUID(), parentUuid: null, isSidechain: false,
    sessionId: sid, cwd, timestamp: new Date().toISOString(), message: userFrame.message })}\n`);
  const turns = JSON.parse(fs.readFileSync(env.SCRIPT_TURNS, 'utf8'));
  const steps = turns[Math.min(turn++, turns.length - 1)] ?? [];
  for (const step of steps) {
    if (step.frame) out(fill(step.frame, typeof userFrame.uuid === 'string' ? userFrame.uuid : ''));
    else if (typeof step.stderr === 'string') process.stderr.write(step.stderr);
    else if (typeof step.waitMs === 'number') await sleep(step.waitMs);
    else if (typeof step.exit === 'number') process.exit(step.exit);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg?.type === 'control_request') {
    const response = msg.request?.subtype === 'get_context_usage' ? { totalTokens: 1 } : {};
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
  } else if (msg?.type === 'user') {
    busy = busy.then(() => playTurn(msg));
  }
}).on('close', () => {
  void busy.then(() => process.exit(0));
});
process.on('SIGTERM', () => process.exit(143));
