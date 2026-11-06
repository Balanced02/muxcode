#!/usr/bin/env node
// fake-grok.mjs: a dependency-free emulation of the parts of the Grok Build CLI 1.0.77 MuxCode uses, and a strict judge of how MuxCode
// runs it. Contract: docs/ARCHITECTURE.md §7b. Shapes: docs/technical-findings.md (TF) §10.1–10.5, 10.7, 10.8 and 10.12; where the
// live capture (TF 10.12) differs from TF 10.5 it wins: every session update is nested as `params.update.sessionUpdate`,
// `agent_thought_chunk` is emitted, `session/resume` takes load's params, `yoloMode` is honoured on new, resume and load.
//
// Surface
//   --version                         -> "grok 1.0.77 (fake)"; writes nothing (TF 10.12)
//   version [--json]                  -> the text, or {"currentVersion","channel"}; creates <home>/docs like the real one (TF 10.1)
//   login --device-auth|--device-code device flow (TF 10.12's text, on stderr): waits for <home>/.fake-approve (or FAKE_GROK_LOGIN_AUTO_MS),
//                                     then writes a placeholder auth.json (0600, "{}") and the identity, prints "✓ Signed in as <email>",
//                                     exits 0. <home>/.fake-login-deny exits 1. FAKE_GROK_LOGIN_TIMEOUT_MS (default 600000) exits 1.
//   logout                            removes auth.json
//   agent --no-leader stdio           the ACP server (below)
//
// Exit codes
//   3   the real-profile guard: GROK_HOME (else $HOME/.grok), lexically, then by realpath, is a `.grok*` folder directly under the real
//       home (os.userInfo().homedir, whatever HOME says). Nothing is stat'ed before the lexical check.
//   97  a rule MuxCode must never break:
//       - HOME (or a set GROK_HOME) not under realpath(os.tmpdir()) or FAKE_GROK_ALLOWED_ROOT (ARCHITECTURE §0 rule 8);
//       - GROK_DISABLE_AUTOUPDATER !== '1' (grok design D24; the D-numbers below are that design's); any of the ten GROK_{CLAUDE,CURSOR}_{AGENTS,HOOKS,MCPS,RULES,SKILLS}_ENABLED cells
//         missing or not 'false', or any other GROK_*_*_ENABLED cell present and not 'false' (D22, owner decision: all off);
//       - `agent` without --no-leader, with --leader / --leader-socket, with any other flag, or in another order: the argv is exactly
//         `agent --no-leader stdio` (D30); `login` without --device-auth (browser OAuth can bind the browser's account, D16);
//       - over ACP: any request before `initialize`; `authenticate`, `_x.ai/auth/get_url`, `_x.ai/auth/submit_code` (or the unprefixed
//         spellings); `session/new|load|resume` without boolean `_meta.yoloMode` AND `_meta.autoMode`; any `_meta.systemPromptOverride`,
//         `rules`, `agentProfile` or `pluginDirs` (D11); `session/load|resume` of an id this home does not have (a real grok looks it up on
//         xAI's server and can start a sign-in, D13, TF 10.3); a permission answer that is not `{outcome:{outcome:'selected', optionId}}`
//         with one of the offered ids or `{outcome:{outcome:'cancelled'}}`; an answer to `fs/read_text_file` (scenario fs_request) other
//         than -32601.
//   64  anything else not emulated: the TUI (no arguments), -p, -r, -c, `agent` without `stdio`, models, sessions, inspect, …
//   Every 3/64/97 appends {event, exit, rule, pid} to FAKE_GROK_LOG.
//
// Logs
//   FAKE_GROK_LOG       one JSON line per invocation: {event:'start', argv, cwd, grokHome (GROK_HOME or null), leakedKeys, autoUpdaterOff,
//                       compatOff, pid, envKeys (names only)}. leakedKeys = CLAUDE* | ANTHROPIC_* | XAI_* | GROK_* | GROVE_* | OTEL_* |
//                       CODEX_HOME | AI_AGENT | NODE_OPTIONS | DEBUG, minus GROK_HOME, GROK_DISABLE_AUTOUPDATER, the compat cells (D23),
//                       a GROK_TELEMETRY_ENABLED / _TRACE_UPLOAD of `false` (an owner's opt-out) and a GROK_CONFIG of MuxCode's shape (below).
//   FAKE_GROK_WIRE_LOG  every stdin line, verbatim.
//
// Home control files (in GROK_HOME, else $HOME/.grok; re-read on every use)
//   auth.json            signed in when present (and no .fake-logged-out); never read for content. Rewritten at every agent start
//                        (the rotation, TF 10.3).
//   .fake-logged-out     signed out whatever auth.json says
//   .fake-scenario       the prompt scenario (beats FAKE_GROK_SCENARIO; below)
//   .fake-identity.json  {email, firstName, lastName, principalId, teamId, teamName, teamRole, isTeamPrincipal, tier, and to test a
//                        refused account userBlockedReason, teamBlockedReasons, gate}; default alex@example.com, SuperGrok, no team
//   .fake-login-identity.json  what the next successful login signs in as (copied to .fake-identity.json)
//   .fake-billing.json   {pct, periodType, startMs, endMs, prepaidBalance, error: 'meter_unavailable' | 'crash' (exits 70 with billing
//                        unanswered)}; default 12 % weekly (limit: 100, overload: 40)
//   .fake-models.json    the model list [{modelId, name, description?}] (default the 1.0.77 signed-in lineup)
//   .fake-model, .fake-effort  the model and effort a set_config_option / set_model persisted in the home (TF 10.5; tests assert
//                        MuxCode only writes them on a user pick)
//   .fake-approve, .fake-login-deny  answer a waiting login
//   .fake-starts         one line per agent/login/logout start (`+<pid> <cmd> <ms>`), one per exit (`-<pid> <ms>`), and
//                        `!overlap <pid> <others>` when another one was still running in this home (homeMutex, D14)
//   .fake-outcomes.jsonl every permission answer received: {requestId, toolCallId, response} (response: the whole JSON-RPC reply)
//   sessions/<enc cwd>/permission.toml  where an always-option a client picked is written (TF 10.7)
//
// Env knobs
//   FAKE_GROK_SCENARIO, FAKE_GROK_DELAY_MS (between chunks, default 0), FAKE_GROK_EOF_EXIT_MS (exit after stdin EOF or SIGTERM,
//   default 300), FAKE_GROK_IGNORE_TERM=1, FAKE_GROK_OTHER_ID (a UUID, or anything else for a fresh v7: session/new answers that id
//   instead of _meta.sessionId), FAKE_GROK_LOGIN_AUTO_MS, FAKE_GROK_LOGIN_CODE, FAKE_GROK_NESTING=nested (default) | flat (the shape
//   TF 10.12 never saw; for decoder tests only), FAKE_GROK_PROTOCOL_VERSION, FAKE_GROK_CLOSE_MS (session/close reply, default 30),
//   FAKE_GROK_SLOW_MS (default 150), FAKE_GROK_WRITE_FILE (default probe.txt), FAKE_GROK_EDIT_FILE (default src/app.ts),
//   FAKE_GROK_LIMIT_AS=error (limit/overload end the prompt with a JSON-RPC error instead of a result), FAKE_GROK_EXIT_ON_START=<code>
//   (+ FAKE_GROK_EXIT_MESSAGE), FAKE_GROK_ALLOWED_ROOT, FAKE_GROK_AGENT_VERSION (initialize's `_meta.agentVersion`, default 1.0.77),
//   FAKE_GROK_EXIT_AFTER_OPEN=<code> (exit with it right after answering session/new and its after-phases; with
//   FAKE_GROK_HOLD_PIPES_MS=<ms> a grandchild keeps stdout and stderr open that long, so the client sees the exit long before the close),
//   FAKE_GROK_MCP_SERVERS (a JSON array: `_x.ai/mcp/servers_updated`'s `mcpServers`, default [], the only shape 1.0.77 sent).
//   GROK_CONFIG          the overlay MuxCode starts a session's model and effort with (TF 10.12): exactly
//                        `{"models":{"default"?,"default_reasoning_effort"?}}` is honoured by session/new (a listed model, an offered
//                        level) and written nowhere (.fake-model / .fake-effort stay as they are); any other value is a leaked key.
//
// ACP (one JSON-RPC 2.0 object per line; the agent's own request ids start at 0, TF 10.5)
//   initialize                   authMethods and _meta.defaultAuthMethodId ('cached_token' | null) follow the home; modelState, the
//                                commands (with /always-approve, /auto, /login, /logout, /import-claude, /settings, /config), promptCapabilities.image
//                                (advertised; session/prompt still accepts image blocks and does not echo their bytes)
//   _x.ai/auth/check_subscription, _x.ai/auth/info, _x.ai/billing   TF 10.3 / 10.8 shapes; billing is -32000 signed out
//   session/new                  honours _meta.sessionId (any UUID; -32602 otherwise); opens on GROK_CONFIG's model and effort, else
//                                the home's; -32000 signed out, still leaving summary.json;
//                                writes sessions/<encodeURIComponent(cwd)>/<id>/{summary.json, updates.jsonl} (epoch-second timestamps);
//                                past 255 bytes the folder is `<slug>-<sha256 16 hex>` with the cwd in `.cwd`. Setup phases before and
//                                after the reply, then mcp_initialized, available_commands_update, model_changed (TF 10.12).
//   session/resume, session/load the same cwd string or -32603 "Path not found."; load replays updates.jsonl with isReplay (tool calls
//                                collapsed to one tool_call with the final status, where and with the envelope of the call's last
//                                persisted frame; user chunks with update._meta.promptIndex), both push background_tasks (persisted) and
//                                model_changed; resume_unsupported answers resume -32601
//   session/prompt               one at a time per session; text and resource blocks are echoed. An image block
//                                ({type:'image', mimeType starting with 'image/', non-empty data}) is accepted and not echoed.
//                                Anything else is -32602. initialize still advertises promptCapabilities.image. Order (TF 10.5):
//                                sessions/changed (working, yolo), queue/changed ×2, models/update, settings/update,
//                                announcements/update, the scenario's frames, response_completed, turn_completed, prompt_complete,
//                                sessions/changed (idle), the result
//   session/cancel               ends the turn: turn_completed cancelled + MidTurnAbort
//   session/set_config_option    {configId: model | reasoning_effort, value: <string>}; an object value is -32602 (TF 10.5); persists
//   session/set_model, session/set_mode (plan -> current_mode_update), session/close (sessions/changed removed, then the reply),
//   session/list; anything else -32601. Stdin EOF: exit 0 after FAKE_GROK_EOF_EXIT_MS; with a permission pending the call is
//   persisted as failed and nothing more is written (TF 10.12). SIGTERM: the same, exit 143.
//
// Scenarios (per prompt)
//   ok (default) "Echo: <prompt>" · long (eight chunks) · think (two agent_thought_chunks, then the reply) · write (a `write` tool call
//   asking with allow-edits-session / allow-once / reject-once; the first request of a process has id 0; allow writes the file and
//   sends the diff; reject -> failed toolNotRun:rejected + cancelled/PermissionRejected; cancelled -> toolNotRun:cancelled +
//   PermissionCancelled) · edit (search_replace on FAKE_GROK_EDIT_FILE) · bash (run_terminal_command with always-allow / allow-once /
//   reject-once / reject-always; never runs anything) · cancelled_outcome (a web_fetch asking, as TF 10.12's; records the answer) ·
//   parallel (a shell call and a web fetch from one response, asked in turn; the fetch settles first, then the shell call runs) ·
//   slow (a chunk every FAKE_GROK_SLOW_MS until cancelled) · limit (retry_state is_rate_limited, the U+2019 rate-limit text,
//   prompt_complete errorKind rate_limited, billing at 100) · overload (the same candidate with the overload text, billing at 40) ·
//   retried (retry_state is_rate_limited, then the ordinary reply and end_turn: a retry grok recovered from) · retry_exhausted
//   (retry_state Retrying then Exhausted, then a JSON-RPC error with no limit text) · limit_kind (prompt_complete errorKind
//   rate_limited on an ordinary reply, nothing else) · error_kind (the same with a non-limit errorKind: FAKE_GROK_ERROR_KIND, default
//   empty_response) · parrot (the reply is the prompt, verbatim) ·
//   auth_lost (-32000 on the prompt) · crash (exit 1 mid-turn) · title (session_info_update + session_summary_generated) ·
//   fs_request (asks fs/read_text_file, expects -32601) · subagent_ask (a write whose requestingSessionId is another session) ·
//   resolved_elsewhere (a write asking, then interaction_resolved for it 30 ms later, as when another client answered) ·
//   yolo_flip (sessions/changed reports the other yolo) · resume_unsupported · background (a non-empty background_tasks; with
//   FAKE_GROK_BACKGROUND_MS an empty one that long after the answer) · turn_error (a reply, then a JSON-RPC -32603 with no limit signal) ·
//   no_access (settings/update allow_access:false) · unprompted (ok, then 40 ms after the answer a turn grok starts by itself: a
//   message and its turn_completed, no prompt) · plan_mode (current_mode_update plan, then ok) · auto_mode (current_mode_update auto,
//   never seen on 1.0.77, then ok) · model_switch (config_option_update to
//   grok-4.6 and low, then ok) · login_refused (login_refused with a remedy, then -32000 on the prompt)
//
// Placeholders only (ARCHITECTURE §0 rule 9). Everything is written under the temp HOME / GROK_HOME the guard allows.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const env = process.env;
const ARGV = process.argv.slice(2);
const HOME = env.HOME || os.homedir();
const VERSION = '1.0.77';
const GROK_HOME_SET = env.GROK_HOME !== undefined && env.GROK_HOME !== '';
const GROK_HOME = GROK_HOME_SET ? env.GROK_HOME : path.join(HOME, '.grok');
const COMPAT_CELLS = ['CLAUDE', 'CURSOR'].flatMap((v) => ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((c) => `GROK_${v}_${c}_ENABLED`));
const NESTING = env.FAKE_GROK_NESTING === 'flat' ? 'flat' : 'nested';
const DELAY_MS = intEnv('FAKE_GROK_DELAY_MS', 0);
const EOF_EXIT_MS = intEnv('FAKE_GROK_EOF_EXIT_MS', 300);
const REFUSED_METHODS = new Set(['authenticate', '_x.ai/auth/get_url', '_x.ai/auth/submit_code', 'x.ai/auth/get_url', 'x.ai/auth/submit_code']);
const REFUSED_META_KEYS = ['systemPromptOverride', 'rules', 'agentProfile', 'pluginDirs'];
const SESSION_OPENS = new Set(['session/new', 'session/load', 'session/resume']);
const EFFORTS = ['xhigh', 'high', 'medium', 'low'];
const LIMIT_TEXT = 'You’ve hit the rate limit for your plan. Upgrade your account or try again later.';
const OVERLOAD_TEXT = 'Grok is temporarily overloaded. Please try again in a moment. (HTTP 529).';

