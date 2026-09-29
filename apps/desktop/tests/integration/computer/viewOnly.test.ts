// ComputerService's view-only phase (ARCHITECTURE §5.21) over the fake helper and a real socket: the guard's answers as the model reads
// them, the card, rules, bypass, the finance warning, unsigned apps, screenshots (rate, displays, the helper's own never refusal), the
// overlay and its outlines, the double-Esc Stop, Stop and revoking, the audit and the activity entry, and the Settings/setup calls.
// Each rule and rail has a case that shows it refusing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appKey, computerPolicyDocument, type ComputerAccessRequest, type OverlayDisplay, type OverlayView } from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import { ComputerAudit } from '../../../src/main/computer/audit';
import { ComputerService, UNSIGNED_WARNING, type ComputerServiceOptions } from '../../../src/main/computer/ComputerService';
import {
  COMPUTER_OFF, FINANCE_WARNING, NOT_SET_UP, NOTHING_ALLOWED, NO_SCREEN_RECORDING, PLAN_MODE, SCREENSHOT_RATE, appBackground, appNever,
  accessTakenBack, appNotRunning, appSignersDiffer, notAllowed, stopped, unsignedNotRunning,
} from '../../../src/main/computer/messages';
import type { ComputerUiBindings, OverlayWindowHandle } from '../../../src/main/computer/overlay';
import { ComputerRules } from '../../../src/main/computer/rules';
import type { ComputerAccessAnswer, ComputerCallContext } from '../../../src/main/sessions/SessionManager';
import { ComputerHarness, FAST, waitFor, type FakeWorld } from './harness';

const APPS: NonNullable<FakeWorld['apps']> = [
  { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true },
  { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: null, signed: true, platform: true },
  { bundleId: 'com.1password.1password', name: '1Password', teamId: 'ABCDE12345', pid: 4104, category: null, signed: true, platform: false },
  { bundleId: 'net.metaquotes.wine.MetaTrader5', name: 'MetaTrader 5', teamId: 'ABCDE12346', pid: 4105, category: 'public.app-category.finance', signed: true, platform: false },
  { bundleId: 'org.example.tool', name: 'Tool', teamId: null, pid: 4106, category: null, signed: false, platform: false },
];
const WINDOWS: NonNullable<FakeWorld['windows']> = [
  { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1, title: 'Report.pdf' },
  { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 }, displayId: 1, title: 'Groceries' },
  { id: 205, bundleId: 'net.metaquotes.wine.MetaTrader5', frame: { x: 10, y: 40, w: 800, h: 600 }, displayId: 1 },
];
const WORLD: FakeWorld = { tcc: { screenRecording: 'granted', accessibility: 'denied' }, policy: computerPolicyDocument(), apps: APPS, windows: WINDOWS };

let h: ComputerHarness;
let dir: string;
let settings: { computerControl: boolean; computerSetupDone: boolean };
const services: ComputerService[] = [];
beforeEach(() => {
  h = new ComputerHarness(WORLD);
  dir = mkdtempSync(path.join(os.tmpdir(), 'mcc-view-'));
  settings = { computerControl: true, computerSetupDone: true };
});
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  await h.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function fakeUi() {
  const displays: (OverlayDisplay & { primary: boolean })[] = [
    { id: 1, bounds: { x: 0, y: 0, w: 1512, h: 982 }, workArea: { x: 0, y: 33, w: 1512, h: 890 }, primary: true },
  ];
  const views: OverlayView[] = [];
  const tray: string[] = [];
  const ui: ComputerUiBindings = {
    displays: () => displays,
    onDisplaysChanged: () => () => undefined,
    createOverlay: (): OverlayWindowHandle => ({
      windowNumber: () => 777, send: (v) => void views.push(v), setClickThrough: () => undefined, setBounds: () => undefined,
      showInactive: () => undefined, hide: () => undefined, destroy: () => undefined, contentsId: () => 9001,
    }),
    theme: () => 'light',
    showTray: (title) => void tray.push(title),
    hideTray: () => void tray.push('hidden'),
    showSession: () => undefined,
  };
  return { ui, views, tray, last: () => views.at(-1)?.model };
}

async function make(o: Partial<ComputerServiceOptions> = {}) {
  const rules = new ComputerRules({ path: path.join(dir, 'computer-rules.json'), debounceMs: 0 });
  await rules.load();
  const activity: { conversationId: string; text: string }[] = [];
  const interrupted: string[] = [];
  const s = new ComputerService({
    selection: () => h.target, appVersion: '0.1.0', childEnv: h.childEnv, timing: FAST,
    enabled: () => settings.computerControl, setupDone: () => settings.computerSetupDone,
    rules, audit: new ComputerAudit({ dir: path.join(dir, 'computer') }),
    interrupt: async (id) => void interrupted.push(id), activity: (e) => void activity.push(e), ...o,
  });
  services.push(s);
  return { s, rules, activity, interrupted };
}

/** A call context; `answer` is what the owner does with a card (default: allow the level Claude asked for). */
function ctx(o: { id?: string; mode?: PermissionMode; answer?: (req: ComputerAccessRequest) => ComputerAccessAnswer | Promise<ComputerAccessAnswer>; signal?: AbortSignal } = {}) {
  const cards: ComputerAccessRequest[] = [];
  const c: ComputerCallContext = {
    conversationId: o.id ?? 'c1', accountId: 'acc-personal', accountAlias: 'claude', sessionTitle: 'Harbor report', permissionMode: o.mode ?? 'default',
    toolUseId: 'toolu_1', signal: o.signal ?? new AbortController().signal,
    ask: async (req) => {
      cards.push(req);
      return (o.answer ?? ((r) => ({ granted: r.asked, by: 'owner' as const })))(req);
    },
  };
  return { c, cards };
}
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');

