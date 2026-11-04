// What is never sent to `codex app-server` (TF 13.4, 13.9, 13.12).
import { describe, expect, it } from 'vitest';
import { codexRefusal } from '../../../src/main/codex/rpc';

const policy = { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };

describe('codexRefusal', () => {
  it.each(['getAuthStatus', 'account/logout', 'account/rateLimitResetCredit/consume', 'config/value/write', 'fs/writeFile'])('never sends %s', (m) => {
    expect(codexRefusal(m, {})).toBeDefined();
  });
  it('allows only the sign-ins that carry no secret', () => {
    expect(codexRefusal('account/login/start', { type: 'chatgpt' })).toBeUndefined();
    expect(codexRefusal('account/login/start', { type: 'chatgptDeviceCode' })).toBeUndefined();
    for (const type of ['apiKey', 'chatgptAuthTokens', 'amazonBedrock', undefined]) expect(codexRefusal('account/login/start', { type })).toBeDefined();
  });
  it('a thread never carries a system prompt, and always names its policy', () => {
    expect(codexRefusal('thread/start', { cwd: '/x', ...policy })).toBeUndefined();
    expect(codexRefusal('thread/start', { ...policy, baseInstructions: '' })).toMatch(/baseInstructions/);
    expect(codexRefusal('thread/resume', { ...policy, developerInstructions: 'x' })).toMatch(/developerInstructions/);
    expect(codexRefusal('thread/start', { cwd: '/x' })).toMatch(/approvalPolicy/);
  });
  it('lets the rest through', () => {
    for (const m of ['initialize', 'account/read', 'model/list', 'turn/start', 'turn/interrupt']) expect(codexRefusal(m, {})).toBeUndefined();
  });
});
