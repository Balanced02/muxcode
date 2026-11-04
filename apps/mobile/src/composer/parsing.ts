// The composer's text edits: what "/" and "@" open, and what picking an entry does to the draft and the caret.
//
// The matching itself is **not here**. `activeMention`, `activeSlash`, `rankSlashCommands` and `nativeSlashAction` are
// `@shared/mentions` and `@shared/slashCommands` — the desktop composer's own helpers, extracted so the two cannot drift
// (docs/REMOTE.md §7). What this module adds is the part that genuinely differs: a React Native `TextInput` is a controlled
// value plus a `selection`, so every edit has to hand back both the new text and where the caret goes, instead of poking a DOM
// node afterwards.
//
// Pure TypeScript: no React, no React Native.

import { activeMention, basename, composePrompt, formatMention, isImagePath } from '@shared/mentions';
import { activeSlash, nativeSlashAction, type NativeSlash, type NativeSlashHints } from '@shared/slashCommands';
import type { PromptAttachment, SlashCommandInfo } from '@shared/models';
import { codexMessageRefusal, copilotMessageRefusal, featureUnavailableReason, grokMessageRefusal, type AgentProvider } from '@shared/providers';

export { activeMention, activeSlash };

/**
 * Why an "@"-picked file can't attach to this session, else undefined: a provider that can't take images refuses one by its extension
 * (isImagePath), said at the pick. Grok takes images, so this is undefined there.
 */
export function attachRefusal(provider: AgentProvider, path: string): string | undefined {
  const reason = featureUnavailableReason('images', provider);
  return reason && isImagePath(path) ? `Couldn't attach ${basename(path) || path}: ${reason}` : undefined;
}

/**
 * Why a message can't go to this session, else undefined: on Grok, Copilot or Codex, the Mac's own sentence for a refused command
 * over the text with its chips folded in, as it is sent. An image is not refused. The draft stays.
 */
export function sendRefusal(provider: AgentProvider, typed: string, chips: readonly PromptAttachment[]): string | undefined {
  const text = composePrompt(typed, chips.map((a) => a.path));
  if (provider === 'grok') return grokMessageRefusal(text);
  if (provider === 'copilot') return copilotMessageRefusal(text);
  if (provider === 'codex') return codexMessageRefusal(text);
  return undefined;
}

/**
 * Where the phone sends someone whose command MuxCode refuses. The desktop names ⌘⇧N and the esc key; neither exists here, so
 * the two sentences name the controls this app actually has (docs/REMOTE.md §9: never point at an affordance that is not there).
 */
export const PHONE_SLASH_HINTS: Required<NativeSlashHints> = Object.freeze({
  stopTurn: 'Tap Stop to end the turn, or archive the session.',
});

/** `nativeSlashAction` with the phone's wording. Same rules, same refusals — only the "go here instead" changes. */
export function phoneSlashAction(text: string): NativeSlash | undefined {
  return nativeSlashAction(text, PHONE_SLASH_HINTS);
}

/** A draft and where the caret sits in it: what a `TextInput` needs back from every edit below. */
export interface DraftEdit {
  text: string;
  caret: number;
}

/**
 * The `@` button: inserts an `@` at the caret, with a space before it when the character behind is not whitespace, so
 * "see@src" cannot happen. The caret lands after the `@`, which is what opens the file list.
 */
export function insertMentionTrigger(text: string, caret: number): DraftEdit {
  const at = clamp(caret, text.length);
  const needsSpace = at > 0 && !/\s/.test(text[at - 1]!);
  const insert = needsSpace ? ' @' : '@';
  return { text: text.slice(0, at) + insert + text.slice(at), caret: at + insert.length };
}

/**
 * Picking a file from the list: the half-typed `@query` comes out of the draft and the file becomes a chip, exactly as on the
 * desktop — the chips are re-appended as one trailing line of mentions by `composePrompt` when the message is sent, so a path
 * with a space stays one token.
 */
export function pickMention(text: string, caret: number, mention: { start: number }): DraftEdit {
  const at = clamp(caret, text.length);
  const start = clamp(mention.start, text.length);
  return { text: text.slice(0, start) + text.slice(at), caret: start };
}

/** Adds a chip unless that path is already one. De-duplicated by path, like the desktop's `addAttachment`. */
export function addAttachment(list: readonly PromptAttachment[], next: PromptAttachment): PromptAttachment[] {
  return list.some((a) => a.path === next.path) ? [...list] : [...list, next];
}

export function removeAttachment(list: readonly PromptAttachment[], path: string): PromptAttachment[] {
  return list.filter((a) => a.path !== path);
}

/**
 * Completing a "/" command: the command's name replaces the word being typed and a space follows it, so an argument can be
 * typed straight away. Anything after that first word is kept — the owner may have typed the argument first.
 */
export function completeCommand(text: string, slash: { end: number }, command: Pick<SlashCommandInfo, 'name'>): DraftEdit {
  const head = `/${command.name} `;
  const rest = text.slice(clamp(slash.end, text.length)).replace(/^\s+/, '');
  return { text: head + rest, caret: head.length };
}

/**
 * A file path typed straight into the draft as a mention — what the "attach" affordance produces when there is no chip list to
 * put it in. Kept beside the others because the quoting rule for a path with a space is `formatMention`'s, not this module's.
 */
export function insertMentionPath(text: string, caret: number, path: string): DraftEdit {
  const at = clamp(caret, text.length);
  const before = text.slice(0, at);
  const needsSpace = before !== '' && !/\s$/.test(before);
  const insert = `${needsSpace ? ' ' : ''}${formatMention(path)} `;
  return { text: before + insert + text.slice(at), caret: at + insert.length };
}

function clamp(n: number, max: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return n > max ? max : Math.floor(n);
}
