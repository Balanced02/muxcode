// The composer's text edits, and the proof that the matching behind them is the desktop's.
//
// `activeMention`, `activeSlash`, `rankSlashCommands` and `nativeSlashAction` are `@shared`; the first block here is a
// deliberate smoke test that the phone is wired to those and not to a copy of them (docs/REMOTE.md §7). The rest is what is
// genuinely phone-side: a `TextInput` is a value plus a caret, so every edit has to hand back both.

import { describe, expect, it } from 'vitest';

import type { SlashCommandInfo } from '@shared/models';
import { FOCUS_REFUSAL, rankSlashCommands } from '@shared/slashCommands';

import {
  activeMention, activeSlash, addAttachment, completeCommand, insertMentionPath, insertMentionTrigger,
  PHONE_SLASH_HINTS, phoneSlashAction, pickMention, removeAttachment,
} from '@mobile/composer/parsing';

const COMMANDS: SlashCommandInfo[] = [
  { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<instructions>' },
  { name: 'context', description: 'Visualize current context usage' },
  { name: 'clear', description: 'Clear conversation history', aliases: ['reset', 'new'] },
];

describe("the matchers are the desktop composer's", () => {
  it('opens a mention on a half-typed path and not on an email', () => {
    expect(activeMention('Check @car', 10)).toEqual({ start: 6, query: 'car' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMention('mail alex@example', 17)).toBeNull();
    expect(activeMention('done @src/a.ts ', 15)).toBeNull();          // the mention ended at the space
  });

  it('opens a command only on a "/" that starts the draft, while the caret is in that first word', () => {
    expect(activeSlash('/comp', 5)).toEqual({ query: 'comp', end: 5 });
    expect(activeSlash('/compact keep the API notes', 4)).toEqual({ query: 'com', end: 8 });
    expect(activeSlash('Run /compact', 12)).toBeNull();
    expect(activeSlash('/Users/alex/notes.md is wrong', 12)).toBeNull();
  });

  it('offers /clear in the menu, exactly as the Mac does', () => {
    // It was hidden on both clients while MuxCode refused it; it runs on both now (§5.8d), so both offer it.
    expect(rankSlashCommands(COMMANDS, '').map((c) => c.name)).toEqual(['clear', 'compact', 'context']);
  });
});

describe('phoneSlashAction', () => {
  it("runs MuxCode's own controls for /model, /effort and /rename", () => {
    expect(phoneSlashAction('/model claude-opus-4-8')).toEqual({ kind: 'model', model: 'claude-opus-4-8' });
    // A *choice*, which the session screen runs through effortPickSteps: the same two calls the sheet makes, in the same order.
    expect(phoneSlashAction('/effort HIGH')).toEqual({ kind: 'effort', choice: 'high' });
    expect(phoneSlashAction('/effort default')).toEqual({ kind: 'effort', choice: null });
    expect(phoneSlashAction('/effort ultracode')).toEqual({ kind: 'effort', choice: 'ultracode' });
    expect(phoneSlashAction('/rename Berth planner pass')).toEqual({ kind: 'rename', title: 'Berth planner pass' });
    expect(phoneSlashAction('/compact keep the API notes')).toBeUndefined();
  });

  it('runs /clear on the phone too, and refuses /exit with a route this app actually has', () => {
    // /clear used to be refused here, because MuxCode's record did not follow a CLI-side clear. It implements the clear itself now
    // (§5.8d), and the phone reaches the same endpoint the Mac does — the aliases come with it.
    for (const typed of ['/clear', '/reset', '/new']) {
      expect(phoneSlashAction(typed)).toEqual({ kind: 'clear' });
    }
    // Anything after the command is the next message, carried through the clear rather than swallowed by it (§5.8d).
    expect(phoneSlashAction('/clear now fix the header')).toEqual({ kind: 'clear', message: 'now fix the header' });

    const exited = phoneSlashAction('/exit');
    expect(exited && 'message' in exited ? exited.message : '').toContain(PHONE_SLASH_HINTS.stopTurn);
    expect(exited && 'message' in exited ? exited.message : '').not.toContain('esc');
  });

  it('neither offers nor sends /focus (CLI 2.1.284), exactly as the Mac', () => {
    // A phone reading a MuxCode transcript sees the whole turn, like the Mac: the model must not be told otherwise (TF 5.6).
    const listed: SlashCommandInfo[] = [...COMMANDS, { name: 'focus', description: 'Toggle focus view: just your prompt, summary, and response' }];
    expect(rankSlashCommands(listed, 'f').map((c) => c.name)).toEqual([]);
    expect(phoneSlashAction('/focus on')).toEqual({ kind: 'refuse', message: FOCUS_REFUSAL });
  });
});

describe('editing the draft', () => {
  it('inserts "@" with a space in front when the character behind is not whitespace', () => {
    expect(insertMentionTrigger('', 0)).toEqual({ text: '@', caret: 1 });
    expect(insertMentionTrigger('see', 3)).toEqual({ text: 'see @', caret: 5 });
    expect(insertMentionTrigger('see ', 4)).toEqual({ text: 'see @', caret: 5 });
    expect(insertMentionTrigger('see it', 3)).toEqual({ text: 'see @ it', caret: 5 });
  });

  it('takes the half-typed mention back out when a file is picked: the chip carries it instead', () => {
    const text = 'Look at @src/co';
    const mention = activeMention(text, text.length)!;
    expect(pickMention(text, text.length, mention)).toEqual({ text: 'Look at ', caret: 8 });
  });

  it('completes a command and keeps an argument that was typed first', () => {
    expect(completeCommand('/comp', { end: 5 }, { name: 'compact' })).toEqual({ text: '/compact ', caret: 9 });
    expect(completeCommand('/com keep the API notes', { end: 4 }, { name: 'compact' })).toEqual({
      text: '/compact keep the API notes',
      caret: 9,
    });
  });

  it('quotes a path with a space when it goes into the text, as the CLI reads it', () => {
    expect(insertMentionPath('see', 3, 'docs/release notes.md')).toEqual({ text: 'see @"docs/release notes.md" ', caret: 29 });
    expect(insertMentionPath('', 0, 'src/app.ts')).toEqual({ text: '@src/app.ts ', caret: 12 });
  });

  it('clamps a caret it is given out of range rather than producing a torn draft', () => {
    expect(insertMentionTrigger('abc', 99)).toEqual({ text: 'abc @', caret: 5 });
    expect(insertMentionTrigger('abc', -1)).toEqual({ text: '@abc', caret: 1 });
  });
});

describe('attachment chips', () => {
  it('de-duplicates by path and removes by path', () => {
    const one = addAttachment([], { path: 'src/app.ts', kind: 'file' });
    expect(addAttachment(one, { path: 'src/app.ts', kind: 'image' })).toEqual(one);
    expect(removeAttachment(one, 'src/app.ts')).toEqual([]);
    expect(removeAttachment(one, 'src/other.ts')).toEqual(one);
  });
});
