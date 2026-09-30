// Computer control's shared vocabulary (docs/ARCHITECTURE.md §5.21): the three levels, the tool names, how an app is identified, the
// apps Claude may never touch, the default ceilings, key combos, and the state main reports. Pure TS: main, the renderer and the phone
// all read it, and `apps/desktop/scripts/gen-computer-policy.ts` writes the never list and the system combos into the helper app's
// sealed `computer-policy.json`, so the helper's second line refuses exactly what main's guard does.
//
// The owner's decisions of 2026-09-26 are applied here (they override the plan): finance and trading apps are NOT never-listed, they
// carry a warning instead; and a ceiling is a DEFAULT — what a card offers and what a session without a standing rule or bypass mode
// gets — not a hard rail. Nothing on the never list can be lifted by anything.

export const COMPUTER_MCP_SERVER = 'muxcode-computer';
export const COMPUTER_TOOL_PREFIX = 'mcp__muxcode-computer__';

/** Whether a tool name is under MuxCode's computer prefix. A NAME, not a proof of origin (§5.19): main also checks its own tool list. */
export function isComputerTool(name: string): boolean {
  return name.startsWith(COMPUTER_TOOL_PREFIX);
}

/** See < click < type. The UI calls them "View only", "Click" and "Full control" ("Type & keys"). */
export type ComputerLevel = 'see' | 'click' | 'type';
export const COMPUTER_LEVELS: readonly ComputerLevel[] = ['see', 'click', 'type'];

/** Whether `have` covers `need`; nothing covers anything. */
export function levelAtLeast(have: ComputerLevel | undefined, need: ComputerLevel): boolean {
  return have !== undefined && COMPUTER_LEVELS.indexOf(have) >= COMPUTER_LEVELS.indexOf(need);
}

export type ComputerToolName = 'list_apps' | 'list_windows' | 'request_access' | 'screenshot' | 'open_app' | 'wait'
  | 'click' | 'double_click' | 'drag' | 'scroll' | 'menu' | 'type_text' | 'press_keys';

/** The level each tool needs of the app it acts on; null when it acts on no app. `menu` (the app's own menus) is clicking. */
export const COMPUTER_TOOL_LEVEL: Readonly<Record<ComputerToolName, ComputerLevel | null>> = {
  list_apps: null, list_windows: 'see', request_access: null, screenshot: 'see', open_app: 'see', wait: null,
  click: 'click', double_click: 'click', drag: 'click', scroll: 'click', menu: 'click', type_text: 'type', press_keys: 'type',
};

// ---------------------------------------------------------------------------------------------- an app's own menus (Phase C)

/**
 * What is never chosen in an app's menus (the owner's decision of 2026-09-28), besides the Apple menu (the menu bar's first menu, which
 * only the helper can place; main refuses one called "Apple" too): the Services submenu and what is in it — a service hands the
 * selection to another app (Script Editor's "Get Result of AppleScript" runs it) — in every language AppKit ships (its Services.loctable
 * on macOS 27.0: 44 locales, these 31 strings; the helper adds whatever the running macOS holds besides), and Finder's Quick Actions
 * (services made from Automator workflows and shortcuts), in every language FinderKit ships (35 strings). The helper's HelperCore
 * MenuRules holds the same two lists; its MenuRulesTests pins them to these.
 */
export const MENU_SERVICES_TITLES: readonly string[] = [
  'Services', 'Dienste', 'Dịch vụ', 'Layanan', 'Palvelut', 'Perkhidmatan', 'Serveis', 'Servicii', 'Servicios', 'Servisler', 'Servizi',
  'Serviços', 'Služby', 'Storitve', 'Szolgáltatások', 'Tjenester', 'Tjänster', 'Usluge', 'Usługi', 'Voorzieningen', 'Υπηρεσίες',
  'Служби', 'Службы', 'שירותים', 'خدمات', 'सेवाएँ', 'บริการ', 'サービス', '服务', '服務', '서비스',
];
export const MENU_QUICK_ACTIONS_TITLES: readonly string[] = [
  'Quick Actions', 'Acciones rápidas', 'Accions ràpides', 'Actions rapides', 'Acțiuni rapide', 'Azioni rapide', 'Ações Rápidas',
  'Ações rápidas', 'Brzi postupci', 'Gyorsműveletek', 'Hitra dejanja', 'Hurtige kommandoer', 'Hurtighandlinger', 'Hızlı Eylemler',
  'Menú de acciones rápidas', 'Pikatoiminnot', 'Rychlé akce', 'Rýchle akcie', 'Schnellaktionen', 'Snabbåtgärder', 'Snelle taken',
  'Szybkie czynności', 'Tindakan Cepat', 'Tác vụ nhanh', 'Γρήγορες ενέργειες', 'Быстрые действия', 'Швидкі дії', 'פעולות מהירות',
  'الإجراءات السريعة', 'त्वरित क्रिया मेन्यू', 'การทำงานด่วน', 'クイックアクション', '快速動作', '快速操作', '빠른 동작',
];
/** How menu titles compare (the helper's MenuRules.key): whitespace folded, lowercased, "..." read as "…". */
export function menuTitleKey(title: string): string {
  return title.split(/\s+/u).filter(Boolean).join(' ').replace(/\.\.\./g, '…').toLowerCase();
}
const REFUSED_MENU_KEYS: ReadonlySet<string> = new Set([...MENU_SERVICES_TITLES, ...MENU_QUICK_ACTIONS_TITLES].map(menuTitleKey));
/** Whether a menu title is the Services submenu or Quick Actions, in any language: never chosen, never listed. */
export function isRefusedMenuTitle(title: string): boolean {
  return REFUSED_MENU_KEYS.has(menuTitleKey(title));
}
/**
 * Names of password managers (the review's finding 15): an item of an app's menus named after one — a browser's "Google Password
 * Manager", an extension's own submenu in a browser's context menu — is never chosen, listed or clicked, and in a browser neither is its
 * toolbar button (the helper reads it). Whole words, any case: "Timekeeper" names none. The helper's HelperCore PageRules holds the same
 * list; its PageRulesTests pins it to this one.
 */
export const PASSWORD_MANAGER_NAMES: readonly string[] = [
  'password manager', 'passwords manager', '1password', 'bitwarden', 'lastpass', 'dashlane', 'nordpass', 'proton pass', 'roboform',
  'enpass', 'keepassxc', 'keepass', 'strongbox', 'passbolt', 'psono', 'icloud passwords', 'zoho vault', 'sticky password', 'true key',
];
const nameWords = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const PASSWORD_MANAGER_WORDS: readonly (readonly string[])[] = PASSWORD_MANAGER_NAMES.map(nameWords);
/** Whether a title names a password manager (as HelperCore PageRules.namesPasswordManager). */
export function namesPasswordManager(title: string): boolean {
  const have = nameWords(title);
  return PASSWORD_MANAGER_WORDS.some((want) => want.length > 0 && have.some((_, i) => want.every((w, j) => have[i + j] === w)));
}
/** A menu path as the rows and the answers write it: "File › Export as PDF…". */
export const menuPathLabel = (path: readonly string[]): string => path.map((t) => t.split(/\s+/u).filter(Boolean).join(' ')).join(' › ');

/**
 * An app is its bundle id AND its signer: Apple (a platform app, `teamId: null`), a team (verified against an Apple-issued certificate
 * by the helper), or neither — ad hoc, self-signed or unsigned code, named by its code directory hash (`cdhash`), which is all that
 * tells one such app from another. Never matched by name alone: a grant for (id, team A) does not cover (id, team B), an ad-hoc copy
 * never shares Apple's key, and the helper checks the signer of every process it lists or captures, so an impostor re-using a bundle
 * id gets nothing of the real app (the security review of Phase B).
 */
