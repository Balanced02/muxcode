#!/usr/bin/env node
// fake-codex.mjs: the `codex app-server` surface MuxCode drives. The shapes are the live capture of CLI 0.166.0 (docs/technical-findings.md §13),
// frames and order included. Writes nothing into the home.
//
//   --version                     prints "codex-cli 0.166.0"
//   app-server                    NDJSON JSON-RPC on stdio. Server frames carry no `jsonrpc` key (TF 13.1); server request ids start at 0.
//
// FAKE_CODEX_LOG, when set, receives one JSON line per start: { event, argv, cwd, pid, env } (booleans and the home, never a value of a secret).
// FAKE_CODEX_WIRE_LOG, when set, receives every stdin line verbatim.
// FAKE_CODEX_SIGNED_OUT=1: account/read answers account null; a turn still starts, then fails on a 401, as TF 13.5 measured.
// FAKE_CODEX_BUSY=1: thread/resume answers "already has an active writer" (TF 13.7).
// FAKE_CODEX_TURN: reply (default) | approve (a command card, then an edit card) | hold (runs until turn/interrupt) | limit | overloaded | unauthorized.
// FAKE_CODEX_LOGIN: complete (default: account/login/completed success shortly after start) | fail | silent (nothing comes back, TF 13.3).

import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('codex-cli 0.166.0');
  process.exit(0);
}
if (process.env.FAKE_CODEX_LOG) {
  appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({
    event: 'start', argv, cwd: process.cwd(), pid: process.pid,
    env: { codexHome: process.env.CODEX_HOME ?? null, hasOpenaiKey: Boolean(process.env.OPENAI_API_KEY), claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null },
  })}\n`);
}
if (argv[0] !== 'app-server') {
  console.error(`fake-codex: unknown command ${argv[0]}`);
  process.exit(2);
}

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const result = (id, r) => send({ id, result: r });
const failure = (id, code, message) => send({ id, error: { code, message } });
const notify = (method, params) => send({ method, params });
const signedOut = process.env.FAKE_CODEX_SIGNED_OUT === '1';
const windows = { limitId: 'codex', primary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: 1794392230 }, secondary: null, credits: null, planType: 'pro', rateLimitReachedType: null };
const models = [
  { id: 'gpt-test-sol', model: 'gpt-test-sol', displayName: 'GPT-Test-Sol', description: 'Workhorse', hidden: false, isDefault: true,
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }], inputModalities: ['text', 'image'] },
  { id: 'gpt-test-luna', model: 'gpt-test-luna', displayName: 'GPT-Test-Luna', hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
  { id: 'gpt-test-hidden', model: 'gpt-test-hidden', hidden: true, supportedReasoningEfforts: [] },
];

let threadId;
let serverSeq = 0;
const waiting = new Map();
let held;
const threadOf = (id) => ({ thread: { id, sessionId: id, path: `/fake/rollout-${id}.jsonl`, model: models[0].id, modelProvider: 'openai', status: { type: 'idle' } } });

function ask(method, params) {
  const id = serverSeq++;
  return new Promise((resolve) => { waiting.set(id, resolve); send({ id, method, params }); });
}

async function runTurn(turnId) {
  const base = { threadId, turnId };
  const turn = (status, error = null, items = []) => ({ id: turnId, rootTurnId: turnId, items, status, error, durationMs: 12 });
  notify('turn/started', { threadId, turn: turn('inProgress') });
  notify('item/started', { ...base, item: { type: 'userMessage', id: 'u1', content: [] } });
  notify('item/completed', { ...base, item: { type: 'userMessage', id: 'u1', content: [] } });
  const mode = process.env.FAKE_CODEX_TURN ?? 'reply';
  if (signedOut || mode === 'unauthorized') {
    notify('error', { error: { message: 'Reconnecting... 2/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } }, additionalDetails: null }, willRetry: true, ...base });
    const info = mode === 'unauthorized' ? 'unauthorized' : { responseStreamDisconnected: { httpStatusCode: 401 } };
    notify('turn/completed', { threadId, turn: turn('failed', { message: 'unexpected status 401 Unauthorized', codexErrorInfo: info, additionalDetails: null }) });
    return;
  }
  if (mode === 'limit') {
    notify('turn/completed', { threadId, turn: turn('failed', { message: "You've hit your usage limit", codexErrorInfo: 'usageLimitExceeded', additionalDetails: null }) });
    return;
  }
  if (mode === 'overloaded') {
    notify('turn/completed', { threadId, turn: turn('failed', { message: 'The server is overloaded', codexErrorInfo: 'serverOverloaded', additionalDetails: null }) });
    return;
  }
  if (mode === 'hold') {
    await new Promise((resolve) => { held = resolve; });
    notify('turn/completed', { threadId, turn: turn('interrupted') });
    return;
  }
  if (mode === 'approve') {
    const command = "/bin/zsh -lc 'mkdir out'";
    notify('item/started', { ...base, item: { type: 'commandExecution', id: 'exec-1', command, status: 'inProgress' } });
    const a = await ask('item/commandExecution/requestApproval', {
      kind: 'command', ...base, itemId: 'exec-1', startedAtMs: 1, environmentId: 'local', command, cwd: process.cwd(),
      commandActions: [], proposedExecpolicyAmendment: ['mkdir', 'out'], availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['mkdir', 'out'] } }, 'cancel'],
    });
    notify('serverRequest/resolved', { threadId, requestId: 0 });
    const declined = a.decision !== 'accept';
    notify('item/completed', { ...base, item: { type: 'commandExecution', id: 'exec-1', command, status: declined ? 'declined' : 'completed', exitCode: declined ? null : 0, aggregatedOutput: '' } });
    if (!declined) {
      notify('item/started', { ...base, item: { type: 'fileChange', id: 'exec-2', changes: [{ path: `${process.cwd()}/hello.txt`, kind: { type: 'add' }, diff: 'hi\n' }], status: 'inProgress' } });
      await ask('item/fileChange/requestApproval', { ...base, itemId: 'exec-2', startedAtMs: 2, reason: null, grantRoot: null });
      notify('item/completed', { ...base, item: { type: 'fileChange', id: 'exec-2', changes: [{ path: `${process.cwd()}/hello.txt`, kind: { type: 'add' }, diff: 'hi\n' }], status: 'completed' } });
    }
  }
  notify('item/started', { ...base, item: { type: 'agentMessage', id: 'm1', text: '' } });
  notify('item/agentMessage/delta', { ...base, itemId: 'm1', delta: 'pong' });
  notify('item/completed', { ...base, item: { type: 'agentMessage', id: 'm1', text: 'pong' } });
  notify('thread/tokenUsage/updated', { ...base, tokenUsage: { total: { totalTokens: 90 }, last: { totalTokens: 90 }, modelContextWindow: 258000 } });
  notify('account/rateLimits/updated', { rateLimits: { ...windows, primary: { ...windows.primary, usedPercent: 12 } } });
  notify('turn/completed', { threadId, turn: turn('completed') });
}

function onRequest(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize': result(id, { userAgent: 'fake/0.166.0', codexHome: process.env.CODEX_HOME ?? '/fake/.codex', platformFamily: 'unix', platformOs: 'macos' }); return;
    case 'account/read':
      result(id, signedOut ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: 'alex@example.com', planType: 'pro', workspaceName: null }, requiresOpenaiAuth: true });
      return;
    case 'account/rateLimits/read':
      if (signedOut) failure(id, -32600, 'codex account authentication required to read rate limits');
      else result(id, { ordinaryUsageAllowed: true, rateLimits: windows, rateLimitsByLimitId: { codex: windows }, rateLimitResetCredits: null });
      return;
    case 'model/list': result(id, { data: models }); return;
    case 'account/login/start': {
      const loginId = randomUUID();
      result(id, params.type === 'chatgptDeviceCode'
        ? { type: 'chatgptDeviceCode', loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345' }
        : { type: 'chatgpt', loginId, authUrl: 'https://auth.openai.com/oauth/authorize?client=fake' });
      const mode = process.env.FAKE_CODEX_LOGIN ?? 'complete';
      if (mode !== 'silent') setTimeout(() => notify('account/login/completed', { loginId, success: mode === 'complete', error: mode === 'complete' ? null : 'denied' }), 20);
      return;
    }
    case 'account/login/cancel': result(id, {}); return;
    case 'thread/start': threadId = process.env.FAKE_CODEX_THREAD_ID ?? randomUUID(); result(id, threadOf(threadId)); return;
    case 'thread/resume':
      if (process.env.FAKE_CODEX_BUSY === '1') { failure(id, -32600, `thread ${params.threadId} already has an active writer`); return; }
      threadId = params.threadId;
      result(id, threadOf(threadId));
      return;
    case 'turn/start': {
      const turnId = randomUUID();
      result(id, { turn: { id: turnId, rootTurnId: turnId, items: [], status: 'inProgress', error: null } });
      void runTurn(turnId);
      return;
    }
    case 'turn/interrupt': result(id, {}); held?.(); return;
    default: failure(id, -32601, `method not found: ${method}`);
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (process.env.FAKE_CODEX_WIRE_LOG) appendFileSync(process.env.FAKE_CODEX_WIRE_LOG, `${line}\n`);
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method && msg.id !== undefined) onRequest(msg);
  else if (msg.id !== undefined && waiting.has(msg.id)) { const r = waiting.get(msg.id); waiting.delete(msg.id); r(msg.result ?? {}); }
}).on('close', () => process.exit(0));
