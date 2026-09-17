// Composer "/" menu helpers (lib/slashCommands; ARCHITECTURE §6): the trigger, the ranking, and the commands MuxCode runs itself.
import { describe, expect, it } from 'vitest';
import type { SlashCommandInfo } from '@shared/models';
import { activeSlash, namesCommand, nativeSlashAction, rankSlashCommands } from '../../../../src/renderer/src/lib/slashCommands';

const COMMANDS: SlashCommandInfo[] = [
  { name: 'usage', description: 'Show plan usage limits', aliases: ['cost', 'stats'] },
  { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
  { name: 'context', description: 'Visualize current context usage as a colored grid' },
  { name: 'clear', description: 'Clear conversation history and free up context', aliases: ['reset', 'new'] },
  { name: 'code-review', description: 'Review a pull request', aliases: ['review'] },
  { name: 'berth-report', description: 'Summarise berth availability for a week (project)', argumentHint: '<week>' },
];
const names = (list: SlashCommandInfo[]) => list.map((c) => c.name);

describe('lib/slashCommands', () => {
  it('activeSlash: only a "/" that starts the draft, while the caret is still in that first word', () => {
    expect(activeSlash('/', 1)).toEqual({ query: '', end: 1 });
    expect(activeSlash('/comp', 5)).toEqual({ query: 'comp', end: 5 });
    expect(activeSlash('/compact keep the API notes', 4)).toEqual({ query: 'com', end: 8 });
    expect(activeSlash('/compact keep', 13)).toBeNull();               // typing the arguments
    expect(activeSlash('Run /compact', 12)).toBeNull();                // not at the start
    expect(activeSlash(' /compact', 9)).toBeNull();
    expect(activeSlash('/Users/alex/notes.md is wrong', 12)).toBeNull(); // a path, not a command
  });

  it('rankSlashCommands: name prefix, then alias prefix, name substring, description; alphabetical within; /clear never offered', () => {
    expect(names(rankSlashCommands(COMMANDS, ''))).toEqual(['berth-report', 'code-review', 'compact', 'context', 'usage']);
    expect(names(rankSlashCommands(COMMANDS, 'co'))).toEqual(['code-review', 'compact', 'context', 'usage']);   // usage via its alias "cost"
    expect(names(rankSlashCommands(COMMANDS, 'REV'))).toEqual(['code-review']);
    expect(names(rankSlashCommands(COMMANDS, 'week'))).toEqual(['berth-report']);                              // description
    expect(names(rankSlashCommands(COMMANDS, 'cle'))).toEqual(['compact']);   // "Clear conversation…" in its description; /clear itself is hidden
    expect(names(rankSlashCommands(COMMANDS, 'res'))).toEqual([]);
  });

  it('namesCommand: the full name or an alias, case-insensitive', () => {
    expect(namesCommand(COMMANDS[0]!, 'usage')).toBe(true);
    expect(namesCommand(COMMANDS[0]!, 'Cost')).toBe(true);
    expect(namesCommand(COMMANDS[0]!, 'usa')).toBe(false);
  });

  it('nativeSlashAction: /model, /effort and /rename with an argument run through MuxCode; /clear and /exit are refused', () => {
    expect(nativeSlashAction('/model claude-opus-4-8')).toEqual({ kind: 'model', model: 'claude-opus-4-8' });
    expect(nativeSlashAction('  /effort HIGH ')).toEqual({ kind: 'effort', effort: 'high' });
    expect(nativeSlashAction('/effort default')).toEqual({ kind: 'effort', effort: null });
    expect(nativeSlashAction('/effort turbo')).toMatchObject({ kind: 'refuse', message: expect.stringContaining('Unknown effort level') });
    expect(nativeSlashAction('/rename Berth planner pass')).toEqual({ kind: 'rename', title: 'Berth planner pass' });
    expect(nativeSlashAction('/clear')).toMatchObject({ kind: 'refuse', message: expect.stringContaining('new session') });
    expect(nativeSlashAction('/reset')).toMatchObject({ kind: 'refuse' });
    expect(nativeSlashAction('/exit')).toMatchObject({ kind: 'refuse' });
    // sent to the CLI as typed
    expect(nativeSlashAction('/model')).toBeUndefined();
    expect(nativeSlashAction('/compact keep the API notes')).toBeUndefined();
    expect(nativeSlashAction('/context')).toBeUndefined();
    expect(nativeSlashAction('Fix the header')).toBeUndefined();
  });
});
