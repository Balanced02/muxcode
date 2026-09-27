// The per-call guard of computer control (docs/ARCHITECTURE.md §5.21): which decision a computer tool call gets, before the helper is
// asked for anything. Pure: every fact it needs is passed in, so the decision table is unit-tested row by row
// (tests/unit/main/computer/guard.test.ts). ComputerService.call runs it and acts on the answer.
//
// Order matters; the first failure is the answer:
//   1. feature   computer control on, set up, the helper ready and new enough, Screen Recording for the screen tools
//   2. mode      plan mode allows looking only
//   3. lock      click and type need the one-session lock (viewing never holds it, owner decision 5)
//   4. never     a never-listed app — or one inside a never-listed app's bundle — is refused at every mode, rule and grant, and no
//                card is ever shown for it; so is an app with no Dock presence (a menu bar extra, an agent, a prompt host:
//                LSUIElement, LSBackgroundOnly, running as an accessory)
//   5. ceiling   the DEFAULT ceiling (browsers see, terminals/IDEs click) caps a card and a session without a rule or bypass mode; a
//                standing rule or bypass mode lifts it (owner decision 1)
//   6. grant     the session's grant, else a standing rule, else bypass mode, else NOT_ALLOWED / LEVEL_TOO_LOW (or the card, for
//                request_access). A grant bypass mode gave counts only while the session is in bypass mode, and one a rule gave only
//                while that rule still allows as much (liveGrant): neither outlives what gave it (security review)
// The owner-activity pause and the input rails (password fields, secure input, system combos) are the click/type phases' (C, D).

import {
  COMPUTER_LEVELS, COMPUTER_TOOL_LEVEL, appKey, appPolicy, levelAtLeast,
  type AppPolicy, type AppRef, type ComputerGrant, type ComputerLevel, type ComputerRule, type ComputerToolName, type NeverReason,
} from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import {
  COMPUTER_OFF, HELPER_TOO_OLD, HELPER_UNAVAILABLE, LOCK_HELD, NO_SCREEN_RECORDING, NOT_SET_UP, PLAN_MODE, appBackground, appNever, ceilingReached,
  levelNotAvailable, levelTooLow, notAllowed,
} from './messages';

/**
 * The most any grant reaches in this version: view only. Click (Phase C) and type (Phase D) come next, and never while
 * `ComputerState.fuses` is open (owner decision 3; a packaged build closes them, build/fuses.cjs).
 */
export const MAX_LEVEL: ComputerLevel = 'see';

export const minLevel = (a: ComputerLevel, b: ComputerLevel): ComputerLevel =>
  COMPUTER_LEVELS[Math.min(COMPUTER_LEVELS.indexOf(a), COMPUTER_LEVELS.indexOf(b))]!;

/** The levels a card offers for an app: from see up to the default ceiling, and no further than this version can act. */
export function offeredLevels(policy: AppPolicy): ComputerLevel[] {
  const top = minLevel(policy.ceiling?.level ?? 'type', MAX_LEVEL);
  return COMPUTER_LEVELS.slice(0, COMPUTER_LEVELS.indexOf(top) + 1);
}

/** Tools that take the one-session lock: acting, not looking (owner decision 5). */
export function needsLock(tool: ComputerToolName): boolean {
  const need = COMPUTER_TOOL_LEVEL[tool];
  return need === 'click' || need === 'type';
}

/** Tools that read the screen, and so need the helper's Screen Recording grant. */
export const SCREEN_TOOLS: ReadonlySet<ComputerToolName> = new Set(['screenshot']);

export type GuardRefusal = { ok: false; code: GuardCode; text: string; isError: boolean; never?: NeverReason };
export type GuardCode = 'COMPUTER_OFF' | 'NOT_SET_UP' | 'HELPER_UNAVAILABLE' | 'HELPER_TOO_OLD' | 'NO_SCREEN_RECORDING' | 'PLAN_MODE'
  | 'LOCK_HELD' | 'APP_NEVER' | 'APP_BACKGROUND' | 'CEILING' | 'LEVEL_NOT_AVAILABLE' | 'NOT_ALLOWED' | 'LEVEL_TOO_LOW';