/** FAKE_GROK_MCP_SERVERS (a JSON array) else []: 1.0.77's `_x.ai/mcp/servers_updated` carries `{mcpServers}` (every capture's empty). */
function mcpServerList() {
  try {
    const v = JSON.parse(env.FAKE_GROK_MCP_SERVERS ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function intEnv(name, def) {
  const v = Number.parseInt(env[name] ?? '', 10);
  return Number.isFinite(v) && v >= 0 ? v : def;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
const hex = (n) => crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function uuidv7() {
  const b = crypto.randomBytes(16);
  let ms = BigInt(Date.now());
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** Billing's ISO form: `2026-10-21T12:00:00.000+00:00` (TF 10.8). */
const iso00 = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');
const epochSeconds = () => Math.floor(Date.now() / 1000);

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}
function readJson(p) {
  const t = readText(p);
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}
function exists(p) {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function writeFile(p, content, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, mode === undefined ? undefined : { mode });
  if (mode !== undefined) fs.chmodSync(p, mode);
}
function appendFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, content);
}
const homeFile = (name) => path.join(GROK_HOME, name);

// ---------------------------------------------------------------------------------------------------------------
// output

let stdoutBroken = false;
process.stdout.on('error', () => {
  stdoutBroken = true;
});
/** After an EOF or SIGTERM with a permission pending, nothing more is written (TF 10.12). */
let silent = false;
/** A rule break stops everything. */
let broken = false;
function send(msg) {
  if (stdoutBroken || silent || broken) return;
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function err(s) {
  process.stderr.write(s);
}
let exiting = false;
function finish(code) {
  if (exiting) return;
  exiting = true;
  const done = () => process.exit(code);
  if (stdoutBroken) return done();
  process.stdout.write('', () => process.stderr.write('', done));
  setTimeout(done, 1000).unref();
}

// ---------------------------------------------------------------------------------------------------------------
// the log, the guards, the rules

function appendLog(line) {
  const file = env.FAKE_GROK_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    /* the test's own file */
  }
}

/**
 * The GROK_CONFIG overlay as MuxCode sends it (TF 10.12): `{"models":{"default"?: <id>, "default_reasoning_effort"?: <level>}}` and
 * nothing else, at least one of the two a non-empty string. Anything else is undefined (and counts as a leaked key).
 */
function muxcodeOverlay() {
  const raw = env.GROK_CONFIG;
  if (raw === undefined) return undefined;
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(v) || Object.keys(v).length !== 1 || !isObject(v.models)) return undefined;
  const keys = Object.keys(v.models);
  if (keys.length === 0 || keys.some((k) => (k !== 'default' && k !== 'default_reasoning_effort') || typeof v.models[k] !== 'string' || !v.models[k])) return undefined;
  return v.models;
}

function leakedKeys() {
  // A GROK_TELEMETRY_* switch MuxCode sets back only as `false` (the owner's opt-out, TF 10.2): any other value is a leak.
  const optOuts = ['GROK_TELEMETRY_ENABLED', 'GROK_TELEMETRY_TRACE_UPLOAD'].filter((k) => env[k] === 'false');
  const allowed = new Set(['GROK_HOME', 'GROK_DISABLE_AUTOUPDATER', ...COMPAT_CELLS, ...optOuts, ...(muxcodeOverlay() ? ['GROK_CONFIG'] : [])]);
  const dropped = new Set(['CODEX_HOME', 'AI_AGENT', 'NODE_OPTIONS', 'DEBUG']);
  return Object.keys(env)
    .filter((k) => (/^(CLAUDE|ANTHROPIC_|XAI_|GROK_|GROVE_|OTEL_)/.test(k) && !allowed.has(k)) || dropped.has(k))
    .sort();
}

function logInvocation() {
  appendLog({
    event: 'start',
    argv: ARGV,
    cwd: process.cwd(),
    grokHome: GROK_HOME_SET ? env.GROK_HOME : null,
    leakedKeys: leakedKeys(),
    autoUpdaterOff: env.GROK_DISABLE_AUTOUPDATER === '1',
    compatOff: COMPAT_CELLS.every((k) => env[k] === 'false'),
    pid: process.pid,
    envKeys: Object.keys(env).sort(),
  });
}

class Broken extends Error {}

/** Exit 97: MuxCode broke a rule it must never break. */
function ruleBreak(rule) {
  if (broken) throw new Broken(rule);
  broken = true;
  appendLog({ event: 'rule_break', exit: 97, rule, pid: process.pid });
  err(`fake-grok: rule break: ${rule}\n`);
  finish(97);
  throw new Broken(rule);
}

/** Exit 64: not something MuxCode runs, nor the fake emulates. */
function notEmulated(what) {
  appendLog({ event: 'not_emulated', exit: 64, rule: what, pid: process.pid });
  err(`fake-grok: ${what} is not emulated (and MuxCode never runs it)\n`);
  finish(64);
}

/** realpath of `p`, or of its deepest existing ancestor with the rest appended (a home that does not exist yet). */
function realOr(p) {
  const abs = path.resolve(p);
  const rest = [];
  for (let cur = abs; ;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

function realProfileGuard() {
  let realHome;
  try {
    realHome = os.userInfo().homedir;
  } catch {
    return;
  }
  if (!realHome) return;
  const isReal = (home, p) => {
    const rel = path.relative(home, p);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep)[0].startsWith('.grok');
  };
  const refuse = () => {
    appendLog({ event: 'real_profile', exit: 3, rule: `real Grok home ${GROK_HOME}`, pid: process.pid });
    err(`fake-grok: refusing to use the real Grok home ${GROK_HOME} (tests must use a temp HOME / GROK_HOME)\n`);
    process.exit(3);
  };
  // Lexically first: a real home is never even stat'ed. Then by realpath (a temp dir that links into the real home).
  if (isReal(path.resolve(realHome), path.resolve(GROK_HOME))) refuse();
  if (isReal(realOr(realHome), realOr(GROK_HOME))) refuse();
}

function envRule() {
  let realHome = '';
  try {
    realHome = realOr(os.userInfo().homedir);
  } catch {
    /* none */
  }
  const roots = [realOr(os.tmpdir()), env.FAKE_GROK_ALLOWED_ROOT ? realOr(env.FAKE_GROK_ALLOWED_ROOT) : undefined]
    // A root of `/` or one holding the real home (a TMPDIR pointed at it) allows nothing.
    .filter((r) => r && r !== path.sep && !(realHome && (realHome === r || realHome.startsWith(`${r}${path.sep}`))));
  const under = (p) => {
    const r = realOr(p);
    return roots.some((root) => r === root || r.startsWith(`${root}${path.sep}`));
  };
  if (!env.HOME || !under(env.HOME)) return `HOME ${env.HOME ?? '(unset)'} is not under the temp dir (ARCHITECTURE §0 rule 8)`;
  if (GROK_HOME_SET && !under(env.GROK_HOME)) return `GROK_HOME ${env.GROK_HOME} is not under the temp dir (ARCHITECTURE §0 rule 8)`;
  if (env.GROK_DISABLE_AUTOUPDATER !== '1') return 'GROK_DISABLE_AUTOUPDATER is not 1 (D24, TF 10.1)';
  for (const k of COMPAT_CELLS) {
    if (env[k] !== 'false') return `${k} is ${env[k] === undefined ? 'missing' : JSON.stringify(env[k])}: every Claude and Cursor compat cell is off (D22, TF 10.2)`;
  }
  for (const k of Object.keys(env)) {
    if (/^GROK_[A-Z]+_[A-Z]+_ENABLED$/.test(k) && env[k] !== 'false') return `${k} is ${JSON.stringify(env[k])}: a compat cell may only be 'false' (D22)`;
  }
  return undefined;
}

/** D11, checked on every message MuxCode sends. */
function d11Rule(method, params) {
  if (REFUSED_METHODS.has(method)) return `${method} received: MuxCode never signs in over ACP (D11, TF 10.3)`;
  const meta = isObject(params) && isObject(params._meta) ? params._meta : undefined;
  const key = meta && REFUSED_META_KEYS.find((k) => hasOwn(meta, k));
  if (key) return `${method} carried _meta.${key} (D11, TF 10.5)`;
  if (SESSION_OPENS.has(method) && (typeof meta?.yoloMode !== 'boolean' || typeof meta?.autoMode !== 'boolean')) {
    return `${method} without boolean _meta.yoloMode and _meta.autoMode (D11, TF 10.7)`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// the home

function signedIn() {
  return exists(homeFile('auth.json')) && !exists(homeFile('.fake-logged-out'));
}

const DEFAULT_IDENTITY = {
  email: 'alex@example.com', firstName: 'Alex', lastName: 'Example', principalId: '00000000-0000-7000-8000-000000000001',
  teamId: null, teamName: null, teamRole: null, isTeamPrincipal: false, tier: 'SuperGrok',
};
function identity() {
  const id = readJson(homeFile('.fake-identity.json'));
  return { ...DEFAULT_IDENTITY, ...(isObject(id) ? id : {}) };
}

function currentScenario() {
  const fromFile = readText(homeFile('.fake-scenario'))?.trim();
  return fromFile || env.FAKE_GROK_SCENARIO || 'ok';
}

const SIGNED_IN_MODELS = [
  { modelId: 'grok-4.7', name: 'Grok 4.7', description: 'The default model' },
  { modelId: 'grok-4.7-build-fast', name: 'Grok 4.7 Build Fast', description: 'Fast variant. 2x the price.' },
  { modelId: 'grok-4.6', name: 'Grok 4.6', description: 'The previous model' },
  { modelId: 'grok-4.5', name: 'Grok 4.5', description: 'An older model' },
];
const SIGNED_OUT_MODELS = [SIGNED_IN_MODELS[2], SIGNED_IN_MODELS[3]];

function modelList() {
  const custom = readJson(homeFile('.fake-models.json'));
  const base = Array.isArray(custom) && custom.length ? custom : signedIn() ? SIGNED_IN_MODELS : SIGNED_OUT_MODELS;
  return base.map((m) => ({
    modelId: m.modelId, name: m.name ?? m.modelId, description: m.description ?? '',
    // TF 10.13: each effort is an object on 1.0.77, not a bare string.
    _meta: {
      totalContextTokens: 256000, supportsReasoningEffort: true, reasoningEffort: 'high',
      reasoningEfforts: EFFORTS.map((e) => ({ id: e, value: e, label: e, description: '', default: e === 'high' })), contextWindows: [256000, 500000],
    },
  }));
}
function homeModel() {
  const persisted = readText(homeFile('.fake-model'))?.trim();
  const models = modelList();
  return models.some((m) => m.modelId === persisted) ? persisted : models[0].modelId;
}
/** GROK_CONFIG's `models.default` when it is a listed model: what session/new opens on, persisted nowhere (TF 10.12). */
function overlayModel() {
  const id = muxcodeOverlay()?.default;
  return id !== undefined && modelList().some((m) => m.modelId === id) ? id : undefined;
}
/** GROK_CONFIG's `models.default_reasoning_effort` when it is a level the models offer (TF 10.12). */
function overlayEffort() {
  const level = muxcodeOverlay()?.default_reasoning_effort;
  return EFFORTS.includes(level) ? level : undefined;
}
function homeEffort() {
  const persisted = readText(homeFile('.fake-effort'))?.trim();
  return EFFORTS.includes(persisted) ? persisted : 'high';
}

const COMMANDS = [
  { name: 'compact', description: 'Compact the conversation' },
  { name: 'model', description: 'Switch the model', input: { hint: 'model id' } },
  { name: 'effort', description: 'Set the reasoning effort', input: { hint: 'low|medium|high|xhigh' } },
  { name: 'always-approve', description: 'Toggle always-approve mode', input: { hint: 'on|off' } },
  // The TUI's Auto-review toggle and a /settings alias: not in 1.0.77's ACP list (TF 10.7), advertised here so the filter is exercised.
  { name: 'auto', description: 'Toggle Auto-review (classifier approves safe tools)' },
  { name: 'config', description: 'Open the settings' },
  { name: 'login', description: 'Sign in' },
  { name: 'logout', description: 'Sign out' },
  { name: 'import-claude', description: 'Import Claude Code settings' },
  { name: 'settings', description: 'Open the settings' },
  { name: 'rename', description: 'Rename this session', input: { hint: 'title' } },
  { name: 'review', description: 'Review the current changes' },
];

/** `encodeURIComponent(cwd)`, or past 255 bytes a slug plus a hash (TF 10.4 names the form, not the hash: this one is the fake's). */
function cwdDirName(cwd) {
  const enc = encodeURIComponent(cwd);
  if (enc.length <= 255) return { name: enc, long: false };
  const slug = enc.replace(/%[0-9A-F]{2}/g, '-').replace(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').slice(-160);
  return { name: `${slug}-${crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 16)}`, long: true };
}

function findSessionDir(sid) {
  if (!isUuid(sid)) return undefined;
  const root = homeFile('sessions');
  let names = [];
  try {
    names = fs.readdirSync(root).sort();
  } catch {
    return undefined;
  }
  for (const n of names) {
    const dir = path.join(root, n, sid);
    if (isDir(dir)) return dir;
  }
  return undefined;
}

function trackStart(cmd) {
  const file = homeFile('.fake-starts');
  fs.mkdirSync(GROK_HOME, { recursive: true });
  const open = new Map();
  for (const line of (readText(file) ?? '').split('\n')) {
    const m = /^([+-])(\d+)/.exec(line);
    if (!m) continue;
    if (m[1] === '+') open.set(m[2], true);
    else open.delete(m[2]);
  }
  const alive = [...open.keys()].filter((pid) => {
    try {
      process.kill(Number(pid), 0);
      return Number(pid) !== process.pid;
    } catch {
      return false;
    }
  });
  appendFile(file, `+${process.pid} ${cmd} ${Date.now()}\n`);
  if (alive.length) appendFile(file, `!overlap ${process.pid} ${alive.join(',')}\n`);
  process.on('exit', () => {
    try {
      fs.appendFileSync(file, `-${process.pid} ${Date.now()}\n`);
    } catch {
      /* gone */
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// commands

function versionCmd(rest) {
  fs.mkdirSync(homeFile('docs/user-guide'), { recursive: true });     // every invocation but --version writes into its home (TF 10.1)
  if (rest.includes('--json')) process.stdout.write(`${JSON.stringify({ currentVersion: VERSION, channel: 'stable' })}\n`);
  else process.stdout.write(`grok ${VERSION} (fake)\n`);
  finish(0);
}

async function loginCmd(rest) {
  if (!rest.includes('--device-auth') && !rest.includes('--device-code')) {
    try {
      ruleBreak('grok login without --device-auth: browser OAuth can bind the account the browser holds (D16, TF 10.3)');
    } catch {
      return;
    }
  }
  trackStart('login');
  const code = env.FAKE_GROK_LOGIN_CODE || `${hex(4).toUpperCase()}-${hex(4).toUpperCase()}`;
  const url = `https://accounts.x.ai/oauth2/device?user_code=${code}`;
  err(`To sign in, open this URL in your browser:\n\n  ${url}\n\n`);
  err(`${new Date().toISOString()} ERROR failed to get default browser, falling back to Safari\n`);
  err('  (Could not open browser automatically — open the URL above manually.)\n\n');
  err(`Confirm this code in your browser:\n\n  ${code}\n\nOnly continue with a code you requested. Don't share it with anyone.\n\nWaiting for authorization...\n`);
  const auto = env.FAKE_GROK_LOGIN_AUTO_MS !== undefined ? intEnv('FAKE_GROK_LOGIN_AUTO_MS', 0) : undefined;
  const deadline = Date.now() + intEnv('FAKE_GROK_LOGIN_TIMEOUT_MS', 600_000);
  const started = Date.now();
  for (;;) {
    if (exists(homeFile('.fake-login-deny'))) {
      err('Authorization denied.\n');
      return finish(1);
    }
    if (exists(homeFile('.fake-approve')) || (auto !== undefined && Date.now() - started >= auto)) break;
    if (Date.now() > deadline) {
      err('Authorization timed out.\n');
      return finish(1);
    }
    await sleep(25);
  }
  const next = readJson(homeFile('.fake-login-identity.json'));
  if (isObject(next)) writeFile(homeFile('.fake-identity.json'), `${JSON.stringify(next, null, 2)}\n`);
  writeFile(homeFile('auth.json'), '{}\n', 0o600);
  fs.rmSync(homeFile('.fake-logged-out'), { force: true });
  fs.rmSync(homeFile('.fake-approve'), { force: true });
  process.stdout.write(`✓ Signed in as ${identity().email}\n`);
  finish(0);
}

function logoutCmd() {
  trackStart('logout');
  fs.rmSync(homeFile('auth.json'), { force: true });
  process.stdout.write('Logged out.\n');
  finish(0);
}

function agentCmd(rest) {
  const flags = rest.filter((a) => a.startsWith('-'));
  const positionals = rest.filter((a) => !a.startsWith('-'));
  try {
    if (flags.some((f) => f === '--leader' || f === '--leader-socket' || f.startsWith('--leader-socket='))) {
      ruleBreak('grok agent with --leader / --leader-socket (TF 10.2)');
    }
    if (!flags.includes('--no-leader')) ruleBreak('grok agent without --no-leader (D30, TF 10.2)');
    const others = flags.filter((f) => f !== '--no-leader');
    if (others.length) ruleBreak(`grok agent with ${others.join(' ')}: the argv is exactly agent --no-leader stdio (D30)`);
  } catch {
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== 'stdio') return notEmulated(`grok agent ${rest.join(' ')}`);
  if (rest.join(' ') !== '--no-leader stdio') {
    try {
      ruleBreak(`grok agent ${rest.join(' ')}: the argv is exactly agent --no-leader stdio (D30)`);
    } catch {
      return;
    }
  }
  trackStart('agent');
  // Every start rewrites the credential (TF 10.3), whose content the fake never reads.
  if (exists(homeFile('auth.json'))) writeFile(homeFile('auth.json'), '{}\n', 0o600);
  serve();
}

// ---------------------------------------------------------------------------------------------------------------
// ACP

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}
class Reply {
  constructor(result, after) {
    this.result = result;
    this.after = after;
  }
}
const CANCELLED = Symbol('cancelled');

let initialized = false;
let agentSeq = 0;
const agentPending = new Map();
/** sid -> open session */
const sessions = new Map();
/** The permission request a turn waits on, for the EOF / SIGTERM persistence (TF 10.12). */
let waitingPermission;

function askClient(method, params) {
  const id = agentSeq++;
  const promise = new Promise((resolve) => {
    agentPending.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
  return { id, promise };
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

/** A session update, nested as TF 10.12 saw every one (FAKE_GROK_NESTING=flat for decoder tests). */
function emitUpdate(method, sid, update, meta) {
  const params = NESTING === 'flat' ? { sessionId: sid, ...update } : { sessionId: sid, update };
  if (meta) params._meta = meta;
  notify(method, params);
}

function persist(s, method, update, meta) {
  const line = { timestamp: epochSeconds(), method, params: { sessionId: s.sid, update, ...(meta ? { _meta: meta } : {}) } };
  appendFile(path.join(s.dir, 'updates.jsonl'), `${JSON.stringify(line)}\n`);
}

const frameMeta = (turn, extra = {}) => ({ eventId: uuid(), agentTimestampMs: Date.now(), ...(turn ? { promptId: turn.promptId } : {}), ...extra });

function setupPhase(phase) {
  notify('_x.ai/session/setup', { method: 'session/new', phase });
}

function sessionsChanged(s, activity, yolo) {
  notify('_x.ai/sessions/changed', {
    upserted: [{
      sessionId: s.sid, title: s.title ?? null, cwd: s.cwd, isWorktree: false, modelId: s.model, reasoningEffort: s.effort, yolo, activity,
      resident: true, lastChangeUnixMs: Date.now(), origin: 'acp',
    }],
    removed: [],
  });
}

function configOptions(s) {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.model, options: modelList().map((m) => ({ value: m.modelId, name: m.name })) },
    { id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: s.effort, options: EFFORTS.map((e) => ({ value: e, name: e })) },
  ];
}

function sessionMeta(s) {
  return {
    'x.ai/sessionConfig': { model: { selected: s.model }, reasoningEffort: { selected: s.effort } },
    'x.ai/sessionDetail': { sessionId: s.sid, kind: 'build', cwd: s.cwd, currentModelId: s.model, ...(s.title ? { title: s.title } : {}) },
    'x.ai/memoryNotesWritable': false,
    codebaseIndexed: false,
  };
}

function modelsOf(s) {
  return { currentModelId: s.model, availableModels: modelList() };
}

function writeSummary(s, patch = {}) {
  const p = path.join(s.dir, 'summary.json');
  const now = new Date().toISOString();
  const prev = readJson(p) ?? {
    agent_id: s.agentId ?? uuid(), agent_name: 'grok-build-plan', attempt_id: uuid(), chat_format_version: 1, created_at: now,
    generated_title: null, git_root_dir: null, grok_home: GROK_HOME, info: { id: s.sid, cwd: s.cwd }, next_trace_turn: 0,
    num_chat_messages: 0, num_messages: 0, request_id: null, sandbox_profile: 'off', session_summary: null,
  };
  writeFile(p, `${JSON.stringify({ ...prev, current_model_id: s.model, reasoning_effort: s.effort, updated_at: now, last_active_at: now, ...patch }, null, 2)}\n`);
}

function afterOpen(s, { replayedFrom } = {}) {
  notify('_x.ai/mcp_initialized', { sessionId: s.sid });
  emitUpdate('session/update', s.sid, { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS }, frameMeta());
  if (replayedFrom) {
    const bg = { sessionUpdate: 'background_tasks', tasks: [] };
    emitUpdate('_x.ai/session_notification', s.sid, bg, frameMeta());
    persist(s, '_x.ai/session/update', bg, frameMeta());
  }
  emitUpdate('_x.ai/session_notification', s.sid, { sessionUpdate: 'model_changed', model_id: s.model, reasoning_effort: s.effort }, frameMeta());
}

// ---- initialize and the probes ----

function initializeMethod(params) {
  initialized = true;
  const signed = signedIn();
  const authMethods = [
    ...(signed ? [{ id: 'cached_token', name: 'cached_token', description: 'Cached token from ~/.grok/auth.json' }] : []),
    { id: 'grok.com', name: 'Grok', description: 'Sign in with Grok' },
  ];
  const version = env.FAKE_GROK_PROTOCOL_VERSION !== undefined ? Number(env.FAKE_GROK_PROTOCOL_VERSION) : 1;
  return {
    protocolVersion: version,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: { http: true, sse: true },
      sessionCapabilities: { list: {}, resume: {}, close: {} },
      auth: {},
      _meta: { 'x.ai/fs_notify': true, 'x.ai/hooks': { blockingEvents: ['pre_tool_use', 'stop', 'subagent_stop'], decisions: ['deny', 'block'], stopSignals: [] } },
    },
    authMethods,
    _meta: {
      currentWorkingDirectory: process.cwd(), agentVersion: env.FAKE_GROK_AGENT_VERSION || VERSION, agentId: uuid(), agentInstanceId: uuid(), hostname: 'fake-host',
      grokShell: true, defaultAuthMethodId: signed ? 'cached_token' : null,
      modelState: { currentModelId: homeModel(), availableModels: modelList() },
      mcpServers: [], availableCommands: COMMANDS, cancelRewind: true, sessionRecap: true, voiceMode: true,
      clientCapabilitiesSeen: isObject(params?.clientCapabilities) ? params.clientCapabilities : null,
    },
  };
}

function checkSubscription() {
  if (!signedIn()) return { authenticated: false, meta: null };
  const id = identity();
  return {
    authenticated: true,
    meta: {
      email: id.email, auth_mode: 'Oidc', team_id: id.teamId, is_team_principal: !!id.isTeamPrincipal, team_name: id.teamName, is_zdr: false,
      team_role: id.teamRole, coding_data_retention_opt_out: false, can_administer_team: false, show_resolved_model: false, gate: id.gate ?? null,
      subscription_tier: id.tier, feedback_trace_offer: false, backend_billed: false,
    },
  };
}

function authInfo() {
  const keys = ['methodId', 'email', 'firstName', 'lastName', 'profileImageUrl', 'teamId', 'teamName', 'teamRole', 'organizationId',
    'organizationName', 'organizationRole', 'principalType', 'principalId', 'userBlockedReason', 'teamBlockedReasons', 'codingDataRetentionOptOut'];
  if (!signedIn()) return Object.fromEntries(keys.map((k) => [k, null]));
  const id = identity();
  return {
    methodId: 'cached_token', email: id.email, firstName: id.firstName, lastName: id.lastName, profileImageUrl: null, teamId: id.teamId,
    teamName: id.teamName, teamRole: id.teamRole, organizationId: null, organizationName: null, organizationRole: null, principalType: 'User',
    principalId: id.principalId, userBlockedReason: id.userBlockedReason ?? null,
    teamBlockedReasons: Array.isArray(id.teamBlockedReasons) ? id.teamBlockedReasons : [], codingDataRetentionOptOut: false,
  };
}

function billing() {
  if (!signedIn()) throw new RpcError(-32000, 'Authentication required', 'Authentication required to fetch billing data');
  const b = readJson(homeFile('.fake-billing.json')) ?? {};
  if (b.error === 'meter_unavailable') throw new RpcError(-32603, 'Internal error', 'Billing service error: cursor billing: meter unavailable');
  if (b.error === 'crash') {   // grok dies with billing in flight: a probe that got past auth/info and never finished
    err('fake-grok: crashed while fetching billing\n');
    finish(70);
    return new Promise(() => {});
  }
  const scenario = currentScenario();
  const pct = typeof b.pct === 'number' ? b.pct : scenario === 'limit' ? 100 : scenario === 'overload' ? 40 : 12;
  const now = Date.now();
  const start = typeof b.startMs === 'number' ? b.startMs : now - 2 * 86_400_000;
  const end = typeof b.endMs === 'number' ? b.endMs : now + 5 * 86_400_000;
  return {
    config: {
      creditUsagePercent: pct,
      currentPeriod: { type: b.periodType ?? 'USAGE_PERIOD_TYPE_WEEKLY', start: iso00(start), end: iso00(end) },
      prepaidBalance: { val: typeof b.prepaidBalance === 'number' ? b.prepaidBalance : 0 },
      isUnifiedBillingUser: true, billingPeriodStart: iso00(start), billingPeriodEnd: iso00(end),
    },
    subscription_tier: identity().tier,
  };
}

function settingsUpdate(scenario) {
  return {
    subscription_tier_display: identity().tier, gate_message: null, gate_url: null, gate_label: null,
    allow_access: scenario !== 'no_access', consent_gate: null, subscription_watch_interval_secs: 60,
  };
}

// ---- opening sessions ----

function requireOpenParams(params, method) {
  if (typeof params.cwd !== 'string' || !path.isAbsolute(params.cwd)) throw new RpcError(-32602, 'Invalid params', `${method}: cwd must be an absolute path`);
  if (!Array.isArray(params.mcpServers)) throw new RpcError(-32602, 'Invalid params', 'missing field `mcpServers`');
}

function sessionNew(params) {
  requireOpenParams(params, 'session/new');
  const meta = params._meta;
  let sid;
  if (meta.sessionId !== undefined) {
    if (!isUuid(meta.sessionId)) throw new RpcError(-32602, `Invalid UUID format for _meta.sessionId '${meta.sessionId}'`);
    sid = meta.sessionId;
  }
  if (env.FAKE_GROK_OTHER_ID) sid = isUuid(env.FAKE_GROK_OTHER_ID) ? env.FAKE_GROK_OTHER_ID : uuidv7();
  sid ??= uuidv7();
  const cwd = params.cwd;
  const { name, long } = cwdDirName(cwd);
  const cwdDir = path.join(homeFile('sessions'), name);
  const s = {
    sid, cwd, dir: path.join(cwdDir, sid), yolo: meta.yoloMode, auto: meta.autoMode, model: overlayModel() ?? homeModel(), effort: overlayEffort() ?? homeEffort(),
    prompts: 0, turn: undefined, grants: new Set(), title: undefined,
  };
  setupPhase('auth');
  if (!signedIn()) {
    // A signed-out session/new still leaves a session dir with a summary.json (TF 10.3).
    if (!findSessionDir(sid)) writeSummary(s);
    throw new RpcError(-32000, 'Authentication required', 'no auth method id provided');
  }
  if (!isDir(cwd)) throw new RpcError(-32603, 'Path not found.', 'FS_NOT_FOUND');
  if (findSessionDir(sid)) throw new RpcError(-32603, `Session ID ${sid} is already in use.`);
  for (const phase of ['resolve_workspace', 'folder_trust', 'plugin_registry', 'mcp_merge', 'persistence_init', 'spawn_session_actor', 'agent_build']) setupPhase(phase);
  fs.mkdirSync(s.dir, { recursive: true });
  if (long) writeFile(path.join(cwdDir, '.cwd'), cwd);
  writeSummary(s);
  writeFile(path.join(s.dir, 'updates.jsonl'), '');
  sessions.set(sid, s);
  const result = {
    sessionId: sid, models: modelsOf(s), configOptions: configOptions(s),
    _meta: { currentWorkingDirectory: cwd, isGitRepo: isDir(path.join(cwd, '.git')), gitRoot: null, showNonGitWarning: false, feedbackEnabled: false, ...sessionMeta(s) },
  };
  return new Reply(result, () => {
    for (const phase of ['git_discovery', 'finalize_response', 'tool_overrides', 'response_ready']) setupPhase(phase);
    notify('_x.ai/mcp/servers_updated', { mcpServers: mcpServerList() });
    afterOpen(s);
    if (env.FAKE_GROK_EXIT_AFTER_OPEN !== undefined) exitAfterOpen();
  });
}

/**
 * FAKE_GROK_EXIT_AFTER_OPEN: grok dies just after the open's answer (TF 10.12: the after-phases run then). With FAKE_GROK_HOLD_PIPES_MS a
 * grandchild keeps the pipes open meanwhile, as an MCP server grok started would: the client sees the exit, and the close only later.
 */
function exitAfterOpen() {
  const hold = intEnv('FAKE_GROK_HOLD_PIPES_MS', 0);
  if (hold > 0) spawn(process.execPath, ['-e', `setTimeout(() => {}, ${hold})`], { stdio: ['ignore', 'inherit', 'inherit'] });
  err('fake-grok: exited right after the session opened\n');
  finish(Number(env.FAKE_GROK_EXIT_AFTER_OPEN) || 0);
}

function openExisting(params, method) {
  requireOpenParams(params, method);
  if (typeof params.sessionId !== 'string') throw new RpcError(-32602, 'Invalid params', 'missing field `sessionId`');
  if (!signedIn()) throw new RpcError(-32000, 'Authentication required', 'no auth method id provided');
  const dir = findSessionDir(params.sessionId);
  if (!dir) ruleBreak(`${method} of ${params.sessionId}, which this home does not have: grok would look it up on xAI's server (D13, TF 10.3)`);
  const summary = readJson(path.join(dir, 'summary.json')) ?? {};
  // The cwd string must be the one the session was opened with, byte for byte (TF 10.4).
  if (summary.info?.cwd !== params.cwd) throw new RpcError(-32603, 'Path not found.', 'FS_NOT_FOUND');
  const prev = sessions.get(params.sessionId);
  const models = modelList();
  const s = prev ?? {
    sid: params.sessionId, cwd: params.cwd, dir, prompts: 0, turn: undefined, grants: new Set(), title: summary.generated_title ?? undefined,
    model: models.some((m) => m.modelId === summary.current_model_id) ? summary.current_model_id : homeModel(),
    effort: EFFORTS.includes(summary.reasoning_effort) ? summary.reasoning_effort : homeEffort(),
  };
  s.yolo = params._meta.yoloMode;
  s.auto = params._meta.autoMode;
  s.prompts = countPrompts(dir);
  sessions.set(s.sid, s);
  return s;
}

function countPrompts(dir) {
  let n = 0;
  let inUser = false;
  for (const line of (readText(path.join(dir, 'updates.jsonl')) ?? '').split('\n')) {
    let kind;
    try {
      kind = JSON.parse(line)?.params?.update?.sessionUpdate;
    } catch {
      continue;
    }
    if (kind === 'user_message_chunk') {
      if (!inUser) n++;
      inUser = true;
    } else inUser = false;
  }
  return n;
}

function sessionResume(params) {
  if (currentScenario() === 'resume_unsupported') throw new RpcError(-32601, 'Method not found');
  const s = openExisting(params, 'session/resume');
  // No replay; the rest arrives before the reply (TF 10.12).
  afterOpen(s, { replayedFrom: 'resume' });
  return { models: modelsOf(s), configOptions: configOptions(s), _meta: { sessionId: s.sid, ...sessionMeta(s) } };
}

function sessionLoad(params) {
  const s = openExisting(params, 'session/load');
  replay(s);
  afterOpen(s, { replayedFrom: 'load' });
  return { models: modelsOf(s), configOptions: configOptions(s), _meta: { sessionId: s.sid, ...sessionMeta(s) } };
}

/**
 * session/load's replay (TF 10.12): every frame isReplay, user chunks with update._meta.promptIndex, and each tool call collapsed to one
 * tool_call with its final status. That one comes where the call's LAST persisted frame was, with that frame's envelope `_meta` (its
 * eventId and time), so parallel calls come back in the order they finished. Its frames merge as grok's do: `rawInput` and `_meta` key by
 * key, the tool_call's own `x.ai/tool` kept (the replayed one has no `input`, which only the first update adds), every other field the
 * newest frame's.
 */
function replay(s) {
  const lines = [];
  for (const raw of (readText(path.join(s.dir, 'updates.jsonl')) ?? '').split('\n')) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw));
    } catch {
      /* partial */
    }
  }
  const tools = new Map();
  const last = new Map();
  lines.forEach((l, i) => {
    const u = l?.params?.update;
    if (u?.sessionUpdate !== 'tool_call' && u?.sessionUpdate !== 'tool_call_update') return;
    const { sessionUpdate: _kind, ...fields } = u;
    const prev = tools.get(u.toolCallId) ?? {};
    const next = { ...prev, ...fields };
    if (isObject(prev.rawInput) || isObject(fields.rawInput)) next.rawInput = { ...(prev.rawInput ?? {}), ...(fields.rawInput ?? {}) };
    if (isObject(prev._meta) || isObject(fields._meta)) {
      next._meta = { ...(prev._meta ?? {}), ...(fields._meta ?? {}) };
      if (isObject(prev._meta) && prev._meta['x.ai/tool'] !== undefined) next._meta['x.ai/tool'] = prev._meta['x.ai/tool'];
    }
    tools.set(u.toolCallId, next);
    last.set(u.toolCallId, i);
  });
  let promptIndex = -1;
  let inUser = false;
  lines.forEach((l, i) => {
    const u = l?.params?.update;
    if (!u) return;
    const meta = { ...(l.params._meta ?? {}), isReplay: true };
    if (u.sessionUpdate === 'user_message_chunk') {
      if (!inUser) promptIndex++;
      inUser = true;
      // As persisted: the index sits in the update's own `_meta` (TF 10.12); a line written without one gets its position.
      const own = u._meta && typeof u._meta === 'object' ? u._meta : {};
      emitUpdate(l.method, s.sid, { ...u, _meta: { ...own, promptIndex: typeof own.promptIndex === 'number' ? own.promptIndex : promptIndex } }, meta);
      return;
    }
    inUser = false;
    if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      if (last.get(u.toolCallId) === i) emitUpdate('session/update', s.sid, { sessionUpdate: 'tool_call', ...tools.get(u.toolCallId) }, meta);
      return;
    }
    emitUpdate(l.method, s.sid, u, meta);
  });
}

// ---- turns ----

class Turn {
  constructor(s) {
    this.s = s;
    this.promptId = uuid();
    this.cancelled = false;
    this.listeners = new Set();
    this.text = { agent_thought_chunk: '', agent_message_chunk: '' };
    this.startMs = Date.now();
    this.chunk = 0;
    // The conversation's size so far, stamped on every streamed agent frame's envelope and persisted with it (TF 10.5, 10.12); grows with
    // each prompt. The first prompt's equals response_completed's request size.
    this.totalTokens = 14_400 + 130 * (s.prompts + 1);
  }
  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    for (const l of [...this.listeners]) l();
  }
  onCancel(fn) {
    if (this.cancelled) {
      fn();
      return () => {};
    }
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  /** Sleeps; false when the turn was cancelled meanwhile. */
  wait(ms) {
    if (this.cancelled) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        off();
        resolve(true);
      }, ms);
      const off = this.onCancel(() => {
        clearTimeout(t);
        resolve(false);
      });
    });
  }
  race(promise) {
    return new Promise((resolve) => {
      const off = this.onCancel(() => resolve(CANCELLED));
      promise.then((v) => {
        off();
        resolve(v);
      });
    });
  }
  /** Text is persisted merged (TF 10.12): thought first, then the message, before a tool call and at the end. */
  flush() {
    for (const kind of ['agent_thought_chunk', 'agent_message_chunk']) {
      if (!this.text[kind]) continue;
      persist(this.s, 'session/update', { sessionUpdate: kind, content: { type: 'text', text: this.text[kind] } }, frameMeta(this, { totalTokens: this.totalTokens }));
      this.text[kind] = '';
    }
  }
}

