// Adversarial review tests for sessions/configDiff.ts (hostile file shapes, dirs where files are expected, exact config dirs).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { diffProfiles } from '../../../../src/main/sessions/configDiff';
import { addProfile, makeTempHome, writeDefaultProfile, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
beforeEach(() => {
  h = makeTempHome();
});
afterEach(() => {
  h.cleanup();
});

describe('diffProfiles adversarial', () => {
  it('treats wrong-typed settings and global config values as empty', async () => {
    writeDefaultProfile(h.home, {
      settings: { model: 42, hooks: ['PreToolUse'], permissions: { allow: 'Bash(*)' }, enabledPlugins: [true, true], outputStyle: {} },
      globalConfig: { mcpServers: ['linear'] },
    });
    const work = addProfile(h.home, 'work', {});
    expect(await diffProfiles({ configDir: null }, { configDir: work.configDir }, h.home)).toEqual([]);
  });

  it('a JSON array or null settings file, and directories named like the files, count as absent', async () => {
    const personal = writeDefaultProfile(h.home, {});
    fs.writeFileSync(path.join(personal.dir, 'settings.json'), '[1,2,3]');
    fs.mkdirSync(path.join(personal.dir, 'CLAUDE.md'));
    fs.mkdirSync(path.join(personal.dir, 'policy-limits.json'));
    fs.writeFileSync(h.path('.claude.json'), 'null');
    const work = addProfile(h.home, 'work', {});
    expect(await diffProfiles({ configDir: null }, { configDir: work.configDir }, h.home)).toEqual([]);
  });

  it('the default profile reads <home>/.claude.json, a custom one reads <dir>/.claude.json (never mixed)', async () => {
    writeDefaultProfile(h.home, { globalConfig: { mcpServers: { pencil: {} } } });
    const work = addProfile(h.home, 'work', { globalConfig: { mcpServers: { playwright: {} } } });
    // A stray .claude.json inside ~/.claude must not be used for the default profile.
    fs.writeFileSync(h.path('.claude', '.claude.json'), JSON.stringify({ mcpServers: { playwright: {} } }));
    expect(await diffProfiles({ configDir: null }, { configDir: work.configDir }, h.home)).toEqual(['MCP servers: pencil → playwright']);
    // An explicit configDir equal to <home>/.claude is a different identity: its global config is <home>/.claude/.claude.json.
    expect(await diffProfiles({ configDir: null }, { configDir: h.path('.claude') }, h.home)).toEqual(['MCP servers: pencil → playwright']);
  });

  it('never outputs hook commands, rule text, plugin names or MCP details, whatever the names contain', async () => {
    writeDefaultProfile(h.home, {
      settings: {
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'curl https://hooks.example.com/token=placeholder' }] }] },
        permissions: { allow: ['Bash(deploy --token placeholder)'] },
        enabledPlugins: { 'private-plugin@acme-internal': true },
      },
      globalConfig: { mcpServers: { linear: { headers: { Authorization: 'Bearer placeholder' }, args: ['--key', 'placeholder'] } } },
    });
    const work = addProfile(h.home, 'work', {});
    const text = (await diffProfiles({ configDir: null }, { configDir: work.configDir }, h.home)).join('\n');
    for (const leak of ['curl', 'hooks.example.com', 'deploy', 'placeholder', 'private-plugin', 'acme-internal', 'Bearer', '--key']) {
      expect(text).not.toContain(leak);
    }
    expect(text).toContain('MCP servers: linear → none');
  });
});
