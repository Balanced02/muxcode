#!/usr/bin/env node
// fake-copilot.mjs: the Copilot CLI surface MuxCode drives. The shapes are the contract this build implements. They were read from
// GitHub's ACP docs (`copilot --acp --stdio`, initialize with clientCapabilities {}, session/new {cwd, mcpServers}, prompt blocks)
// and from the decisions in this repo. They are not a live capture of a signed-in `copilot`.
//
//   --version                         prints "GitHub Copilot CLI 1.0.0 (fake)". Writes nothing.
//   login --device-code               prints an https://github.com/login/device URL and a code, then exits 0.
//                                     FAKE_COPILOT_LOGIN_FAIL=1 exits 1. Does not write config.json.
//   --acp --stdio                     NDJSON ACP server. Optional flags after that: --model <id> --effort <level> --allow-all.
//
// FAKE_COPILOT_LOG, when set, receives one JSON line per invocation: { event, argv, cwd, pid }. Nothing else is written into the home.
// FAKE_COPILOT_RECORD_ENV=1 adds `env` to that line: booleans for GitHub tokens and the home vars, never the token values.
// FAKE_COPILOT_WIRE_LOG, when set, receives every stdin line verbatim.
// FAKE_COPILOT_RESUME=missing makes session/resume and session/load answer -32601.
// FAKE_COPILOT_RESUME=load-only makes session/resume answer -32601; session/load then replays one agent message, untagged as ACP does,
// before it answers.
// FAKE_COPILOT_AUTH=required makes session/new answer -32000 "unauthorized".
// FAKE_COPILOT_AUTH=message makes session/new answer -32603 "Not logged in. Run copilot login".
// FAKE_COPILOT_PROTOCOL_VERSION overrides initialize's protocolVersion (default 1).
// FAKE_COPILOT_SESSION_ID overrides the id session/new returns.
// FAKE_COPILOT_MODELS is a JSON array of {modelId,name?} or strings, returned as models.availableModels.
// FAKE_COPILOT_PERMISSION=1 asks session/request_permission before the prompt's reply.
// FAKE_COPILOT_HOLD=1 leaves session/prompt unanswered until session/cancel.
// FAKE_COPILOT_IMAGE=false is the advertised promptCapabilities.image. Prompt image blocks are still accepted and not echoed.

import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const argv = process.argv.slice(2);

function logStart() {
  const file = process.env.FAKE_COPILOT_LOG;
  if (!file) return;
  const line = { event: 'start', argv, cwd: process.cwd(), pid: process.pid };
  if (process.env.FAKE_COPILOT_RECORD_ENV === '1') {
    const keys = Object.keys(process.env);
    line.env = {
      hasGhToken: Boolean(process.env.GH_TOKEN),
      hasGithubToken: Boolean(process.env.GITHUB_TOKEN),
      copilotHome: process.env.COPILOT_HOME ?? null,
      claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null,
      grokHome: process.env.GROK_HOME ?? null,
      copilotPrefixed: keys.filter((k) => k.startsWith('COPILOT_') && k !== 'COPILOT_HOME'),
    };
  }
  try {
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    /* a test log is best-effort */
  }
}

logStart();

if (argv[0] === '--version' || argv[0] === 'version') {
  process.stdout.write('GitHub Copilot CLI 1.0.0 (fake)\n');
  process.exit(0);
}

if (argv[0] === 'login') {
  if (argv[1] !== '--device-code') {
    process.stderr.write('fake-copilot: login expects --device-code\n');
    process.exit(64);
  }
  const code = process.env.FAKE_COPILOT_LOGIN_CODE || 'ABCD-1234';
  process.stdout.write(`Open https://github.com/login/device and enter code ${code}\n`);
  process.exit(process.env.FAKE_COPILOT_LOGIN_FAIL === '1' ? 1 : 0);
}

const acp = argv[0] === '--acp' && argv[1] === '--stdio';
if (!acp) {
  process.stderr.write(`fake-copilot: not emulated: ${argv.join(' ')}\n`);
  process.exit(64);
}

const flags = { model: undefined, effort: undefined, allowAll: false };
for (let i = 2; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--model') flags.model = argv[++i];
  else if (a === '--effort') flags.effort = argv[++i];
  else if (a === '--allow-all') flags.allowAll = true;
  else {
    process.stderr.write(`fake-copilot: unknown flag ${a}\n`);
    process.exit(64);
  }
}

let models = [];
if (process.env.FAKE_COPILOT_MODELS) {
  try {
    const parsed = JSON.parse(process.env.FAKE_COPILOT_MODELS);
    if (Array.isArray(parsed)) models = parsed;
  } catch {
    models = [];
  }
}

const sessionId = process.env.FAKE_COPILOT_SESSION_ID || randomUUID();
let currentSession;
let promptOpen = false;
let promptRequestId;
let nextId = 0;

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value });
}

