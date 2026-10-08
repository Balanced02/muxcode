// Agents tab (⌘6; DESIGN §6.1 Agents tab and "Agents view styles"; ARCHITECTURE §5.8 background work, §5.8e live activity): the
// session's sub-agents and workflows as three views over ONE pure view model (agentsViewModel.buildAgentsView):
//   Graph (default) — phases as columns of cards with live monitors, connectors, a timeline and a big monitor panel;
//   Office          — the Night shift 3D room, a lazy chunk (office/OfficeSlot);
//   List            — the Running / Finished rows, kept for accessibility, narrow widths and the shells, monitors and remote tasks the
//                     other two do not draw.
// A 40 px header bar picks the view (this window run only; Settings › Agents view is the persisted default) and the scope.
//
// Live activity is watched ONCE, here, and only while Graph or Office is showing something drawable (useAgentActivity); List never
// watches. Terminal / external sessions get no session.background events after the seed, so while one of their tasks is live the
// tab re-reads the list every 5 s; nothing else polls.

import { Bot } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AgentsViewKind } from '@shared/models';
import { modelLabel } from '../../../lib/models';
import { useAppStore } from '../../../state/appStore';
import { useAgentsViewStore } from '../../../state/agentsViewStore';
import { useBackgroundStore, useBackgroundTasks } from '../../../state/backgroundStore';
import type { AccountLike } from '../../ui/Account';
import { Button } from '../../ui/Button';
import { Banner, EmptyState } from '../../ui/Surfaces';
import { useNow } from '../chat/SessionContext';
import { AgentsHeaderBar } from './AgentsHeaderBar';
import { AgentsList } from './AgentsList';
import { AgentTranscriptDrawer, type TranscriptTarget } from './AgentTranscriptDrawer';
import { isTaskLive } from '@shared/agents/tasks';
import { announce, buildAgentsView, hasDrawableAgents, resolveAgentsView, type AgentsScope } from '@shared/agents/viewModel';
import { AgentsGraph } from './graph/AgentsGraph';
import { officeAvailability } from './office/officeAvailability';
import { OfficeSlot } from './office/OfficeSlot';
import { useAgentActivity } from './useAgentActivity';
import { useMotionBudget } from './useMotionBudget';

export interface AgentsTabProps {
  conversationId: string;
  /** The session's account, for the Graph's lead node and the Office close-up; its models name the session's model. */
  account?: (AccountLike & Partial<Pick<Account, 'models'>>) | null;
  /**
   * The session's chosen model (`Conversation.model`) and the id it runs (`LiveSessionState.model`). The lead names them as the header
   * pill does (`modelLabel`): "Sonnet" for a session running claude-sonnet-5-5, "Opus" for a stored opus[1m] — never the raw id.
   */
  chosenModel?: string;
  runningModel?: string;
  /** Why the session's account can't send now (SessionView's composer reason): a Restart menu's "Ask Claude…" is disabled with it. */
  sendBlock?: string;
}

/** Terminal / external sessions: how often the task list is re-read while one of their tasks is live. */
export const DISK_REFRESH_MS = 5_000;
/** At most one announcement this often. */
const ANNOUNCE_MS = 2_000;

