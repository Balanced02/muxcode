// First launch (DESIGN §6.5) and the sign-in dialog flow (accounts.beginLogin → login.changed → Name this account).
// Two stores: `useSetupStore` (discover → import → connect, then setup.completeOnboarding) and `useSignInStore` (the one
// SignInDialog App mounts). Pure helpers (alias validation, import defaults, labels) are exported for views and tests.
// Nothing here advances or closes a step by itself: the step, scan and drafts are mirrored into sessionStorage so a renderer reload
// resumes where the user was, and an account whose Name this account step was lost (reload, crash, restart) carries
// Account.needsNaming in main until the user answers it (pendingNamingAccount, SignInDialog namingAccountId).

import { create } from 'zustand';
import type { Account, AccountId, AccountOrigin, ScanCandidate, ScanResult, ShellAliasInfo } from '@shared/models';
import type { LoginAttemptInfo, ShellAliasPreview } from '@shared/ipc';
import { ALIAS_RE } from '@shared/accounts';
import { candidateKeyOf, providerOf } from '@shared/providers';
import { api, errorMessage } from '../lib/api';
import { onMuxEventType } from '../lib/events';
import { useAccountsStore } from './accountsStore';
import { useAppStore } from './appStore';

// ---- pure helpers ---------------------------------------------------------------------------------------------------

