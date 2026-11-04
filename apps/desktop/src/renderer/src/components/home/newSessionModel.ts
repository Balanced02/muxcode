// Pure rules for the New session popover (DESIGN §6.4): worktree branch `session/<slug>` from the session name, git branch-name
// validation (the subset of `git check-ref-format --branch` a typed name can break), the default account and the MCP line.

import type { Account, AccountUsageState, AppSettings, McpServerInfo, Project } from '@shared/models';
import { accountAvailability, withSignInLoss } from '@shared/accounts';
import { newSessionUnavailable } from '@shared/providers';

export const BRANCH_PREFIX = 'session/';
const MAX_SLUG = 48;

/** "Availability calendar sync" → "availability-calendar-sync"; '' when nothing usable is left. */
export function slugifySessionName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')   // drop combining marks left by NFKD (é → e)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, MAX_SLUG).replace(/-+$/, '');
}

/** Worktree branch proposed for a session name: `session/<slug>`, or `session/new-session` for an empty name. */
export function defaultBranchFor(name: string): string {
  return `${BRANCH_PREFIX}${slugifySessionName(name) || 'new-session'}`;
}

/**
 * Why `branch` can't be used as a new branch name, or undefined when it can (git check-ref-format --branch rules: no spaces or
 * control characters, none of ~ ^ : ? * [ \, no "..", "@{", "//", no component starting with "." or ending with ".lock", no leading
 * "-", no trailing "/" or "."; not "@" or "HEAD"). It also can't collide with a local branch: the same name (compared
 * case-insensitively, since refs are files on a case-insensitive macOS volume), or a file/directory clash in refs/heads
 * (`session` next to `session/x`), which `git branch` refuses with "cannot lock ref".
 */
export function branchNameError(branch: string, existing: readonly string[] = []): string | undefined {
  if (!branch.trim()) return 'Enter a branch name';
  if (/\s/.test(branch)) return 'Branch names can’t contain spaces';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f~^:?*[\\]/.test(branch)) return 'Branch names can’t contain ~ ^ : ? * [ or \\';
  if (branch.startsWith('-')) return 'Branch names can’t start with “-”';
  if (branch.startsWith('/') || branch.endsWith('/')) return 'Branch names can’t start or end with “/”';
  if (branch.endsWith('.')) return 'Branch names can’t end with “.”';
  if (branch.includes('..')) return 'Branch names can’t contain “..”';
  if (branch.includes('//')) return 'Branch names can’t contain “//”';
  if (branch.includes('@{') || branch === '@') return 'Branch names can’t contain “@{”';
  if (branch === 'HEAD') return 'HEAD can’t be used as a branch name';
  if (branch.split('/').some((c) => c.startsWith('.') || c.endsWith('.lock'))) return 'A path part can’t start with “.” or end with “.lock”';
  const lower = branch.toLowerCase();
  const same = existing.find((b) => b.toLowerCase() === lower);
  if (same) return `A branch named ${same} already exists`;
  const parent = existing.find((b) => lower.startsWith(`${b.toLowerCase()}/`));
  if (parent) return `A branch named ${parent} already exists, so ${branch} can’t be created`;
  const child = existing.find((b) => b.toLowerCase().startsWith(`${lower}/`));
  if (child) return `${branch} clashes with the existing branch ${child}`;
  return undefined;
}

/**
 * Whether a session may start on this account in this project (not disconnected, allowed by the project's policy, and a Grok account only
 * while the Mac runs Grok sessions — `grokSessions`, AppInfo.grokBinary present: main refuses one otherwise, ARCHITECTURE §2e).
 */
export function accountSelectable(
  a: Account, usage: AccountUsageState | undefined, project: Pick<Project, 'id' | 'allowedAccountIds'> | undefined, grokSessions = false,
  copilotSessions = false, codexSessions = false,
): { ok: boolean; reason?: string } {
  const grok = newSessionUnavailable(a, grokSessions, copilotSessions, codexSessions);
  if (grok) return { ok: false, reason: grok };
  if (project?.allowedAccountIds && !project.allowedAccountIds.includes(a.id)) return { ok: false, reason: 'Not allowed in this project' };
  // A lost sign-in says which (§5.6): "Disconnected · Sign-in was revoked".
  if (accountAvailability(a, usage).kind === 'disconnected') return { ok: false, reason: withSignInLoss(a, 'Disconnected') };
  return { ok: true };
}

/**
 * Project default → app default → first selectable account, skipping limited accounts (a new session on one would fail its first
 * prompt); when every selectable account is limited, the same order without that rule (a limited default still wins).
 */
export function defaultAccountFor(
  accounts: Account[], usage: Record<string, AccountUsageState>, project: Project | undefined, settings: Pick<AppSettings, 'defaultAccountId'> | undefined,
  now?: number, grokSessions = false, copilotSessions = false, codexSessions = false,
): string | undefined {
  const pick = (ok: (a: Account) => boolean) => {
    const usable = (id: string | undefined) => {
      const a = id ? accounts.find((x) => x.id === id) : undefined;
      return a && ok(a) ? a.id : undefined;
    };
    return usable(project?.defaultAccountId) ?? usable(settings?.defaultAccountId) ?? accounts.find(ok)?.id;
  };
  const selectable = (a: Account) => accountSelectable(a, usage[a.id], project, grokSessions, copilotSessions, codexSessions).ok;
  return pick((a) => selectable(a) && accountAvailability(a, usage[a.id], undefined, now).kind !== 'limited') ?? pick(selectable);
}

/**
 * Whether a project folder can get a worktree, from `git.branches` (which never rejects: a folder that isn't a repository answers
 * `{ local: [] }` without `current`). A repository without commits has a current (unborn) branch but nothing to branch from.
 */
export function worktreeSupport(b: { local: readonly string[]; current?: string } | null | undefined): { ok: boolean; reason?: string } {
  if (!b) return { ok: false };
  if (b.local.length > 0) return { ok: true };
  return { ok: false, reason: b.current ? 'no commits yet' : 'not a git repository' };
}

/** "2 MCP servers · linear, github" (DESIGN §6.4); "No MCP servers". */
export function mcpSummary(servers: readonly Pick<McpServerInfo, 'name'>[] | undefined): string {
  const list = servers ?? [];
  if (list.length === 0) return 'No MCP servers';
  const names = list.slice(0, 3).map((s) => s.name).join(', ');
  return `${list.length} MCP ${list.length === 1 ? 'server' : 'servers'} · ${names}${list.length > 3 ? ', …' : ''}`;
}
