// The approvals half's pure parts: the decision shapes, the dangerous-call classification, the card's wording and the inbox.
//
// The decision tests are written against the Mac's own validators (`matchingPermissionSuggestions`,
// `matchingExitPlanModeSuggestions`, `sanitizeAnswers`) rather than against literals, because what matters is not the shape this
// build happens to send — it is that the Mac would accept it.

import { describe, expect, it } from 'vitest';

import { ASK_USER_QUESTION, MAX_ANSWER_CHARS } from '@shared/askUserQuestion';
import { BROWSER_TOOL_PREFIX } from '@shared/browser';
import { CHROME_TOOL_PREFIX } from '@shared/chrome';
import type { PermissionRequest } from '@shared/models';
import { matchingExitPlanModeSuggestions, matchingPermissionSuggestions } from '@shared/permissions';

import { DANGER_NOTE, dangerOf, gatePrompt } from '@mobile/approvals/danger';
import {
  allowDecision,
  alwaysAllow,
  alwaysAllowDecision,
  alwaysAllowUpdates,
  answersDecision,
  approvalKind,
  carriesRules,
  denyDecision,
  isSensitive,
  keepPlanningDecision,
  planDecision,
  skipDecision,
  DENY_MESSAGE,
  KEEP_PLANNING_MESSAGE,
} from '@mobile/approvals/decisions';
import { approvalInbox, inboxLine, waitedLabel } from '@mobile/approvals/inbox';
import { latestPlanText, requestTarget, requestTitle, requestVerb } from '@mobile/approvals/present';

import { CLAUDE_WORK, HARBOR, TEMPO, assistant, conversation, live, summary, user } from './fixtures';

function request(o: Partial<PermissionRequest> & { toolName: string }): PermissionRequest {
  return { requestId: 'r1', toolUseId: 'tu1', input: {}, ...o };
}

const BASH_RULE = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'projectSettings' };

describe('approvalKind', () => {
  it('sends ExitPlanMode to the plan card and AskUserQuestion to the question card', () => {
    expect(approvalKind(request({ toolName: 'ExitPlanMode' }))).toBe('plan');
    expect(approvalKind(request({ toolName: ASK_USER_QUESTION, input: { questions: [{ question: 'Which?', options: [{ label: 'A' }] }] } }))).toBe('question');
    expect(approvalKind(request({ toolName: 'Bash', input: { command: 'ls' } }))).toBe('tool');
  });

  it('falls back to the ordinary card when a question carries nothing readable, as the desktop does', () => {
    expect(approvalKind(request({ toolName: ASK_USER_QUESTION, input: { questions: [] } }))).toBe('tool');
  });
});

describe('the ordinary card', () => {
  it('allows and denies in the shapes main expects', () => {
    expect(allowDecision()).toEqual({ behavior: 'allow' });
    expect(denyDecision()).toEqual({ behavior: 'deny', message: DENY_MESSAGE });
    expect(denyDecision('  not that file  ')).toEqual({ behavior: 'deny', message: 'not that file' });
  });

  it('offers "Always allow" only when the CLI suggested a rule, and echoes exactly what it suggested', () => {
    expect(alwaysAllowUpdates(request({ toolName: 'Bash' }))).toBeUndefined();
    expect(alwaysAllowUpdates(request({ toolName: 'Bash', suggestions: [] }))).toBeUndefined();
    const req = request({ toolName: 'Bash', suggestions: [BASH_RULE] });
    const decision = alwaysAllowDecision(req);
    expect(decision).toEqual({ behavior: 'allow', updatedPermissions: [BASH_RULE] });
    // The Mac's own check: what the card sends is what `respondPermission` will accept.
    expect(() => matchingPermissionSuggestions((decision as { updatedPermissions: unknown[] }).updatedPermissions, req.suggestions)).not.toThrow();
  });

  it('locks the button, with the Mac’s sentence, when this phone may not write a rule', () => {
    const req = request({ toolName: 'Bash', suggestions: [BASH_RULE] });
    expect(alwaysAllow(req, { enabled: true })).toEqual({ state: 'offer', label: 'Always allow', updates: [BASH_RULE] });
    const locked = alwaysAllow(req, { enabled: false, reason: 'Turn on "Permission rules" on your Mac.', cap: 'rules' });
    expect(locked).toEqual({ state: 'locked', label: 'Always allow', message: 'Turn on "Permission rules" on your Mac.' });
    expect(alwaysAllow(request({ toolName: 'Bash' }), { enabled: true })).toEqual({ state: 'none' });
  });

  it('names a session-only suggestion as one, using the shared label', () => {
    const site = { type: 'muxcodeBrowserSite', site: 'example.com', destination: 'session' };
    expect(alwaysAllow(request({ toolName: `${BROWSER_TOOL_PREFIX}click`, suggestions: [site] }), { enabled: true })).toEqual({
      state: 'offer',
      label: 'Allow on example.com for this session',
      updates: [site],
    });
  });
});

