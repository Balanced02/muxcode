// Standing per-app rules for computer control (docs/ARCHITECTURE.md §5.21): "allow up to a level without asking" or "never", kept in
// <userData>/computer-rules.json and keyed by the app's bundle id AND team, so a rule for one developer's app never covers an impostor
// that reuses its bundle id. No rule means the app is asked for each session.
//
// Owner decision 1: a rule may allow ANY level of any app that is not on the built-in never list, browsers and terminals included (a
// rule lifts the default ceiling). Refused: a rule for a never-listed app, and an `allow` for an unsigned app (it could not be told from
// an impostor, so it is asked every session). A finance or trading app may have a rule; the UI and the audit log carry the warning.

import { EventEmitter } from 'node:events';
import { COMPUTER_LEVELS, appKey, neverReason, type AppRef, type ComputerLevel, type ComputerRule, type ComputerRuleInput } from '@shared/computer';
import { JsonStore } from '../store/jsonStore';
import { NEVER_REASON_TEXT } from './messages';

export interface RulesFile { version: 1; rules: ComputerRule[] }

export const unsignedRuleMessage = (app: string): string =>
  `${app} isn't signed by a developer, so MuxCode can't tell it from an impostor: it is asked for each session.`;
export const neverRuleMessage = (app: string, why: string): string => `${app} is never available to Claude (${why}).`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/;
const TEAM_ID = /^[A-Z0-9]{10}$/;
const CDHASH = /^[0-9A-Fa-f]{40}$/;

/** An AppRef from the renderer or the file, cleaned: a bundle id, a team (or null for Apple's own apps and unsigned ones), a name. */
export function cleanAppRef(v: unknown): AppRef | undefined {
  if (!isObj(v)) return undefined;
  if (typeof v.bundleId !== 'string' || !BUNDLE_ID.test(v.bundleId)) return undefined;
  const teamId = v.teamId === null || v.teamId === undefined ? null : typeof v.teamId === 'string' && TEAM_ID.test(v.teamId) ? v.teamId : undefined;
  if (teamId === undefined) return undefined;
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 120) : v.bundleId;
  const ref: AppRef = { bundleId: v.bundleId, teamId, name };
  if (typeof v.platform === 'boolean') ref.platform = v.platform;
  if (typeof v.signed === 'boolean') ref.signed = v.signed;
  // The cdhash names an app that is neither Apple's nor a team's (@shared/computer appKey); a malformed one is dropped, not guessed.
  if (teamId === null && ref.platform === false && typeof v.cdhash === 'string' && CDHASH.test(v.cdhash)) ref.cdhash = v.cdhash.toLowerCase();
  return ref;
}

function cleanRule(v: unknown): ComputerRule | undefined {
  if (!isObj(v)) return undefined;
  const app = cleanAppRef(v.app);
  if (!app) return undefined;
  if (v.mode === 'never') return { app, mode: 'never' };
  if (v.mode === 'allow' && typeof v.level === 'string' && (COMPUTER_LEVELS as readonly string[]).includes(v.level)) {
    return { app, mode: 'allow', level: v.level as ComputerLevel };
  }
  return undefined;
}

export function migrateRules(raw: unknown): RulesFile {
  const list = isObj(raw) && Array.isArray(raw.rules) ? raw.rules : [];
  const seen = new Set<string>();
  const rules: ComputerRule[] = [];
  for (const r of list) {
    const rule = cleanRule(r);
    if (!rule || seen.has(appKey(rule.app))) continue;
    seen.add(appKey(rule.app));
    rules.push(rule);
  }
  return { version: 1, rules };
}

export class ComputerRules extends EventEmitter {
  private readonly store: JsonStore<RulesFile>;

  constructor(o: { path: string; debounceMs?: number }) {
    super();
    this.store = new JsonStore<RulesFile>({ path: o.path, defaults: () => ({ version: 1, rules: [] }), migrate: migrateRules, debounceMs: o.debounceMs });
  }

  load(): Promise<RulesFile> {
    return this.store.load();
  }

  list(): ComputerRule[] {
    return this.store.get().rules.map((r) => ({ ...r, app: { ...r.app } }));
  }

  /** The rule for exactly this app (bundle id and team). */
  get(app: Pick<AppRef, 'bundleId' | 'teamId'>): ComputerRule | undefined {
    const key = appKey(app);
    return this.store.get().rules.find((r) => appKey(r.app) === key);
  }

  /** The owner's never entries, by bundle id (whatever the team: never is the stricter reading). */
  ownerNever(): Set<string> {
    return new Set(this.store.get().rules.filter((r) => r.mode === 'never').map((r) => r.app.bundleId));
  }

  /** Sets or clears (null) the rule for an app. Throws the sentence the owner reads for a refused rule. */
  set(appInput: unknown, input: ComputerRuleInput | unknown): ComputerRule[] {
    const app = cleanAppRef(appInput);
    if (!app) throw new Error('That is not an app MuxCode knows.');
    let rule: ComputerRule | undefined;
    if (input === null || input === undefined) {
      rule = undefined;
    } else if (isObj(input) && input.mode === 'never') {
      rule = { app, mode: 'never' };
    } else if (isObj(input) && input.mode === 'allow' && typeof input.level === 'string' && (COMPUTER_LEVELS as readonly string[]).includes(input.level)) {
      rule = cleanRule({ app, mode: 'allow', level: input.level });
    } else {
      throw new Error('A rule is allow with a level, never, or none.');
    }
    // Only the built-in list is checked here: the owner's own never entries are what this very call may be changing.
    const builtIn = neverReason(app.bundleId);
    if (builtIn && rule) throw new Error(neverRuleMessage(app.name, NEVER_REASON_TEXT[builtIn]));
    if (rule?.mode === 'allow' && app.signed === false) throw new Error(unsignedRuleMessage(app.name));
    const key = appKey(app);
    this.store.update((file) => {
      const rest = file.rules.filter((r) => appKey(r.app) !== key);
      return { version: 1, rules: rule ? [...rest, rule] : rest };
    });
    this.emit('changed', this.list());
    return this.list();
  }

  flush(): Promise<void> {
    return this.store.flush();
  }
}
