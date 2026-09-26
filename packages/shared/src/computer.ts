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
  | 'click' | 'double_click' | 'drag' | 'scroll' | 'type_text' | 'press_keys';

/** The level each tool needs of the app it acts on; null when it acts on no app. */
export const COMPUTER_TOOL_LEVEL: Readonly<Record<ComputerToolName, ComputerLevel | null>> = {
  list_apps: null, list_windows: 'see', request_access: null, screenshot: 'see', open_app: 'see', wait: null,
  click: 'click', double_click: 'click', drag: 'click', scroll: 'click', type_text: 'type', press_keys: 'type',
};

/**
 * An app is its bundle id AND its signing team (`null` for Apple's own platform apps). Never matched by name alone: a grant for
 * (id, team A) does not cover (id, team B), so an impostor re-using a bundle id gets nothing.
 */
export interface AppRef { bundleId: string; teamId: string | null; name: string; platform?: boolean; signed?: boolean }
export const appKey = (a: Pick<AppRef, 'bundleId' | 'teamId'>): string => `${a.bundleId}|${a.teamId ?? 'apple'}`;

// ---------------------------------------------------------------------------------------------- the never list

/**
 * Why an app is never available. The owner's list (2026-09-26): MuxCode itself and its helper, Claude.app (all of Anthropic's apps),
 * password managers and Keychain Access, security / Touch ID / authorisation prompts and the login window, System Settings,
 * installers, script editors, and whatever the owner adds. Typing into password fields, secure input and system key combos are rails
 * on the ACTION, not apps: see `systemCombo` below, and §5.21.
 */
export type NeverReason = 'muxcode' | 'anthropic' | 'passwords' | 'security' | 'systemSettings' | 'installer' | 'scripting' | 'owner';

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
  'com.apple.systempreferences': 'systemSettings',
  'com.apple.installer': 'installer',
  'com.apple.appstore': 'installer',
  'com.apple.scripteditor2': 'scripting',
  'com.apple.automator': 'scripting',
  'com.apple.shortcuts': 'scripting',
};

/** Raw prefixes (matched case-insensitively): `app.muxcode.` covers MuxCode's Electron helpers, the computer helper, its dev build and peercheck. */
export const NEVER_PREFIX: readonly (readonly [string, NeverReason])[] = [
  ['app.muxcode.', 'muxcode'],
  ['com.anthropic.', 'anthropic'],
  ['com.1password.', 'passwords'],
  ['com.agilebits.', 'passwords'],
  ['com.lastpass.', 'passwords'],
  ['com.dashlane.', 'passwords'],
  ['com.nordsec.nordpass', 'passwords'],
  ['me.proton.pass', 'passwords'],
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
/** Finder: allowed, with "Can read or write any file". */
export const FILES_WARNING_APPS: readonly string[] = ['com.apple.finder'];

/**
 * The most a card offers for this kind of app by default, and the most a session gets without a standing rule or bypass mode. A rule
 * or bypass lifts it (owner decision 1); nothing lifts the never list.
 */
export interface AppCeiling { level: ComputerLevel; category: 'browser' | 'terminal' | 'ide' }
/** What the card and Settings warn about: any file (Finder), a shell (terminals and IDEs), money (finance and trading apps). */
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

/** What MuxCode allows for an app: never, a default ceiling, a warning, or nothing (full control can be asked for). */
export function appPolicy(bundleId: string, category: string | null, ownerNever: ReadonlySet<string>): AppPolicy {
  const never = neverReason(bundleId, ownerNever);
  if (never) return { never };
  const id = lower(bundleId);
  const policy: AppPolicy = {};
  if (BROWSERS.includes(id) || BROWSER_PREFIXES.some((p) => id.startsWith(p))) policy.ceiling = { level: 'see', category: 'browser' };
  else if (TERMINALS.includes(id)) policy.ceiling = { level: 'click', category: 'terminal' };
  else if (IDES.includes(id) || IDE_PREFIXES.some((p) => id.startsWith(p))) policy.ceiling = { level: 'click', category: 'ide' };
  if (category !== null && lower(category) === FINANCE_CATEGORY) policy.warning = 'finance';
  else if (policy.ceiling?.category === 'terminal' || policy.ceiling?.category === 'ide') policy.warning = 'shell';
  else if (FILES_WARNING_APPS.includes(id)) policy.warning = 'files';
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
export interface ComputerState {
  /** Whether this build carries the helper (a `MUXCODE_SKIP_HELPER` build, or a dev checkout without `npm run helper:dev`, does not). */
  included: boolean;
  enabled: boolean;
  setupDone: boolean;
  helper: { phase: HelperPhase; version?: string; build?: 'release' | 'dev'; fake?: boolean; error?: string; peerRefusals?: number };
  screenRecording: TccState;
  accessibility: TccState;
  /** MuxCode.app's OWN grants, read by main without prompting; both must stay false (the grants belong to the helper only). */
  muxcodeHolds: { screen: boolean; accessibility: boolean };
  /** MuxCode's Electron fuses as the helper reads them from MuxCode's framework: open means another program could pose as MuxCode. */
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
