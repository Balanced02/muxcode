// CopilotDriver's pure decisions: launch flags, auth errors, and the model list initialize may carry.
import { describe, expect, it } from 'vitest';
import { AcpRequestError } from '../../../../src/main/acp/AcpProcess';
import {
  COPILOT_INITIALIZE_PARAMS, COPILOT_RESUME_UNAVAILABLE, copilotAllowAllFor, copilotAuthError, copilotLaunchArgs, copilotModelsFromInitialize,
} from '../../../../src/main/copilot/CopilotDriver';

describe('launch flags', () => {
  it('Bypass with the Settings opt-in is --allow-all; anything else omits it', () => {
    expect(copilotAllowAllFor('bypassPermissions', true)).toBe(true);
    expect(copilotAllowAllFor('bypassPermissions', false)).toBe(false);
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const) expect(copilotAllowAllFor(mode, true)).toBe(false);
  });

  it('argv is --acp --stdio, then only the flags that were chosen', () => {
    expect(copilotLaunchArgs({ allowAll: false })).toEqual(['--acp', '--stdio']);
    expect(copilotLaunchArgs({ model: 'gpt-5', effort: null, allowAll: false })).toEqual(['--acp', '--stdio', '--model', 'gpt-5']);
    expect(copilotLaunchArgs({ model: '  ', effort: 'max', allowAll: true })).toEqual(['--acp', '--stdio', '--effort', 'max', '--allow-all']);
  });

  it('initialize is protocol 1 with an empty clientCapabilities', () => {
    expect(COPILOT_INITIALIZE_PARAMS).toEqual({ protocolVersion: 1, clientCapabilities: {} });
    expect(COPILOT_RESUME_UNAVAILABLE).toBe('Copilot could not resume this session');
  });
});

describe('copilotAuthError', () => {
  const err = (code: number, message: string, data?: unknown) => new AcpRequestError(message, 'session/new', 'error', code, data);
  it('is -32000, or a message or data string that names a sign-in', () => {
    expect(copilotAuthError(err(-32000, 'no'))).toBe(true);
    expect(copilotAuthError(err(-32603, 'Not logged in. Run copilot login'))).toBe(true);
    expect(copilotAuthError(err(-32603, 'failed', 'unauthorized'))).toBe(true);
    expect(copilotAuthError(err(-32603, 'folder missing'))).toBe(false);
  });
  it('is not a turn error that only mentions tokens, auth or a login word', () => {
    expect(copilotAuthError(err(-32603, 'prompt is too long: 210000 tokens > 200000 maximum'))).toBe(false);
    expect(copilotAuthError(err(-32603, 'failed', 'max_tokens reached'))).toBe(false);
    expect(copilotAuthError(err(-32603, 'cannot write to the author field'))).toBe(false);
    expect(copilotAuthError(err(-32603, 'the login form in the page did not load'))).toBe(false);
    expect(copilotAuthError(new AcpRequestError('login', 'session/new', 'exit'))).toBe(false);
  });
});

describe('copilotModelsFromInitialize', () => {
  it('reads models.availableModels, a model config option, and string ids', () => {
    expect(copilotModelsFromInitialize({
      models: { availableModels: [{ modelId: 'gpt-5', name: 'GPT-5', supportedEffortLevels: ['low', 'max', 'nope'] }, 'claude-sonnet'] },
      configOptions: [{ id: 'model', options: [{ value: 'gpt-5' }, { value: 'gpt-4.1' }] }],
    })).toEqual([
      { value: 'gpt-5', displayName: 'GPT-5', supportedEffortLevels: ['low', 'max'] },
      { value: 'claude-sonnet' },
      { value: 'gpt-4.1' },
    ]);
    expect(copilotModelsFromInitialize(null)).toEqual([]);
  });
});
