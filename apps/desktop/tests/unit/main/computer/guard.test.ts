// The guard's decision table (ARCHITECTURE §5.21, plan §5.3, the owner's decisions of 2026-09-26): every row names the answer it expects,
// and every rule and rail has a row that shows it refusing. Pure: no helper, no session.
import { describe, expect, it } from 'vitest';
import { appKey, type AppRef, type ComputerGrant, type ComputerLevel, type ComputerRule } from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import {
  MAX_LEVEL, checkCall, decideAccess, decideUse, needsLock, offeredLevels, type AppFacts, type FeatureFacts, type TargetApp,
} from '../../../../src/main/computer/guard';
import {
  COMPUTER_OFF, HELPER_TOO_OLD, HELPER_UNAVAILABLE, LOCK_HELD, NO_SCREEN_RECORDING, NOT_SET_UP, PLAN_MODE, appBackground, appNever,
  ceilingReached, levelNotAvailable, levelTooLow, notAllowed,
} from '../../../../src/main/computer/messages';

const FEATURES: FeatureFacts = {
  enabled: true, setupDone: true, helperReady: true, helperCurrent: true, screenRecording: 'granted', mode: 'default', conversationId: 'c1',
};
const app = (bundleId: string, name: string, o: { teamId?: string | null; category?: string | null; signed?: boolean } = {}): TargetApp => ({
  ref: { bundleId, teamId: o.teamId === undefined ? null : o.teamId, name }, category: o.category ?? null, signed: o.signed ?? true,
});
const PREVIEW = app('com.apple.Preview', 'Preview');
const SAFARI = app('com.apple.Safari', 'Safari');
const TERMINAL = app('com.apple.Terminal', 'Terminal');
const FIGMA = app('com.figma.Desktop', 'Figma', { teamId: 'T3AM000001' });
const IMPOSTOR_FIGMA = app('com.figma.Desktop', 'Figma', { teamId: 'T3AM000002' });
const UNSIGNED = app('org.example.tool', 'Tool', { signed: false });
const TRADER = app('net.metaquotes.wine.MetaTrader5', 'MetaTrader 5', { teamId: 'T3AM000003', category: 'public.app-category.finance' });

const grant = (a: TargetApp, level: ComputerLevel, by: ComputerGrant['by'] = 'owner'): [string, ComputerGrant] =>
  [appKey(a.ref), { app: a.ref, level, by, at: 1 }];
const facts = (a: TargetApp, o: { mode?: PermissionMode; grants?: [string, ComputerGrant][]; rule?: ComputerRule; ownerNever?: string[] } = {}): AppFacts => ({
  app: a, ownerNever: new Set(o.ownerNever ?? []), grants: new Map(o.grants ?? []), ...(o.rule ? { rule: o.rule } : {}), mode: o.mode ?? 'default',
});
const allow = (a: AppRef, level: ComputerLevel): ComputerRule => ({ app: a, mode: 'allow', level });

