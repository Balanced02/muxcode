// "Always allow" / setMode answer validation (TF 5.5, PERMISSION_SPEC §C). The renderer echoes a request's permission_suggestions
// back; main (and the mock, which rejects what main rejects) accepts only exact suggestions — except an ExitPlanMode approval, which
// also accepts the two documented session-scoped setMode answers even when the CLI omits one.
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_ALLOW_SUPPRESSED_MESSAGE,
  EXIT_PLAN_MODE_ANSWERS,
  matchingExitPlanModeSuggestions,
  matchingPermissionSuggestions,
  offersLastingRule,
  PERMISSION_UPDATE_MISMATCH,
  refuseSuppressedUpdates,
  suggestionsLabel,
} from '@shared/permissions';
import { oneKeyApprove } from '@shared/permissionRequest';

const setMode = (mode: string, destination = 'session') => ({ type: 'setMode', mode, destination });
const forgedRule = { type: 'addRules', rules: [{ toolName: 'Bash' }], destination: 'userSettings' };

describe('matchingPermissionSuggestions', () => {
  it('returns the updates when each equals one of the request suggestions (object-key order does not matter)', () => {
    const suggestions = [setMode('acceptEdits')];
    expect(matchingPermissionSuggestions([{ destination: 'session', mode: 'acceptEdits', type: 'setMode' }], suggestions))
      .toEqual([{ destination: 'session', mode: 'acceptEdits', type: 'setMode' }]);
  });
  it('throws when the request has no suggestions', () => {
    expect(() => matchingPermissionSuggestions([setMode('acceptEdits')], undefined)).toThrow(PERMISSION_UPDATE_MISMATCH);
    expect(() => matchingPermissionSuggestions([setMode('acceptEdits')], [])).toThrow(PERMISSION_UPDATE_MISMATCH);
  });
  it('throws when an update is not one of the suggestions (a forged rule is never written to the profile)', () => {
    expect(() => matchingPermissionSuggestions([forgedRule], [setMode('acceptEdits')])).toThrow(PERMISSION_UPDATE_MISMATCH);
    expect(() => matchingPermissionSuggestions([setMode('bypassPermissions')], [setMode('acceptEdits')])).toThrow(PERMISSION_UPDATE_MISMATCH);
  });
});

describe('matchingExitPlanModeSuggestions (the ExitPlanMode relaxation, PERMISSION_SPEC §C)', () => {
  it('accepts BOTH setMode acceptEdits and setMode default even when the CLI suggested only acceptEdits', () => {
    const suggestions = [setMode('acceptEdits')]; // the real CLI often offers only this (research §6)
    // "Approve & auto-accept edits"
    expect(matchingExitPlanModeSuggestions([setMode('acceptEdits')], suggestions)).toEqual([setMode('acceptEdits')]);
    // "Approve & ask before edits" answers setMode default — accepted via the relaxation despite not being suggested
    expect(matchingExitPlanModeSuggestions([setMode('default')], suggestions)).toEqual([setMode('default')]);
    // it works with no suggestions at all too (both documented answers are self-standing)
    expect(matchingExitPlanModeSuggestions([setMode('default')], undefined)).toEqual([setMode('default')]);
  });
  it('still rejects any OTHER setMode (bypass/auto), a non-session destination, or a non-setMode rule', () => {
    const suggestions = [setMode('acceptEdits')];
    expect(() => matchingExitPlanModeSuggestions([setMode('bypassPermissions')], suggestions)).toThrow(PERMISSION_UPDATE_MISMATCH);
    expect(() => matchingExitPlanModeSuggestions([setMode('auto')], suggestions)).toThrow(PERMISSION_UPDATE_MISMATCH);
    expect(() => matchingExitPlanModeSuggestions([setMode('acceptEdits', 'userSettings')], suggestions)).toThrow(PERMISSION_UPDATE_MISMATCH);
    expect(() => matchingExitPlanModeSuggestions([forgedRule], suggestions)).toThrow(PERMISSION_UPDATE_MISMATCH);
  });
  it('the relaxation set holds exactly the two documented answers', () => {
    expect(EXIT_PLAN_MODE_ANSWERS.size).toBe(2);
  });
});

