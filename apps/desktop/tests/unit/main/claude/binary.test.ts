// resolveClaudeBinary (ARCHITECTURE §5.3, BUILD-NOTES §4). Dependencies are injected; the only binary actually run is the fake CLI.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import { defaultSettings } from '../../../../src/main/settings';
import {
  BUNDLED_CLAUDE_SPECIFIER, bundledClaudePath, compareVersions, parseClaudeVersion, resolveClaudeBinary, resolveClaudeBinaryWith,
  runVersion, systemClaudeCandidates, unpackedAsarPath, type BinaryResolveDeps,
} from '../../../../src/main/claude/binary';
import { FAKE_CLAUDE_BIN, FAKE_CLAUDE_VERSION, makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const BUNDLED = '/Applications/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude';
const LOCAL = '/Users/alex/.local/bin/claude';
const BREW = '/opt/homebrew/bin/claude';

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return { ...defaultSettings(HOME, () => false), ...patch };
}

function deps(o: { env?: Record<string, string>; executables?: string[]; versions?: Record<string, string | null>; bundled?: string | null } = {}) {
  const versionCalls: string[] = [];
  const d: BinaryResolveDeps = {
    env: o.env ?? {},
    home: HOME,
    cwd: '/Users/alex/Projects/harbor',
    resolveBundled: () => (o.bundled === undefined ? BUNDLED : o.bundled),
    isExecutable: (p) => (o.executables ?? []).includes(p),
    version: async (bin) => {
      versionCalls.push(bin);
      return o.versions?.[bin] ?? null;
    },
  };
  return { d, versionCalls };
}

describe('helpers', () => {
  it('parseClaudeVersion / compareVersions / unpackedAsarPath / candidates', () => {
    expect(parseClaudeVersion('2.1.273 (Claude Code)\n')).toBe('2.1.273');
    expect(parseClaudeVersion('garbage')).toBeNull();
    expect(compareVersions('2.1.280', '2.1.273')).toBeGreaterThan(0);
    expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.1.273', '2.1.273')).toBe(0);
    expect(unpackedAsarPath('/A/MuxCode.app/Contents/Resources/app.asar/node_modules/x/claude'))
      .toBe('/A/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/x/claude');
    expect(unpackedAsarPath('/repo/node_modules/x/claude')).toBe('/repo/node_modules/x/claude');
    expect(systemClaudeCandidates(HOME)).toEqual([LOCAL, BREW, '/usr/local/bin/claude']);
  });

  it('bundledClaudePath resolves the pinned SDK platform package (not executed)', () => {
    const p = bundledClaudePath();
    expect(p).toBeTruthy();
    expect(p!.endsWith(BUNDLED_CLAUDE_SPECIFIER)).toBe(true);
    expect(existsSync(p!)).toBe(true);
  });
});

