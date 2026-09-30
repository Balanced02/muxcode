// The guard's decision table (ARCHITECTURE §5.21, plan §5.3, the owner's decisions of 2026-09-26): every row names the answer it expects,
// and every rule and rail has a row that shows it refusing. Pure: no helper, no session. Phase C (click) adds the input tools' readiness
// (a helper that clicks, a packaged build's own fuses, the helper's Accessibility), the point's target (judgePoint), the rate and the
// click level.
import { describe, expect, it } from 'vitest';
import { appKey, type AppRef, type ComputerGrant, type ComputerLevel, type ComputerRule, type FuseState } from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import {
  INPUTS_PER_SECOND, MAX_LEVEL, MENU_BAR_LAYERS, checkCall, clickReadiness, decideAccess, decideUse, expectedWindows, fusesAllowInput, isInputTool, judgePoint,
  judgePoints, menuPathRefusal, needsLock, offeredLevels, withinRate, type AppFacts, type FeatureFacts, type TargetApp,
} from '../../../../src/main/computer/guard';
import {
  APPLE_MENU, COMPUTER_OFF, FUSES_OPEN, HELPER_TOO_OLD, HELPER_UNAVAILABLE, LOCK_HELD, MENU_BAR, NO_ACCESSIBILITY, NO_SCREEN_RECORDING,
  DISPLAY_CORNER, NOT_SET_UP, NOTHING_THERE, OFF_DISPLAY, OVER_STOP_BAR, PASSWORD_MANAGER, PLAN_MODE, SERVICES_MENU, SYSTEM_ON_TOP,
  appBackground, appNever,
  ceilingReached, covered, dragAcross, levelNotAvailable, levelTooLow, notAllowed,
} from '../../../../src/main/computer/messages';
import { EXPECT_MAX_WINDOWS, type HelperHit } from '../../../../src/main/computer/wire';

const FEATURES: FeatureFacts = {
  enabled: true, setupDone: true, helperReady: true, helperCurrent: true, screenRecording: 'granted', mode: 'default', conversationId: 'c1',
  helperClicks: true, fusesAllowInput: true, accessibility: 'granted', postEvents: 'granted',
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
    // Phase C: what only acting needs, in the order the owner can fix it.
    ['a helper without the click methods cannot click', { helperClicks: false }, 'click', HELPER_TOO_OLD],
    ['a helper without the click methods still looks', { helperClicks: false }, 'screenshot', undefined],
    ['a packaged build whose fuses are open never clicks (owner decision 3)', { fusesAllowInput: false }, 'drag', FUSES_OPEN],
    ['a packaged build whose fuses are open still looks', { fusesAllowInput: false }, 'screenshot', undefined],
    ['an old helper is named before the fuses', { helperClicks: false, fusesAllowInput: false }, 'click', HELPER_TOO_OLD],
    ['the fuses are named before Accessibility (granting it would not help)', { fusesAllowInput: false, accessibility: 'denied' }, 'click', FUSES_OPEN],
    ['no Accessibility for the helper: clicking is refused', { accessibility: 'denied' }, 'click', NO_ACCESSIBILITY],
    ['Accessibility not read yet counts as not granted', { accessibility: 'unknown' }, 'scroll', NO_ACCESSIBILITY],
    ['macOS does not let the helper post events', { postEvents: 'denied' }, 'double_click', NO_ACCESSIBILITY],
    ['a helper that does not report postEvents is judged by Accessibility', { postEvents: undefined }, 'click', undefined],
    ['no Accessibility: screenshots still work (setup never needs it)', { accessibility: 'denied' }, 'screenshot', undefined],
    ['no Screen Recording: clicking is refused too (it acts on a screenshot)', { screenRecording: 'denied' }, 'drag', NO_SCREEN_RECORDING],
    ['plan mode is said before Accessibility', { mode: 'plan', accessibility: 'denied' }, 'click', PLAN_MODE],
    ['the lock is looked at last', { lockHolder: 'c2', accessibility: 'denied' }, 'click', NO_ACCESSIBILITY],
    ['another session holds the lock: scrolling waits', { lockHolder: 'c2' }, 'scroll', LOCK_HELD],
    ['another session holds the lock: dragging waits', { lockHolder: 'c2' }, 'drag', LOCK_HELD],
    // An app's own menus (the owner's decision of 2026-09-28): clicking, through the helper's Accessibility.
    ['menus: all set', {}, 'menu', undefined],
    ['a helper without the menu methods cannot use menus', { helperMenus: false }, 'menu', HELPER_TOO_OLD],
    ['a helper without the menu methods still clicks', { helperMenus: false }, 'click', undefined],
    ['an old helper is named first for menus too', { helperMenus: false, accessibility: 'denied', lockHolder: 'c2' }, 'menu', HELPER_TOO_OLD],
    ['menus are clicking: plan mode refuses them', { mode: 'plan' }, 'menu', PLAN_MODE],
    ['menus: a packaged build whose fuses are open', { fusesAllowInput: false }, 'menu', FUSES_OPEN],
    ["menus need the helper's Accessibility", { accessibility: 'denied' }, 'menu', NO_ACCESSIBILITY],
    ['menus: another session holds the lock', { lockHolder: 'c2' }, 'menu', LOCK_HELD],
  ];
  for (const [what, patch, tool, want, asked] of rows) {
    it(what, () => {
      expect(checkCall(tool, { ...FEATURES, ...patch }, asked)?.text).toBe(want);
    });
  }

  it('only click and type take the lock (owner decision 5)', () => {
    expect(['list_apps', 'list_windows', 'request_access', 'screenshot', 'wait', 'open_app'].filter((t) => needsLock(t as never))).toEqual([]);
    expect(['click', 'double_click', 'drag', 'scroll', 'menu', 'type_text', 'press_keys'].every((t) => needsLock(t as never))).toBe(true);
    expect(isInputTool('click')).toBe(true);
    expect(isInputTool('menu')).toBe(true);
    expect(isInputTool('screenshot')).toBe(false);
  });
});

