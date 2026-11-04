// Codex binary resolution: MUXCODE_CODEX_BIN, then a custom path, then PATH `codex`. An env binary that cannot run falls back to nothing.
// `--version` prints `codex-cli 0.166.0` and is read with a scratch CODEX_HOME.
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import {
  CODEX_PATH_NOT_SEARCHED, codexVersionEnv, findSystemCodex, parseCodexVersion, resolveCodexBinary, resolveCodexBinaryWith, runCodexVersion,
  type CodexBinaryDeps,
} from '../../../../src/main/codex/binary';
import { makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const settings = (patch: Partial<AppSettings> = {}) => ({ ...patch }) as AppSettings;

function deps(o: {
  files?: Record<string, string>; env?: Record<string, string>; pathEnv?: string; versions?: Record<string, string | null>;
  searchPath?: boolean;
} = {}) {
  const files = o.files ?? {};
  const versioned: string[] = [];
  const d: CodexBinaryDeps = {
    env: o.env ?? {},
    pathEnv: o.pathEnv ?? '/usr/bin:/opt/homebrew/bin',
    home: HOME,
    isExecutable: (p) => p in files,
    realpath: (p) => files[p] ?? null,
    version: async (bin) => {
      versioned.push(bin);
      return o.versions && bin in o.versions ? o.versions[bin]! : '0.166.0';
    },
    cwd: '/work',
    ...(o.searchPath !== undefined ? { searchPath: o.searchPath } : {}),
  };
  return { d, versioned };
}

describe('parseCodexVersion', () => {
  it('reads the banner', () => {
    expect(parseCodexVersion('codex-cli 0.166.0\n')).toBe('0.166.0');
    expect(parseCodexVersion('no version here')).toBeNull();
    expect(parseCodexVersion('')).toBeNull();
  });
});

describe('resolveCodexBinaryWith', () => {
  it('MUXCODE_CODEX_BIN wins and the PATH is not looked at', async () => {
    const { d, versioned } = deps({ env: { MUXCODE_CODEX_BIN: 'bin/codex' }, files: { '/work/bin/codex': '/opt/codex' }, pathEnv: '/opt/homebrew/bin' });
    expect(await resolveCodexBinaryWith(settings(), d)).toEqual({ path: '/opt/codex', version: '0.166.0', source: 'env' });
    expect(versioned).toEqual(['/opt/codex']);
  });

  it('an env binary that cannot run falls back to nothing, never the PATH', async () => {
    const { d, versioned } = deps({ env: { MUXCODE_CODEX_BIN: '/missing/codex' }, files: { '/opt/homebrew/bin/codex': '/opt/homebrew/bin/codex' } });
    const info = await resolveCodexBinaryWith(settings(), d);
    expect(info).toMatchObject({ path: '', source: 'env' });
    expect(info.warning).toContain('will not look on the PATH');
    expect(versioned).toEqual([]);
  });

  it('a custom path comes before the PATH codex', async () => {
    const { d } = deps({
      files: { '/opt/custom/codex': '/opt/custom/codex', '/opt/homebrew/bin/codex': '/opt/homebrew/bin/codex' },
      versions: { '/opt/custom/codex': '0.170.0', '/opt/homebrew/bin/codex': '0.166.0' },
    });
    const chosen = await resolveCodexBinaryWith(settings({ codexBinary: 'custom', customCodexBinaryPath: '/opt/custom/codex' }), d);
    expect(chosen).toMatchObject({ path: '/opt/custom/codex', version: '0.170.0', source: 'custom', systemPath: '/opt/homebrew/bin/codex', systemVersion: '0.166.0' });
  });

  it('a custom choice without an absolute path falls back to the PATH with a warning', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/codex': '/opt/real' } });
    const info = await resolveCodexBinaryWith(settings({ codexBinary: 'custom', customCodexBinaryPath: 'codex' }), d);
    expect(info).toMatchObject({ path: '/opt/real', source: 'system' });
    expect(info.warning).toContain('No custom codex binary path');
  });

  it('nothing found says so; a home that is not the OS user\'s does not search the PATH', async () => {
    const none = await resolveCodexBinaryWith(settings(), deps().d);
    expect(none).toMatchObject({ path: '', version: null, source: 'system' });
    expect(none.warning).toContain('No codex was found');
    const hidden = await resolveCodexBinaryWith(settings(), deps({ searchPath: false, files: { '/opt/homebrew/bin/codex': '/opt/real' } }).d);
    expect(hidden.path).toBe('');
    expect(hidden.warning).toBe(CODEX_PATH_NOT_SEARCHED);
  });

  it('findSystemCodex returns the first executable realpath', () => {
    expect(findSystemCodex({
      pathEnv: 'relative:/opt/a:/opt/a:/opt/b',
      isExecutable: (p) => p === '/opt/b/codex',
      realpath: (p) => (p === '/opt/b/codex' ? '/opt/b/codex-real' : null),
    })).toEqual({ path: '/opt/b/codex-real' });
  });
});

describe('resolveCodexBinary', () => {
  it('a temp home gets no codex from the PATH', async () => {
    const root = makeTempDir('mcxb-');
    const fake = path.join(root, 'codex');
    writeFileSync(fake, '#!/bin/sh\necho codex-cli 0.166.0\n');
    chmodSync(fake, 0o755);
    const info = await resolveCodexBinary(settings(), { baseEnv: { PATH: root }, home: root, scratchHome: path.join(root, 'scratch') });
    expect(info.path).toBe('');
    expect(info.warning).toBe(CODEX_PATH_NOT_SEARCHED);
  });
});

describe('codex --version', () => {
  it('runs with the scratch home, none of the parent\'s keys, and leaves the scratch home unwritten', async () => {
    const root = makeTempDir('mcxv-');
    const scratch = path.join(root, 'scratch');
    const seen = path.join(root, 'seen');
    const fake = path.join(root, 'codex');
    writeFileSync(fake, `#!/bin/sh\nprintf '%s|%s' "$CODEX_HOME" "$OPENAI_API_KEY" > '${seen}'\necho codex-cli 0.166.0\n`);
    chmodSync(fake, 0o755);
    const base = { PATH: '/usr/bin:/bin', HOME, OPENAI_API_KEY: 'bait-not-a-key', CODEX_HOME: '/tmp/bait' };
    expect(codexVersionEnv(base, HOME, scratch).CODEX_HOME).toBe(scratch);
    expect(await runCodexVersion(fake, base, HOME, scratch)).toBe('0.166.0');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(seen, 'utf8')).toBe(`${scratch}|`);
    expect(existsSync(scratch)).toBe(false);
  });
});
