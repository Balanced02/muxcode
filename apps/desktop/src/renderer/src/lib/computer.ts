// Computer control's words and small decisions for the renderer (plan §6, Direction B "Unmistakable"; ARCHITECTURE §5.21): what each
// level is called, what the card offers and preselects, which phase the toolbar chip shows, how a grant reads. Pure: the chip, the card,
// Settings › Computer control, the setup flow and the overlay page all read it, and so do the tests.
//
// Honesty rule (the owner's brief): nothing says Claude is "controlling" the Mac while it can only see. `viewing` has its own words
// everywhere; "controlling" is reserved for click and type.

import {
  COMPUTER_GRANT_SUGGESTION, COMPUTER_LEVELS, appKey, levelAtLeast,
  type AppCeiling, type AppRef, type AppWarning, type ComputerAccessRequest, type ComputerAuditEntry, type ComputerGrant,
  type ComputerGrantSuggestion, type ComputerLevel, type ComputerRule, type ComputerRuleInput, type ComputerSessionState, type ComputerState,
  type NeverReason,
} from '@shared/computer';

/**
 * The levels this version of MuxCode can act at: see and click (Phase C; main's MAX_LEVEL). Typing comes after clicking (Phase D). The
 * card still draws all three rows, and Settings still explains all three columns; what is not built yet is disabled and says so. A click
 * also needs the helper to hold Accessibility (`clickBlocker`), which the owner grants from a button — never a reason to hide Click.
 */
export const AVAILABLE_LEVELS: readonly ComputerLevel[] = ['see', 'click'];

export const levelAvailable = (level: ComputerLevel): boolean => AVAILABLE_LEVELS.includes(level);

/** The card's row names and Settings' rule names. */
export const LEVEL_NAME: Readonly<Record<ComputerLevel, string>> = { see: 'View only', click: 'Click', type: 'Full control' };
/** The matrix column heads. */
export const LEVEL_COLUMN: Readonly<Record<ComputerLevel, string>> = { see: 'See', click: 'Click', type: 'Type & keys' };
/** "Allow viewing ↵". */
export const ALLOW_LABEL: Readonly<Record<ComputerLevel, string>> = { see: 'Allow viewing', click: 'Allow clicking', type: 'Allow full control' };
/** "Preview see" in an aria-label, "allowed · see" in a tool row. */
export const LEVEL_WORD: Readonly<Record<ComputerLevel, string>> = { see: 'see', click: 'click', type: 'type' };

/** The one-line note beside each card option. */
export function levelNote(level: ComputerLevel, app: string): string {
  switch (level) {
    case 'see': return `Screenshots of ${app} only`;
    case 'click': return 'Click and scroll, no typing';
    case 'type': return `Can type into ${app}`;
  }
}

/** The card's title: what Claude asked for, in its own words, so a request to look never reads as "control". */
export function cardTitle(asked: ComputerLevel, app: string): string {
  switch (asked) {
    case 'see': return `Let Claude see ${app}?`;
    case 'click': return `Let Claude click in ${app}?`;
    case 'type': return `Let Claude control ${app}?`;
  }
}

/** "Browsers stop at See" / "Terminals and IDEs stop at Click": the default ceiling a card offers up to. */
export function ceilingNote(ceiling: AppCeiling): string {
  return ceiling.category === 'browser' ? 'Browsers stop at See' : 'Terminals and IDEs stop at Click';
}

/** Settings' App by app row note for a ceiling category (owner decision 1: a rule or bypass lifts it). */
export function ceilingRowNote(ceiling: AppCeiling): string {
  return `Stops at ${LEVEL_COLUMN[ceiling.level]} by default · a rule or bypass can allow more`;
}

/** The note on a level that is not built yet. */
export const NOT_YET_NOTE = 'Not in this version of MuxCode';

/**
 * Why an app is never available, as a list row names it ("Never: password managers"). Total over NeverReason: a reason added to
 * `@shared/computer` is a type error here until it has words.
 */
export const NEVER_LABEL: Readonly<Record<NeverReason, string>> = {
  muxcode: 'MuxCode itself',
  anthropic: 'Anthropic’s apps',
  passwords: 'password managers',
  security: 'security prompts',
  systemSettings: 'System Settings',
  systemUi: 'system controls',
  installer: 'installers',
  scripting: 'script editors',
  owner: 'blocked by you',
};

/** The owner's warnings (decision 2 for finance): the same sentence on the card, in Settings and in the activity log. */
export const WARNING_TEXT: Readonly<Record<AppWarning, string>> = {
  finance: 'This is a finance/trading app: Claude could place trades or move money',
  shell: 'Clicking in a terminal can run commands',
  files: 'Can read, write or open any file, apps included',
};