describe('Phase C rails: the fuses, readiness, the rate', () => {
  it('a packaged MuxCode clicks only while its own fuses read closed and the helper does not read them open; unpackaged, always', () => {
    const rows: [boolean, FuseState | undefined, FuseState | undefined, boolean][] = [
      [false, 'open', 'open', true],            // dev and E2E: the stock Electron is open by design
      [false, undefined, undefined, true],
      [true, 'closed', 'closed', true],
      [true, 'closed', undefined, true],        // the helper has not said
      [true, 'closed', 'unknown', true],
      [true, 'open', 'closed', false],          // main's own reading is the belt
      [true, 'unknown', 'closed', false],       // fails closed
      [true, undefined, 'closed', false],       // not read yet
      [true, 'closed', 'open', false],          // and the helper's the braces
    ];
    for (const [packaged, own, helper, want] of rows) expect([packaged, own, helper, fusesAllowInput(packaged, own, helper)]).toEqual([packaged, own, helper, want]);
  });

  it('says what stands in the way of clicking, first thing first', () => {
    const ok = { helperClicks: true, fusesAllowInput: true, accessibility: 'granted' as const, postEvents: 'granted' as const };
    expect(clickReadiness(ok)).toBe('ready');
    expect(clickReadiness({ ...ok, postEvents: undefined })).toBe('ready');
    expect(clickReadiness({ ...ok, postEvents: 'denied' })).toBe('accessibility');
    expect(clickReadiness({ ...ok, accessibility: 'denied' })).toBe('accessibility');
    expect(clickReadiness({ ...ok, fusesAllowInput: false, accessibility: 'denied' })).toBe('fuses');
    expect(clickReadiness({ ...ok, helperClicks: false, fusesAllowInput: false })).toBe('helper');
  });

  it(`lets at most ${INPUTS_PER_SECOND} actions go in any second`, () => {
    expect(INPUTS_PER_SECOND).toBe(8);
    const at = (n: number, t: number) => Array.from({ length: n }, () => t);
    expect(withinRate(at(7, 10_000), 10_500)).toBe(true);
    expect(withinRate(at(8, 10_000), 10_500)).toBe(false);
    expect(withinRate(at(8, 10_000), 10_999)).toBe(false);
    expect(withinRate(at(8, 10_000), 11_000)).toBe(true);    // a second later they no longer count
    expect(withinRate([...at(4, 9_000), ...at(7, 10_000)], 10_100)).toBe(true);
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
    ['typing is not in this version', PREVIEW, 'type', facts(PREVIEW, { grants: [grant(PREVIEW, 'click')] }), levelNotAvailable('type')],
    // Phase C: a tool that clicks needs `click` of the app on top.
    ['clicking needs click: a see grant is too low', PREVIEW, 'click', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }),
      levelTooLow('Preview', 'see', 'screenshot', 'click')],
    ['a click grant covers it', PREVIEW, 'click', facts(PREVIEW, { grants: [grant(PREVIEW, 'click')] }), { ok: true, level: 'click', by: 'session' }],
    ['a rule at click covers it (recorded by the rule)', FIGMA, 'click', facts(FIGMA, { rule: allow(FIGMA.ref, 'click') }), { ok: true, level: 'click', by: 'rule' }],
    ['a rule at full control covers it, at the most this version acts', FIGMA, 'click', facts(FIGMA, { rule: allow(FIGMA.ref, 'type') }),
      { ok: true, level: 'click', by: 'rule' }],
    ['a rule at see does not', FIGMA, 'click', facts(FIGMA, { rule: allow(FIGMA.ref, 'see') }), notAllowed('Figma')],
    ['bypass mode grants click', PREVIEW, 'click', facts(PREVIEW, { mode: 'bypassPermissions' }), { ok: true, level: 'click', by: 'bypass' }],
    ['a browser seen by the owner is not clicked by default (its default ceiling)', SAFARI, 'click', facts(SAFARI, { grants: [grant(SAFARI, 'see')] }),
      levelTooLow('Safari', 'see', 'screenshot', 'click')],
    ["the owner's rule lifts a browser's default ceiling (owner decision 1)", SAFARI, 'click', facts(SAFARI, { rule: allow(SAFARI.ref, 'click') }),
      { ok: true, level: 'click', by: 'rule' }],
    ['bypass mode lifts it too (owner decision 1)', SAFARI, 'click', facts(SAFARI, { mode: 'bypassPermissions' }), { ok: true, level: 'click', by: 'bypass' }],
    ['a terminal clicked with a click grant', TERMINAL, 'click', facts(TERMINAL, { grants: [grant(TERMINAL, 'click')] }), { ok: true, level: 'click', by: 'session' }],
    ['never: no click in a password manager, in bypass mode and with a rule', app('com.1password.1password', '1Password', { teamId: 'T3AM000004' }), 'click',
      facts(app('com.1password.1password', '1Password', { teamId: 'T3AM000004' }), { mode: 'bypassPermissions', rule: allow(app('com.1password.1password', '1Password', { teamId: 'T3AM000004' }).ref, 'click') }),
      appNever('1Password', 'passwords')],
    ['a finance app may be clicked with a click grant (a warning, not a refusal: owner decision 2)', TRADER, 'click',
      facts(TRADER, { grants: [grant(TRADER, 'click')] }), { ok: true, level: 'click', by: 'session' }],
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
    expect(decideAccess('see', facts(UNSIGNED, { mode: 'bypassPermissions', rule: allow(UNSIGNED.ref, 'see') }))).toMatchObject({ kind: 'ask', options: ['see', 'click'] });
  });
  it('otherwise the card, offering up to the default ceiling and no further than this version acts (click, Phase C)', () => {
    expect(MAX_LEVEL).toBe('click');
    expect(decideAccess('see', facts(PREVIEW))).toMatchObject({ kind: 'ask', asked: 'see', options: ['see', 'click'] });
    expect(decideAccess('click', facts(PREVIEW))).toMatchObject({ kind: 'ask', asked: 'click', options: ['see', 'click'] });
    expect(decideAccess('click', facts(TERMINAL))).toMatchObject({ kind: 'ask', options: ['see', 'click'], policy: { ceiling: { level: 'click' }, warning: 'shell' } });
    expect(decideAccess('see', facts(SAFARI))).toMatchObject({ kind: 'ask', options: ['see'], policy: { ceiling: { level: 'see', category: 'browser' } } });
    expect(offeredLevels({})).toEqual(['see', 'click']);
    expect(offeredLevels({ ceiling: { level: 'see', category: 'browser' } })).toEqual(['see']);
    expect(offeredLevels({ ceiling: { level: 'click', category: 'terminal' } })).toEqual(['see', 'click']);
  });
  it('asking to click a browser is the default ceiling; a rule or bypass mode grants it without a card (owner decision 1)', () => {
    expect(decideAccess('click', facts(SAFARI))).toMatchObject({ ok: false, code: 'CEILING', text: ceilingReached('Safari', { level: 'see', category: 'browser' }) });
    expect(decideAccess('click', facts(SAFARI, { rule: allow(SAFARI.ref, 'click') }))).toMatchObject({ kind: 'grant', by: 'rule', level: 'click' });
    expect(decideAccess('click', facts(SAFARI, { mode: 'bypassPermissions' }))).toMatchObject({ kind: 'grant', by: 'bypass', level: 'click' });
    expect(decideAccess('click', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }))).toMatchObject({ kind: 'ask', asked: 'click' });
    expect(decideAccess('see', facts(PREVIEW, { grants: [grant(PREVIEW, 'click')] }))).toMatchObject({ kind: 'already', level: 'click' });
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

