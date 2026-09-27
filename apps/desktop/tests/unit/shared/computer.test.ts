// @shared/computer (docs/ARCHITECTURE.md §5.21): levels, app identity, the never list as the owner set it on 2026-09-26, the default
// ceilings, the finance warning, key parsing and the system combos Claude never presses.
import { describe, expect, it } from 'vitest';
import {
  appKey, appPolicy, appSignerLabel, COMPUTER_LEVELS, COMPUTER_TOOL_LEVEL, computerActionLabel, computerPolicyDocument, computerTarget, computerToolName,
  enclosingNeverReason, isComputerTool, levelAtLeast, neverReason, parseKeys, systemCombo, type KeyCombo, type NeverReason,
} from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { promptKind, requestTarget, requestVerb } from '@shared/permissionRequest';
import { toolMeta, toolTarget, toolVerb, type ToolItem } from '@shared/transcript/tools';

const none = new Set<string>();
const combo = (s: string): KeyCombo => {
  const c = parseKeys(s);
  if ('error' in c) throw new Error(c.error);
  return c;
};

describe('levels and tools', () => {
  it('orders see < click < type', () => {
    expect(COMPUTER_LEVELS).toEqual(['see', 'click', 'type']);
    expect(levelAtLeast('type', 'see')).toBe(true);
    expect(levelAtLeast('click', 'click')).toBe(true);
    expect(levelAtLeast('see', 'click')).toBe(false);
    expect(levelAtLeast(undefined, 'see')).toBe(false);
  });

  it('names the level each tool needs', () => {
    expect(COMPUTER_TOOL_LEVEL.screenshot).toBe('see');
    expect(COMPUTER_TOOL_LEVEL.click).toBe('click');
    expect(COMPUTER_TOOL_LEVEL.press_keys).toBe('type');
    expect(COMPUTER_TOOL_LEVEL.request_access).toBeNull();
    expect(isComputerTool('mcp__muxcode-computer__click')).toBe(true);
    expect(isComputerTool('mcp__muxcode-browser__click')).toBe(false);
  });

  it('keys an app by bundle id AND team, so an impostor with the same id is another app', () => {
    expect(appKey({ bundleId: 'com.example.notes', teamId: 'ABCDE12345' })).not.toBe(appKey({ bundleId: 'com.example.notes', teamId: 'ZZZZZ99999' }));
    expect(appKey({ bundleId: 'com.apple.Notes', teamId: null })).toBe('com.apple.Notes|apple');
  });

  it('keys an app with no team that is not Apple’s by its cdhash, never as Apple’s own (security review)', () => {
    const adhoc = { bundleId: 'com.apple.MobileSMS', teamId: null, platform: false, cdhash: 'AB'.repeat(20) };
    const messages = { bundleId: 'com.apple.MobileSMS', teamId: null, platform: true };
    expect(appKey(adhoc)).toBe(`com.apple.MobileSMS|unsigned:${'ab'.repeat(20)}`);
    expect(appKey(adhoc)).not.toBe(appKey(messages));
    expect(appKey({ ...adhoc, cdhash: 'cd'.repeat(20) })).not.toBe(appKey(adhoc));
    expect(appKey(messages)).toBe('com.apple.MobileSMS|apple');
    expect([appSignerLabel(messages), appSignerLabel(adhoc), appSignerLabel({ teamId: 'ABCDE12345', platform: false })])
      .toEqual(['Apple', 'not signed', 'team ABCDE12345']);
  });
});

