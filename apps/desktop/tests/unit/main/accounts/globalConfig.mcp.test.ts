// globalConfig (TF 1.1, TF 2 step 4) and mcp listing (ARCHITECTURE §5.14) on temp HOME trees. Placeholder data only.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  globalConfigPaths, identityFromOauthAccount, readGlobalConfig, readProfileFlags, resolveGlobalConfigPath, settingsOverrideSubscription,
} from '../../../../src/main/accounts/globalConfig';
import { listMcpServers, mergeLiveMcpStatus } from '../../../../src/main/accounts/mcp';
import { addProfile, makeCachedUsage, makeTempHome, writeDefaultProfile, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
beforeEach(() => { h = makeTempHome(); });
afterEach(() => h.cleanup());

const writeJson = (p: string, v: unknown) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(v));
};

describe('readGlobalConfig', () => {
  it('default profile reads <home>/.claude.json; custom reads <dir>/.claude.json', async () => {
    const def = writeDefaultProfile(h.home, { account: { email: 'alex@example.com' }, globalConfig: { mcpServers: { pencil: { command: 'x', env: { TOKEN: 'fake' } } } } });
    const work = addProfile(h.home, 'work', { account: { email: 'work@example.com', orgType: 'claude_team', orgName: 'Acme Ltd' } });
    const d = await readGlobalConfig(null, h.home);
    expect(d.path).toBe(path.join(h.home, '.claude.json'));
    expect(d.exists).toBe(true);
    expect(d.oauthAccount?.emailAddress).toBe('alex@example.com');
    expect(d.mcpServerNames).toEqual(['pencil']);
    expect(JSON.stringify(d)).not.toContain('fake');   // values of mcpServers never come back
    const w = await readGlobalConfig(work.dir, h.home);
    expect(w.path).toBe(path.join(work.dir, '.claude.json'));
    expect(w.oauthAccount?.organizationName).toBe('Acme Ltd');
    expect(def.globalConfigPath).toBe(d.path);
  });

  it('legacy <dir>/.config.json wins for both kinds of profile', async () => {
    writeDefaultProfile(h.home, { account: { email: 'new@example.com' } });
    writeJson(h.path('.claude/.config.json'), { oauthAccount: { emailAddress: 'legacy@example.com' } });
    expect((await readGlobalConfig(null, h.home)).oauthAccount?.emailAddress).toBe('legacy@example.com');
    expect(await resolveGlobalConfigPath(null, h.home)).toBe(h.path('.claude/.config.json'));
    const dir = h.path('.claude-work');
    writeJson(path.join(dir, '.claude.json'), { oauthAccount: { emailAddress: 'a@example.com' } });
    writeJson(path.join(dir, '.config.json'), { oauthAccount: { emailAddress: 'b@example.com' } });
    expect((await readGlobalConfig(dir, h.home)).oauthAccount?.emailAddress).toBe('b@example.com');
    expect(globalConfigPaths(dir, h.home)).toEqual({ legacy: path.join(dir, '.config.json'), normal: path.join(dir, '.claude.json') });
  });

  it('missing or corrupt files give exists/empty results without throwing', async () => {
    const missing = await readGlobalConfig(h.path('.claude-none'), h.home);
    expect(missing).toEqual({ path: h.path('.claude-none/.claude.json'), exists: false, mcpServerNames: [] });
    writeFileSync(h.path('.claude.json'), '{ not json');
    expect(await readGlobalConfig(null, h.home)).toEqual({ path: h.path('.claude.json'), exists: true, mcpServerNames: [] });
  });

  it('cachedUsageUtilization keeps fetchedAtMs, accountUuid and the body', async () => {
    const cached = makeCachedUsage('00000000-0000-4000-8000-000000000001', undefined, 1_700_000_000_000);
    writeDefaultProfile(h.home, { globalConfig: { cachedUsageUtilization: cached } });
    const gc = await readGlobalConfig(null, h.home);
    expect(gc.cachedUsageUtilization).toEqual(cached);
  });

  it('identityFromOauthAccount maps strings only', () => {
    expect(identityFromOauthAccount({
      accountUuid: 'acc-1', organizationUuid: 'org-1', emailAddress: 'alex@example.com', displayName: 'alex', organizationName: 'Acme Ltd',
      organizationType: 'claude_team', organizationRole: 'user', organizationRateLimitTier: 'default_team', userRateLimitTier: 'default_claude_max_5x',
      seatTier: 'team_tier_1', workspaceRole: null, hasExtraUsageEnabled: false,
    })).toEqual({
      accountUuid: 'acc-1', organizationUuid: 'org-1', email: 'alex@example.com', displayName: 'alex', organizationName: 'Acme Ltd',
      organizationType: 'claude_team', organizationRole: 'user', organizationRateLimitTier: 'default_team', userRateLimitTier: 'default_claude_max_5x',
      seatTier: 'team_tier_1',
    });
    expect(identityFromOauthAccount({ fullName: 'Alex', emailAddress: 42 })).toEqual({ displayName: 'Alex' });
    expect(identityFromOauthAccount(undefined)).toEqual({});
  });
});

