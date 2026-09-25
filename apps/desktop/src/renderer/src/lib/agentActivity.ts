// Live per-agent activity (ARCHITECTURE §5.8: conversations.watchAgents / unwatchAgents, the session.agentActivity event).
//
// Deliberately NOT a store, like browserFrames.ts: the event arrives up to 4 times a second for each watched session and carries a
// preview per agent, and a mini-monitor repaints its own DOM or canvas from here. Through zustand, every tick would re-render the
// whole Agents tab. Views subscribe per conversation; React state that has to follow it (a card's state badge) keeps only what it shows.
//
// The main-side watch is this module's to hold, so it can never be left running: the first listener of a conversation calls
// watchAgents (its answer is the seed), the last one to leave calls unwatchAgents. Main ref-counts per window, and a window that
// reloads or closes has its refs released for it (services.ts releaseOwner).

import type { AgentActivity } from '@shared/transcript/agentActivity';
import { api } from './api';

export type AgentActivityListener = (agents: readonly AgentActivity[]) => void;

interface Watch {
  listeners: Set<AgentActivityListener>;
  agents?: readonly AgentActivity[];
  /** Events delivered so far: the seed only applies while it is still the newest thing known. */
  events: number;
}

const watches = new Map<string, Watch>();

/**
 * Listens to one session's agent activity. The listener gets the latest list at once when one is known, then every update (the seed,
 * then each event). Returns the unsubscribe, which the view calls on unmount.
 */
export function watchAgentActivity(conversationId: string, listener: AgentActivityListener): () => void {
  let w = watches.get(conversationId);
  const first = !w;
  if (!w) {
    w = { listeners: new Set(), events: 0 };
    watches.set(conversationId, w);
  }
  w.listeners.add(listener);
  if (w.agents) listener(w.agents);
  if (first) {
    const own = w;
    void api.conversations.watchAgents(conversationId).then((agents) => {
      // An event that came in meanwhile is newer than the seed (both come from the same watch).
      if (watches.get(conversationId) === own && own.events === 0) deliver(own, agents);
    }, (err: unknown) => console.warn('[agentActivity] watch failed', err));
  }
  return () => {
    const live = watches.get(conversationId);
    if (!live?.listeners.delete(listener) || live.listeners.size > 0) return;
    watches.delete(conversationId);
    void api.conversations.unwatchAgents(conversationId).catch(() => undefined);
  };
}

/** Called by the event dispatcher (lib/bootstrap.ts). An update for a session nobody watches is dropped here. */
export function pushAgentActivity(conversationId: string, agents: AgentActivity[]): void {
  const w = watches.get(conversationId);
  if (!w) return;
  w.events++;
  deliver(w, agents);
}

/** The latest list for a watched session (undefined before the seed, or when nobody watches it). */
export function latestAgentActivity(conversationId: string): readonly AgentActivity[] | undefined {
  return watches.get(conversationId)?.agents;
}

/** One agent of a list: a workflow agent by its WorkflowAgentView.agentId, a sub-agent by its task id (they are its agentId, TF 5.8). */
export function agentActivityOf(agents: readonly AgentActivity[] | undefined, agentId: string | undefined): AgentActivity | undefined {
  return agentId ? agents?.find((a) => a.agentId === agentId) : undefined;
}

function deliver(w: Watch, agents: readonly AgentActivity[]): void {
  w.agents = agents;
  for (const listener of [...w.listeners]) {
    try {
      listener(agents);
    } catch (err) {
      console.error('[agentActivity] listener failed', err);
    }
  }
}
