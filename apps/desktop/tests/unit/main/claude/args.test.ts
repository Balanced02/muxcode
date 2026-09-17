// argv builders (ARCHITECTURE §5.3, TF 5.2, 5.6).
import { describe, expect, it } from 'vitest';
import { commandsProbeArgs, oneShotArgs, probeArgs, sessionArgs, terminalArgs } from '../../../../src/main/claude/args';

const SYSTEM_PROMPT_FLAGS = /system-prompt/;

describe('sessionArgs', () => {
  it('minimal: stream-json, stdio permission tool, explicit permission mode', () => {
    expect(sessionArgs({ permissionMode: 'default' })).toEqual([
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio',
      '--permission-mode', 'default',
    ]);
  });

  it('new session with everything', () => {
    expect(sessionArgs({
      model: 'sonnet', permissionMode: 'acceptEdits', sessionId: '11111111-2222-4333-8444-555555555555', includePartialMessages: true,
      settings: { autoContinueAtUsageLimit: false, env: { A: 'b c' } }, addDirs: ['/Users/alex/Projects/harbor-docs', '/Users/alex/shared dir'],
    })).toEqual([
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio',
      '--permission-mode', 'acceptEdits', '--model', 'sonnet', '--session-id', '11111111-2222-4333-8444-555555555555',
      '--include-partial-messages', '--settings', '{"autoContinueAtUsageLimit":false,"env":{"A":"b c"}}',
      '--add-dir', '/Users/alex/Projects/harbor-docs', '--add-dir', '/Users/alex/shared dir',
    ]);
  });

  it('cross-account fork (TF 3.5)', () => {
    expect(sessionArgs({
      permissionMode: 'plan', model: 'opus', resume: '/Users/alex/.claude/projects/-Users-alex-Projects-harbor/aaaa.jsonl',
      forkSession: true, sessionId: 'bbbbbbbb-2222-4333-8444-555555555555',
    })).toEqual([
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio',
      '--permission-mode', 'plan', '--model', 'opus', '--resume', '/Users/alex/.claude/projects/-Users-alex-Projects-harbor/aaaa.jsonl',
      '--fork-session', '--session-id', 'bbbbbbbb-2222-4333-8444-555555555555',
    ]);
  });

  it('same-profile resume without a new id', () => {
    expect(sessionArgs({ permissionMode: 'bypassPermissions', resume: 'aaaa' }).slice(7)).toEqual(['--permission-mode', 'bypassPermissions', '--resume', 'aaaa']);
  });

  it('always passes --permission-mode, never a system prompt flag', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const) {
      const a = sessionArgs({ permissionMode: mode, model: 'haiku' });
      expect(a[a.indexOf('--permission-mode') + 1]).toBe(mode);
      expect(a.join(' ')).not.toMatch(SYSTEM_PROMPT_FLAGS);
    }
  });

  it('rejects --session-id with --resume but without --fork-session (TF 3.4)', () => {
    expect(() => sessionArgs({ permissionMode: 'default', resume: 'a', sessionId: 'b' })).toThrow(/forkSession/);
  });

  it('the bypass availability GATE is pushed ONLY when in bypass AND the opt-in is on, and never the bare flag', () => {
    // bypass + allowBypass -> the gate flag (never the bare --dangerously-skip-permissions), right after --permission-mode.
    const withGate = sessionArgs({ permissionMode: 'bypassPermissions', allowBypass: true, sessionId: 'aaaa' });
    expect(withGate).toContain('--allow-dangerously-skip-permissions');
    expect(withGate).not.toContain('--dangerously-skip-permissions');
    expect(withGate[withGate.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(withGate.indexOf('--allow-dangerously-skip-permissions')).toBe(withGate.indexOf('--permission-mode') + 2);

    // bypass but the opt-in is off / missing -> no gate flag (the session still runs, just without the flag).
    expect(sessionArgs({ permissionMode: 'bypassPermissions', allowBypass: false })).not.toContain('--allow-dangerously-skip-permissions');
    expect(sessionArgs({ permissionMode: 'bypassPermissions' })).not.toContain('--allow-dangerously-skip-permissions');

    // allowBypass with any non-bypass mode -> no gate flag (the flag rides only with bypassPermissions).
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const) {
      expect(sessionArgs({ permissionMode: mode, allowBypass: true })).not.toContain('--allow-dangerously-skip-permissions');
    }
  });
});

describe('probeArgs', () => {
  it('stream-json, no MCP servers, no model, no persistence flags needed', () => {
    expect(probeArgs()).toEqual([
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    ]);
    expect(JSON.parse(probeArgs()[7])).toEqual({ mcpServers: {} });
  });
});

