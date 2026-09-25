// Mission Control's two views (DESIGN §6.8): the Inbox (default) and today's Board. The owner's pick persists per run in
// localStorage; `?view=inbox|board` in the route query overrides it for one visit (screenshots, tests, deep links) without being
// remembered.

import type { RouteQuery } from '../../lib/router';

export type MissionView = 'inbox' | 'board';

export const MISSION_VIEW_KEY = 'muxcode.mission.view';

const isView = (v: unknown): v is MissionView => v === 'inbox' || v === 'board';

export function readMissionView(query: RouteQuery | undefined): MissionView {
  if (isView(query?.view)) return query.view;
  try {
    const stored = window.localStorage.getItem(MISSION_VIEW_KEY);
    if (isView(stored)) return stored;
  } catch {
    /* no storage: the default */
  }
  return 'inbox';
}

export function writeMissionView(v: MissionView): void {
  try {
    window.localStorage.setItem(MISSION_VIEW_KEY, v);
  } catch {
    /* per-run preference only */
  }
}
