// Every guard, with the bad argument it exists to refuse (docs/REMOTE.md §3.3).

import { describe, expect, it } from 'vitest';
import { canonicalJson } from '@shared/permissions';
import { isRemoteError } from '@protocol/frames';
import type { RemoteErrorCode } from '@protocol/frames';
import {
  COMPUTER_GRANT_AT_MAC_MESSAGE, COMPUTER_ON_AT_MAC_MESSAGE, REMOTE_PAGE_LIMIT, SETTINGS_FREE, SETTINGS_NEEDS_RULES, SETTINGS_NEVER, applyGuard,
} from '@protocol/guards';
import type { GuardEnv } from '@protocol/guards';
import { type RemoteCap, type RemoteCapHolder, noCaps } from '@protocol/policy';

const NOW = 1_700_000_000_000;
const env: GuardEnv = { now: NOW };

const device = (...caps: RemoteCap[]): RemoteCapHolder => ({
  caps: { ...noCaps(), ...Object.fromEntries(caps.map((c) => [c, true])) },
  capsUntil: NOW + 60_000,
});

/** The code of the refusal, so a test states which refusal it expects rather than matching a message. */
function refusal(fn: () => unknown): RemoteErrorCode | 'no-throw' {
  try {
    fn();
    return 'no-throw';
  } catch (e: unknown) {
    if (isRemoteError(e)) return e.code;
    throw e;
  }
}

describe('settingsPatch', () => {
  const run = (patch: unknown, d = device()) => applyGuard('settingsPatch', 'app:updateSettings', [patch], d, env);

  it('classifies every AppSettings key exactly once', () => {
    const all = [...SETTINGS_FREE, ...SETTINGS_NEEDS_RULES, ...SETTINGS_NEVER];
    expect(new Set(all).size).toBe(all.length);
  });

  it('lets a preference through', () => {
    expect(run({ theme: 'dark', warnThresholdPct: 90 })).toEqual([{ theme: 'dark', warnThresholdPct: 90 }]);
    // Which view the Agents tab opens with is a display preference, like the theme (DESIGN §6.1 "Agents view styles").
    expect(SETTINGS_FREE).toContain('agentsView');
    expect(run({ agentsView: 'list' })).toEqual([{ agentsView: 'list' }]);
    // So is what the mouse wheel does on the Agents graph: it only changes how the Mac's own screen responds to its own mouse.
    expect(SETTINGS_FREE).toContain('graphMouseWheel');
    expect(run({ graphMouseWheel: 'scroll' })).toEqual([{ graphMouseWheel: 'scroll' }]);
  });

  it('refuses the fields that decide which binary runs and where files land', () => {
    for (const key of SETTINGS_NEVER) expect(refusal(() => run({ [key]: 'anything' })), key).toBe('REMOTE_DENIED');
    // Whether the Mac loads the pages agents fetch on its own (ARCHITECTURE §5.8f): a phone never shows those pictures.
    expect(SETTINGS_NEVER).toContain('agentPageSnapshots');
    for (const v of [false, true]) {
      expect(refusal(() => run({ agentPageSnapshots: v }, device('rules', 'write', 'shell', 'bypass'))), String(v)).toBe('REMOTE_DENIED');
    }
    expect(refusal(() => run({ claudeBinary: 'custom' }, device('rules', 'write', 'shell', 'bypass')))).toBe('REMOTE_DENIED');
    // Which executable the Mac runs and where a new account's home is created, for each provider (ARCHITECTURE §2e): pinned by name, so
    // moving one to another bucket fails here and not only in review.
    for (const key of ['customBinaryPath', 'newAccountDirPrefix', 'grokBinary', 'customGrokBinaryPath', 'newGrokAccountDirPrefix', 'copilotBinary', 'customCopilotBinaryPath', 'newCopilotAccountDirPrefix', 'codexBinary', 'customCodexBinaryPath', 'newCodexAccountDirPrefix'] as const) {
      expect(SETTINGS_NEVER, key).toContain(key);
      expect(refusal(() => run({ [key]: '/opt/homebrew/bin/grok' }, device('rules', 'write', 'shell', 'bypass'))), key).toBe('REMOTE_DENIED');
    }
  });

  it('needs `rules` for the permission fields, and nothing less', () => {
    for (const key of SETTINGS_NEEDS_RULES) {
      expect(refusal(() => run({ [key]: true })), key).toBe('NEEDS_CAP');
      expect(run({ [key]: true }, device('rules'))).toEqual([{ [key]: true }]);
    }
    expect(refusal(() => run({ allowBypassPermissions: true }, device('write', 'shell', 'bypass')))).toBe('NEEDS_CAP');
  });

  it('refuses an unknown field and a patch that is not an object', () => {
    expect(refusal(() => run({ rootMe: true }))).toBe('BAD_ARGS');
    expect(refusal(() => run(undefined))).toBe('BAD_ARGS');
    expect(refusal(() => run('theme'))).toBe('BAD_ARGS');
  });

  it('refuses a default permission mode new sessions may not have', () => {
    expect(run({ defaultPermissionMode: 'acceptEdits' })).toEqual([{ defaultPermissionMode: 'acceptEdits' }]);
    expect(refusal(() => run({ defaultPermissionMode: 'bypassPermissions' }, device('rules', 'bypass')))).toBe('BAD_ARGS');
    expect(refusal(() => run({ defaultPermissionMode: 'dontAsk' }))).toBe('BAD_ARGS');
  });
});

