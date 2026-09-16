// Adversarial binary resolution checks (ARCHITECTURE §5.3, BUILD-NOTES §4): the packaged app.asar.unpacked path, a binary that
// was not unpacked, version strings, and the order of sources. No binary is run.
import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@shared/models';
import { defaultSettings } from '../../../../src/main/settings';
import {
  BUNDLED_CLAUDE_SPECIFIER, bundledClaudePath, compareVersions, parseClaudeVersion, resolveClaudeBinaryWith, type BinaryResolveDeps,
} from '../../../../src/main/claude/binary';

const APP = '/Applications/MuxCode.app/Contents/Resources';
const IN_ASAR = `${APP}/app.asar/node_modules/${BUNDLED_CLAUDE_SPECIFIER}`;
const UNPACKED = `${APP}/app.asar.unpacked/node_modules/${BUNDLED_CLAUDE_SPECIFIER}`;

describe('bundledClaudePath (packaged layout)', () => {
  it('maps the app.asar resolution to the app.asar.unpacked file that exists on disk', () => {
    const seen: string[] = [];
    expect(bundledClaudePath((spec) => { seen.push(spec); return IN_ASAR; }, (p) => p === UNPACKED)).toBe(UNPACKED);
    expect(seen).toEqual([BUNDLED_CLAUDE_SPECIFIER]);
  });

  it('null when the binary was not unpacked, or the platform package is missing', () => {
    expect(bundledClaudePath(() => IN_ASAR, () => false)).toBeNull();
    expect(bundledClaudePath(() => { throw Object.assign(new Error('Cannot find module'), { code: 'MODULE_NOT_FOUND' }); })).toBeNull();
  });

  it('only the first app.asar segment is rewritten; a dev checkout path is unchanged', () => {
    const dev = `/Users/alex/Projects/muxcode/node_modules/${BUNDLED_CLAUDE_SPECIFIER}`;
    expect(bundledClaudePath(() => dev, () => true)).toBe(dev);
    expect(bundledClaudePath(() => `${APP}/app.asar/node_modules/app.asar/x`, () => true)).toBe(`${APP}/app.asar.unpacked/node_modules/app.asar/x`);
  });
});

describe('versions', () => {
  it('parses `2.1.273 (Claude Code)` and rejects everything that is not a leading x.y.z', () => {
    expect(parseClaudeVersion('2.1.273 (Claude Code)')).toBe('2.1.273');
    expect(parseClaudeVersion('  2.1.273 (Claude Code)\r\n')).toBe('2.1.273');
    for (const bad of ['', 'Claude Code 2.1.273', 'v2.1.273', '2.1', 'error: 2.1.273']) expect(parseClaudeVersion(bad), bad).toBeNull();
    expect(compareVersions('2.1.273', '2.1.3')).toBeGreaterThan(0);
    expect(compareVersions('3.0.0', '2.99.999')).toBeGreaterThan(0);
  });
});

describe('resolution order', () => {
  const settings = (patch: Partial<AppSettings> = {}): AppSettings => ({ ...defaultSettings('/Users/alex', () => false), ...patch });
  const deps = (env: Record<string, string>, bundled: string | null, executables: string[]): BinaryResolveDeps => ({
    env, home: '/Users/alex', cwd: '/Users/alex/Projects/harbor', resolveBundled: () => bundled,
    isExecutable: (p) => executables.includes(p), version: async () => '2.1.273',
  });

  it('env > custom > system > bundled, each falling through only when its own source is unusable', async () => {
    const sys = '/Users/alex/.local/bin/claude';
    const cases: [Record<string, string>, Partial<AppSettings>, string | null, string[], string, string][] = [
      [{ MUXCODE_CLAUDE_BIN: '/opt/fake/claude' }, { claudeBinary: 'custom', customBinaryPath: '/opt/tools/claude' }, UNPACKED, [sys], '/opt/fake/claude', 'env'],
      [{}, { claudeBinary: 'custom', customBinaryPath: '/opt/tools/claude' }, UNPACKED, [sys], '/opt/tools/claude', 'custom'],
      [{}, { claudeBinary: 'custom', customBinaryPath: 'relative/claude' }, UNPACKED, [sys], UNPACKED, 'bundled'],
      [{}, { claudeBinary: 'system' }, UNPACKED, [sys], sys, 'system'],
      [{}, { claudeBinary: 'system' }, UNPACKED, [], UNPACKED, 'bundled'],
      [{}, { claudeBinary: 'bundled' }, UNPACKED, [sys], UNPACKED, 'bundled'],
      [{}, { claudeBinary: 'bundled' }, null, [sys], sys, 'system'],
    ];
    for (const [env, patch, bundled, executables, path, source] of cases) {
      const info = await resolveClaudeBinaryWith(settings(patch), deps(env, bundled, executables));
      expect({ path: info.path, source: info.source }, JSON.stringify(patch)).toEqual({ path, source });
    }
  });
});
