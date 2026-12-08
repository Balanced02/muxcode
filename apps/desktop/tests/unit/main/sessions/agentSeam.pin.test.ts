// The agent seam's completeness pin (grok design §2, D1-D2; docs/ARCHITECTURE.md §5.8 "The agent seam"). SessionManager runs Claude on
// `live.proc` and any other provider on `live.agent`, and asks which runs through two guards: `claudeAlive` (Claude's process only: the
// Claude-only control requests and launch flags) and `agentAlive` (either engine: the queue, phases, spawn guards, respawns, limits). A
// site with the wrong guard fails silently — a generic path that stalls for a driver, or a Claude-only request sent where no Claude runs —
// so this reads the source and holds every site to the tables below. A new site fails here until someone classifies it.
//
//   1. `procAlive` (the guard both replaced) is gone.
//   2. Every claudeAlive / agentAlive call sits in a method the table lists with that class, as many times as it says.
//   3. Every control request is a literal subtype, is sent through `live.proc` or a `proc` that is a ClaudeProcess (a parameter,
//      `live.proc`, or the process spawnProcess just spawned), never through a driver, and sits in a method of CLAUDE_REQUESTS under the
//      guard listed there — site by site, as rule 2's counts cannot tell continueOn's or clearContext's two sites apart. agentAlive is a
//      guard there only in a branch method, which splits on `live.agent` first; `caller` only in a helper of CALLER_GUARDED, whose every
//      call is held the same way.
//   4. Every `live.proc!` (a request, a respond, a `const proc = live.proc!`) is held the same way: the assertion is a TypeError the day
//      it runs for a session whose engine is a driver.
//   5. `live.proc` is set only in spawnProcess and cleared only in onExit; `live.agent` only in spawnGrok, spawnCopilot and spawnCodex (set, and
//      cleared when its start fails) and processGone (cleared), and every branch method names `live.agent`.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SOURCE = path.join(__dirname, '../../../../src/main/sessions/SessionManager.ts');

/** claudeAlive: the Claude process only. A Grok session refuses first or skips (the setters, background work, Chrome, rename_session). */
const CLAUDE_ALIVE: Readonly<Record<string, number>> = {
  agentAlive: 1,             // the helper itself: Claude's process, or the driver
  rename: 1,                 // rename_session
  canSendNow: 1,             // SEND_NOW_CAPABILITY is a Claude system/init capability
  stopBackgroundAgents: 1,   // stop_task
  setComputer: 1,
  setChrome: 1,
  checkChrome: 1,            // mcp_call
  selectChromeBrowser: 1,    // mcp_call
  continueOn: 1,             // rename_session after the switch
  clearContext: 1,           // rename_session after the clear
  backgroundTasks: 1,        // the CLI's background registry
  stopBackgroundTask: 1,     // stop_task
  taskOutput: 1,             // get_task_output
  refreshContextWindow: 1,   // get_context_usage
};

/** agentAlive: either engine. Nothing here talks to the process, so none of it may stall for a driver. */
const AGENT_ALIVE: Readonly<Record<string, number>> = {
  slashCommands: 1,
  hasRunningBackground: 1,
  requestRespawn: 1,
  maybeRunPendingRespawn: 1,
  continueOn: 1,             // the failure path's phase restore: the source still runs, whichever engine it is
  clearContext: 1,           // the same
  summaries: 1,
  backgroundLimitOf: 1,
  noteLimitHandoff: 1,
  permissionPending: 1,
  isIdle: 1,
  loadHistory: 1,
  ensureProcess: 1,
  emitBackground: 2,
  spawnProcess: 2,           // never replace any engine (§0 rule 6)
  spawnGrok: 2,              // the same, for the Grok engine
  spawnCopilot: 2,           // the same, for the Copilot engine
  spawnCodex: 2,             // the same, for the Codex engine
  flushQueue: 1,
  beginCliTurn: 1,
  checkLimit: 2,
  runScheduledResume: 1,
  usageChanged: 1,           // an early reset ends a limit: the phase it leaves to, as checkLimit (either engine; it ends Claude limits only)
};