describe('the never list (owner decision 2)', () => {
  const cases: [string, NeverReason][] = [
    ['app.muxcode', 'muxcode'],
    ['app.muxcode.helper', 'muxcode'],
    ['app.muxcode.computer', 'muxcode'],
    ['app.muxcode.computer.dev', 'muxcode'],
    ['com.anthropic.claudefordesktop', 'anthropic'],
    ['com.apple.Passwords', 'passwords'],
    ['com.apple.keychainaccess', 'passwords'],
    ['com.1password.1password', 'passwords'],
    ['com.bitwarden.desktop', 'passwords'],
    ['com.apple.SecurityAgent', 'security'],
    ['com.apple.loginwindow', 'security'],
    ['com.apple.UserNotificationCenter', 'security'],
    ['com.apple.systempreferences', 'systemSettings'],
    ['com.apple.installer', 'installer'],
    ['com.apple.AppStore', 'installer'],
    ['com.apple.ScriptEditor2', 'scripting'],
    ['com.apple.Automator', 'scripting'],
    ['com.latenightsw.ScriptDebugger8', 'scripting'],
    // System UI (the lead's addition for Phase B): no Dock click launches an app, and no system control is Claude's to use.
    ['com.apple.dock', 'systemUi'],
    ['com.apple.controlcenter', 'systemUi'],
    ['com.apple.notificationcenterui', 'systemUi'],
    ['com.apple.Spotlight', 'systemUi'],
    ['com.apple.screencaptureui', 'systemUi'],
    ['com.apple.screenshot.launcher', 'systemUi'],
    ['com.apple.systemuiserver', 'systemUi'],
    ['com.apple.WindowManager', 'systemUi'],
    // Found by the security review on macOS 27: the TCC prompt service, the agent that draws Gatekeeper's prompts, Passwords' menu
    // bar extra, iCloud Keychain's approval prompt, the network-password and location prompts, and the other installers. A bypass
    // session was auto-granted each of them, and the helper's sealed copy let them through too.
    ['com.apple.tcc.AuthorizationPromptService', 'security'],
    ['com.apple.coreservices.uiagent', 'security'],
    ['com.apple.security.Keychain-Circle-Notification', 'security'],
    ['com.apple.EscrowSecurityAlert', 'security'],
    ['com.apple.NetAuthAgent', 'security'],
    ['com.apple.CoreLocationAgent', 'security'],
    ['com.apple.Passwords.MenuBarExtra', 'passwords'],
    ['com.apple.IPAInstaller', 'installer'],
    ['com.apple.Installer-Progress', 'installer'],
    ['com.apple.PackageUIKit.Install-in-Progress', 'installer'],
    ['com.apple.dt.CommandLineTools.installondemand', 'installer'],
    ['com.apple.SoftwareUpdate', 'installer'],
    // The major password managers the first list missed (security review CC-SEC-1), by family.
    ['com.keepersecurity.passwordmanager', 'passwords'],
    ['com.markmcguill.strongbox.mac', 'passwords'],
    ['com.hicknhacksoftware.MacPass', 'passwords'],
    ['com.siber.RoboForm', 'passwords'],
    ['com.outercorner.Secrets', 'passwords'],
    ['com.keepassium.ios', 'passwords'],
    ['com.bitwarden.desktop.safari', 'passwords'],
    ['org.keepassxc.keepassxc-proxy', 'passwords'],
    ['in.sinew.Enpass-Desktop.App', 'passwords'],
    ['com.apple.keychainaccess.helper', 'passwords'],
  ];
  it.each(cases)('%s is never available (%s), case-insensitively', (id, reason) => {
    expect(appPolicy(id, null, none)).toEqual({ never: reason });
    expect(neverReason(id.toUpperCase())).toBe(reason);
  });

  it('does not match a look-alike prefix', () => {
    expect(neverReason('app.muxcodex.tool')).toBeUndefined();
    expect(neverReason('com.anthropicish.app')).toBeUndefined();
    expect(neverReason('com.apple.tccx')).toBeUndefined();
    expect(neverReason('com.apple.passwordsx')).toBeUndefined();
  });

  it('lets finance and trading apps through with a warning, never a refusal', () => {
    expect(appPolicy('net.metaquotes.wine.MetaTrader5', 'public.app-category.finance', none)).toEqual({ warning: 'finance' });
    expect(appPolicy('com.example.budget', 'PUBLIC.APP-CATEGORY.FINANCE', none)).toEqual({ warning: 'finance' });
    expect(neverReason('net.metaquotes.wine.MetaTrader5')).toBeUndefined();
  });

  it('adds the owner’s own entries, which nothing lifts', () => {
    expect(appPolicy('com.example.bank', null, new Set(['com.example.bank']))).toEqual({ never: 'owner' });
    // A built-in reason is named rather than "owner" when both apply.
    expect(appPolicy('com.apple.Passwords', null, new Set(['com.apple.passwords']))).toEqual({ never: 'passwords' });
  });

  it('never-lists an app inside a never-listed app\'s bundle with that app\'s reason, the owner\'s entries included (CC-SEC-1)', () => {
    // Passwords' menu bar extra lives in Passwords.app/Contents/Library/LoginItems; a password manager's helper need not share its prefix.
    expect(appPolicy('com.example.quickfill', null, none, ['com.apple.Passwords'])).toEqual({ never: 'passwords' });
    expect(appPolicy('com.example.quickfill', null, none, ['com.example.outer', 'com.1password.1password'])).toEqual({ never: 'passwords' });
    expect(appPolicy('org.example.vaultmini', null, new Set(['org.example.vault']), ['org.example.vault'])).toEqual({ never: 'owner' });
    expect(enclosingNeverReason(['ORG.EXAMPLE.VAULT'], new Set(['org.example.vault']))).toBe('owner');
    // Inside an ordinary app (Instruments in Xcode, a helper in Chrome), nothing changes; nor for an app of its own.
    expect(appPolicy('com.apple.dt.Instruments', null, none, ['com.apple.dt.Xcode'])).toEqual({});
    expect(appPolicy('com.example.quickfill', null, none, [])).toEqual({});
    expect(appPolicy('com.example.quickfill', null, none)).toEqual({});
    expect(enclosingNeverReason(undefined)).toBeUndefined();
  });

  it('leaves an ordinary app alone', () => {
    expect(appPolicy('com.apple.TextEdit', 'public.app-category.productivity', none)).toEqual({});
  });
});

