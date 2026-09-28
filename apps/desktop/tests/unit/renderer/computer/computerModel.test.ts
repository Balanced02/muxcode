// Computer control's words and decisions in the renderer (lib/computer.ts; plan §6, Direction B, the owner's decisions of 2026-09-26):
// what the card offers and preselects in this version (see and click; typing is Phase D), how an unoffered level explains itself, what
// stands in the way of a click (the helper's Accessibility), the chip's phases, and the honesty rule — a session that can only see never
// reads as "controlling". Placeholder apps only.
import { describe, expect, it } from 'vitest';
import type { AppRef, ComputerAccessRequest, ComputerGrant, ComputerState, NeverReason } from '@shared/computer';
import {
  ALLOW_LABEL, AVAILABLE_LEVELS, CLICK_BLOCKER_TEXT, GRANT_ACCESSIBILITY, HELPER_NAME, NEVER_LABEL, NEVER_ROWS, NOT_YET_NOTE, RULE_LABEL, SETUP_LEFT_TEXT, WARNING_TEXT, activeHeadline, appList,
  bannerHeadline, cardFootnote, cardTitle, ceilingRowNote, chipAriaLabel, chipPhase, clickBlocker, clockTime, computerCardModel, grantSuggestionFor, ruleChoice,
  ruleInput, setupButtonLabel, setupLeft, shortHash,
} from '../../../../src/renderer/src/lib/computer';