describe('permissionAnswer', () => {
  const run = (decision: unknown, d = device()) =>
    applyGuard('permissionAnswer', 'conversations:respondPermission', ['conv-1', 'req-1', decision], d, env);
  const exitPlanMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
  const profileRule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }], behavior: 'allow', destination: 'userSettings' };

  it('lets a deny and a plain allow through', () => {
    expect(run({ behavior: 'deny', message: 'not now', interrupt: true })).toHaveLength(3);
    expect(run({ behavior: 'allow' })).toHaveLength(3);
    expect(run({ behavior: 'allow', updatedPermissions: [] })).toHaveLength(3);
    expect(run({ behavior: 'allow', answers: { 'Which file?': 'the second one' } })).toHaveLength(3);
  });

  it('lets the session-scoped ExitPlanMode answers through, because they never write a rule', () => {
    expect(run({ behavior: 'allow', updatedPermissions: [exitPlanMode] })).toHaveLength(3);
    expect(run({ behavior: 'allow', updatedPermissions: [{ destination: 'session', mode: 'default', type: 'setMode' }] })).toHaveLength(3);
  });

  it('needs `rules` for anything that writes into the account\'s profile', () => {
    expect(refusal(() => run({ behavior: 'allow', updatedPermissions: [profileRule] }))).toBe('NEEDS_CAP');
    expect(run({ behavior: 'allow', updatedPermissions: [profileRule] }, device('rules'))).toHaveLength(3);
    // One good entry does not carry a bad one: the whole answer needs `rules`.
    expect(refusal(() => run({ behavior: 'allow', updatedPermissions: [exitPlanMode, profileRule] }))).toBe('NEEDS_CAP');
  });

  it('is not fooled by key order, because it compares canonical JSON', () => {
    const reordered = { destination: 'session', type: 'setMode', mode: 'acceptEdits' };
    expect(canonicalJson(reordered)).toBe(canonicalJson(exitPlanMode));
    expect(run({ behavior: 'allow', updatedPermissions: [reordered] })).toHaveLength(3);
  });

  it('refuses a malformed decision', () => {
    expect(refusal(() => run(undefined))).toBe('BAD_ARGS');
    expect(refusal(() => run({ behavior: 'maybe' }))).toBe('BAD_ARGS');
    expect(refusal(() => run({ behavior: 'allow', updatedPermissions: 'all' }))).toBe('BAD_ARGS');
  });
});

