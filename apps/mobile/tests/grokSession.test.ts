// A Grok session on the phone (ARCHITECTURE §2e, DESIGN §6.17 / §6.22): the same gates the Mac draws, from the same shared rules. The
// mode sheet offers Ask and Bypass only and says why the rest are off; the Thinking list has no Ultracode and reads the home's default
// model; the composer speaks of Grok; a Grok card's lasting answer is "Allow for this session", and only for a session-scoped option
// (grok design D27). Pure: no React Native. Placeholder data only.

import { describe, expect, it } from 'vitest';

import { BYPASS_OFF_MESSAGE } from '@protocol/guards';
import { capMessage, noCaps } from '@protocol/policy';
import type { AccountModel, PermissionRequest } from '@shared/models';
import { ALL_MODES } from '@shared/permissionModes';
import { CODEX_SESSIONS_UNAVAILABLE, COPILOT_SESSIONS_UNAVAILABLE, GROK_SESSIONS_UNAVAILABLE, codexMessageRefusal, copilotSlashRefusal, grokSlashMenu, grokSlashRefusal, newSessionUnavailable } from '@shared/providers';

import { PLAIN_DENY_MESSAGE } from '@shared/permissionRequest';

import { alwaysAllow, denyDecision, DENY_MESSAGE } from '@mobile/approvals/decisions';
import { refusedNoteProblem } from '@mobile/approvals/errors';
import { attachRefusal, sendRefusal } from '@mobile/composer/parsing';
import { composerPlaceholder } from '@mobile/composer/queue';
import {
  currentEffortChoice, effortChipLabel, effortOptions, effortPickSteps, modelChipLabel, modelSheetRows, permissionModeControl, ultracodeRefusal, ultracodeSwitch,
  type ControlContext,
} from '@mobile/session/controls';

const NOW = 1_700_000_000_000;
const ctx = (o: Partial<ControlContext> = {}): ControlContext => ({ connected: true, caps: noCaps(), now: NOW, ...o });
const ENABLED = { enabled: true };