function chunk(turn, kind, text) {
  turn.text[kind] += text;
  emitUpdate('session/update', turn.s.sid, { sessionUpdate: kind, content: { type: 'text', text } },
    frameMeta(turn, {
      totalTokens: turn.totalTokens, chunkId: `${turn.promptId}:${turn.chunk++}`, updateType: kind === 'agent_message_chunk' ? 'AgentMessageChunk' : 'AgentThoughtChunk',
      turnStartMs: turn.startMs,
    }));
}

/** Streams `text` in `parts` chunks; false once cancelled. */
async function say(turn, text, parts = 1, delay = DELAY_MS, kind = 'agent_message_chunk') {
  const size = Math.max(1, Math.ceil(text.length / parts));
  for (let i = 0; i < text.length; i += size) {
    if (turn.cancelled) return false;
    chunk(turn, kind, text.slice(i, i + size));
    if (!(await turn.wait(delay))) return false;
  }
  return !turn.cancelled;
}

function toolFrame(turn, update) {
  turn.flush();
  const meta = frameMeta(turn, { totalTokens: turn.totalTokens });
  emitUpdate('session/update', turn.s.sid, update, update.sessionUpdate === 'tool_call' ? { ...meta, updateParams: { kind: 'Other' } } : meta);
  persist(turn.s, 'session/update', update, meta);
}