describe('steps 1–3: feature, mode, lock', () => {
  const rows: [string, Partial<FeatureFacts>, Parameters<typeof checkCall>[0], string | undefined, ComputerLevel?][] = [
    ['all set', {}, 'screenshot', undefined],
    ['computer control off in Settings', { enabled: false }, 'list_apps', COMPUTER_OFF],
    ['not set up', { setupDone: false }, 'list_apps', NOT_SET_UP],
    ['the helper is not running', { helperReady: false }, 'wait', HELPER_UNAVAILABLE],
    ['the helper lacks a view method', { helperCurrent: false }, 'list_apps', HELPER_TOO_OLD],
    ['no Screen Recording: screenshot refused', { screenRecording: 'denied' }, 'screenshot', NO_SCREEN_RECORDING],
    ['no Screen Recording: list_apps still runs', { screenRecording: 'denied' }, 'list_apps', undefined],
    ['plan mode: looking is fine', { mode: 'plan' }, 'screenshot', undefined],
    ['plan mode: asking to see is fine', { mode: 'plan' }, 'request_access', undefined, 'see'],
    ['plan mode: asking to click is not', { mode: 'plan' }, 'request_access', PLAN_MODE, 'click'],
    ['plan mode: clicking is not', { mode: 'plan' }, 'click', PLAN_MODE],
    ['plan mode: open_app is not', { mode: 'plan' }, 'open_app', PLAN_MODE],
    ['another session holds the lock: looking is fine (viewing holds no lock)', { lockHolder: 'c2' }, 'screenshot', undefined],
    ['another session holds the lock: clicking waits', { lockHolder: 'c2' }, 'click', LOCK_HELD],
    ['another session holds the lock: typing waits', { lockHolder: 'c2' }, 'type_text', LOCK_HELD],
    ['this session holds the lock', { lockHolder: 'c1' }, 'click', undefined],
  ];
  for (const [what, patch, tool, want, asked] of rows) {
    it(what, () => {
      expect(checkCall(tool, { ...FEATURES, ...patch }, asked)?.text).toBe(want);
    });
  }

  it('only click and type take the lock (owner decision 5)', () => {
    expect(['list_apps', 'list_windows', 'request_access', 'screenshot', 'wait', 'open_app'].filter((t) => needsLock(t as never))).toEqual([]);
    expect(['click', 'double_click', 'drag', 'scroll', 'type_text', 'press_keys'].every((t) => needsLock(t as never))).toBe(true);
  });
});

