// The Agents tab's one live-activity subscription (ARCHITECTURE §5.8e: conversations.watchAgents / unwatchAgents through
// lib/agentActivity). AgentsTab calls it once, enabled only while a view that draws activity (Graph or Office) is showing a scope;
// the Office chunk, the monitor panel and the close-up get the list through props, so there is never a second or per-card watch,
// and switching Graph <-> Office keeps the same subscription (no re-seed).
//
// It stops when the tab switches to List (List never watches), when the tab unmounts, when the conversation changes (the old one
// unsubscribes first), and when nothing drawable is left. A reload or a closed window is released by main (releaseOwner).

import { useEffect, useState } from 'react';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import { watchAgentActivity } from '../../../lib/agentActivity';

export function useAgentActivity(conversationId: string, enabled: boolean): readonly AgentActivity[] | undefined {
  const [agents, setAgents] = useState<{ conv: string; list: readonly AgentActivity[] } | undefined>(undefined);
  useEffect(() => {
    if (!enabled) {
      setAgents(undefined);
      return;
    }
    const off = watchAgentActivity(conversationId, (list) => setAgents({ conv: conversationId, list }));
    return () => {
      off();
      setAgents(undefined);
    };
  }, [conversationId, enabled]);
  // A list delivered for the previous conversation never reaches the new one's views, even for the render before the reset lands.
  return enabled && agents?.conv === conversationId ? agents.list : undefined;
}