export const UNSIGNED_TEXT = 'This app isn’t signed by a developer: MuxCode can’t tell it from an impostor.';

/** How the owner stops Claude while it has the Mac (owner decision 4): Esc twice, within ~400 ms. A single Esc reaches the app. */
export const STOP_KEYS = 'esc esc';

// ---------------------------------------------------------------------------------------------------------------- clicking

/** The helper's name, as macOS lists it in System Settings — the one app the owner ever grants anything to. */
export const HELPER_NAME = 'MuxCode Computer Helper';

/** The one button that asks macOS for Accessibility, for the helper (card, Settings, setup, the chip's popover). */
export const GRANT_ACCESSIBILITY = 'Grant Accessibility to the helper';

export type ClickBlocker = Exclude<NonNullable<ComputerState['click']>, 'ready'>;

/**
 * What stands in the way of Claude clicking right now (main's `ComputerState.click`), or undefined when nothing does or the helper isn't
 * running (main says `click` only while it runs). `accessibility`: the helper doesn't hold Accessibility (or macOS doesn't let it post
 * events yet) — the owner grants it to MuxCode Computer Helper, never to MuxCode; `helper`: the helper is older than MuxCode; `fuses`: a
 * packaged MuxCode whose own Electron fuses don't read closed never clicks.
 */
export function clickBlocker(state: Pick<ComputerState, 'click'> | undefined): ClickBlocker | undefined {
  const c = state?.click;
  return c === 'accessibility' || c === 'helper' || c === 'fuses' ? c : undefined;
}

/** Each blocker in the owner's words (the card's and the chip's note; Settings' Accessibility cell). */
export const CLICK_BLOCKER_TEXT: Readonly<Record<ClickBlocker, string>> = {
  accessibility: `Clicking needs Accessibility, which ${HELPER_NAME} doesn’t have yet. Grant it to the helper — never to MuxCode.`,
  helper: 'This computer helper can’t click: it is older than MuxCode. Rebuild the dev helper, or run setup again.',
  fuses: 'This MuxCode can’t click: its Electron fuses aren’t closed. A packaged MuxCode closes them.',
};

// ---------------------------------------------------------------------------------------------------------------- the card

export interface CardOption {
  level: ComputerLevel;
  enabled: boolean;
  /** The note column: what the level lets Claude do, or why it is not offered. */
  note: string;
  asked: boolean;
}

export interface CardModel {
  options: CardOption[];
  /** The level selected when the card opens: what Claude asked for, else the most the card can give below it. */
  initial?: ComputerLevel;
  /** Shown under the matrix when a row is off because of a default ceiling. */
  ceilingHint?: string;
}

/**
 * The See / Click / Type & keys matrix. A level is offered when main put it in `options` (which already applies the default ceiling and
 * what this build can do); an unoffered level says why — the default ceiling, or not built yet.
 */
export function computerCardModel(req: ComputerAccessRequest): CardModel {
  const app = req.app.name;
  let ceilingHit = false;
  const options = COMPUTER_LEVELS.map((level): CardOption => {
    const enabled = req.options.includes(level) && levelAvailable(level);
    let note = levelNote(level, app);
    if (!enabled) {
      if (req.ceiling && !levelAtLeast(req.ceiling.level, level)) {
        note = ceilingNote(req.ceiling);
        ceilingHit = true;
      } else {
        note = NOT_YET_NOTE;
      }
    }
    return { level, enabled, note, asked: level === req.asked };
  });
  const offered = options.filter((o) => o.enabled).map((o) => o.level);
  const initial = offered.includes(req.asked)
    ? req.asked
    : [...offered].reverse().find((l) => levelAtLeast(req.asked, l)) ?? offered[0];
  return {
    options,
    initial,
    ceilingHint: ceilingHit ? 'A standing rule in Settings › Computer control, or bypass mode, can allow more.' : undefined,
  };
}

/** The footnote under the card's buttons, for the level that is selected. */
export function cardFootnote(level: ComputerLevel | undefined, app: string): string {
  if (level === 'see' || level === undefined) {
    return `Screenshots of ${app} go to Claude. While Claude looks, your screen gets a dashed border and a Stop button.`;
  }
  return `Screenshots of ${app} go to Claude. While Claude acts, your screen gets a clay border and a Stop button.`;
}

