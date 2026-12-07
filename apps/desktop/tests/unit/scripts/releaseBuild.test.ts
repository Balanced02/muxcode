// Release builds (build/release.cjs, build/release-artifacts.cjs, electron-builder.release.cjs; docs/RELEASING.md): the checks a DMG
// for download has to pass, tested without a certificate, a notary or a build. The real signing, notarization and Gatekeeper run
// only in `npm run dist:release`.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const desktop = path.resolve(__dirname, '../../..');

const release = require(path.join(desktop, 'build/release.cjs')) as {
  CLAUDE_BINARY_PACKAGE: string;
  ENTITLEMENTS: string;
  isRelease: (env: NodeJS.ProcessEnv) => boolean;
  timestampFlag: (env: NodeJS.ProcessEnv) => string;
  assertReleaseIdentity: (identity: { sign: string; kind: string; adHoc: boolean }, env: NodeJS.ProcessEnv) => void;
  isMachOHeader: (buf: Buffer) => boolean;
  looseMachOFiles: (dir: string) => string[];
  claudeBinaryProblems: (input: { unpackedExists: boolean; asarHeaderJson: string }) => string[];
  notaryAuthArgs: (env: NodeJS.ProcessEnv) => string[] | null;
  parseNotaryAnswer: (stdout: string) => { id?: string; status: string };
  notaryIssues: (log: string) => string[];
};
const artifacts = require(path.join(desktop, 'build/release-artifacts.cjs')) as {
  sha256Lines: (files: Array<{ name: string; bytes: Buffer }>) => string;
};

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe('release mode is opt-in', () => {
  it('only MUXCODE_RELEASE=1 makes a release build; anything else signs as a local build does', () => {
    expect(release.isRelease({ MUXCODE_RELEASE: '1' })).toBe(true);
    expect(release.isRelease({})).toBe(false);
    expect(release.isRelease({ MUXCODE_RELEASE: 'true' })).toBe(false);
    expect(release.timestampFlag({ MUXCODE_RELEASE: '1' })).toBe('--timestamp');
    expect(release.timestampFlag({})).toBe('--timestamp=none');
  });
});

describe('the identity a release is signed with', () => {
  const developerId = { sign: 'A'.repeat(40), kind: 'Developer ID Application', adHoc: false };
  const appleDevelopment = { sign: 'B'.repeat(40), kind: 'Apple Development', adHoc: false };
  const adHoc = { sign: '-', kind: 'ad-hoc', adHoc: true };

  it('takes Developer ID, or an identity named in MUXCODE_SIGN_IDENTITY (checked again after signing)', () => {
    expect(() => release.assertReleaseIdentity(developerId, {})).not.toThrow();
    expect(() => release.assertReleaseIdentity({ ...developerId, kind: 'MUXCODE_SIGN_IDENTITY' }, {})).not.toThrow();
  });

  it('refuses Apple Development, which Gatekeeper rejects on other Macs, unless it is a dry run', () => {
    expect(() => release.assertReleaseIdentity(appleDevelopment, {})).toThrow(/Developer ID/);
    expect(() => release.assertReleaseIdentity(appleDevelopment, { MUXCODE_RELEASE_DRY_RUN: '1' })).not.toThrow();
  });

  it('refuses ad hoc even in a dry run', () => {
    expect(() => release.assertReleaseIdentity(adHoc, { MUXCODE_RELEASE_DRY_RUN: '1' })).toThrow(/no signing identity/);
  });
});

describe('loose Mach-O files under Contents/Resources', () => {
  it('knows the Mach-O magics, thin and universal, and nothing else', () => {
    for (const magic of [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]) {
      const buf = Buffer.alloc(8);
      buf.writeUInt32BE(magic, 0);
      expect(release.isMachOHeader(buf)).toBe(true);
    }
    expect(release.isMachOHeader(Buffer.from('#!/bin/sh\n'))).toBe(false);
    expect(release.isMachOHeader(Buffer.from([0xfe]))).toBe(false);
  });

  it('finds the binaries --deep leaves unsigned, and skips bundles, links, archives and text', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'muxcode-release-loose-'));
    temps.push(dir);
    const ptyDir = path.join(dir, 'app.asar.unpacked', 'node_modules', 'node-pty', 'build', 'Release');
    mkdirSync(ptyDir, { recursive: true });
    copyFileSync('/usr/bin/true', path.join(ptyDir, 'spawn-helper'));
    copyFileSync('/usr/bin/true', path.join(ptyDir, 'pty.node'));
    writeFileSync(path.join(ptyDir, 'notes.txt'), 'text');
    writeFileSync(path.join(ptyDir, 'script.sh'), '#!/bin/sh\n');
    mkdirSync(path.join(dir, 'Thing.app', 'Contents', 'MacOS'), { recursive: true });
    copyFileSync('/usr/bin/true', path.join(dir, 'Thing.app', 'Contents', 'MacOS', 'Thing'));
    symlinkSync(path.join(ptyDir, 'spawn-helper'), path.join(dir, 'link-to-helper'));

    expect(release.looseMachOFiles(dir).map((f) => path.relative(dir, f))).toEqual([
      'app.asar.unpacked/node_modules/node-pty/build/Release/pty.node',
      'app.asar.unpacked/node_modules/node-pty/build/Release/spawn-helper',
    ]);
    expect(release.looseMachOFiles(path.join(dir, 'missing'))).toEqual([]);
  });
});