describe('steps 4–6: never, ceiling, grant (a tool using an app)', () => {
  const rows: [string, TargetApp, ComputerLevel, AppFacts, { ok: true; level: ComputerLevel; by: string } | string][] = [
    ['a session grant covers it', PREVIEW, 'see', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }), { ok: true, level: 'see', by: 'session' }],
    ['nothing granted', PREVIEW, 'see', facts(PREVIEW), notAllowed('Preview')],
    ['a rule allows it (signed app)', FIGMA, 'see', facts(FIGMA, { rule: allow(FIGMA.ref, 'type') }), { ok: true, level: MAX_LEVEL, by: 'rule' }],
    ['a rule for the same id under another team does not', IMPOSTOR_FIGMA, 'see', facts(IMPOSTOR_FIGMA), notAllowed('Figma')],
    ['a rule for an unsigned app is ignored', UNSIGNED, 'see', facts(UNSIGNED, { rule: allow(UNSIGNED.ref, 'see') }), notAllowed('Tool')],
    ['bypass mode grants it', PREVIEW, 'see', facts(PREVIEW, { mode: 'bypassPermissions' }), { ok: true, level: 'see', by: 'bypass' }],
    ["bypass mode's grant still covers it in bypass mode", PREVIEW, 'see', facts(PREVIEW, { mode: 'bypassPermissions', grants: [grant(PREVIEW, 'see', 'bypass')] }),
      { ok: true, level: 'see', by: 'session' }],
    ["bypass mode's grant is gone once the session leaves bypass mode", PREVIEW, 'see',
      facts(PREVIEW, { mode: 'default', grants: [grant(PREVIEW, 'see', 'bypass')] }), notAllowed('Preview')],
    ["a rule's grant is gone once the rule is", FIGMA, 'see', facts(FIGMA, { grants: [grant(FIGMA, 'see', 'rule')] }), notAllowed('Figma')],
    ["a rule's grant stands while the rule does", FIGMA, 'see', facts(FIGMA, { grants: [grant(FIGMA, 'see', 'rule')], rule: allow(FIGMA.ref, 'see') }),
      { ok: true, level: 'see', by: 'session' }],
    ["the owner's grant stands whatever the mode", PREVIEW, 'see', facts(PREVIEW, { mode: 'plan', grants: [grant(PREVIEW, 'see', 'owner')] }),
      { ok: true, level: 'see', by: 'session' }],
    ['bypass mode does not grant an unsigned app', UNSIGNED, 'see', facts(UNSIGNED, { mode: 'bypassPermissions' }), notAllowed('Tool')],
    ['auto mode is not bypass', PREVIEW, 'see', facts(PREVIEW, { mode: 'auto' }), notAllowed('Preview')],
    ['acceptEdits is not bypass', PREVIEW, 'see', facts(PREVIEW, { mode: 'acceptEdits' }), notAllowed('Preview')],
    ['never: a password manager, whatever is granted', app('com.1password.1password', '1Password', { teamId: 'T3AM000004' }), 'see',
      facts(app('com.1password.1password', '1Password', { teamId: 'T3AM000004' }), { mode: 'bypassPermissions' }), appNever('1Password', 'passwords')],
    ['never: MuxCode itself, even with a grant', app('app.muxcode', 'MuxCode', { teamId: 'T3AM000005' }), 'see',
      facts(app('app.muxcode', 'MuxCode', { teamId: 'T3AM000005' }), { grants: [grant(app('app.muxcode', 'MuxCode', { teamId: 'T3AM000005' }), 'see')] }), appNever('MuxCode', 'muxcode')],
    ['never: the Dock (system UI, lead decision a)', app('com.apple.dock', 'Dock'), 'see', facts(app('com.apple.dock', 'Dock'), { mode: 'bypassPermissions' }), appNever('Dock', 'systemUi')],
    ['never: Control Center', app('com.apple.controlcenter', 'Control Center'), 'see', facts(app('com.apple.controlcenter', 'Control Center')), appNever('Control Center', 'systemUi')],
    ['never: the screenshot UI', app('com.apple.screencaptureui', 'Screenshot'), 'see', facts(app('com.apple.screencaptureui', 'Screenshot')), appNever('Screenshot', 'systemUi')],
    ['never: the login window', app('com.apple.loginwindow', 'loginwindow'), 'see', facts(app('com.apple.loginwindow', 'loginwindow')), appNever('loginwindow', 'security')],
    ["never: the owner's own entry, even with a rule", FIGMA, 'see', facts(FIGMA, { rule: allow(FIGMA.ref, 'see'), ownerNever: ['com.figma.Desktop'] }), appNever('Figma', 'owner')],
    ['never: the TCC prompt service (macOS 27), in bypass mode too', app('com.apple.tcc.AuthorizationPromptService', 'Prompts'), 'see',
      facts(app('com.apple.tcc.AuthorizationPromptService', 'Prompts'), { mode: 'bypassPermissions' }), appNever('Prompts', 'security')],
    ["never: Passwords' menu bar extra", app('com.apple.Passwords.MenuBarExtra', 'Passwords'), 'see',
      facts(app('com.apple.Passwords.MenuBarExtra', 'Passwords'), { mode: 'bypassPermissions' }), appNever('Passwords', 'passwords')],
    ["never: an app inside a password manager's bundle, whatever its own id, with a grant and in bypass mode (CC-SEC-1)",
      { ...FIGMA, enclosing: ['com.bitwarden.desktop'] }, 'see',
      facts({ ...FIGMA, enclosing: ['com.bitwarden.desktop'] }, { mode: 'bypassPermissions', grants: [grant(FIGMA, 'see')] }), appNever('Figma', 'passwords')],
    ["never: an app inside an app the owner blocked", { ...FIGMA, enclosing: ['com.example.vault'] }, 'see',
      facts({ ...FIGMA, enclosing: ['com.example.vault'] }, { rule: allow(FIGMA.ref, 'see'), ownerNever: ['com.example.vault'] }), appNever('Figma', 'owner')],
    ['an app inside an ordinary app is not refused for it', { ...PREVIEW, enclosing: ['com.apple.dt.Xcode'] }, 'see',
      facts({ ...PREVIEW, enclosing: ['com.apple.dt.Xcode'] }, { mode: 'bypassPermissions' }), { ok: true, level: 'see', by: 'bypass' }],
    ['an app with no Dock presence, even with a rule and in bypass mode', { ...FIGMA, regular: false }, 'see',
      facts({ ...FIGMA, regular: false }, { mode: 'bypassPermissions', rule: allow(FIGMA.ref, 'see') }), appBackground('Figma')],
    ['an app whose Dock presence is unknown is not refused for it', { ...PREVIEW, regular: null }, 'see',
      facts({ ...PREVIEW, regular: null }, { mode: 'bypassPermissions' }), { ok: true, level: 'see', by: 'bypass' }],
    ['clicking is not in this version', PREVIEW, 'click', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }), levelNotAvailable('click')],
    ['finance apps are not never-listed (owner decision 2)', TRADER, 'see', facts(TRADER, { grants: [grant(TRADER, 'see')] }), { ok: true, level: 'see', by: 'session' }],
  ];
  for (const [what, a, need, f, want] of rows) {
    it(what, () => {
      const d = decideUse('screenshot', need, { ...f, app: a });
      if (typeof want === 'string') expect(d).toMatchObject({ ok: false, text: want });
      else expect(d).toMatchObject(want);
    });
  }

  it('a lower grant says what is missing', () => {
    // Only reachable once click exists; the wording is pinned now.
    expect(levelTooLow('Figma', 'see', 'click', 'click')).toBe('Figma is allowed for seeing in this session; click needs click. Call request_access to ask for more.');
  });
});