describe('permissionAnswer: computer control (ARCHITECTURE §5.21)', () => {
  const run = (decision: unknown, d = device()) =>
    applyGuard('permissionAnswer', 'conversations:respondPermission', ['conv-1', 'computer-1', decision], d, env);
  const grant = (level: string) => ({ type: 'muxcodeComputerGrant', bundleId: 'com.apple.Preview', teamId: null, level, destination: 'session' });
  const message = (fn: () => unknown): string => {
    try {
      fn();
      return 'no-throw';
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  it('a phone cannot let Claude use an app on the Mac at any level, at any capability, in Phase B', () => {
    for (const level of ['see', 'click', 'type']) {
      expect(refusal(() => run({ behavior: 'allow', updatedPermissions: [grant(level)] }))).toBe('REMOTE_DENIED');
      expect(refusal(() => run({ behavior: 'allow', updatedPermissions: [grant(level)] }, device('write', 'shell', 'bypass', 'rules')))).toBe('REMOTE_DENIED');
    }
    expect(message(() => run({ behavior: 'allow', updatedPermissions: [grant('see')] }))).toBe(COMPUTER_GRANT_AT_MAC_MESSAGE);
  });

  it('a grant mixed with anything else is malformed; deny stays free', () => {
    const exitPlanMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
    expect(refusal(() => run({ behavior: 'allow', updatedPermissions: [grant('see'), exitPlanMode] }))).toBe('BAD_ARGS');
    expect(run({ behavior: 'deny', message: 'Not on my Mac' })).toHaveLength(3);
  });
});

describe('computerSwitch (conversations:setComputer)', () => {
  const run = (args: unknown[], d = device()) => applyGuard('computerSwitch', 'conversations:setComputer', args, d, env);

  it('turning it off is free and carries nothing else; on is only done at the Mac, whatever the phone may do', () => {
    expect(run(['conv-1', false, { extra: true }])).toEqual(['conv-1', false]);
    expect(refusal(() => run(['conv-1', true]))).toBe('REMOTE_DENIED');
    expect(refusal(() => run(['conv-1', true], device('write', 'shell', 'bypass', 'rules')))).toBe('REMOTE_DENIED');
    try {
      run(['conv-1', true]);
    } catch (e) {
      expect((e as Error).message).toBe(COMPUTER_ON_AT_MAC_MESSAGE);
    }
    expect(refusal(() => run(['conv-1', 'yes']))).toBe('BAD_ARGS');
    expect(refusal(() => run(['', false]))).toBe('BAD_ARGS');
  });

  it('the three computer settings are never a phone\'s to change', () => {
    for (const key of ['computerControl', 'computerNewSessions', 'computerSetupDone']) {
      expect(refusal(() => applyGuard('settingsPatch', 'app:updateSettings', [{ [key]: true }], device('rules'), env))).toBe('REMOTE_DENIED');
    }
  });
});

describe('permissionMode', () => {
  const run = (mode: unknown, d = device(), e: GuardEnv = env) =>
    applyGuard('permissionMode', 'conversations:setPermissionMode', ['conv-1', mode], d, e);

  it('lets the ordinary modes through, including dontAsk (which denies at runtime)', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']) expect(run(mode), mode).toEqual(['conv-1', mode]);
  });

  it('needs both gates for bypassPermissions: the device capability and the Mac\'s own opt-in', () => {
    expect(refusal(() => run('bypassPermissions'))).toBe('NEEDS_CAP');
    expect(refusal(() => run('bypassPermissions', device('bypass'), { now: NOW }))).toBe('REMOTE_DENIED');
    expect(refusal(() => run('bypassPermissions', device('write', 'rules', 'shell'), { now: NOW, allowBypassPermissions: true }))).toBe('NEEDS_CAP');
    expect(run('bypassPermissions', device('bypass'), { now: NOW, allowBypassPermissions: true })).toEqual(['conv-1', 'bypassPermissions']);
  });

  it('refuses an expired capability', () => {
    const expired: RemoteCapHolder = { caps: { ...noCaps(), bypass: true }, capsUntil: NOW - 1 };
    expect(refusal(() => run('bypassPermissions', expired, { now: NOW, allowBypassPermissions: true }))).toBe('NEEDS_CAP');
  });

  it('refuses a mode that is not a mode', () => {
    expect(refusal(() => run('yolo'))).toBe('BAD_ARGS');
    expect(refusal(() => run(undefined))).toBe('BAD_ARGS');
  });

  // Creating a session carries a mode too: without this, a device with no capabilities reached bypass by starting a new session in it.
  describe('conversations:create', () => {
    const create = (opts: unknown, d = device(), e: GuardEnv = env) =>
      applyGuard('permissionMode', 'conversations:create', ['proj-1', opts], d, e);

    it('needs the same two gates for bypass as setting the mode does', () => {
      expect(refusal(() => create({ accountId: 'acc-1', permissionMode: 'bypassPermissions' }))).toBe('NEEDS_CAP');
      expect(refusal(() => create({ permissionMode: 'bypassPermissions' }, device('bypass'), { now: NOW }))).toBe('REMOTE_DENIED');
      expect(create({ permissionMode: 'bypassPermissions' }, device('bypass'), { now: NOW, allowBypassPermissions: true }))
        .toEqual(['proj-1', { permissionMode: 'bypassPermissions' }]);
    });

    it('lets the ordinary modes and no mode at all through', () => {
      expect(create({ accountId: 'acc-1' })).toEqual(['proj-1', { accountId: 'acc-1' }]);
      expect(create(undefined)).toEqual(['proj-1', undefined]);
      for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']) {
        expect(create({ permissionMode: mode }), mode).toEqual(['proj-1', { permissionMode: mode }]);
      }
      expect(refusal(() => create({ permissionMode: 'yolo' }))).toBe('BAD_ARGS');
      expect(refusal(() => create('nope'))).toBe('BAD_ARGS');
    });

    it('needs `write` for a worktree, which creates a branch and a checked-out tree', () => {
      expect(refusal(() => create({ worktree: { branch: 'feature/berths' } }))).toBe('NEEDS_CAP');
      expect(create({ worktree: { branch: 'feature/berths' } }, device('write'), { now: NOW }))
        .toEqual(['proj-1', { worktree: { branch: 'feature/berths' } }]);
    });
  });
});