/**
 * agentAlive plus a provider branch: the method splits on `live.agent` before it talks to the engine (§5.8 Grok sessions). Rules 3 and 4
 * put a method here once it reaches Claude's process under an agentAlive guard.
 */
const AGENT_ALIVE_BRANCH: Readonly<Record<string, number>> = {
  send: 1,                   // an older CLI's send now: `interrupt`
  interrupt: 1,
  setModel: 2,
  listModels: 1,
  respawnNeeded: 1,          // a driver restarts for its launch mode only (yoloMode), never for Chrome, the browser or the computer
  applySettingsChanged: 1,   // leaveBypassLive's set_permission_mode: a driver leaves yoloMode by the respawn alone (grok design §7.3)
  setPermissionMode: 2,      // setModeLive's set_permission_mode
  respondPermission: 1,      // a driver answers its own card (agent/types.ts answer)
  contextTokens: 1,
};

/**
 * Every Claude control request SessionManager sends, by method, in source order, as `<subtype>: <guard>`. The guard is the nearest one
 * over the site in its method that implies claudeAlive or agentAlive (an `if`, `&&` or `?:` it sits under, or an early return, throw or
 * continue before it); with none, `proc` when the compiler checked the process (a ClaudeProcess parameter, the process just spawned, or
 * `const proc = live.proc` narrowed before use), else `caller` (CALLER_GUARDED).
 */
const CLAUDE_REQUESTS: Readonly<Record<string, readonly string[]>> = {
  rename: ['rename_session: claudeAlive'],
  send: ['interrupt: agentAlive'],
  interrupt: ['interrupt: agentAlive'],
  stopBackgroundAgents: ['stop_task: claudeAlive'],
  setModel: ['set_model: agentAlive'],
  listModels: ['list_models: agentAlive'],
  checkChrome: ['mcp_call: claudeAlive'],
  selectChromeBrowser: ['mcp_call: claudeAlive'],
  setModeLive: ['set_permission_mode: caller'],
  leaveBypassLive: ['set_permission_mode: caller'],
  continueOn: ['rename_session: claudeAlive'],      // not its failure path's agentAlive (rule 2 counts one of each)
  clearContext: ['rename_session: claudeAlive'],    // the same
  stopBackgroundTask: ['stop_task: claudeAlive'],
  readTaskOutput: ['get_task_output: proc'],
  spawnProcess: ['initialize: proc'],
  syncEffort: ['apply_flag_settings: proc', 'apply_flag_settings: proc'],
  syncUltracode: ['apply_flag_settings: proc'],
  getSettings: ['get_settings: proc'],
  stopProcess: ['interrupt: proc'],
  contextTokens: ['get_context_usage: agentAlive'],
  refreshContextWindow: ['get_context_usage: claudeAlive'],
};

/** A helper that reaches `live.proc!` with no guard of its own, and the methods that call it: each call is held to rule 3 instead. */
const CALLER_GUARDED: Readonly<Record<string, readonly string[]>> = {
  setModeLive: ['setPermissionMode'],
  leaveBypassLive: ['applySettingsChanged'],
};

/** Where `live.proc` / `live.agent` may be assigned (or deleted). */
const PROC_ASSIGNED_IN: Readonly<Record<string, number>> = { spawnProcess: 1, onExit: 1 };
const AGENT_ASSIGNED_IN: Readonly<Record<string, number>> = { spawnGrok: 2, spawnCopilot: 2, spawnCodex: 2, processGone: 1 };

const file = ts.createSourceFile(SOURCE, fs.readFileSync(SOURCE, 'utf8'), ts.ScriptTarget.Latest, true);
const text = (n: ts.Node) => n.getText(file);
const line = (n: ts.Node) => file.getLineAndCharacterOfPosition(n.getStart()).line + 1;

