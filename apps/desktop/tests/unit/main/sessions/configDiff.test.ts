import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { diffProfiles, globalConfigPath } from '../../../../src/main/sessions/configDiff';
import { addProfile, makeTempHome, writeDefaultProfile, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
beforeEach(() => {
  h = makeTempHome();
});
afterEach(() => {
  h.cleanup();
});

const DEFAULT = { configDir: null };

describe('diffProfiles', () => {
  it('returns [] for identical or missing profiles', async () => {
    expect(await diffProfiles(DEFAULT, { configDir: h.path('.claude-missing') }, h.home)).toEqual([]);
    const spec = { settings: { model: 'opus', permissions: { allow: ['Bash(npm test)'] } }, claudeMd: '# notes', globalConfig: { mcpServers: { linear: {} } } };
    writeDefaultProfile(h.home, spec);
    const work = addProfile(h.home, 'work', spec);
    expect(await diffProfiles(DEFAULT, { configDir: work.configDir }, h.home)).toEqual([]);
    expect(await diffProfiles({ configDir: work.configDir }, { configDir: work.configDir }, h.home)).toEqual([]);
  });

  it('lists every difference as "Label: from → to" without secrets', async () => {
    writeDefaultProfile(h.home, {
      settings: {
        model: 'opus',
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre-secret-command' }] }], Stop: [] },
        permissions: { allow: ['Bash(npm test)', 'Read(*)', 'Edit'] },
        enabledPlugins: { 'formatter@acme-plugins': true, 'linter@acme-plugins': true, 'old@acme-plugins': false },
        outputStyle: 'Explanatory',
      },
      claudeMd: '# personal notes',
      globalConfig: { mcpServers: { linear: { type: 'http', url: 'https://mcp.example.com/linear' }, github: { env: { GITHUB_TOKEN: 'placeholder-not-a-token' } }, sentry: {} } },
    });
    const work = addProfile(h.home, 'work', {
      settings: {
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }] },
        permissions: { allow: ['Read(*)'] },
      },
      policyLimits: { restrictions: {} },
      globalConfig: { mcpServers: { github: {}, linear: {} } },
    });

    const lines = await diffProfiles(DEFAULT, { configDir: work.configDir }, h.home);
    expect(lines).toEqual([
      'Model: opus → default',
      'Hooks: PreToolUse → SessionStart',
      'Allowed permission rules: 3 → 1',
      'CLAUDE.md: present → absent',
      'MCP servers: github, linear, sentry → github, linear',
      'Policy limits: absent → present',
      'Enabled plugins: 2 → 0',
      'Output style: Explanatory → default',
    ]);
    const text = lines.join('\n');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('placeholder-not-a-token');
    expect(text).not.toContain('mcp.example.com');

    // Reverse direction.
    expect((await diffProfiles({ configDir: work.configDir }, DEFAULT, h.home))[0]).toBe('Model: default → opus');
  });

  it('reports same-event hook changes and same-count permission changes', async () => {
    writeDefaultProfile(h.home, { settings: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] }, permissions: { allow: ['Read'] } } });
    const work = addProfile(h.home, 'work', { settings: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'b' }] }] }, permissions: { allow: ['Edit'] } } });
    expect(await diffProfiles(DEFAULT, { configDir: work.configDir }, h.home)).toEqual([
      'Hooks: Stop (different commands)',
      'Allowed permission rules: 1 (different rules)',
    ]);
  });

  it('tolerates unreadable settings and reads MCP servers from the legacy .config.json first (TF 1.1)', async () => {
    const personal = writeDefaultProfile(h.home, { globalConfig: { mcpServers: { notion: {} } } });
    fs.writeFileSync(path.join(personal.dir, 'settings.json'), '{not json');
    const work = addProfile(h.home, 'work', { globalConfig: { mcpServers: { ignored: {} } } });
    fs.writeFileSync(path.join(work.dir, '.config.json'), JSON.stringify({ mcpServers: { notion: {} } }));
    expect(await globalConfigPath(work.configDir, h.home)).toBe(path.join(work.dir, '.config.json'));
    expect(await globalConfigPath(null, h.home)).toBe(h.path('.claude.json'));
    expect(await diffProfiles(DEFAULT, { configDir: work.configDir }, h.home)).toEqual([]);
  });
});