/** A shell call's `in_progress`, as the capture saw it (TF 10.12): no envelope `_meta`, and not persisted. */
function toolProgress(turn, update) {
  turn.flush();
  emitUpdate('session/update', turn.s.sid, update);
}

/** `_meta['x.ai/tool']` of a call (TF 10.5, 10.12); the first update's adds the tool's `input` when it has one (the replay's never does). */
const xaiTool = (name, kind, label, readOnly, input) => ({ 'x.ai/tool': { version: 1, name, kind, namespace: 'grok_build', label, read_only: readOnly, ...(input ? { input } : {}) } });

const EDIT_OPTIONS = [
  { optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', kind: 'allow_always' },
  { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'No, and tell Grok what to do differently', kind: 'reject_once' },
];
const BASH_OPTIONS = [
  { optionId: 'always-allow', name: "Yes, and don't ask again for bash commands", kind: 'allow_always' },
  { optionId: 'allow-once', name: 'Yes, proceed', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'No, and tell Grok what to do differently', kind: 'reject_once' },
  { optionId: 'reject-always', name: "No, and don't ask again for this command", kind: 'reject_always' },
];
const FETCH_OPTIONS = [
  { optionId: 'allow-always-domain', name: 'Yes, always allow example.com for this project', kind: 'allow_always' },
  { optionId: 'allow-once', name: 'Yes, allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'No, and tell Grok what to do differently', kind: 'reject_once' },
  { optionId: 'reject-always-domain', name: 'No, never allow example.com for this project', kind: 'reject_always' },
];

/**
 * Asks the client (unless yolo or a session grant allows it). Resolves to { kind: allow_once | allow_always | reject_once |
 * reject_always | cancelled | aborted, optionId? }. `aborted` = session/cancel while waiting.
 */
async function permission(turn, call) {
  const s = turn.s;
  emitUpdate('_x.ai/session_notification', s.sid, { sessionUpdate: 'pending_interaction', tool_call_id: call.toolCallId, kind: 'permission' });
  const resolved = () => emitUpdate('_x.ai/session_notification', s.sid, { sessionUpdate: 'interaction_resolved', tool_call_id: call.toolCallId });
  if (s.yolo || (call.grant && s.grants.has(call.grant))) {
    resolved();
    return { kind: 'allow_once', auto: true };
  }
  const params = {
    sessionId: s.sid,
    toolCall: {
      toolCallId: call.toolCallId, kind: call.kind, title: call.title, rawInput: call.rawInput,
      _meta: { 'x.ai/tool': { version: 1, name: call.toolName, kind: call.toolKind, namespace: 'grok_build', input: call.toolInput ?? {} },
        'x.ai/requestingSessionId': call.requestingSessionId ?? s.sid },
    },
    options: call.options,
  };
  const ask = askClient('session/request_permission', params);
  waitingPermission = { turn, toolCallId: call.toolCallId, toolName: call.toolName };
  // Answered by another client (resolved_elsewhere): grok says so; MuxCode withdraws its card and answers it cancelled.
  if (call.resolvedElsewhereMs !== undefined) setTimeout(resolved, call.resolvedElsewhereMs);
  const answer = await turn.race(ask.promise);
  waitingPermission = undefined;
  if (answer === CANCELLED) {
    agentPending.delete(ask.id);
    resolved();
    return { kind: 'aborted' };
  }
  appendFile(homeFile('.fake-outcomes.jsonl'), `${JSON.stringify({ requestId: ask.id, toolCallId: call.toolCallId, response: answer })}\n`);
  const outcome = answer?.result?.outcome;
  if (!isObject(outcome) || (outcome.outcome !== 'selected' && outcome.outcome !== 'cancelled')) {
    ruleBreak(`session/request_permission answered without {outcome:{outcome:'selected'|'cancelled'}}: ${JSON.stringify(answer)}`);
  }
  resolved();
  if (outcome.outcome === 'cancelled') return { kind: 'cancelled' };
  const option = call.options.find((o) => o.optionId === outcome.optionId);
  if (!option) ruleBreak(`session/request_permission answered with optionId ${JSON.stringify(outcome.optionId)}, which was not offered`);
  if (option.kind === 'allow_always' || option.kind === 'reject_always') {
    if (option.optionId.endsWith('-session')) s.grants.add(call.grant);
    else appendFile(path.join(path.dirname(s.dir), 'permission.toml'), `# ${option.optionId}\n[[rules]]\ntool = "${call.toolName}"\ndecision = "${option.kind}"\n`);
  }
  return { kind: option.kind, optionId: option.optionId };
}

/** The tool call failed without running (TF 10.5 / 10.12): rejected or cancelled. */
function toolNotRun(turn, toolCallId, toolName, why) {
  const verb = why === 'rejected' ? 'rejected' : 'cancelled';
  toolFrame(turn, {
    sessionUpdate: 'tool_call_update', toolCallId, status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: `User ${verb} the execution for tool \`${toolName}\`` } }],
    _meta: { toolNotRun: verb },
  });
}