describe('resolveClaudeBinaryWith', () => {
  it('defaults to the bundled binary', async () => {
    const { d, versionCalls } = deps({ versions: { [BUNDLED]: '2.1.273' } });
    expect(await resolveClaudeBinaryWith(settings(), d)).toEqual({ path: BUNDLED, version: '2.1.273', source: 'bundled' });
    expect(versionCalls).toEqual([BUNDLED]);
  });

  it('MUXCODE_CLAUDE_BIN beats every setting and is made absolute', async () => {
    const { d } = deps({ env: { MUXCODE_CLAUDE_BIN: 'tests/fixtures/fake-claude.mjs' }, versions: { '/Users/alex/Projects/harbor/tests/fixtures/fake-claude.mjs': '2.1.273' } });
    for (const claudeBinary of ['bundled', 'system', 'custom'] as const) {
      const info = await resolveClaudeBinaryWith(settings({ claudeBinary, customBinaryPath: '/opt/claude' }), d);
      expect(info).toMatchObject({ path: '/Users/alex/Projects/harbor/tests/fixtures/fake-claude.mjs', source: 'env', version: '2.1.273' });
    }
    const empty = deps({ env: { MUXCODE_CLAUDE_BIN: '' }, versions: { [BUNDLED]: '2.1.273' } });
    expect((await resolveClaudeBinaryWith(settings(), empty.d)).source).toBe('bundled');
  });

  it('custom path; a missing custom path falls back to bundled with a warning', async () => {
    const { d } = deps({ versions: { '/opt/tools/claude': '2.1.270', [BUNDLED]: '2.1.273' } });
    expect(await resolveClaudeBinaryWith(settings({ claudeBinary: 'custom', customBinaryPath: '/opt/tools/claude' }), d))
      .toEqual({ path: '/opt/tools/claude', version: '2.1.270', source: 'custom' });
    const fallback = await resolveClaudeBinaryWith(settings({ claudeBinary: 'custom' }), d);
    expect(fallback).toMatchObject({ path: BUNDLED, source: 'bundled' });
    expect(fallback.warning).toMatch(/custom/);
  });

  it('system: first executable candidate; no warning about itself', async () => {
    const { d, versionCalls } = deps({ executables: [BREW, '/usr/local/bin/claude'], versions: { [BREW]: '2.1.290' } });
    expect(await resolveClaudeBinaryWith(settings({ claudeBinary: 'system' }), d))
      .toEqual({ path: BREW, version: '2.1.290', source: 'system', systemPath: BREW, systemVersion: '2.1.290' });
    expect(versionCalls).toEqual([BREW]);
  });

  it('system requested but none installed -> bundled with a warning', async () => {
    const { d } = deps({ versions: { [BUNDLED]: '2.1.273' } });
    const info = await resolveClaudeBinaryWith(settings({ claudeBinary: 'system' }), d);
    expect(info).toMatchObject({ path: BUNDLED, source: 'bundled', version: '2.1.273' });
    expect(info.systemPath).toBeUndefined();
    expect(info.warning).toMatch(/No system claude/);
  });

  it('always reports the system install and warns when it is newer', async () => {
    const newer = deps({ executables: [LOCAL], versions: { [BUNDLED]: '2.1.273', [LOCAL]: '2.1.281' } });
    const info = await resolveClaudeBinaryWith(settings(), newer.d);
    expect(info).toMatchObject({ path: BUNDLED, source: 'bundled', version: '2.1.273', systemPath: LOCAL, systemVersion: '2.1.281' });
    expect(info.warning).toMatch(/2\.1\.281.*newer.*2\.1\.273/);

    const older = deps({ executables: [LOCAL], versions: { [BUNDLED]: '2.1.273', [LOCAL]: '2.1.200' } });
    const same = deps({ executables: [LOCAL], versions: { [BUNDLED]: '2.1.273', [LOCAL]: '2.1.273' } });
    for (const x of [older, same]) {
      const r = await resolveClaudeBinaryWith(settings(), x.d);
      expect(r.systemPath).toBe(LOCAL);
      expect(r.warning).toBeUndefined();
    }
    const unknown = deps({ executables: [LOCAL], versions: { [BUNDLED]: '2.1.273' } });
    expect(await resolveClaudeBinaryWith(settings(), unknown.d)).toMatchObject({ systemPath: LOCAL, systemVersion: null });
  });

  it('bundled missing: system install, else an empty path with a warning', async () => {
    const withSystem = deps({ bundled: null, executables: [LOCAL], versions: { [LOCAL]: '2.1.273' } });
    const a = await resolveClaudeBinaryWith(settings(), withSystem.d);
    expect(a).toMatchObject({ path: LOCAL, source: 'system', version: '2.1.273' });
    expect(a.warning).toMatch(/bundled claude binary is missing/);
    const nothing = deps({ bundled: null });
    const b = await resolveClaudeBinaryWith(settings(), nothing.d);
    expect(b).toMatchObject({ path: '', version: null, source: 'bundled' });
    expect(b.warning).toMatch(/no system install/);
    expect(nothing.versionCalls).toEqual([]);
  });

  it('warns when --version fails', async () => {
    const { d } = deps({});
    const info = await resolveClaudeBinaryWith(settings(), d);
    expect(info.version).toBeNull();
    expect(info.warning).toMatch(/--version/);
  });
});

describe('real runs against the fake CLI', () => {
  let h: TempHome | undefined;
  const saved = { bin: process.env.MUXCODE_CLAUDE_BIN, home: process.env.MUXCODE_HOME };
  afterEach(() => {
    for (const [k, v] of [['MUXCODE_CLAUDE_BIN', saved.bin], ['MUXCODE_HOME', saved.home]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  afterAll(() => h?.cleanup());

  it('runVersion parses the fake CLI and returns null for a failing binary', async () => {
    h = makeTempHome();
    expect(await runVersion(FAKE_CLAUDE_BIN, process.env, h.home)).toBe(FAKE_CLAUDE_VERSION);
    const bad = h.path('bad-claude');
    writeFileSync(bad, '#!/bin/sh\necho "not a version"\n');
    chmodSync(bad, 0o755);
    expect(await runVersion(bad, process.env, h.home)).toBeNull();
    expect(await runVersion(h.path('missing'), process.env, h.home)).toBeNull();
  });

  // Only when no real system install exists outside the temp home: never run a real claude from tests.
  it.skipIf(existsSync('/opt/homebrew/bin/claude') || existsSync('/usr/local/bin/claude'))(
    'resolveClaudeBinary with MUXCODE_CLAUDE_BIN + MUXCODE_HOME', async () => {
      h ??= makeTempHome();
      process.env.MUXCODE_HOME = h.home;
      process.env.MUXCODE_CLAUDE_BIN = FAKE_CLAUDE_BIN;
      const info = await resolveClaudeBinary(settings());
      expect(info).toEqual({ path: FAKE_CLAUDE_BIN, version: FAKE_CLAUDE_VERSION, source: 'env' });

      // a "system" install inside the temp home: the fake CLI copied to ~/.local/bin/claude
      mkdirSync(h.path('.local/bin'), { recursive: true });
      writeFileSync(h.path('.local/bin/claude'), `#!/bin/sh\necho "2.1.300 (Claude Code)"\n`);
      chmodSync(h.path('.local/bin/claude'), 0o755);
      const withSystem = await resolveClaudeBinary(settings());
      expect(withSystem).toMatchObject({ source: 'env', systemPath: h.path('.local/bin/claude'), systemVersion: '2.1.300' });
      expect(withSystem.warning).toMatch(/newer/);
      rmSync(h.path('.local'), { recursive: true, force: true });
    });
});
