// The Sessions screen's list: sessions grouped by project, newest first, flattened into rows FlashList can recycle.
//
// Why a flat array rather than sections: FlashList recycles by item type, and a section list of arrays makes every group a cell
// whose height is the whole group. One flat list of small rows, with `getItemType` telling headers from sessions, keeps every
// cell the same order of magnitude — which is what makes a phone with forty sessions scroll like a phone with four.
//
// Pure TypeScript: no React, no React Native.

import type { Project, SessionSummary } from '@shared/models';

import { movedAt } from './status';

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
  | { kind: 'group'; key: string; group: SessionGroup }
  | { kind: 'session'; key: string; summary: SessionSummary; groupKey: string; first: boolean; last: boolean };

const OTHER = 'other';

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

/** The groups flattened into list rows: a header, then its sessions, with `first` and `last` marking the group's card edges. */
export function sessionListRows(groups: readonly SessionGroup[]): SessionListRow[] {
  const rows: SessionListRow[] = [];
  for (const group of groups) {
    rows.push({ kind: 'group', key: `group:${group.key}`, group });
    group.sessions.forEach((summary, i) => {
      rows.push({
        kind: 'session',
        key: summary.conversation.id,
        summary,
        groupKey: group.key,
        first: i === 0,
        last: i === group.sessions.length - 1,
      });
    });
  }
  return rows;
}

/** "11 sessions across 4 projects" (DESIGN §6.8 footer), for the header under the title. */
export function sessionsLine(summaries: readonly SessionSummary[], groups: readonly SessionGroup[]): string {
  const sessions = `${summaries.length} ${summaries.length === 1 ? 'session' : 'sessions'}`;
  const projects = `${groups.length} ${groups.length === 1 ? 'project' : 'projects'}`;
  return `${sessions} across ${projects}`;
}
