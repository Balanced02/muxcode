// Copilot binary resolution: MUXCODE_COPILOT_BIN, then a custom path, then PATH `copilot`. An env binary that cannot run falls
// back to nothing. A binary under a Copilot home is allowed. `--version` is the first x.y.z, read with a scratch COPILOT_HOME.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import {
  COPILOT_AGENT_ARGS, COPILOT_PATH_NOT_SEARCHED, findSystemCopilot, parseCopilotVersion, resolveCopilotBinaryWith, runCopilotVersion,
  type CopilotBinaryDeps,
} from '../../../../src/main/copilot/binary';
import { FAKE_GROK_BIN, makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const settings = (patch: Partial<AppSettings> = {}) => ({ ...patch }) as AppSettings;
const FAKE_COPILOT_BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-copilot.mjs');

function deps(o: {
  files?: Record<string, string>; env?: Record<string, string>; pathEnv?: string; versions?: Record<string, string | null>;
  searchPath?: boolean;
} = {}) {
  const files = o.files ?? {};
  const versioned: string[] = [];
  const d: CopilotBinaryDeps = {
    env: o.env ?? {},
    pathEnv: o.pathEnv ?? '/usr/bin:/opt/homebrew/bin',
    home: HOME,
    isExecutable: (p) => p in files,
    realpath: (p) => files[p] ?? null,
    version: async (bin) => {
      versioned.push(bin);
      return o.versions && bin in o.versions ? o.versions[bin]! : '1.0.0';
    },
    cwd: '/work',
    ...(o.searchPath !== undefined ? { searchPath: o.searchPath } : {}),
  };
  return { d, versioned };
}

describe('parseCopilotVersion', () => {
  it('takes the first x.y.z from a banner, a short line, or a bare triple', () => {
    expect(parseCopilotVersion('GitHub Copilot CLI 1.0.0 (fake)\n')).toBe('1.0.0');
    expect(parseCopilotVersion('copilot 1.2.3\n')).toBe('1.2.3');
    expect(parseCopilotVersion('1.0.0')).toBe('1.0.0');
    expect(parseCopilotVersion('no version here')).toBeNull();
    expect(parseCopilotVersion('')).toBeNull();
  });
});

describe('the argv', () => {
  it('is exactly --acp --stdio', () => {
    expect(COPILOT_AGENT_ARGS).toEqual(['--acp', '--stdio']);
  });
});

describe('resolveCopilotBinaryWith', () => {
  it('MUXCODE_COPILOT_BIN wins and the PATH is not looked at', async () => {
    const { d, versioned } = deps({
      env: { MUXCODE_COPILOT_BIN: 'bin/copilot' },
      files: { '/work/bin/copilot': '/opt/copilot' },
      pathEnv: '/opt/homebrew/bin',
    });
    const info = await resolveCopilotBinaryWith(settings(), d);
    expect(info).toEqual({ path: '/opt/copilot', version: '1.0.0', source: 'env' });
    expect(versioned).toEqual(['/opt/copilot']);
  });

  it('an env binary that cannot run falls back to nothing, never the PATH', async () => {
    const { d, versioned } = deps({
      env: { MUXCODE_COPILOT_BIN: '/missing/copilot' },
      files: { '/opt/homebrew/bin/copilot': '/opt/homebrew/bin/copilot' },
    });
    const info = await resolveCopilotBinaryWith(settings(), d);
    expect(info.path).toBe('');
    expect(info.source).toBe('env');
    expect(info.warning).toContain('will not look on the PATH');
    expect(versioned).toEqual([]);
  });

  it('a custom path, then the PATH copilot, including one that lives under a Copilot home', async () => {
    const custom = deps({
      files: { '/opt/custom/copilot': '/opt/custom/copilot', '/opt/homebrew/bin/copilot': '/opt/homebrew/bin/copilot' },
      versions: { '/opt/custom/copilot': '2.0.0', '/opt/homebrew/bin/copilot': '1.0.0' },
    });
    const chosen = await resolveCopilotBinaryWith(settings({ copilotBinary: 'custom', customCopilotBinaryPath: '/opt/custom/copilot' }), custom.d);
    expect(chosen).toMatchObject({ path: '/opt/custom/copilot', version: '2.0.0', source: 'custom', systemPath: '/opt/homebrew/bin/copilot', systemVersion: '1.0.0' });

    const onPath = deps({ files: { '/Users/alex/.copilot/bin/copilot': '/Users/alex/.copilot/bin/copilot' }, pathEnv: '/Users/alex/.copilot/bin' });
    const homeBin = await resolveCopilotBinaryWith(settings(), onPath.d);
    expect(homeBin).toMatchObject({ path: '/Users/alex/.copilot/bin/copilot', source: 'system' });
  });

  it('a custom choice without an absolute path falls back to the PATH with a warning', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/copilot': '/opt/real' } });
    const info = await resolveCopilotBinaryWith(settings({ copilotBinary: 'custom', customCopilotBinaryPath: 'copilot' }), d);
    expect(info).toMatchObject({ path: '/opt/real', source: 'system' });
    expect(info.warning).toContain('No custom copilot binary path');
  });

  it('nothing found names the install; a home that is not the OS user\'s does not search the PATH', async () => {
    const none = await resolveCopilotBinaryWith(settings(), deps().d);
    expect(none).toMatchObject({ path: '', version: null, source: 'system' });
    expect(none.warning).toContain('No copilot was found');

    const hidden = await resolveCopilotBinaryWith(settings(), deps({ searchPath: false, files: { '/opt/homebrew/bin/copilot': '/opt/real' } }).d);
    expect(hidden.path).toBe('');
    expect(hidden.warning).toBe(COPILOT_PATH_NOT_SEARCHED);
  });

  it('findSystemCopilot returns the first executable realpath', () => {
    expect(findSystemCopilot({
      pathEnv: 'relative:/opt/a:/opt/a:/opt/b',
      isExecutable: (p) => p === '/opt/b/copilot',
      realpath: (p) => (p === '/opt/b/copilot' ? '/opt/b/copilot-real' : null),
    })).toEqual({ path: '/opt/b/copilot-real' });
  });
});

describe('copilot --version', () => {
  it('reads fake-copilot and leaves the scratch home unwritten', async () => {
    const root = makeTempDir('mcpv-');
    const scratch = path.join(root, 'scratch');
    const version = await runCopilotVersion(FAKE_COPILOT_BIN, {
      PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`,
      HOME,
      GH_TOKEN: 'bait-not-a-token',
      COPILOT_HOME: '/tmp/bait',
    }, HOME, scratch);
    expect(version).toBe('1.0.0');
    const { existsSync } = await import('node:fs');
    expect(existsSync(scratch)).toBe(false);
    expect(existsSync(path.join(HOME, '.copilot'))).toBe(false);
  });
});