describe('the plan card', () => {
  const plan = request({ toolName: 'ExitPlanMode', suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });

  it('approves with the two documented session-scoped answers', () => {
    expect(planDecision(plan, 'auto')).toEqual({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    expect(planDecision(plan, 'ask')).toEqual({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] });
  });

  it('approves with "ask" even though the request only suggested "acceptEdits" — the relaxation main makes', () => {
    const decision = planDecision(plan, 'ask') as { updatedPermissions: unknown[] };
    expect(() => matchingExitPlanModeSuggestions(decision.updatedPermissions, plan.suggestions)).not.toThrow();
    // …and the same answer is not a rule the ordinary path would take.
    expect(() => matchingPermissionSuggestions(decision.updatedPermissions, plan.suggestions)).toThrow();
  });

  it('keeps planning with the owner’s own words, or a default when they typed none', () => {
    expect(keepPlanningDecision('  try it without the migration  ')).toEqual({ behavior: 'deny', message: 'try it without the migration' });
    expect(keepPlanningDecision('   ')).toEqual({ behavior: 'deny', message: KEEP_PLANNING_MESSAGE });
  });

  it('is free of the rules capability: a plan answer is session-scoped, never a profile write', () => {
    expect(carriesRules(planDecision(plan, 'auto'))).toBe(false);
    expect(carriesRules(planDecision(plan, 'ask'))).toBe(false);
    expect(carriesRules(alwaysAllowDecision(request({ toolName: 'Bash', suggestions: [BASH_RULE] })))).toBe(true);
    expect(carriesRules(allowDecision())).toBe(false);
    expect(carriesRules(denyDecision())).toBe(false);
  });

  it('still counts as sensitive: it changes what the session does after the card', () => {
    expect(isSensitive(planDecision(plan, 'auto'))).toBe(true);
    expect(isSensitive(allowDecision())).toBe(false);
    expect(isSensitive(denyDecision())).toBe(false);
  });
});

describe('the question card', () => {
  const questions = {
    questions: [
      { question: 'Which layout?', options: [{ label: 'Two column' }, { label: 'Stacked' }], multiSelect: false },
      { question: 'Ship it?', options: [{ label: 'Yes' }], multiSelect: false },
    ],
  };
  const req = request({ toolName: ASK_USER_QUESTION, input: questions });

  it('answers with the questions the input actually asked, and nothing else', () => {
    expect(answersDecision(req, { 'Which layout?': 'Two column', 'Who asked?': 'nobody' })).toEqual({
      behavior: 'allow',
      answers: { 'Which layout?': 'Two column' },
    });
  });

  it('caps a long answer where main would cap it', () => {
    const long = 'x'.repeat(MAX_ANSWER_CHARS + 50);
    const decision = answersDecision(req, { 'Ship it?': long }) as { answers: Record<string, string> };
    expect(decision.answers['Ship it?']).toHaveLength(MAX_ANSWER_CHARS);
  });

  it('skips with an allow carrying no answers, which is what tells Claude nobody answered', () => {
    expect(skipDecision()).toEqual({ behavior: 'allow', answers: {} });
  });
});

describe('dangerOf', () => {
  it('holds anything that runs a command', () => {
    expect(dangerOf(request({ toolName: 'Bash', input: { command: 'rm -rf build' } }))).toBe('command');
    expect(dangerOf(request({ toolName: 'SomethingElse', input: { command: 'npm test' } }))).toBe('command');
  });

  it('holds anything that changes files in the project', () => {
    for (const toolName of ['Edit', 'MultiEdit', 'Write', 'NotebookEdit']) {
      expect(dangerOf(request({ toolName }))).toBe('write');
    }
  });

  it('does not hold a read, a search, or a todo list', () => {
    for (const toolName of ['Read', 'Grep', 'Glob', 'WebFetch', 'TodoWrite', 'ExitPlanMode', ASK_USER_QUESTION]) {
      expect(dangerOf(request({ toolName }))).toBeUndefined();
    }
  });

  it('judges an MCP tool by its own name, and only towards asking for more', () => {
    expect(dangerOf(request({ toolName: 'mcp__tracker__delete_issue' }))).toBe('delete');
    expect(dangerOf(request({ toolName: 'mcp__tracker__create_issue' }))).toBe('write');
    expect(dangerOf(request({ toolName: 'mcp__tracker__get_issue' }))).toBeUndefined();
  });

  it('leaves the browser tools alone: they act on a site, not on the Mac', () => {
    expect(dangerOf(request({ toolName: `${CHROME_TOOL_PREFIX}click` }))).toBeUndefined();
    expect(dangerOf(request({ toolName: `${BROWSER_TOOL_PREFIX}type` }))).toBeUndefined();
  });

  it('names the action in the authentication prompt rather than asking to "authenticate"', () => {
    expect(gatePrompt('command', 'Bash')).toBe(`${DANGER_NOTE.command} Confirm it is you.`);
    expect(gatePrompt(undefined, 'Bash')).toBe('This answer changes what Bash may do from now on. Confirm it is you.');
  });
});

describe('the card’s wording', () => {
  it('names the tool the way the transcript row will', () => {
    expect(requestVerb(request({ toolName: 'Bash' }))).toBe('Bash');
    expect(requestVerb(request({ toolName: `${CHROME_TOOL_PREFIX}navigate` }))).toBe('Chrome');
    expect(requestVerb(request({ toolName: `${BROWSER_TOOL_PREFIX}click` }))).toBe('Browser');
    expect(requestVerb(request({ toolName: 'mcp__tracker__get_issue', displayName: 'Tracker' }))).toBe('Tracker');
  });

  it('prefers the CLI’s own title, and falls back to the tool’s name', () => {
    expect(requestTitle(request({ toolName: 'Bash', title: ' npm test ' }))).toBe('npm test');
    // Not "Allow Claude to use Bash?": the card's own Allow and Deny already ask that, and the canvas heads the card with the
    // tool alone.
    expect(requestTitle(request({ toolName: 'Bash' }))).toBe('Bash');
    expect(requestTitle(request({ toolName: `${CHROME_TOOL_PREFIX}navigate` }))).toBe('Chrome');
  });

  it('shows the path relative to the session, the blocked path, or a count of files', () => {
    expect(requestTarget(request({ toolName: 'Read', input: { file_path: `${HARBOR.path}/src/app.tsx` } }), HARBOR.path)).toBe('src/app.tsx');
    expect(requestTarget(request({ toolName: 'Read', blockedPath: `${HARBOR.path}/.env` }), HARBOR.path)).toBe('.env');
    expect(requestTarget(request({ toolName: 'Read', paths: ['a', 'b', 'c'] }), HARBOR.path)).toBe('3 files');
  });

  it('reads the plan out of the newest assistant message, because the tool input carries none', () => {
    expect(latestPlanText([user('do it'), assistant('## Plan\n1. Read'), assistant('   ')])).toBe('## Plan\n1. Read');
    expect(latestPlanText([])).toBe('');
    expect(latestPlanText(undefined)).toBe('');
  });
});

describe('the inbox', () => {
  const NOW = 2_000_000;
  const bash = { requestId: 'r1', toolUseId: 'tu1', toolName: 'Bash', input: {}, title: 'npm test -- CarerHome' };
  const edit = { requestId: 'r2', toolUseId: 'tu2', toolName: 'Edit', input: { file_path: '/Users/alex/Projects/harbor/src/app.tsx' } };

  const harbour = summary({
    conversation: conversation('c1', 'Carer home layout pass', HARBOR.id, NOW - 600_000),
    status: 'awaiting',
    accountId: CLAUDE_WORK.id,
    activity: { kind: 'question', text: 'npm test -- CarerHome', at: NOW - 240_000 },
    live: live('c1', { phase: 'requires_action', pendingPermissions: [bash, edit] }),
  });
  const tempo = summary({
    conversation: conversation('c2', 'Rate limit backoff', TEMPO.id, NOW - 30_000),
    status: 'awaiting',
    activity: { kind: 'question', text: 'Write', at: NOW - 20_000 },
    live: live('c2', { phase: 'requires_action', pendingPermissions: [{ requestId: 'r3', toolUseId: 'tu3', toolName: 'Write', input: {} }] }),
  });
  const quiet = summary({ conversation: conversation('c3', 'Nothing waiting', HARBOR.id), status: 'idle', live: live('c3') });

  it('lists every pending request across every session, newest first, keeping each session’s queue order', () => {
    const entries = approvalInbox([harbour, tempo, quiet], [HARBOR, TEMPO]);
    expect(entries.map((e) => e.key)).toEqual(['c2:r3', 'c1:r1', 'c1:r2']);
    expect(entries.map((e) => e.projectName)).toEqual(['Tempo', 'Harbor', 'Harbor']);
    expect(entries[1]).toMatchObject({ conversationId: 'c1', kind: 'tool', position: 1, waiting: 2, line: 'Bash · npm test -- CarerHome', sessionTitle: 'Carer home layout pass' });
    expect(entries[2]).toMatchObject({ position: 2, waiting: 2 });
  });

  it('times the request the Mac timed, and refuses to invent one for the rest of the queue', () => {
    const entries = approvalInbox([harbour], [HARBOR]);
    expect(entries[0]!.askedAt).toBe(NOW - 240_000);
    expect(entries[1]!.askedAt).toBeUndefined();
    expect(waitedLabel(entries[0]!, NOW)).toBe('Waiting 4m');
    expect(waitedLabel(entries[1]!, NOW)).toBe('Queued behind 1');
  });

  it('says "Waiting" with no time when the Mac did not say when it started', () => {
    const noActivity = summary({
      conversation: conversation('c4', 'x', HARBOR.id, NOW - 1_000),
      status: 'awaiting',
      live: live('c4', { pendingPermissions: [bash] }),
    });
    const entries = approvalInbox([noActivity], [HARBOR]);
    expect(entries[0]!.askedAt).toBeUndefined();
    expect(waitedLabel(entries[0]!, NOW)).toBe('Waiting');
  });

  it('counts what is waiting, for the line under the title', () => {
    expect(inboxLine(approvalInbox([harbour, tempo], [HARBOR, TEMPO]))).toBe('3 requests in 2 sessions');
    expect(inboxLine(approvalInbox([tempo], [TEMPO]))).toBe('1 request');
    expect(inboxLine([])).toBe('');
  });

  it('is empty when nothing is pending — a session that is merely running is not an approval', () => {
    expect(approvalInbox([quiet], [HARBOR])).toEqual([]);
  });
});
