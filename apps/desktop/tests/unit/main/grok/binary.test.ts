// Grok binary resolution (ARCHITECTURE §5.3b, D24, D30, TF 10.1): the order, the refusal of a Grok home's managed copy, the version
// warning, and `--version` run against fake-grok with a scratch GROK_HOME.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import {
  GROK_AGENT_ARGS, GROK_PATH_NOT_SEARCHED, GROK_TESTED_VERSION, findSystemGrok, grokVersionEnv, isGrokHomeBin, parseGrokVersion,
  resolveGrokBinaryWith, runGrokVersion, type GrokBinaryDeps,
} from '../../../../src/main/grok/binary';
import { FAKE_GROK_BIN, GROK_COMPAT_CELLS, makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const NPM_NATIVE = '/opt/homebrew/lib/node_modules/@xai-official/grok/bin/grok-native';
const settings = (patch: Partial<AppSettings> = {}) => ({ ...patch }) as AppSettings;

/** A fake filesystem: executables and their realpaths. */
function deps(o: {
  files?: Record<string, string>; env?: Record<string, string>; pathEnv?: string; versions?: Record<string, string | null>; grokHomes?: string[];
  searchPath?: boolean;
} = {}) {
  const files = o.files ?? {};
  const versioned: string[] = [];
  const d: GrokBinaryDeps = {
    env: o.env ?? {},
    pathEnv: o.pathEnv ?? '/usr/bin:/opt/homebrew/bin:/usr/local/bin',
    home: HOME,
    grokHomes: o.grokHomes,
    isExecutable: (p) => p in files,
    realpath: (p) => files[p] ?? null,
    version: async (bin) => {
      versioned.push(bin);
      return o.versions && bin in o.versions ? o.versions[bin]! : GROK_TESTED_VERSION;
    },
    cwd: '/work',
    ...(o.searchPath !== undefined ? { searchPath: o.searchPath } : {}),
  };
  return { d, versioned };
}

describe('parseGrokVersion', () => {
  it.each([
    ['grok 1.0.77 (1474f9cbdd91)\n', '1.0.77'],
    ['grok 1.0.77 (fake)\n', '1.0.77'],
    ['  grok 1.1.0\n', '1.1.0'],
    ['grok 10.20.300-beta', '10.20.300'],
    ['1.0.77', null],
    ['Grok 1.0.77', null],
    ['grok version 1.0.77', null],
    ['', null],
  ])('%j -> %j', (stdout, version) => {
    expect(parseGrokVersion(stdout)).toBe(version);
  });
});

describe('the managed copy in a Grok home', () => {
  it.each([
    ['/Users/alex/.grok/bin/grok', true],
    ['/Users/alex/.grok/bin/grok-1.0.77', true],
    ['/Users/alex/.grok-work/bin/grok', true],
    ['/Volumes/x/custom-home/bin/grok', true],          // an exported GROK_HOME
    ['/Volumes/x/custom-home/bin/../bin/grok', true],
    [NPM_NATIVE, false],
    ['/opt/homebrew/bin/grok', false],
    ['/Users/alex/.grok/grok', false],
  ])('%s -> %s', (p, managed) => {
    expect(isGrokHomeBin(p, ['/Volumes/x/custom-home/'])).toBe(managed);
  });
});

describe('resolveGrokBinaryWith', () => {
  it('MUXCODE_GROK_BIN wins (relative to cwd), and the PATH is not even looked at', async () => {
    const { d, versioned } = deps({ env: { MUXCODE_GROK_BIN: 'tests/fixtures/fake-grok.mjs' }, files: { '/opt/homebrew/bin/grok': NPM_NATIVE } });
    const info = await resolveGrokBinaryWith(settings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/grok' }), d);
    expect(info).toEqual({ path: '/work/tests/fixtures/fake-grok.mjs', version: GROK_TESTED_VERSION, source: 'env' });
    expect(versioned).toEqual(['/work/tests/fixtures/fake-grok.mjs']);
  });

  it('a MUXCODE_GROK_BIN inside a Grok home is refused, with no fallback to a real grok', async () => {
    const { d, versioned } = deps({ env: { MUXCODE_GROK_BIN: '/Users/alex/.grok/bin/grok' }, files: { '/opt/homebrew/bin/grok': NPM_NATIVE } });
    const info = await resolveGrokBinaryWith(settings(), d);
    expect(info.path).toBe('');
    expect(info.source).toBe('env');
    expect(info.warning).toMatch(/inside a Grok home/);
    expect(versioned).toEqual([]);
  });

  it('then the custom path, with the system install reported beside it', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/grok': NPM_NATIVE }, versions: { '/opt/grok-native': '1.0.70' } });
    const info = await resolveGrokBinaryWith(settings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/grok-native' }), d);
    expect(info).toMatchObject({ path: '/opt/grok-native', source: 'custom', version: '1.0.70', systemPath: NPM_NATIVE, systemVersion: GROK_TESTED_VERSION });
    expect(info.warning).toMatch(/tested with Grok 1\.0\.77; this grok is 1\.0\.70/);
  });

  it('a custom path in a Grok home (lexically or by realpath) is refused and the PATH is used', async () => {
    for (const custom of ['/Users/alex/.grok/bin/grok', '/opt/link-to-managed']) {
      const { d } = deps({ files: { '/opt/homebrew/bin/grok': NPM_NATIVE, '/opt/link-to-managed': '/Users/alex/.grok/bin/grok-1.0.77' } });
      const info = await resolveGrokBinaryWith(settings({ grokBinary: 'custom', customGrokBinaryPath: custom }), d);
      expect(info.path).toBe(NPM_NATIVE);
      expect(info.source).toBe('system');
      expect(info.warning).toMatch(/inside a Grok home/);
    }
  });

  it('a custom choice without an absolute path falls back to the PATH with a warning', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/grok': NPM_NATIVE } });
    const info = await resolveGrokBinaryWith(settings({ grokBinary: 'custom', customGrokBinaryPath: 'grok' }), d);
    expect(info).toMatchObject({ path: NPM_NATIVE, source: 'system' });
    expect(info.warning).toMatch(/No custom grok binary path/);
  });

  it('the PATH grok is pinned by realpath to grok-native', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/grok': NPM_NATIVE } });
    expect(await resolveGrokBinaryWith(settings(), d)).toEqual({
      path: NPM_NATIVE, version: GROK_TESTED_VERSION, source: 'system', systemPath: NPM_NATIVE, systemVersion: GROK_TESTED_VERSION,
    });
  });

  it('skips $GROK_HOME/bin/grok and anything that is not grok-native, in PATH order', async () => {
    const { d } = deps({
      pathEnv: '/Users/alex/.grok/bin:relative/bin::/Volumes/x/h/bin:/usr/local/bin:/opt/homebrew/bin',
      grokHomes: ['/Volumes/x/h'],
      files: {
        '/Users/alex/.grok/bin/grok': '/Users/alex/.grok/bin/grok-1.0.77',
        '/Volumes/x/h/bin/grok': '/Volumes/x/h/bin/grok-1.0.77',
        '/usr/local/bin/grok': '/usr/local/lib/some-wrapper.sh',
        '/opt/homebrew/bin/grok': NPM_NATIVE,
      },
    });
    const found = findSystemGrok(d);
    expect(found.path).toBe(NPM_NATIVE);
    expect(found.skipped).toEqual([
      "/Users/alex/.grok/bin/grok is a Grok home's managed copy",
      "/Volumes/x/h/bin/grok is a Grok home's managed copy",
      "/usr/local/bin/grok resolves to /usr/local/lib/some-wrapper.sh, not the npm package's grok-native",
    ]);
  });

  it('a PATH grok that links into a Grok home is refused', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/grok': '/Users/alex/.grok/bin/grok-native' } });
    const info = await resolveGrokBinaryWith(settings(), d);
    expect(info.path).toBe('');
    expect(info.warning).toMatch(/No grok-native was found on the login-shell PATH \(\/opt\/homebrew\/bin\/grok is a Grok home's managed copy\)/);
  });

  it('nothing found: path empty, version null, a warning naming the install', async () => {
    const { d, versioned } = deps();
    const info = await resolveGrokBinaryWith(settings(), d);
    expect(info).toMatchObject({ path: '', version: null, source: 'system' });
    expect(info.warning).toMatch(/npm i -g @xai-official\/grok/);
    expect(versioned).toEqual([]);
  });

  it('searchPath false (a home that is not the OS user\'s): the PATH is never searched or run; the env and custom binaries still are', async () => {
    const files = { '/opt/homebrew/bin/grok': NPM_NATIVE, '/opt/grok/grok-native': '/opt/grok/grok-native' };
    const off = deps({ files, searchPath: false });
    expect(await resolveGrokBinaryWith(settings(), off.d)).toEqual({ path: '', version: null, source: 'system', warning: GROK_PATH_NOT_SEARCHED });
    expect(off.versioned).toEqual([]);
    const env = deps({ files, searchPath: false, env: { MUXCODE_GROK_BIN: '/opt/grok/grok-native' } });
    expect(await resolveGrokBinaryWith(settings(), env.d)).toEqual({ path: '/opt/grok/grok-native', version: GROK_TESTED_VERSION, source: 'env' });
    const custom = deps({ files, searchPath: false });
    expect(await resolveGrokBinaryWith(settings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/grok/grok-native' }), custom.d)).toEqual({
      path: '/opt/grok/grok-native', version: GROK_TESTED_VERSION, source: 'custom',
    });
    expect([...env.versioned, ...custom.versioned]).toEqual(['/opt/grok/grok-native', '/opt/grok/grok-native']);   // never the PATH's
    // searchPath true (the default) finds and versions the PATH's grok-native, as before.
    expect((await resolveGrokBinaryWith(settings(), deps({ files, searchPath: true }).d)).path).toBe(NPM_NATIVE);
  });

  it('a version that cannot be read warns', async () => {
    const { d } = deps({ files: { '/opt/homebrew/bin/grok': NPM_NATIVE }, versions: { [NPM_NATIVE]: null } });
    const info = await resolveGrokBinaryWith(settings(), d);
    expect(info.version).toBeNull();
    expect(info.warning).toMatch(/Could not read the version/);
  });
});

describe('the argv', () => {
  it('the agent argv is exactly agent --no-leader stdio, frozen', () => {
    expect(GROK_AGENT_ARGS).toEqual(['agent', '--no-leader', 'stdio']);
    expect(Object.isFrozen(GROK_AGENT_ARGS)).toBe(true);
  });
});

describe('grok --version', () => {
  const tmp = makeTempDir('muxcode-grokbin-');
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("its env: no Claude, Grok-family or telemetry-sink keys (the owner's DISABLE_TELEMETRY stays); GROK_HOME the scratch; auto-update and every compat cell off", () => {
    const env = grokVersionEnv({
      PATH: '/usr/bin', HOME: '/Users/alex', XAI_API_KEY: 'fake-not-a-key', GROK_HOME: '/Users/alex/.grok', GROK_LEADER_SOCKET: '/tmp/s',
      GROVE_AUTH_TOKEN: 'x', OTEL_EXPORTER_OTLP_HEADERS: 'x', CODEX_HOME: '/x', DISABLE_TELEMETRY: '1', CLAUDE_CONFIG_DIR: '/x', ANTHROPIC_API_KEY: 'x',
      GROK_CLAUDE_HOOKS_ENABLED: 'true', LANG: 'en_US.UTF-8',
    }, tmp, path.join(tmp, 'scratch'));
    const keys = Object.keys(env);
    expect(keys.filter((k) => /^(CLAUDE|ANTHROPIC_|XAI_|GROVE_|OTEL_)/.test(k) || k === 'CODEX_HOME')).toEqual([]);
    expect(env.DISABLE_TELEMETRY).toBe('1');   // an opt-out only turns reporting off (TF 10.2)
    expect(keys.filter((k) => k.startsWith('GROK_')).sort()).toEqual(['GROK_DISABLE_AUTOUPDATER', 'GROK_HOME', ...GROK_COMPAT_CELLS].sort());
    expect(env.GROK_HOME).toBe(path.join(tmp, 'scratch'));
    expect(env.GROK_DISABLE_AUTOUPDATER).toBe('1');
    for (const cell of GROK_COMPAT_CELLS) expect(env[cell]).toBe('false');
    expect(env.HOME).toBe(tmp);
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  it('reads fake-grok\'s version and leaves the scratch home unwritten', async () => {
    const scratch = path.join(tmp, 'version-home');
    const home = path.join(tmp, 'home');
    mkdirSync(home, { recursive: true });
    expect(await runGrokVersion(FAKE_GROK_BIN, { PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`, TMPDIR: process.env.TMPDIR }, home, scratch))
      .toBe(GROK_TESTED_VERSION);
    expect(existsSync(scratch)).toBe(false);
  });

  it('null for a binary that does not run', async () => {
    expect(await runGrokVersion(path.join(tmp, 'nope'), { PATH: '/usr/bin' }, tmp, path.join(tmp, 's'))).toBeNull();
  });
});