const refuse = (code: GuardCode, text: string, extra: Partial<GuardRefusal> = {}): GuardRefusal => ({ ok: false, code, text, isError: true, ...extra });

// ---------------------------------------------------------------------------------------------- 1–3: before any app is named

export interface FeatureFacts {
  enabled: boolean;                 // settings.computerControl
  setupDone: boolean;               // settings.computerSetupDone
  helperReady: boolean;
  /** The helper answers every VIEW_FEATURES method. */
  helperCurrent: boolean;
  screenRecording: 'granted' | 'denied' | 'unknown';
  mode: PermissionMode;
  /** The session the call is from, and the lock's holder (a click/type session), if any. */
  conversationId: string;
  lockHolder?: string;
}

/** Steps 1–3. `asked` is request_access's level (plan mode lets a session ask to see, nothing more). */
export function checkCall(tool: ComputerToolName, f: FeatureFacts, asked?: ComputerLevel): GuardRefusal | undefined {
  if (!f.enabled) return refuse('COMPUTER_OFF', COMPUTER_OFF);
  if (!f.setupDone) return refuse('NOT_SET_UP', NOT_SET_UP);
  if (!f.helperReady) return refuse('HELPER_UNAVAILABLE', HELPER_UNAVAILABLE);
  if (!f.helperCurrent) return refuse('HELPER_TOO_OLD', HELPER_TOO_OLD);
  if (SCREEN_TOOLS.has(tool) && f.screenRecording !== 'granted') return refuse('NO_SCREEN_RECORDING', NO_SCREEN_RECORDING);
  if (f.mode === 'plan') {
    const need = COMPUTER_TOOL_LEVEL[tool];
    const looking = tool === 'request_access' ? asked === 'see' : need === null || need === 'see';
    if (!looking || tool === 'open_app') return refuse('PLAN_MODE', PLAN_MODE);
  }
  if (needsLock(tool) && f.lockHolder !== undefined && f.lockHolder !== f.conversationId) return refuse('LOCK_HELD', LOCK_HELD);
  return undefined;
}

// ---------------------------------------------------------------------------------------------- 4–6: an app

/**
 * An app as the helper reports it, with what the guard needs to know about it. `regular` is false for an app with no Dock presence
 * (resolveApp reads it from the running app, else from its Info.plist); undefined or null when unknown (every app `apps` lists is regular).
 * `enclosing`: the bundle ids of the apps its bundle sits inside, outermost first — an app inside a never-listed one is never-listed.
 */
export interface TargetApp { ref: AppRef; category: string | null; signed: boolean; regular?: boolean | null; enclosing?: readonly string[] }

export interface AppFacts {
  app: TargetApp;
  /** The owner's own never entries (bundle ids, any team). */
  ownerNever: ReadonlySet<string>;
  /** The session's grants, by appKey. */
  grants: ReadonlyMap<string, ComputerGrant>;
  /** The standing rule for exactly this app (bundle id AND team), if any. */
  rule?: ComputerRule;
  mode: PermissionMode;
}

export type GrantDecision =
  | { ok: true; level: ComputerLevel; by: ComputerGrant['by'] | 'session'; policy: AppPolicy }
  | GuardRefusal;

/** Steps 4 and 5 for any use of an app: never, then (for a level a card would have to offer) the default ceiling. */
export function checkApp(app: TargetApp, ownerNever: ReadonlySet<string>): { policy: AppPolicy } | GuardRefusal {
  // An app inside a never-listed app's bundle (a password manager's menu bar extra or login item) is never-listed with it (CC-SEC-1).
  const policy = appPolicy(app.ref.bundleId, app.category, ownerNever, app.enclosing);
  if (policy.never) return refuse('APP_NEVER', appNever(app.ref.name, policy.never), { never: policy.never });
  // What list_apps shows is what Claude may ask for: the system's prompt hosts and menu bar extras live behind it (security review).
  if (app.regular === false) return refuse('APP_BACKGROUND', appBackground(app.ref.name));
  return { policy };
}

