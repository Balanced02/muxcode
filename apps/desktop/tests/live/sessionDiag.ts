// What the live Sonnet 5.5 case (realSetup.test.ts, case f) records about the level and ultracode each of its turns ran at, beside the
// thinking counts transcriptDiag.ts reads: a count means little without the configuration that produced it. Kept apart so a unit test can
// pin it (tests/unit/live/sessionDiag.test.ts), since the live case itself runs only with MUXCODE_LIVE=1 and MUXCODE_LIVE_SONNET=1.
//
// A profile whose settings.json has `"ultracode": true` starts every session of that profile with ultracode on at the session's own level,
// and MuxCode pairs it with xhigh after the spawn (ARCHITECTURE §5.8 alignSettingsUltracode, TF 5.10) while the first message is already
// on its way. So a turn on such a profile runs with standing workflow orchestration, starting at the file's level and at xhigh by its end.
// Nothing here reads a settings file: the process's own answer (get_settings, as MuxCode read it back) says so.
import type { Conversation, EffortLevel, LiveSessionState } from '@shared/models';

export interface RunConfig {
  /** Conversation.effort: the level the conversation stores; null = the model's default. */
  conversationEffort: EffortLevel | null;
  /** live.effort and live.ultracode at the end of the turn; null without a process. */
  effort: { requested?: EffortLevel | null; applied?: EffortLevel | null } | null;
  ultracode: { requested?: boolean; applied?: boolean } | null;
  /** Whose ultracode the process ran: the conversation's own (Conversation.ultracode), a settings file's, or none. */
  ultracodeFrom: 'conversation' | 'settings' | null;
}

/** The level and ultracode a turn ran at, read from the session's state after the turn. Shape only: no path, account or text. */
export function runConfig(live: LiveSessionState | undefined, conversation: Conversation): RunConfig {
  const on = live?.ultracode ? (live.ultracode.applied ?? live.ultracode.requested) === true : false;
  return {
    conversationEffort: conversation.effort ?? null,
    effort: live?.effort ? { ...live.effort } : null,
    ultracode: live?.ultracode ? { ...live.ultracode } : null,
    ultracodeFrom: on ? (conversation.ultracode === true ? 'conversation' : 'settings') : null,
  };
}

/** One shape-only log line when a turn ran with ultracode, so a run's reader sees it without opening diagnostics.json; else undefined. */
export function runConfigNote(label: string, config: RunConfig): string | undefined {
  if (!config.ultracodeFrom) return undefined;
  const from = config.ultracodeFrom === 'settings' ? 'a settings file' : "the conversation's own pick";
  const level = config.effort?.applied ?? config.effort?.requested ?? "the model's default";
  return `[live] ${label} ran with ultracode from ${from}, at ${level} by the end of the turn (MuxCode pairs it after the spawn, while the first message is on its way)`;
}