const GROK_MODELS: AccountModel[] = [
  { value: 'grok-4.7', displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
  { value: 'grok-4.5', displayName: 'Grok 4.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
];

describe('the mode sheet on a Grok session', () => {
  it('offers Ask, and Bypass behind the same two gates; the other four say why, in the Mac\'s words', () => {
    const armed = ctx({ caps: { ...noCaps(), bypass: true }, capsUntil: NOW + 60_000 });
    const rows = Object.fromEntries(ALL_MODES.map((m) => [m, permissionModeControl(m, armed, { allowBypassPermissions: true }, 'grok')]));
    expect(rows.default).toEqual(ENABLED);
    expect(rows.bypassPermissions).toEqual(ENABLED);
    expect(rows.acceptEdits).toEqual({ enabled: false, reason: 'Grok over ACP has no Accept edits mode' });
    expect(rows.plan).toEqual({ enabled: false, reason: "Grok's plan mode is not supported yet" });
    expect(rows.auto).toEqual({ enabled: false, reason: "Grok's auto mode is not supported yet" });
    expect(rows.dontAsk).toEqual({ enabled: false, reason: "Grok over ACP has no Don't ask mode" });
    // Bypass's own gates are unchanged on Grok.
    expect(permissionModeControl('bypassPermissions', ctx(), {}, 'grok')).toEqual({ enabled: false, reason: capMessage('bypass'), cap: 'bypass' });
    expect(permissionModeControl('bypassPermissions', armed, {}, 'grok')).toEqual({ enabled: false, reason: BYPASS_OFF_MESSAGE });
  });

  it('a Claude session keeps all six', () => {
    for (const m of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const) expect(permissionModeControl(m, ctx(), {}), m).toEqual(ENABLED);
    expect(permissionModeControl('plan', ctx(), {}, 'claude')).toEqual(ENABLED);
  });
});

describe('the Thinking list on a Grok session', () => {
  const controls = { effortControl: ENABLED, ultracodeControl: ENABLED };

  it("has no Ultracode row, and with no model known reads the home's default model's levels", () => {
    const rows = effortOptions({ models: GROK_MODELS, provider: 'grok', ...controls });
    expect(rows.map((r) => r.choice)).toEqual([null, 'low', 'medium', 'high', 'xhigh']);
    expect(effortOptions({ models: GROK_MODELS, model: 'grok-4.5', provider: 'grok', ...controls }).map((r) => r.choice)).toEqual([null, 'low', 'medium', 'high']);
    // The switch is Claude's own: absent on Grok, offered on a Claude session whose model has xhigh.
    expect(ultracodeSwitch({ models: GROK_MODELS, provider: 'grok', ...controls })).toBeNull();
    expect(ultracodeSwitch({ models: GROK_MODELS, model: 'grok-4.7', ...controls })).not.toBeNull();
  });

  it('never reads a stored ultracode as the choice, and a pick is one setEffort', () => {
    expect(currentEffortChoice({ models: GROK_MODELS, model: 'grok-4.7', effort: 'high', ultracode: true, appliedUltracode: true, provider: 'grok' })).toBe('high');
    expect(effortChipLabel({ models: GROK_MODELS, effort: 'medium', provider: 'grok' })).toBe('Medium');
    expect(effortPickSteps('low', { ultracode: true, appliedUltracode: true, provider: 'grok' })).toEqual([{ kind: 'effort', level: 'low' }]);
  });

  it('`/effort ultracode` is refused with the Mac\'s sentence on Grok only', () => {
    expect(ultracodeRefusal('grok')).toBe("Ultracode is Claude Code's workflow orchestration; Grok doesn't have it");
    expect(ultracodeRefusal('claude')).toBeUndefined();
    expect(ultracodeRefusal(undefined)).toBeUndefined();
    expect(ultracodeRefusal('copilot')).toBe('Not available on Copilot sessions');
    expect(ultracodeRefusal('codex')).toBe('Not available on Codex sessions');
  });

  it('a Copilot session with nothing chosen reads the home default, and has no Ultracode row', () => {
    const models: AccountModel[] = [
      { value: 'gpt-5', displayName: 'GPT-5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'], isDefault: true },
    ];
    expect(effortOptions({ models, provider: 'copilot', ...controls }).map((r) => r.choice)).toEqual([null, 'low', 'medium', 'high', 'max']);
    expect(ultracodeSwitch({ models, provider: 'copilot', ...controls })).toBeNull();
  });

  it('a Codex session with nothing chosen reads the home default, never lists `ultra`, and has no Ultracode row', () => {
    const models = [
      { value: 'gpt-5-codex', displayName: 'GPT-5 Codex', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'ultra'], isDefault: true },
    ] as unknown as AccountModel[];
    expect(effortOptions({ models, provider: 'codex', ...controls }).map((r) => r.choice)).toEqual([null, 'low', 'medium', 'high']);
    expect(ultracodeSwitch({ models, provider: 'codex', ...controls })).toBeNull();
  });
});

describe('the model chip and sheet on a Grok session', () => {
  it("name and check the home's default model when nothing is chosen, and the chosen one after", () => {
    expect(modelChipLabel({ models: GROK_MODELS })).toBe('Grok 4.7');
    expect(modelSheetRows(GROK_MODELS).map((r) => [r.value, r.selected])).toEqual([['grok-4.7', true], ['grok-4.5', false]]);
    expect(modelChipLabel({ models: GROK_MODELS, chosen: 'grok-4.5', running: 'grok-4.7' })).toBe('Grok 4.5');
    expect(modelSheetRows(GROK_MODELS, 'grok-4.5').map((r) => r.selected)).toEqual([false, true]);
  });
});

