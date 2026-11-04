// The decisions the permission card sends (DESIGN §6.1; PERMISSION_SPEC §C; TF 5.5), shared by PermissionPrompt and Mission Control's
// inbox: every builder returns exactly what the session card has always sent.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { PermissionRequest } from '@shared/models';
import {
  APPROVE_ASK, APPROVE_AUTO_ACCEPT, DENY_MESSAGE, KEEP_PLANNING_MESSAGE, allowDecision, alwaysAllowDecision, alwaysAllowLabel,
  answersDecision, denyDecision, keepPlanningDecision, requestDetail, requestTitle, skipQuestionsDecision,
} from '../../../../src/renderer/src/components/session/permissionDecisions';
import { latestAssistantText } from '@shared/inbox/digest';
import { promptKind, questionsOf, requestTarget, requestVerb } from '@shared/permissionRequest';

const req = (o: Partial<PermissionRequest> = {}): PermissionRequest => ({ requestId: 'r1', toolName: 'Bash', input: { command: 'npm test' }, toolUseId: 'toolu_1', ...o });

describe('permissionDecisions', () => {
  it('names the agent that asks on a driver session', () => {
    const titled = req({ title: 'Execute `npm test`' });
    expect(requestTitle(titled, 'codex')).toBe('Allow Codex to use Bash?');
    expect(requestTitle(titled, 'copilot')).toBe('Allow Copilot to use Bash?');
    expect(requestTitle(titled, 'grok')).toBe('Allow Grok to use Bash?');
    expect(requestTitle(titled, 'claude')).toBe('Execute `npm test`');
  });

  it('builds what the session card sends', () => {
    expect(allowDecision()).toEqual({ behavior: 'allow' });
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }];
    expect(alwaysAllowDecision(req({ suggestions }))).toEqual({ behavior: 'allow', updatedPermissions: suggestions });
    expect(alwaysAllowDecision(req())).toBeUndefined();
    expect(alwaysAllowDecision(req({ suggestions: [] }))).toBeUndefined();
    expect(alwaysAllowLabel(req({ suggestions }))).toBe('Always allow');
    expect(alwaysAllowLabel(req({ suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }))).toBe('Allow for this session');
    expect(alwaysAllowLabel(req())).toBeUndefined();
    // A request the CLI marks suppress_always_allow_rule offers no lasting answer, whatever suggestions it kept (TF 5.5).
    expect(alwaysAllowDecision(req({ suggestions, suppressAlwaysAllowRule: true }))).toBeUndefined();
    expect(alwaysAllowLabel(req({ suggestions, suppressAlwaysAllowRule: true }))).toBeUndefined();
    expect(denyDecision()).toEqual({ behavior: 'deny', message: DENY_MESSAGE });
    expect(denyDecision('  ')).toEqual({ behavior: 'deny', message: DENY_MESSAGE });
    expect(denyDecision(' Run it against the test database first ')).toEqual({ behavior: 'deny', message: 'Run it against the test database first' });
    expect(keepPlanningDecision()).toEqual({ behavior: 'deny', message: KEEP_PLANNING_MESSAGE });
    expect(keepPlanningDecision('Split step 2')).toEqual({ behavior: 'deny', message: 'Split step 2' });
    expect(answersDecision({ 'Which?': 'Both' })).toEqual({ behavior: 'allow', answers: { 'Which?': 'Both' } });
    expect(skipQuestionsDecision()).toEqual({ behavior: 'allow', answers: {} });
    expect(APPROVE_AUTO_ACCEPT).toEqual({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    expect(APPROVE_ASK).toEqual({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] });
  });

  it('promptKind: plan, a parseable question, else the generic card', () => {
    expect(promptKind(req({ toolName: 'ExitPlanMode', input: {} }))).toBe('plan');
    const q = req({ toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'A' }], multiSelect: false }] } });
    expect(promptKind(q)).toBe('question');
    expect(questionsOf(q)?.[0]?.question).toBe('Which?');
    expect(promptKind(req({ toolName: 'AskUserQuestion', input: { questions: 3 } }))).toBe('tool');
    expect(promptKind(req())).toBe('tool');
  });

  it('names the tool, the title, the detail and the target', () => {
    expect(requestVerb(req())).toBe('Bash');
    expect(requestVerb(req({ displayName: 'Shell' }))).toBe('Shell');
    expect(requestTitle(req())).toBe('Allow Claude to use Bash?');
    expect(requestTitle(req({ title: '  Run the tests?  ' }))).toBe('Run the tests?');
    expect(requestDetail(req({ input: { command: 'x', description: 'Run the suite' } }))).toBe('Run the suite');
    expect(requestDetail(req({ decisionReason: 'not allowlisted', input: { description: 'ignored' } }))).toBe('not allowlisted');
    expect(requestTarget(req())).toBe('npm test');
    expect(requestTarget(req({ toolName: 'Write', blockedPath: '/Users/alex/Projects/harbor/out.txt', input: {} }), '/Users/alex/Projects/harbor')).toBe('out.txt');
    expect(requestTarget(req({ paths: ['/a', '/b'] }))).toBe('2 files');
  });

  it('latestAssistantText: the newest non-empty text; topLevelOnly skips a subagent\'s words', () => {
    const items: ChatItem[] = [
      { kind: 'assistant_text', id: 'a', text: 'Top level', ts: 1, segmentIndex: 0 },
      { kind: 'assistant_text', id: 'b', text: 'From an agent', ts: 2, segmentIndex: 0, parentToolUseId: 'toolu_task' },
      { kind: 'assistant_text', id: 'c', text: '   ', ts: 3, segmentIndex: 0 },
    ];
    expect(latestAssistantText(items)).toBe('From an agent');
    expect(latestAssistantText(items, { topLevelOnly: true })).toBe('Top level');
    expect(latestAssistantText(undefined)).toBe('');
  });
});