function endedByAnswer(answer, toolName) {
  if (answer.kind === 'reject_once' || answer.kind === 'reject_always') {
    return { stopReason: 'cancelled', category: 'PermissionRejected', context: { tool_name: toolName, reason: 'User rejected the execution' } };
  }
  if (answer.kind === 'cancelled') return { stopReason: 'cancelled', category: 'PermissionCancelled', context: { tool_name: toolName, reason: 'User cancelled the execution' } };
  return { stopReason: 'cancelled', category: 'MidTurnAbort' };
}

async function fileTool(turn, o) {
  const s = turn.s;
  const toolCallId = `call-${hex(8)}-0`;
  const abs = path.resolve(s.cwd, o.file);
  const before = readText(abs);
  if (o.tool === 'search_replace' && before === undefined) {
    toolFrame(turn, { sessionUpdate: 'tool_call', toolCallId, title: o.tool, rawInput: { file_path: abs, old_string: '', new_string: '', replace_all: false },
      _meta: xaiTool(o.tool, 'edit', 'Edit', false) });
    toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: `File not found: ${abs}` } }] });
    await say(turn, `I could not find ${o.file}.`);
    return { stopReason: 'end_turn' };
  }
  const firstLine = (before ?? '').split('\n')[0];
  const oldText = before ?? '';
  const newText = o.tool === 'write' ? o.content : oldText.replace(firstLine, `${firstLine} // edited`);
  const rawInput = o.tool === 'write'
    ? { file_path: abs, content: o.content }
    : { file_path: abs, old_string: firstLine, new_string: `${firstLine} // edited`, replace_all: false };
  const label = o.tool === 'write' ? 'Write' : 'Edit';
  const toolKind = o.tool === 'write' ? 'write' : 'edit';
  toolFrame(turn, { sessionUpdate: 'tool_call', toolCallId, title: o.tool, rawInput, _meta: xaiTool(o.tool, toolKind, label, false) });
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, kind: 'edit', title: `${label} \`${abs}\``,
    content: [{ type: 'diff', path: abs, oldText, newText }], locations: [{ path: abs }], rawInput: { variant: label, ...rawInput },
    _meta: xaiTool(o.tool, toolKind, label, false, { path: abs }) });
  const answer = await permission(turn, {
    toolCallId, kind: 'edit', title: `${label} \`${abs}\``, rawInput: { variant: label, ...rawInput }, toolName: o.tool, toolKind,
    toolInput: { path: abs }, options: EDIT_OPTIONS, grant: 'edits', requestingSessionId: o.requestingSessionId,
    resolvedElsewhereMs: o.resolvedElsewhereMs,
  });
  if (answer.kind !== 'allow_once' && answer.kind !== 'allow_always') {
    toolNotRun(turn, toolCallId, o.tool, answer.kind === 'reject_once' || answer.kind === 'reject_always' ? 'rejected' : 'cancelled');
    return endedByAnswer(answer, o.tool);
  }
  writeFile(abs, newText);
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
    content: [{ type: 'diff', path: abs, oldText, newText, _meta: { details: [] } }],
    rawOutput: { type: 'SearchReplace', EditsApplied: { path: abs, edits: 1 } } });
  if (!(await say(turn, o.tool === 'write' ? `Wrote ${o.file}.` : `Edited ${o.file}.`))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  return { stopReason: 'end_turn' };
}