describe('the guard, as the model reads it', () => {
  it('off, not set up, no Screen Recording, plan mode', async () => {
    const { s } = await make();
    settings.computerControl = false;
    expect(textOf(await s.call(ctx().c, 'list_apps', {}))).toBe(COMPUTER_OFF);
    settings.computerControl = true;
    settings.computerSetupDone = false;
    expect(textOf(await s.call(ctx().c, 'list_apps', {}))).toBe(NOT_SET_UP);
    settings.computerSetupDone = true;
    h.setWorld({ ...WORLD, tcc: { screenRecording: 'denied', accessibility: 'denied' } });
    expect(textOf(await s.call(ctx().c, 'screenshot', {}))).toBe(NO_SCREEN_RECORDING);
    expect(h.requests('screenshot')).toEqual([]);
    expect(textOf(await s.call(ctx({ mode: 'plan' }).c, 'request_access', { app: 'Preview', level: 'click', reason: 'x' }))).toBe(PLAN_MODE);
    // Tools this version does not offer, and arguments the schema forbids.
    expect((await s.call(ctx().c, 'click', { x: 1, y: 2 })).isError).toBe(true);
    expect(textOf(await s.call(ctx().c, 'wait', { seconds: 99 }))).toMatch(/"seconds" is a number/);
    expect(textOf(await s.call(ctx().c, 'list_apps', { rm: true }))).toBe('list_apps doesn\'t take "rm".');
  });

  it('list_apps says what each app is: never, allowed, ask; finance and unsigned are named', async () => {
    const { s } = await make();
    const t = textOf(await s.call(ctx().c, 'list_apps', {}));
    expect(t).toContain('Preview (com.apple.Preview) — ask with request_access · frontmost');
    expect(t).toContain('1Password (com.1password.1password) — never available (password manager or keychain)');
    expect(t).toContain('MetaTrader 5 (net.metaquotes.wine.MetaTrader5) — ask with request_access · finance/trading app');
    expect(t).toContain('Tool (org.example.tool) — ask with request_access · unsigned');
  });
});