describe('request_access', () => {
  it('already covered: nothing to ask', () => {
    expect(decideAccess('see', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }))).toMatchObject({ kind: 'already', level: 'see' });
  });
  it("a grant bypass mode gave is not 'already allowed' once the session left it: the card again", () => {
    expect(decideAccess('see', facts(PREVIEW, { mode: 'default', grants: [grant(PREVIEW, 'see', 'bypass')] }))).toMatchObject({ kind: 'ask' });
    expect(decideAccess('see', facts(FIGMA, { grants: [grant(FIGMA, 'see', 'rule')] }))).toMatchObject({ kind: 'ask' });
  });
  it('a rule answers without a card; bypass too; an unsigned app always gets the card', () => {
    expect(decideAccess('see', facts(FIGMA, { rule: allow(FIGMA.ref, 'see') }))).toMatchObject({ kind: 'grant', by: 'rule', level: 'see' });
    expect(decideAccess('see', facts(PREVIEW, { mode: 'bypassPermissions' }))).toMatchObject({ kind: 'grant', by: 'bypass', level: 'see' });
    expect(decideAccess('see', facts(UNSIGNED, { mode: 'bypassPermissions', rule: allow(UNSIGNED.ref, 'see') }))).toMatchObject({ kind: 'ask', options: ['see'] });
  });
  it('otherwise the card, offering up to the default ceiling and no further than this version acts', () => {
    expect(decideAccess('see', facts(PREVIEW))).toMatchObject({ kind: 'ask', asked: 'see', options: ['see'] });
    expect(decideAccess('see', facts(SAFARI))).toMatchObject({ kind: 'ask', options: ['see'], policy: { ceiling: { level: 'see', category: 'browser' } } });
    expect(offeredLevels({})).toEqual([MAX_LEVEL]);
    expect(offeredLevels({ ceiling: { level: 'see', category: 'browser' } })).toEqual(['see']);
  });
  it('the never list refuses before any card', () => {
    const vault = app('com.bitwarden.desktop', 'Bitwarden', { teamId: 'T3AM000006' });
    expect(decideAccess('see', facts(vault))).toMatchObject({ ok: false, text: appNever('Bitwarden', 'passwords'), never: 'passwords' });
  });
  it('a level this version cannot act at is refused, not asked (the model is told to ask for see)', () => {
    expect(decideAccess('type', facts(TERMINAL))).toMatchObject({ ok: false, text: levelNotAvailable('type') });
  });
  it('the ceiling wording names the rule that lifts it (owner decision 1)', () => {
    expect(ceilingReached('Safari', { level: 'see', category: 'browser' })).toBe(
      'Safari is a browser, so a request can let Claude at most see it. The user can allow more with a rule in Settings › Computer control. '
      + 'For web pages use the agent browser if this session has one.');
  });
});
