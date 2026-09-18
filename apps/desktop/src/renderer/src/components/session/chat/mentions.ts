// @-mentions in prompts, now shared with the phone (docs/REMOTE.md §7: "extractions from the renderer, so the clients cannot
// diverge … the renderer re-exports every name, so its own call sites are unchanged").
//
// The implementation is `packages/shared/src/mentions.ts`. This file stays so that TurnBlocks, the Composer and the renderer's
// own tests keep importing it from where they always did.

export { activeMention, basename, composePrompt, findMentions, formatMention, parsePrompt, type ParsedPrompt } from '@shared/mentions';