/** The SessionManager member a node sits in (a method, an arrow-function property, the constructor); undefined outside the class. */
function memberOf(n: ts.Node): ts.ClassElement | undefined {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isClassElement(p) && ts.isClassDeclaration(p.parent) && p.parent.name?.text === 'SessionManager') return p;
  }
  return undefined;
}
const memberName = (m: ts.ClassElement | undefined) => (!m ? '<outside SessionManager>' : ts.isConstructorDeclaration(m) ? 'constructor' : m.name ? text(m.name) : '<anonymous>');

function walk(visit: (n: ts.Node) => void): void {
  const go = (n: ts.Node) => {
    visit(n);
    ts.forEachChild(n, go);
  };
  go(file);
}

/** `this.<name>(…)` call nodes. */
function thisCallSites(name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  walk((n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      && n.expression.name.text === name) out.push(n);
  });
  return out;
}

/** `this.<name>(…)` calls, counted per member. */
function thisCalls(name: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of thisCallSites(name)) {
    const m = memberName(memberOf(n));
    out[m] = (out[m] ?? 0) + 1;
  }
  return out;
}

type Guard = 'claudeAlive' | 'agentAlive';
const isGuardCall = (e: ts.Expression): e is ts.CallExpression & { expression: ts.PropertyAccessExpression } => ts.isCallExpression(e)
  && ts.isPropertyAccessExpression(e.expression) && e.expression.expression.kind === ts.SyntaxKind.ThisKeyword
  && (e.expression.name.text === 'claudeAlive' || e.expression.name.text === 'agentAlive');
const isOp = (e: ts.Node, op: ts.SyntaxKind): e is ts.BinaryExpression => ts.isBinaryExpression(e) && e.operatorToken.kind === op;

/** The guards an expression implies when it is true (`when`) or false: `a && this.claudeAlive(l)` true, `!l || !this.agentAlive(l)` false. */
function implied(e: ts.Expression, when: boolean): Guard[] {
  if (ts.isParenthesizedExpression(e)) return implied(e.expression, when);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return implied(e.operand, !when);
  if (isOp(e, when ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken)) return [...implied(e.left, when), ...implied(e.right, when)];
  return when && isGuardCall(e) ? [e.expression.name.text as Guard] : [];
}

/** A statement that leaves what follows it: return, throw, continue, or a block that ends in one. */
const exits = (s: ts.Statement): boolean => ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isContinueStatement(s)
  || (ts.isBlock(s) && s.statements.length > 0 && exits(s.statements[s.statements.length - 1]));

/**
 * The guard over a node in its member: the nearest `if`, `&&`, `||` or `?:` it sits under, or early exit before it in an enclosing block,
 * whose condition implies claudeAlive or agentAlive (claudeAlive when both: it implies the other). Undefined when nothing does.
 */
function guardOver(n: ts.Node): Guard | undefined {
  const member = memberOf(n);
  const pick = (gs: Guard[]): Guard | undefined => (gs.includes('claudeAlive') ? 'claudeAlive' : gs[0]);
  for (let c: ts.Node = n; c.parent && c !== member; c = c.parent) {
    const p = c.parent;
    let g: Guard | undefined;
    if (ts.isIfStatement(p) && c !== p.expression) g = pick(implied(p.expression, c === p.thenStatement));
    else if (ts.isConditionalExpression(p) && c !== p.condition) g = pick(implied(p.condition, c === p.whenTrue));
    else if (isOp(p, ts.SyntaxKind.AmpersandAmpersandToken) && c === p.right) g = pick(implied(p.left, true));
    else if (isOp(p, ts.SyntaxKind.BarBarToken) && c === p.right) g = pick(implied(p.left, false));
    else if (ts.isBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p)) {
      for (let i = p.statements.indexOf(c as ts.Statement) - 1; i >= 0 && !g; i--) {
        const s = p.statements[i];
        if (ts.isIfStatement(s) && !s.elseStatement && exits(s.thenStatement)) g = pick(implied(s.expression, false));
      }
    }
    if (g) return g;
  }
  return undefined;
}