describe('step 4: the point an input tool acts at (judgePoint)', () => {
  const SHOT = {
    windows: [
      { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 } },
      { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 } },
    ],
  };
  const NAMES: Record<string, string> = { 'com.apple.preview': 'Preview', 'com.apple.notes': 'Notes' };
  const nameOf = (b: string) => NAMES[b.toLowerCase()];
  const win = (id: number, bundleId: string | null, name: string | null, frame = { x: 120, y: 90, w: 900, h: 640 }, pid = 4102) =>
    ({ id, pid, bundleId, name, frame, layer: 0 });
  const hit = (o: Partial<HelperHit>): HelperHit => ({ kind: 'window', displayId: 1, window: null, muxcode: false, never: null, ...o });
  const AT = { x: 300, y: 200 };   // Preview in the picture
  const RESHOOT = 'Take a new screenshot and use its coordinates.';
  const rows: [string, HelperHit, { x: number; y: number }, { code: string; text: string; isError: boolean; note?: string } | { pid: number; bundleId: string; windowId: number }][] = [
    ['the window the picture showed, where it showed it: its owner is the target', hit({ window: win(201, 'com.apple.Preview', 'Preview') }), AT,
      { pid: 4102, bundleId: 'com.apple.Preview', windowId: 201 }],
    ['on no display now', hit({ kind: 'offDisplay', displayId: null }), AT, { code: 'OFF_DISPLAY', text: OFF_DISPLAY, isError: false }],
    ['in a display’s corner (a hot corner; the re-review)', hit({ kind: 'corner', displayId: 1 }), AT, { code: 'DISPLAY_CORNER', text: DISPLAY_CORNER, isError: false }],
    ["on MuxCode's Stop pill", hit({ kind: 'stopBar' }), AT, { code: 'OVER_STOP_BAR', text: OVER_STOP_BAR, isError: false }],
    // Which window made the picture old, and how, named for the model and the owner's log (TF 5.17, 2026-09-29): never a title.
    ['only the desktop where the picture showed a window: it is old', hit({ kind: 'none' }), AT, { code: 'STALE_SHOT',
      text: `Not done: the window of Preview your latest screenshot showed at that point is no longer there. ${RESHOOT}`, isError: false,
      note: 'a window of Preview is no longer at the point · 900 × 640 pt' }],
    ['only the desktop where the picture showed nothing either', hit({ kind: 'none' }), { x: 50, y: 900 }, { code: 'NOTHING_THERE', text: NOTHING_THERE, isError: false }],
    ["MuxCode's own window on top", hit({ window: win(900, 'app.muxcode', 'MuxCode', undefined, 90), muxcode: true, never: 'muxcode' }), AT,
      { code: 'COVERED', text: covered('MuxCode', 'Preview'), isError: false }],
    ["MuxCode's window in dev, whose process is the stock Electron: still named MuxCode", hit({ window: win(901, 'com.github.Electron', 'Electron', undefined, 91), muxcode: true }),
      AT, { code: 'COVERED', text: covered('MuxCode', 'Preview'), isError: false }],
    ['a window the picture showed that the helper now reads as never-listed is never a target', hit({ window: win(201, 'com.apple.Preview', 'Preview'), never: 'passwords' }),
      AT, { code: 'COVERED', text: covered('Preview'), isError: false }],
    ['a notification or another window with no app (the hit test fails closed on it)', hit({ window: win(7, null, null, { x: 250, y: 150, w: 360, h: 80 }, 390), never: "inside an app the helper can't identify" }),
      AT, { code: 'COVERED', text: SYSTEM_ON_TOP, isError: false }],
    // The menu bar strip (the owner's decision of 2026-09-28): never a pointer click, whoever draws it; the answer points to the menu tool.
    ["the menu bar itself (Window Server's, layer 24)", hit({ window: { ...win(8, null, null, { x: 0, y: 0, w: 1512, h: 33 }, 390), layer: 24 }, never: "inside an app the helper can't identify" }),
      AT, { code: 'MENU_BAR', text: MENU_BAR, isError: false }],
    ["the target's own status item on it (layer 25)", hit({ window: { ...win(11, 'com.apple.Preview', 'Preview', { x: 280, y: 0, w: 30, h: 33 }), layer: 25 } }),
      AT, { code: 'MENU_BAR', text: MENU_BAR, isError: false }],
    ["another app's menu extra, never-listed (Control Center)", hit({ window: { ...win(12, 'com.apple.controlcenter', 'Control Center', { x: 280, y: 0, w: 30, h: 33 }, 330), layer: 25 }, never: 'systemUi' }),
      AT, { code: 'MENU_BAR', text: MENU_BAR, isError: false }],
    ["MuxCode's own menu-bar item is MuxCode's", hit({ window: { ...win(13, 'app.muxcode', 'MuxCode', { x: 280, y: 0, w: 40, h: 33 }, 90), layer: 25 }, muxcode: true, never: 'muxcode' }),
      AT, { code: 'COVERED', text: covered('MuxCode', 'Preview'), isError: false }],
    ["another app's window on top", hit({ window: win(310, 'com.apple.TextEdit', 'TextEdit', { x: 250, y: 150, w: 200, h: 200 }, 4200) }), AT,
      { code: 'COVERED', text: covered('TextEdit', 'Preview'), isError: false }],
    ['a never-listed app on top is named, never targeted', hit({ window: win(311, 'com.1password.1password', '1Password', { x: 250, y: 150, w: 200, h: 200 }, 4300), never: 'passwords' }),
      AT, { code: 'COVERED', text: covered('1Password', 'Preview'), isError: false }],
    ['a window of the same app the picture did not show (a sheet, a menu): the picture is old', hit({ window: win(205, 'com.apple.Preview', 'Preview', { x: 200, y: 150, w: 300, h: 200 }) }),
      AT, { code: 'STALE_SHOT', isError: false,
        text: `Not done: at that point a window of Preview that your latest screenshot didn't show is on top now (a new window, a sheet, a menu or a pop-up). ${RESHOOT}`,
        note: 'a window of Preview not in the picture is on top at the point · 300 × 200 pt' }],
    ['the window moved since the picture', hit({ window: win(201, 'com.apple.Preview', 'Preview', { x: 130, y: 90, w: 900, h: 640 }) }), AT,
      { code: 'STALE_SHOT', text: `Not done: a window of Preview in your latest screenshot has moved since. ${RESHOOT}`, isError: false,
        note: 'a window of Preview moved, at the point · 900 × 640 pt' }],
    ['the window changed size since the picture', hit({ window: win(201, 'com.apple.Preview', 'Preview', { x: 120, y: 90, w: 700, h: 640 }) }), AT,
      { code: 'STALE_SHOT', text: `Not done: a window of Preview in your latest screenshot has changed size since. ${RESHOOT}`, isError: false,
        note: 'a window of Preview changed size, at the point · 900 × 640 pt' }],
    ['within half a point it has not moved', hit({ window: win(201, 'com.apple.Preview', 'Preview', { x: 120.4, y: 90, w: 900, h: 640 }) }), AT,
      { pid: 4102, bundleId: 'com.apple.Preview', windowId: 201 }],
    ['a point the picture showed black (no allowed app there), another app on top', hit({ window: win(320, 'com.apple.TextEdit', 'TextEdit', { x: 0, y: 800, w: 400, h: 150 }, 4200) }),
      { x: 50, y: 900 }, { code: 'COVERED', text: covered('TextEdit'), isError: false }],
    // Z-order (the review): where the picture showed Notes in front of Preview, Preview has been raised since — by Claude's own click on
    // a part only it covered, or the owner's. No frame changed, both apps may be clicked, but the model never saw Preview at this pixel.
    ['a window of the picture raised over the one it showed in front at the point', hit({ window: win(201, 'com.apple.Preview', 'Preview') }),
      { x: 900, y: 300 }, { code: 'STALE_SHOT', isError: false,
        text: `Not done: at that point a window of Preview has come in front of the window of Notes your latest screenshot showed there. ${RESHOOT}`,
        note: 'a window of Preview came in front of Notes’s at the point · 900 × 640 pt' }],
    ['where the picture showed it in front, that window takes it', hit({ window: win(202, 'com.apple.Notes', 'Notes', { x: 700, y: 200, w: 600, h: 500 }, 4103) }),
      { x: 900, y: 300 }, { pid: 4103, bundleId: 'com.apple.Notes', windowId: 202 }],
  ];
  for (const [what, h, at, want] of rows) {
    it(what, () => {
      const got = judgePoint(h, SHOT, at, nameOf);
      if ('pid' in want) expect(got).toEqual({ ok: true, target: want });
      else expect(got).toEqual({ ok: false, ...want });
    });
  }

  it('two windows of one app swap places: one grant covers both, and the one behind in the picture is still not a target there', () => {
    const report = { id: 210, bundleId: 'com.apple.Preview', frame: { x: 400, y: 150, w: 700, h: 500 } };
    const shot = { windows: [SHOT.windows[1]!, report] };   // Preview's 201 in front of its 210
    const at = { x: 500, y: 300 };                         // inside both
    expect(judgePoint(hit({ window: win(201, 'com.apple.Preview', 'Preview') }), shot, at, nameOf))
      .toEqual({ ok: true, target: { pid: 4102, bundleId: 'com.apple.Preview', windowId: 201 } });
    expect(judgePoint(hit({ window: win(210, 'com.apple.Preview', 'Preview', report.frame) }), shot, at, nameOf)).toEqual({
      ok: false, code: 'STALE_SHOT', isError: false,
      text: 'Not done: at that point another window of Preview has come in front of the one your latest screenshot showed there. Take a new screenshot and use its coordinates.',
      note: 'a window of Preview came in front of another of its windows at the point · 700 × 500 pt' });
    // Where only 210 was (the picture showed it in front there), it is the target.
    expect(judgePoint(hit({ window: win(210, 'com.apple.Preview', 'Preview', report.frame) }), shot, { x: 1050, y: 600 }, nameOf))
      .toEqual({ ok: true, target: { pid: 4102, bundleId: 'com.apple.Preview', windowId: 210 } });
  });

  it('a menu the target has open (the pop-up menu layer) is its window like any other, once the picture shows it', () => {
    const menu = { ...win(260, 'com.apple.Preview', 'Preview', { x: 250, y: 150, w: 220, h: 180 }), layer: 101 };
    const shown = { windows: [{ id: 260, bundleId: 'com.apple.Preview', frame: { x: 250, y: 150, w: 220, h: 180 } }, ...SHOT.windows] };
    expect(judgePoint(hit({ window: menu }), shown, AT, nameOf)).toEqual({ ok: true, target: { pid: 4102, bundleId: 'com.apple.Preview', windowId: 260 } });
    expect(judgePoint(hit({ window: menu }), SHOT, AT, nameOf)).toEqual({
      ok: false, code: 'STALE_SHOT', isError: false,
      text: "Not done: at that point a window of Preview that your latest screenshot didn't show is on top now (a new window, a sheet, a menu or a pop-up). Take a new screenshot and use its coordinates.",
      note: 'a window of Preview not in the picture is on top at the point · 220 × 180 pt, layer 101' });
    expect(MENU_BAR_LAYERS.has(101)).toBe(false);
    expect([...MENU_BAR_LAYERS].sort()).toEqual([24, 25]);
  });

  it('a drag starts and ends in one app; both ends are judged', () => {
    const preview = hit({ window: win(201, 'com.apple.Preview', 'Preview') });
    const notes = hit({ window: win(202, 'com.apple.Notes', 'Notes', { x: 700, y: 200, w: 600, h: 500 }, 4103) });
    // `front`: the window the picture showed in front at each point, for the helper's own check (Expect.front).
    expect(judgePoints([preview, preview], SHOT, [AT, { x: 500, y: 600 }], nameOf))
      .toEqual({ ok: true, target: { pid: 4102, bundleId: 'com.apple.Preview', windowId: 201 }, front: [201, 201] });
    expect(judgePoints([preview, notes], SHOT, [AT, { x: 900, y: 300 }], nameOf))
      .toEqual({ ok: false, code: 'DRAG_ACROSS', text: dragAcross('Preview', 'Notes'), isError: false });
    expect(judgePoints([preview, hit({ kind: 'stopBar' })], SHOT, [AT, { x: 1400, y: 900 }], nameOf)).toMatchObject({ ok: false, code: 'OVER_STOP_BAR' });
  });

  it(`expect.windows: the app's windows of the picture, those in front at the points first, at most ${EXPECT_MAX_WINDOWS} (the review's finding 25)`, () => {
    const frame = (i: number) => ({ x: 10 + i, y: 20 + i, w: 100, h: 80 });
    // Front to back: 70 small Preview windows, one of Notes, then the two Preview windows the drag goes from and to.
    const windows = [
      ...Array.from({ length: 70 }, (_, i) => ({ id: 300 + i, bundleId: 'com.apple.Preview', frame: frame(i) })),
      { id: 202, bundleId: 'com.apple.Notes', frame: frame(0) },
      { id: 201, bundleId: 'com.apple.preview', frame: frame(1) },
      { id: 203, bundleId: 'com.apple.Preview', frame: frame(2) },
    ];
    const sent = expectedWindows({ windows }, 'com.apple.Preview', [203, 201]);
    expect(sent).toHaveLength(EXPECT_MAX_WINDOWS);
    expect(sent.slice(0, 3)).toEqual([{ id: 201, frame: frame(1) }, { id: 203, frame: frame(2) }, { id: 300, frame: frame(0) }]);
    expect(sent.some((w) => w.id === 202)).toBe(false);
    expect(sent.at(-1)).toEqual({ id: 361, frame: frame(61) });
    // A copy: the picture's frames are never handed out to be changed.
    sent[0]!.frame.x = -1;
    expect(windows.at(-2)!.frame.x).toBe(11);
    // Under the cap: every one of them, the one in front at the point first, then the rest front to back.
    expect(expectedWindows({ windows: windows.slice(68) }, 'com.apple.Preview', [203]).map((w) => w.id)).toEqual([203, 368, 369, 201]);
  });
});

