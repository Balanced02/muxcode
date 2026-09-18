// The Sessions screen's list: the sessions waiting on the owner, then the rest grouped by project, newest first, flattened
// into rows FlashList can recycle.
//
// The block at the top is the reason the app exists: a session that needs an answer is lifted out of its project so it is the
// first thing on the screen, whichever project it belongs to. It is computed here, not filtered inside the screen, because
// "which sessions are waiting on me" is a fact about the data and the same question the tab badge asks.
//
// Why a flat array rather than sections: FlashList recycles by item type, and a section list of arrays makes every group a cell
// whose height is the whole group. One flat list of small rows, with `getItemType` telling headers from sessions, keeps every
// cell the same order of magnitude — which is what makes a phone with forty sessions scroll like a phone with four.
//
// Pure TypeScript: no React, no React Native.

import type { Project, SessionSummary } from '@shared/models';

import { movedAt, sessionStatus } from './status';

export interface SessionGroup {
  /** The project's id, or `other` for sessions whose project this phone has not been told about. */
  key: string;
  name: string;
  /** The project's path, shown in mono under the name. Absent for the catch-all group. */
  path?: string;
  /** Newest first. */
  sessions: SessionSummary[];
  /** When the newest session in the group last moved; what the groups themselves are ordered by. */
  movedAt: number;
}

export type SessionListRow =
  /** `first` marks a heading that takes no space above it: the awaiting block, and the first project heading — whose gap is
   *  already there, from the title gutter or from the block's own margin below it. */
  | { kind: 'group'; key: string; group: SessionGroup; first: boolean }
  | { kind: 'session'; key: string; summary: SessionSummary; groupKey: string; first: boolean; last: boolean };

const OTHER = 'other';

/** The key of the block at the top of the list. Not a project: its sessions keep their own groups' membership. */
export const AWAITING = 'awaiting';

/**
 * Sessions by project, newest first inside a group and newest-group-first outside it.
 *
 * Newest first, not the sidebar's project order: the Mac's sidebar is a place the owner navigates by name, and the phone is a
 * place they open to see what moved while they were away. A project with no sessions is dropped for the same reason — on the
 * Mac its header is where "new session" lives, and this phone cannot start one.
 */
export function groupSessions(summaries: readonly SessionSummary[], projects: readonly Project[]): SessionGroup[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const groups = new Map<string, SessionGroup>();

  for (const summary of summaries) {
    const project = byId.get(summary.conversation.projectId);
    const key = project ? project.id : OTHER;
    let group = groups.get(key);
    if (!group) {
      group = project
        ? { key, name: project.name, path: project.path, sessions: [], movedAt: 0 }
        : { key, name: 'Other', sessions: [], movedAt: 0 };
      groups.set(key, group);
    }
    group.sessions.push(summary);
  }

  for (const group of groups.values()) {
    group.sessions.sort(newestFirst);
    group.movedAt = group.sessions.length > 0 ? movedAt(group.sessions[0]!) : 0;
  }

  const out = [...groups.values()].sort((a, b) => b.movedAt - a.movedAt || a.name.localeCompare(b.name));
  // The catch-all always trails, however recently one of its sessions moved: it is a group the owner cannot name.
  return [...out.filter((g) => g.key !== OTHER), ...out.filter((g) => g.key === OTHER)];
}

function newestFirst(a: SessionSummary, b: SessionSummary): number {
  return movedAt(b) - movedAt(a) || b.conversation.updatedAt - a.conversation.updatedAt;
}

/**
 * Is this session waiting on the owner? A permission at the Mac, a question with no card of its own, or an account that has
 * run out until its window resets — the two tones status.ts splits `awaiting` into, which are also the two the design paints
 * amber (src/components/tones.ts).
 *
 * The classification is not recomputed here: sessionStatus() owns it, and this only reads which tone it landed on.
 */
export function awaitsYou(s: SessionSummary): boolean {
  const { tone } = sessionStatus(s);
  return tone === 'needs-you' || tone === 'limited';
}

/**
 * The block at the top of the list: every session waiting on the owner, newest first, whatever project it belongs to.
 *
 * It is a `SessionGroup` rather than a bare array so the list can flatten it with exactly the code that flattens a project —
 * one header row, then session rows — and so the header has a name to say. Undefined when nothing is waiting, which is the
 * quiet day the block should not draw at all.
 */
export function awaitingGroup(summaries: readonly SessionSummary[]): SessionGroup | undefined {
  const sessions = summaries.filter(awaitsYou).sort(newestFirst);
  if (sessions.length === 0) return undefined;
  return { key: AWAITING, name: 'Awaiting you', sessions, movedAt: movedAt(sessions[0]!) };
}

/**
 * The groups flattened into list rows: a header, then its sessions, with `first` and `last` marking the group's card edges.
 *
 * Pass `awaiting` and it leads the list, and its sessions are *lifted* — they are skipped in their own project below, so the
 * one thing the owner has to answer is said once. A project left with nothing drops its header with it; `groups` itself is
 * untouched, so a count of projects (sessionsLine) still counts the project a lifted session came from.
 */
export function sessionListRows(groups: readonly SessionGroup[], awaiting?: SessionGroup): SessionListRow[] {
  const rows: SessionListRow[] = [];
  const lifted = new Set(awaiting?.sessions.map((s) => s.conversation.id) ?? []);
  let firstProject = true;
  for (const group of awaiting ? [awaiting, ...groups] : groups) {
    const isAwaiting = group === awaiting;
    const sessions = isAwaiting ? group.sessions : group.sessions.filter((s) => !lifted.has(s.conversation.id));
    if (sessions.length === 0) continue;
    rows.push({ kind: 'group', key: `group:${group.key}`, group, first: isAwaiting || firstProject });
    if (!isAwaiting) firstProject = false;
    sessions.forEach((summary, i) => {
      rows.push({
        kind: 'session',
        key: summary.conversation.id,
        summary,
        groupKey: group.key,
        first: i === 0,
        last: i === sessions.length - 1,
      });
    });
  }
  return rows;
}

/** "11 sessions across 4 projects" (DESIGN §6.8 footer). The canvas has no room for it, so it is what a screen reader hears
 *  when it reaches the page title. */
export function sessionsLine(summaries: readonly SessionSummary[], groups: readonly SessionGroup[]): string {
  const sessions = `${summaries.length} ${summaries.length === 1 ? 'session' : 'sessions'}`;
  const projects = `${groups.length} ${groups.length === 1 ? 'project' : 'projects'}`;
  return `${sessions} across ${projects}`;
}
