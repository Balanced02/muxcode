// The provider tables (ARCHITECTURE §2e): which provider a record belongs to, what each one can do, the modes a Grok session runs,
// the handoffs between providers, the Grok slash commands MuxCode never sends, and the Grok transcript path the store pins segments to.
import { describe, expect, it } from 'vitest';
import type { HandoffMode, PermissionMode } from '@shared/models';
import {
  GROK_BYPASS_VERIFIED, GROK_NO_DEFAULT, GROK_NO_ROUTINES, GROK_REFUSED_SLASH, GROK_SESSIONS_UNAVAILABLE, GROK_SIGN_IN_UNAVAILABLE, PROVIDER_CAPS,
  PROVIDER_COMPANY, availableHandoffMode, crossProviderAckDetail, crossProviderModelLine, crossesProvider, defaultAccountUnavailable,
  effectiveModeFor, grokMessageRefusal, grokSlashMenu, grokSlashRefusal, handoffModeUnavailableReason, handoffModes, handoffUnavailable,
  permissionModeUnavailableReason, providerOf, refusedGrokSlash, regenerateUnavailableReason, routineAccountUnavailable, summaryOnlyHandoff,
} from '@shared/providers';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import { ALL_MODES, availableCycleModes, nextMode } from '@shared/permissionModes';
import { ACP_OPTION_SUGGESTION, matchingPermissionSuggestions, offersLastingRule, suggestionsHint, suggestionsLabel } from '@shared/permissions';

const SID = '00000000-0000-7000-8000-000000000000';
const GROK_PATH = `/Users/alex/.grok/sessions/${encodeURIComponent('/Users/alex/Projects/harbor')}/${SID}/updates.jsonl`;

describe('providerOf', () => {
  it("is 'grok' only for a literal provider: 'grok'; absent, junk and null are Claude", () => {
    expect(providerOf({ provider: 'grok' })).toBe('grok');
    expect(providerOf({})).toBe('claude');
    expect(providerOf(undefined)).toBe('claude');
    expect(providerOf(null)).toBe('claude');
    for (const junk of ['claude', 'Grok', 'GROK', '', 1, true, {}]) expect(providerOf({ provider: junk } as never), String(junk)).toBe('claude');
  });
});

describe('PROVIDER_CAPS', () => {
  it('Claude keeps every capability it has today; Grok has images and a deny that ends the turn', () => {
    const { name: _c, permissionModes: _cm, ...claude } = PROVIDER_CAPS.claude;
    expect(Object.values(claude).every((v) => v === true || v === false)).toBe(true);
    expect(Object.entries(claude).filter(([, v]) => !v).map(([k]) => k)).toEqual(['denyEndsTurn']);
    const { name: _g, permissionModes: _gm, ...grok } = PROVIDER_CAPS.grok;
    expect(Object.entries(grok).filter(([, v]) => v).map(([k]) => k)).toEqual(['images', 'denyEndsTurn']);
    expect(Object.keys(grok).sort()).toEqual(Object.keys(claude).sort());
  });

  it('every mode has an entry for both providers; Claude supports all six', () => {
    for (const p of ['claude', 'grok'] as const) expect(Object.keys(PROVIDER_CAPS[p].permissionModes).sort()).toEqual([...ALL_MODES].sort());
    for (const m of ALL_MODES) expect(PROVIDER_CAPS.claude.permissionModes[m], m).not.toBe('unsupported');
  });

  it('Grok: Ask and Bypass (verified by TF 10.12) by restart; the other four are unsupported', () => {
    expect(GROK_BYPASS_VERIFIED).toBe(true);
    expect(PROVIDER_CAPS.grok.permissionModes).toEqual({
      default: 'restart', bypassPermissions: 'restart', acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', dontAsk: 'unsupported',
    });
  });
});