describe("the menu tool's path (main's belt; the helper's MenuRules are the braces)", () => {
  it('never the Apple menu by name, Services or Quick Actions in any language; anything else goes to the helper', () => {
    const rows: [string[], string | undefined][] = [
      [[], undefined],
      [['File', 'Export as PDF…'], undefined],
      [['Apple', 'Shut Down…'], APPLE_MENU],
      [['  apple ', 'About This Mac'], APPLE_MENU],
      [['File', 'Apple'], undefined],                    // only the first menu is the Apple menu's place
      [['Preview', 'Services', 'Get Result of AppleScript'], SERVICES_MENU],
      [['Preview', 'SERVICES'], SERVICES_MENU],
      [['Edit', 'Dienste', 'Neue Notiz'], SERVICES_MENU],
      [['Edit', 'サービス'], SERVICES_MENU],
      [['File', 'Quick Actions', 'Create PDF'], SERVICES_MENU],
      [['File', 'Azioni rapide', 'x'], SERVICES_MENU],
      [['Services'], SERVICES_MENU],
      [['File', 'Service Pack'], undefined],
      // The review's finding 15: an item named after a password manager (a browser's own, an extension's).
      [['Chrome', 'Google Password Manager'], PASSWORD_MANAGER],
      [['Window', '1Password – Password Manager'], PASSWORD_MANAGER],
      [['Tools', 'Timekeeper'], undefined],
    ];
    for (const [path, want] of rows) {
      const r = menuPathRefusal(path);
      expect([path, r?.text]).toEqual([path, want]);
      if (r) expect(r.isError).toBe(true);
    }
  });

  it('the menu tool needs click of the app, like a click', () => {
    expect(decideUse('menu', 'click', facts(PREVIEW, { grants: [grant(PREVIEW, 'see')] }))).toMatchObject({ ok: false, text: levelTooLow('Preview', 'see', 'menu', 'click') });
    expect(decideUse('menu', 'click', facts(PREVIEW, { grants: [grant(PREVIEW, 'click')] }))).toMatchObject({ ok: true, level: 'click', by: 'session' });
    expect(decideUse('menu', 'click', facts(SAFARI, { mode: 'bypassPermissions' }))).toMatchObject({ ok: true, by: 'bypass' });
  });
});