describe('commandsProbeArgs', () => {
  it('the probe args, all hooks off, then an --add-dir per project folder in order (TF 5.6)', () => {
    expect(commandsProbeArgs({ addDirs: [] })).toEqual([...probeArgs(), '--settings', '{"disableAllHooks":true}']);
    expect(commandsProbeArgs({ addDirs: ['/Users/alex/Projects/harbor/packages/app', '/Users/alex/Projects/harbor'] }).slice(probeArgs().length)).toEqual([
      '--settings', '{"disableAllHooks":true}', '--add-dir', '/Users/alex/Projects/harbor/packages/app', '--add-dir', '/Users/alex/Projects/harbor',
    ]);
    expect(commandsProbeArgs({ addDirs: [] })).not.toContain('--permission-mode');   // initialize only: no session, no model call
  });
});

describe('Claude in Chrome (TF 5.13)', () => {
  it('a session passes --chrome last when on and nothing when off; a Claude terminal passes it before the settings', () => {
    const on = sessionArgs({ permissionMode: 'default', sessionId: 'aaaa', addDirs: ['/Users/alex/Projects/harbor-docs'], chrome: true });
    expect(on.slice(-3)).toEqual(['--add-dir', '/Users/alex/Projects/harbor-docs', '--chrome']);
    expect(sessionArgs({ permissionMode: 'default', chrome: false })).not.toContain('--chrome');
    expect(sessionArgs({ permissionMode: 'default' }).join(' ')).not.toMatch(/chrome/);
    expect(terminalArgs({ resume: 'aaaa', chrome: true })).toEqual(['--resume', 'aaaa', '--chrome', '--settings', '{"autoContinueAtUsageLimit":false}']);
    expect(terminalArgs({ resume: 'aaaa', chrome: false }).join(' ')).not.toMatch(/chrome/);
    // probes and one-shot turns never wire Chrome
    expect([...probeArgs(), ...oneShotArgs({ model: 'haiku' }), ...commandsProbeArgs({ addDirs: [] })].join(' ')).not.toMatch(/chrome/);
  });
});

describe('terminalArgs', () => {
  it('always injects autoContinueAtUsageLimit:false (TF 4.8)', () => {
    expect(terminalArgs({})).toEqual(['--settings', '{"autoContinueAtUsageLimit":false}']);
    expect(terminalArgs({ resume: 'aaaa', forkSession: true, sessionId: 'bbbb', model: 'sonnet', permissionMode: 'acceptEdits' })).toEqual([
      '--resume', 'aaaa', '--fork-session', '--session-id', 'bbbb', '--model', 'sonnet', '--permission-mode', 'acceptEdits',
      '--settings', '{"autoContinueAtUsageLimit":false}',
    ]);
    expect(terminalArgs({ sessionId: 'cccc' })).toEqual(['--session-id', 'cccc', '--settings', '{"autoContinueAtUsageLimit":false}']);
  });

  it('never stream-json / print mode, never a system prompt flag', () => {
    const a = terminalArgs({ resume: 'x', model: 'm', permissionMode: 'plan' }).join(' ');
    expect(a).not.toMatch(/stream-json|--print|-p\b|system-prompt/);
    expect(() => terminalArgs({ resume: 'a', sessionId: 'b' })).toThrow(/forkSession/);
  });

  it('carries the bypass gate flag only for a bypass Claude terminal with the opt-in on', () => {
    const withGate = terminalArgs({ sessionId: 'cccc', permissionMode: 'bypassPermissions', allowBypass: true });
    expect(withGate).toContain('--allow-dangerously-skip-permissions');
    expect(withGate).not.toContain('--dangerously-skip-permissions');
    expect(withGate[withGate.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(terminalArgs({ permissionMode: 'bypassPermissions', allowBypass: false })).not.toContain('--allow-dangerously-skip-permissions');
    expect(terminalArgs({ permissionMode: 'acceptEdits', allowBypass: true })).not.toContain('--allow-dangerously-skip-permissions');
  });
});

describe('oneShotArgs', () => {
  it('matches the contract exactly', () => {
    expect(oneShotArgs({ model: 'sonnet' })).toEqual([
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--no-session-persistence', '--max-turns', '1',
      '--permission-mode', 'plan', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--model', 'sonnet',
    ]);
    expect(oneShotArgs({ model: 'haiku' }).join(' ')).not.toMatch(SYSTEM_PROMPT_FLAGS);
  });
});