describe('no Claude Code binary in a release', () => {
  it('is clean when neither app.asar nor app.asar.unpacked holds the platform package', () => {
    const header = JSON.stringify({ files: { node_modules: { files: { '@anthropic-ai': { files: { 'claude-agent-sdk': { files: {} } } } } } } });
    expect(release.claudeBinaryProblems({ unpackedExists: false, asarHeaderJson: header })).toEqual([]);
  });

  it('names each place the binary turned up', () => {
    const header = JSON.stringify({ files: { node_modules: { files: { '@anthropic-ai': { files: { 'claude-agent-sdk-darwin-arm64': { files: {} } } } } } } });
    const problems = release.claudeBinaryProblems({ unpackedExists: true, asarHeaderJson: header });
    expect(problems).toHaveLength(2);
    expect(problems.join(' ')).toMatch(/app\.asar\.unpacked/);
  });
});

describe('notarization', () => {
  it('prefers an App Store Connect API key, then a keychain profile, and needs all three key fields', () => {
    const key = { APPLE_API_KEY: '/tmp/k.p8', APPLE_API_KEY_ID: 'KEYID', APPLE_API_ISSUER: 'issuer' };
    expect(release.notaryAuthArgs({ ...key, MUXCODE_NOTARY_PROFILE: 'muxcode' })).toEqual(
      ['--key', '/tmp/k.p8', '--key-id', 'KEYID', '--issuer', 'issuer']);
    expect(release.notaryAuthArgs({ MUXCODE_NOTARY_PROFILE: 'muxcode' })).toEqual(['--keychain-profile', 'muxcode']);
    expect(release.notaryAuthArgs({ APPLE_API_KEY: '/tmp/k.p8', APPLE_API_KEY_ID: 'KEYID' })).toBeNull();
    expect(release.notaryAuthArgs({})).toBeNull();
  });

  it("reads notarytool's answer and the issues in its log, and nothing else from it", () => {
    expect(release.parseNotaryAnswer('{"id":"abc","status":"Accepted","message":"ok"}')).toEqual({ id: 'abc', status: 'Accepted' });
    expect(release.parseNotaryAnswer('{"status":"Invalid"}')).toEqual({ id: undefined, status: 'Invalid' });
    expect(() => release.parseNotaryAnswer('Error: something')).toThrow(/JSON/);
    const log = JSON.stringify({ status: 'Invalid', issues: [{ severity: 'error', path: 'MuxCode.zip/MuxCode.app/x', message: 'The binary is not signed.' }] });
    expect(release.notaryIssues(log)).toEqual(['MuxCode.zip/MuxCode.app/x: The binary is not signed.']);
    expect(release.notaryIssues('not json')).toEqual([]);
  });
});

describe('the release config (electron-builder.release.cjs)', () => {
  const config = require(path.join(desktop, 'electron-builder.release.cjs')) as {
    files: string[];
    asarUnpack: string[];
    extraResources: Array<{ from: string; to: string }>;
    afterPack: string;
    afterAllArtifactBuild: string;
    appId: string;
  };
  const baseText = readFileSync(path.join(desktop, 'electron-builder.yml'), 'utf8');

  it('is electron-builder.yml with the Claude Code binary left out', () => {
    expect(config.appId).toBe('app.muxcode');
    expect(config.afterPack).toBe('build/sign.cjs');
    expect(config.files).toContain(`!**/node_modules/${release.CLAUDE_BINARY_PACKAGE}/**`);
    // The SDK is types only: nothing of it (not even its licence or package.json) ships either.
    expect(config.files).toContain('!**/node_modules/@anthropic-ai/claude-agent-sdk/**');
    expect(config.asarUnpack.some((p) => p.includes(release.CLAUDE_BINARY_PACKAGE))).toBe(false);
    expect(config.asarUnpack).toContain('node_modules/node-pty/**');
    // A local build still embeds it: only the release config changes.
    expect(baseText).toContain(`node_modules/${release.CLAUDE_BINARY_PACKAGE}/**`);
  });

  it('ships the licences a copy must carry, from files that exist', () => {
    for (const { from } of config.extraResources) expect(() => readFileSync(path.resolve(desktop, from))).not.toThrow();
    expect(config.extraResources.map((r) => r.to)).toEqual(
      expect.arrayContaining(['licenses/MuxCode-LICENSE.txt', 'licenses/Geist-OFL.txt', 'licenses/GeistMono-OFL.txt']));
    expect(config.afterAllArtifactBuild).toBe('build/release-artifacts.cjs');
  });

  it('gives the hardened runtime one exception, allow-jit', () => {
    const keys = [...readFileSync(release.ENTITLEMENTS, 'utf8').matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
    expect(keys).toEqual(['com.apple.security.cs.allow-jit']);
  });
});

describe('SHA256SUMS.txt', () => {
  it('writes the lines `shasum -a 256 -c` reads', () => {
    expect(artifacts.sha256Lines([{ name: 'MuxCode-0.1.0-arm64.dmg', bytes: Buffer.from('abc') }])).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  MuxCode-0.1.0-arm64.dmg\n');
  });
});