/** Whether a site that reaches Claude's process may sit under `guard` in `member` (rules 3 and 4). */
function allowed(member: string, guard: string): boolean {
  return guard === 'claudeAlive' || guard === 'proc' || (guard === 'agentAlive' && member in AGENT_ALIVE_BRANCH)
    || (guard === 'caller' && member in CALLER_GUARDED);
}

interface RequestSite { member: string; line: number; receiver: string; subtype?: string; via?: 'asserted' | 'checked'; guard: string }

/**
 * How `proc` in this member reaches a ClaudeProcess: `asserted` from `const proc = live.proc!`; `checked` by the compiler from a
 * parameter or `const proc: ClaudeProcess`, or from `const proc = live.proc` (narrowed before any use).
 */
function procDeclaration(member: ts.ClassElement | undefined): 'asserted' | 'checked' | undefined {
  if (!member) return undefined;
  let found: 'asserted' | 'checked' | undefined;
  const go = (n: ts.Node) => {
    if ((ts.isParameter(n) || ts.isVariableDeclaration(n)) && ts.isIdentifier(n.name) && n.name.text === 'proc') {
      const init = ts.isVariableDeclaration(n) && n.initializer ? text(n.initializer) : undefined;
      if (init === 'live.proc!') found = 'asserted';
      else if (init === 'live.proc' || (n.type && text(n.type) === 'ClaudeProcess')) found ??= 'checked';
    }
    ts.forEachChild(n, go);
  };
  go(member);
  return found;
}

function requestSites(): RequestSite[] {
  const out: RequestSite[] = [];
  walk((n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || n.expression.name.text !== 'request') return;
    const member = memberOf(n);
    const receiver = text(n.expression.expression);
    const first = n.arguments[0];
    const via = receiver === 'live.proc!' ? 'asserted' : receiver === 'live.proc' ? 'checked' : receiver === 'proc' ? procDeclaration(member) : undefined;
    out.push({
      member: memberName(member), line: line(n), receiver, subtype: first && ts.isStringLiteral(first) ? first.text : undefined, via,
      guard: guardOver(n) ?? (via === 'checked' ? 'proc' : 'caller'),
    });
  });
  return out;
}

/** The source text of the SessionManager member named so. */
function memberText(name: string): string {
  let out = '';
  walk((n) => {
    if (ts.isClassElement(n) && ts.isClassDeclaration(n.parent) && n.parent.name?.text === 'SessionManager' && memberName(n) === name) out += text(n);
  });
  return out;
}

/** Assignments (`=`, `??=`, `||=`, `&&=`) to and deletes of `<x>.<prop>`, counted per member. */
function assignments(prop: string): Record<string, number> {
  const ops = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken]);
  const out: Record<string, number> = {};
  const target = (e: ts.Expression) => ts.isPropertyAccessExpression(e) && e.name.text === prop;
  walk((n) => {
    const hit = (ts.isBinaryExpression(n) && ops.has(n.operatorToken.kind) && target(n.left)) || (ts.isDeleteExpression(n) && target(n.expression));
    if (!hit) return;
    const m = memberName(memberOf(n));
    out[m] = (out[m] ?? 0) + 1;
  });
  return out;
}

const sum = (r: Readonly<Record<string, number>>) => Object.values(r).reduce((a, b) => a + b, 0);
const merged = (...rs: Readonly<Record<string, number>>[]) => {
  const out: Record<string, number> = {};
  for (const r of rs) for (const [k, v] of Object.entries(r)) out[k] = (out[k] ?? 0) + v;
  return out;
};