/** `/Users/alex/.claude-work` → `~/.claude-work` (display only; never pass the result to main). */
export function tildify(path: string | undefined | null, home: string | undefined): string {
  if (!path) return '';
  if (!home) return path;
  const h = home.replace(/\/+$/, '');
  if (path === h) return '~';
  return path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

/** Keeps the start and the end of a long path: `/Applications/MuxCode.app/…/claude`. */
export function middleEllipsis(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.ceil((max - 1) * 0.45);
  const head = max - 1 - tail;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

export const ALIAS_EXAMPLES = ['claude', 'claude-work', 'claude-personal', 'claude-client'] as const;
/** Name this account's example chips for a Grok account (§5.6: `grok` for the default home, `grok-<slug>` otherwise). */
export const GROK_ALIAS_EXAMPLES = ['grok', 'grok-work', 'grok-personal', 'grok-client'] as const;
/** Name this account's example chips for a Copilot account. No shell alias, same as Grok. */
export const COPILOT_ALIAS_EXAMPLES = ['copilot', 'copilot-work', 'copilot-personal', 'copilot-client'] as const;
/** Name this account's example chips for a Codex account. No shell alias, same as Grok. */
export const CODEX_ALIAS_EXAMPLES = ['codex', 'codex-work', 'codex-personal', 'codex-client'] as const;

/**
 * Alias rule (ARCHITECTURE §2b ALIAS_RE + uniqueness). Returns the error text, or undefined when valid.
 * `taken` holds the aliases of every *other* account (or selected import) the alias must not collide with.
 */
export function validateAlias(alias: string, taken: Iterable<string> = []): string | undefined {
  if (alias.length === 0) return 'Enter an alias';
  if (alias.length > 32) return 'Use at most 32 characters';
  if (!ALIAS_RE.test(alias)) {
    if (/[A-Z]/.test(alias) && ALIAS_RE.test(alias.toLowerCase())) return 'Use lowercase letters';
    if (alias.startsWith('-')) return 'Start with a letter or a number';
    return 'Use lowercase letters, numbers and dashes only';
  }
  for (const t of taken) if (t === alias) return `${alias} is already used by another account`;
  return undefined;
}

/** Mirrors main's `isValidEmailHint` (LoginRunner): no whitespace/control characters, one `@`, no leading `-`, ≤ 320 characters. */
const EMAIL_HINT_RE = /^[^\s\x00-\x1f\x7f@-][^\s\x00-\x1f\x7f@]*@[^\s\x00-\x1f\x7f@]+$/;

/** Error text for the optional sign-in email hint (checked on the trimmed value), or undefined when it is empty or usable. */
export function emailHintError(hint: string): string | undefined {
  const h = hint.trim();
  if (!h) return undefined;
  return h.length <= 320 && EMAIL_HINT_RE.test(h) ? undefined : 'Enter a full email address, or leave this empty';
}

/** Statuses whose profile can run sessions as they are (they may still carry warnings). */
const WORKING_STATUSES: ReadonlySet<ScanCandidate['status']> = new Set(['ready', 'plaintext_credentials']);

/** Whether the Import toggle may be switched on at all. An `error` candidate (e.g. an alias to `~/.claude`, TF 1.3) cannot. */
export function canImport(c: ScanCandidate): boolean {
  return c.status !== 'error';
}

/**
 * Import toggle default (B eXacd generalised): on for working profiles, including ones already imported; off for duplicates,
 * profiles that need sign-in, an API key override (it would bill the key, not the subscription) and errors.
 */
export function defaultImport(c: ScanCandidate): boolean {
  if (!canImport(c)) return false;
  if (c.alreadyImportedAccountId) return true;
  if (c.duplicateOfKey || c.status === 'duplicate') return false;
  return WORKING_STATUSES.has(c.status) && c.exists;
}

export interface ImportDraft {
  key: string;
  alias: string;
  import: boolean;
}

/** Initial drafts for a scan: proposed alias + defaultImport, keyed by candidate key. */
export function importDefaults(scan: Pick<ScanResult, 'candidates'>): Record<string, ImportDraft> {
  return Object.fromEntries(scan.candidates.map((c) => [c.key, { key: c.key, alias: c.proposedAlias, import: defaultImport(c) }]));
}

/**
 * Alias errors for the drafts that will be imported. An alias must match ALIAS_RE and be unique among the selected drafts and the
 * accounts that stay as they are (accounts not re-imported by a selected draft).
 */
export function draftErrors(
  drafts: Record<string, ImportDraft>, candidates: ScanCandidate[], accounts: Pick<Account, 'id' | 'alias' | 'configDir' | 'provider'>[],
): Record<string, string> {
  const selected = candidates.filter((c) => drafts[c.key]?.import);
  const reimported = new Set<string>();
  for (const c of selected) {
    const acc = c.alreadyImportedAccountId ?? accounts.find((a) => candidateKeyOf(a) === c.key)?.id;
    if (acc) reimported.add(acc);
  }
  const kept = accounts.filter((a) => !reimported.has(a.id)).map((a) => a.alias);
  const errors: Record<string, string> = {};
  for (const c of selected) {
    const alias = drafts[c.key]!.alias;
    const others = selected.filter((o) => o.key !== c.key).map((o) => drafts[o.key]!.alias);
    const err = validateAlias(alias, [...others, ...kept]);
    if (err) errors[c.key] = err;
  }
  return errors;
}

/** "Default profile · ~/.claude", "alias claude-work in ~/.zshrc", "~/.claude-ops · found on disk"; a Grok home "Default Grok home · ~/.grok". */
export function originLabel(c: Pick<ScanCandidate, 'origins' | 'configDir' | 'provider'>, home: string | undefined): string {
  if (providerOf(c) === 'grok') return c.configDir === null ? 'Default Grok home · ~/.grok' : `${tildify(c.configDir, home)} · Grok home`;
  if (providerOf(c) === 'copilot') return c.configDir === null ? 'Default Copilot home · ~/.copilot' : `${tildify(c.configDir, home)} · Copilot home`;
  if (providerOf(c) === 'codex') return c.configDir === null ? 'Default Codex home · ~/.codex' : `${tildify(c.configDir, home)} · Codex home`;
  const alias = c.origins.find((o): o is Extract<AccountOrigin, { kind: 'shellAlias' }> => o.kind === 'shellAlias');
  if (c.configDir === null || c.origins.some((o) => o.kind === 'default')) return 'Default profile · ~/.claude';
  if (alias) return `alias ${alias.aliasName} in ${tildify(alias.file, home)}`;
  if (c.origins.some((o) => o.kind === 'createdByApp')) return `${tildify(c.configDir, home)} · added by MuxCode`;
  return `${tildify(c.configDir, home)} · found on disk`;
}

export type CandidateTone = 'success' | 'warning' | 'neutral' | 'error';

/** Status chip for a candidate (discovery rows say "Found", import cards say "Connected"). */
export function candidateStatus(
  c: ScanCandidate, candidates: ScanCandidate[], proposedAliasOf?: (key: string) => string | undefined,
): { label: string; tone: CandidateTone; found: boolean } {
  if (c.duplicateOfKey || c.status === 'duplicate') {
    const of = c.duplicateOfKey ? (proposedAliasOf?.(c.duplicateOfKey) ?? candidates.find((x) => x.key === c.duplicateOfKey)?.proposedAlias) : undefined;
    return { label: of ? `Duplicate of ${of}` : 'Duplicate', tone: 'neutral', found: false };
  }
  switch (c.status) {
    case 'ready':
      return { label: 'Connected', tone: 'success', found: true };
    case 'plaintext_credentials':
      return { label: 'Plaintext credentials', tone: 'warning', found: true };
    case 'subscription_overridden':
      return { label: 'API key override', tone: 'warning', found: true };
    case 'needs_signin':
      return { label: 'Needs sign-in', tone: 'warning', found: false };
    case 'error':
    default:
      return { label: 'Error', tone: 'error', found: false };
  }
}

/** "Max 20x · 212 sessions". */
export function candidateMeta(c: Pick<ScanCandidate, 'planLabel' | 'sessionCount'>): string {
  const parts: string[] = [];
  if (c.planLabel) parts.push(c.planLabel);
  if (c.sessionCount > 0) parts.push(`${c.sessionCount} ${c.sessionCount === 1 ? 'session' : 'sessions'}`);
  return parts.join(' · ');
}

/** Accounts connected outside the scan (e.g. signed in during onboarding): no candidate has their config dir (of their provider). */
export function accountsOutsideScan<A extends Pick<Account, 'id' | 'configDir' | 'provider'>>(accounts: A[], candidates: ScanCandidate[]): A[] {
  const keys = new Set(candidates.map((c) => c.key));
  const ids = new Set(candidates.map((c) => c.alreadyImportedAccountId).filter(Boolean));
  return accounts.filter((a) => !keys.has(candidateKeyOf(a)) && !ids.has(a.id));
}

// ---- onboarding store -----------------------------------------------------------------------------------------------

export type OnboardingStep = 'discover' | 'import' | 'connect';
export const ONBOARDING_STEPS: readonly OnboardingStep[] = ['discover', 'import', 'connect'];
export type ScanStatus = 'idle' | 'scanning' | 'ready' | 'error';

export interface SetupState {
  step: OnboardingStep;
  scanStatus: ScanStatus;
  scan?: ScanResult;
  scanError?: string;
  /** The current scan's checkmarks were revealed once (DiscoveryStep shows them at once afterwards, also after a reload). */
  scanRevealed: boolean;
  drafts: Record<string, ImportDraft>;
  /** Draft fields the user changed; a rescan keeps those and refreshes the untouched defaults. */
  edited: Record<string, { alias?: boolean; import?: boolean }>;
  advancedOpen: boolean;
  importing: boolean;
  importError?: string;
  finishing: boolean;
  finishError?: string;
  /** Set by a successful finish(); the next visit to #/onboarding (e.g. "run setup again") starts over. */
  completed: boolean;

  /** setup.scan. Runs once unless `force` (Rescan); a newer scan wins over an older one. */
  startScan(o?: { force?: boolean }): Promise<void>;
  setStep(step: OnboardingStep): void;
  markScanRevealed(): void;
  /** Continue from discovery: the import step when anything was detected, else straight to connect. */
  continueFromDiscovery(): void;
  setAdvancedOpen(open: boolean): void;
  setAlias(key: string, alias: string): void;
  setImport(key: string, on: boolean): void;
  /** setup.importCandidates for the selected drafts, then the connect step. Resolves false when nothing was imported. */
  importSelected(): Promise<boolean>;
  /** Imports one candidate on its own (the "Sign in" action on a needs-sign-in card); resolves with its account id. */
  importOne(key: string): Promise<AccountId | undefined>;
  /** setup.completeOnboarding + settings.onboardingComplete; the view navigates home when it resolves true. */
  finish(): Promise<boolean>;
  reset(): void;
}

const initialSetup = {
  step: 'discover' as OnboardingStep,
  scanStatus: 'idle' as ScanStatus,
  scan: undefined as ScanResult | undefined,
  scanError: undefined,
  scanRevealed: false,
  drafts: {} as Record<string, ImportDraft>,
  edited: {} as Record<string, { alias?: boolean; import?: boolean }>,
  advancedOpen: false,
  importing: false,
  importError: undefined,
  finishing: false,
  finishError: undefined,
  completed: false,
};

// ---- resume after a reload (sessionStorage) -------------------------------------------------------------------------

/**
 * sessionStorage key of the onboarding progress. It survives a renderer reload (dev HMR, crash recovery, ⌘R) but not a new window
 * or an app restart, where the flow starts over with a fresh scan. A sign-in that already created its account resumes from main
 * instead (Account.needsNaming, see pendingNamingAccount).
 */
export const ONBOARDING_STORAGE_KEY = 'muxcode.onboarding';

/** What a reload keeps: the step, the scan it is based on, the per-candidate drafts and whether the checkmarks were shown. */
export interface OnboardingSnapshot {
  version: 1;
  step: OnboardingStep;
  scan?: ScanResult;
  scanRevealed: boolean;
  drafts: Record<string, ImportDraft>;
  edited: Record<string, { alias?: boolean; import?: boolean }>;
  advancedOpen: boolean;
}

function sessionStore(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parses a stored snapshot leniently; undefined when it is missing, unreadable or from another version. */
export function parseOnboardingSnapshot(raw: string | null | undefined): OnboardingSnapshot | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(v) || v.version !== 1 || !ONBOARDING_STEPS.includes(v.step as OnboardingStep)) return undefined;
  const s = v.scan;
  const scan = isRecord(s) && Array.isArray(s.candidates) && isRecord(s.binary) && isRecord(s.git) && Array.isArray(s.recentRepos)
    && Array.isArray(s.orphanKeychainServices) && (s.candidates as unknown[]).every((c) => isRecord(c) && typeof c.key === 'string')
    ? (s as unknown as ScanResult)
    : undefined;
  // Drafts only for candidates of that scan, and every candidate has one (the import cards read them unconditionally).
  const drafts = scan ? importDefaults(scan) : {};
  const edited: OnboardingSnapshot['edited'] = {};
  if (scan && isRecord(v.drafts)) {
    const e = isRecord(v.edited) ? v.edited : {};
    for (const c of scan.candidates) {
      const d = v.drafts[c.key];
      if (!isRecord(d)) continue;
      drafts[c.key] = {
        key: c.key,
        alias: typeof d.alias === 'string' ? d.alias : drafts[c.key]!.alias,
        import: typeof d.import === 'boolean' ? d.import && canImport(c) : drafts[c.key]!.import,
      };
      const ed = e[c.key];
      if (isRecord(ed) && (ed.alias === true || ed.import === true)) {
        edited[c.key] = { ...(ed.alias === true ? { alias: true } : {}), ...(ed.import === true ? { import: true } : {}) };
      }
    }
  }
  // The import step lists the scan's candidates: without the scan, go back to the check (it scans again).
  const step = v.step === 'import' && !scan ? 'discover' : (v.step as OnboardingStep);
  return { version: 1, step, scan, scanRevealed: !!scan && v.scanRevealed === true, drafts, edited, advancedOpen: v.advancedOpen === true };
}

export function readOnboardingSnapshot(storage: Pick<Storage, 'getItem'> | undefined = sessionStore()): OnboardingSnapshot | undefined {
  try {
    return parseOnboardingSnapshot(storage?.getItem(ONBOARDING_STORAGE_KEY));
  } catch {
    return undefined;
  }
}

/** Stores the resumable part of the state, or removes it once the flow finished or is back at its start. */
export function writeOnboardingSnapshot(
  s: Pick<SetupState, 'step' | 'scan' | 'scanRevealed' | 'drafts' | 'edited' | 'advancedOpen' | 'completed'>,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = sessionStore(),
): void {
  if (!storage) return;
  try {
    if (s.completed || (s.step === 'discover' && !s.scan)) {
      storage.removeItem(ONBOARDING_STORAGE_KEY);
      return;
    }
    const snapshot: OnboardingSnapshot = {
      version: 1, step: s.step, scan: s.scan, scanRevealed: s.scanRevealed, drafts: s.drafts, edited: s.edited, advancedOpen: s.advancedOpen,
    };
    storage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    /* storage unavailable or full: this run only */
  }
}

/** The initial onboarding state: a fresh flow, or the snapshot a reload left behind (its scan counts as done). */
function restoredSetup(): Partial<typeof initialSetup> {
  const snap = readOnboardingSnapshot();
  if (!snap) return {};
  return {
    step: snap.step, scan: snap.scan, scanStatus: snap.scan ? 'ready' : 'idle', scanRevealed: snap.scanRevealed, drafts: snap.drafts,
    edited: snap.edited, advancedOpen: snap.advancedOpen,
  };
}

let scanSeq = 0;

function markOnboardingComplete(): void {
  const app = useAppStore.getState();
  if (!app.settings) return;
  const settings = { ...app.settings, onboardingComplete: true };
  useAppStore.setState({ settings, appInfo: app.appInfo ? { ...app.appInfo, settings } : undefined });
}

export const useSetupStore = create<SetupState>()((set, get) => ({
  ...initialSetup,
  ...restoredSetup(),

  async startScan(o = {}) {
    if (!o.force && (get().scanStatus === 'scanning' || get().scanStatus === 'ready')) return;
    const seq = ++scanSeq;
    set({ scanStatus: 'scanning', scanError: undefined });
    try {
      const scan = await api.setup.scan();
      if (seq !== scanSeq) return;
      // A rescan keeps the user's edits for candidates that are still there; untouched fields follow the new result (e.g. a
      // profile signed in from a terminal meanwhile turns Import on).
      const { drafts: prev, edited } = get();
      const drafts = importDefaults(scan);
      for (const c of scan.candidates) {
        const p = prev[c.key];
        const e = edited[c.key];
        if (!p || !e) continue;
        drafts[c.key] = {
          key: c.key,
          alias: e.alias ? p.alias : drafts[c.key]!.alias,
          import: e.import ? p.import && canImport(c) : drafts[c.key]!.import,
        };
      }
      set({ scan, drafts, scanStatus: 'ready', scanRevealed: false });
    } catch (err) {
      if (seq !== scanSeq) return;
      set({ scanStatus: 'error', scanError: errorMessage(err) });
    }
  },

  setStep(step) {
    set({ step, importError: undefined, finishError: undefined });
  },

  markScanRevealed() {
    if (!get().scanRevealed) set({ scanRevealed: true });
  },

  continueFromDiscovery() {
    const hasCandidates = (get().scan?.candidates.length ?? 0) > 0;
    get().setStep(hasCandidates ? 'import' : 'connect');
  },

  setAdvancedOpen(advancedOpen) {
    set({ advancedOpen });
  },

  setAlias(key, alias) {
    const d = get().drafts[key];
    if (!d) return;
    const edited = { ...get().edited, [key]: { ...get().edited[key], alias: true } };
    set({ drafts: { ...get().drafts, [key]: { ...d, alias } }, edited, importError: undefined });
  },

  setImport(key, on) {
    const d = get().drafts[key];
    const c = get().scan?.candidates.find((x) => x.key === key);
    if (!d || !c || (on && !canImport(c))) return;
    const edited = { ...get().edited, [key]: { ...get().edited[key], import: true } };
    set({ drafts: { ...get().drafts, [key]: { ...d, import: on } }, edited, importError: undefined });
  },

  async importSelected() {
    const { scan, drafts, importing } = get();
    if (!scan || importing) return false;
    const accounts = useAccountsStore.getState().accounts;
    if (Object.keys(draftErrors(drafts, scan.candidates, accounts)).length > 0) return false;
    const selection = scan.candidates.filter((c) => drafts[c.key]?.import).map((c) => ({ key: c.key, alias: drafts[c.key]!.alias }));
    if (selection.length === 0) {
      set({ step: 'connect', importError: undefined });
      return false;
    }
    set({ importing: true, importError: undefined });
    try {
      const all = await api.setup.importCandidates(selection);
      useAccountsStore.getState().applyAccounts(all);
      set({ importing: false, step: 'connect' });
      return true;
    } catch (err) {
      set({ importing: false, importError: errorMessage(err) });
      return false;
    }
  },

  async importOne(key) {
    const { scan, drafts, importing } = get();
    const c = scan?.candidates.find((x) => x.key === key);
    const d = drafts[key];
    if (importing || !c || !d || !canImport(c)) return undefined;
    const others = useAccountsStore.getState().accounts.filter((a) => (a.configDir ?? '<default>') !== key && a.id !== c.alreadyImportedAccountId);
    const err = validateAlias(d.alias, others.map((a) => a.alias));
    if (err) {
      set({ importError: `${d.alias || 'This account'}: ${err}` });
      return undefined;
    }
    set({ importing: true, importError: undefined });
    try {
      const all = await api.setup.importCandidates([{ key, alias: d.alias }]);
      useAccountsStore.getState().applyAccounts(all);
      const account = all.find((a) => (a.configDir ?? '<default>') === key);
      // It is imported now: keep it selected so "Use these accounts" does not look like it drops it.
      set({
        importing: false,
        drafts: { ...get().drafts, [key]: { ...(get().drafts[key] ?? d), import: true } },
        edited: { ...get().edited, [key]: { ...get().edited[key], import: true } },
      });
      return account?.id;
    } catch (e) {
      set({ importing: false, importError: errorMessage(e) });
      return undefined;
    }
  },

  async finish() {
    if (get().finishing) return false;
    set({ finishing: true, finishError: undefined });
    try {
      await api.setup.completeOnboarding();
      markOnboardingComplete();
      set({ finishing: false, completed: true });
      return true;
    } catch (err) {
      set({ finishing: false, finishError: errorMessage(err) });
      return false;
    }
  },

  reset() {
    scanSeq++;
    set({ ...initialSetup });
  },
}));

// Every change to the resumable fields is mirrored into sessionStorage (a reload resumes there; finish/reset clear it).
useSetupStore.subscribe((s, prev) => {
  if (
    s.step !== prev.step || s.scan !== prev.scan || s.scanRevealed !== prev.scanRevealed || s.drafts !== prev.drafts || s.edited !== prev.edited
    || s.advancedOpen !== prev.advancedOpen || s.completed !== prev.completed
  ) {
    writeOnboardingSnapshot(s);
  }
});

// ---- sign-in flow ---------------------------------------------------------------------------------------------------

export type SignInStep = 'intro' | 'waiting' | 'naming' | 'success' | 'error';
export type LoginState = LoginAttemptInfo['state'];

const TERMINAL_LOGIN_STATES: ReadonlySet<LoginState> = new Set(['success', 'error', 'cancelled']);
export const isLoginEnded = (s: LoginState | undefined) => !!s && TERMINAL_LOGIN_STATES.has(s);

/** How far an attempt got; used to merge a login.changed that raced the beginLogin reply. */
const LOGIN_RANK: Record<LoginState, number> = { starting: 0, awaiting_browser: 1, awaiting_code: 2, verifying: 2, success: 3, error: 3, cancelled: 3 };

/** Dialog step for an attempt state. A relogin skips naming. */
export function stepForLogin(state: LoginState, relogin: boolean): SignInStep {
  switch (state) {
    case 'success':
      return relogin ? 'success' : 'naming';
    case 'error':
    case 'cancelled':
      return 'error';
    default:
      return 'waiting';
  }
}

/** Live status line in the waiting step; a Grok, Copilot or Codex attempt has its own words. */
export function loginStatusText(attempt: Pick<LoginAttemptInfo, 'state' | 'url' | 'provider' | 'userCode'> | undefined, provider?: 'grok' | 'copilot' | 'codex'): string {
  if ((provider ?? attempt?.provider) === 'grok') {
    switch (attempt?.state) {
      case undefined:
      case 'starting':
        return 'Starting grok login…';
      case 'awaiting_browser':
      case 'awaiting_code':
        return attempt.userCode ? 'Waiting for you to confirm the code at xAI' : 'Waiting for the code from grok…';
      case 'verifying':
        return 'Checking the new sign-in…';
      case 'success':
        return 'Signed in';
      case 'error':
        return "Sign-in didn't finish";
      case 'cancelled':
        return 'Sign-in cancelled';
    }
  }
  if ((provider ?? attempt?.provider) === 'copilot') {
    switch (attempt?.state) {
      case undefined:
      case 'starting':
        return 'Starting copilot login…';
      case 'awaiting_browser':
      case 'awaiting_code':
        return attempt.userCode ? 'Waiting for you to confirm the code at GitHub' : 'Waiting for the code from copilot…';
      case 'verifying':
        return 'Checking the new sign-in…';
      case 'success':
        return 'Signed in';
      case 'error':
        return "Sign-in didn't finish";
      case 'cancelled':
        return 'Sign-in cancelled';
    }
  }
  if ((provider ?? attempt?.provider) === 'codex') {
    switch (attempt?.state) {
      case undefined:
      case 'starting':
        return 'Starting Codex sign-in…';
      case 'awaiting_browser':
      case 'awaiting_code':
        if (attempt.userCode) return 'Waiting for you to confirm the code at OpenAI';
        return attempt.url ? 'Waiting for you to finish signing in at OpenAI' : 'Preparing the sign-in page…';
      case 'verifying':
        return 'Checking the new sign-in…';
      case 'success':
        return 'Signed in';
      case 'error':
        return "Sign-in didn't finish";
      case 'cancelled':
        return 'Sign-in cancelled';
    }
  }
  switch (attempt?.state) {
    case undefined:
    case 'starting':
      return 'Starting Claude Code sign-in…';
    case 'awaiting_browser':
      return attempt.url ? 'Waiting for you to finish signing in on claude.ai' : 'Preparing the sign-in page…';
    case 'awaiting_code':
      return 'Waiting for the code from the browser';
    case 'verifying':
      return 'Checking the new sign-in…';
    case 'success':
      return 'Signed in';
    case 'error':
      return "Sign-in didn't finish";
    case 'cancelled':
      return 'Sign-in cancelled';
  }
}

export interface SignInState {
  step: SignInStep;
  /** 'grok' or 'copilot': device-code sign-in. 'codex': browser sign-in, a device code on request. No email hint, SSO or pasted code (DESIGN §6.5). */
  provider?: 'grok' | 'copilot' | 'codex';
  /** A Codex attempt asked for a device code ("Use a code instead"), not the browser sign-in. Retry keeps it; Back drops it. */
  codexDeviceCode: boolean;
  reloginAccountId?: AccountId;
  emailHint: string;
  /** Set when Continue was pressed with an unusable email hint (main would reject it). */
  emailError?: string;
  sso: boolean;
  attempt?: LoginAttemptInfo;
  /** True between the beginLogin call and its reply. */
  starting: boolean;
  error?: string;
  /** The connected account (success). */
  accountId?: AccountId;

  pasteOpen: boolean;
  code: string;
  codeSubmitting: boolean;
  codeError?: string;
  actionError?: string;
  copied: boolean;
  /** The Grok device code was copied (its own "Copied", beside Copy link's). */
  codeCopied: boolean;

  alias: string;
  installAlias: boolean;
  preview?: ShellAliasPreview | null;
  previewLoading: boolean;
  saving: boolean;
  namingError?: string;
  installedAlias?: ShellAliasInfo;

  /** Fresh flow for a dialog that just opened. */
  /** `namingAccountId` (without a relogin) opens straight at Name this account for that connected account. */
  reset(o?: { reloginAccountId?: AccountId; emailHint?: string; namingAccountId?: AccountId; provider?: 'grok' | 'copilot' | 'codex' }): void;
  setEmailHint(v: string): void;
  setSso(v: boolean): void;
  /** accounts.beginLogin with the intro options (Retry calls it again). */
  begin(): Promise<void>;
  /** A Codex attempt's "Use a code instead": ends the browser attempt, then starts one with a device code. */
  useCodexDeviceCode(): Promise<void>;
  /** Apply a login.changed for the current attempt (the store subscribes itself; exposed for tests). */
  applyAttempt(attempt: LoginAttemptInfo): void;
  openUrl(): Promise<void>;
  copyLink(): Promise<void>;
  /** A Grok attempt: copies the device code. */
  copyCode(): Promise<void>;
  setPasteOpen(open: boolean): void;
  setCode(code: string): void;
  submitCode(): Promise<void>;
  /** Cancels a running attempt (dialog closed, Cancel). */
  cancel(): Promise<void>;
  setAlias(alias: string): void;
  setInstallAlias(on: boolean): void;
  loadPreview(): Promise<void>;
  /**
   * Name this account: accounts.update (when the alias changed; else accounts.confirmNaming for an unnamed account), then
   * installShellAlias only when the checkbox is on.
   */
  saveName(): Promise<boolean>;
  /** Name this account › Skip (or the dialog closed there): keeps the proposed alias through accounts.confirmNaming. Never throws. */
  skipNaming(): Promise<void>;
}

const initialSignIn = {
  step: 'intro' as SignInStep,
  provider: undefined as 'grok' | 'copilot' | 'codex' | undefined,
  codexDeviceCode: false,
  reloginAccountId: undefined,
  emailHint: '',
  emailError: undefined,
  sso: false,
  attempt: undefined,
  starting: false,
  error: undefined,
  accountId: undefined,
  pasteOpen: false,
  code: '',
  codeSubmitting: false,
  codeError: undefined,
  actionError: undefined,
  copied: false,
  codeCopied: false,
  alias: '',
  installAlias: false,
  preview: undefined,
  previewLoading: false,
  saving: false,
  namingError: undefined,
  installedAlias: undefined,
};

let beginSeq = 0;
let previewSeq = 0;
let cancelRequested = new Set<string>();
/** login.changed events that arrived while a beginLogin call was still pending (its attempt id was not known yet). */
const earlyEvents = new Map<string, LoginAttemptInfo>();
let loginListener: (() => void) | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
let codeCopiedTimer: ReturnType<typeof setTimeout> | undefined;

/** Accounts other than `id` (alias uniqueness for Name this account). */
export function otherAliases(accounts: Pick<Account, 'id' | 'alias'>[], id: AccountId | undefined): string[] {
  return accounts.filter((a) => a.id !== id).map((a) => a.alias);
}

/** Accounts Name this account was shown for during this page load (resume asks at most once per account). */
const namingShown = new Set<AccountId>();

/**
 * The account onboarding should reopen Name this account for: a sign-in finished (main created the account with `needsNaming`) but a
 * reload, crash or restart dropped the step before the user answered it. Undefined once the step was shown for it in this page load.
 */
export function pendingNamingAccount(accounts: Pick<Account, 'id' | 'needsNaming'>[]): AccountId | undefined {
  return accounts.find((a) => a.needsNaming && !namingShown.has(a.id))?.id;
}

/** Test helper: forget which accounts Name this account was shown for (a fresh page load). */
export function resetNamingPrompts(): void {
  namingShown.clear();
}

/** Replaces one account in accountsStore (or appends it) with the record main returned. */
function applyAccount(account: Account): void {
  const store = useAccountsStore.getState();
  const list = store.accounts;
  store.applyAccounts(list.some((a) => a.id === account.id) ? list.map((a) => (a.id === account.id ? account : a)) : [...list, account]);
}

export const useSignInStore = create<SignInState>()((set, get) => {
  const ensureListener = () => {
    if (loginListener) return;
    loginListener = onMuxEventType('login.changed', (e) => {
      const s = get();
      if (s.attempt?.attemptId === e.attempt.attemptId) s.applyAttempt(e.attempt);
      else if (s.starting) {
        // Keep the furthest state per attempt (events can arrive out of order), and any URL seen so far.
        const seen = earlyEvents.get(e.attempt.attemptId);
        const next = !seen || LOGIN_RANK[e.attempt.state] >= LOGIN_RANK[seen.state] ? e.attempt : seen;
        earlyEvents.set(e.attempt.attemptId, { ...next, url: next.url ?? seen?.url ?? e.attempt.url });
      }
    });
  };

  const accountLoaded = async (id: AccountId | undefined): Promise<Account | undefined> => {
    if (!id) return undefined;
    const find = () => useAccountsStore.getState().accounts.find((a) => a.id === id);
    if (!find()) await useAccountsStore.getState().load();
    return find();
  };

  /** Enters Name this account for a connected account: marks it shown and prefills its proposed alias once it is loaded. */
  const enterNaming = (accountId: AccountId | undefined) => {
    if (accountId) namingShown.add(accountId);
    void accountLoaded(accountId).then((account) => {
      if (get().accountId !== accountId || get().step !== 'naming') return;
      // Prefill the proposal, unless the user already started typing a name.
      if (!account) set({ namingError: "Couldn't load the new account" });
      else if (!get().alias) set({ alias: account.alias, namingError: undefined });
    });
  };

  return {
    ...initialSignIn,

    reset(o = {}) {
      beginSeq++;
      cancelRequested = new Set();
      earlyEvents.clear();
      if (copiedTimer) clearTimeout(copiedTimer);
      if (codeCopiedTimer) clearTimeout(codeCopiedTimer);
      if (o.namingAccountId && !o.reloginAccountId) {
        // Naming-only entry (a resumed onboarding, or the Accounts page banner): the sign-in already happened.
        set({ ...initialSignIn, step: 'naming', accountId: o.namingAccountId, provider: o.provider });
        enterNaming(o.namingAccountId);
        return;
      }
      set({ ...initialSignIn, reloginAccountId: o.reloginAccountId, emailHint: o.emailHint ?? '', provider: o.provider });
    },

    setEmailHint(emailHint) {
      set({ emailHint, emailError: undefined });
    },
    setSso(sso) {
      set({ sso });
    },

    async begin() {
      ensureListener();
      // One start at a time (a repeated submit would spawn a second `auth login`; main rejects a second relogin for the same dir).
      if (get().starting) return;
      const { emailHint, sso, reloginAccountId, attempt: previous, provider, codexDeviceCode } = get();
      // A relogin of a Copilot or Codex account is that provider's flow even when the overlay omitted provider. Anything else that is
      // not Grok, Copilot or Codex stays Claude's payload (no email hint or SSO is sent for them).
      const reloginAccount = reloginAccountId ? useAccountsStore.getState().accounts.find((a) => a.id === reloginAccountId) : undefined;
      const copilot = provider === 'copilot' || (provider !== 'grok' && providerOf(reloginAccount) === 'copilot');
      if (copilot && provider !== 'copilot') set({ provider: 'copilot' });
      const codex = provider === 'codex' || (provider !== 'grok' && !copilot && providerOf(reloginAccount) === 'codex');
      if (codex && provider !== 'codex') set({ provider: 'codex' });
      const emailError = provider === 'grok' || copilot || codex ? undefined : emailHintError(emailHint);
      if (emailError) {
        set({ step: 'intro', emailError });
        return;
      }
      if (previous && !isLoginEnded(previous.state)) void get().cancel();
      const seq = ++beginSeq;
      earlyEvents.clear();
      set({
        step: 'waiting', starting: true, attempt: undefined, error: undefined, accountId: undefined, pasteOpen: false, code: '',
        codeError: undefined, actionError: undefined, codeSubmitting: false,
      });
      try {
        // A Grok sign-in has no email hint or SSO: the device code is confirmed at xAI (D16). Claude's payload is as it always was.
        const info = await api.accounts.beginLogin(provider === 'grok'
          ? { provider: 'grok', reloginAccountId }
          : copilot
            ? { provider: 'copilot', reloginAccountId }
            : codex
              ? { provider: 'codex', reloginAccountId, ...(codexDeviceCode ? { codexDeviceCode: true } : {}) }
              : { emailHint: emailHint.trim() || undefined, sso: sso || undefined, reloginAccountId });
        if (seq !== beginSeq) {
          // The dialog was closed or restarted meanwhile: this attempt is nobody's.
          if (!isLoginEnded(info.state)) void api.accounts.cancelLogin(info.attemptId).catch(() => undefined);
          return;
        }
        const early = earlyEvents.get(info.attemptId);
        earlyEvents.clear();
        const picked = early && LOGIN_RANK[early.state] >= LOGIN_RANK[info.state] ? early : info;
        const latest: LoginAttemptInfo = { ...picked, url: picked.url ?? info.url ?? early?.url };
        set({ starting: false, attempt: latest });
        get().applyAttempt(latest);
      } catch (err) {
        if (seq !== beginSeq) return;
        set({ starting: false, step: 'error', error: errorMessage(err) });
      }
    },

    async useCodexDeviceCode() {
      // Awaited, not the fire-and-forget of begin: main allows one sign-in per home, so the browser attempt has to be gone first.
      await get().cancel();
      set({ codexDeviceCode: true });
      await get().begin();
    },

    applyAttempt(incoming) {
      const s = get();
      if (!s.attempt || s.attempt.attemptId !== incoming.attemptId) return;
      // Late or duplicate events after the flow moved on (naming, success, error) change nothing.
      if (s.step !== 'waiting') return;
      // Events delivered out of order never move an attempt backwards (awaiting_code ⇄ verifying share a rank: a rejected paste).
      if (LOGIN_RANK[incoming.state] < LOGIN_RANK[s.attempt.state]) return;
      // A URL (and a Grok code), once known, stays (an event without one must not disable "Open sign-in page" again).
      let attempt: LoginAttemptInfo = incoming.url || !s.attempt.url ? incoming : { ...incoming, url: s.attempt.url };
      if (!attempt.userCode && s.attempt.userCode) attempt = { ...attempt, userCode: s.attempt.userCode };
      const relogin = !!s.reloginAccountId;
      switch (attempt.state) {
        case 'success': {
          const accountId = attempt.accountId ?? s.reloginAccountId;
          set({ attempt, accountId, codeSubmitting: false, codeError: undefined, step: relogin ? 'success' : 'naming' });
          if (!relogin) enterNaming(accountId);
          return;
        }
        case 'error':
          set({
            attempt, step: 'error', codeSubmitting: false,
            error: attempt.error || (s.provider === 'grok' ? 'grok reported an error during sign-in.' : s.provider === 'copilot' ? 'copilot reported an error during sign-in.' : s.provider === 'codex' ? 'Codex reported an error during sign-in.' : 'Claude Code reported an error during sign-in.'),
          });
          return;
        case 'cancelled':
          if (cancelRequested.has(attempt.attemptId)) {
            set({ attempt });
            return;
          }
          set({ attempt, step: 'error', error: 'The sign-in was cancelled before it finished.', codeSubmitting: false });
          return;
        case 'awaiting_code':
          set({ attempt, step: 'waiting', pasteOpen: true, codeSubmitting: false, codeError: attempt.error || 'That code was not accepted. Paste the full code again.' });
          return;
        case 'verifying':
          set({ attempt, step: 'waiting', codeError: undefined });
          return;
        default:
          set({ attempt, step: 'waiting' });
      }
    },

    async openUrl() {
      const a = get().attempt;
      if (!a?.url || isLoginEnded(a.state)) return;
      set({ actionError: undefined });
      try {
        await api.accounts.openLoginUrl(a.attemptId);
      } catch (err) {
        set({ actionError: errorMessage(err) });
      }
    },

    async copyLink() {
      const url = get().attempt?.url;
      if (!url) return;
      try {
        await api.app.copyText(url);
        set({ copied: true, actionError: undefined });
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => set({ copied: false }), 1800);
      } catch (err) {
        set({ actionError: errorMessage(err) });
      }
    },

    async copyCode() {
      const code = get().attempt?.userCode;
      if (!code) return;
      try {
        await api.app.copyText(code);
        set({ codeCopied: true, actionError: undefined });
        if (codeCopiedTimer) clearTimeout(codeCopiedTimer);
        codeCopiedTimer = setTimeout(() => set({ codeCopied: false }), 1800);
      } catch (err) {
        set({ actionError: errorMessage(err) });
      }
    },

    setPasteOpen(pasteOpen) {
      set({ pasteOpen });
    },
    setCode(code) {
      set({ code, codeError: undefined });
    },

    async submitCode() {
      const { attempt, code, codeSubmitting } = get();
      const trimmed = code.trim();
      // No second line while a pasted code (or the browser callback) is being verified.
      if (!attempt || isLoginEnded(attempt.state) || attempt.state === 'verifying' || codeSubmitting) return;
      if (!trimmed) {
        set({ codeError: 'Paste the code shown in the browser' });
        return;
      }
      set({ codeSubmitting: true, codeError: undefined });
      try {
        await api.accounts.submitLoginCode(attempt.attemptId, trimmed);
        // The attempt moves on (verifying → success, or awaiting_code + error) through login.changed.
        set({ codeSubmitting: false });
      } catch (err) {
        set({ codeSubmitting: false, codeError: errorMessage(err) });
      }
    },

    async cancel() {
      beginSeq++;
      const { attempt: a, step } = get();
      set({ starting: false });
      // Nothing to cancel once the sign-in succeeded (naming/success) or ended.
      if (!a || step !== 'waiting' || isLoginEnded(a.state) || cancelRequested.has(a.attemptId)) return;
      cancelRequested.add(a.attemptId);
      try {
        await api.accounts.cancelLogin(a.attemptId);
      } catch {
        /* the attempt may have ended on its own meanwhile */
      }
    },

    setAlias(alias) {
      set({ alias, namingError: undefined });
    },
    setInstallAlias(installAlias) {
      set({ installAlias, namingError: undefined });
    },

    async loadPreview() {
      const { accountId, alias } = get();
      const seq = ++previewSeq;
      if (!accountId || !ALIAS_RE.test(alias)) {
        set({ previewLoading: false });
        return;
      }
      set({ previewLoading: true });
      try {
        const preview = await api.accounts.previewShellAlias(accountId, alias);
        if (seq !== previewSeq) return;
        set({ preview, previewLoading: false, installAlias: preview?.alreadyPresent ? false : get().installAlias });
      } catch {
        if (seq !== previewSeq) return;
        set({ preview: null, previewLoading: false, installAlias: false });
      }
    },

    async saveName() {
      const { accountId, alias, installAlias, saving, preview } = get();
      if (!accountId || saving) return false;
      const accounts = useAccountsStore.getState().accounts;
      const err = validateAlias(alias, otherAliases(accounts, accountId));
      if (err) {
        set({ namingError: err });
        return false;
      }
      set({ saving: true, namingError: undefined });
      try {
        const current = accounts.find((a) => a.id === accountId);
        // Both answer Name this account in main (Account.needsNaming), so a reload after this never asks again.
        if (!current || current.alias !== alias) applyAccount(await api.accounts.update(accountId, { alias }));
        else if (current.needsNaming) applyAccount(await api.accounts.confirmNaming(accountId));
        let installedAlias: ShellAliasInfo | undefined;
        const offered = useAppStore.getState().settings?.offerShellAliases ?? true;
        if (installAlias && offered) {
          // The checkbox may have been ticked for an earlier alias whose (debounced) preview is still on screen: check the alias
          // being saved, so a line is only appended when that exact alias is not defined yet.
          const fresh = preview && preview.aliasName === alias ? preview : await api.accounts.previewShellAlias(accountId, alias);
          if (fresh && fresh.aliasName === alias && !fresh.alreadyPresent) installedAlias = await api.accounts.installShellAlias(accountId);
          else set({ preview: fresh, installAlias: false });
        }
        set({ saving: false, installedAlias, step: 'success' });
        return true;
      } catch (e) {
        set({ saving: false, namingError: errorMessage(e) });
        return false;
      }
    },

    async skipNaming() {
      const { accountId, step, reloginAccountId } = get();
      if (!accountId || step !== 'naming' || reloginAccountId) return;
      const store = useAccountsStore.getState();
      const current = store.accounts.find((a) => a.id === accountId);
      if (current && !current.needsNaming) return;
      // Optimistic: the Accounts banner and the onboarding resume stop asking right away.
      if (current) applyAccount({ ...current, needsNaming: undefined });
      try {
        applyAccount(await api.accounts.confirmNaming(accountId));
      } catch {
        /* the account stays unnamed in main; the Accounts page offers Name <alias> later */
      }
    },
  };
});