describe('the composer on a Grok session', () => {
  it('speaks of Grok, idle and while it works', () => {
    expect(composerPlaceholder({ connected: true, draft: '', agent: 'Grok' })).toBe('Ask Grok to change something…');
    expect(composerPlaceholder({ connected: true, draft: '', phase: 'running', agent: 'Grok' })).toBe('Grok is working — your message is queued…');
    expect(composerPlaceholder({ connected: true, draft: '' })).toBe('Ask Claude to change something…');
  });

  it('leaves the refused commands out of "/" and refuses one typed, in the Mac\'s words', () => {
    expect(grokSlashMenu([{ name: 'compact' }, { name: 'always-approve' }, { name: 'logout' }]).map((c) => c.name)).toEqual(['compact']);
    expect(grokSlashRefusal('/yolo on')).toBe("MuxCode doesn't run /yolo on Grok sessions: it would approve every tool while MuxCode shows Ask.");
  });

  it('accepts an "@"-picked image and an image mention, and still refuses a command the Mac refuses', () => {
    expect(attachRefusal('grok', 'docs/screenshot.PNG')).toBeUndefined();
    expect(attachRefusal('grok', 'docs/notes.md')).toBeUndefined();
    expect(attachRefusal('claude', 'docs/screenshot.png')).toBeUndefined();
    expect(sendRefusal('grok', 'Use this layout', [{ path: 'docs/screenshot.png', kind: 'file' }])).toBeUndefined();
    expect(sendRefusal('grok', 'What is in @/Users/alex/Desktop/shot.heic ?', [])).toBeUndefined();
    expect(sendRefusal('grok', '/always-approve', [])).toBe(grokSlashRefusal('/always-approve'));
    expect(sendRefusal('grok', 'Fix it', [{ path: 'src/a.ts', kind: 'file' }])).toBeUndefined();
    expect(sendRefusal('claude', 'Use this layout', [{ path: 'docs/screenshot.png', kind: 'file' }])).toBeUndefined();
    expect(sendRefusal('copilot', '/login', [])).toBe(copilotSlashRefusal('/login'));
    expect(sendRefusal('copilot', 'Fix the layout', [])).toBeUndefined();
    expect(sendRefusal('codex', '/login', [])).toBe(codexMessageRefusal('/login'));
    expect(sendRefusal('codex', '/login', [])).toContain('on Codex sessions');
    expect(sendRefusal('codex', 'Fix the layout', [])).toBeUndefined();
  });
});

describe('a Grok permission card', () => {
  const write: PermissionRequest = {
    requestId: 'acp-1-0', toolName: 'Write', toolUseId: 'call-1', denyEndsTurn: true,
    input: { file_path: '/Users/alex/Projects/tempo/src/copy.ts', content: 'x' },
    suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' }],
  };
  const rules = ENABLED;

  it('offers "Allow for this session" for a -session option, and nothing for one that would write permission.toml (D27)', () => {
    expect(alwaysAllow(write, rules)).toEqual({ state: 'offer', label: 'Allow for this session', updates: write.suggestions });
    expect(alwaysAllow({ ...write, suggestions: [{ type: 'acpOption', optionId: 'always-allow', name: "Don't ask again", destination: 'session' }] }, rules)).toEqual({ state: 'none' });
  });

  it('a deny carries the typed note (sent next by the Mac, D26); an empty one is the plain deny', () => {
    expect(denyDecision('Keep the old strings')).toEqual({ behavior: 'deny', message: 'Keep the old strings' });
    expect(denyDecision('  ')).toEqual({ behavior: 'deny', message: 'The user denied this tool use.' });
    expect(DENY_MESSAGE).toBe(PLAIN_DENY_MESSAGE);   // the Mac reads it as no note: nothing is sent next
  });

  it('a note that is a command MuxCode refuses is refused before the round trip, in the Mac\'s words; the card stays (D12)', () => {
    expect(refusedNoteProblem(write, denyDecision('/always-approve on'))).toEqual({
      title: 'That note was not sent',
      detail: `${grokSlashRefusal('/always-approve on')!} Nothing was sent; the card is still waiting.`,
    });
    expect(refusedNoteProblem(write, denyDecision('Keep the old strings'))).toBeUndefined();
    expect(refusedNoteProblem(write, denyDecision())).toBeUndefined();
    expect(refusedNoteProblem({}, denyDecision('/login'))).toBeUndefined();   // a Claude deny's message is Claude's, never a message sent
    expect(refusedNoteProblem(write, { behavior: 'allow' })).toBeUndefined();
  });
});

describe('the new-session sheet and a Grok account', () => {
  it('offers it only while the Mac runs Grok sessions (RemoteCatalogue.grokSessions); a Claude account always', () => {
    const grok = { provider: 'grok' as const };
    expect(newSessionUnavailable(grok, false)).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(newSessionUnavailable(grok, true)).toBeUndefined();
    expect(newSessionUnavailable({}, false)).toBeUndefined();
    expect(newSessionUnavailable({ provider: 'copilot' }, true, false)).toBe(COPILOT_SESSIONS_UNAVAILABLE);
    expect(newSessionUnavailable({ provider: 'copilot' }, false, true)).toBeUndefined();
    expect(newSessionUnavailable({ provider: 'codex' }, true, true)).toBe(CODEX_SESSIONS_UNAVAILABLE);   // absent is off
    expect(newSessionUnavailable({ provider: 'codex' }, false, false, true)).toBeUndefined();
  });
});
