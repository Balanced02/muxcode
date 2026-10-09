// The inbox model from the stores (DESIGN §6.8 Inbox): projects.summaries (debounced in main) overlaid with the fresh LiveSessionState
// of every session this window has opened (sessionStore, which already hides requests this window answered), so a stale
// summaries.changed can never bring back a request the owner just decided. Re-classified every second (error freshness, resets).

import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { LiveSessionState } from '@shared/models';
import { useAccountsStore } from '../../../state/accountsStore';
import { useMissionStore } from '../../../state/missionStore';
import { useProjectsStore } from '../../../state/projectsStore';
import { useSessionStore } from '../../../state/sessionStore';
import { useUsageStore } from '../../../state/usageStore';
import { buildInbox, type InboxModel } from '@shared/inbox/model';
import { MISSION_TIME_LIMIT_CARDS } from './inboxLayout';

export function useNowTick(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** `live` of every opened session (undefined entries skipped), shallow-compared so an unrelated store change does not rebuild. */
export function useLiveOverrides(): Record<string, LiveSessionState | undefined> {
  return useSessionStore(useShallow((s) => {
    const out: Record<string, LiveSessionState | undefined> = {};
    for (const [id, e] of Object.entries(s.sessions)) if (e.live) out[id] = e.live;
    return out;
  }));
}

/**
 * Requests this window answered in sessions whose live state it does not hold yet (the open is still in flight): sessionStore can only
 * hide an answered request from a live state it has, so without this a debounced summary would show it again — the auto-advance would
 * leave it, and the next tick would select it as "needs you" once more.
 */
export function useAnsweredWithoutLive(): Record<string, readonly string[] | undefined> {
  return useSessionStore(useShallow((s) => {
    const out: Record<string, readonly string[] | undefined> = {};
    for (const [id, e] of Object.entries(s.sessions)) if (!e.live && e.answeredPermissions?.length) out[id] = e.answeredPermissions;
    return out;
  }));
}

export function useInboxModel(): InboxModel {
  const summaries = useProjectsStore((s) => s.summaries);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const dismissed = useMissionStore((s) => s.dismissedErrors);
  const liveOverrides = useLiveOverrides();
  const answered = useAnsweredWithoutLive();
  const now = useNowTick(1000);
  const dismissedErrors = useMemo(() => new Set(dismissed), [dismissed]);
  return useMemo(
    () => buildInbox({ summaries, liveOverrides, answered, usage, accounts, dismissedErrors, timeLimitCards: MISSION_TIME_LIMIT_CARDS, now }),
    [summaries, liveOverrides, answered, usage, accounts, dismissedErrors, now],
  );
}