describe('accountPatch', () => {
  const run = (patch: unknown) => applyGuard('accountPatch', 'accounts:update', ['acc-1', patch], device(), env);

  it('refuses the fields that write outside the app, and passes the cosmetic ones', () => {
    // An alias is written into the owner's shell rc file — the write accounts:installShellAlias is `never` for.
    expect(refusal(() => run({ alias: 'work' }))).toBe('REMOTE_DENIED');
    expect(refusal(() => run({ configDir: '/Users/alex/.claude-work' }))).toBe('REMOTE_DENIED');
    expect(run({ color: '#6A9BCC' })).toEqual(['acc-1', { color: '#6A9BCC' }]);
    expect(refusal(() => run('nope'))).toBe('BAD_ARGS');
  });
});

describe('removeOptions', () => {
  const run = (...args: unknown[]) => applyGuard('removeOptions', 'conversations:remove', args, device('write'), env);

  it('lets the record-only removal through, and drops any second argument on the way', () => {
    expect(run('conv-1')).toEqual(['conv-1']);
    expect(run('conv-1', undefined)).toEqual(['conv-1']);
    expect(run('conv-1', null)).toEqual(['conv-1']);
  });

  it('refuses every RemoveConversationOptions, at every capability', () => {
    const worktree = { expected: { changedFiles: ['src/sync.ts'], ignoredFiles: [], ignoredTruncated: false } };
    for (const opts of [{ transcripts: true }, { worktree }, { transcripts: true, worktree }, { transcripts: false }, {}]) {
      expect(refusal(() => run('conv-1', opts)), JSON.stringify(opts)).toBe('REMOTE_DENIED');
    }
    const armed = device('write', 'rules', 'shell', 'bypass');
    expect(refusal(() => applyGuard('removeOptions', 'conversations:remove', ['conv-1', { transcripts: true }], armed, env))).toBe('REMOTE_DENIED');
    // Not an object either: nothing but the id reaches the handler.
    expect(refusal(() => run('conv-1', 'transcripts'))).toBe('REMOTE_DENIED');
  });
});

describe('terminalOwned', () => {
  const owns = (id: string) => id === 'term-mine';
  const run = (id: unknown, e: GuardEnv = { now: NOW, ownsTerminal: owns }) =>
    applyGuard('terminalOwned', 'terminal:write', [id, 'ls\r'], device('shell'), e);

  it('lets this device\'s own terminal through', () => {
    expect(run('term-mine')).toEqual(['term-mine', 'ls\r']);
  });

  it('refuses a terminal this owner does not hold', () => {
    expect(refusal(() => run('term-someone-else'))).toBe('NOT_OWNER');
  });

  it('fails closed when the session passed no owner check at all', () => {
    expect(refusal(() => run('term-mine', { now: NOW }))).toBe('NOT_OWNER');
  });

  it('refuses a missing id', () => {
    expect(refusal(() => run(''))).toBe('BAD_ARGS');
    expect(refusal(() => run(undefined))).toBe('BAD_ARGS');
  });
});

describe('pageLimit', () => {
  it('clamps conversations:open, and sets a page when the phone asked for everything', () => {
    expect(applyGuard('pageLimit', 'conversations:open', ['conv-1'], device(), env)).toEqual(['conv-1', { limit: REMOTE_PAGE_LIMIT }]);
    expect(applyGuard('pageLimit', 'conversations:open', ['conv-1', { limit: 5_000 }], device(), env))
      .toEqual(['conv-1', { limit: REMOTE_PAGE_LIMIT }]);
    expect(applyGuard('pageLimit', 'conversations:open', ['conv-1', { limit: 60 }], device(), env)).toEqual(['conv-1', { limit: 60 }]);
  });

  it('keeps the caller\'s other options and does not mutate them', () => {
    const opts = { limit: 10_000, taskId: 'task-1' };
    const out = applyGuard('pageLimit', 'conversations:agentTranscript', ['conv-1', opts], device(), env);
    expect(out).toEqual(['conv-1', { limit: REMOTE_PAGE_LIMIT, taskId: 'task-1' }]);
    expect(opts.limit).toBe(10_000);
  });

  it('clamps loadEarlier\'s positional limit and insists on the anchor item', () => {
    expect(applyGuard('pageLimit', 'conversations:loadEarlier', ['conv-1', 'item-9', 9_000], device(), env))
      .toEqual(['conv-1', 'item-9', REMOTE_PAGE_LIMIT]);
    expect(applyGuard('pageLimit', 'conversations:loadEarlier', ['conv-1', 'item-9'], device(), env))
      .toEqual(['conv-1', 'item-9', REMOTE_PAGE_LIMIT]);
    expect(refusal(() => applyGuard('pageLimit', 'conversations:loadEarlier', ['conv-1'], device(), env))).toBe('BAD_ARGS');
  });
});
