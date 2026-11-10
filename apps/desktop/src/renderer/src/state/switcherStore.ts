// Account switcher state (DESIGN §6.2, A HvNQ4): the "Apply to" scope, the search query, the inline alias rename, and the pure
// rules for which rows can be picked and what picking one does. The modal itself is components/switcher/AccountSwitcher.tsx;
// uiStore.switcher says whether it is open and for which session.

import { create } from 'zustand';
import type { Account, AccountAvailabilityInfo, AccountUsageState } from '@shared/models';
import { accountAvailability, signInEndsSoon } from '@shared/accounts';
import { defaultAccountUnavailable, handoffUnavailable, providerOf, summaryOnlyHandoff } from '@shared/providers';
import { fuzzyScoreFields } from '../components/palette/fuzzy';

/** "This session" (-> handoff route) · "Project default" (projects.update) · "All new sessions" (accounts.setDefault). */
export type SwitchScope = 'session' | 'project' | 'global';

export interface SwitcherRow {
  account: Account;
  availability: AccountAvailabilityInfo;
  /** The account this scope currently uses (session account, project default, global default). */
  isCurrent: boolean;
  /** Can be picked in the active scope. */
  selectable: boolean;
  /** Why not (screen readers, info footer). */
  disabledReason?: string;
  /**
   * "This session" can move here only with a summary or a clean start (a pair involving Grok, ARCHITECTURE §2e handoffModes): the row's
   * "Summary only" tag. The handoff screen offers the modes it can take, Full history disabled with why.
   */
  summaryOnly?: true;
}

export interface SwitcherRowsInput {
  accounts: readonly Account[];
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  scope: SwitchScope;
  /** Account the scope currently uses. */
  currentAccountId?: string;
  query?: string;
  /** Allowed accounts of the session's project (undefined = any). */
  allowedAccountIds?: readonly string[];
  /** The Mac runs Grok sessions (AppInfo.grokBinary present): "This session" may move to or from a Grok account (§2e handoffUnavailable). */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (AppInfo.copilotBinary present). Absent leaves them on (`!== false`, the shared default). */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (AppInfo.codexBinary present). Absent is off. */
  codexSessions?: boolean;
  now?: number;
}

/**
 * Rows in display order, filtered by the query (alias, email, organisation, MCP server names).
 * Selectable: for "This session", limited, disconnected, disallowed-by-project and the current account are not (DESIGN §6.2);
 * for the defaults every account is (a limited account can still be the default for later), except the one already set and, for
 * "Project default", accounts the project's policy doesn't allow (ARCHITECTURE §0 rule 7). For "This session" a move to or from a Grok
 * account is one only while the Mac runs Grok sessions (`grokSessions`), and then it is marked `summaryOnly` (§2e); a default is never a
 * Grok account in v1 (main refuses one), so neither default scope offers it.
 */
export function switcherRows(i: SwitcherRowsInput): SwitcherRow[] {
  const q = (i.query ?? '').trim();
  const sessionAccount = i.scope === 'session' ? i.accounts.find((a) => a.id === i.currentAccountId) : undefined;
  const rows = i.accounts.map((account): SwitcherRow & { score: number } => {
    const isCurrent = !!i.currentAccountId && account.id === i.currentAccountId;
    const availability = accountAvailability(account, i.usage[account.id], i.scope === 'session' ? i.currentAccountId ?? '' : undefined, i.now);
    const disallowed = !!i.allowedAccountIds && !i.allowedAccountIds.includes(account.id);
    let disabledReason: string | undefined;
    const grok = i.scope === 'session' ? handoffUnavailable(sessionAccount, account, i.grokSessions === true, i.copilotSessions === true, i.codexSessions === true) : defaultAccountUnavailable(account);
    const summaryOnly = i.scope === 'session' && !isCurrent && !grok && summaryOnlyHandoff(providerOf(sessionAccount), providerOf(account));
    if (isCurrent) disabledReason = i.scope === 'session' ? `${account.alias} already runs this session` : `${account.alias} is already the default`;
    else if (grok) disabledReason = grok;
    else if (i.scope === 'session') {
      if (availability.kind === 'disconnected') disabledReason = `${account.alias} needs to be connected again`;
      else if (availability.kind === 'limited') disabledReason = `${account.alias} isn't available for new requests`;
      else if (disallowed) disabledReason = `${account.alias} isn't allowed in this project`;
    } else if (i.scope === 'project' && disallowed) disabledReason = `${account.alias} isn't allowed in this project`;
    const score = q ? accountMatchScore(q, account) : 1;
    return { account, availability, isCurrent, selectable: !disabledReason, disabledReason, ...(summaryOnly ? { summaryOnly: true as const } : {}), score };
  });
  const matched = rows.filter((r) => r.score > 0);
  if (q) matched.sort((a, b) => b.score - a.score);
  return matched.map(({ score: _score, ...row }) => row);
}