describe('suggestionsLabel (the button that sends the suggestions back)', () => {
  const domain = (host: string, destination = 'session') => ({ type: 'addRules', rules: [{ toolName: 'ClaudeInChromeDomain', ruleContent: host }], behavior: 'allow', destination });
  it('names a session-only answer as such, and the site of a single Claude in Chrome rule (TF 5.13)', () => {
    expect(suggestionsLabel([domain('example.com')])).toBe('Allow on example.com for this session');
    expect(suggestionsLabel([setMode('acceptEdits')])).toBe('Allow for this session');
    expect(suggestionsLabel([domain('example.com'), domain('docs.example.com')])).toBe('Allow for this session');
  });
  it('names the site of a single agent browser site approval (TF 5.14); several sites or mixed answers only say how long they last', () => {
    const site = (host: string) => ({ type: 'muxcodeBrowserSite', site: host, destination: 'session' });
    expect(suggestionsLabel([site('calendar.example.com')])).toBe('Allow on calendar.example.com for this session');
    expect(suggestionsLabel([site('calendar.example.com'), site('tempo.example.com')])).toBe('Allow for this session');
    expect(suggestionsLabel([site('calendar.example.com'), setMode('acceptEdits')])).toBe('Allow for this session');
    expect(suggestionsLabel([site('calendar.example.com'), domain('example.com')])).toBe('Allow for this session');
    expect(suggestionsLabel([{ type: 'muxcodeBrowserSite', site: '', destination: 'session' }])).toBe('Allow for this session');
    expect(suggestionsLabel([site('calendar.example.com'), forgedRule])).toBe('Always allow');
  });
  it('keeps "Always allow" for rules written to settings, and for no or mixed suggestions', () => {
    expect(suggestionsLabel([forgedRule])).toBe('Always allow');
    expect(suggestionsLabel([domain('example.com', 'localSettings')])).toBe('Always allow on example.com');
    expect(suggestionsLabel([setMode('acceptEdits'), forgedRule])).toBe('Always allow');
    expect(suggestionsLabel(undefined)).toBe('Always allow');
    expect(suggestionsLabel([])).toBe('Always allow');
  });
});

describe('suppress_always_allow_rule and default_to_no (TF 5.5)', () => {
  const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' };
  const computer = { app: { bundleId: 'com.example.notes', name: 'Notes' }, asked: 'see' as const, options: ['see' as const], reason: '' };

  it('offersLastingRule: suggestions the CLI did not suppress, never a computer card', () => {
    expect(offersLastingRule({ suggestions: [rule] })).toBe(true);
    expect(offersLastingRule({ suggestions: [] })).toBe(false);
    expect(offersLastingRule({})).toBe(false);
    expect(offersLastingRule({ suggestions: [rule], suppressAlwaysAllowRule: true })).toBe(false);
    expect(offersLastingRule({ suggestions: [rule], computer: computer as never })).toBe(false);
  });

  it('refuseSuppressedUpdates refuses every lasting answer to a suppressed request, the CLI\'s own suggestions included', () => {
    const suppressed = { toolName: 'Bash', suppressAlwaysAllowRule: true };
    expect(() => refuseSuppressedUpdates(suppressed, [rule])).toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(() => refuseSuppressedUpdates(suppressed, [setMode('acceptEdits')])).toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(() => refuseSuppressedUpdates(suppressed, [{ type: 'addDirectories', directories: ['/tmp'], destination: 'localSettings' }]))
      .toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(() => refuseSuppressedUpdates(suppressed, [])).not.toThrow();                   // a plain allow
    expect(() => refuseSuppressedUpdates({ toolName: 'Bash' }, [rule])).not.toThrow();    // not suppressed: the matching decides
    expect(ALWAYS_ALLOW_SUPPRESSED_MESSAGE).toBe('Claude Code asks about this every time, so it can only be allowed once.');
  });

  it('refuseSuppressedUpdates lets an ExitPlanMode approval through with its two session-scoped answers, and nothing else', () => {
    const plan = { toolName: 'ExitPlanMode', suppressAlwaysAllowRule: true };
    expect(() => refuseSuppressedUpdates(plan, [setMode('acceptEdits')])).not.toThrow();
    expect(() => refuseSuppressedUpdates(plan, [setMode('default')])).not.toThrow();
    expect(() => refuseSuppressedUpdates(plan, [setMode('acceptEdits'), rule])).toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(() => refuseSuppressedUpdates(plan, [setMode('bypassPermissions')])).toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    // The relaxation is ExitPlanMode's alone.
    expect(() => refuseSuppressedUpdates({ toolName: 'Write', suppressAlwaysAllowRule: true }, [setMode('acceptEdits')])).toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
  });

  it('oneKeyApprove: false only for default_to_no', () => {
    expect(oneKeyApprove({})).toBe(true);
    expect(oneKeyApprove({ defaultToNo: false })).toBe(true);
    expect(oneKeyApprove({ defaultToNo: true })).toBe(false);
  });
});
