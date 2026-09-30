// What the live Sonnet 5.5 case (realSetup.test.ts, case f) records about the level and ultracode its turns ran at (tests/live/sessionDiag.ts).
// A profile whose settings.json turns ultracode on starts every session of that profile with it, and MuxCode pairs it with xhigh (§5.8
// alignSettingsUltracode), so the case's thinking counts cannot be read without the configuration that produced them.
import { describe, expect, it } from 'vitest';
import type { Conversation, LiveSessionState } from '@shared/models';
import { runConfig, runConfigNote } from '../../live/sessionDiag';

const live = (o: Partial<LiveSessionState>): LiveSessionState => o as LiveSessionState;
const conversation = (o: Partial<Conversation>): Conversation => o as Conversation;

describe('the live Sonnet 5.5 case: the level and ultracode a turn ran at', () => {
  it("names a settings file's ultracode, which MuxCode paired with xhigh, apart from the conversation's own", () => {
    const paired = live({ effort: { requested: 'xhigh', applied: 'xhigh' }, ultracode: { requested: true, applied: true } });
    expect(runConfig(paired, conversation({}))).toEqual({
      conversationEffort: null, effort: { requested: 'xhigh', applied: 'xhigh' }, ultracode: { requested: true, applied: true }, ultracodeFrom: 'settings',
    });
    expect(runConfig(paired, conversation({ effort: 'xhigh', ultracode: true })).ultracodeFrom).toBe('conversation');
  });

  it('records no ultracode when the CLI does not run it, and what little is known without a process', () => {
    const off = live({ effort: { requested: null, applied: 'medium' }, ultracode: { requested: false, applied: false } });
    expect(runConfig(off, conversation({ effort: null }))).toEqual({
      conversationEffort: null, effort: { requested: null, applied: 'medium' }, ultracode: { requested: false, applied: false }, ultracodeFrom: null,
    });
    expect(runConfig(undefined, conversation({ effort: 'high' }))).toEqual({ conversationEffort: 'high', effort: null, ultracode: null, ultracodeFrom: null });
  });

  it('says in one shape-only line when a turn ran with ultracode, and nothing otherwise', () => {
    const paired = runConfig(live({ effort: { requested: 'xhigh', applied: 'xhigh' }, ultracode: { requested: true, applied: true } }), conversation({}));
    expect(runConfigNote('sonnet:source', paired)).toBe(
      "[live] sonnet:source ran with ultracode from a settings file, at xhigh by the end of the turn (MuxCode pairs it after the spawn, while the first message is on its way)",
    );
    expect(runConfigNote('sonnet:fork', runConfig(live({ ultracode: { requested: false, applied: false } }), conversation({})))).toBeUndefined();
  });
});