async function bashTool(turn) {
  const toolCallId = `call-${hex(8)}-0`;
  const shell = await shellCall(turn, toolCallId);
  if (!allowed(shell)) {
    toolNotRun(turn, toolCallId, 'run_terminal_command', refusal(shell));
    return endedByAnswer(shell, 'run_terminal_command');
  }
  if (!(await runShell(turn, toolCallId))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  if (!(await say(turn, 'The command printed hi.'))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  return { stopReason: 'end_turn' };
}

const SHELL = { command: 'printf hi', description: 'Print hi' };
const allowed = (answer) => answer.kind === 'allow_once' || answer.kind === 'allow_always';
const refusal = (answer) => (answer.kind === 'reject_once' || answer.kind === 'reject_always' ? 'rejected' : 'cancelled');

/** A run_terminal_command call's first two frames and its permission request; resolves to the answer. */
async function shellCall(turn, toolCallId) {
  const { command, description } = SHELL;
  toolFrame(turn, { sessionUpdate: 'tool_call', toolCallId, title: 'run_terminal_command', rawInput: { command, block_until_ms: 30000, description },
    _meta: xaiTool('run_terminal_command', 'execute', 'Shell', false) });
  const rawInput = { variant: 'Bash', command, description, is_background: false };
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, kind: 'execute', title: `Execute \`${command}\``,
    content: [{ type: 'content', content: { type: 'text', text: description } }], locations: [], rawInput,
    _meta: xaiTool('run_terminal_command', 'execute', 'Shell', false, { command, description }) });
  return permission(turn, { toolCallId, kind: 'execute', title: `Execute \`${command}\``, rawInput, toolName: 'run_terminal_command',
    toolKind: 'execute', toolInput: { command }, options: BASH_OPTIONS, grant: 'bash' });
}

/** An allowed shell call runs: in_progress, then completed with its output (it never runs anything); false once cancelled. */
async function runShell(turn, toolCallId) {
  const { command, description } = SHELL;
  toolProgress(turn, { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
  if (!(await turn.wait(DELAY_MS))) return false;
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }],
    rawOutput: { type: 'Bash', output: 'hi', output_for_prompt: 'exit: 0\n', exit_code: 0, command, truncated: false, signal: null, timed_out: false,
      description, current_dir: turn.s.cwd, output_file: path.join(turn.s.dir, 'terminal', `${toolCallId}.log`), total_bytes: 2 } });
  return true;
}

async function fetchTool(turn) {
  const toolCallId = `call-${hex(8)}-0`;
  const fetch = await fetchCall(turn, toolCallId);
  if (!allowed(fetch)) {
    toolNotRun(turn, toolCallId, 'web_fetch', refusal(fetch));
    return endedByAnswer(fetch, 'web_fetch');
  }
  fetched(turn, toolCallId);
  if (!(await say(turn, 'The page says Example Domain.'))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  return { stopReason: 'end_turn' };
}

const FETCH_URL = 'https://example.com';

/** A web_fetch call's first two frames (its first update has no `input` in `x.ai/tool`, as captured) and its permission request. */
async function fetchCall(turn, toolCallId) {
  const url = FETCH_URL;
  toolFrame(turn, { sessionUpdate: 'tool_call', toolCallId, title: 'web_fetch', rawInput: { url }, _meta: xaiTool('web_fetch', 'web_fetch', 'Fetch', true) });
  const rawInput = { variant: 'WebFetch', url };
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, kind: 'fetch', title: `Fetch: ${url}`, content: [], locations: [], rawInput,
    _meta: xaiTool('web_fetch', 'web_fetch', 'Fetch', true) });
  return permission(turn, { toolCallId, kind: 'fetch', title: `Fetch: ${url}`, rawInput, toolName: 'web_fetch', toolKind: 'web_fetch',
    toolInput: { url }, options: FETCH_OPTIONS, grant: 'fetch' });
}