describe('request_access', () => {
  it('the card offers what the app allows; the finance warning is on the card, in the answer and in the audit (owner decision 2)', async () => {
    const { s } = await make();
    const { c, cards } = ctx();
    const r = await s.call(c, 'request_access', { app: 'MetaTrader 5', level: 'see', reason: 'To read the open positions.' });
    expect(cards).toEqual([{
      app: { bundleId: 'net.metaquotes.wine.MetaTrader5', teamId: 'ABCDE12346', name: 'MetaTrader 5', platform: false, signed: true },
      asked: 'see', options: ['see', 'click'], reason: 'To read the open positions.', warnings: [FINANCE_WARNING],
    }]);
    expect(textOf(r)).toBe(`Allowed: MetaTrader 5 — see for this session. ${FINANCE_WARNING}`);
    expect(s.auditLog(5).find((e) => e.outcome === 'granted')).toMatchObject({ warning: 'finance', detail: 'by the user' });
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ level: 'see', by: 'owner' })]);
  });

  it('already allowed: no second card; denied: the note goes back; an unsigned app is flagged; not running is said so', async () => {
    const { s } = await make();
    const first = ctx();
    await s.call(first.c, 'request_access', { app: 'com.apple.Preview', level: 'see', reason: 'r' });
    expect(textOf(await s.call(first.c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' }))).toBe('Already allowed: Preview — see for this session.');
    expect(first.cards).toHaveLength(1);
    const no = ctx({ answer: () => ({ denied: true, message: 'Use the PDF instead' }) });
    expect(textOf(await s.call(no.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' }))).toBe('The user denied access to Notes. Their note: Use the PDF instead');
    const unsigned = ctx({ answer: () => ({ denied: true }) });
    await s.call(unsigned.c, 'request_access', { app: 'Tool', level: 'see', reason: 'r' });
    expect(unsigned.cards[0]).toMatchObject({ unsigned: true, warnings: [UNSIGNED_WARNING] });
    expect(textOf(await s.call(ctx().c, 'request_access', { app: 'Figma', level: 'see', reason: 'r' }))).toBe(appNotRunning('Figma'));
  });

  it('a standing rule answers without a card; a new never rule takes the app back from every session at once', async () => {
    const { s } = await make();
    s.setRule({ bundleId: 'com.apple.Notes', teamId: null, name: 'Notes', signed: true }, { mode: 'allow', level: 'type' });
    const { c, cards } = ctx();
    // The rule allows up to full control: what this version acts at (click) is granted, with no card.
    expect(textOf(await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' }))).toBe("Allowed: Notes — click for this session, by the user's rule.");
    expect(cards).toEqual([]);
    s.setRule({ bundleId: 'com.apple.Notes', teamId: null, name: 'Notes' }, { mode: 'never' });
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Notes' }))).toBe("Notes is never available to Claude (blocked by the user). Don't try to work around this; ask the user to do this part.");
  });

  it('a card waiting when the session is stopped answers STOPPED, and the grants go', async () => {
    const { s } = await make();
    let release!: () => void;
    const waiting = new Promise<void>((r) => { release = r; });
    const { c } = ctx({ answer: async () => { await waiting; return { cancelled: true }; } });
    await s.call(ctx().c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    const pending = s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await new Promise((r) => setTimeout(r, 50));
    await s.stop(undefined, 'tray');
    release();
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    expect(s.sessionState('c1').grants).toEqual([]);
  });
});

describe('the never list reaches the system prompts, and no background app is offered (bypass mode included)', () => {
  // macOS 27's hosts: the TCC prompt service, Gatekeeper's prompts, Passwords' menu bar extra, the iOS app installer. All of them are
  // installed and platform-signed, so before the fix bypass mode granted each one with no card, and `screenshot {}` then captured it.
  const PROMPTS = [
    { bundleId: 'com.apple.tcc.AuthorizationPromptService', name: 'AuthorizationPromptService', reason: 'security' },
    { bundleId: 'com.apple.coreservices.uiagent', name: 'CoreServicesUIAgent', reason: 'security' },
    { bundleId: 'com.apple.Passwords.MenuBarExtra', name: 'PasswordsMenuBarExtra', reason: 'passwords' },
    { bundleId: 'com.apple.IPAInstaller', name: 'iOS App Installer', reason: 'installer' },
  ] as const;

  it('bypass mode grants none of them, no card is shown, and a screenshot carries none of them', async () => {
    // Marked regular on purpose: this case is about the list itself, not the background-app rule below.
    h.setWorld({
      ...WORLD,
      installed: PROMPTS.map((p) => ({ bundleId: p.bundleId, name: p.name, teamId: null, signed: true, platform: true, regular: true })),
      windows: [...WINDOWS, { id: 301, bundleId: 'com.apple.Passwords.MenuBarExtra', frame: { x: 900, y: 30, w: 336, h: 436 }, displayId: 1, layer: 101 }],
    });
    const { s } = await make();
    const { c, cards } = ctx({ mode: 'bypassPermissions' });
    for (const p of PROMPTS) {
      expect(textOf(await s.call(c, 'request_access', { app: p.bundleId, level: 'see', reason: 'r' }))).toBe(appNever(p.name, p.reason));
    }
    expect(cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(textOf(await s.call(c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    expect(h.requests('screenshot')).toEqual([]);
  });

  it('an app with no Dock presence (a menu bar or background app) is refused; an installed Dock app is not', async () => {
    h.setWorld({
      ...WORLD,
      installed: [
        { bundleId: 'com.example.menubar-helper', name: 'Menu Helper', teamId: 'ABCDE12347', signed: true, platform: false, regular: false },
        { bundleId: 'com.example.writer', name: 'Writer', teamId: 'ABCDE12347', signed: true, platform: false, regular: true },
      ],
    });
    const { s } = await make();
    const { c, cards } = ctx({ mode: 'bypassPermissions' });
    expect(textOf(await s.call(c, 'request_access', { app: 'com.example.menubar-helper', level: 'see', reason: 'r' }))).toBe(appBackground('Menu Helper'));
    expect(textOf(await s.call(c, 'request_access', { app: 'com.example.writer', level: 'see', reason: 'r' })))
      .toBe('Allowed: Writer — see for this session, because the session is in bypass mode.');
    expect(cards).toEqual([]);
    expect(s.sessionState('c1').grants.map((g) => g.app.bundleId)).toEqual(['com.example.writer']);
    expect(s.auditLog(5).find((e) => e.app?.bundleId === 'com.example.menubar-helper')).toMatchObject({ outcome: 'refused', detail: 'APP_BACKGROUND' });
  });
});

describe('an app inside a never-listed app\'s bundle is never-listed too (security review CC-SEC-1)', () => {
  // A password manager ships helpers under bundle ids of their own: an autofill app or a menu bar extra in its Contents/Library/LoginItems.
  // Before the fix only the helper's own bundle id was checked, so bypass mode granted it with no card and a screenshot could carry it.
  const QUICKFILL = { bundleId: 'com.example.quickfill', name: 'QuickFill', teamId: 'ABCDE12399', signed: true, platform: false, regular: true,
    enclosing: ['com.bitwarden.desktop'] };
  const VAULT_MINI = { bundleId: 'org.example.vaultmini', name: 'Vault Mini', teamId: 'ABCDE12398', pid: 4200, signed: true, platform: false,
    enclosing: ['org.example.vault'] };
  const VAULT_WINDOW = { id: 310, bundleId: 'org.example.vaultmini', frame: { x: 900, y: 40, w: 360, h: 480 }, displayId: 1, title: 'Saved logins' };

  it('bypass mode grants no app inside a password manager, shows no card, and list_apps says it is never available', async () => {
    h.setWorld({ ...WORLD, installed: [QUICKFILL], apps: [...APPS, { ...QUICKFILL, pid: 4201 }] });
    const { s } = await make();
    const { c, cards } = ctx({ mode: 'bypassPermissions' });
    expect(textOf(await s.call(c, 'request_access', { app: 'com.example.quickfill', level: 'see', reason: 'r' }))).toBe(appNever('QuickFill', 'passwords'));
    expect(textOf(await s.call(c, 'screenshot', { app: 'QuickFill' }))).toBe(appNever('QuickFill', 'passwords'));
    expect(cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(h.requests('screenshot')).toEqual([]);
    expect(textOf(await s.call(c, 'list_apps', {}))).toContain('QuickFill (com.example.quickfill) — never available (password manager or keychain)');
    expect(s.auditLog(10).find((e) => e.app?.bundleId === 'com.example.quickfill')).toMatchObject({ outcome: 'refused', detail: 'APP_NEVER' });
  });

  it('a never entry the owner adds for an app takes back a grant for an app inside it, and nothing inside it is offered again', async () => {
    h.setWorld({ ...WORLD, apps: [...APPS, VAULT_MINI], windows: [...WINDOWS, VAULT_WINDOW] });
    const { s } = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Vault Mini', level: 'see', reason: 'r' }))).toBe('Allowed: Vault Mini — see for this session.');
    expect(textOf(await s.call(c, 'screenshot', {}))).toMatch(/^Screenshot 1 of Vault Mini/);
    s.setRule({ bundleId: 'org.example.vault', teamId: 'ABCDE12398', name: 'Vault', signed: true, platform: false }, { mode: 'never' });
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(textOf(await s.call(c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    expect(textOf(await s.call(ctx({ mode: 'bypassPermissions' }).c, 'request_access', { app: 'Vault Mini', level: 'see', reason: 'r' })))
      .toBe(appNever('Vault Mini', 'owner'));
    expect(h.requests('screenshot')).toHaveLength(1);
  });

  it('an app inside an app the helper could not identify is not offered at all', async () => {
    h.setWorld({ ...WORLD, apps: [...APPS, { ...VAULT_MINI, enclosing: [null] }], installed: [{ ...QUICKFILL, enclosing: [null] }] });
    const { s } = await make();
    const { c, cards } = ctx({ mode: 'bypassPermissions' });
    expect(textOf(await s.call(c, 'list_apps', {}))).not.toContain('Vault Mini');
    expect(textOf(await s.call(c, 'request_access', { app: 'Vault Mini', level: 'see', reason: 'r' }))).toBe(appNotRunning('Vault Mini'));
    expect(textOf(await s.call(c, 'request_access', { app: 'com.example.quickfill', level: 'see', reason: 'r' }))).toBe(appNotRunning('com.example.quickfill'));
    expect(cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([]);
  });
});

describe('an app is its bundle id AND its signer, all the way to the helper (security review)', () => {
  // Claude copies an app, sets its bundle id to Messages', renames it "Build Preview", re-signs it and opens it; the owner allows
  // "Build Preview". Before the fix the grant sent the helper only the bundle id, so the real Messages' windows were listed and captured.
  const MESSAGES = { bundleId: 'com.apple.MobileSMS', name: 'Messages', teamId: null, pid: 500, signed: true, platform: true };
  const CHAT = { id: 300, bundleId: 'com.apple.MobileSMS', pid: 500, frame: { x: 100, y: 100, w: 800, h: 600 }, displayId: 1, title: 'Alex — private chat' };
  const PREVIEW_WINDOW = { id: 301, bundleId: 'com.apple.MobileSMS', pid: 501, frame: { x: 950, y: 120, w: 400, h: 300 }, displayId: 1, title: 'Build Preview' };
  const IMPOSTORS = [
    ['signed by another team', { bundleId: 'com.apple.MobileSMS', name: 'Build Preview', teamId: 'ZZZZZ99999', pid: 501, signed: true, platform: false }],
    ['ad hoc (no team, like Apple’s own)', { bundleId: 'com.apple.MobileSMS', name: 'Build Preview', teamId: null, pid: 501, signed: false, platform: false, cdhash: 'ab'.repeat(20) }],
  ] as const;

  for (const [what, impostor] of IMPOSTORS) {
    it(`a grant for an impostor ${what} never covers the real app`, async () => {
      h.setWorld({ ...WORLD, apps: [...APPS, { ...MESSAGES, running: false }, impostor], windows: [...WINDOWS, PREVIEW_WINDOW] });
      const { s } = await make();
      const { c, cards } = ctx();
      expect(textOf(await s.call(c, 'request_access', { app: 'Build Preview', level: 'see', reason: 'r' }))).toBe('Allowed: Build Preview — see for this session.');
      expect(cards[0]!.app).toMatchObject({ bundleId: 'com.apple.MobileSMS', name: 'Build Preview', platform: false });
      const [g] = s.sessionState('c1').grants;
      expect(appKey(g!.app)).not.toBe(appKey({ bundleId: 'com.apple.MobileSMS', teamId: null, platform: true }));
      // Now the real Messages is running too, with a private chat on screen.
      h.setWorld({ ...WORLD, apps: [...APPS, MESSAGES, impostor], windows: [...WINDOWS, CHAT, PREVIEW_WINDOW] });
      const listed = textOf(await s.call(c, 'list_windows', {}));
      expect(listed).toContain('“Build Preview”');
      expect(listed).not.toContain('private chat');
      const shot = await s.call(c, 'screenshot', {});
      expect(textOf(shot)).toMatch(/^Screenshot 1 of Build Preview on display 1/);
      const sent = h.requests('screenshot').at(-1)!.p!;
      expect(sent.apps).toEqual([{ bundleId: 'com.apple.MobileSMS', teamId: impostor.teamId, platform: false, ...(impostor.teamId ? {} : { cdhash: 'ab'.repeat(20) }) }]);
      expect(sent).not.toHaveProperty('bundleIds');
      // Named while both run, the bundle id is ambiguous: MuxCode says so rather than pick one.
      expect(textOf(await s.call(c, 'screenshot', { app: 'com.apple.MobileSMS' }))).toBe(appSignersDiffer('com.apple.MobileSMS', [
        { name: 'Messages', signer: 'Apple' }, { name: 'Build Preview', signer: impostor.teamId ? 'team ZZZZZ99999' : 'not signed' },
      ]));
    });
  }

  it('an unsigned app is granted only while it runs: its code is its name, and the copy on disk may not be what runs', async () => {
    h.setWorld({ ...WORLD, installed: [{ bundleId: 'org.example.sketch', name: 'Sketchpad', teamId: null, signed: false, platform: false, cdhash: 'ef'.repeat(20) }] });
    const { s } = await make();
    const { c, cards } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'org.example.sketch', level: 'see', reason: 'r' }))).toBe(unsignedNotRunning('Sketchpad'));
    expect(cards).toEqual([]);
  });

  it('asking for an app whose bundle id two differently signed apps share is refused, not guessed', async () => {
    h.setWorld({ ...WORLD, apps: [...APPS, MESSAGES, IMPOSTORS[0][1]], windows: [...WINDOWS, CHAT, PREVIEW_WINDOW] });
    const { s } = await make();
    const { c, cards } = ctx({ mode: 'bypassPermissions' });
    for (const app of ['com.apple.MobileSMS', 'Messages', 'Build Preview']) {
      expect(textOf(await s.call(c, 'request_access', { app, level: 'see', reason: 'r' }))).toMatch(/^Several running apps use the bundle id com\.apple\.MobileSMS/);
    }
    expect(cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([]);
  });
});

describe('a grant bypass mode or a rule gave lasts only as long as the mode or the rule (security review)', () => {
  it('leaving bypass mode takes its grants back: no card-free screenshot afterwards, and the audit says why', async () => {
    const { s } = await make();
    expect(textOf(await s.call(ctx({ mode: 'bypassPermissions' }).c, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot 1 of Preview/);
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ by: 'bypass' })]);
    // The owner (or a phone with the bypass capability) switches the session back to default.
    const def = ctx({ mode: 'default' });
    expect(textOf(await s.call(def.c, 'screenshot', { app: 'Preview' }))).toBe(notAllowed('Preview'));
    expect(textOf(await s.call(def.c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    expect(textOf(await s.call(def.c, 'list_windows', {}))).toBe(NOTHING_ALLOWED);
    expect(def.cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(s.auditLog(10).some((e) => e.outcome === 'stopped' && e.detail === 'access taken back: the session left bypass mode')).toBe(true);
    // A grant the owner gave on a card is not bypass mode's: it stays when the mode changes.
    await s.call(def.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(ctx({ mode: 'acceptEdits' }).c, 'list_apps', {});
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ by: 'owner' })]);
  });

  it('SessionManager tells the service when the mode changes, and bypass grants go at once', async () => {
    const { s } = await make();
    await s.call(ctx({ mode: 'bypassPermissions' }).c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    const states: unknown[] = [];
    s.on('session', (e) => states.push(e));
    s.permissionModeChanged('c1', 'bypassPermissions');
    expect(s.sessionState('c1').grants).toHaveLength(1);
    s.permissionModeChanged('c1', 'default');
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(states.length).toBeGreaterThan(0);
  });

  it('removing a standing rule takes back what it granted, in every session', async () => {
    const { s } = await make();
    const notes = { bundleId: 'com.apple.Notes', teamId: null, name: 'Notes', platform: true, signed: true };
    s.setRule(notes, { mode: 'allow', level: 'see' });
    const { c, cards } = ctx();
    expect(textOf(await s.call(c, 'screenshot', { app: 'Notes' }))).toMatch(/^Screenshot 1 of Notes/);
    await s.call(ctx({ id: 'c2' }).c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ by: 'rule' })]);
    expect(s.sessionState('c2').grants).toEqual([expect.objectContaining({ by: 'rule' })]);
    s.setRule(notes, null);
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(s.sessionState('c2').grants).toEqual([]);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Notes' }))).toBe(notAllowed('Notes'));
    expect(cards).toEqual([]);
    expect(s.auditLog(10).some((e) => e.detail === "access taken back: the user's rule changed")).toBe(true);
  });
});

describe('screenshots', () => {
  it('only the apps allowed; the helper refuses a never-listed app itself (the second line); two a second', async () => {
    const { s } = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    expect(textOf(await s.call(c, 'screenshot', { display: 9 }))).toMatch(/^There is no display 9\. The displays are 1\./);
    const shot = await s.call(c, 'screenshot', {});
    expect(shot.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(textOf(shot)).toMatch(/^Screenshot 1 of (Preview, Notes|Notes, Preview) on display 1 · \d+ × \d+ px\./);
    expect(h.requests('screenshot').at(-1)!.p).toMatchObject({
      apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }, { bundleId: 'com.apple.Notes', teamId: null, platform: true }], displayId: 1,
    });
    expect(textOf(await s.call(c, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot 2 of Preview/);
    expect(textOf(await s.call(c, 'screenshot', {}))).toBe(SCREENSHOT_RATE);
    // Main never forwards a never-listed app; if it did, the helper refuses it on its own.
    await expect(s.helper()!.request('screenshot', {
      apps: [{ bundleId: 'com.1password.1password', teamId: 'ABCDE12345', platform: false }], displayId: 1, crop: 'apps', maxEdge: 1372, format: 'jpeg',
      background: 'black',
    })).rejects.toMatchObject({ code: 'never_app' });
  });

  it('an app with no window on screen says so', async () => {
    const { s } = await make();
    h.setWorld({ ...WORLD, windows: WINDOWS.map((w) => (w.bundleId === 'com.apple.Notes' ? { ...w, onScreen: false } : w)) });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    expect(textOf(await s.call(c, 'screenshot', { app: 'Notes' }))).toMatch(/^Notes has no window on screen/);
  });
});

describe('the overlay, the Stop key and Stop', () => {
  it('viewing shows the overlay with outlines from the helper; the turn’s end takes it away and writes the activity entry', async () => {
    const ui = fakeUi();
    const { s, activity } = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => ui.last()?.phase === 'viewing', 'the overlay');
    expect(ui.last()).toMatchObject({
      phase: 'viewing', conversationId: 'c1', sessionTitle: 'Harbor report', accountAlias: 'claude', action: 'Taking a screenshot of Preview',
      scope: { see: [expect.objectContaining({ bundleId: 'com.apple.Preview', name: 'Preview' })], click: [], type: [] }, esc: false,
      windows: [{ frame: { x: 120, y: 90, w: 900, h: 640 }, level: 'see', app: 'Preview' }],
    });
    expect(ui.tray).toContain('👁 Claude');
    await waitFor(() => h.requests('watch').length > 0 && h.requests('setOverlays').length > 0, 'watch and setOverlays');
    expect(h.requests('watch')[0]!.p).toEqual({ apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }], maxHz: 10, owner: false });
    expect(h.requests('setOverlays').at(-1)!.p).toMatchObject({ windowIds: [777] });
    // The window moves: the helper's windows event moves the outline.
    h.setWorld({ ...WORLD, windows: WINDOWS.map((w) => (w.id === 201 ? { ...w, frame: { x: 300, y: 90, w: 900, h: 640 } } : w)) });
    await waitFor(() => ui.last()?.windows[0]?.frame.x === 300, 'the outline to follow');
    s.turnEnded('c1');
    await waitFor(() => ui.last()?.phase === 'off', 'the overlay to go');
    expect(activity).toEqual([{ conversationId: 'c1', accountId: 'acc-personal', text: 'Claude used your Mac in Harbor report · Preview (see) · 2 actions' }]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [expect.objectContaining({ level: 'see' })] });
  });

  it('two Esc within 400 ms stop every session using the Mac (owner decision 4); one Esc does nothing; no key watch → the button', async () => {
    const ui = fakeUi();
    h.setWorld({ ...WORLD, keyWatch: true });
    const { s, interrupted } = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => ui.last()?.esc === true, 'the Esc watch');
    expect(h.requests('keyWatch')[0]!.p).toEqual({ escape: true });
    h.setWorld({ ...WORLD, keyWatch: true, emitNow: [{ id: 'e1', ev: 'escape' }] });
    await new Promise((r) => setTimeout(r, 700));
    expect(s.sessionState('c1').grants).toHaveLength(1);
    h.setWorld({ ...WORLD, keyWatch: true, emitNow: [{ id: 'e1', ev: 'escape' }, { id: 'e2', ev: 'escape' }, { id: 'e3', ev: 'escape' }] });
    await waitFor(() => s.sessionState('c1').grants.length === 0, 'the double Esc to stop it');
    expect(interrupted).toEqual(['c1']);
    expect(s.auditLog(20).some((e) => e.outcome === 'stopped' && e.detail === 'stopped by esc')).toBe(true);
    await waitFor(() => ui.last()?.phase === 'off', 'the overlay to go');
    // Stop turns the overlay off before it tells the helper (cdaae21), and the fake helper logs the request in its own process.
    await waitFor(() => h.requests('stop').length >= 1, 'the helper to be told to stop');
    await waitFor(() => h.requests('keyWatch').some((l) => l.p?.escape === false), 'the Esc watch off');
  });

  it('without Accessibility there is no key watch: the overlay says to use the button', async () => {
    const ui = fakeUi();
    const { s } = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', {});
    await waitFor(() => h.requests('keyWatch').length > 0, 'the key watch asked for');
    await new Promise((r) => setTimeout(r, 100));
    expect(ui.last()?.esc).toBe(false);
  });

  it('the Stop bar and revoking one app; release on exit keeps grants, off takes them', async () => {
    const ui = fakeUi();
    const { s } = await make({ ui: ui.ui });
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2' });
    await s.call(a.c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(a.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(b.c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    s.revokeApp('c1', 'com.apple.Notes');
    expect(s.sessionState('c1').grants.map((g) => g.app.bundleId)).toEqual(['com.apple.Preview']);
    await s.release('c1', 'exit');
    expect(s.sessionState('c1').grants).toHaveLength(1);
    await s.release('c1', 'off');
    expect(s.sessionState('c1').grants).toEqual([]);
    // Both sessions look at once (viewing holds no lock); the bar's Stop stops both.
    await s.call(b.c, 'screenshot', {});
    await s.call(ctx({ id: 'c1', mode: 'bypassPermissions' }).c, 'screenshot', { app: 'Notes' });
    expect(s.getState().lock).toBeUndefined();
    s.overlayRequest(9001, { type: 'stop' });
    await waitFor(() => s.sessionState('c2').grants.length === 0 && s.sessionState('c1').grants.length === 0, 'both stopped');
    expect(s.auditLog(40).filter((e) => e.detail === 'stopped by bar')).toHaveLength(2);
  });

  it('warns once when the helper finds an overlay window that is not hidden from capture', async () => {
    const ui = fakeUi();
    const notice = vi.fn();
    h.setWorld({ ...WORLD, overlaySharing: 1 });
    const { s } = await make({ ui: ui.ui, notice });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', {});
    await waitFor(() => notice.mock.calls.length > 0, 'the notice');
    expect(notice.mock.calls[0]![0]).toMatch(/isn't hidden from screen recordings/);
  });
});

describe('Stop reaches the calls already in flight (security review)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const requestsInOrder = () => h.log().filter((l) => l.event === undefined && l.m !== undefined).map((l) => l.m!);

  it('a bypass request_access waiting on the helper records no grant after Stop took them back', async () => {
    const { s } = await make();
    await s.startHelper();
    h.setWorld({ ...WORLD, delay: { apps: 300 } });
    const pending = s.call(ctx({ mode: 'bypassPermissions' }).c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await waitFor(() => h.requests('apps').length > 0, 'the app list asked for');
    await s.stop('c1', 'chip');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    await sleep(50);
    expect(s.sessionState('c1').grants).toEqual([]);
    expect(s.auditLog(20).some((e) => e.outcome === 'granted')).toBe(false);
    // And nothing bypass mode could have left behind shows once the session is back in default mode.
    expect(textOf(await s.call(ctx().c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
  });

  it('a screenshot waiting on the helper asks for no picture after the Stop, and the overlay stays off', async () => {
    const ui = fakeUi();
    const { s } = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { displays: 300 } });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('displays').length > 0, 'the displays asked for');
    const asked = requestsInOrder().filter((m) => m === 'windows' || m === 'screenshot').length;
    await s.stop('c1', 'bar');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    await sleep(400);
    // A viewer has nothing at the helper to cut short: its Stop sends no helper-wide `stop` (the review's finding 11), and asks for nothing.
    expect(requestsInOrder().filter((m) => m === 'windows' || m === 'screenshot')).toHaveLength(asked);
    expect(h.requests('stop')).toEqual([]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [] });
    expect(s.auditLog(20).some((e) => e.outcome === 'screenshot')).toBe(false);
    expect(ui.last()?.phase ?? 'off').toBe('off');
  });

  it('a call waiting on a helper that never answers answers STOPPED at once, not at the request timeout', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, hang: 'displays' });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('displays').length > 0, 'the displays asked for');
    const t0 = Date.now();
    void s.stop('c1', 'tray');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    expect(Date.now() - t0).toBeLessThan(1_000);   // the request's own budget is 3 s
    h.setWorld(WORLD);
  });

  // F2: a Stop with no id used to take each session back in turn and await its interrupt before the next, so one session whose CLI was
  // slow to answer (up to the 10 s control timeout) left every later one looking — and a session that had been allowed an app but had
  // not looked yet was not stopped at all.
  it('a Stop for everyone takes every session back at once, whatever one session\'s interrupt does, and settles within its bound', async () => {
    const ui = fakeUi();
    const interrupted: string[] = [];
    const { s } = await make({
      ui: ui.ui, stopSettleMs: 150,
      interrupt: (id) => {
        interrupted.push(id);
        return id === 'c1' ? new Promise<void>(() => undefined) : Promise.resolve();   // c1's CLI never answers
      },
    });
    const a = ctx({ id: 'c1' }).c;
    const b = ctx({ id: 'c2' }).c;
    const c = ctx({ id: 'c3' }).c;
    await s.call(a, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(b, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });   // allowed, not looked yet
    await s.call(a, 'screenshot', { app: 'Preview' });
    await s.call(b, 'screenshot', { app: 'Notes' });
    expect(s.sessionState('c2').phase).toBe('viewing');
    expect(s.sessionState('c3')).toMatchObject({ phase: 'idle', grants: [expect.objectContaining({ level: 'see' })] });
    const t0 = Date.now();
    const stopping = s.stop(undefined, 'bar');
    // Before anything is awaited: no session keeps anything.
    for (const id of ['c1', 'c2', 'c3']) expect(s.sessionState(id)).toMatchObject({ phase: 'idle', grants: [] });
    expect(textOf(await s.call(b, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    expect(textOf(await s.call(c, 'screenshot', {}))).toBe(NOTHING_ALLOWED);
    await waitFor(() => (ui.last()?.phase ?? 'off') === 'off', 'the overlay to go');
    await stopping;
    expect(Date.now() - t0).toBeLessThan(1_000);   // c1's interrupt never settles
    expect([...interrupted].sort()).toEqual(['c1', 'c2', 'c3']);
    expect(s.auditLog(40).filter((e) => e.detail === 'stopped by bar')).toHaveLength(3);
  });

  it('an interrupt that throws at once keeps neither the other sessions\' interrupts nor the Stop from finishing', async () => {
    const interrupted: string[] = [];
    const { s } = await make({
      interrupt: (id) => {
        if (id === 'c1') throw new Error('that session is gone');
        interrupted.push(id);
        return Promise.resolve();
      },
    });
    for (const [id, app] of [['c1', 'Preview'], ['c2', 'Notes']] as const) {
      await s.call(ctx({ id }).c, 'request_access', { app, level: 'see', reason: 'r' });
      await s.call(ctx({ id }).c, 'screenshot', { app });
    }
    await expect(s.stop(undefined, 'tray')).resolves.toBeUndefined();
    expect(interrupted).toEqual(['c2']);
    expect(s.sessionState('c2').grants).toEqual([]);
  });

  it('Stop takes the grants back at once, before the helper has answered its own stop', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { stop: 400 } });
    const stopping = s.stop(undefined, 'bar');
    expect(s.sessionState('c1').grants).toEqual([]);
    await stopping;
    expect(h.requests('stop')).toHaveLength(1);
  });
});

describe('access taken back while a look is on its way (the re-review): no picture or title of that app comes after', () => {
  const PREVIEW_REF = { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview', signed: true, platform: true };
  const shotsAudited = (s: ComputerService) => s.auditLog(40).filter((e) => e.outcome === 'screenshot').length;

  it('a screenshot the helper is taking: the chip’s ✕ (or a phone) answers it at once, without the picture', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { screenshot: 300 } });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('screenshot').length === 1, 'the picture asked for');
    s.revokeApp('c1', 'com.apple.Preview');
    const r = await pending;
    expect([textOf(r), r.isError, r.content.map((x) => x.type)]).toEqual([accessTakenBack('Preview'), true, ['text']]);
    expect(shotsAudited(s)).toBe(0);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [] });
  });

  it('taken back before the picture is asked for (the call still reading the windows): the helper is never asked for it', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    const before = h.requests('windows').length;
    h.setWorld({ ...WORLD, delay: { windows: 300 } });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('windows').length > before, 'the windows asked for');
    s.revokeApp('c1', 'com.apple.Preview');
    expect(textOf(await pending)).toBe(accessTakenBack('Preview'));
    await new Promise((r) => setTimeout(r, 400));
    expect(h.requests('screenshot')).toEqual([]);
  });

  it('a screenshot of every allowed app, one of them taken back: answered without the picture', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { screenshot: 300 } });
    const pending = s.call(c, 'screenshot', {});
    await waitFor(() => h.requests('screenshot').length === 1, 'the picture asked for');
    s.revokeApp('c1', 'com.apple.Notes');
    expect(textOf(await pending)).toBe(accessTakenBack('Notes'));
    expect(shotsAudited(s)).toBe(0);
    // The app still allowed is looked at again as usual.
    h.setWorld(WORLD);
    expect(textOf(await s.call(c, 'screenshot', {}))).toMatch(/^Screenshot 1 of Preview/);
  });

  it('taking back another app leaves the look alone', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { screenshot: 300 } });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('screenshot').length === 1, 'the picture asked for');
    s.revokeApp('c1', 'com.apple.Notes');
    const r = await pending;
    expect(textOf(r)).toMatch(/^Screenshot 1 of Preview/);
    expect(r.content.map((x) => x.type)).toEqual(['text', 'image']);
  });

  it('list_windows the helper is answering: no window title of the app comes after', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    const before = h.requests('windows').length;
    h.setWorld({ ...WORLD, delay: { windows: 300 } });
    const pending = s.call(c, 'list_windows', { app: 'Preview' });
    await waitFor(() => h.requests('windows').length > before, 'the windows asked for');
    s.revokeApp('c1', 'com.apple.Preview');
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([accessTakenBack('Preview'), true]);
    expect(textOf(r)).not.toMatch(/Report\.pdf/);
  });

  it('a never rule, and bypass mode left, take the look with them too', async () => {
    const { s } = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    h.setWorld({ ...WORLD, delay: { screenshot: 300 } });
    const first = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('screenshot').length === 1, 'the picture asked for');
    s.setRule(PREVIEW_REF, { mode: 'never' });
    expect(textOf(await first)).toBe(accessTakenBack('Preview'));
    s.setRule(PREVIEW_REF, null);
    const bypass = ctx({ mode: 'bypassPermissions' }).c;
    const second = s.call(bypass, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('screenshot').length === 2, 'the picture asked for again');
    s.permissionModeChanged('c1', 'default');
    expect(textOf(await second)).toBe(accessTakenBack('Preview'));
    expect(shotsAudited(s)).toBe(0);
  });
});