/** The request's own grant suggestion for a level (main accepts only those), else the same grant built from the request's app. */
export function grantSuggestionFor(suggestions: readonly unknown[] | undefined, req: ComputerAccessRequest, level: ComputerLevel): ComputerGrantSuggestion {
  const own = (suggestions ?? []).find((s): s is ComputerGrantSuggestion => {
    if (!s || typeof s !== 'object') return false;
    const g = s as Partial<ComputerGrantSuggestion>;
    return g.type === COMPUTER_GRANT_SUGGESTION && g.level === level && g.bundleId === req.app.bundleId;
  });
  return own ?? { type: COMPUTER_GRANT_SUGGESTION, bundleId: req.app.bundleId, teamId: req.app.teamId, level, destination: 'session' };
}

// ---------------------------------------------------------------------------------------------------------------- the chip

export type ChipPhase = 'off' | 'idle' | 'waiting' | 'viewing' | 'controlling' | 'paused';

/**
 * The toolbar chip's phase. Off: the session's choice is off. Viewing / controlling / paused: what the running process reports (a card
 * waiting on top of them keeps the phase and adds the dot). Waiting: a computer card is pending. Idle: on, nothing happening.
 */
export function chipPhase(on: boolean, live: ComputerSessionState | undefined, waiting: boolean): ChipPhase {
  if (!on) return 'off';
  const p = live?.phase;
  if (p === 'viewing' || p === 'controlling' || p === 'paused') return p;
  return waiting ? 'waiting' : 'idle';
}

export const isActivePhase = (p: ChipPhase): p is 'viewing' | 'controlling' | 'paused' => p === 'viewing' || p === 'controlling' || p === 'paused';

/** The split chip's left label. */
export const CHIP_LABEL: Readonly<Record<ChipPhase, string>> = {
  off: 'Computer', idle: 'Computer', waiting: 'Computer', viewing: 'Viewing', controlling: 'Controlling', paused: 'Paused',
};

const PHASE_ARIA: Readonly<Record<ChipPhase, string>> = {
  off: 'off', idle: 'on', waiting: 'waiting for you', viewing: 'viewing', controlling: 'controlling', paused: 'paused',
};

/** The grants, highest level first then by name: the order the chip's tiles and the popover's rows use. */
export function sortedGrants(grants: readonly ComputerGrant[]): ComputerGrant[] {
  return [...grants].sort((a, b) => COMPUTER_LEVELS.indexOf(b.level) - COMPUTER_LEVELS.indexOf(a.level) || a.app.name.localeCompare(b.app.name));
}

/** "Computer control: controlling, Figma click, Preview see" (plan §6.2). */
export function chipAriaLabel(phase: ChipPhase, grants: readonly ComputerGrant[]): string {
  const apps = sortedGrants(grants).map((g) => `${g.app.name} ${LEVEL_WORD[g.level]}`);
  return ['Computer control: ' + PHASE_ARIA[phase], ...(phase === 'off' ? [] : apps)].join(', ');
}

