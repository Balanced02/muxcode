// Copilot session paths MuxCode owns. A path under muxcode-sessions never matches a Grok transcript. config.json is lstat only.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import {
  COPILOT_CWD_SEGMENT_MAX, copilotConfigFileHeld, copilotCwdSegment, copilotHomeDir, copilotSessionDir, copilotUpdatesPath,
  isCopilotTranscriptPath, locateCopilotUpdatesPath,
} from '../../../../src/main/copilot/paths';
import { makeTempDir } from '../../../fixtures/home.mjs';

const SID = 'srv-session-1';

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

  it('updates.jsonl sits under muxcode-sessions and is a Copilot path, never a Grok one', () => {
    const p = copilotUpdatesPath('/Users/alex/.copilot', '/Users/alex/Harbor', SID);
    expect(p).toBe(`/Users/alex/.copilot/muxcode-sessions/%2FUsers%2Falex%2FHarbor/${encodeURIComponent(SID)}/updates.jsonl`);
    expect(copilotSessionDir('/Users/alex/.copilot', '/Users/alex/Harbor', SID)).toBe(path.dirname(p));
    expect(isCopilotTranscriptPath(p)).toBe(true);
    expect(isGrokTranscriptPath(p)).toBe(false);
    expect(isCopilotTranscriptPath('/Users/alex/.grok/sessions/%2Ftmp%2Fx/0190a000-0000-7000-8000-000000000000/updates.jsonl')).toBe(false);
  });
});

describe('on disk', () => {
  it('locates a session by its cwd, else by its id, and never follows a symlink', async () => {
    const root = makeTempDir('mcpp-');
    const home = path.join(root, '.copilot');
    const cwd = '/Users/alex/Harbor';
    const dir = copilotSessionDir(home, cwd, SID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'updates.jsonl'), '');
    expect(await locateCopilotUpdatesPath(home, SID, cwd)).toBe(path.join(dir, 'updates.jsonl'));
    expect(await locateCopilotUpdatesPath(home, SID)).toBe(path.join(dir, 'updates.jsonl'));

    const linkHome = path.join(root, 'link-home');
    mkdirSync(linkHome, { recursive: true });
    symlinkSync(dir, path.join(linkHome, 'muxcode-sessions'));
    expect(await locateCopilotUpdatesPath(linkHome, SID)).toBeUndefined();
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