export interface AppRef {
  bundleId: string; teamId: string | null; name: string; platform?: boolean; signed?: boolean;
  /** Only for an app that is neither Apple's nor a team's: its code directory hash (40 hex). */
  cdhash?: string;
}
/** The signer part of an app's key: 'apple', the team id, or `unsigned:<cdhash>`. A ref that says nothing of `platform` and has no
 *  team (a rule written before the review) reads as Apple's. */
export function appSigner(a: Pick<AppRef, 'teamId' | 'platform' | 'cdhash'>): string {
  if (a.teamId) return a.teamId;
  if (a.platform === false) return `unsigned:${(a.cdhash ?? '').toLowerCase()}`;
  return 'apple';
}
export const appKey = (a: Pick<AppRef, 'bundleId' | 'teamId' | 'platform' | 'cdhash'>): string => `${a.bundleId}|${appSigner(a)}`;
/** Who signed an app, in the card's and the tools' words: "Apple", "team ABCDE12345", "not signed". */
export function appSignerLabel(a: Pick<AppRef, 'teamId' | 'platform'>): string {
  if (a.teamId) return `team ${a.teamId}`;
  return a.platform === false ? 'not signed' : 'Apple';
}

// ---------------------------------------------------------------------------------------------- the never list

/**
 * Why an app is never available. The owner's list (2026-09-26): MuxCode itself and its helper, Claude.app (all of Anthropic's apps),
 * password managers and Keychain Access, security / Touch ID / authorisation prompts and the login window, System Settings,
 * installers, script editors, and whatever the owner adds; and the lead's addition for Phase B, system UI: the Dock (so no Dock click
 * launches an app), Control Center, Notification Center, Spotlight, the screenshot and screen-recording UI, menu bar extras and Stage
 * Manager. An app inside one of these apps' bundles carries its reason (`enclosingNeverReason`). Typing into password fields, secure
 * input and system key combos are rails on the ACTION, not apps: see `systemCombo` below, and §5.21.
 */
export type NeverReason = 'muxcode' | 'anthropic' | 'passwords' | 'security' | 'systemSettings' | 'systemUi' | 'installer' | 'scripting' | 'owner';

/** Exact bundle ids (matched case-insensitively). */
export const NEVER_EXACT: Readonly<Record<string, NeverReason>> = {
  'app.muxcode': 'muxcode',
  'com.apple.passwords': 'passwords',
  'com.apple.keychainaccess': 'passwords',
  'com.bitwarden.desktop': 'passwords',
  'in.sinew.enpass-desktop': 'passwords',
  'org.keepassxc.keepassxc': 'passwords',
  'com.apple.securityagent': 'security',
  'com.apple.coreautha': 'security',
  'com.apple.localauthentication.uiagent': 'security',
  'com.apple.loginwindow': 'security',
  'com.apple.usernotificationcenter': 'security',   // hosts the TCC prompts ("…would like to record this screen")
  'com.apple.coreservices.uiagent': 'security',     // draws Gatekeeper's prompts ("…downloaded from the Internet. Open?")
  'com.apple.escrowsecurityalert': 'security',
  'com.apple.netauthagent': 'security',             // asks for a server's name and password
  'com.apple.corelocationagent': 'security',        // the Location Services prompt
  'com.apple.systempreferences': 'systemSettings',
  'com.apple.dock': 'systemUi',                      // a Dock click launches or switches apps
  'com.apple.controlcenter': 'systemUi',
  'com.apple.notificationcenterui': 'systemUi',
  'com.apple.spotlight': 'systemUi',
  'com.apple.screencaptureui': 'systemUi',           // the screenshot and screen-recording UI (⇧⌘5)
  'com.apple.screenshot.launcher': 'systemUi',       // Screenshot.app
  'com.apple.systemuiserver': 'systemUi',            // menu bar extras
  'com.apple.windowmanager': 'systemUi',             // Stage Manager
  'com.apple.installer': 'installer',
  'com.apple.appstore': 'installer',
  'com.apple.ipainstaller': 'installer',            // iOS App Installer
  'com.apple.installer-progress': 'installer',
  'com.apple.packageuikit.install-in-progress': 'installer',
  'com.apple.dt.commandlinetools.installondemand': 'installer',
  'com.apple.softwareupdate': 'installer',
  'com.apple.scripteditor2': 'scripting',
  'com.apple.automator': 'scripting',
  'com.apple.shortcuts': 'scripting',
};

/**
 * Raw prefixes (matched case-insensitively): `app.muxcode.` covers MuxCode's Electron helpers, the computer helper, its dev build and
 * peercheck. The prompt hosts found on macOS 27 (the security review) are listed by family, so a sibling Apple adds is caught too; main
 * also refuses any app with no Dock presence (guard.ts), which is where most prompt hosts live.
 */
export const NEVER_PREFIX: readonly (readonly [string, NeverReason])[] = [
  ['app.muxcode.', 'muxcode'],
  ['com.anthropic.', 'anthropic'],
  ['com.apple.passwords.', 'passwords'],            // Passwords' menu bar extra (com.apple.Passwords.MenuBarExtra) and whatever joins it
  ['com.apple.tcc.', 'security'],                   // macOS 27's AuthorizationPromptService: the privacy (TCC) prompts
  ['com.apple.security.', 'security'],              // iCloud Keychain's approval prompt (com.apple.security.Keychain-Circle-Notification)
  ['com.apple.keychainaccess.', 'passwords'],       // whatever joins Keychain Access
  ['com.1password.', 'passwords'],
  ['com.agilebits.', 'passwords'],
  ['com.lastpass.', 'passwords'],
  ['com.dashlane.', 'passwords'],
  ['com.nordsec.nordpass', 'passwords'],
  ['me.proton.pass', 'passwords'],
  ['com.bitwarden.', 'passwords'],                  // the desktop app and its Safari extension
  ['org.keepassxc.', 'passwords'],
  ['in.sinew.enpass', 'passwords'],                 // Enpass, direct and App Store builds
  ['com.keepersecurity.', 'passwords'],             // Keeper
  ['com.markmcguill.strongbox', 'passwords'],       // Strongbox
  ['com.hicknhacksoftware.macpass', 'passwords'],   // MacPass
  ['com.siber.roboform', 'passwords'],              // RoboForm
  ['com.outercorner.secrets', 'passwords'],         // Secrets
  ['com.keepassium.', 'passwords'],                 // KeePassium
  ['com.latenightsw.scriptdebugger', 'scripting'],
];

// ---------------------------------------------------------------------------------------------- default ceilings and warnings

/** The LSApplicationCategoryType of finance and trading apps: a warning, never a refusal (owner decision 2). */
export const FINANCE_CATEGORY = 'public.app-category.finance';