describe('SessionManager agent seam (grok design §2)', () => {
  it('has no procAlive left: every site chose claudeAlive or agentAlive', () => {
    const left: number[] = [];
    walk((n) => { if (ts.isIdentifier(n) && n.text === 'procAlive') left.push(line(n)); });
    expect(left, 'SessionManager.ts lines still naming procAlive').toEqual([]);
  });

  it('claudeAlive reads Claude\'s process only, and agentAlive either engine', () => {
    const body = (name: string) => {
      let out = '';
      walk((n) => { if (ts.isMethodDeclaration(n) && text(n.name) === name && n.body) out = text(n.body).replace(/\s+/g, ' '); });
      return out;
    };
    expect(body('claudeAlive')).toBe('{ return !!live.proc && !live.proc.exited; }');
    expect(body('agentAlive')).toBe('{ return this.claudeAlive(live) || (!!live.agent && !live.agent.exited); }');
  });

  it('every claudeAlive call sits in a method classified claudeAlive', () => {
    expect(thisCalls('claudeAlive')).toEqual(CLAUDE_ALIVE);
  });

  it('every agentAlive call sits in a method classified agentAlive (with or without a provider branch)', () => {
    expect(thisCalls('agentAlive')).toEqual(merged(AGENT_ALIVE, AGENT_ALIVE_BRANCH));
    // The 48 sites the grok design classified (§2), less the helper's own call, and spawnGrok's, spawnCopilot's and spawnCodex's two each, and the two of setBrowserProfile (removed with the agent browser): none added or lost without a row here.
    expect(sum(CLAUDE_ALIVE) - 1 + sum(AGENT_ALIVE) + sum(AGENT_ALIVE_BRANCH)).toBe(53);
  });

  it('every control request is a Claude one: a literal subtype, sent through live.proc or a ClaudeProcess, under its listed guard', () => {
    const sites = requestSites();
    for (const s of sites) {
      const where = `SessionManager.ts:${s.line} (${s.member})`;
      expect(s.subtype, `${where}: a request names its subtype as a literal`).toMatch(/^[a-z_]+$/);
      expect(s.via, `${where}: sent through ${s.receiver}, not live.proc or a ClaudeProcess`).toBeDefined();
      expect(allowed(s.member, s.guard), `${where}: ${s.subtype} under ${s.guard}, in a method that is not a branch or a listed helper`).toBe(true);
    }
    const byMethod: Record<string, string[]> = {};
    for (const s of sites) (byMethod[s.member] ??= []).push(`${s.subtype ?? '?'}: ${s.guard}`);
    expect(byMethod).toEqual(CLAUDE_REQUESTS);
    expect(sites).toHaveLength(22);
  });

  it('every live.proc! sits under claudeAlive, under agentAlive in a branch method, or in a helper whose every call does', () => {
    const wrong: string[] = [];
    walk((n) => {
      if (!ts.isNonNullExpression(n) || text(n.expression) !== 'live.proc') return;
      const member = memberName(memberOf(n));
      const guard = guardOver(n) ?? 'caller';
      if (!allowed(member, guard)) wrong.push(`SessionManager.ts:${line(n)} (${member}) under ${guard}`);
    });
    expect(wrong, 'live.proc! with no guard that keeps a driver out').toEqual([]);
    for (const [helper, callers] of Object.entries(CALLER_GUARDED)) {
      const calls = thisCallSites(helper);
      expect([...new Set(calls.map((c) => memberName(memberOf(c))))].sort(), `the methods that call ${helper}`).toEqual([...callers].sort());
      for (const c of calls) {
        const member = memberName(memberOf(c));
        const guard = guardOver(c) ?? 'none';
        expect(guard === 'claudeAlive' || (guard === 'agentAlive' && member in AGENT_ALIVE_BRANCH),
          `SessionManager.ts:${line(c)} (${member}): ${helper} under ${guard}`).toBe(true);
      }
    }
  });

  it('live.proc is set only by spawnProcess and cleared only by onExit; live.agent only by spawnGrok, spawnCopilot, spawnCodex and processGone', () => {
    expect(assignments('proc')).toEqual(PROC_ASSIGNED_IN);
    expect(assignments('agent')).toEqual(AGENT_ASSIGNED_IN);
    // The Grok spawn sets live.agent, so a branch method has to split on it before it talks to Claude's process.
    expect(Object.keys(AGENT_ALIVE_BRANCH).filter((m) => !memberText(m).includes('live.agent')), 'branch methods with no live.agent split').toEqual([]);
  });
});
