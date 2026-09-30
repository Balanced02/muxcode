// "Settings not loaded" (src/main/claude/settingsErrors.ts; TF 5.6, 8.1): get_settings `errors` as CLI 2.1.280 and 2.1.284 return it
// (lab shapes; the files are placeholders), and the warning each skipped file becomes.
import { describe, expect, it } from 'vitest';
import { settingsErrorsOf, settingsSkippedNotes } from '../../../../src/main/claude/settingsErrors';

const HOME = '/Users/alex';

describe('settingsErrorsOf', () => {
  it('reads get_settings errors; no key (every file loaded, TF 5.6) or, leniently, a null is nothing', () => {
    const errors = [{ file: `${HOME}/.claude-work/settings.json`, path: 'attribution', message: 'Expected object, but received undefined' }];
    expect(settingsErrorsOf({ sources: [], errors })).toEqual(errors);
    expect(settingsErrorsOf({ effective: {}, sources: [{ source: 'userSettings', settings: {} }], applied: {} })).toEqual([]);
    expect(settingsErrorsOf({ sources: [], errors: null })).toEqual([]);
    expect(settingsErrorsOf({})).toEqual([]);
    expect(settingsErrorsOf(undefined)).toEqual([]);
  });

  it('is lenient: an entry without a file is dropped, a missing path is the whole file', () => {
    expect(settingsErrorsOf({ errors: [{ path: 'x', message: 'm' }, 'nope', null, { file: `${HOME}/.claude/settings.json` }] }))
      .toEqual([{ file: `${HOME}/.claude/settings.json`, path: '' }]);
  });
});

describe('settingsSkippedNotes', () => {
  it('names the file (under ~) and the key that made the CLI skip it, never the CLI\'s misleading message', () => {
    const notes = settingsSkippedNotes([{ file: `${HOME}/.claude-work/settings.json`, path: 'cleanupPeriodDays', message: 'Expected number, but received undefined' }], HOME);
    expect(notes).toEqual(["Claude Code didn't load ~/.claude-work/settings.json: its `cleanupPeriodDays` setting isn't valid for this version of Claude Code, so none of that file's settings apply to this session."]);
    expect(notes[0]).not.toContain('Expected number');
  });

  it('a whole-file error (bad JSON, comments, not an object) says the file is not a valid settings file', () => {
    expect(settingsSkippedNotes([{ file: '/Library/Application Support/ClaudeCode/managed-settings.json', path: '' }], HOME)).toEqual([
      "Claude Code didn't load /Library/Application Support/ClaudeCode/managed-settings.json: it isn't a valid settings file (JSON, one object), so none of its settings apply to this session.",
    ]);
  });

  it('one note per file, naming each of its keys once', () => {
    const file = `${HOME}/Projects/harbor/.claude/settings.json`;
    expect(settingsSkippedNotes([
      { file, path: 'attribution' }, { file, path: 'permissions.allow' }, { file, path: 'attribution' }, { file, path: 'model' },
      { file: `${HOME}/.claude/settings.json`, path: 'hooks' },
    ], HOME)).toEqual([
      "Claude Code didn't load ~/Projects/harbor/.claude/settings.json: its `attribution`, `permissions.allow` and `model` settings aren't valid for this version of Claude Code, so none of that file's settings apply to this session.",
      "Claude Code didn't load ~/.claude/settings.json: its `hooks` setting isn't valid for this version of Claude Code, so none of that file's settings apply to this session.",
    ]);
  });
});