function failure(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function update(sessionUpdate, extra = {}) {
  if (!currentSession) return;
  send({
    jsonrpc: '2.0', method: 'session/update',
    params: { sessionId: currentSession, update: { sessionUpdate, ...extra } },
  });
}

function textOf(prompt) {
  if (!Array.isArray(prompt)) return '';
  return prompt
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function hasImage(prompt) {
  return Array.isArray(prompt) && prompt.some((b) => b && b.type === 'image');
}

function askPermission() {
  const id = nextId++;
  send({
    jsonrpc: '2.0', id, method: 'session/request_permission',
    params: {
      sessionId: currentSession,
      toolCall: { toolCallId: 'call-1', title: 'Read file', kind: 'read', rawInput: { path: 'README.md' } },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        { optionId: 'allow-session', name: 'Allow for session', kind: 'allow_always' },
        { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
      ],
    },
  });
  return id;
}

const pendingPerm = new Map();

function replyToPrompt(id, prompt) {
  const text = textOf(prompt);
  const image = hasImage(prompt);
  const body = image ? `saw text (${text.length} chars) and an image` : `echo: ${text}`;
  update('agent_message_chunk', { content: { type: 'text', text: body } });
  update('turn_completed', { stopReason: 'end_turn' });
  result(id, { stopReason: 'end_turn' });
  promptOpen = false;
}

function onNotify(msg) {
  if (msg.method !== 'session/cancel' || !promptOpen || promptRequestId === undefined) return;
  update('turn_completed', { stopReason: 'cancelled' });
  result(promptRequestId, { stopReason: 'cancelled' });
  promptOpen = false;
  promptRequestId = undefined;
}

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (typeof msg.method === 'string') {
    if (msg.id !== undefined && msg.id !== null) onRequest(msg);
    else onNotify(msg);
    return;
  }
  if (typeof msg.id !== 'undefined' && msg.result && pendingPerm.has(msg.id)) {
    const promptId = pendingPerm.get(msg.id);
    pendingPerm.delete(msg.id);
    const outcome = msg.result.outcome;
    if (outcome && outcome.outcome === 'selected' && outcome.optionId === 'reject') {
      update('turn_completed', { stopReason: 'cancelled', cancellationCategory: 'PermissionRejected' });
      result(promptId, { stopReason: 'cancelled' });
      promptOpen = false;
      return;
    }
    replyToPrompt(promptId, pendingPerm.get(`prompt:${promptId}`));
    pendingPerm.delete(`prompt:${promptId}`);
  }
}

function onRequest(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    const version = process.env.FAKE_COPILOT_PROTOCOL_VERSION
      ? JSON.parse(process.env.FAKE_COPILOT_PROTOCOL_VERSION)
      : 1;
    result(id, {
      protocolVersion: version,
      agentCapabilities: { promptCapabilities: { image: false } },
      ...(models.length ? { models: { availableModels: models } } : {}),
      availableCommands: [
        { name: 'compact', description: 'Compact' },
        { name: 'login', description: 'Sign in' },
        { name: 'allow-all', description: 'Approve everything' },
      ],
    });
    return;
  }
  if (method === 'session/new') {
    if (process.env.FAKE_COPILOT_AUTH === 'required') {
      failure(id, -32000, 'unauthorized');
      return;
    }
    if (process.env.FAKE_COPILOT_AUTH === 'message') {
      failure(id, -32603, 'Not logged in. Run copilot login');
      return;
    }
    if (!params || typeof params.cwd !== 'string' || !Array.isArray(params.mcpServers)) {
      failure(id, -32602, 'session/new needs cwd and mcpServers');
      return;
    }
    if (params._meta) {
      failure(id, -32602, 'session/new must not carry _meta');
      return;
    }
    currentSession = sessionId;
    result(id, { sessionId: currentSession });
    update('available_commands_update', {
      availableCommands: [
        { name: 'compact', description: 'Compact' },
        { name: 'login', description: 'Sign in' },
      ],
    });
    return;
  }
  if (method === 'session/resume' || method === 'session/load') {
    if (process.env.FAKE_COPILOT_RESUME === 'missing') {
      failure(id, -32601, `method not found: ${method}`);
      return;
    }
    if (!params || typeof params.sessionId !== 'string' || typeof params.cwd !== 'string') {
      failure(id, -32602, `${method} needs sessionId and cwd`);
      return;
    }
    if (process.env.FAKE_COPILOT_RESUME === 'load-only' && method === 'session/resume') {
      failure(id, -32601, `method not found: ${method}`);
      return;
    }
    currentSession = params.sessionId;
    if (method === 'session/load') update('agent_message_chunk', { content: { type: 'text', text: 'replayed history' } });
    result(id, { sessionId: currentSession });
    return;
  }
  if (method === 'session/prompt') {
    if (!currentSession || !params || params.sessionId !== currentSession) {
      failure(id, -32602, 'no session');
      return;
    }
    promptOpen = true;
    promptRequestId = id;
    if (process.env.FAKE_COPILOT_HOLD === '1') return;
    if (process.env.FAKE_COPILOT_PERMISSION === '1') {
      const permId = askPermission();
      pendingPerm.set(permId, id);
      pendingPerm.set(`prompt:${id}`, params.prompt);
      return;
    }
    replyToPrompt(id, params.prompt);
    return;
  }
  if (method === 'session/cancel') {
    if (promptOpen) {
      update('turn_completed', { stopReason: 'cancelled' });
    }
    return;
  }
  if (method === 'session/close') {
    result(id, null);
    return;
  }
  if (method === 'authenticate') {
    failure(id, -32601, 'authenticate is not used');
    return;
  }
  failure(id, -32601, `method not found: ${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const wire = process.env.FAKE_COPILOT_WIRE_LOG;
  if (wire) {
    try { appendFileSync(wire, `${line}\n`); } catch { /* a test log is best-effort */ }
  }
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  try {
    onMessage(msg);
  } catch (e) {
    process.stderr.write(`fake-copilot: ${e instanceof Error ? e.message : String(e)}\n`);
  }
});
rl.on('close', () => {
  setTimeout(() => process.exit(0), 20);
});
