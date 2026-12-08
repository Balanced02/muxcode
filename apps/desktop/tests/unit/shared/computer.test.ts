// @shared/computer (docs/ARCHITECTURE.md §5.21): levels, app identity, the never list as the owner set it on 2026-09-26, the default
// ceilings, the finance warning, key parsing and the system combos Claude never presses.
import { describe, expect, it } from 'vitest';
import {
  appKey, appPolicy, appSignerLabel, COMPUTER_LEVELS, COMPUTER_TOOL_LEVEL, computerActionLabel, computerMeta, computerNotice, computerPolicyDocument,
  computerTarget, computerToolName, isRefusedMenuTitle, MENU_QUICK_ACTIONS_TITLES, MENU_SERVICES_TITLES, menuPathLabel, menuTitleKey,
  namesPasswordManager, PASSWORD_MANAGER_NAMES, isFileManager,
  enclosingNeverReason, isComputerTool, levelAtLeast, neverReason, parseKeys, systemCombo, type KeyCombo, type NeverReason,
} from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { promptKind, requestTarget, requestVerb } from '@shared/permissionRequest';
import { toolErrorLine, toolMeta, toolTarget, toolVerb, type ToolItem } from '@shared/transcript/tools';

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
    expect(isComputerTool('mcp__claude-in-chrome__computer')).toBe(false);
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

  it('warns about the other file managers the same way (the final review’s re-check): they open what they show too', () => {
    for (const id of ['com.binarynights.ForkLift', 'com.binarynights.ForkLift-3', 'com.cocoatech.PathFinder', 'com.eltima.cmd1', 'com.eltima.cmd1.pro.mas',
      'com.jinghaoshe.qspace.pro', 'org.yanex.marta', 'info.filesmanager.Files']) {
      expect(isFileManager(id), id).toBe(true);
      expect(appPolicy(id, null, none), id).toEqual({ warning: 'files' });
    }
    expect(isFileManager('com.apple.Preview')).toBe(false);
    expect(isFileManager('com.eltima.elmedia-video-player')).toBe(false);
    expect(appPolicy('com.apple.Preview', null, none)).toEqual({});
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

describe('tool rows for clicks (Phase C): what was done, where, and a refusal in the owner’s words', () => {
  const C = 'mcp__muxcode-computer__';
  const row = (tool: string, input: Record<string, unknown>, text?: string, status: ToolItem['status'] = 'done'): ToolItem => ({
    kind: 'tool_use', id: 'i1', toolUseId: 't1', name: `${C}${tool}`, input, status, ts: 0, segmentIndex: 0,
    ...(text !== undefined ? { result: { text, isError: status === 'error' } } : {}),
  });
  const read = (item: ToolItem) => ({ target: toolTarget(item), meta: toolMeta(item).text, line: toolErrorLine(item) });

  it('done: the answer’s own first words, the pixel it acted at, and nothing under the row', () => {
    expect(read(row('click', { x: 686, y: 491 }, 'Clicked “Continue” in Preview. Take a screenshot to see the result.')))
      .toEqual({ target: 'Clicked “Continue” in Preview', meta: '(686, 491)', line: '' });
    expect(read(row('click', { x: 40, y: 12 }, 'Clicked in Preview. Take a screenshot to see the result.')))
      .toEqual({ target: 'Clicked in Preview', meta: '(40, 12)', line: '' });
    expect(read(row('click', { x: 5, y: 6, button: 'right', modifiers: ['cmd'] }, 'Right-clicked in Figma with cmd held. Take a screenshot to see the result.')))
      .toEqual({ target: 'Right-clicked in Figma with cmd held', meta: '(5, 6)', line: '' });
    expect(read(row('double_click', { x: 300, y: 200 }, 'Double-clicked in Finder. Take a screenshot to see the result.')))
      .toEqual({ target: 'Double-clicked in Finder', meta: '(300, 200)', line: '' });
    expect(read(row('drag', { from_x: 410, from_y: 220, to_x: 610, to_y: 220 }, 'Dragged in Finder from (410, 220) to (610, 220). Take a screenshot to see the result.')))
      .toEqual({ target: 'Dragged in Finder', meta: '(410, 220) → (610, 220)', line: '' });
    expect(read(row('scroll', { x: 686, y: 491, direction: 'down' }, 'Scrolled down 3 lines in Preview. Take a screenshot to see the result.')))
      .toEqual({ target: 'Scrolled in Preview', meta: 'down 3 lines', line: '' });
    expect(read(row('scroll', { x: 1, y: 1, direction: 'up', amount: 1 }, 'Scrolled up 1 line in Preview. Take a screenshot to see the result.')).meta).toBe('up 1 line');
  });

  it('running: what is being tried, no meta yet', () => {
    expect(read(row('click', { x: 686, y: 491 }, undefined, 'running'))).toEqual({ target: 'click (686, 491)', meta: undefined, line: '' });
    expect(toolTarget(row('click', { x: 1, y: 2, button: 'right' }, undefined, 'running'))).toBe('right-click (1, 2)');
    expect(toolTarget(row('double_click', { x: 1, y: 2 }, undefined, 'running'))).toBe('double-click (1, 2)');
    expect(toolTarget(row('drag', { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }, undefined, 'running'))).toBe('drag');
  });

  it('not done (a normal result): what was tried, "not done", and why in the owner’s words — never Claude’s', () => {
    const covered = row('click', { x: 686, y: 491 }, 'Not done: at that point Notes is on top of Preview. Pick a point you can see, or ask the user to bring Preview forward.');
    expect(read(covered)).toEqual({ target: 'click (686, 491)', meta: 'not done', line: 'Not done: Notes was on top of Preview' });
    const held = row('double_click', { x: 686, y: 491 }, 'Not done: the user was using the Mac, so the double-click waited, and the screen changed meanwhile. Here is a new screenshot; call the tool again if the target is still right.');
    expect(read(held)).toEqual({ target: 'double-click (686, 491)', meta: 'not done', line: 'Not done: you were using the Mac, and the screen changed while the double-click waited' });
    // An answer this build doesn't know yet still reads as not done, in its first sentence.
    expect(read(row('scroll', { x: 1, y: 1 }, 'Not done: something new happened. Take a new screenshot.'))).toEqual({ target: 'scroll (1, 1)', meta: 'not done', line: 'Not done: something new happened' });
  });

  it('errors and stops: a failed row with the plain reason', () => {
    const noAx = row('click', { x: 1, y: 1 }, "The helper doesn't have Accessibility permission, so it can only take screenshots. Ask the user to grant Accessibility to “MuxCode Computer Helper” (never to MuxCode itself): Settings › Computer control has a button for it.", 'error');
    expect(read(noAx)).toEqual({ target: 'click (1, 1)', meta: 'failed', line: 'Not done: clicking needs Accessibility for MuxCode Computer Helper' });
    const stoppedRow = row('drag', { from_x: 1, from_y: 1, to_x: 2, to_y: 2 }, "Stopped: the user stopped computer control (the Stop button). Don't use the computer again unless they ask.", 'error');
    expect(read(stoppedRow).line).toBe('Stopped by you (the Stop button)');
    expect(toolErrorLine(row('click', {}, "Stopped: the user stopped computer control (their phone). Don't use the computer again unless they ask.", 'error'))).toBe('Stopped by you (your phone)');
    // An error this build has no words for keeps its first line, as every other tool's does.
    expect(toolErrorLine(row('click', {}, 'Something else went wrong.\nmore', 'error'))).toBe('Something else went wrong.');
  });

  it('only the click tools get a meta; other computer rows and other tools are unchanged', () => {
    expect(computerMeta('screenshot', {}, 'Screenshot 1 of Preview on display 1 · 1 × 1 px.')).toBeUndefined();
    expect(computerMeta(`${C}click`, { x: 1, y: 2 })).toBeUndefined();
    expect(computerNotice('Clicked in Preview. Take a screenshot to see the result.')).toBeUndefined();
    expect(computerNotice('Allowed: Preview — click for this session.')).toBeUndefined();
    expect(toolErrorLine(row('screenshot', { app: 'Preview' }, 'Screenshot 1 of Preview on display 1 · 1 × 1 px.'))).toBe('');
    expect(toolErrorLine({ kind: 'tool_use', id: 'x', toolUseId: 'x', name: 'mcp__other__click', input: {}, status: 'done', ts: 0, segmentIndex: 0, result: { text: 'Not done: x.', isError: false } })).toBe('');
  });
});

describe('an app’s own menus (Phase C, the owner’s decision of 2026-09-28): the tool, its row, and what is never chosen', () => {
  const C = 'mcp__muxcode-computer__';
  const row = (input: Record<string, unknown>, text?: string, status: ToolItem['status'] = 'done'): ToolItem => ({
    kind: 'tool_use', id: 'i1', toolUseId: 't1', name: `${C}menu`, input, status, ts: 0, segmentIndex: 0,
    ...(text !== undefined ? { result: { text, isError: status === 'error' } } : {}),
  });
  const read = (item: ToolItem) => ({ target: toolTarget(item), meta: toolMeta(item).text, line: toolErrorLine(item) });

  it('is a clicking tool, a computer tool row, and an action line', () => {
    expect(COMPUTER_TOOL_LEVEL.menu).toBe('click');
    expect(computerToolName(`${C}menu`)).toBe('menu');
    expect(toolVerb(row({ app: 'Preview', action: 'list', path: [] }))).toBe('Computer');
    expect(computerActionLabel('menu', { action: 'choose', path: ['File', 'Export as PDF…'] }, undefined, 'Preview')).toBe('Choosing File › Export as PDF… in Preview');
    expect(computerActionLabel('menu', { action: 'list', path: ['File', 'Share'] }, undefined, 'Preview')).toBe('Reading the File › Share menu of Preview');
    expect(computerActionLabel('menu', { action: 'list', path: [], app: 'com.apple.Preview' })).toBe("Reading Preview's menus");
    expect(computerActionLabel('menu', { action: 'list' })).toBe('Reading the menus');
  });

  it('a choice says what was chosen, in the answer’s own words; a list says what and how many', () => {
    expect(read(row({ app: 'Preview', action: 'choose', path: ['file', 'export as pdf'] }, 'Chose File › Export as PDF… in Preview. Take a screenshot to see the result.')))
      .toEqual({ target: 'Chose File › Export as PDF… in Preview', meta: undefined, line: '' });
    expect(read(row({ app: 'Preview', action: 'choose', path: ['View', 'Open in New Tab'] }, "Chose View › Open in New Tab in Preview; it hasn't answered yet (it may be showing a dialog). Take a screenshot to see the result.")).target)
      .toBe('Chose View › Open in New Tab in Preview');
    expect(read(row({ app: 'com.apple.Preview', action: 'list', path: ['File'] }, 'The File menu of Preview: 4 items.\nOpen…\nExport as PDF…\nPrint… (disabled)\nShare ▸\nTo choose…')))
      .toEqual({ target: 'Preview · File menu', meta: '4 items', line: '' });
    expect(read(row({ app: 'Preview', action: 'list', path: [] }, 'The menus of Preview: 1 item.\nPreview\nList a menu…')))
      .toEqual({ target: 'Preview · menus', meta: '1 item', line: '' });
    expect(read(row({ app: 'Preview', action: 'choose', path: ['File', 'Export as PDF…'] }, undefined, 'running')))
      .toEqual({ target: 'Preview · File › Export as PDF…', meta: undefined, line: '' });
  });

  it('refusals and "not done" in the owner’s words, never Claude’s', () => {
    const cases: [string, string, ToolItem['status']][] = [
      ['Not done: the Apple menu is never available to Claude (it holds Shut Down, Restart, Log Out, Lock Screen, Force Quit and System Settings). Ask the user to do this part.',
        'Not done: the Apple menu is never available to Claude', 'error'],
      ["Not done: the Services menu and Quick Actions hand what is selected to other apps, so Claude never uses them. Use the app's own menu items, or ask the user to do this part.",
        'Not done: Services and Quick Actions are never available to Claude', 'error'],
      ['Not done: the File menu of Preview has no “Exportt”. Its items: Open…, Export as PDF….', 'Not done: the File menu of Preview has no “Exportt”', 'done'],
      ["Not done: Preview's menu bar has no “Filez”. Its menus: Preview, File.", "Not done: Preview's menu bar has no “Filez”", 'done'],
      ['Not done: “Print…” in the File menu of Preview is disabled (greyed out) right now.', 'Not done: “Print…” in the File menu of Preview was greyed out', 'done'],
      ['Not done: “Share” in the File menu of Preview only opens a submenu. Its items: Mail. Choose one with its whole path.', 'Not done: “Share” in the File menu of Preview only opens a submenu', 'done'],
      ['Not done: “Open…” in the File menu of Preview opens no submenu. Choose it with action "choose" and its whole path.', 'Not done: “Open…” in the File menu of Preview opens no submenu', 'done'],
      ["Not done: Preview didn't answer in time when MuxCode read its menus. Try again in a moment; if it keeps happening, take a screenshot to see what it is doing.", 'Not done: Preview didn’t answer in time', 'done'],
      ["Not done: MuxCode couldn't read Preview's menu bar (it may have quit). Call list_apps to see what is running.", 'Not done: MuxCode couldn’t read Preview’s menu bar', 'done'],
      ['Not done: the user was using the Mac, so the menu choice in Preview waited, and another app came to the front meanwhile. Call menu again if the choice is still right.',
        'Not done: you were using the Mac, and another app came to the front while the menu choice waited', 'done'],
    ];
    for (const [text, words, status] of cases) {
      const r = read(row({ app: 'Preview', action: 'choose', path: ['File', 'x'] }, text, status));
      expect(r.line, text).toBe(words);
      expect(r.meta).toBe(status === 'error' ? 'failed' : 'not done');
    }
    // A pointer click on the menu bar, and inside an open menu on an item nobody can read.
    expect(computerNotice(`Not done: that point is on the menu bar, which Claude never clicks. To use the app's own menus, call menu with the app: action "list" to see them, then "choose" with an item's whole path.`))
      .toBe('Not done: that point is on the menu bar');
    expect(computerNotice("Not done: MuxCode couldn't read the menu item at that point, so it didn't click it. Use the menu tool for the app's menu bar, or ask the user."))
      .toBe('Not done: MuxCode couldn’t read that menu item');
    // A window with no app is a notification now (the menu bar has its own answer); an older transcript's wording still reads.
    expect(computerNotice("Not done: at that point a notification or another system window is on top, which Claude can't click. Pick a point inside the app's window, or ask the user to do this part."))
      .toBe('Not done: a notification or a system window was on top');
    expect(computerNotice("Not done: at that point the menu bar or another system window is on top, which Claude can't click. Pick a point inside the app's window, or ask the user to do this part."))
      .toBe('Not done: the menu bar or a system window was on top');
  });

  it('Services and Quick Actions in every language AppKit and Finder ship; titles compare as the helper compares them', () => {
    expect(MENU_SERVICES_TITLES).toHaveLength(31);
    expect(MENU_QUICK_ACTIONS_TITLES).toHaveLength(35);
    for (const t of [...MENU_SERVICES_TITLES, ...MENU_QUICK_ACTIONS_TITLES]) expect(isRefusedMenuTitle(t), t).toBe(true);
    for (const t of ['services', ' Dienste ', 'SERVIZI', 'quick  actions', 'サービス']) expect(isRefusedMenuTitle(t), t).toBe(true);
    for (const t of ['Service', 'Services Settings…', 'Export as PDF…', 'Apple', '']) expect(isRefusedMenuTitle(t), t).toBe(false);
    expect(menuTitleKey('  Export  as PDF... ')).toBe('export as pdf…');
    expect(menuPathLabel(['File', ' Export  as PDF… '])).toBe('File › Export as PDF…');
  });

  it("names a password manager in whole words, as the helper's PageRules does (the review's finding 15)", () => {
    for (const t of PASSWORD_MANAGER_NAMES) expect(namesPasswordManager(t), t).toBe(true);
    for (const t of ['1Password – Password Manager', 'Bitwarden Password Manager', 'KeePassXC-Browser', 'Google Password Manager',
      'NordPass® Password Manager & Digital Vault', 'iCloud Passwords', 'BITWARDEN']) {
      expect(namesPasswordManager(t), t).toBe(true);
    }
    for (const t of ['Timekeeper', 'Passwords', 'Password', 'Manager', 'Proton Mail', 'Pass the salt', 'Bookmarks', '']) {
      expect(namesPasswordManager(t), t).toBe(false);
    }
  });
});
