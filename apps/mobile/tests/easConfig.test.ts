// eas.json and the workspace install EAS runs (docs/REMOTE.md §7, "Building through EAS"): what each build is, and what none of it may
// carry. The builds themselves need the owner's Expo and Apple accounts, so they are not run here; what is pinned is everything that
// would otherwise only show up as a failed or a wrong build.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const easText = read('../eas.json');
const eas = JSON.parse(easText) as {
  cli: { version: string; appVersionSource: string };
  build: Record<string, { extends?: string; distribution?: string; channel?: string; env?: Record<string, string>; android?: { buildType?: string } }>;
};

describe('eas.json', () => {
  it('builds the owner an internal app: ad hoc on iOS, an APK on Android', () => {
    expect(eas.build.preview).toMatchObject({ extends: 'base', distribution: 'internal', android: { buildType: 'apk' } });
  });

  it('keeps a store build for TestFlight, with EAS counting the build numbers', () => {
    expect(eas.build.production).toMatchObject({ extends: 'base', autoIncrement: true });
    expect(eas.build.production).not.toHaveProperty('distribution');
    expect(eas.cli.appVersionSource).toBe('remote');
  });

  it('ships no over-the-air updates: no channel on any profile, and no expo-updates to read one', () => {
    for (const profile of Object.values(eas.build)) expect(profile).not.toHaveProperty('channel');
    const pkg = JSON.parse(read('../package.json')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).not.toHaveProperty('expo-updates');
  });

  it('keeps the desktop app\'s Electron download off the builder', () => {
    expect(eas.build.base?.env?.ELECTRON_SKIP_BINARY_DOWNLOAD).toBe('1');
  });

  it('names no account, team, app or project: those stay on the owner\'s Mac', () => {
    expect(easText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(easText).not.toMatch(/appleTeamId|ascAppId|appleId|"owner"|projectId|serviceAccountKeyPath/);
  });
});

describe("the desktop app's postinstall, which an EAS install runs too", () => {
  const desktop = fileURLToPath(new URL('../../desktop/', import.meta.url));
  const scripts = (path: string) => (JSON.parse(read(path)) as { scripts: Record<string, string> }).scripts;

  it('is the script that knows about EAS, on both of the routes npm takes to it', () => {
    // npm runs a workspace's own postinstall during an install, and the root's runs it again: both end in the one gate.
    expect(scripts('../../desktop/package.json').postinstall).toBe('node scripts/postinstall.mjs');
    expect(scripts('../../../package.json').postinstall).toBe('npm run postinstall -w apps/desktop --if-present');
  });

  it('skips the Electron rebuild on an EAS builder, and succeeds', () => {
    const run = spawnSync(process.execPath, ['scripts/postinstall.mjs'], { cwd: desktop, env: { ...process.env, EAS_BUILD: 'true' }, encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/skipping the desktop app's Electron rebuild/);
  });
});