/** Browsers: a card offers `see` by default (web pages go through the agent browser). */
export const BROWSERS: readonly string[] = [
  'com.apple.safari', 'com.google.chrome', 'org.mozilla.firefox', 'company.thebrowser.browser', 'com.brave.browser',
  'com.microsoft.edgemac', 'com.operasoftware.opera', 'com.vivaldi.vivaldi', 'com.kagi.kagimacos', 'org.chromium.chromium',
  'com.duckduckgo.macos.browser', 'app.zen-browser.zen',
];
/** Chrome's channels (`com.google.Chrome.canary`, `.beta`, `.dev`). */
export const BROWSER_PREFIXES: readonly string[] = ['com.google.chrome.'];
/** Terminals: a card offers up to `click` by default. */
export const TERMINALS: readonly string[] = [
  'com.apple.terminal', 'com.googlecode.iterm2', 'com.mitchellh.ghostty', 'dev.warp.warp-stable', 'org.alacritty',
  'net.kovidgoyal.kitty', 'com.github.wez.wezterm', 'co.zeit.hyper', 'org.tabby',
];
/** IDEs: a card offers up to `click` by default. */
export const IDES: readonly string[] = [
  'com.apple.dt.xcode', 'com.microsoft.vscode', 'com.todesktop.230313mzl4w4u92', 'com.exafunction.windsurf', 'dev.zed.zed',
  'com.sublimetext.4', 'com.panic.nova', 'com.google.android.studio',
];
export const IDE_PREFIXES: readonly string[] = ['com.jetbrains.'];
/**
 * File managers: Finder and the others, whose double-click or drop opens what they show through Launch Services — an app, a script
 * Terminal runs, an installer. Allowed, with "Can read, write or open any file, apps included"; a double-click or a drop that would open
 * an app or run a program is refused by the helper, which reads the item there (HelperCore FinderRules holds the same lists: the review's
 * finding 14, and the final review's re-check for the others). No comments with quotes inside these lists: the helper's tests read them.
 */
export const FILE_MANAGERS: readonly string[] = ['com.apple.finder', 'org.yanex.marta'];
/** ForkLift (every version), Path Finder, Commander One (free and PRO), QSpace (and Pro), Nimble Commander (and Pro), by prefix. */
export const FILE_MANAGER_PREFIXES: readonly string[] = [
  'com.binarynights.', 'com.cocoatech.pathfinder', 'com.eltima.cmd1', 'com.jinghaoshe.qspace', 'info.filesmanager.',
];

/** Whether the app is a file manager (FILE_MANAGERS, FILE_MANAGER_PREFIXES; case-insensitive). */
export function isFileManager(bundleId: string): boolean {
  const id = bundleId.toLowerCase();
  return FILE_MANAGERS.includes(id) || FILE_MANAGER_PREFIXES.some((p) => id.startsWith(p));
}

/**
 * The most a card offers for this kind of app by default, and the most a session gets without a standing rule or bypass mode. A rule
 * or bypass lifts it (owner decision 1); nothing lifts the never list.
 */
export interface AppCeiling { level: ComputerLevel; category: 'browser' | 'terminal' | 'ide' }
/** What the card and Settings warn about: any file (Finder and the other file managers), a shell (terminals and IDEs), money (finance and trading apps). */
export type AppWarning = 'files' | 'shell' | 'finance';
export interface AppPolicy { never?: NeverReason; ceiling?: AppCeiling; warning?: AppWarning }

const lower = (s: string) => s.toLowerCase();

/** The never reason for a bundle id, or undefined. The owner's additions are just more of the list: a built-in reason is named first. */
export function neverReason(bundleId: string, ownerNever: ReadonlySet<string> = new Set()): NeverReason | undefined {
  const id = lower(bundleId);
  const exact = NEVER_EXACT[id];
  if (exact) return exact;
  for (const [prefix, reason] of NEVER_PREFIX) if (id.startsWith(prefix)) return reason;
  for (const owned of ownerNever) if (lower(owned) === id) return 'owner';
  return undefined;
}

/**
 * The apps an app's bundle sits inside, outermost first, by bundle id as the helper read them (`apps`, `resolveApp` `enclosing`): empty
 * for an app of its own. An app INSIDE a never-listed app's bundle — a login item, a menu bar extra, a helper in `Contents/Library/…`
 * or `Contents/Helpers` — is never-listed with that app's reason, whatever its own bundle id says: Passwords' menu bar extra, a password
 * manager's autofill helper, an app the owner blocked (security review CC-SEC-1). The helper leaves out a nested app whose surrounding
 * app it cannot identify, so every entry is a bundle id; it applies the same rule to every process it lists or captures.
 */
export function enclosingNeverReason(enclosing: readonly string[] | undefined, ownerNever: ReadonlySet<string> = new Set()): NeverReason | undefined {
  for (const id of enclosing ?? []) {
    const reason = neverReason(id, ownerNever);
    if (reason) return reason;
  }
  return undefined;
}

/**
 * What MuxCode allows for an app: never, a default ceiling, a warning, or nothing (full control can be asked for). `enclosing` is the
 * apps its bundle sits inside (enclosingNeverReason): an app inside a never-listed one is never-listed too.
 */
export function appPolicy(bundleId: string, category: string | null, ownerNever: ReadonlySet<string>, enclosing?: readonly string[]): AppPolicy {
  const never = neverReason(bundleId, ownerNever) ?? enclosingNeverReason(enclosing, ownerNever);
  if (never) return { never };
  const id = lower(bundleId);
  const policy: AppPolicy = {};
  if (BROWSERS.includes(id) || BROWSER_PREFIXES.some((p) => id.startsWith(p))) policy.ceiling = { level: 'see', category: 'browser' };
  else if (TERMINALS.includes(id)) policy.ceiling = { level: 'click', category: 'terminal' };
  else if (IDES.includes(id) || IDE_PREFIXES.some((p) => id.startsWith(p))) policy.ceiling = { level: 'click', category: 'ide' };
  if (category !== null && lower(category) === FINANCE_CATEGORY) policy.warning = 'finance';
  else if (policy.ceiling?.category === 'terminal' || policy.ceiling?.category === 'ide') policy.warning = 'shell';
  else if (isFileManager(id)) policy.warning = 'files';
  return policy;
}

// ---------------------------------------------------------------------------------------------- keys

export type KeyMod = 'cmd' | 'shift' | 'option' | 'ctrl' | 'fn';
export interface KeyCombo { key: string; mods: KeyMod[] }