describe('permission modes per provider', () => {
  it('permissionModeUnavailableReason names why, and only for an unsupported mode', () => {
    for (const m of ALL_MODES) expect(permissionModeUnavailableReason(m, 'claude'), m).toBeUndefined();
    expect(permissionModeUnavailableReason('default', 'grok')).toBeUndefined();
    expect(permissionModeUnavailableReason('bypassPermissions', 'grok')).toBeUndefined();
    expect(permissionModeUnavailableReason('acceptEdits', 'grok')).toBe('Grok over ACP has no Accept edits mode');
    expect(permissionModeUnavailableReason('dontAsk', 'grok')).toBe("Grok over ACP has no Don't ask mode");
    expect(permissionModeUnavailableReason('plan', 'grok')).toBe("Grok's plan mode is not supported yet");
    expect(permissionModeUnavailableReason('auto', 'grok')).toBe("Grok's auto mode is not supported yet");
  });

  it('effectiveModeFor runs an unsupported stored mode as Ask and leaves the rest alone', () => {
    for (const m of ALL_MODES) expect(effectiveModeFor('claude', m), m).toBe(m);
    const grok: Record<PermissionMode, PermissionMode> = {
      default: 'default', bypassPermissions: 'bypassPermissions', acceptEdits: 'default', plan: 'default', auto: 'default', dontAsk: 'default',
    };
    for (const m of ALL_MODES) expect(effectiveModeFor('grok', m), m).toBe(grok[m]);
  });

  it('the ⇧Tab cycle on a Grok session is Ask ↔ Bypass, and Bypass still needs the Settings opt-in', () => {
    expect(availableCycleModes({ allowBypass: false, provider: 'grok' })).toEqual(['default']);
    expect(availableCycleModes({ allowBypass: true, provider: 'grok' })).toEqual(['default', 'bypassPermissions']);
    expect(nextMode('default', { allowBypass: true, provider: 'grok' })).toBe('bypassPermissions');
    expect(nextMode('bypassPermissions', { allowBypass: true, provider: 'grok' })).toBe('default');
    expect(nextMode('default', { allowBypass: false, provider: 'grok' })).toBe('default');
    // A stored Claude-only mode resolves to Ask, the first available.
    expect(nextMode('acceptEdits', { allowBypass: true, provider: 'grok' })).toBe('default');
    expect(nextMode('plan', { allowBypass: false, provider: 'grok' })).toBe('default');
  });

  it('a Claude session (provider absent or claude) cycles exactly as before', () => {
    for (const allowBypass of [false, true]) {
      for (const autoAvailable of [undefined, false, true]) {
        const before = availableCycleModes({ allowBypass, autoAvailable });
        expect(availableCycleModes({ allowBypass, autoAvailable, provider: 'claude' })).toEqual(before);
      }
    }
    expect(availableCycleModes({ allowBypass: true })).toEqual(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']);
    expect(availableCycleModes({ allowBypass: false, autoAvailable: false })).toEqual(['default', 'acceptEdits', 'plan']);
  });
});

describe('handoffs between providers', () => {
  it('handoffModes over all four pairs, and before any segment', () => {
    expect(handoffModes('claude', 'claude')).toEqual(['full_history', 'summary', 'clean']);
    expect(handoffModes('claude', 'grok')).toEqual(['summary', 'clean']);
    expect(handoffModes('grok', 'claude')).toEqual(['summary', 'clean']);
    expect(handoffModes('grok', 'grok')).toEqual(['summary', 'clean']);
    expect(handoffModes(undefined, 'claude')).toEqual(['full_history', 'summary', 'clean']);
    expect(handoffModes(undefined, 'grok')).toEqual(['summary', 'clean']);
  });

  it('handoffModeUnavailableReason explains only a mode the pair cannot take', () => {
    const all: HandoffMode[] = ['full_history', 'summary', 'clean'];
    for (const m of all) expect(handoffModeUnavailableReason(m, 'claude', 'claude', 'claude-work'), m).toBeUndefined();
    for (const [from, to] of [['claude', 'grok'], ['grok', 'claude'], ['grok', 'grok']] as const) {
      expect(handoffModeUnavailableReason('summary', from, to, 'x')).toBeUndefined();
      expect(handoffModeUnavailableReason('clean', from, to, 'x')).toBeUndefined();
    }
    expect(handoffModeUnavailableReason('full_history', 'claude', 'grok', 'grok-work'))
      .toBe("grok-work is a Grok account and can't read a Claude conversation. Continue with a summary or start clean.");
    expect(handoffModeUnavailableReason('full_history', 'grok', 'claude', 'claude-work'))
      .toBe("claude-work is a Claude account and can't read a Grok conversation. Continue with a summary or start clean.");
    expect(handoffModeUnavailableReason('full_history', 'grok', 'grok', 'grok-team'))
      .toBe("Grok can't carry a whole conversation to another Grok account yet. Continue with a summary or start clean.");
  });

  it('handoffUnavailable: a Grok side only while the Mac runs Grok sessions; Claude ↔ Claude always', () => {
    const grok = { provider: 'grok' as const };
    expect(handoffUnavailable({}, grok, false)).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(handoffUnavailable(grok, {}, false)).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(handoffUnavailable(grok, grok, true)).toBeUndefined();
    expect(handoffUnavailable({}, undefined, false)).toBeUndefined();
  });

  it('defaultAccountUnavailable: a Grok account is never a default in v1, with its own words; a Claude one always can be', () => {
    expect(defaultAccountUnavailable({ provider: 'grok' })).toBe(GROK_NO_DEFAULT);
    expect(defaultAccountUnavailable({})).toBeUndefined();
    expect(defaultAccountUnavailable(undefined)).toBeUndefined();
  });

  it('routineAccountUnavailable: no routine runs on a Grok account in v1, in RoutineService\'s words; a Claude one always can', () => {
    expect(routineAccountUnavailable({ provider: 'grok' })).toBe(GROK_NO_ROUTINES);
    expect(routineAccountUnavailable({})).toBeUndefined();
    expect(routineAccountUnavailable(undefined)).toBeUndefined();
  });

  it('no Grok refusal promises a later build: Grok ships, and each says what is missing or what v1 leaves out', () => {
    for (const text of [GROK_SESSIONS_UNAVAILABLE, GROK_SIGN_IN_UNAVAILABLE, GROK_NO_DEFAULT, GROK_NO_ROUTINES]) {
      expect(text).not.toMatch(/later build|in this build|turned on/i);
    }
    expect(GROK_SESSIONS_UNAVAILABLE).toMatch(/grok CLI/);
    expect(GROK_SIGN_IN_UNAVAILABLE).toMatch(/grok CLI/);
  });

  it('crossesProvider, summaryOnlyHandoff and availableHandoffMode', () => {
    expect(crossesProvider(undefined, {})).toBe(false);
    expect(crossesProvider({}, { provider: 'grok' })).toBe(true);
    expect(crossesProvider({ provider: 'grok' }, { provider: 'grok' })).toBe(false);
    expect([summaryOnlyHandoff('claude', 'claude'), summaryOnlyHandoff('claude', 'grok'), summaryOnlyHandoff('grok', 'claude'), summaryOnlyHandoff('grok', 'grok')])
      .toEqual([false, true, true, true]);
    const noFull = { full_history: 'why' };
    expect(availableHandoffMode('full_history', noFull)).toBe('summary');
    expect(availableHandoffMode('clean', noFull)).toBe('clean');
    expect(availableHandoffMode('summary', { summary: 'why', full_history: 'why' })).toBe('clean');
    expect(availableHandoffMode('full_history', undefined)).toBe('full_history');
  });

  it('the regenerate turn, the model line and the acknowledgement across providers', () => {
    expect(regenerateUnavailableReason('claude', 'claude-work')).toBeUndefined();
    expect(regenerateUnavailableReason('grok', 'grok-team')).toBe('grok-team is a Grok account, and only a Claude account can rewrite the summary');
    expect(crossProviderModelLine('grok', 'grok-team')).toBe("grok-team is a Grok account: the session runs Grok's default model there");
    expect(crossProviderModelLine('grok', 'grok-team', 'grok-4.5')).toBe('grok-team is a Grok account: the session runs grok-4.5 there');
    expect(crossProviderModelLine('claude', 'claude', 'opus')).toBe('claude is a Claude account: the session runs opus there');
    expect(PROVIDER_COMPANY).toEqual({ claude: 'Anthropic', grok: 'xAI', copilot: 'GitHub', codex: 'OpenAI' });
    expect(crossProviderAckDetail('claude', 'claude', 'grok-team', 'grok')).toBe('claude runs Claude and grok-team runs Grok, at xAI. Required before continuing.');
    expect(crossProviderAckDetail('grok-team', 'grok', 'claude', 'claude')).toBe('grok-team runs Grok and claude runs Claude, at Anthropic. Required before continuing.');
  });
});

describe('refusedGrokSlash', () => {
  it('refuses the denylist and any name about approvals or the sign-in, case-insensitively, with or without arguments', () => {
    for (const name of GROK_REFUSED_SLASH) expect(refusedGrokSlash(`/${name}`), name).toBe(name);
    expect(refusedGrokSlash('/always-approve on')).toBe('always-approve');
    expect(refusedGrokSlash('  /YOLO')).toBe('yolo');
    expect(refusedGrokSlash('/Login\nplease')).toBe('login');
    for (const name of ['auto-approve', 'reauth', 'oauth-refresh', 'permissions', 'set-permission-mode', 'relogin']) {
      expect(refusedGrokSlash(`/${name}`), name).toBe(name);
    }
  });

  it("refuses the TUI's Auto-review toggle and the /settings aliases, should a later ACP list carry them (D12)", () => {
    for (const name of ['auto', 'auto-review', 'config', 'preferences', 'prefs']) expect(GROK_REFUSED_SLASH.has(name), name).toBe(true);
    expect(refusedGrokSlash('/auto on')).toBe('auto');
    expect(grokSlashRefusal('/auto')).toBe("MuxCode doesn't run /auto on Grok sessions: it would let a classifier approve tools while MuxCode shows Ask.");
    expect(grokSlashRefusal('/prefs')).toBe("MuxCode doesn't run /prefs on Grok sessions: it edits the Grok home's own permissions.");
    expect(grokMessageRefusal('/config')).toBe("MuxCode doesn't run /config on Grok sessions: it edits the Grok home's own permissions.");
    expect(grokSlashMenu([{ name: 'compact' }, { name: 'auto' }, { name: 'config' }, { name: 'review' }, { name: 'x', aliases: ['prefs'] }]).map((c) => c.name))
      .toEqual(['compact', 'review']);
    // Not a fail-closed regex: an ordinary command that merely starts with "auto" still goes.
    expect(refusedGrokSlash('/autofix')).toBeUndefined();
  });

  it('lets other commands and plain messages through', () => {
    for (const text of ['/help', '/model grok-4.5', '/compact', '/clear', 'please log in later', 'approve this', '', '/', '/ login']) {
      expect(refusedGrokSlash(text), text).toBeUndefined();
    }
  });

  it('a message that opens with an absolute path is not a command, whatever the path says', () => {
    expect(refusedGrokSlash('/Users/alex/Projects/harbor/auth.ts needs a test')).toBeUndefined();
    expect(refusedGrokSlash('/login/callback is broken')).toBeUndefined();
  });
});

describe('isGrokTranscriptPath', () => {
  it("matches a Grok session's updates.jsonl, long-name slugs included (TF 10.4)", () => {
    expect(isGrokTranscriptPath(GROK_PATH)).toBe(true);
    expect(isGrokTranscriptPath(`/Users/alex/.grok-work/sessions/harbor-3f2a9c/${SID}/updates.jsonl`)).toBe(true);
    expect(isGrokTranscriptPath(GROK_PATH.toUpperCase().replace('/USERS/ALEX', '/Users/alex'))).toBe(true);
  });

  it('never matches a Claude transcript or anything else', () => {
    for (const p of [
      `/Users/alex/.claude/projects/-Users-alex-Projects-harbor/${SID}.jsonl`,
      `/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor/${SID}.jsonl`,
      `/Users/alex/.grok/sessions/x/${SID}/chat_history.jsonl`,
      `/Users/alex/.grok/sessions/x/not-a-uuid/updates.jsonl`,
      `/Users/alex/.grok/sessions/${SID}/updates.jsonl`,
      `${GROK_PATH}.bak`,
      '', undefined, null, 42, {},
    ]) expect(isGrokTranscriptPath(p), String(p)).toBe(false);
  });
});

describe('Grok permission suggestions (acpOption)', () => {
  const option = { type: ACP_OPTION_SUGGESTION, optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' };

  it("an acpOption reads 'Allow for this session' like any session-scoped suggestion; Grok's own words are its hint", () => {
    expect(suggestionsLabel([option])).toBe('Allow for this session');
    expect(suggestionsLabel([{ ...option, name: '  ' }])).toBe('Allow for this session');
    expect(suggestionsLabel([option, { ...option, optionId: 'other' }])).toBe('Allow for this session');
    expect(suggestionsLabel([])).toBe('Always allow');
    expect(suggestionsLabel(undefined)).toBe('Always allow');
    expect(suggestionsHint([option])).toBe('Yes, allow all edits during this session');
    expect(suggestionsHint([{ ...option, name: '  ' }])).toBeUndefined();
    expect(suggestionsHint([option, option])).toBeUndefined();
    expect(suggestionsHint([{ type: 'addRules', destination: 'session' }])).toBeUndefined();
  });

  it('only a -session option is ever offered: one that would write permission.toml makes the request offer nothing (D27)', () => {
    expect(offersLastingRule({ suggestions: [option] })).toBe(true);
    expect(offersLastingRule({ suggestions: [{ ...option, optionId: 'always-allow' }] })).toBe(false);
    expect(offersLastingRule({ suggestions: [{ ...option, optionId: 'allow-always-domain' }] })).toBe(false);
    expect(offersLastingRule({ suggestions: [option, { ...option, optionId: 'reject-always' }] })).toBe(false);
    // A Claude request's suggestions are untouched by the rule.
    expect(offersLastingRule({ suggestions: [{ type: 'addRules', destination: 'localSettings', rules: [], behavior: 'allow' }] })).toBe(true);
  });

  it('is answered like any suggestion: only an exact echo matches', () => {
    expect(matchingPermissionSuggestions([option], [option])).toEqual([option]);
    expect(() => matchingPermissionSuggestions([{ ...option, optionId: 'always-allow' }], [option])).toThrow();
  });
});