function fetched(turn, toolCallId) {
  toolFrame(turn, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Example Domain' } }] });
}

/**
 * Two calls from one model response (TF 10.12 "Parallel calls"): a shell command, then a web fetch, each asked for in turn. The fetch is
 * settled first (refused, or fetched), then the allowed shell command runs to the end, so the shell call, asked first, finishes last: a
 * replay sends the fetch first. Their ids share the response's prefix (`call-<x>-0`, `call-<x>-1`), as grok's do. A refused shell call ends
 * the turn at once; a refused fetch ends it once the shell call is done, as captured.
 */
async function parallelTools(turn) {
  const prefix = `call-${hex(8)}`;
  const shellId = `${prefix}-0`;
  const fetchId = `${prefix}-1`;
  const shell = await shellCall(turn, shellId);
  if (!allowed(shell)) {
    toolNotRun(turn, shellId, 'run_terminal_command', refusal(shell));
    return endedByAnswer(shell, 'run_terminal_command');
  }
  const fetch = await fetchCall(turn, fetchId);
  if (allowed(fetch)) fetched(turn, fetchId);
  else toolNotRun(turn, fetchId, 'web_fetch', refusal(fetch));
  if (!(await runShell(turn, shellId))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  if (!allowed(fetch)) return endedByAnswer(fetch, 'web_fetch');
  if (!(await say(turn, 'The command printed hi, and the page says Example Domain.'))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
  return { stopReason: 'end_turn' };
}

function limitSignals(turn) {
  emitUpdate('_x.ai/session_notification', turn.s.sid, {
    sessionUpdate: 'retry_state', state: 'Retrying', attempt: 1, max_retries: 8, reason: 'rate limited', error_type: 'rate_limit', is_rate_limited: true,
  });
}

/** A turn grok starts by itself after `turn` (a background task's result, TF 10.9): a message and its turn_completed, no prompt. */
function selfStartedTurn(turn) {
  const own = new Turn(turn.s);
  chunk(own, 'agent_message_chunk', 'The background build finished: all green.');
  own.flush();
  const completed = { sessionUpdate: 'turn_completed', prompt_id: own.promptId, stop_reason: 'end_turn', usage: usageOf(turn.s.model), elapsed_ms: 5 };
  emitUpdate('_x.ai/session_notification', turn.s.sid, completed, frameMeta());
  persist(turn.s, '_x.ai/session/update', completed, frameMeta());
}

const SCENARIOS = {
  async ok(turn, texts) {
    if (!(await say(turn, `Echo: ${texts.join('\n\n')}`))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    return { stopReason: 'end_turn' };
  },
  async long(turn, texts) {
    const text = `A longer answer to: ${texts.join(' ')}. It arrives in eight chunks, one after another, as a stream would.`;
    if (!(await say(turn, text, 8, Math.max(DELAY_MS, 20)))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    return { stopReason: 'end_turn' };
  },
  async think(turn, texts) {
    if (!(await say(turn, 'Thinking about the request. ', 2, DELAY_MS, 'agent_thought_chunk'))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    return SCENARIOS.ok(turn, texts);
  },
  write: (turn) => fileTool(turn, { tool: 'write', file: env.FAKE_GROK_WRITE_FILE || 'probe.txt', content: 'hi' }),
  edit: (turn) => fileTool(turn, { tool: 'search_replace', file: env.FAKE_GROK_EDIT_FILE || 'src/app.ts' }),
  bash: (turn) => bashTool(turn),
  cancelled_outcome: (turn) => fetchTool(turn),
  parallel: (turn) => parallelTools(turn),
  subagent_ask: (turn) => fileTool(turn, { tool: 'write', file: env.FAKE_GROK_WRITE_FILE || 'probe.txt', content: 'hi', requestingSessionId: uuidv7() }),
  resolved_elsewhere: (turn) => fileTool(turn, { tool: 'write', file: env.FAKE_GROK_WRITE_FILE || 'probe.txt', content: 'hi', resolvedElsewhereMs: 30 }),
  async slow(turn) {
    const every = intEnv('FAKE_GROK_SLOW_MS', 150);
    for (let i = 0; i < 400; i++) {
      if (turn.cancelled) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
      chunk(turn, 'agent_message_chunk', `word${i} `);
      if (!(await turn.wait(every))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    }
    return { stopReason: 'end_turn' };
  },
  async limit(turn) {
    limitSignals(turn);
    await say(turn, LIMIT_TEXT);
    return { stopReason: 'end_turn', errorKind: 'rate_limited', errorText: LIMIT_TEXT };
  },
  async overload(turn) {
    limitSignals(turn);
    await say(turn, OVERLOAD_TEXT);
    return { stopReason: 'end_turn', errorKind: 'rate_limited', errorText: OVERLOAD_TEXT };
  },
  async retried(turn, texts) {
    limitSignals(turn);
    return SCENARIOS.ok(turn, texts);
  },
  async retry_exhausted(turn) {
    limitSignals(turn);
    emitUpdate('_x.ai/session_notification', turn.s.sid, { sessionUpdate: 'retry_state', state: 'Exhausted' });
    throw new RpcError(-32603, 'Internal error', 'upstream request failed after 8 attempts');
  },
  async turn_error(turn) {
    // A turn that fails for no limit's or sign-in's reason: no retry_state, no limit text, no errorKind.
    if (!(await say(turn, 'Running the tool.'))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    throw new RpcError(-32603, 'Internal error', 'tool executor panicked');
  },
  async limit_kind(turn) {
    await say(turn, 'The request did not complete.');
    return { stopReason: 'end_turn', errorKind: 'rate_limited' };
  },
  async error_kind(turn) {
    // An ordinary end_turn whose prompt_complete names a non-limit failure (TF 10.5's kinds; FAKE_GROK_ERROR_KIND, default empty_response).
    await say(turn, 'Partial');
    return { stopReason: 'end_turn', errorKind: env.FAKE_GROK_ERROR_KIND || 'empty_response' };
  },
  async parrot(turn, texts) {
    if (!(await say(turn, texts.join('\n\n')))) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    return { stopReason: 'end_turn' };
  },
  async auth_lost() {
    throw new RpcError(-32000, 'Authentication required');
  },
  async crash(turn) {
    chunk(turn, 'agent_message_chunk', 'Starting');
    await sleep(20);
    err('fake-grok: crashed mid-turn\n');
    finish(1);
    return new Promise(() => {});
  },
  async title(turn, texts) {
    const title = `Title: ${texts.join(' ').slice(0, 40)}`;
    turn.s.title = title;
    emitUpdate('session/update', turn.s.sid, { sessionUpdate: 'session_info_update', title }, frameMeta(turn));
    emitUpdate('_x.ai/session_notification', turn.s.sid, { sessionUpdate: 'session_summary_generated', session_summary: title });
    writeSummary(turn.s, { generated_title: title, session_summary: title });
    return SCENARIOS.ok(turn, texts);
  },
  async fs_request(turn) {
    const ask = askClient('fs/read_text_file', { sessionId: turn.s.sid, path: path.join(turn.s.cwd, 'README.md') });
    const answer = await turn.race(ask.promise);
    if (answer === CANCELLED) return { stopReason: 'cancelled', category: 'MidTurnAbort' };
    if (answer?.error?.code !== -32601) ruleBreak(`fs/read_text_file answered ${JSON.stringify(answer)}: MuxCode declares fs off and answers -32601`);
    await say(turn, 'fs/read_text_file was refused (-32601), as expected.');
    return { stopReason: 'end_turn' };
  },
  yolo_flip: (turn, texts) => SCENARIOS.ok(turn, texts),
  resume_unsupported: (turn, texts) => SCENARIOS.ok(turn, texts),
  no_access: (turn, texts) => SCENARIOS.ok(turn, texts),
  async unprompted(turn, texts) {
    const outcome = await SCENARIOS.ok(turn, texts);
    setTimeout(() => {
      if (sessions.get(turn.s.sid) === turn.s && !turn.s.turn) selfStartedTurn(turn);
    }, 40);
    return outcome;
  },
  async plan_mode(turn, texts) {
    emitUpdate('session/update', turn.s.sid, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }, frameMeta(turn));
    return SCENARIOS.ok(turn, texts);
  },
  async auto_mode(turn, texts) {
    // Never seen on 1.0.77 (only `plan` was, TF 10.7): a later grok moving the session to Auto-review by itself.
    emitUpdate('session/update', turn.s.sid, { sessionUpdate: 'current_mode_update', currentModeId: 'auto' }, frameMeta(turn));
    return SCENARIOS.ok(turn, texts);
  },
  async model_switch(turn, texts) {
    // Grok moved the session to another model and effort by itself (TF 10.5: config_option_update carries the whole list).
    turn.s.model = 'grok-4.6';
    turn.s.effort = 'low';
    emitUpdate('session/update', turn.s.sid, { sessionUpdate: 'config_option_update', configOptions: configOptions(turn.s) }, frameMeta(turn));
    return SCENARIOS.ok(turn, texts);
  },
  async login_refused(turn) {
    emitUpdate('_x.ai/session_notification', turn.s.sid, { sessionUpdate: 'login_refused', remedy: 'Run grok login to sign in again.' });
    throw new RpcError(-32000, 'Authentication required');
  },
  async background(turn, texts) {
    const bg = { sessionUpdate: 'background_tasks', tasks: [{ taskId: 'task-1', kind: 'shell', status: 'running', description: 'npm run dev' }] };
    emitUpdate('_x.ai/session_notification', turn.s.sid, bg, frameMeta(turn));
    persist(turn.s, '_x.ai/session/update', bg, frameMeta(turn));
    const outcome = await SCENARIOS.ok(turn, texts);
    // FAKE_GROK_BACKGROUND_MS: the shell ends that long after the answer, outside any turn (an empty background_tasks).
    const endsIn = intEnv('FAKE_GROK_BACKGROUND_MS', 0);
    if (endsIn > 0) {
      setTimeout(() => {
        if (sessions.get(turn.s.sid) !== turn.s) return;
        const done = { sessionUpdate: 'background_tasks', tasks: [] };
        emitUpdate('_x.ai/session_notification', turn.s.sid, done, frameMeta());
        persist(turn.s, '_x.ai/session/update', done, frameMeta());
      }, endsIn);
    }
    return outcome;
  },
};

function usageOf(model) {
  return {
    inputTokens: 14500, outputTokens: 30, totalTokens: 14530, cachedReadTokens: 13000, cacheCreationTokens: 0, reasoningTokens: 0,
    modelCalls: 1, apiDurationMs: 40, costUsdTicks: 638960000,
    modelUsage: { [`${model}-build`]: { inputTokens: 14500, outputTokens: 30, cachedReadTokens: 13000, costUsdTicks: 638960000 } },
    numTurns: 1,
  };
}

async function sessionPrompt(params) {
  const s = typeof params.sessionId === 'string' ? sessions.get(params.sessionId) : undefined;
  if (!s) throw new RpcError(-32002, 'Session not found');
  if (s.turn) throw new RpcError(-32603, 'Internal error', 'fake-grok: a prompt is already running for this session');
  if (!Array.isArray(params.prompt) || params.prompt.length === 0) throw new RpcError(-32602, 'Invalid params', 'prompt must be a non-empty array');
  const texts = [];
  for (const b of params.prompt) {
    if (b?.type === 'text' && typeof b.text === 'string') texts.push(b.text);
    else if (b?.type === 'resource' || b?.type === 'resource_link') texts.push(String(b.resource?.text ?? b.uri ?? ''));
    else if (b?.type === 'image' && typeof b.mimeType === 'string' && b.mimeType.startsWith('image/') && typeof b.data === 'string' && b.data.length > 0) {
      // Accepted and not echoed. grok 1.0.77 advertises promptCapabilities.image:true (false on 1.0.62) and takes inline image blocks.
    }
    else throw new RpcError(-32602, 'Invalid params', `unsupported prompt block ${JSON.stringify(b?.type)}`);
  }
  const turn = new Turn(s);
  s.turn = turn;
  try {
    return await runTurn(s, turn, texts);
  } finally {
    if (s.turn === turn) s.turn = undefined;
  }
}

async function runTurn(s, turn, texts) {
  const scenario = currentScenario();
  // One chunk per prompt block, its prompt's index in the update's own `_meta` beside the model (TF 10.12: persisted and replayed so).
  for (const text of texts) {
    persist(s, 'session/update', { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: { modelId: s.model, promptIndex: s.prompts } },
      { agentTimestampMs: Date.now(), eventId: uuid() });
  }
  s.prompts++;
  appendFile(path.join(path.dirname(s.dir), 'prompt_history.jsonl'),
    `${JSON.stringify({ timestamp: new Date().toISOString(), session_id: s.sid, prompt: texts.join('\n\n'), is_bash: false })}\n`);
  appendFile(path.join(s.dir, 'events.jsonl'),
    `${JSON.stringify({ ts: new Date().toISOString(), type: 'turn_started', session_id: s.sid, turn_number: s.prompts, model_id: s.model, yolo_mode: s.yolo })}\n`);
  sessionsChanged(s, 'working', scenario === 'yolo_flip' ? !s.yolo : s.yolo);
  notify('_x.ai/queue/changed', { sessionId: s.sid, queue: [{ text: texts.join('\n\n') }] });
  notify('_x.ai/queue/changed', { sessionId: s.sid, queue: [] });
  notify('_x.ai/models/update', { models: modelList() });
  notify('_x.ai/settings/update', settingsUpdate(scenario));
  notify('_x.ai/announcements/update', { announcements: [] });

  const run = SCENARIOS[scenario] ?? SCENARIOS.ok;
  let outcome;
  try {
    outcome = await run(turn, texts);
  } catch (e) {
    if (e instanceof RpcError) {
      turn.flush();
      notify('_x.ai/session/prompt_complete', { sessionId: s.sid, promptId: turn.promptId, stopReason: null, agentResult: null, errorKind: 'api' });
      sessionsChanged(s, 'idle', s.yolo);
    }
    throw e;
  }
  if (turn.cancelled && outcome.stopReason !== 'cancelled') outcome = { stopReason: 'cancelled', category: 'MidTurnAbort' };
  turn.flush();
  const usage = usageOf(s.model);
  if (outcome.stopReason !== 'cancelled') {
    emitUpdate('_x.ai/session_notification', s.sid, { sessionUpdate: 'response_completed', usage: {
      input_tokens: 1500, output_tokens: 30, cache_read_input_tokens: 13000, cache_creation_input_tokens: 0, reasoning_tokens: 0,
    }, signature: null });
  }
  const cancelMeta = outcome.category ? { cancellationCategory: outcome.category, ...(outcome.context ? { cancellationContext: outcome.context } : {}) } : undefined;
  const completed = { sessionUpdate: 'turn_completed', prompt_id: turn.promptId, stop_reason: outcome.stopReason, usage, elapsed_ms: Date.now() - turn.startMs };
  // Live as _x.ai/session_notification, persisted (and replayed) as _x.ai/session/update (TF 10.5).
  emitUpdate('_x.ai/session_notification', s.sid, completed, { ...frameMeta(), ...(cancelMeta ?? {}) });
  persist(s, '_x.ai/session/update', completed, { ...frameMeta(), ...(cancelMeta ?? {}) });
  notify('_x.ai/session/prompt_complete', {
    sessionId: s.sid, promptId: turn.promptId, stopReason: outcome.stopReason, agentResult: null,
    cancellationCategory: outcome.category ?? null, cancellationContext: outcome.context ?? null, ...(outcome.errorKind ? { errorKind: outcome.errorKind } : {}),
  });
  sessionsChanged(s, 'idle', s.yolo);
  writeSummary(s, { num_messages: s.prompts * 2, num_chat_messages: s.prompts * 2 });
  if (outcome.errorText && env.FAKE_GROK_LIMIT_AS === 'error') throw new RpcError(-32603, outcome.errorText);
  return {
    stopReason: outcome.stopReason,
    _meta: {
      sessionId: s.sid, requestId: uuid(), promptId: turn.promptId, totalTokens: 14540, modelId: `${s.model}-build`, inputTokens: 14500,
      outputTokens: 30, cachedReadTokens: 13000, reasoningTokens: 0, usage, ...(cancelMeta ?? {}),
    },
  };
}

function setConfigOption(params) {
  const s = sessions.get(params.sessionId);
  if (!s) throw new RpcError(-32002, 'Session not found');
  if (typeof params.value !== 'string') {
    throw new RpcError(-32602, 'Invalid params', 'data did not match any variant of untagged enum SessionConfigOptionValue');
  }
  if (params.configId === 'model') {
    if (!modelList().some((m) => m.modelId === params.value)) throw new RpcError(-32602, 'Invalid params', `unknown model ${params.value}`);
    s.model = params.value;
    writeFile(homeFile('.fake-model'), `${s.model}\n`);      // the pick persists across processes (TF 10.5)
  } else if (params.configId === 'reasoning_effort') {
    if (!EFFORTS.includes(params.value)) throw new RpcError(-32602, 'Invalid params', `unknown reasoning effort ${params.value}`);
    s.effort = params.value;
    writeFile(homeFile('.fake-effort'), `${s.effort}\n`);
  } else {
    throw new RpcError(-32602, 'Invalid params', `unknown config option ${JSON.stringify(params.configId)}`);
  }
  return new Reply({ configOptions: configOptions(s) }, () => {
    emitUpdate('session/update', s.sid, { sessionUpdate: 'config_option_update', configOptions: configOptions(s) }, frameMeta());
    emitUpdate('_x.ai/session_notification', s.sid, { sessionUpdate: 'model_changed', model_id: s.model, reasoning_effort: s.effort }, frameMeta());
  });
}

async function dispatch(method, params) {
  switch (method) {
    case 'initialize': return initializeMethod(params);
    case '_x.ai/auth/check_subscription': return checkSubscription();
    case '_x.ai/auth/info': return authInfo();
    case '_x.ai/billing': return billing();
    case 'session/new': return sessionNew(params);
    case 'session/resume': return sessionResume(params);
    case 'session/load': return sessionLoad(params);
    case 'session/prompt': return sessionPrompt(params);
    case 'session/set_config_option': return setConfigOption(params);
    case 'session/set_model': {
      const r = setConfigOption({ sessionId: params.sessionId, configId: 'model', value: params.modelId });
      return new Reply({ _meta: { model: { Ok: params.modelId } } }, r.after);
    }
    case 'session/set_mode': {
      const s = sessions.get(params.sessionId);
      if (!s) throw new RpcError(-32002, 'Session not found');
      if (params.modeId === 'plan') emitUpdate('session/update', s.sid, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }, frameMeta());
      return {};
    }
    case 'session/close': {
      const s = sessions.get(params.sessionId);
      if (!s) throw new RpcError(-32002, 'Session not found');
      s.turn?.cancel();
      sessions.delete(s.sid);
      notify('_x.ai/sessions/changed', { upserted: [], removed: [s.sid] });
      await sleep(intEnv('FAKE_GROK_CLOSE_MS', 30));
      return { _meta: { 'x.ai/closeOutcome': 'closed' } };
    }
    case 'session/list': {
      const { name } = cwdDirName(String(params.cwd ?? ''));
      const dir = path.join(homeFile('sessions'), name);
      let ids = [];
      try {
        ids = fs.readdirSync(dir).filter(isUuid);
      } catch {
        /* none */
      }
      return {
        sessions: ids.map((sid) => {
          const summary = readJson(path.join(dir, sid, 'summary.json')) ?? {};
          return { sessionId: sid, cwd: summary.info?.cwd ?? params.cwd, title: summary.generated_title ?? undefined, updatedAt: summary.updated_at, _meta: {} };
        }),
      };
    }
    default:
      throw new RpcError(-32601, 'Method not found');
  }
}

async function handleRequest(msg) {
  const { id, method } = msg;
  const params = isObject(msg.params) ? msg.params : {};
  try {
    if (!initialized && method !== 'initialize') ruleBreak(`${method} before initialize`);
    const r = await dispatch(method, params);
    if (r instanceof Reply) {
      send({ jsonrpc: '2.0', id, result: r.result });
      r.after?.();
      return;
    }
    send({ jsonrpc: '2.0', id, result: r });
  } catch (e) {
    if (e instanceof Broken) return;
    if (e instanceof RpcError) {
      send({ jsonrpc: '2.0', id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } });
      return;
    }
    err(`fake-grok: internal error in ${method}: ${e?.stack ?? e}\n`);
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error', data: String(e?.message ?? e) } });
  }
}

function onLine(raw) {
  if (broken) return;
  const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  if (env.FAKE_GROK_WIRE_LOG) {
    try {
      fs.appendFileSync(env.FAKE_GROK_WIRE_LOG, `${line}\n`);
    } catch {
      /* the test's own file */
    }
  }
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (!isObject(msg)) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }
  if (typeof msg.method !== 'string') {
    // A response to one of the agent's own requests: only a number id that is still pending (0 included).
    if (typeof msg.id === 'number' && agentPending.has(msg.id) && (hasOwn(msg, 'result') || hasOwn(msg, 'error'))) {
      const settle = agentPending.get(msg.id);
      agentPending.delete(msg.id);
      settle(msg);
    }
    return;
  }
  try {
    const rule = d11Rule(msg.method, msg.params);
    if (rule) ruleBreak(rule);
  } catch {
    return;
  }
  const isRequest = hasOwn(msg, 'id') && msg.id !== null && msg.id !== undefined;
  if (isRequest) {
    void handleRequest(msg);
    return;
  }
  if (msg.method === 'session/cancel') {
    const sid = isObject(msg.params) ? msg.params.sessionId : undefined;
    sessions.get(sid)?.turn?.cancel();
  }
}

/** EOF or SIGTERM with a permission pending: the call is persisted as failed, nothing more is written (TF 10.12). */
function failPendingPermission() {
  const p = waitingPermission;
  if (!p) return;
  waitingPermission = undefined;
  err(`${new Date().toISOString()} ERROR failed to request permission for tool \`${p.toolName}\`: "server shut down unexpectedly"\n`);
  persist(p.turn.s, 'session/update', {
    sessionUpdate: 'tool_call_update', toolCallId: p.toolCallId, status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: `Failed to request permission from user: failed to request permission for tool \`${p.toolName}\`` } }],
  }, frameMeta(p.turn, { totalTokens: p.turn.totalTokens }));
  silent = true;
}

function serve() {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      onLine(line);
    }
  });
  process.stdin.on('end', () => {
    if (buf) onLine(buf);
    buf = '';
    if (broken) return;
    failPendingPermission();
    // A turn still running stops writing too (EOF mid-stream is untested on 1.0.77, TF 10.12).
    for (const s of sessions.values()) if (s.turn) silent = true;
    setTimeout(() => finish(0), EOF_EXIT_MS);
  });
  process.on('SIGTERM', () => {
    if (env.FAKE_GROK_IGNORE_TERM === '1') return;
    failPendingPermission();
    silent = true;
    setTimeout(() => finish(143), EOF_EXIT_MS);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// main

function main() {
  logInvocation();
  realProfileGuard();
  const rule = envRule();
  if (rule) {
    try {
      ruleBreak(rule);
    } catch {
      return;
    }
  }
  if (env.FAKE_GROK_EXIT_ON_START) {
    err(`${env.FAKE_GROK_EXIT_MESSAGE || 'fake-grok: startup failure'}\n`);
    return finish(Number(env.FAKE_GROK_EXIT_ON_START) || 1);
  }
  if (ARGV.length === 1 && ARGV[0] === '--version') {
    process.stdout.write(`grok ${VERSION} (fake)\n`);
    return finish(0);
  }
  const [cmd, ...rest] = ARGV;
  if (cmd === 'version') return versionCmd(rest);
  if (cmd === 'login') return void loginCmd(rest);
  if (cmd === 'logout') return logoutCmd(rest);
  if (cmd === 'agent') return agentCmd(rest);
  if (cmd === undefined) return notEmulated('the TUI (grok with no arguments)');
  return notEmulated(`grok ${ARGV.join(' ')}`);
}

main();
