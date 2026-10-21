// A session's own window (DESIGN §6.20, ARCHITECTURE §6 session windows): the session and nothing else. It is AppShell without the
// sidebar, around the same SessionView and RightPanel the main window shows — every tab, the docks, the composer, the handoff route —
// with the window's own title bar: the session's name, project and account in the centre, and on the right a labelled "Move back"
// button, the "2 need you" pill, the right-panel toggle and the ⌘K pill. It never shows another session or an app page: the route gate
// (uiStore) hands those to the main window. A session archived or deleted while it is out here says so, with Close window. Until the owner
// says Got it, the window also says once how to give it a desktop of its own (DesktopTip).

import { AppWindow, Archive, SearchX } from 'lucide-react';
import { useEffect } from 'react';
import type { Conversation } from '@shared/models';
import { routeConversationId, type Route } from '../../lib/router';
import { goneReason, type SessionGone } from '../../lib/sessionGone';
import { moveBackToMain } from '../../lib/sessionWindows';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccount } from '../../state/accountsStore';
import { useProject, useProjectsStore, useSummary } from '../../state/projectsStore';
import { useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { useIsProjectOut } from '../../state/windowsStore';
import { api, errorMessage } from '../../lib/api';
import { HandoffView } from '../handoff/HandoffView';
import { AppShell } from '../layout/AppShell';
import { RightPanel } from '../panels/RightPanel';
import { SessionView } from '../session/SessionView';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/Surfaces';
import { Tooltip } from '../ui/Tooltip';
import { DesktopTip } from './DesktopTip';
import { NeedYouPill } from './NeedYouPill';
import { SESSION_TITLEBAR_COMPACT_WIDTH } from './sessionWindowLayout';
import { AppWindowArrowIn } from './windowIcons';

/** The route this window shows: its own session or handoff route, else its session's chat (the gate keeps anything else out). */
export function sessionWindowRoute(route: Route, own: string): Extract<Route, { name: 'session' | 'handoff' }> {
  if ((route.name === 'session' || route.name === 'handoff') && routeConversationId(route) === own) return route;
  return { name: 'session', conversationId: own, tab: 'chat' };
}

/** The window's name in the Window menu, the Dock and macOS Mission Control: "<session> · <project>" (main stays "MuxCode"). */
export function sessionWindowTitle(title: string | undefined, project: string | undefined): string | undefined {
  const t = title?.trim();
  if (!t) return undefined;
  return project ? `${t} · ${project}` : t;
}

/**
 * The session as this window knows it: the session list's summary, else the conversation it loaded. A session archived or deleted while
 * out is no longer listed, and its window still names it (DESIGN §6.20 "Gone": the title bar keeps its name, and the card says it).
 */
export function useWindowConversation(conversationId: string): Conversation | undefined {
  const listed = useSummary(conversationId)?.conversation;
  const loaded = useSessionStore((s) => s.sessions[conversationId]?.conversation);
  return listed ?? loaded;
}

/** Why the session this window holds is no longer there: archived or deleted while it was out (null while it is there; lib/sessionGone). */
export function useSessionGone(conversationId: string): SessionGone {
  const listed = useProjectsStore((s) => s.summaries.some((x) => x.conversation.id === conversationId));
  const listReady = useProjectsStore((s) => s.status.summaries === 'ready');
  const archived = useSessionStore((s) => s.sessions[conversationId]?.conversation?.archived === true);
  return goneReason({ archived, listed, listReady });
}

export function SessionWindowShell({ conversationId }: { conversationId: string }) {
  const route = sessionWindowRoute(useUiStore((s) => s.route), conversationId);
  const conversation = useWindowConversation(conversationId);
  const project = useProject(conversation?.projectId);
  const gone = useSessionGone(conversationId);
  const title = sessionWindowTitle(conversation?.title, project?.name);

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  const titleCenter = <SessionWindowTitle conversationId={conversationId} />;
  const titleRight = (
    <>
      <MoveBackButton conversationId={conversationId} />
      <NeedYouPill exclude={conversationId} />
    </>
  );

  if (gone) {
    // Nothing of a session that is gone goes back to the main window, so the title bar offers no Move back (sample b-7 "Gone"): Close
    // window, in the empty state, is the only way out. The pill stays: other sessions may still need the owner.
    return (
      <AppShell titleCenter={titleCenter} titleRight={<NeedYouPill exclude={conversationId} />}>
        <SessionWindowGone conversationId={conversationId} reason={gone} title={conversation?.title} />
      </AppShell>
    );
  }
  if (route.name === 'handoff') {
    return (
      <AppShell titleCenter={titleCenter} titleRight={titleRight}>
        <HandoffView key={`${route.conversationId}:${route.toAccountId}`} conversationId={route.conversationId} toAccountId={route.toAccountId} />
        <DesktopTip />
      </AppShell>
    );
  }
  return (
    <AppShell titleCenter={titleCenter} titleRight={titleRight} rightPanel={<RightPanel key={conversationId} conversationId={conversationId} />}>
      <SessionView key={conversationId} conversationId={conversationId} tab={route.tab} />
      <DesktopTip />
    </AppShell>
  );
}

/** Title-bar centre: the window glyph, "Fix flaky login test · Harbor", then the session's account (compact: the name only). */
function SessionWindowTitle({ conversationId }: { conversationId: string }) {
  const summary = useSummary(conversationId);
  const conversation = useWindowConversation(conversationId);
  const project = useProject(conversation?.projectId);
  const liveAccountId = useSessionStore((s) => s.sessions[conversationId]?.live?.accountId);
  const account = useAccount(liveAccountId ?? summary?.accountId);
  const compact = useUiStore((s) => s.windowWidth < SESSION_TITLEBAR_COMPACT_WIDTH);
  const title = conversation?.title;
  if (!title) return null;
  const full = sessionWindowTitle(title, project?.name);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 whitespace-nowrap text-text-3" title={full} data-testid="titlebar-session">
      {!compact && <AppWindow aria-hidden size={13} strokeWidth={2} className="shrink-0" />}
      <span className="truncate font-medium">{title}</span>
      {project && (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">{project.name}</span>
        </>
      )}
      {!compact && account && (
        <span className="ml-1.5 flex shrink-0 items-center gap-[5px] border-l border-border pl-2" data-testid="titlebar-account">
          <AccountMonogram account={account} size={16} decorative />
          <span className="font-mono text-[11.5px] text-text-2">{account.alias}</span>
        </span>
      )}
    </span>
  );
}