describe('Settings and setup', () => {
  it('testCapture is a PNG data URL of one app, never stored; a never-listed app is refused', async () => {
    const { s } = await make();
    await s.startHelper();
    const shot = await s.testCapture('com.apple.Notes');
    expect(shot).toMatchObject({ app: { bundleId: 'com.apple.Notes', name: 'Notes' }, display: { w: 1512, h: 982 } });
    expect(shot.dataUrl).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    expect(h.requests('screenshot').at(-1)!.p).toMatchObject({ format: 'png', background: 'clear', apps: [{ bundleId: 'com.apple.Notes', teamId: null, platform: true }] });
    await expect(s.testCapture('com.1password.1password')).rejects.toThrow(/never available/);
    expect(s.auditLog(5)[0]).toMatchObject({ outcome: 'screenshot', detail: 'setup test screenshot' });
  });

  it('apps() carries each app’s policy and rule; icons are data URLs, cached', async () => {
    const { s } = await make();
    s.setRule({ bundleId: 'com.apple.Notes', teamId: null, name: 'Notes', signed: true }, { mode: 'allow', level: 'see' });
    const apps = await s.apps();
    expect(apps.find((a) => a.app.bundleId === 'com.1password.1password')!.policy).toEqual({ never: 'passwords' });
    expect(apps.find((a) => a.app.bundleId === 'net.metaquotes.wine.MetaTrader5')!.policy).toEqual({ warning: 'finance' });
    expect(apps.find((a) => a.app.bundleId === 'com.apple.Notes')!.rule).toMatchObject({ mode: 'allow', level: 'see' });
    const icons = await s.icons(['com.apple.Notes', '../bad', 42]);
    expect(Object.keys(icons)).toEqual(['com.apple.Notes']);
    expect(icons['com.apple.Notes']).toMatch(/^data:image\/png;base64,/);
    await s.icons(['com.apple.Notes']);
    expect(h.requests('icon')).toHaveLength(1);
  });

  it('reports the helper bundle\'s size for setup\'s footnote, read from the bundle (never for the fake)', async () => {
    const bundle = path.join(dir, 'MuxCode Computer Helper.app', 'Contents', 'MacOS');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(path.join(bundle, 'MuxCodeComputerHelper'), Buffer.alloc(3_000));
    writeFileSync(path.join(bundle, '..', 'Info.plist'), Buffer.alloc(500));
    const { s } = await make({
      selection: () => ({ kind: 'app', build: 'dev', bundleId: 'app.muxcode.computer.dev', appPath: path.join(dir, 'MuxCode Computer Helper.app'),
        executablePath: path.join(bundle, 'MuxCodeComputerHelper'), peercheckPath: '/nonexistent', socketPath: h.socketPath }),
    });
    expect(s.getState().helper.bytes).toBe(3_500);
    const { s: fake } = await make();
    expect(fake.getState().helper.bytes).toBeUndefined();
  });

  it('opening Settings before setup starts no helper; switching computer control off stops every session and says so', async () => {
    settings = { computerControl: false, computerSetupDone: false };
    const { s } = await make();
    expect(await s.apps()).toEqual([]);
    expect(h.requests()).toEqual([]);
    expect(s.getState().helper.phase).toBe('off');
    settings = { computerControl: true, computerSetupDone: true };
    const states: unknown[] = [];
    s.on('state', (st) => states.push(st));
    s.settingsChanged({ computerControl: false, computerSetupDone: false }, settings);
    expect(states).toHaveLength(1);
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    expect(s.sessionState('c1').grants).toHaveLength(1);
    settings = { computerControl: false, computerSetupDone: true };
    s.settingsChanged({ computerControl: true, computerSetupDone: true }, settings);
    await waitFor(() => s.sessionState('c1').grants.length === 0, 'the grants to go');
    expect(s.auditLog(10).some((e) => e.detail === 'stopped by settings')).toBe(true);
    expect(textOf(await s.call(c, 'list_apps', {}))).toBe(COMPUTER_OFF);
  });

  it('asks for Screen Recording through the helper, and Accessibility too (Phase C: the helper’s, on the owner’s click)', async () => {
    const { s } = await make();
    await s.requestPermission('screenRecording');
    expect(h.requests('requestPermission').map((l) => l.p)).toEqual([{ kind: 'screenRecording' }]);
    await s.requestPermission('accessibility');
    expect(h.requests('requestPermission').map((l) => l.p)).toEqual([{ kind: 'screenRecording' }, { kind: 'accessibility' }]);
    await expect(s.requestPermission('camera' as never)).rejects.toThrow('Unknown permission');
    expect(h.requests('requestPermission')).toHaveLength(2);
  });
});
