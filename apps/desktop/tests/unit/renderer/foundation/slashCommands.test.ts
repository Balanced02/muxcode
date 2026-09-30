// Composer "/" menu helpers (lib/slashCommands; ARCHITECTURE §6): the trigger, the ranking, and the commands MuxCode runs itself.
import { describe, expect, it } from 'vitest';
import type { SlashCommandInfo } from '@shared/models';
import { activeSlash, namesCommand, nativeSlashAction, rankSlashCommands } from '../../../../src/renderer/src/lib/slashCommands';
import { FOCUS_REFUSAL } from '@shared/slashCommands';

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

  it('rankSlashCommands: name prefix, then alias prefix, name substring, description; alphabetical within; only /exit stays hidden', () => {
    // /clear is in the list now: MuxCode implements it (§5.8d), so it is offered like any other command.
    expect(names(rankSlashCommands(COMMANDS, ''))).toEqual(['berth-report', 'clear', 'code-review', 'compact', 'context', 'usage']);
    // usage via its alias "cost"; clear last, only because "Clear conversation history…" has "co" in its description.
    expect(names(rankSlashCommands(COMMANDS, 'co'))).toEqual(['code-review', 'compact', 'context', 'usage', 'clear']);
    expect(names(rankSlashCommands(COMMANDS, 'REV'))).toEqual(['code-review']);
    expect(names(rankSlashCommands(COMMANDS, 'week'))).toEqual(['berth-report']);                              // description
    expect(names(rankSlashCommands(COMMANDS, 'cle'))).toEqual(['clear', 'compact']);   // the name first, then "Clear conversation…" in compact's description
    expect(names(rankSlashCommands(COMMANDS, 'res'))).toEqual(['clear']);   // via its alias "reset" — "review" does not start with "res"
  });

  it('namesCommand: the full name or an alias, case-insensitive', () => {
    expect(namesCommand(COMMANDS[0]!, 'usage')).toBe(true);
    expect(namesCommand(COMMANDS[0]!, 'Cost')).toBe(true);
    expect(namesCommand(COMMANDS[0]!, 'usa')).toBe(false);
  });

  it('rankSlashCommands never offers /focus (CLI 2.1.284) or /exit, whatever the query', () => {
    // 2.1.284's initialize.commands lists `focus` ("Toggle focus view: just your prompt, summary, and response", TF 5.6). It would tell
    // the model the owner reads only the final message of each turn, while MuxCode's transcript shows the whole turn.
    const withFocus: SlashCommandInfo[] = [...COMMANDS, { name: 'focus', description: 'Toggle focus view: just your prompt, summary, and response', argumentHint: '[on|off]' },
      { name: 'exit', description: 'Exit the REPL', aliases: ['quit'] }];
    expect(names(rankSlashCommands(withFocus, ''))).toEqual(['berth-report', 'clear', 'code-review', 'compact', 'context', 'usage']);
    expect(names(rankSlashCommands(withFocus, 'focu'))).toEqual([]);
    expect(names(rankSlashCommands(withFocus, 'toggle'))).toEqual([]);   // not through its description either
  });

  it('nativeSlashAction: /model, /effort, /rename and /clear run through MuxCode; /exit and /focus are refused', () => {
    expect(nativeSlashAction('/model claude-opus-4-8')).toEqual({ kind: 'model', model: 'claude-opus-4-8' });
    // /effort yields a *choice*, not a level: the composer runs it through setEffortChoice, so a typed level turns ultracode off
    // exactly as picking that segment does, and "ultracode" is one of the entries (the CLI's own /effort lists it).
    expect(nativeSlashAction('  /effort HIGH ')).toEqual({ kind: 'effort', choice: 'high' });
    expect(nativeSlashAction('/effort default')).toEqual({ kind: 'effort', choice: null });
    expect(nativeSlashAction('/effort auto')).toEqual({ kind: 'effort', choice: null });
    expect(nativeSlashAction('/effort ultracode')).toEqual({ kind: 'effort', choice: 'ultracode' });
    expect(nativeSlashAction('/effort ULTRACODE')).toEqual({ kind: 'effort', choice: 'ultracode' });
    expect(nativeSlashAction('/effort turbo')).toMatchObject({ kind: 'refuse', message: expect.stringContaining('Unknown effort level') });
    expect(nativeSlashAction('/effort turbo')).toMatchObject({ kind: 'refuse', message: expect.stringContaining('ultracode') });
    expect(nativeSlashAction('/rename Berth planner pass')).toEqual({ kind: 'rename', title: 'Berth planner pass' });
    // /clear used to be refused, because MuxCode's record did not follow a CLI-side clear. It implements the clear itself now (§5.8d).
    expect(nativeSlashAction('/clear')).toEqual({ kind: 'clear' });
    expect(nativeSlashAction('/reset')).toEqual({ kind: 'clear' });
    expect(nativeSlashAction('/new')).toEqual({ kind: 'clear' });
    // The rest of the line is not an argument to /clear — it is the next message, and it survives the clear (§5.8d).
    expect(nativeSlashAction('/clear now fix the header')).toEqual({ kind: 'clear', message: 'now fix the header' });
    expect(nativeSlashAction('/reset  and try again  ')).toEqual({ kind: 'clear', message: 'and try again' });
    expect(nativeSlashAction('/exit')).toMatchObject({ kind: 'refuse' });
    expect(nativeSlashAction('/quit')).toMatchObject({ kind: 'refuse' });
    // /focus (2.1.284): refused with or without an argument, and never sent to the CLI (TF 5.6).
    expect(nativeSlashAction('/focus')).toEqual({ kind: 'refuse', message: FOCUS_REFUSAL });
    expect(nativeSlashAction('/focus on')).toEqual({ kind: 'refuse', message: FOCUS_REFUSAL });
    expect(nativeSlashAction(' /FOCUS off ')).toEqual({ kind: 'refuse', message: FOCUS_REFUSAL });
    // sent to the CLI as typed
    expect(nativeSlashAction('/model')).toBeUndefined();
    expect(nativeSlashAction('/compact keep the API notes')).toBeUndefined();
    expect(nativeSlashAction('/context')).toBeUndefined();
    expect(nativeSlashAction('Fix the header')).toBeUndefined();
  });
});
