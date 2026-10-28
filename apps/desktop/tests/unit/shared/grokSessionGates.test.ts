// The shared rules both clients gate a Grok session's controls with (ARCHITECTURE §2e, DESIGN §6.22): which agent a session runs on,
// why a Claude-only control is off, which model and effort pair a session reads, the "/" commands MuxCode refuses, the mode copy, the
// inherited-mode warning (grok design R1, TF 10.12), the deny-ends-turn line (D26) and the Grok model names. Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { AccountModel } from '@shared/models';
import { homeDefaultModel, modelLabel, selectedModelValue } from '@shared/modelNames';
import { inheritedModeRemedy, inheritedModeSentence, inheritedModeWarning, modeDescriptionFor, MODE_META } from '@shared/permissionModes';
import {
  DENY_ENDS_TURN_NOTED, denyEndsTurnLine, denyEndsTurnNote, denyNoteRefusal, PLAIN_DENY_MESSAGE, requestAsker,
} from '@shared/permissionRequest';
import {
  featureUnavailableReason, grokSlashMenu, grokSlashRefusal, latestSegmentOf, sessionModelSettings, sessionProvider, type ProviderFeature,
} from '@shared/providers';

const GROK_MODELS: AccountModel[] = [
  { value: 'grok-4.7', displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
  { value: 'grok-4.5', displayName: 'Grok 4.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
];
const CLAUDE_MODELS: AccountModel[] = [
  { value: 'default', displayName: 'Default (recommended)' },
  { value: 'opus', displayName: 'Opus' },
];

describe('sessionProvider / latestSegmentOf', () => {
  it('the live tag wins, then the latest segment, then the account; untagged live is not read as Claude', () => {
    expect(sessionProvider({ provider: 'grok' }, {}, {})).toBe('grok');
    expect(sessionProvider({}, { provider: 'grok' }, {})).toBe('grok');
    expect(sessionProvider({}, undefined, { provider: 'grok' })).toBe('grok');
    expect(sessionProvider({}, {}, { provider: 'grok' })).toBe('claude');   // a Claude segment decides, whatever the account
    expect(sessionProvider(undefined, undefined, undefined)).toBe('claude');
  });

  it('the latest segment is the highest index, whatever the order', () => {
    expect(latestSegmentOf([{ index: 1, id: 'b' }, { index: 0, id: 'a' }])?.id).toBe('b');
    expect(latestSegmentOf([])).toBeUndefined();
    expect(latestSegmentOf(undefined)).toBeUndefined();
  });
});

describe('featureUnavailableReason', () => {
  const features: ProviderFeature[] = ['images', 'ultracode', 'chrome', 'agentBrowser', 'computer', 'backgroundAgents'];

  it('Claude has every control; a Grok session has images and lacks the rest, each with its own reason', () => {
    for (const f of features) expect(featureUnavailableReason(f, 'claude'), f).toBeUndefined();
    expect(featureUnavailableReason('images', 'grok')).toBeUndefined();
    const off = features.filter((f) => f !== 'images');
    const reasons = off.map((f) => featureUnavailableReason(f, 'grok'));
    expect(reasons.every((r) => typeof r === 'string' && r.length > 0)).toBe(true);
    expect(new Set(reasons).size).toBe(off.length);
  });
});

describe('sessionModelSettings', () => {
  const conv = { model: 'opus', effort: 'max' as const, ultracode: true, agentSettings: { grok: { model: 'grok-4.5', effort: 'low' as const } } };

  it("Claude reads Conversation.model/effort/ultracode; Grok reads agentSettings.grok and never ultracode", () => {
    expect(sessionModelSettings(conv, 'claude')).toEqual({ model: 'opus', effort: 'max', ultracode: true });
    expect(sessionModelSettings(conv, 'grok')).toEqual({ model: 'grok-4.5', effort: 'low', ultracode: false });
  });

  it("a Grok session with nothing chosen has no model — never the Claude one (D20)", () => {
    expect(sessionModelSettings({ model: 'opus' }, 'grok')).toEqual({ ultracode: false });
    expect(sessionModelSettings(undefined, 'claude')).toEqual({ ultracode: false });
    expect(sessionModelSettings({ agentSettings: { grok: { effort: null } } }, 'grok')).toEqual({ effort: null, ultracode: false });
  });
});

describe('Grok slash commands', () => {
  it('a refused command gets main\'s sentence; anything else, or a path, is not refused', () => {
    expect(grokSlashRefusal('/always-approve on')).toBe("MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask.");
    expect(grokSlashRefusal('/login')).toMatch(/^MuxCode doesn't run \/login on Grok sessions: sign in from Accounts/);
    expect(grokSlashRefusal('/approve-all')).toBe("MuxCode doesn't run /approve-all on Grok sessions: it could change approvals or the sign-in.");
    expect(grokSlashRefusal('/compact')).toBeUndefined();
    expect(grokSlashRefusal('/Users/alex/auth.ts is broken')).toBeUndefined();
    expect(grokSlashRefusal('please /login')).toBeUndefined();
  });

  it('the "/" menu leaves out every refused command, by name or alias', () => {
    const menu = grokSlashMenu([
      { name: 'compact' }, { name: 'always-approve' }, { name: 'yolo' }, { name: 'init', aliases: ['setup'] },
      { name: 'trust', aliases: ['auth-folder'] }, { name: 'import-claude' }, { name: 'settings' }, { name: 'logout' },
    ]);
    expect(menu.map((c) => c.name)).toEqual(['compact', 'init']);
  });
});

describe('mode copy on a Grok session', () => {
  it('Ask and Bypass say switching restarts Grok; Claude keeps MODE_META', () => {
    expect(modeDescriptionFor('default', 'grok')).toBe(`${MODE_META.default.description} Switching restarts Grok.`);
    expect(modeDescriptionFor('bypassPermissions', 'grok')).toBe(`${MODE_META.bypassPermissions.description} Switching restarts Grok.`);
    expect(modeDescriptionFor('plan', 'grok')).toBe(MODE_META.plan.description);
    for (const m of ['default', 'bypassPermissions', 'acceptEdits'] as const) {
      expect(modeDescriptionFor(m, 'claude')).toBe(MODE_META[m].description);
      expect(modeDescriptionFor(m)).toBe(MODE_META[m].description);
    }
  });

  it("the inherited-mode warning names where it comes from and the mode (R1, TF 10.12)", () => {
    expect(inheritedModeWarning({ mode: 'acceptEdits', source: 'user' })).toBe("Grok also follows ~/.claude's default mode: Accept edits");
    expect(inheritedModeWarning({ mode: 'plan', source: 'project' })).toBe("Grok also follows this project's .claude default mode: Plan");
  });

  it('the whole warning adds where to change it: the chip\'s tooltip and accessible name, the mode menu and the phone say it (DESIGN §6.22)', () => {
    const user = { mode: 'acceptEdits', source: 'user' } as const;
    expect(inheritedModeRemedy(user)).toBe(
      'MuxCode can\'t turn it off over ACP: change permissions.defaultMode ("acceptEdits") in ~/.claude/settings.json or settings.local.json.',
    );
    expect(inheritedModeSentence(user)).toBe(`${inheritedModeWarning(user)}. ${inheritedModeRemedy(user)}`);
    expect(inheritedModeRemedy({ mode: 'plan', source: 'project' })).toContain("in the project's .claude/settings.json or settings.local.json.");
  });
});

describe('the Grok permission card copy', () => {
  it('says the deny ends the turn, and that a typed note goes next (D26)', () => {
    expect(denyEndsTurnLine({ note: 'typed' })).toBe(DENY_ENDS_TURN_NOTED);
    expect(DENY_ENDS_TURN_NOTED).toBe('Ends this turn — your note is sent next');
    expect(denyEndsTurnLine({ note: 'empty' })).toBe(
      "Deny ends Grok's turn. Type a note below first to tell Grok what to do instead; it is sent as your next message.",
    );
    expect(denyEndsTurnLine()).toBe("Deny ends Grok's turn.");
  });

  it('a plain deny is no note; a note that is a refused command is refused before it is sent (D12, D26)', () => {
    expect(PLAIN_DENY_MESSAGE).toBe('The user denied this tool use.');
    expect(denyEndsTurnNote(PLAIN_DENY_MESSAGE)).toBeUndefined();
    expect(denyEndsTurnNote('  ')).toBeUndefined();
    expect(denyEndsTurnNote(undefined)).toBeUndefined();
    expect(denyEndsTurnNote(' Keep the old strings ')).toBe('Keep the old strings');
    expect(denyNoteRefusal('/always-approve on')).toBe("MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask.");
    expect(denyNoteRefusal('/login')).toBe(grokSlashRefusal('/login'));
    expect(denyNoteRefusal('Keep the old strings')).toBeUndefined();
    expect(denyNoteRefusal(PLAIN_DENY_MESSAGE)).toBeUndefined();
  });

  it("names a subagent's request", () => {
    expect(requestAsker({ fromSubagent: true }, 'Grok')).toBe("Grok's subagent");
    expect(requestAsker({}, 'Grok')).toBe('Grok');
  });
});

describe('Grok model names', () => {
  it("with nothing chosen a Grok session names and checks its home's default model; the running one wins the name", () => {
    expect(homeDefaultModel(GROK_MODELS)).toBe('grok-4.7');
    expect(modelLabel(undefined, undefined, GROK_MODELS)).toBe('Grok 4.7');
    expect(modelLabel(undefined, 'grok-4.5', GROK_MODELS)).toBe('Grok 4.5');
    expect(modelLabel('grok-4.5', 'grok-4.7', GROK_MODELS)).toBe('Grok 4.5');
    expect(selectedModelValue(undefined, GROK_MODELS)).toBe('grok-4.7');
    expect(selectedModelValue('grok-4.5', GROK_MODELS)).toBe('grok-4.5');
  });

  it("a Claude list, which has no isDefault, reads exactly as before", () => {
    expect(homeDefaultModel(CLAUDE_MODELS)).toBeUndefined();
    expect(modelLabel(undefined, undefined, CLAUDE_MODELS)).toBe('Default');
    expect(selectedModelValue(undefined, CLAUDE_MODELS)).toBe('default');
    expect(selectedModelValue(undefined, [{ value: 'opus' }])).toBeUndefined();
    expect(modelLabel(undefined, undefined, [{ value: 'opus' }])).toBe('Default');
  });
});