/** "Preview", "Preview and Calendar", "3 apps". */
export function appList(names: readonly string[]): string {
  if (names.length === 0) return 'no apps';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.length} apps`;
}

/** The popover's and the banner's headline for an active phase, in words that never overstate a view-only session. */
export function activeHeadline(phase: 'viewing' | 'controlling' | 'paused', grants: readonly ComputerGrant[]): string {
  if (phase === 'controlling') return 'Claude is controlling your Mac';
  if (phase === 'paused') return 'Paused while you use the Mac';
  return `Claude can see ${appList(sortedGrants(grants).map((g) => g.app.name))}`;
}

/** The banner's line: "This session is controlling your Mac", "Claude can see Preview in this session". */
export function bannerHeadline(phase: 'viewing' | 'controlling' | 'paused', grants: readonly ComputerGrant[]): string {
  if (phase === 'controlling') return 'This session is controlling your Mac';
  if (phase === 'paused') return 'This session is paused while you use the Mac';
  return `Claude can see ${appList(sortedGrants(grants).map((g) => g.app.name))} in this session`;
}

// ---------------------------------------------------------------------------------------------------------------- setup

/**
 * What is left of setup (ARCHITECTURE §5.21 "Setup and Settings"), so the chip and Settings say exactly that — never "Set up computer
 * control first" to someone who is nearly done. Setup is done once the helper holds Screen Recording: main records it the moment it
 * reads the grant, and the test screenshot is optional (still offered). `none`: done. `install`: nothing yet (or something that isn't
 * MuxCode's helper is where it goes). `screenRecording`: the helper is installed or running, and Screen Recording isn't known to be on.
 * `finish`: Screen Recording is on and main hasn't recorded it yet (it does so at once; this is the moment in between).
 */
export type SetupLeft = 'none' | 'install' | 'screenRecording' | 'finish';

export function setupLeft(state: Pick<ComputerState, 'setupDone' | 'helper' | 'screenRecording'> | undefined): SetupLeft {
  if (!state) return 'install';
  if (state.setupDone) return 'none';
  if (state.screenRecording === 'granted') return 'finish';
  const h = state.helper;
  const there = h.install === 'current' || h.install === 'stale' || h.phase === 'ready' || h.phase === 'starting';
  return there ? 'screenRecording' : 'install';
}

/** The chip's and Settings' sentence for what is left (undefined when setup is done). */
export const SETUP_LEFT_TEXT: Readonly<Record<Exclude<SetupLeft, 'none'>, string>> = {
  install: 'Set up computer control first.',
  screenRecording: 'Finish setup: one step left — Screen Recording for the helper.',
  finish: 'Finish setup: Screen Recording is on — one click left.',
};

/** The button that opens setup, by what is left: "Set up…" from nothing, "Finish setup…" once the helper is there. */
export const setupButtonLabel = (left: SetupLeft, long: boolean): string =>
  left === 'install' || left === 'none' ? (long ? 'Set up computer control…' : 'Set up…') : 'Finish setup…';

// ---------------------------------------------------------------------------------------------------------------- misc

/** The level a grant list gives an app (bundle id AND signer, @shared/computer appKey), if any. */
export function grantedLevel(grants: readonly ComputerGrant[], app: Pick<AppRef, 'bundleId' | 'teamId' | 'platform' | 'cdhash'>): ComputerLevel | undefined {
  return grants.find((g) => appKey(g.app) === appKey(app))?.level;
}

/** "3f9a…c21e": the head and tail of a hash, as the activity log shows typed text and screenshots. */
export function shortHash(hex: string): string {
  return hex.length <= 10 ? hex : `${hex.slice(0, 4)}…${hex.slice(-4)}`;
}

/** "4.2 MB". */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------------------------------------------- Settings

/** A standing rule as Settings' Rule menu offers it: asks each session (no rule), allow up to a level without asking, or never. */
export type RuleChoice = 'ask' | ComputerLevel | 'never';

export const RULE_LABEL: Readonly<Record<RuleChoice, string>> = {
  ask: 'Asks each session',
  see: 'View only · without asking',
  click: 'Click · without asking',
  type: 'Full · without asking',
  never: 'Never',
};

export function ruleChoice(rule: ComputerRule | undefined): RuleChoice {
  if (!rule) return 'ask';
  return rule.mode === 'never' ? 'never' : rule.level;
}

/** What computer.setRule takes for a choice. */
export function ruleInput(choice: RuleChoice): ComputerRuleInput {
  if (choice === 'ask') return null;
  if (choice === 'never') return { mode: 'never' };
  return { mode: 'allow', level: choice };
}

/**
 * The built-in never list as Settings shows it: one row per reason, in the owner's words (decision 2's list plus system UI). Total over
 * the built-in reasons, so a new one is a type error until it is listed.
 */
export const NEVER_ROWS: Readonly<Record<Exclude<NeverReason, 'owner'>, string>> = {
  muxcode: 'MuxCode and its helper',
  anthropic: 'Claude and Anthropic’s other apps',
  // In a browser too: its extensions' pages and pop-ups, its saved-password pages and a password manager's button are never clicked
  // (the helper's PageRules; the review's finding 15).
  passwords: 'Password managers and Keychain Access, in a browser too',
  security: 'Security, Touch ID and sign-in prompts',
  systemSettings: 'System Settings',
  systemUi: 'The Dock, Control Center, Notification Center, Spotlight, the screenshot tools',
  installer: 'Installers and the App Store',
  scripting: 'Script Editor, Automator, Shortcuts',
};

/** An activity-log outcome as a word, with its tone. */
export const OUTCOME_WORD: Readonly<Record<ComputerAuditEntry['outcome'], { word: string; tone: 'success' | 'error' | 'warning' | 'neutral' }>> = {
  granted: { word: 'allowed', tone: 'success' },
  denied: { word: 'denied', tone: 'warning' },
  refused: { word: 'refused', tone: 'error' },
  held: { word: 'held', tone: 'warning' },
  done: { word: 'done', tone: 'neutral' },
  stopped: { word: 'stopped', tone: 'warning' },
  screenshot: { word: 'screenshot', tone: 'neutral' },
};

/** "10:42:18": the activity log's time column (epoch ms, local time, 24 h). */
export function clockTime(ts: number): string {
  const d = new Date(ts);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