describe('readProfileFlags', () => {
  it('detects plaintext credentials by presence only (even unreadable), overrides and policy limits', async () => {
    const work = addProfile(h.home, 'work', { plaintextCredentials: true, policyLimits: { restrictions: {} }, settings: { apiKeyHelper: '/bin/echo' } });
    chmodSync(path.join(work.dir, '.credentials.json'), 0o000);
    expect(await readProfileFlags(work.dir, h.home)).toEqual({ plaintextCredentials: true, apiKeyOverride: true, policyLimits: true });
    writeDefaultProfile(h.home, { settings: { model: 'opus', env: { ANTHROPIC_MODEL: 'claude-opus-4-5' } } });
    expect(await readProfileFlags(null, h.home)).toEqual({ plaintextCredentials: false, apiKeyOverride: false, policyLimits: false });
  });

  it('settings.json override rules', () => {
    expect(settingsOverrideSubscription({ env: { ANTHROPIC_API_KEY: 'fake-not-a-key' } })).toBe(true);
    expect(settingsOverrideSubscription({ env: { ANTHROPIC_AUTH_TOKEN: 'x' } })).toBe(true);
    expect(settingsOverrideSubscription({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } })).toBe(true);
    expect(settingsOverrideSubscription({ env: { CLAUDE_CODE_USE_BEDROCK: '0' } })).toBe(false);
    expect(settingsOverrideSubscription({ env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'x', ANTHROPIC_SMALL_FAST_MODEL: 'y' } })).toBe(false);
    expect(settingsOverrideSubscription({ apiKeyHelper: '' })).toBe(false);
    expect(settingsOverrideSubscription(null)).toBe(false);
  });
});

describe('listMcpServers', () => {
  it('user + local + project with sources, deduped local > project > user, sorted, no secrets', async () => {
    const cwd = h.path('Projects/harbor');
    const secret = 'https://user:fake-password@mcp.example.com';
    writeDefaultProfile(h.home, {
      globalConfig: {
        mcpServers: { pencil: { command: 'pencil', env: { API_KEY: 'fake-not-a-key' } }, linear: { url: secret }, shared: { command: 'u' } },
        projects: { [cwd]: { mcpServers: { github: { command: 'gh', headers: { Authorization: 'Bearer fake' } }, shared: { command: 'l' } } } },
      },
    });
    writeJson(path.join(cwd, '.mcp.json'), { mcpServers: { playwright: { command: 'npx' }, github: { command: 'p' } } });
    const servers = await listMcpServers({ configDir: null, home: h.home, cwd });
    expect(servers).toEqual([
      { name: 'github', source: 'local' },
      { name: 'linear', source: 'user' },
      { name: 'pencil', source: 'user' },
      { name: 'playwright', source: 'project' },
      { name: 'shared', source: 'local' },
    ]);
    const text = JSON.stringify(servers);
    for (const s of ['fake', 'Bearer', 'npx', 'command', 'url']) expect(text).not.toContain(s);
    expect(await listMcpServers({ configDir: null, home: h.home })).toEqual([
      { name: 'linear', source: 'user' }, { name: 'pencil', source: 'user' }, { name: 'shared', source: 'user' },
    ]);
  });

  it('custom profile reads <configDir>/.claude.json; the legacy .config.json wins; trailing slash on cwd', async () => {
    const work = addProfile(h.home, 'work', { globalConfig: { mcpServers: { playwright: {} }, projects: { '/Users/alex/Projects/tempo': { mcpServers: { tempo: {} } } } } });
    expect(await listMcpServers({ configDir: work.dir, home: h.home })).toEqual([{ name: 'playwright', source: 'user' }]);
    expect(await listMcpServers({ configDir: work.dir, home: h.home, cwd: '/Users/alex/Projects/tempo/', readFile: async (p) => {
      const { readFile } = await import('node:fs/promises');
      if (p.startsWith('/Users/alex/Projects')) return null;
      return readFile(p, 'utf8').catch(() => null);
    } })).toEqual([{ name: 'playwright', source: 'user' }, { name: 'tempo', source: 'local' }]);
    writeJson(path.join(work.dir, '.config.json'), { mcpServers: { legacy: {} } });
    expect(await listMcpServers({ configDir: work.dir, home: h.home })).toEqual([{ name: 'legacy', source: 'user' }]);
  });

  it('tolerates missing files, bad JSON, arrays and a throwing reader', async () => {
    expect(await listMcpServers({ configDir: h.path('.claude-none'), home: h.home, cwd: h.path('nowhere') })).toEqual([]);
    writeFileSync(h.path('.claude.json'), JSON.stringify({ mcpServers: ['a', 'b'] }));
    expect(await listMcpServers({ configDir: null, home: h.home })).toEqual([]);
    expect(await listMcpServers({ configDir: null, home: h.home, cwd: '/x', readFile: async () => { throw new Error('EACCES'); } })).toEqual([]);
  });
});

describe('mergeLiveMcpStatus', () => {
  it('sets status on known names, appends live-only names by prefix, drops unknown statuses, does not mutate', () => {
    const servers = [{ name: 'github', source: 'local' as const }, { name: 'linear', source: 'user' as const, status: 'pending' as const }];
    const merged = mergeLiveMcpStatus(servers, [
      { name: 'github', status: 'connected' }, { name: 'linear', status: 'weird' }, { name: 'plugin:figma', status: 'needs-auth' },
      { name: 'claude.ai Gmail', status: 'failed' }, { name: 'other' }, { status: 'connected' }, null,
    ]);
    expect(merged).toEqual([
      { name: 'github', source: 'local', status: 'connected' },
      { name: 'linear', source: 'user' },
      { name: 'plugin:figma', source: 'plugin', status: 'needs-auth' },
      { name: 'claude.ai Gmail', source: 'claude.ai', status: 'failed' },
      { name: 'other', source: 'unknown' },
    ]);
    expect(servers[1].status).toBe('pending');
    expect(mergeLiveMcpStatus(servers, { not: 'an array' })).toEqual(servers);
  });
});
