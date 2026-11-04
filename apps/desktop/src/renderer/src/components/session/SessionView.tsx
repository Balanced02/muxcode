// Active session (DESIGN §5, §6.1; A SrMh4, B smqda): header 52 (title/meta, model, Session account), toolbar 36 (Chat Files
// Git Tasks Terminal · MCP), the availability banner, then the tab: transcript + permission card + composer for Chat, or the
// Files / Git / Tasks / Terminal views. A Grok session (ARCHITECTURE §2e, DESIGN §6.22) keeps what is the agent's own out: no Computer,
// browser or Chrome indicators, no Browser tab, and an Agents tab that says why it does not open (PROVIDER_CAPS).

import { AppWindowMac, Bot, CircleAlert, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ChatItem } from '@shared/chat';
import type { Segment } from '@shared/models';
import { PROVIDER_CAPS, featureUnavailableReason, providerOf } from '@shared/providers';
import type { SessionTab } from '../../lib/router';
import { useAccount } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useBackgroundRunningCount, useBackgroundStore } from '../../state/backgroundStore';
import { useBrowserPresence } from '../../state/browserStore';
import { useGitChangeCount, useGitWatch } from '../../state/gitStore';
import { useProject, useSummary } from '../../state/projectsStore';
import { sessionTasks, useSessionEntry, useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { useUsage } from '../../state/usageStore';
import { AgentsTab } from './agents/AgentsTab';
import { BrowserView } from './browser/BrowserView';
import { TerminalView } from '../terminal/TerminalView';
import { Button } from '../ui/Button';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { AvailabilityBanner, composerDisabledReason, sessionAvailability, useBannerDismissal } from './AvailabilityBanner';
import { BackgroundLimitNotice } from './BackgroundLimitNotice';
import { ChatSurface } from './ChatSurface';
import { SessionChatProvider, currentProviderOf, segmentProviders, useNow, userInitialOf, type SessionChatContext } from './chat/SessionContext';
import { Transcript } from './chat/Transcript';
import { Composer } from './Composer';
import { FilesTab } from './files/FilesTab';
import { GitTab } from './git/GitTab';
import { BrowserIndicator } from './BrowserIndicator';
import { ComputerBanner, ComputerIndicator } from './ComputerIndicator';
import { McpIndicator } from './McpIndicator';
import { PermissionPrompt } from './PermissionPrompt';
import { SessionHeader } from './SessionHeader';
import { SessionToolbar } from './SessionToolbar';
import { TasksTab } from './tasks/TasksTab';

export interface SessionViewProps {
  conversationId: string;
  tab: SessionTab;
}

const EMPTY_ITEMS: ChatItem[] = [];

export function SessionView({ conversationId, tab }: SessionViewProps) {
  const openSession = useSessionStore((s) => s.open);
  const loadEarlier = useSessionStore((s) => s.loadEarlier);
  const ensureBackground = useBackgroundStore((s) => s.ensure);
  useEffect(() => {
    void openSession(conversationId);
    // Seed background work + subscribe, so the toolbar badge and header pill show even before the Agents tab is opened.
    void ensureBackground(conversationId);
  }, [conversationId, openSession, ensureBackground]);

  const entry = useSessionEntry(conversationId);
  const summary = useSummary(conversationId);
  const navigate = useUiStore((s) => s.navigate);
  const openSwitcher = useUiStore((s) => s.openSwitcher);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const userName = useAppStore((s) => s.appInfo?.git?.userName);

  const conversation = entry?.conversation ?? summary?.conversation;
  const items = entry?.items ?? EMPTY_ITEMS;
  const live = entry?.live ?? summary?.live;
  const accountId = live?.accountId ?? summary?.accountId ?? conversation?.segments.at(-1)?.accountId ?? conversation?.initialAccountId;
  const account = useAccount(accountId);
  const usage = useUsage(accountId);
  const project = useProject(conversation?.projectId);
  const earlier = entry?.earlier;
  const tasks = useMemo(() => sessionTasks(items, earlier), [items, earlier]);
  const onLoadEarlier = useCallback(() => loadEarlier(conversationId), [loadEarlier, conversationId]);
  const agentCount = useBackgroundRunningCount(conversationId);
  // B9: the Browser tab's dot — Claude is using the session's agent browser, or a page waits for the owner (that wins).
  const browserPresence = useBrowserPresence(conversationId);
  const now = useNow(30_000);
  // The toolbar's Git count follows the folder while the session is on screen, with the Changes panel hidden too.
  useGitWatch(conversation?.cwd);
  const gitCount = useGitChangeCount(conversation?.cwd) ?? summary?.changes?.files;

  const availability = sessionAvailability(account, usage, live, now);
  const bannerKey = availability && account ? `${account.id}:${availability.kind}:${availability.resetsAt ?? ''}` : '';
  const [dismissed, dismiss, restore] = useBannerDismissal(bannerKey);
  const bannerRef = useRef<HTMLDivElement>(null);
  const showBanner = !!availability && !!account && !dismissed;

  // Stable identity: the chat context (and every transcript row reading it) must not change on each streaming update.
  const bannerState = useRef({ available: false, dismissed, restore });
  bannerState.current = { available: !!availability, dismissed, restore };
  const focusBanner = useCallback(() => {
    const s = bannerState.current;
    if (!s.available) return false;
    if (s.dismissed) s.restore();
    requestAnimationFrame(() => bannerRef.current?.querySelector<HTMLButtonElement>('button[data-banner-action]')?.focus());
    return true;
  }, []);

  // Which agent wrote each segment (a Grok turn carries Grok's mark, DESIGN §6.1): primitives, so streaming leaves the context alone.
  const segments = conversation?.segments;
  const grokSegments = segments?.filter((s) => providerOf(s) === 'grok').map((s) => s.index).join(',') ?? '';
  const copilotSegments = segments?.filter((s) => providerOf(s) === 'copilot').map((s) => s.index).join(',') ?? '';
  const codexSegments = segments?.filter((s) => providerOf(s) === 'codex').map((s) => s.index).join(',') ?? '';
  const latestSegment = segments?.reduce<Segment | undefined>((a, b) => (!a || b.index > a.index ? b : a), undefined);
  const latestIndex = latestSegment?.index ?? -1;
  const currentProvider = currentProviderOf(live, latestSegment, account);
  const chatContext = useMemo<SessionChatContext>(
    () => ({
      conversationId, cwd: conversation?.cwd, userInitial: userInitialOf(userName), focusBanner,
      providerAt: segmentProviders(
        grokSegments ? grokSegments.split(',').map(Number) : [], latestIndex, currentProvider,
        copilotSegments ? copilotSegments.split(',').map(Number) : [],
        codexSegments ? codexSegments.split(',').map(Number) : [],
      ),
    }),
    [conversationId, conversation?.cwd, userName, focusBanner, grokSegments, copilotSegments, codexSegments, latestIndex, currentProvider],
  );

  if (entry?.status === 'error' && !conversation) {
    return (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        tone="error"
        title="Couldn't open this session"
        action={<Button variant="secondary" icon={RotateCw} onClick={() => void openSession(conversationId, { force: true })}>Try again</Button>}
      >
        <span className="selectable font-mono text-[11.5px]">{entry.error}</span>
      </EmptyState>
    );
  }

  const phase = live?.phase;
  const running = phase === 'running' || phase === 'starting';
  const pending = live?.pendingPermissions ?? [];
  const loadingItems = !entry || (entry.status === 'loading' && entry.items.length === 0);
  const openTasks = tasks.filter((t) => t.status !== 'completed').length;
  const repoName = (project?.path ?? conversation?.cwd ?? '').replace(/\/+$/, '').split('/').at(-1);

  const disabledReason = composerDisabledReason(phase, availability, account?.alias);
  const caps = PROVIDER_CAPS[currentProvider];
  const agentsOff = featureUnavailableReason('backgroundAgents', currentProvider);
  const browserOff = featureUnavailableReason('agentBrowser', currentProvider);

  return (
    <SessionChatProvider value={chatContext}>
      {/* On the Chat tab the whole column is the file drop zone and takes type-to-focus for the composer (ChatSurface). */}
      <ChatSurface enabled={tab === 'chat'} className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="session-view">
        <SessionHeader
          conversationId={conversationId} conversation={conversation} items={items} earlier={earlier} live={live} account={account} loading={loadingItems}
          provider={currentProvider}
        />
        <SessionToolbar
          tab={tab}
          onTabChange={(t) => navigate({ name: 'session', conversationId, tab: t })}
          gitCount={gitCount}
          taskCount={openTasks}
          agentCount={agentCount}
          browserState={conversation?.browserProfileId && caps.agentBrowser ? (browserPresence.waiting ? 'waiting' : browserPresence.live ? 'live' : undefined) : undefined}
          {...(browserOff ? { hidden: ['browser'] as const } : {})}
          {...(agentsOff ? { unavailable: { agents: agentsOff } } : {})}
          right={(
            <>
              {caps.computer && (
              <ComputerIndicator
                conversationId={conversationId}
                enabled={conversation?.computer === true}
                computer={live?.computer}
                pending={pending}
                running={!!live && live.phase !== 'closed' && live.pid !== undefined}
              />
              )}
              {(caps.chrome || caps.agentBrowser) && (
              <BrowserIndicator
                conversationId={conversationId}
                chromeEnabled={conversation?.chrome === true}
                chrome={live?.chrome}
                browserProfileId={conversation?.browserProfileId}
                browser={live?.browser}
                running={!!live && live.phase !== 'closed' && live.pid !== undefined}
                account={account}
              />
              )}
              <McpIndicator account={account} cwd={conversation?.cwd} liveServers={live?.mcpServers} />
            </>
          )}
        />
        {caps.computer && <ComputerBanner conversationId={conversationId} computer={live?.computer} />}
        {showBanner && (
          <AvailabilityBanner
            ref={bannerRef}
            account={account!}
            state={availability!}
            onSwitchAccount={() => openSwitcher({ conversationId })}
            onViewAccount={() => navigate({ name: 'accounts' })}
            onReconnect={() => openSignIn({ reloginAccountId: account!.id })}
            onDismiss={dismiss}
          />
        )}
        <div id="session-tabpanel" role="tabpanel" aria-labelledby={`session-tab-${tab}`} className="flex min-h-0 flex-1 flex-col">
          {tab === 'chat' && (
            <>
              {loadingItems ? (
                <TranscriptSkeleton />
              ) : entry?.status === 'error' && entry.items.length === 0 ? (
                // The sidebar knows the session, but its transcript could not be loaded: say so instead of "No messages yet".
                <EmptyState
                  className="flex-1"
                  icon={CircleAlert}
                  tone="error"
                  title="Couldn't load this conversation"
                  action={<Button variant="secondary" icon={RotateCw} onClick={() => void openSession(conversationId, { force: true })}>Try again</Button>}
                >
                  <span className="selectable font-mono text-[11.5px]">{entry.error}</span>
                </EmptyState>
              ) : (
                <Transcript
                  key={conversationId}
                  items={items}
                  running={running}
                  earlier={earlier}
                  onLoadEarlier={onLoadEarlier}
                  loadingEarlier={entry?.loadingEarlier}
                />
              )}
              {/* The background time-limit notice sits just above the composer card; above a waiting permission card instead, so the
                  card that needs a decision stays next to the input (DESIGN §6.1). */}
              {pending.length > 0 && (
                <BackgroundLimitNotice conversationId={conversationId} sendBlock={disabledReason} className="mx-auto max-w-[832px] shrink-0 px-4 py-2" />
              )}
              {pending.length > 0 && <PermissionPrompt conversationId={conversationId} requests={pending} />}
              <Composer
                notice={pending.length === 0 ? <BackgroundLimitNotice conversationId={conversationId} sendBlock={disabledReason} className="mb-2" /> : undefined}
                conversationId={conversationId}
                cwd={conversation?.cwd}
                account={account}
                repoName={repoName}
                branch={summary?.branch ?? conversation?.worktree?.branch}
                running={running}
                canStop={phase === 'running'}
                awaitingPermission={pending.length > 0}
                disabledReason={disabledReason}
                busy={phase === 'switching'}
              />
            </>
          )}
          {tab === 'files' && <FilesTab cwd={conversation?.cwd} />}
          {tab === 'git' && <GitTab cwd={conversation?.cwd} sessionTitle={conversation?.title} />}
          {tab === 'tasks' && <TasksTab tasks={tasks} loading={loadingItems} />}
          {tab === 'agents' && (agentsOff ? (
            // ⌘6 still routes here on a Grok session: the tab says why there is nothing to show rather than an empty Agents view.
            <div className="flex min-h-0 flex-1 flex-col" data-testid="agents-unavailable">
              <EmptyState className="flex-1" icon={Bot} title="No Agents view on Grok sessions">{agentsOff}</EmptyState>
            </div>
          ) : (
            <AgentsTab conversationId={conversationId} account={account} chosenModel={conversation?.model} runningModel={live?.model} sendBlock={disabledReason} />
          ))}
          {tab === 'terminal' && <TerminalView conversationId={conversationId} kind="shell" variant="tab" />}
          {tab === 'browser' && (browserOff ? (
            <div className="flex min-h-0 flex-1 flex-col" data-testid="browser-unavailable">
              <EmptyState className="flex-1" icon={AppWindowMac} title="No agent browser on Grok sessions">{browserOff}</EmptyState>
            </div>
          ) : (
            <BrowserView conversationId={conversationId} variant="tab" />
          ))}
        </div>
      </ChatSurface>
    </SessionChatProvider>
  );
}

function TranscriptSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-[832px] flex-1 flex-col justify-end gap-[22px] px-7 py-5" aria-busy="true" aria-label="Loading conversation">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3">
          <Skeleton width={24} height={24} rounded="md" />
          <div className="flex flex-1 flex-col gap-2 pt-1">
            <Skeleton lines={i === 1 ? 2 : 3} height={11} />
          </div>
        </div>
      ))}
    </div>
  );
}