/**
 * Search score for an account: fuzzy on the alias (`cw` finds claude-work), plain substring on the email, organisation, plan and MCP
 * server names (a subsequence across an email address matches almost anything). 0 = no match.
 */
export function accountMatchScore(query: string, a: Account): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const alias = fuzzyScoreFields(q, [a.alias]);
  const others = [a.identity.email, a.identity.organizationName, a.planLabel, ...(a.mcpServers ?? []).map((m) => m.name)];
  const substring = others.some((f) => f?.toLowerCase().includes(q)) ? 10 : 0;
  return Math.max(alias, substring);
}

/**
 * The account to suggest for continuing a session (palette meta, the switcher's initial highlight, the local fallback of "Continue
 * session with another account"): one the "This session" scope can pick (not the current one, not limited or disconnected, allowed by
 * the project, and no Grok account on either side unless `grokSessions`), the session's own provider before another's (a Claude session
 * is never pointed at Grok while a Claude account can take it, §5.7), then, as rankAccounts does, an account whose sign-in the CLI dates
 * to end within a day, or to have ended, after the others (signInEndsSoon, TF 1.6), available before near-limit, then the lowest weekly
 * usage (unknown counts as 50 %). undefined when none is. A suggestion only: the owner still picks it and the mode (§0 rule 7).
 */
export function bestSwitchTarget(i: {
  accounts: readonly Account[];
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  currentAccountId?: string;
  allowedAccountIds?: readonly string[];
  grokSessions?: boolean;
  /** Absent leaves Copilot on (`!== false`). A live caller passes AppInfo.copilotBinary !== undefined, so a missing binary is off. */
  copilotSessions?: boolean;
  /** Absent is off. A live caller passes AppInfo.codexBinary !== undefined. */
  codexSessions?: boolean;
  now?: number;
}): Account | undefined {
  const allowed = i.allowedAccountIds;
  const current = i.accounts.find((a) => a.id === i.currentAccountId);
  const now = i.now ?? Date.now();
  const candidates = i.accounts
    .filter((a) => a.id !== i.currentAccountId && (!allowed || allowed.includes(a.id)) && !handoffUnavailable(current, a, i.grokSessions === true, i.copilotSessions === true, i.codexSessions === true))
    .map((a) => ({
      a, av: accountAvailability(a, i.usage[a.id], i.currentAccountId ?? '', now), cross: Number(providerOf(a) !== providerOf(current)),
      ending: Number(signInEndsSoon(a, now)),
    }))
    .filter((x) => x.av.kind === 'available' || x.av.kind === 'near_limit');
  const week = (a: Account) => i.usage[a.id]?.snapshot?.windows.find((w) => w.key === 'seven_day')?.usedPct ?? 50;
  candidates.sort((x, y) => x.cross - y.cross || x.ending - y.ending || (x.av.kind === y.av.kind ? 0 : x.av.kind === 'available' ? -1 : 1)
    || week(x.a) - week(y.a));
  return candidates[0]?.a;
}

/** Index of the first selectable row at or after `from` in `direction` (wrapping), or -1 when none is. */
export function nextSelectable(selectable: readonly boolean[], from: number, direction: 1 | -1): number {
  const n = selectable.length;
  if (n === 0) return -1;
  for (let step = 0; step < n; step++) {
    const i = (((from + direction * step) % n) + n) % n;
    if (selectable[i]) return i;
  }
  return -1;
}

export interface SwitcherState {
  scope: SwitchScope;
  query: string;
  /** Account whose alias is being renamed inline (ACCOUNT ACTIONS), or null. */
  renamingAccountId: string | null;
  /** Set by the palette ("Rename account alias") before opening the switcher; consumed on open. */
  renameRequested: boolean;

  /** Reset for a fresh open: the widest scope that makes sense (session > project > global). */
  reset(o: { hasSession: boolean; hasProject: boolean }): void;
  setScope(scope: SwitchScope): void;
  setQuery(query: string): void;
  startRename(accountId: string): void;
  cancelRename(): void;
  requestRename(): void;
  consumeRenameRequest(): boolean;
}

export const useSwitcherStore = create<SwitcherState>()((set, get) => ({
  scope: 'session',
  query: '',
  renamingAccountId: null,
  renameRequested: false,

  reset({ hasSession, hasProject }) {
    set({ scope: hasSession ? 'session' : hasProject ? 'project' : 'global', query: '', renamingAccountId: null });
  },
  setScope(scope) {
    set({ scope });
  },
  setQuery(query) {
    set({ query });
  },
  startRename(renamingAccountId) {
    set({ renamingAccountId });
  },
  cancelRename() {
    set({ renamingAccountId: null });
  },
  requestRename() {
    set({ renameRequested: true });
  },
  consumeRenameRequest() {
    const requested = get().renameRequested;
    if (requested) set({ renameRequested: false });
    return requested;
  },
}));