const preview: AppRef = { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview' };
const safari: AppRef = { bundleId: 'com.apple.Safari', teamId: null, name: 'Safari' };
const terminal: AppRef = { bundleId: 'com.apple.Terminal', teamId: null, name: 'Terminal' };
const figma: AppRef = { bundleId: 'com.figma.Desktop', teamId: 'EXAMPLETM1', name: 'Figma' };

const req = (over: Partial<ComputerAccessRequest>): ComputerAccessRequest => ({
  app: preview, asked: 'see', options: ['see'], reason: 'Read the schedule.', warnings: [], ...over,
});
const grant = (app: AppRef, level: ComputerGrant['level'], by: ComputerGrant['by'] = 'owner'): ComputerGrant => ({ app, level, by, at: 0 });

describe('this version sees and clicks (Phase C)', () => {
  it('can act at See and Click; typing is not built yet', () => {
    expect(AVAILABLE_LEVELS).toEqual(['see', 'click']);
  });

  it('what stands in the way of a click is main’s word, and the Accessibility is always the helper’s, never MuxCode’s', () => {
    expect(clickBlocker(undefined)).toBeUndefined();
    expect(clickBlocker({ click: undefined })).toBeUndefined();   // the helper isn't running: main says nothing
    expect(clickBlocker({ click: 'ready' })).toBeUndefined();
    expect(clickBlocker({ click: 'accessibility' })).toBe('accessibility');
    expect(clickBlocker({ click: 'helper' })).toBe('helper');
    expect(clickBlocker({ click: 'fuses' })).toBe('fuses');
    expect(HELPER_NAME).toBe('MuxCode Computer Helper');
    expect(GRANT_ACCESSIBILITY).toBe('Grant Accessibility to the helper');
    expect(CLICK_BLOCKER_TEXT.accessibility).toBe('Clicking needs Accessibility, which MuxCode Computer Helper doesn’t have yet. Grant it to the helper — never to MuxCode.');
    for (const t of Object.values(CLICK_BLOCKER_TEXT)) expect(t).not.toMatch(/grant (it )?to MuxCode\b/i);
  });
});

describe('the card model', () => {
  it('a See request (main offers see and click): View only preselected, Click offered, Full control drawn but not in this version', () => {
    const m = computerCardModel(req({ options: ['see', 'click'] }));
    expect(m.initial).toBe('see');
    expect(m.options.map((o) => [o.level, o.enabled, o.asked])).toEqual([['see', true, true], ['click', true, false], ['type', false, false]]);
    expect(m.options[0]!.note).toBe('Screenshots of Preview only');
    expect(m.options[1]!.note).toBe('Click and scroll, no typing');
    expect(m.options[2]!.note).toBe(NOT_YET_NOTE);
    expect(m.options[2]!.note).toBe('Not in this version of MuxCode');
    expect(m.ceilingHint).toBeUndefined();
  });

  it('a Click request: Click is offered, marked Claude asked and preselected', () => {
    const m = computerCardModel(req({ app: figma, asked: 'click', options: ['see', 'click'] }));
    expect(m.initial).toBe('click');
    expect(m.options.find((o) => o.asked)?.level).toBe('click');
    expect(m.options.find((o) => o.level === 'click')?.enabled).toBe(true);
  });

  it('a level main didn’t offer stays off whatever this build can do: an older main offering See only', () => {
    const m = computerCardModel(req({ app: figma, asked: 'click', options: ['see'] }));
    expect(m.initial).toBe('see');
    expect(m.options.find((o) => o.level === 'click')).toMatchObject({ enabled: false, asked: true, note: NOT_YET_NOTE });
  });

  it('a Full control request: Claude asked marks Full control, and the most this version gives below it is preselected', () => {
    const m = computerCardModel(req({ app: figma, asked: 'type', options: ['see', 'click'] }));
    expect(m.initial).toBe('click');
    expect(m.options.find((o) => o.level === 'type')).toMatchObject({ enabled: false, asked: true, note: NOT_YET_NOTE });
  });

  it('a browser: the levels above its default ceiling say "Browsers stop at See", with the rule/bypass hint', () => {
    const m = computerCardModel(req({ app: safari, ceiling: { level: 'see', category: 'browser' } }));
    expect(m.options[1]!.note).toBe('Browsers stop at See');
    expect(m.options[2]!.note).toBe('Browsers stop at See');
    expect(m.ceilingHint).toBe('A standing rule in Settings › Computer control, or bypass mode, can allow more.');
  });

  it('a terminal: Click is offered, Type is above the default ceiling', () => {
    const m = computerCardModel(req({ app: terminal, asked: 'click', options: ['see', 'click'], ceiling: { level: 'click', category: 'terminal' } }));
    expect(m.options[1]).toMatchObject({ enabled: true, note: 'Click and scroll, no typing' });
    expect(m.options[2]!.note).toBe('Terminals and IDEs stop at Click');
    expect(m.initial).toBe('click');
  });

  it('nothing offered: nothing preselected (the card can only deny)', () => {
    expect(computerCardModel(req({ options: [] })).initial).toBeUndefined();
  });

  it('titles follow what Claude asked, so a request to look never reads as control', () => {
    expect(cardTitle('see', 'Preview')).toBe('Let Claude see Preview?');
    expect(cardTitle('click', 'Figma')).toBe('Let Claude click in Figma?');
    expect(cardTitle('type', 'Figma')).toBe('Let Claude control Figma?');
    expect(ALLOW_LABEL).toEqual({ see: 'Allow viewing', click: 'Allow clicking', type: 'Allow full control' });
    expect(cardFootnote('see', 'Preview')).toContain('While Claude looks, your screen gets a dashed border');
    expect(cardFootnote('click', 'Figma')).toContain('While Claude acts, your screen gets a clay border');
  });

  it('the allow carries the request’s own grant suggestion, or the identical one built from its app', () => {
    const own = { type: 'muxcodeComputerGrant', bundleId: 'com.apple.Preview', teamId: null, level: 'see', destination: 'session' };
    expect(grantSuggestionFor([{ type: 'setMode', mode: 'default' }, own], req({}), 'see')).toBe(own);
    expect(grantSuggestionFor(undefined, req({ app: figma }), 'see')).toEqual({
      type: 'muxcodeComputerGrant', bundleId: 'com.figma.Desktop', teamId: 'EXAMPLETM1', level: 'see', destination: 'session',
    });
  });
});

describe('the chip', () => {
  it('phases: off wins, then what the process reports, then a waiting card, then idle', () => {
    expect(chipPhase(false, { connected: true, grants: [], phase: 'viewing', holdsLock: false, actions: 1 }, true)).toBe('off');
    expect(chipPhase(true, { connected: true, grants: [], phase: 'viewing', holdsLock: false, actions: 1 }, true)).toBe('viewing');
    expect(chipPhase(true, { connected: true, grants: [], phase: 'idle', holdsLock: false, actions: 0 }, true)).toBe('waiting');
    expect(chipPhase(true, undefined, false)).toBe('idle');
  });

  it('the aria-label names the phase and each app with its level, highest first', () => {
    const grants = [grant(preview, 'see'), grant(figma, 'click')];
    expect(chipAriaLabel('controlling', grants)).toBe('Computer control: controlling, Figma click, Preview see');
    expect(chipAriaLabel('viewing', [grant(preview, 'see')])).toBe('Computer control: viewing, Preview see');
    expect(chipAriaLabel('off', grants)).toBe('Computer control: off');
  });

  it('viewing never says controlling', () => {
    const grants = [grant(preview, 'see'), grant({ ...preview, bundleId: 'com.apple.iCal', name: 'Calendar' }, 'see', 'rule')];
    expect(activeHeadline('viewing', grants)).toBe('Claude can see Calendar and Preview');
    expect(bannerHeadline('viewing', grants)).toBe('Claude can see Calendar and Preview in this session');
    expect(activeHeadline('viewing', grants)).not.toMatch(/control/i);
    expect(activeHeadline('controlling', grants)).toBe('Claude is controlling your Mac');
    expect(activeHeadline('paused', grants)).toBe('Paused while you use the Mac');
    expect(bannerHeadline('paused', grants)).toBe('This session is paused while you use the Mac');
    expect(appList(['A', 'B', 'C'])).toBe('3 apps');
  });
});

describe('Settings words', () => {
  it('a rule round-trips between the menu and computer.setRule', () => {
    expect(ruleChoice(undefined)).toBe('ask');
    expect(ruleChoice({ app: preview, mode: 'never' })).toBe('never');
    expect(ruleChoice({ app: preview, mode: 'allow', level: 'type' })).toBe('type');
    expect(ruleInput('ask')).toBeNull();
    expect(ruleInput('never')).toEqual({ mode: 'never' });
    expect(ruleInput('see')).toEqual({ mode: 'allow', level: 'see' });
    expect(RULE_LABEL.type).toBe('Full · without asking');
  });

  it('a default ceiling reads as a default a rule or bypass lifts (owner decision 1)', () => {
    expect(ceilingRowNote({ level: 'click', category: 'terminal' })).toBe('Stops at Click by default · a rule or bypass can allow more');
    expect(ceilingRowNote({ level: 'see', category: 'browser' })).toBe('Stops at See by default · a rule or bypass can allow more');
  });

  it('finance apps carry the owner’s warning (decision 2), and the never rows list no finance app', () => {
    expect(WARNING_TEXT.finance).toBe('This is a finance/trading app: Claude could place trades or move money');
    expect(Object.values(NEVER_ROWS).join(' ')).not.toMatch(/trading|finance|crypto/i);
  });

  it('every never reason has words, system UI included', () => {
    const reasons: NeverReason[] = ['muxcode', 'anthropic', 'passwords', 'security', 'systemSettings', 'systemUi', 'installer', 'scripting', 'owner'];
    for (const r of reasons) expect(NEVER_LABEL[r]).toBeTruthy();
    expect(NEVER_LABEL.systemUi).toBe('system controls');
    expect(NEVER_ROWS.systemUi).toContain('Control Center');
    expect(NEVER_ROWS.systemUi).toContain('Spotlight');
  });

  it('hashes and times read the way the activity log shows them', () => {
    expect(shortHash('3f9a0000000000000000c21e')).toBe('3f9a…c21e');
    expect(clockTime(new Date(2026, 8, 26, 9, 5, 7).getTime())).toBe('09:05:07');
  });
});

describe('what is left of setup (the chip and Settings say exactly that)', () => {
  type S = Pick<ComputerState, 'setupDone' | 'helper' | 'screenRecording'>;
  const st = (over: Partial<S> & { helper?: S['helper'] }): S => ({ setupDone: false, helper: { phase: 'off' }, screenRecording: 'unknown', ...over });

  it('done is main’s word, and nothing is left then — whatever else the state says', () => {
    expect(setupLeft(st({ setupDone: true }))).toBe('none');
    expect(setupLeft(st({ setupDone: true, screenRecording: 'denied', helper: { phase: 'error' } }))).toBe('none');
  });

  it('nothing installed (or something that isn’t ours where it goes): set up from the start', () => {
    expect(setupLeft(undefined)).toBe('install');
    expect(setupLeft(st({ helper: { phase: 'off', install: 'missing' } }))).toBe('install');
    expect(setupLeft(st({ helper: { phase: 'error', install: 'foreign' } }))).toBe('install');
    expect(setupLeft(st({ helper: { phase: 'off', install: 'blocked' } }))).toBe('install');
    expect(SETUP_LEFT_TEXT.install).toBe('Set up computer control first.');
  });

  it('the helper installed or running, Screen Recording not on: one step left, said so — never "Set up … first"', () => {
    for (const helper of [{ phase: 'ready' as const, install: 'current' as const }, { phase: 'off' as const, install: 'current' as const },
      { phase: 'off' as const, install: 'stale' as const }, { phase: 'ready' as const }, { phase: 'starting' as const }]) {
      for (const screenRecording of ['denied', 'unknown'] as const) expect(setupLeft(st({ helper, screenRecording }))).toBe('screenRecording');
    }
    expect(SETUP_LEFT_TEXT.screenRecording).toBe('Finish setup: one step left — Screen Recording for the helper.');
    expect(SETUP_LEFT_TEXT.screenRecording).not.toMatch(/first/);
  });

  it('Screen Recording on but not yet recorded: no step is left (the test screenshot is optional), one click', () => {
    expect(setupLeft(st({ helper: { phase: 'ready', install: 'current' }, screenRecording: 'granted' }))).toBe('finish');
    expect(SETUP_LEFT_TEXT.finish).toBe('Finish setup: Screen Recording is on — one click left.');
    expect(Object.values(SETUP_LEFT_TEXT).join(' ')).not.toMatch(/test a screenshot/i);
  });

  it('the button: Set up… from nothing, Finish setup… once the helper is there', () => {
    expect(setupButtonLabel('install', true)).toBe('Set up computer control…');
    expect(setupButtonLabel('install', false)).toBe('Set up…');
    expect(setupButtonLabel('screenRecording', true)).toBe('Finish setup…');
    expect(setupButtonLabel('finish', false)).toBe('Finish setup…');
  });
});
