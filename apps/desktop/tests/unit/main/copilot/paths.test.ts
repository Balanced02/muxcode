// Copilot session paths MuxCode owns: in MuxCode's data, never the Copilot home. No such path matches a Grok transcript. config.json
// is lstat only.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import {
  COPILOT_CWD_SEGMENT_MAX, copilotConfigFileHeld, copilotCwdSegment, copilotHomeDir, copilotHomeKey16, copilotLegacySessionDir,
  copilotSessionDir, copilotUpdatesPath, isCopilotTranscriptPath, locateCopilotUpdatesPath,
} from '../../../../src/main/copilot/paths';
import { makeTempDir } from '../../../fixtures/home.mjs';

const SID = 'srv-session-1';
const ROOT = '/Users/alex/Library/Application Support/MuxCode/copilot-sessions';

describe('lexical paths', () => {
  it('configDir null is <home>/.copilot; any other is the exact string', () => {
    expect(copilotHomeDir(null, '/Users/alex')).toBe('/Users/alex/.copilot');
    expect(copilotHomeDir('/Users/alex/.copilot-work', '/Users/alex')).toBe('/Users/alex/.copilot-work');
  });

  it('encodes the cwd, and hashes it past 200 bytes', () => {
    expect(copilotCwdSegment('/Users/alex/Harbor')).toBe('%2FUsers%2Falex%2FHarbor');
    const at = `/${'a'.repeat(COPILOT_CWD_SEGMENT_MAX - 3)}`;
    const over = `/${'a'.repeat(COPILOT_CWD_SEGMENT_MAX - 2)}`;
    expect(copilotCwdSegment(at)).toBe(encodeURIComponent(at));
    expect(copilotCwdSegment(over)).toMatch(/^[0-9a-f]{64}$/);
    expect(copilotCwdSegment(over)).not.toBe(encodeURIComponent(over));
  });

  it('updates.jsonl sits under copilot-sessions/<home key> in MuxCode data, and is a Copilot path, never a Grok one', () => {
    const key = copilotHomeKey16('/Users/alex/.copilot');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(copilotHomeKey16('/Users/alex/.copilot-work')).not.toBe(key);
    const p = copilotUpdatesPath(ROOT, '/Users/alex/.copilot', '/Users/alex/Harbor', SID);
    expect(p).toBe(`${ROOT}/${key}/%2FUsers%2Falex%2FHarbor/${encodeURIComponent(SID)}/updates.jsonl`);
    expect(p.startsWith('/Users/alex/.copilot/')).toBe(false);
    expect(copilotSessionDir(ROOT, '/Users/alex/.copilot', '/Users/alex/Harbor', SID)).toBe(path.dirname(p));
    expect(isCopilotTranscriptPath(p)).toBe(true);
    expect(isGrokTranscriptPath(p)).toBe(false);
    // The first build's path still reads as Copilot's.
    const legacy = path.join(copilotLegacySessionDir('/Users/alex/.copilot', '/Users/alex/Harbor', SID), 'updates.jsonl');
    expect(legacy).toBe(`/Users/alex/.copilot/muxcode-sessions/%2FUsers%2Falex%2FHarbor/${encodeURIComponent(SID)}/updates.jsonl`);
    expect(isCopilotTranscriptPath(legacy)).toBe(true);
    expect(isGrokTranscriptPath(legacy)).toBe(false);
    expect(isCopilotTranscriptPath('/Users/alex/.grok/sessions/%2Ftmp%2Fx/0190a000-0000-7000-8000-000000000000/updates.jsonl')).toBe(false);
  });
});

describe('on disk', () => {
  it('locates a session by its cwd, else by its id, in MuxCode data first, then the legacy home folder; never through a symlink', async () => {
    const root = makeTempDir('mcpp-');
    const home = path.join(root, '.copilot');
    const sessionsRoot = path.join(root, 'userData', 'copilot-sessions');
    const cwd = '/Users/alex/Harbor';

    const legacy = copilotLegacySessionDir(home, cwd, SID);
    mkdirSync(legacy, { recursive: true });
    writeFileSync(path.join(legacy, 'updates.jsonl'), '');
    expect(await locateCopilotUpdatesPath({ sessionsRoot, copilotHome: home }, SID, cwd)).toBe(path.join(legacy, 'updates.jsonl'));
    expect(await locateCopilotUpdatesPath({ copilotHome: home }, SID)).toBe(path.join(legacy, 'updates.jsonl'));

    const dir = copilotSessionDir(sessionsRoot, home, cwd, SID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'updates.jsonl'), '');
    expect(await locateCopilotUpdatesPath({ sessionsRoot, copilotHome: home }, SID, cwd)).toBe(path.join(dir, 'updates.jsonl'));
    expect(await locateCopilotUpdatesPath({ sessionsRoot, copilotHome: home }, SID)).toBe(path.join(dir, 'updates.jsonl'));
    // Another home's key finds nothing of this one's.
    expect(await locateCopilotUpdatesPath({ sessionsRoot, copilotHome: path.join(root, 'other') }, SID)).toBeUndefined();

    const linkHome = path.join(root, 'link-home');
    mkdirSync(linkHome, { recursive: true });
    symlinkSync(legacy, path.join(linkHome, 'muxcode-sessions'));
    expect(await locateCopilotUpdatesPath({ copilotHome: linkHome }, SID)).toBeUndefined();
  });

  it('config.json is present when lstat succeeds, including a symlink, and absent only on ENOENT', async () => {
    const root = makeTempDir('mcpc-');
    const home = path.join(root, 'work');
    mkdirSync(home, { recursive: true });
    expect(await copilotConfigFileHeld(home)).toBe(false);
    const target = path.join(root, 'real-config.json');
    writeFileSync(target, '{"not":"read"}');
    symlinkSync(target, path.join(home, 'config.json'));
    expect(await copilotConfigFileHeld(home)).toBe(true);
    expect((await import('node:fs')).readFileSync(target, 'utf8')).toBe('{"not":"read"}');
  });
});