describe('default ceilings (owner decision 1: a rule or bypass lifts them)', () => {
  it('holds browsers at see by default, Chrome channels included', () => {
    expect(appPolicy('com.apple.Safari', null, none).ceiling).toEqual({ level: 'see', category: 'browser' });
    expect(appPolicy('com.google.Chrome.canary', null, none).ceiling).toEqual({ level: 'see', category: 'browser' });
    expect(appPolicy('com.google.Chromecast', null, none).ceiling).toBeUndefined();
  });

  it('holds terminals and IDEs at click by default, with the shell warning', () => {
    expect(appPolicy('com.apple.Terminal', null, none)).toEqual({ ceiling: { level: 'click', category: 'terminal' }, warning: 'shell' });
    expect(appPolicy('com.microsoft.VSCode', null, none)).toEqual({ ceiling: { level: 'click', category: 'ide' }, warning: 'shell' });
    expect(appPolicy('com.jetbrains.intellij', null, none).ceiling).toEqual({ level: 'click', category: 'ide' });
  });

  it('warns about Finder and does not cap it', () => {
    expect(appPolicy('com.apple.finder', null, none)).toEqual({ warning: 'files' });
  });
});

describe('keys', () => {
  it('parses words joined by +, in a canonical modifier order', () => {
    expect(parseKeys('cmd+s')).toEqual({ key: 's', mods: ['cmd'] });
    expect(parseKeys('Shift+Tab')).toEqual({ key: 'tab', mods: ['shift'] });
    expect(parseKeys('cmd+ctrl+q')).toEqual({ key: 'q', mods: ['ctrl', 'cmd'] });
    expect(parseKeys('esc')).toEqual({ key: 'escape', mods: [] });
    expect(parseKeys('cmd++')).toEqual({ key: '+', mods: ['cmd'] });
    expect(parseKeys('fn')).toEqual({ key: 'fn', mods: [] });
  });

  it('refuses what it cannot read', () => {
    expect(parseKeys('')).toHaveProperty('error');
    expect(parseKeys('cmd+')).toHaveProperty('error');
    expect(parseKeys('hyper+s')).toHaveProperty('error');
    expect(parseKeys('cmd+cmd+s')).toHaveProperty('error');
    expect(parseKeys('cmd+banana')).toHaveProperty('error');
  });

  const refused = [
    'cmd+q', 'option+cmd+q', 'shift+cmd+q', 'option+shift+cmd+q', 'ctrl+cmd+q', 'option+cmd+escape', 'cmd+tab', 'shift+cmd+tab', 'cmd+`',
    'cmd+space', 'ctrl+space', 'ctrl+cmd+eject', 'ctrl+option+cmd+eject', 'shift+cmd+3', 'shift+cmd+4', 'shift+cmd+5', 'shift+cmd+6',
    'ctrl+up', 'ctrl+down', 'ctrl+left', 'ctrl+right', 'f3', 'f4', 'cmd+h', 'option+cmd+h', 'option+cmd+d', 'fn', 'fn+n', 'fn+c',
  ];
  it.each(refused)('%s is a system combo', (s) => {
    expect(systemCombo(combo(s))).toBeTruthy();
  });

  it('labels a refused combo with its glyphs and what it does', () => {
    expect(systemCombo(combo('cmd+q'))).toBe('⌘Q (quit)');
    expect(systemCombo(combo('option+cmd+esc'))).toBe('⌥⌘Esc (force quit)');
  });

  it.each(['cmd+s', 'cmd+c', 'cmd+v', 'cmd+w', 'escape', 'shift+tab', 'return', 'cmd+shift+z', 'ctrl+a', 'up'])('%s is allowed', (s) => {
    expect(systemCombo(combo(s))).toBeUndefined();
  });
});