/** A standing rule counts only for a signed app: an unsigned one is asked every session (it can't be told from an impostor). */
function ruleLevel(f: Pick<AppFacts, 'rule' | 'app'>): ComputerLevel | undefined {
  if (!f.rule || f.rule.mode !== 'allow' || !f.app.signed) return undefined;
  return f.rule.level;
}

/**
 * Whether a session grant still stands. The owner's and the phone's stand until taken back; bypass mode's only while the session is in
 * bypass mode (leaving it brings the cards back, as the CLI's own prompts come back); a rule's only while the rule for exactly this app
 * still allows at least that level. ComputerService drops a grant that no longer stands (and audits it); the guard never counts one.
 */
export function grantStands(g: ComputerGrant, f: Pick<AppFacts, 'mode' | 'rule' | 'app'>): boolean {
  if (g.by === 'bypass') return f.mode === 'bypassPermissions';
  if (g.by === 'rule') return levelAtLeast(ruleLevel(f), g.level);
  return true;
}

/** The session's grant for the app, if it still stands. */
function liveGrant(f: AppFacts): ComputerGrant | undefined {
  const g = f.grants.get(appKey(f.app.ref));
  return g && grantStands(g, f) ? g : undefined;
}

/**
 * Steps 4–6 for a tool that needs `need` of the app. Passes on the session's grant, else on a standing rule (recorded as a grant by
 * 'rule'), else in bypass mode (recorded by 'bypass'); a rule and bypass mode both lift the default ceiling (owner decision 1).
 */
export function decideUse(tool: string, need: ComputerLevel, f: AppFacts): GrantDecision {
  const checked = checkApp(f.app, f.ownerNever);
  if ('ok' in checked) return checked;
  const { policy } = checked;
  const name = f.app.ref.name;
  if (!levelAtLeast(MAX_LEVEL, need)) return refuse('LEVEL_NOT_AVAILABLE', levelNotAvailable(need));
  const have = liveGrant(f)?.level;
  if (levelAtLeast(have, need)) return { ok: true, level: have!, by: 'session', policy };
  const ruled = ruleLevel(f);
  if (levelAtLeast(ruled, need)) return { ok: true, level: minLevel(ruled!, MAX_LEVEL), by: 'rule', policy };
  if (f.mode === 'bypassPermissions' && f.app.signed) return { ok: true, level: need, by: 'bypass', policy };
  if (have) return refuse('LEVEL_TOO_LOW', levelTooLow(name, have, tool, need));
  return refuse('NOT_ALLOWED', notAllowed(name));
}

export type AccessDecision =
  | { kind: 'already'; level: ComputerLevel; policy: AppPolicy }
  | { kind: 'grant'; level: ComputerLevel; by: 'rule' | 'bypass'; policy: AppPolicy }
  | { kind: 'ask'; options: ComputerLevel[]; asked: ComputerLevel; policy: AppPolicy }
  | GuardRefusal;

/**
 * request_access {app, level}: already covered → nothing to do; a rule or bypass mode → granted with no card; else the card, which
 * offers from see up to the default ceiling. Asking above the default ceiling with no rule and no bypass is CEILING (a rule lifts it).
 */
export function decideAccess(asked: ComputerLevel, f: AppFacts): AccessDecision {
  const checked = checkApp(f.app, f.ownerNever);
  if ('ok' in checked) return checked;
  const { policy } = checked;
  if (!levelAtLeast(MAX_LEVEL, asked)) return refuse('LEVEL_NOT_AVAILABLE', levelNotAvailable(asked));
  const have = liveGrant(f)?.level;
  if (levelAtLeast(have, asked)) return { kind: 'already', level: have!, policy };
  const ruled = ruleLevel(f);
  if (levelAtLeast(ruled, asked)) return { kind: 'grant', level: minLevel(ruled!, MAX_LEVEL), by: 'rule', policy };
  if (f.mode === 'bypassPermissions' && f.app.signed) return { kind: 'grant', level: asked, by: 'bypass', policy };
  if (policy.ceiling && !levelAtLeast(policy.ceiling.level, asked)) return refuse('CEILING', ceilingReached(f.app.ref.name, policy.ceiling));
  return { kind: 'ask', options: offeredLevels(policy), asked, policy };
}