/**
 * "Move back": the session goes back to the main window, which comes forward at it (compact: the glyph only). A session whose project is
 * out in a window of its own goes back to that window instead (DESIGN §6.21), and the button says so.
 */
export function MoveBackButton({ conversationId }: { conversationId: string }) {
  const compact = useUiStore((s) => s.windowWidth < SESSION_TITLEBAR_COMPACT_WIDTH);
  const projectOut = useIsProjectOut(useWindowConversation(conversationId)?.projectId);
  const label = projectOut ? 'Move back to project window' : 'Move back to main window';
  return (
    <Tooltip
      content={(
        <span className="flex flex-col">
          <span>{label}</span>
          <span className="font-normal text-text-3">Closing this window does the same</span>
        </span>
      )}
      shortcut={shortcutGlyph('sessionWindow')}
    >
      <button
        type="button"
        aria-label={label}
        onClick={() => void moveBackToMain(conversationId)}
        className={
          'no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control text-[12px] font-medium text-text-2 transition-colors duration-150 '
          + 'hover:bg-chrome-hover hover:text-text '
          + (compact ? 'w-7 justify-center' : 'pr-[9px] pl-[7px]')
        }
        data-testid="session-window-move-back"
      >
        <AppWindowArrowIn size={compact ? 16 : 15} strokeWidth={1.9} aria-hidden className="shrink-0" />
        {!compact && <span>Move back</span>}
      </button>
    </Tooltip>
  );
}

/** The session went while it was out here (DESIGN §6.20 "gone"): nothing to show, and the window only closes. */
function SessionWindowGone({ conversationId, reason, title }: { conversationId: string; reason: 'archived' | 'deleted'; title?: string }) {
  const name = title?.trim() ? `“${title.trim()}”` : 'This session';
  const openArchived = () => {
    api.windows.showMain({ hash: '#/settings/storage' }).catch((err) => console.warn('[windows] showMain failed', errorMessage(err)));
  };
  return (
    <EmptyState
      className="flex-1"
      icon={reason === 'archived' ? Archive : SearchX}
      title={reason === 'archived' ? 'This session was archived' : 'This session was deleted'}
      action={(
        <>
          <Button variant="primary" onClick={() => window.close()} data-testid="session-window-close">Close window</Button>
          {reason === 'archived' && <Button variant="ghost" onClick={openArchived}>Open Archived</Button>}
        </>
      )}
    >
      <span data-testid="session-window-gone" data-conversation-id={conversationId}>
        {reason === 'archived'
          ? `${name} was archived while it was out here. It’s in Settings › Storage › Archived, where you can restore it.`
          : `${name} was deleted while it was out here.`}
      </span>
    </EmptyState>
  );
}