describe('the helper’s copy of the policy', () => {
  it('carries the never list and the combos, and no ceilings (a ceiling is main’s default)', () => {
    const doc = computerPolicyDocument();
    expect(doc.version).toBe(1);
    expect(doc.never.exact['com.apple.passwords']).toBe('passwords');
    expect(doc.never.prefix).toContainEqual(['app.muxcode.', 'muxcode']);
    expect(doc.systemCombos).toContainEqual({ mods: ['cmd'], key: 'q', what: 'quit' });
    expect(JSON.stringify(doc)).not.toMatch(/finance|ceiling|browser/i);
  });
});

describe('tool rows, the card and the action line (Phase B)', () => {
  const item = (name: string, input: Record<string, unknown>, text?: string, images = 0): ToolItem => ({
    kind: 'tool_use', id: 'i1', toolUseId: 't1', name, input, status: 'done', ts: 0, segmentIndex: 0,
    ...(text !== undefined ? { result: { text, isError: false, ...(images ? { images: Array.from({ length: images }, () => ({ src: 'x', mediaType: 'image/png' })) } : {}) } } : {}),
  });

  it('names MuxCode\'s computer tools "Computer" and says what each did, never what was typed', () => {
    expect(computerToolName('mcp__muxcode-computer__screenshot')).toBe('screenshot');
    expect(computerToolName('mcp__muxcode-computer__format_disk')).toBeUndefined();
    expect(toolVerb(item('mcp__muxcode-computer__screenshot', {}))).toBe('Computer');
    expect(toolVerb(item('mcp__muxcode-computer__format_disk', {}))).toBe('muxcode-computer');
    expect(toolTarget(item('mcp__muxcode-computer__screenshot', { app: 'com.apple.Preview' }))).toBe('Preview · screenshot');
    expect(toolTarget(item('mcp__muxcode-computer__screenshot', {}, 'Screenshot 2 of Preview, Notes on display 1 · 10 × 10 px.'))).toBe('Preview, Notes · screenshot');
    expect(toolTarget(item('mcp__muxcode-computer__request_access', { app: 'Figma', level: 'see' }))).toBe('access Figma · see');
    expect(toolTarget(item('mcp__muxcode-computer__list_apps', {}))).toBe('apps');
    expect(toolTarget(item('mcp__muxcode-computer__wait', { seconds: 2 }))).toBe('2 s');
    expect(computerTarget('type_text', { text: 'hunter2hunter2' })).toBe('type 14 characters');
    expect(toolMeta(item('mcp__muxcode-computer__screenshot', {}, 'Screenshot 1', 1))).toEqual({ text: 'screenshot' });
    expect(computerActionLabel('screenshot', { app: 'com.apple.Preview' })).toBe('Taking a screenshot of Preview');
    expect(computerActionLabel('request_access', { app: 'Figma' })).toBe('Asking to use Figma');
    expect(computerActionLabel('click', {}, 'Continue', 'Figma')).toBe('Clicking “Continue” in Figma');
  });

  it('a computer card is its own kind of prompt, named by its app and level', () => {
    const r: PermissionRequest = {
      requestId: 'computer-1', toolName: 'mcp__muxcode-computer__request_access', toolUseId: 't1', input: {},
      computer: { app: { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview' }, asked: 'see', options: ['see'], reason: 'r', warnings: [] },
    };
    expect(promptKind(r)).toBe('computer');
    expect(requestVerb(r)).toBe('Computer');
    expect(requestTarget(r)).toBe('Preview · see');
    expect(promptKind({ ...r, computer: undefined })).toBe('tool');
  });
});