const MOD_ORDER: readonly KeyMod[] = ['ctrl', 'option', 'shift', 'cmd', 'fn'];
const MOD_ALIASES: Readonly<Record<string, KeyMod>> = {
  cmd: 'cmd', command: 'cmd', '⌘': 'cmd', meta: 'cmd', super: 'cmd',
  shift: 'shift', '⇧': 'shift',
  option: 'option', opt: 'option', alt: 'option', '⌥': 'option',
  ctrl: 'ctrl', control: 'ctrl', '⌃': 'ctrl',
  fn: 'fn', globe: 'fn',
};
const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: 'escape', enter: 'return', backspace: 'delete', del: 'delete', 'forward-delete': 'forwarddelete',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', pgup: 'pageup', pgdn: 'pagedown', ' ': 'space',
  backtick: '`', grave: '`', '⏏': 'eject',
};
const NAMED_KEYS = new Set([
  'escape', 'return', 'tab', 'space', 'delete', 'forwarddelete', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'eject', 'help', 'capslock',
  ...Array.from({ length: 20 }, (_, i) => `f${i + 1}`),
]);
const PUNCTUATION = new Set(['`', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/']);

/** "cmd+s", "escape", "shift+tab", "⌃⌘Q" is not accepted: modifiers are written as words joined with "+". */
export function parseKeys(s: string): KeyCombo | { error: string } {
  const text = s.trim();
  if (text === '') return { error: 'No key given.' };
  // "cmd++" means cmd and the plus key: split on "+" but keep a trailing lone "+" as the key.
  const parts = text.endsWith('++') ? [...text.slice(0, -2).split('+'), '+'] : text.split('+');
  const mods = new Set<KeyMod>();
  let key: string | undefined;
  for (const [i, raw] of parts.entries()) {
    const part = raw.trim().toLowerCase();
    if (part === '') return { error: `"${s}" has an empty part.` };
    const mod = MOD_ALIASES[part];
    const last = i === parts.length - 1;
    if (mod && !last) {
      if (mods.has(mod)) return { error: `"${s}" names ${mod} twice.` };
      mods.add(mod);
      continue;
    }
    if (!last) return { error: `"${raw.trim()}" is not a modifier (cmd, shift, option, ctrl, fn).` };
    // The last part is the key; a bare modifier ("fn", "shift") is a key press of that modifier alone.
    const named = KEY_ALIASES[part] ?? part;
    if (mod) key = mod;
    else if (/^[a-z0-9]$/.test(named) || NAMED_KEYS.has(named) || PUNCTUATION.has(named) || named === '+') key = named;
    else return { error: `"${raw.trim()}" is not a key MuxCode knows.` };
  }
  if (key === undefined) return { error: `"${s}" has no key.` };
  return { key, mods: MOD_ORDER.filter((m) => mods.has(m)) };
}

const GLYPH: Readonly<Record<KeyMod, string>> = { ctrl: '⌃', option: '⌥', shift: '⇧', cmd: '⌘', fn: 'fn ' };
const KEY_GLYPH: Readonly<Record<string, string>> = {
  escape: 'Esc', tab: 'Tab', space: 'Space', up: '↑', down: '↓', left: '←', right: '→', eject: '⏏', '`': '`',
};
/** "⌥⌘Esc", "⇧⌘4", "fn N". */
export function comboLabel(c: KeyCombo): string {
  const key = KEY_GLYPH[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1));
  return `${c.mods.map((m) => GLYPH[m]).join('')}${key}`;
}

/** [mods, key, what it does]. Matched on the exact modifier set, except where noted. */
export const SYSTEM_COMBOS: readonly (readonly [readonly KeyMod[], string, string])[] = [
  [['cmd'], 'q', 'quit'],
  [['option', 'cmd'], 'q', 'quit'],
  [['shift', 'cmd'], 'q', 'log out'],
  [['option', 'shift', 'cmd'], 'q', 'log out'],
  [['ctrl', 'cmd'], 'q', 'lock'],
  [['option', 'cmd'], 'escape', 'force quit'],
  [['option', 'shift', 'cmd'], 'escape', 'force quit'],
  [['cmd'], 'tab', 'switch app'],
  [['shift', 'cmd'], 'tab', 'switch app'],
  [['cmd'], '`', 'switch window'],
  [['shift', 'cmd'], '`', 'switch window'],
  [['cmd'], 'space', 'Spotlight'],
  [['option', 'cmd'], 'space', 'Spotlight'],
  [['ctrl'], 'space', 'input source'],
  [['ctrl', 'option'], 'space', 'input source'],
  [['ctrl', 'cmd'], 'eject', 'restart'],
  [['ctrl', 'option', 'cmd'], 'eject', 'shut down'],
  [['shift', 'cmd'], '3', 'screenshot'],
  [['shift', 'cmd'], '4', 'screenshot'],
  [['shift', 'cmd'], '5', 'screenshot'],
  [['shift', 'cmd'], '6', 'screenshot'],
  [['ctrl', 'shift', 'cmd'], '3', 'screenshot'],
  [['ctrl', 'shift', 'cmd'], '4', 'screenshot'],
  [['ctrl'], 'up', 'Mission Control'],
  [['ctrl'], 'down', 'Mission Control'],
  [['ctrl'], 'left', 'switch Space'],
  [['ctrl'], 'right', 'switch Space'],
  [[], 'f3', 'Mission Control'],
  [[], 'f4', 'Spotlight or Launchpad'],
  [['cmd'], 'h', 'hide'],
  [['option', 'cmd'], 'h', 'hide others'],
  [['option', 'cmd'], 'd', 'Dock'],
  [[], 'fn', 'Siri, dictation or input source'],
  [['fn'], 'a', 'Dock'],
  [['fn'], 'c', 'Control Center'],
  [['fn'], 'h', 'show desktop'],
  [['fn'], 'm', 'menu bar'],
  [['fn'], 'n', 'Notification Center'],
  [['fn'], 'q', 'Quick Note'],
];

/** "⌘Q (quit)" when the combo is a system shortcut Claude never presses; undefined otherwise. */
export function systemCombo(c: KeyCombo): string | undefined {
  const mods = MOD_ORDER.filter((m) => c.mods.includes(m));
  for (const [want, key, what] of SYSTEM_COMBOS) {
    if (key !== c.key) continue;
    const wanted = MOD_ORDER.filter((m) => want.includes(m));
    if (wanted.length === mods.length && wanted.every((m, i) => mods[i] === m)) return `${comboLabel({ key, mods })} (${what})`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------- grants, requests, state

export const COMPUTER_GRANT_SUGGESTION = 'muxcodeComputerGrant';
export interface ComputerGrantSuggestion {
  type: 'muxcodeComputerGrant'; bundleId: string; teamId: string | null; level: ComputerLevel; destination: 'session';
}
export interface ComputerAccessRequest {
  app: AppRef; asked: ComputerLevel; options: ComputerLevel[]; ceiling?: AppCeiling;
  reason: string; warnings: string[]; unsigned?: boolean;
}
export interface ComputerGrant { app: AppRef; level: ComputerLevel; by: 'owner' | 'phone' | 'rule' | 'bypass'; at: number }
export type ComputerPhase = 'idle' | 'viewing' | 'controlling' | 'paused';
export interface ComputerSessionState {
  connected: boolean; grants: ComputerGrant[]; phase: ComputerPhase; holdsLock: boolean;
  action?: string; actions: number; since?: number; refused?: { app: AppRef; reason: NeverReason | 'ceiling' }[];
}
export type ComputerRule = { app: AppRef; mode: 'allow'; level: ComputerLevel } | { app: AppRef; mode: 'never' };
export type TccState = 'granted' | 'denied' | 'unknown';
export type FuseState = 'open' | 'closed' | 'unknown';
export type HelperPhase = 'off' | 'starting' | 'ready' | 'error';
/**
 * The installed release helper against this MuxCode's payload (ARCHITECTURE §5.21): `missing`; `current`; `stale` (another version:
 * main replaces it when it next starts the helper); `foreign` (something not signed by MuxCode's developer is at its path: main never
 * replaces, opens or removes it); `blocked` (a symbolic link at its path or ~/Applications, a ~/Applications other users can change or
 * on another volume than the home folder, or a build that can't verify signatures).
 */
export type HelperInstallState = 'missing' | 'current' | 'stale' | 'foreign' | 'blocked';
/**
 * Whether a session can click right now (Phase C), or what stands in the way: `accessibility` — the helper doesn't hold Accessibility
 * (or macOS doesn't let it post events): the owner grants it to "MuxCode Computer Helper", never to MuxCode, with `requestPermission
 * ('accessibility')`; `helper` — the running helper is older than this MuxCode and can't click; `fuses` — a packaged MuxCode whose own
 * Electron fuses don't read closed never clicks (owner decision 3).
 */
export type ComputerClickReadiness = 'ready' | 'accessibility' | 'helper' | 'fuses';
export interface ComputerState {
  /** Whether this build carries the helper (a `MUXCODE_SKIP_HELPER` build, or a dev checkout without `npm run helper:dev`, does not). */
  included: boolean;
  enabled: boolean;
  setupDone: boolean;
  /**
   * `bytes`: the helper app's size on disk (setup's footnote), from the payload's manifest or the dev bundle; absent for the fake.
   * `location`: where the helper runs from, as the owner reads it — `~/Applications/MuxCode Computer Helper.app` for the release helper
   * (installed there by setup, never run from inside MuxCode.app), the dev helper's own path; absent for the plain test helper.
   * `install`: the release helper's install state (absent when the helper runs in place: dev, the plain test helper).
   */
  helper: {
    phase: HelperPhase; version?: string; build?: 'release' | 'dev'; fake?: boolean; error?: string; peerRefusals?: number; bytes?: number;
    location?: string; install?: HelperInstallState;
  };
  screenRecording: TccState;
  /** The helper's Accessibility (Phase C: clicking needs it; setup does not). Never MuxCode's: that is `muxcodeHolds`. */
  accessibility: TccState;
  /** Whether macOS lets the helper post events (its CGPreflightPostEventAccess); absent until a helper that reads it answers. */
  postEvents?: TccState;
  /** Whether a session can click now (ComputerClickReadiness); absent while the helper isn't running. */
  click?: ComputerClickReadiness;
  /** MuxCode.app's OWN grants, read by main without prompting; both must stay false (the grants belong to the helper only). */
  muxcodeHolds: { screen: boolean; accessibility: boolean };
  /**
   * MuxCode's Electron fuses (RunAsNode, NODE_OPTIONS, --inspect): main's own reading of the framework it runs, and the helper's of its
   * peer's; `open` if either says so. Open means another program could run its own code as MuxCode. A packaged build closes them.
   */
  fuses: FuseState;
  lock?: { conversationId: string; since: number };
}
export interface ComputerApp { app: AppRef; running: boolean; active: boolean; policy: AppPolicy; rule?: ComputerRule }
export interface ComputerAuditEntry {
  ts: number; conversationId?: string; accountId?: string; tool?: string; app?: AppRef; level?: ComputerLevel;
  outcome: 'granted' | 'denied' | 'refused' | 'held' | 'done' | 'stopped' | 'screenshot';
  detail: string; sha256?: string; textHmac?: string; length?: number;
  /** A finance or trading app is recorded as such on every entry (owner decision 2). */
  warning?: AppWarning;
}

// ---------------------------------------------------------------------------------------------- the helper's copy

/**
 * The document `scripts/gen-computer-policy.ts` writes into the helper's `Contents/Resources/computer-policy.json`, sealed by its
 * signature. The helper enforces the never list and the system combos a second time from it (Phase B on); it holds no ceilings,
 * because a ceiling is main's default and a rule may lift it.
 */
export interface ComputerPolicyDocument {
  version: 1;
  never: { exact: Record<string, NeverReason>; prefix: [string, NeverReason][] };
  systemCombos: { mods: KeyMod[]; key: string; what: string }[];
}

export function computerPolicyDocument(): ComputerPolicyDocument {
  return {
    version: 1,
    never: { exact: { ...NEVER_EXACT }, prefix: NEVER_PREFIX.map(([p, r]) => [p, r]) },
    systemCombos: SYSTEM_COMBOS.map(([mods, key, what]) => ({ mods: [...mods], key, what })),
  };
}

// ---------------------------------------------------------------------------------------------- IPC shapes (Phase B)

/** computer.testCapture: "This is exactly what Claude would see" (setup step 3). A PNG data URL that is never stored anywhere. */
export interface ComputerTestCapture {
  dataUrl: string; width: number; height: number; app: AppRef;
  /** The display the picture was taken on, in points. */
  display: { w: number; h: number };
}

/** A rule as computer.setRule takes it: allow up to a level without asking, never, or null (asks each session). */
export type ComputerRuleInput = { mode: 'allow'; level: ComputerLevel } | { mode: 'never' } | null;

// ---------------------------------------------------------------------------------------------- the overlay (Direction B)

/** Global CoreGraphics points (origin at the top-left of the main display), as Electron's `screen` reports them on macOS. */
export interface ComputerRect { x: number; y: number; w: number; h: number }
export interface ComputerPoint { x: number; y: number }
/** An app Claude may use, as the overlay names it (the tab's list); `icon` is a data:image/png URL when main has one. */
export interface OverlayAppChip { bundleId: string; name: string; icon?: string }

/**
 * What every overlay window draws (ARCHITECTURE §5.21 overlay, DESIGN "Computer control"). Main owns it and pushes it on change,
 * coalesced to at most 20 a second; each display's window gets the same model with its own `OverlayDisplay`.
 *
 * `phase` 'off' hides everything. 'viewing' is a session taking screenshots (it holds no lock: several sessions may view at once, and
 * the overlay shows the one that looked last); 'controlling' and 'paused' are the lock holder (Phase C on); 'reconnecting' is the helper
 * restarting under a session that was using it.
 */
export interface OverlayModel {
  phase: 'off' | 'viewing' | 'controlling' | 'paused' | 'reconnecting';
  /** The session the overlay is about, and so what Stop stops. */
  conversationId?: string;
  sessionTitle: string; accountAlias: string;
  /** "Taking a screenshot of Preview", "Clicking “Continue” in Figma". */
  action?: string;
  /** Paused: the app the owner is using ("Notes"). */
  pausedFront?: string;
  /** Paused with an action waiting: where it will land and what it is ("Held: click “Continue”"). */
  held?: { at: ComputerPoint; label: string };
  /** What the session may use, by level (the tab names what Claude can see). */
  scope: { click: OverlayAppChip[]; type: OverlayAppChip[]; see: OverlayAppChip[] };
  /** Outlines around the windows Claude may use, in global points (a renderer subtracts its display's origin). */
  windows: { frame: ComputerRect; level: ComputerLevel; app: string }[];
  /**
   * Which display carries the Stop pill, and the most room the collapsed pill takes there (global points; `stopPillRect`). Main sends
   * this rect to the helper too (its hit test: Claude never clicks where the pill is) — and, while the owner's pointer is on the pill,
   * the open card's (`stopPillOpenRect`).
   */
  barDisplayId: number;
  stopBar: ComputerRect;
  /**
   * Whether pressing Esc twice (within 400 ms) stops Claude right now (owner decision 4). It needs the helper's keyboard watch, which
   * macOS allows only once the helper holds Accessibility; without it the tab says to use the Stop button instead. A single Esc always
   * reaches the owner's app: MuxCode never swallows it.
   */
  esc: boolean;
}

/** The display one overlay window covers (Electron `screen` display: id, bounds and workArea in global points). */
export interface OverlayDisplay { id: number; bounds: ComputerRect; workArea: ComputerRect }
/**
 * Main → an overlay window, on the `mux:computer-overlay` channel (never a MuxEvent: it never reaches the remote pipeline): the model,
 * the display this window covers, and the app's theme.
 */
export interface OverlayView { model: OverlayModel; display: OverlayDisplay; theme: 'dark' | 'light' }
/**
 * The Stop pill (DESIGN §6.19; ARCHITECTURE §5.21). The owner, after seeing the 820 × 84 Stop bar live (2026-09-27): "so much smaller
 * … the border around already gives me a notice". So: ✱ and Stop (+ the esc esc caps only when double Esc works), 32 tall, in the
 * bottom-right corner of the target display's WORK AREA — `inset` in from its right and bottom edges, so it never covers the Dock or
 * the menu bar. `w` / `wEsc` bound the collapsed pill (the page draws it no wider than its content, right-aligned in the rect); on hover
 * it grows to the left only, to at most `maxW` × `maxH`, its bottom-right corner fixed, so nothing moves out from under the pointer.
 */
export const STOP_PILL = { h: 32, w: 112, wEsc: 176, inset: 16, maxW: 360, maxH: 64 } as const;

/** Where the collapsed Stop pill goes on a display: the bottom-right corner of its work area, STOP_PILL.inset in from both edges. */
export function stopPillRect(workArea: ComputerRect, esc: boolean): ComputerRect {
  const w = Math.min(esc ? STOP_PILL.wEsc : STOP_PILL.w, Math.max(0, workArea.w - 2 * STOP_PILL.inset));
  const h = Math.min(STOP_PILL.h, Math.max(0, workArea.h - 2 * STOP_PILL.inset));
  return { x: Math.round(workArea.x + workArea.w - STOP_PILL.inset - w), y: Math.round(workArea.y + workArea.h - STOP_PILL.inset - h), w, h };
}

/**
 * The most room the Stop pill takes with the pointer on it: its hover card, at most `maxW` × `maxH`, grown up and to the left from the
 * collapsed pill's bottom-right corner, which never moves (`pill`: `stopPillRect`'s). While the owner's pointer is on the pill main tells
 * the helper this rect instead of the collapsed one, so Claude never clicks the open card — which is all Stop (the review's finding 7).
 */
export function stopPillOpenRect(pill: ComputerRect): ComputerRect {
  const w = Math.max(pill.w, STOP_PILL.maxW);
  const h = Math.max(pill.h, STOP_PILL.maxH);
  return { x: pill.x + pill.w - w, y: pill.y + pill.h - h, w, h };
}

/** An overlay window → main, over `ipcRenderer.invoke('mux:overlay', request)`. Main accepts it only from its own overlay windows. */
export type OverlayRequest = { type: 'stop' } | { type: 'pointer'; overBar: boolean };
export const OVERLAY_MODEL_CHANNEL = 'mux:computer-overlay';
export const OVERLAY_REQUEST_CHANNEL = 'mux:overlay';
/** What the overlay preload exposes as `window.muxOverlay` (and nothing else). */
export interface MuxOverlayApi {
  /** The latest message arrives at once if there is one, then every change. Returns the unsubscribe function. */
  onModel(cb: (view: OverlayView) => void): () => void;
  stop(): Promise<void>;
  /** Fire and forget: the pointer entered (true) or left (false) the Stop pill. */
  pointer(overBar: boolean): void;
}

// ---------------------------------------------------------------------------------------------- tool rows

const LEVEL_LABEL: Readonly<Record<ComputerLevel, string>> = { see: 'see', click: 'click', type: 'type' };

/** The bare tool name of a computer tool ("screenshot"), or undefined for any other tool. */
export function computerToolName(name: string): ComputerToolName | undefined {
  if (!isComputerTool(name)) return undefined;
  const tool = name.slice(COMPUTER_TOOL_PREFIX.length);
  return tool in COMPUTER_TOOL_LEVEL ? (tool as ComputerToolName) : undefined;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A bundle id reads as its last part ("com.apple.Preview" → "Preview"); a name stays as it is. */
function appLabel(app: string): string {
  if (!app) return '';
  if (!app.includes('.') || app.includes(' ')) return app;
  const last = app.split('.').filter(Boolean).pop() ?? app;
  return last;
}
/** The app a result names first: "Allowed: Preview — see…", "Screenshot 3 of Preview, Notes on display 1…". */
function appFromResult(resultText: string | undefined): string | undefined {
  if (!resultText) return undefined;
  const allowed = /^Allowed: (.+?) — /.exec(resultText);
  if (allowed) return allowed[1];
  const shot = /^Screenshot \d+ of (.+?) on display /.exec(resultText);
  if (shot) return shot[1];
  return undefined;
}

/** The overlay's and the chip's action line: "Taking a screenshot of Preview", "Asking to use Figma", "Clicking “Continue” in Figma". */
export function computerActionLabel(tool: ComputerToolName, input: Record<string, unknown>, label?: string, app?: string): string {
  const where = app ?? appLabel(text(input.app));
  const quoted = label ? ` “${label}”` : '';
  switch (tool) {
    case 'list_apps': return 'Listing apps';
    case 'list_windows': return where ? `Listing ${where}'s windows` : 'Listing windows';
    case 'request_access': return where ? `Asking to use ${where}` : 'Asking to use an app';
    case 'screenshot': return where ? `Taking a screenshot of ${where}` : 'Taking a screenshot';
    case 'open_app': return where ? `Opening ${where}` : 'Opening an app';
    case 'wait': return 'Waiting';
    case 'click': return `Clicking${quoted}${where ? ` in ${where}` : ''}`;
    case 'double_click': return `Double-clicking${quoted}${where ? ` in ${where}` : ''}`;
    case 'drag': return `Dragging${where ? ` in ${where}` : ''}`;
    case 'scroll': return `Scrolling${where ? ` in ${where}` : ''}`;
    case 'menu': {
      const path = menuPathOf(input);
      if (input.action === 'choose') return `Choosing ${path.length ? menuPathLabel(path) : 'a menu item'}${where ? ` in ${where}` : ''}`;
      return path.length ? `Reading the ${menuPathLabel(path)} menu${where ? ` of ${where}` : ''}` : `Reading ${where ? `${where}'s` : 'the'} menus`;
    }
    case 'type_text': return `Typing${where ? ` in ${where}` : ''}`;
    case 'press_keys': return `Pressing ${text(input.keys) || 'keys'}${where ? ` in ${where}` : ''}`;
  }
}

/**
 * A computer tool row's mono target (DESIGN tool rows): "access Preview · see", "Preview · screenshot", "apps", "2 s". The app comes from
 * the input, else from the result's first line. Never typed text: a type_text row reads "type 24 characters".
 */
export function computerTarget(tool: string, input: unknown, resultText?: string): string {
  const i = isObj(input) ? input : {};
  const name = computerToolName(tool) ?? (tool in COMPUTER_TOOL_LEVEL ? (tool as ComputerToolName) : undefined);
  const app = appLabel(text(i.app)) || appFromResult(resultText) || '';
  switch (name) {
    case 'list_apps': return 'apps';
    case 'list_windows': return app ? `${app} · windows` : 'windows';
    case 'request_access': {
      const level = text(i.level);
      return `access ${app || 'an app'}${level in LEVEL_LABEL ? ` · ${level}` : ''}`;
    }
    case 'screenshot': return app ? `${app} · screenshot` : 'screenshot';
    case 'open_app': return app ? `open ${app}` : 'open';
    case 'wait': return typeof i.seconds === 'number' ? `${i.seconds} s` : 'wait';
    case 'click':
    case 'double_click':
    case 'scroll':
    case 'drag': {
      // Done: what happened, in the answer's own words ("Clicked “Continue” in Preview"); otherwise what was tried.
      const done = resultText ? inputDone(resultText) : undefined;
      if (done) return done.line;
      const tried = name === 'click' && (i.button === 'right' || i.button === 'middle') ? `${i.button}-click` : name.replace('_', '-');
      return name === 'drag' ? 'drag' : typeof i.x === 'number' && typeof i.y === 'number' ? `${tried} (${i.x}, ${i.y})` : tried;
    }
    case 'menu': {
      // Chosen: the answer's own words ("Chose File › Export as PDF… in Preview"); otherwise the app and the path.
      const done = resultText ? menuDone(resultText) : undefined;
      if (done) return done;
      const path = menuPathOf(i);
      const what = !path.length ? 'menus' : i.action === 'choose' ? menuPathLabel(path) : `${menuPathLabel(path)} menu`;
      return app ? `${app} · ${what}` : what;
    }
    case 'type_text': return `type ${typeof i.text === 'string' ? i.text.length : 0} characters`;
    case 'press_keys': return text(i.keys) || 'keys';
    default: return tool;
  }
}

/** A menu tool call's path, read leniently (titles only). */
function menuPathOf(input: Record<string, unknown>): string[] {
  return Array.isArray(input.path) ? input.path.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [];
}

/** The menu tool's answer when an item was chosen (main's messages.ts `chose`), as a row says it: "Chose File › Export as PDF… in Preview". */
function menuDone(resultText: string): string | undefined {
  const m = /^Chose (.+) in (.+?)(?:\. Take a screenshot|; it hasn't answered yet)/.exec(resultText.trim());
  return m ? `Chose ${m[1]} in ${m[2]}` : undefined;
}

// ---------------------------------------------------------------------------------------------- Phase C: what a click did

/**
 * An input tool's answer when it went through (main's messages.ts `clicked` / `dragged` / `scrolled`), as a row says it: "Clicked
 * “Continue” in Preview", "Right-clicked in Figma with cmd held", "Double-clicked in Finder", "Dragged in Finder", "Scrolled in Preview"
 * (the direction and lines go to the meta). The label is the element's title or description under the point, never a field's value.
 */
function inputDone(resultText: string): { line: string; scroll?: string } | undefined {
  const t = resultText.trim();
  const click = /^((?:Double-|Right-|Middle-)?[Cc]licked)( “[^”\n]{0,80}”)? in (.+?)( with [a-z+]+ held)?\. Take a screenshot/.exec(t);
  if (click) return { line: `${click[1]}${click[2] ?? ''} in ${click[3]}${click[4] ?? ''}` };
  const drag = /^Dragged in (.+?) from \(/.exec(t);
  if (drag) return { line: `Dragged in ${drag[1]}` };
  const scroll = /^Scrolled (up|down|left|right) (\d+) (lines?) in (.+?)\. Take a screenshot/.exec(t);
  if (scroll) return { line: `Scrolled in ${scroll[4]}`, scroll: `${scroll[1]} ${scroll[2]} ${scroll[3]}` };
  return undefined;
}

const INPUT_TOOLS: ReadonlySet<string> = new Set(['click', 'double_click', 'drag', 'scroll']);

/**
 * The meta at the right of a computer tool row that acted (Phase C): where it acted, in the pixels of Claude's screenshot ("(686, 491)",
 * "(410, 220) → (610, 220)"), the scroll's direction and lines ("down 3 lines"), or "not done" when the screen changed under it.
 * Undefined for the other tools, and before an answer.
 */
export function computerMeta(tool: string, input: unknown, resultText?: string): string | undefined {
  const name = computerToolName(tool) ?? tool;
  if (name === 'menu' && resultText !== undefined) {
    // A list says how many items it read; a choice says it in the target; a refusal is "not done".
    if (computerNotice(resultText)) return 'not done';
    const listed = /^[^\n]*?: (\d+) items?\./.exec(resultText.trim());
    return listed ? `${listed[1]} ${listed[1] === '1' ? 'item' : 'items'}` : undefined;
  }
  if (!INPUT_TOOLS.has(name) || resultText === undefined) return undefined;
  if (computerNotice(resultText)) return 'not done';
  const done = inputDone(resultText);
  if (!done) return undefined;
  if (done.scroll) return done.scroll;
  const i = isObj(input) ? input : {};
  const at = (x: unknown, y: unknown) => (typeof x === 'number' && typeof y === 'number' ? `(${x}, ${y})` : undefined);
  if (name === 'drag') {
    const from = at(i.from_x, i.from_y);
    const to = at(i.to_x, i.to_y);
    return from && to ? `${from} → ${to}` : undefined;
  }
  return at(i.x, i.y);
}

/**
 * What the owner reads under a computer tool row that did not do what Claude asked, in plain words and in the second person (the
 * answer itself is written for Claude: "the user was using the Mac…"). A "Not done:" answer (a normal result: the screen changed under
 * Claude), a refusal or a stop. Undefined for an answer that went through. Main's messages.ts holds the answers; its test pins that every
 * refusal a click can get reads here in these words, never in Claude's.
 */
export function computerNotice(resultText: string): string | undefined {
  const t = resultText.trim();
  const m = (re: RegExp) => re.exec(t);
  let x: RegExpExecArray | null;
  if (m(/^Not done: a window in your latest screenshot moved, resized or closed\./)) return 'Not done: a window moved or closed after Claude’s screenshot';
  if (m(/^Not done: at that point another window has come in front of the one your latest screenshot showed there\./)) {
    return 'Not done: another window came in front after Claude’s screenshot';
  }
  // Which window made Claude's screenshot old, and how (TF 5.17, 2026-09-29): its app, never its title — "a window of <app>", as the
  // answer has it, never "a <app> window" (the re-review: "a Obsidian window").
  if ((x = m(/^Not done: a window of (.+?) in your latest screenshot has closed or left the screen since\./))) return `Not done: a window of ${x[1]} closed after Claude’s screenshot`;
  if ((x = m(/^Not done: a window of (.+?) in your latest screenshot has moved since\./))) return `Not done: a window of ${x[1]} moved after Claude’s screenshot`;
  if ((x = m(/^Not done: a window of (.+?) in your latest screenshot has changed size since\./))) return `Not done: a window of ${x[1]} changed size after Claude’s screenshot`;
  if ((x = m(/^Not done: at that point a window of (.+?) that your latest screenshot didn't show is on top now/))) {
    return `Not done: a window of ${x[1]} that Claude’s screenshot didn’t show was on top there`;
  }
  if ((x = m(/^Not done: the window of (.+?) your latest screenshot showed at that point is no longer there\./))) {
    return `Not done: the window of ${x[1]} that Claude’s screenshot showed there was gone`;
  }
  if ((x = m(/^Not done: at that point another window of (.+?) has come in front of the one your latest screenshot showed there\./))) {
    return `Not done: another window of ${x[1]} came in front after Claude’s screenshot`;
  }
  if ((x = m(/^Not done: at that point a window of (.+?) has come in front of the window of (.+?) your latest screenshot showed there\./))) {
    return `Not done: a window of ${x[1]} came in front of ${x[2]} after Claude’s screenshot`;
  }
  if ((x = m(/^Not done: what is at that point in (.+?) changed while MuxCode checked it\./))) return `Not done: what was there in ${x[1]} changed while MuxCode checked it`;
  if ((x = m(/^Not done: MuxCode couldn't check what is at that point in (.+?) quickly enough/))) return `Not done: MuxCode couldn’t check that point in ${x[1]} in time`;
  if (m(/^Not done: at that point a notification or another system window is on top/)) return 'Not done: a notification or a system window was on top';
  // Before the owner's decision of 2026-09-28 the menu bar was refused with this answer too (older transcripts).
  if (m(/^Not done: at that point the menu bar or another system window is on top/)) return 'Not done: the menu bar or a system window was on top';
  if ((x = m(/^Not done: at that point (.+?) is on top(?: of (.+?))?\. /))) return `Not done: ${x[1]} was on top${x[2] ? ` of ${x[2]}` : ''}`;
  if (m(/^Not done: that point is under MuxCode's Stop button/)) return 'Not done: that point is under the Stop button';
  if (m(/^Not done: that point is on no display now/)) return 'Not done: that point is on no display now';
  if (m(/^Not done: that point is in a corner of the screen/)) return 'Not done: that point is in a corner of the screen (a hot corner)';
  if (m(/^Not done: the drag's straight line from start to end passes through a corner of the screen/)) return 'Not done: the drag passed a corner of the screen (a hot corner)';
  if (m(/^Not done: that point is at the very edge of the screen/)) return 'Not done: that point is at the very edge of the screen (the Dock or the menu bar)';
  if (m(/^Not done: the drag's straight line from start to end runs along the very edge of the screen/)) return 'Not done: the drag ran along the very edge of the screen (the Dock or the menu bar)';
  if (m(/^Not done: there is no window at that point/)) return 'Not done: there was no window there, only the desktop';
  if (m(/^Not done: the user was pressing the mouse button/)) return 'Not done: you were pressing the mouse button';
  if (m(/^Not done: the user started using the Mac just before the action went/)) return 'Not done: you started using the Mac just before it went';
  if (m(/^Not done: the action was cut short/)) return 'Not done: it was cut short before it finished';
  if (m(/^Not done: what was at that point changed partway through the action/)) return 'Not done: the screen changed partway through, so it was stopped';
  if (m(/^Not done: where the drag was to end changed before the drop/)) return 'Not done: where the drag was to end changed, so it was taken back';
  // Another item under where the drag started, or none there any more (the view moved or a folder opened: the file may have gone
  // into the folder shown); the fifth review: the row said "another item" for both.
  if ((x = m(/^Not done: the drag was taken back to where it started, but in (.+?) another item had come under that point/))) {
    return `Not done: the drag was let go where it started in ${x[1]}, over another item or the folder shown there`;
  }
  if ((x = m(/^Not done: the drag was taken back to where it started, but (.+?) had come over that point too/))) {
    return `Not done: the drag was let go over ${x[1]}, which had come over where it started`;
  }
  if ((x = m(/^Not done: the user was using the Mac, so the (.+?) waited, and the screen changed meanwhile/))) {
    return `Not done: you were using the Mac, and the screen changed while the ${x[1]} waited`;
  }
  if (m(/^Not done: the user has been using the Mac for 30 seconds/)) return 'Not done: you were using the Mac for 30 seconds';
  if ((x = m(/^Not done: a drag starts and ends in the same app, and this one would go from (.+?) to (.+?)\. /))) {
    return `Not done: the drag went from ${x[1]} to ${x[2]}`;
  }
  if (m(/^Not done: the computer helper restarted/)) return 'Not done: the computer helper restarted';
  if (m(/^Not done: the computer helper's screenshot was larger than Claude can see/)) return 'Not done: the computer helper may be out of date (its screenshot was too large)';
  if (m(/^Not done: the computer helper didn't accept the action as MuxCode sent it/)) return 'Not done: the computer helper didn’t accept the action (it may be out of date)';
  // An app's own menus (Phase C, the owner's decision of 2026-09-28).
  if (m(/^Not done: that point is on the menu bar, which Claude never clicks/)) return 'Not done: that point is on the menu bar';
  if (m(/^Not done: the Apple menu is never available/)) return 'Not done: the Apple menu is never available to Claude';
  if (m(/^Not done: the Services menu and Quick Actions/)) return 'Not done: Services and Quick Actions are never available to Claude';
  if (m(/^Not done: MuxCode couldn't read the menu item at that point/)) return 'Not done: MuxCode couldn’t read that menu item';
  // A password manager in a browser (the review's finding 15).
  if (m(/^Not done: that is a password manager's, a browser extension's own page or a page of saved passwords/)) {
    return 'Not done: that was a password manager or a browser extension’s page, which Claude never uses';
  }
  if (m(/^Not done: MuxCode couldn't read what is at that point in the browser/)) return 'Not done: MuxCode couldn’t read that part of the browser';
  // Finder, or another file manager, opening what it shows (the review's finding 14; the final review's re-check).
  if ((x = m(/^Not done: in (.+?) that would open an app, run a program/))) return `Not done: in ${x[1]} that would have opened an app or run a program`;
  if ((x = m(/^Not done: MuxCode couldn't read the item at that point in (.+?), so/))) return `Not done: MuxCode couldn’t read that item in ${x[1]}`;
  if ((x = m(/^Not done: MuxCode couldn't read the item the drag starts on in (.+?), so/))) return `Not done: MuxCode couldn’t read the item the drag starts on in ${x[1]}`;
  if (m(/^Not done: the drag would start on a button(?:, a link)? or another control/)) return 'Not done: the drag would have started on a button, a link or another control';
  if ((x = m(/^Not done: (.+?) has no “(.+?)”\./))) return `Not done: ${x[1]} has no “${x[2]}”`;
  if ((x = m(/^Not done: “(.+?)” in (.+?) is disabled/))) return `Not done: “${x[1]}” in ${x[2]} was greyed out`;
  if ((x = m(/^Not done: “(.+?)” in (.+?) opens no submenu/))) return `Not done: “${x[1]}” in ${x[2]} opens no submenu`;
  if ((x = m(/^Not done: “(.+?)” in (.+?) only opens a submenu/))) return `Not done: “${x[1]}” in ${x[2]} only opens a submenu`;
  if ((x = m(/^Not done: (.+?) didn't answer in time when MuxCode read its menus/))) return `Not done: ${x[1]} didn’t answer in time`;
  if ((x = m(/^Not done: MuxCode couldn't read (.+?)'s menu bar/))) return `Not done: MuxCode couldn’t read ${x[1]}’s menu bar`;
  if (m(/^Not done: the user was using the Mac, so the menu choice in .+? waited, and another app came to the front/)) {
    return 'Not done: you were using the Mac, and another app came to the front while the menu choice waited';
  }
  // The owner used the very app the action was for while it waited, or (a menu choice) its windows changed (the review's finding 10).
  if ((x = m(/^Not done: the user was using (.+?) while the (.+?) waited, so what it would act on/))) return `Not done: you used ${x[1]} while the ${x[2]} waited`;
  if ((x = m(/^Not done: the user was using the Mac, so the menu choice in (.+?) waited, and .+?'s windows changed meanwhile/))) {
    return `Not done: ${x[1]}’s windows changed while the menu choice waited`;
  }
  if (m(/^Not done: the helper refused an app that is never available/)) return 'Not done: the helper refused an app Claude may never use';
  if (m(/^Not done: the computer helper refused to act for this MuxCode/)) return 'Not done: the helper refused to act for this MuxCode';
  if (m(/^Not done: the call was cancelled/)) return 'Not done: cancelled';
  if ((x = m(/^Not done: the user took back access to (.+?)\. Don't use it again/))) return `Not done: you took back access to ${x[1]}`;
  if (m(/^The helper doesn't have Accessibility permission/)) return 'Not done: clicking needs Accessibility for MuxCode Computer Helper';
  if (m(/^This MuxCode can't click or type: its Electron fuses/)) return 'Not done: this MuxCode can’t click while its Electron fuses are open';
  if (m(/^Another MuxCode session is using the computer/)) return 'Not done: another session is using the Mac';
  if (m(/^Slow down: at most 8 actions a second/)) return 'Not done: too many actions in a second';
  if (m(/^Take a screenshot first/)) return 'Not done: Claude hadn’t taken a screenshot';
  if (m(/^\(-?[\d.]+, -?[\d.]+\) is outside your latest screenshot/)) return 'Not done: that point is outside Claude’s screenshot';
  if ((x = m(/^Stopped: the user stopped computer control \((.+?)\)/))) return `Stopped by you (${x[1].replace(/^their /, 'your ')})`;
  if (t.startsWith('Not done:')) return (/^[^\n]*?\.(?=\s|$)/.exec(t)?.[0] ?? t.split('\n', 1)[0]!).replace(/\.$/, '');
  return undefined;
}