export function AgentsTab({ conversationId, account, chosenModel, runningModel, sendBlock }: AgentsTabProps) {
  const model = chosenModel || runningModel || account?.models?.length ? modelLabel(chosenModel, runningModel, account?.models) : undefined;
  const ensure = useBackgroundStore((s) => s.ensure);
  const stop = useBackgroundStore((s) => s.stop);
  const tasks = useBackgroundTasks(conversationId);
  const now = useNow(1_000);
  const motion = useMotionBudget();
  const setting = useAppStore((s) => s.settings?.agentsView);
  const convView = useAgentsViewStore((s) => s.byConv[conversationId]);
  const officeIssue = useAgentsViewStore((s) => s.office.issue);
  const [transcript, setTranscript] = useState<TranscriptTarget | null>(null);

  useEffect(() => {
    void ensure(conversationId);
  }, [conversationId, ensure]);

  const drawable = hasDrawableAgents(tasks);
  const office = useMemo(() => officeAvailability(), []);
  const resolved = resolveAgentsView({ view: convView?.view, setting, drawable, office, officeIssue });
  const effective = resolved.effective;
  const activity = useAgentActivity(conversationId, drawable && (effective === 'graph' || effective === 'office'));
  // The scope on screen stays put: the default follows the live work only until Graph or Office shows a scope; after that the
  // shown scope stays while the session still has it (a finished workflow still exists), so the view never jumps away when a
  // workflow ends. It is remembered per session in agentsViewStore (in memory), so leaving the Agents tab or the session and coming
  // back shows the same scope while it exists; once it is gone the default rules pick again. A header pick (scopeKey) always wins.
  const shownKey = convView?.shownKey;
  const view = useMemo(
    () => buildAgentsView({ tasks, activity, now, scopeKey: convView?.scopeKey, shownKey }),
    [tasks, activity, now, convView?.scopeKey, shownKey],
  );
  const onScreen = effective !== 'list' ? view.scope?.key : undefined;
  useEffect(() => {
    if (onScreen && onScreen !== shownKey) useAgentsViewStore.getState().setShown(conversationId, onScreen);
  }, [conversationId, onScreen, shownKey]);

  // Terminal / external sessions: no session.background after the seed, so re-read while one of their tasks is live.
  const diskLive = tasks.some((t) => !t.ambient && isTaskLive(t.status) && t.source !== 'live');
  useEffect(() => {
    if (!diskLive) return;
    const id = setInterval(() => void useBackgroundStore.getState().refresh(conversationId), DISK_REFRESH_MS);
    return () => clearInterval(id);
  }, [conversationId, diskLive]);

  // One polite live region for Graph and Office: what finished, failed or started, coalesced to one sentence every 2 s.
  const [announcement, setAnnouncement] = useState('');
  const announced = useRef<{ scope: AgentsScope | null; at: number }>({ scope: null, at: 0 });
  useEffect(() => {
    const last = announced.current;
    if (effective === 'list') {
      last.scope = view.scope;
      return;
    }
    const t = Date.now();
    if (t - last.at < ANNOUNCE_MS) return;
    const text = announce(last.scope, view.scope);
    last.scope = view.scope;
    if (text) {
      last.at = t;
      setAnnouncement(text);
    }
  }, [view.scope, effective]);
  // The Graph's zoom keys say the level they land on in the same region; the agents' next sentence waits its 2 s behind it.
  const say = useCallback((text: string) => {
    announced.current.at = Date.now();
    setAnnouncement(text);
  }, []);

  const onViewChange = useCallback((v: AgentsViewKind) => useAgentsViewStore.getState().setView(conversationId, v), [conversationId]);
  const onScopeChange = useCallback((key: string) => useAgentsViewStore.getState().setScope(conversationId, key), [conversationId]);
  const onOpen = useCallback((key: string | undefined) => useAgentsViewStore.getState().setOpen(conversationId, key), [conversationId]);
  const onOpenInGraph = useCallback(
    (key: string) => {
      const s = useAgentsViewStore.getState();
      s.setOpen(conversationId, key);
      s.setView(conversationId, 'graph');
    },
    [conversationId],
  );
  const onStop = useCallback((taskId: string) => stop(conversationId, taskId), [conversationId, stop]);
  const closeTranscript = useCallback(() => setTranscript(null), []);

  if (view.empty) {
    return (
      <EmptyState className="flex-1" icon={Bot} title="No background work">
        Sub-agents and workflows this session launches in the background show up here, with their progress and a Stop button.
      </EmptyState>
    );
  }

  const scope = view.scope;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="agents-tab" data-view={effective}>
      <AgentsHeaderBar
        model={view}
        tasks={tasks}
        resolved={resolved}
        onViewChange={onViewChange}
        onScopeChange={onScopeChange}
        onStopWorkflow={onStop}
      />
      {resolved.banner && (
        <div className="shrink-0 px-4 pt-3">
          <Banner
            tone="info"
            title={resolved.banner.text}
            actions={
              resolved.banner.retry ? (
                <Button size="sm" variant="secondary" onClick={() => useAgentsViewStore.getState().clearOfficeIssue()}>
                  Try again
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
      {effective === 'list' || !scope ? (
        <AgentsList conversationId={conversationId} tasks={tasks} now={now} sendBlock={sendBlock} onStop={onStop} />
      ) : effective === 'office' ? (
        <OfficeSlot
          conversationId={conversationId}
          scope={scope}
          now={now}
          motion={motion}
          openKey={convView?.openKey}
          onOpen={onOpen}
          onOpenInGraph={onOpenInGraph}
          onOpenTranscript={setTranscript}
          onStopAgent={onStop}
          account={account}
          model={model}
        />
      ) : (
        <AgentsGraph
          conversationId={conversationId}
          scope={scope}
          now={now}
          motion={motion}
          openKey={convView?.openKey}
          onOpen={onOpen}
          onStopAgent={onStop}
          accountAlias={account?.alias}
          model={model}
          onAnnounce={say}
        />
      )}
      {effective !== 'list' && (
        <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="agents-announcer">
          {announcement}
        </div>
      )}
      {effective === 'office' && <AgentTranscriptDrawer conversationId={conversationId} target={transcript} onClose={closeTranscript} />}
    </div>
  );
}
