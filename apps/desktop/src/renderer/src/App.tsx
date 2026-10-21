// Root component: routes (ARCHITECTURE §6) into the Variant A shell and mounts the overlays from uiStore.
// Data loading, events, theme and shortcuts are wired once in lib/bootstrap.ts (main.tsx).

import { CircleAlert, Compass, RotateCw } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { AccountsView } from './components/accounts/AccountsView';
import { ComputerSetup } from './components/computer/ComputerSetup';
import { HandoffView } from './components/handoff/HandoffView';
import { HomeView } from './components/home/HomeView';
import { NewSessionPopover } from './components/home/NewSessionPopover';
import { NewWorkspaceDialog } from './components/home/NewWorkspaceDialog';
import { WorkspaceView } from './components/home/WorkspaceView';
import { AppShell } from './components/layout/AppShell';
import { MissionControlView } from './components/mission/MissionControlView';
import { UnsavedChangesGuard } from './components/editor/UnsavedChangesGuard';
import { RoutinesView } from './components/routines/RoutinesView';
import { OnboardingView } from './components/onboarding/OnboardingView';
import { SignInDialog } from './components/onboarding/SignInDialog';
import { CommandPalette } from './components/palette/CommandPalette';
import { RightPanel } from './components/panels/RightPanel';
import { SessionView } from './components/session/SessionView';
import { SettingsView } from './components/settings/SettingsView';
import { Sidebar } from './components/sidebar/Sidebar';
import { mostRecentProjectId } from './components/sidebar/sidebarModel';
import { AccountSwitcher } from './components/switcher/AccountSwitcher';
import { Button } from './components/ui/Button';
import { GalleryView } from './components/ui/gallery/GalleryView';
import { EmptyState, Skeleton } from './components/ui/Surfaces';
import { Toaster } from './components/ui/Toaster';
import { TooltipProvider } from './components/ui/Tooltip';
import { DesktopTip } from './components/windows/DesktopTip';
import { PopOutButton } from './components/windows/PopOutButton';
import { PoppedPlaceholder } from './components/windows/PoppedPlaceholder';
import { ProjectOutPlaceholder } from './components/windows/ProjectOutPlaceholder';
import {
  ProjectWindowGone, ProjectWindowTitle, ProjectWindowTitleRight, useProjectGone, useProjectWindowTitle,
} from './components/windows/ProjectWindowChrome';
import { SaveFirstDialog } from './components/windows/SaveFirstDialog';
import { SessionWindowShell } from './components/windows/SessionWindowShell';
import { ProjectTearOffGhost, TearOffGhost } from './components/windows/TearOffGhost';
import { plural } from './lib/format';
import { routeConversationId, type Route } from './lib/router';
import { projectWindowId, sessionWindowId } from './lib/windowMode';
import { useAppStore } from './state/appStore';
import { useProjectsStore } from './state/projectsStore';
import { useUiStore } from './state/uiStore';
import { useIsPopped, useIsProjectOut, useSessionHost, useWindowsStore } from './state/windowsStore';

export default function App() {
  const own = sessionWindowId();
  const project = projectWindowId();
  return (
    <TooltipProvider>
      {own !== undefined ? <SessionWindowRoutes conversationId={own} /> : project !== undefined ? <ProjectWindowRoutes projectId={project} /> : <Routes />}
      <Overlays />
      <Toaster />
      <UnsavedChangesGuard />
    </TooltipProvider>
  );
}

function Routes() {
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const status = useAppStore((s) => s.status);
  const error = useAppStore((s) => s.error);
  const onboardingComplete = useAppStore((s) => s.settings?.onboardingComplete);
  const reload = useAppStore((s) => s.load);

  // First launch: everything except the gallery goes through onboarding until setup.completeOnboarding().
  useEffect(() => {
    if (onboardingComplete === false && route.name !== 'onboarding' && route.name !== 'gallery') navigate({ name: 'onboarding' }, { replace: true });
  }, [onboardingComplete, route.name, navigate]);

  if (route.name === 'gallery') {
    return (
      <AppShell titleCenter={<CenterTitle>Component gallery</CenterTitle>}>
        <GalleryView />
      </AppShell>
    );
  }

  if (status === 'error') {
    return (
      <AppShell titleCenter={null}>
        <EmptyState
          className="flex-1"
          icon={CircleAlert}
          tone="error"
          title="MuxCode couldn't reach its backend"
          action={<Button variant="secondary" icon={RotateCw} onClick={() => void reload()}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11.5px]">{error}</span>
        </EmptyState>
      </AppShell>
    );
  }

  if (status !== 'ready') return <BootSkeleton />;
  return <RouteView route={route} />;
}

/**
 * A session's own window (DESIGN §6.20): its session and nothing else. No onboarding redirect (a session only leaves the main window once
 * setup is done), no sidebar in the loading skeleton, and every route but its own session's is the main window's (uiStore's gate).
 */
function SessionWindowRoutes({ conversationId }: { conversationId: string }) {
  const status = useAppStore((s) => s.status);
  const error = useAppStore((s) => s.error);
  const reload = useAppStore((s) => s.load);
  // Its carry (the draft, a handoff in progress) and its terminals are taken over before the session's views mount (lib/sessionHandover).
  const takingOver = useWindowsStore((s) => s.status !== 'idle' && !s.tookOver);
  if (status === 'error') {
    return (
      <AppShell titleCenter={null}>
        <EmptyState
          className="flex-1"
          icon={CircleAlert}
          tone="error"
          title="MuxCode couldn't reach its backend"
          action={<Button variant="secondary" icon={RotateCw} onClick={() => void reload()}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11.5px]">{error}</span>
        </EmptyState>
      </AppShell>
    );
  }
  if (status !== 'ready' || takingOver) return <BootSkeleton sidebar={false} />;
  return <SessionWindowShell conversationId={conversationId} />;
}

/**
 * A project's own window (DESIGN §6.21): MuxCode scoped to that project — its sidebar group, its page and its sessions — with its own
 * title bar pieces (Move back, the pill for the sessions outside it). No onboarding redirect (a project only leaves the main window once
 * setup is done); every route that is not the project's is the main window's (uiStore's gate). Until it has taken over what main lists
 * for it (its sessions' carries and terminals) it shows its loading skeleton. A project removed while out here says so, with Close window.
 */
function ProjectWindowRoutes({ projectId }: { projectId: string }) {
  const route = useUiStore((s) => s.route);
  const status = useAppStore((s) => s.status);
  const error = useAppStore((s) => s.error);
  const reload = useAppStore((s) => s.load);
  const takingOver = useWindowsStore((s) => s.status !== 'idle' && !s.tookOver);
  const gone = useProjectGone(projectId);
  useProjectWindowTitle(projectId);
  if (status === 'error') {
    return (
      <AppShell titleCenter={null}>
        <EmptyState
          className="flex-1"
          icon={CircleAlert}
          tone="error"
          title="MuxCode couldn't reach its backend"
          action={<Button variant="secondary" icon={RotateCw} onClick={() => void reload()}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11.5px]">{error}</span>
        </EmptyState>
      </AppShell>
    );
  }
  if (status !== 'ready' || takingOver) return <BootSkeleton />;
  if (gone) {
    // Nothing of a project that is gone goes back, so no Move back: Close window, in the empty state, is the only way out.
    return (
      <AppShell titleCenter={<ProjectWindowTitle projectId={projectId} />} titleRight={<ProjectWindowTitleRight projectId={projectId} />}>
        <ProjectWindowGone projectId={projectId} />
      </AppShell>
    );
  }
  return <RouteView route={route} projectWindow={projectId} />;
}

function RouteView({ route, projectWindow }: { route: Route; projectWindow?: string }) {
  const navigate = useUiStore((s) => s.navigate);
  const conversationId = routeConversationId(route);
  // The main window never shows a session another window holds (DESIGN §6.20): its route shows the popped session's card instead, and
  // until main's list of popped sessions has arrived nothing of a session is mounted (it may be one of them). A session whose project is
  // out in a window of its own shows that project's card (DESIGN §6.21); so does the project's own page.
  const host = useSessionHost(conversationId);
  const popped = useIsPopped(conversationId);
  const sessionProject = useProjectsStore((s) => (conversationId ? s.summaries.find((x) => x.conversation.id === conversationId)?.conversation.projectId : undefined));
  const sessionProjectOut = useIsProjectOut(sessionProject);
  const pageProjectOut = useIsProjectOut(route.name === 'workspace' ? route.projectId : undefined);
  // While a project is out, a session the main window's list does not know yet may be that project window's: nothing of it is mounted
  // here until the list says (a reloaded main window on such a session's route, say).
  const anyProjectOut = useWindowsStore((s) => s.projects.length > 0);
  const sessionsListed = useProjectsStore((s) => s.status.summaries === 'ready' || s.status.summaries === 'error');
  const undecided = anyProjectOut && !projectWindow && conversationId !== undefined && sessionProject === undefined && !sessionsListed;
  const listing = useWindowsStore((s) => s.status === 'loading') || undecided;
  const sidebar = <Sidebar {...(projectWindow ? { scopeProjectId: projectWindow } : {})} />;
  // A project window's own title-bar pieces, before whatever the route adds (the session's pop-out button).
  const extra = projectWindow ? <ProjectWindowTitleRight projectId={projectWindow} /> : undefined;
  const tip = projectWindow ? <DesktopTip /> : null;
  if (conversationId !== undefined && (route.name === 'session' || route.name === 'handoff')) {
    if (listing) return <BootSkeleton />;
    if (host === 'elsewhere') {
      // Nothing in the title bar's centre (sample b-4): the session lives in another window, and only the card below names it.
      return (
        <AppShell sidebar={sidebar} titleCenter={null} titleRight={extra}>
          {!projectWindow && !popped && sessionProject !== undefined && sessionProjectOut
            ? <ProjectOutPlaceholder key={conversationId} projectId={sessionProject} conversationId={conversationId} />
            : <PoppedPlaceholder key={conversationId} conversationId={conversationId} />}
        </AppShell>
      );
    }
  }
  if (!projectWindow && route.name === 'workspace' && pageProjectOut) {
    if (listing) return <BootSkeleton />;
    return (
      <AppShell sidebar={sidebar} titleCenter={null}>
        <ProjectOutPlaceholder key={route.projectId} projectId={route.projectId} />
      </AppShell>
    );
  }
  if (projectWindow && route.name !== 'session' && route.name !== 'handoff' && route.name !== 'workspace') {
    // Only for a moment (the gate hands anything else to the main window and puts this window back on its page): its page.
    return (
      <AppShell sidebar={sidebar} titleCenter={<ProjectWindowTitle projectId={projectWindow} />} titleRight={extra}>
        <WorkspaceView key={projectWindow} projectId={projectWindow} />
        {tip}
      </AppShell>
    );
  }
  switch (route.name) {
    case 'onboarding':
      return (
        <AppShell titleBar="minimal" titleCenter={null}>
          <OnboardingView />
        </AppShell>
      );
    case 'home':
      return (
        <AppShell sidebar={<Sidebar />}>
          <HomeView />
        </AppShell>
      );
    case 'workspace':
      return (
        <AppShell
          sidebar={sidebar}
          titleRight={extra}
          {...(projectWindow ? { titleCenter: <ProjectWindowTitle projectId={projectWindow} /> } : {})}
        >
          <WorkspaceView key={route.projectId} projectId={route.projectId} />
          {tip}
        </AppShell>
      );
    case 'session':
      return (
        <AppShell
          sidebar={sidebar}
          rightPanel={<RightPanel key={route.conversationId} conversationId={route.conversationId} />}
          titleRight={<>{extra}<PopOutButton conversationId={route.conversationId} /></>}
        >
          <SessionView key={route.conversationId} conversationId={route.conversationId} tab={route.tab} />
          {tip}
        </AppShell>
      );
    case 'handoff':
      return (
        <AppShell titleRight={<>{extra}<PopOutButton conversationId={route.conversationId} /></>}>
          <HandoffView key={`${route.conversationId}:${route.toAccountId}`} conversationId={route.conversationId} toAccountId={route.toAccountId} />
        </AppShell>
      );
    case 'mission':
      return (
        <AppShell sidebar={<Sidebar />} titleCenter={<MissionTitle />}>
          <MissionControlView />
        </AppShell>
      );
    case 'accounts':
      return (
        <AppShell sidebar={<Sidebar />}>
          <AccountsView />
        </AppShell>
      );
    case 'routines':
      return (
        <AppShell sidebar={<Sidebar />}>
          <RoutinesView />
        </AppShell>
      );
    case 'settings':
      return (
        <AppShell sidebar={<Sidebar />}>
          <SettingsView />
        </AppShell>
      );
    case 'computerSetup':
      return (
        <AppShell sidebar={<Sidebar />} titleCenter={<CenterTitle>Set up computer control</CenterTitle>}>
          <ComputerSetup />
        </AppShell>
      );
    case 'gallery':
      return null;
    case 'notFound':
      return (
        <AppShell sidebar={<Sidebar />}>
          <EmptyState className="flex-1" icon={Compass} title="Nothing here" action={<Button variant="primary" onClick={() => navigate({ name: 'home' })}>Go home</Button>}>
            <span className="font-mono text-[11.5px]">{route.path}</span>
          </EmptyState>
        </AppShell>
      );
  }
}

function Overlays() {
  const paletteOpen = useUiStore((s) => s.paletteOpen);
  const setPaletteOpen = useUiStore((s) => s.setPaletteOpen);
  const switcher = useUiStore((s) => s.switcher);
  const closeSwitcher = useUiStore((s) => s.closeSwitcher);
  const signIn = useUiStore((s) => s.signIn);
  const closeSignIn = useUiStore((s) => s.closeSignIn);
  const newSession = useUiStore((s) => s.newSession);
  const closeNewSession = useUiStore((s) => s.closeNewSession);
  const newWorkspaceOpen = useUiStore((s) => s.newWorkspaceOpen);
  const setNewWorkspaceOpen = useUiStore((s) => s.setNewWorkspaceOpen);
  // A session window has no New project dialog (DESIGN §6.20): New project is the main window's; so is a project window's (§6.21).
  const sessionWindow = sessionWindowId() !== undefined;
  const projectWindow = projectWindowId() !== undefined;
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const projects = useProjectsStore((s) => s.projects);
  const projectsReady = useProjectsStore((s) => s.status.projects === 'ready');
  const ready = useAppStore((s) => s.status === 'ready');

  // The requested project, else the selection, else the most recent project; a stale id (removed project) is skipped.
  const summaries = useProjectsStore((s) => s.summaries);
  // …else the most recently used project (R1 "current project"), not simply the first one.
  const newSessionProjectId = [newSession?.projectId, selectedProjectId, mostRecentProjectId(projects, summaries)].find((id) => !!id && projects.some((p) => p.id === id));
  // ⌘⇧N without any project: offer to add one instead (only once the list has loaded, so a slow load doesn't redirect).
  useEffect(() => {
    if (newSession && !newSessionProjectId && ready && projectsReady) {
      closeNewSession();
      if (!sessionWindow) setNewWorkspaceOpen(true);
    }
  }, [newSession, newSessionProjectId, ready, projectsReady, closeNewSession, setNewWorkspaceOpen, sessionWindow]);

  if (!ready) return null;
  return (
    <>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <AccountSwitcher open={!!switcher} onOpenChange={(o) => !o && closeSwitcher()} conversationId={switcher?.conversationId} />
      <SignInDialog
        open={!!signIn}
        onOpenChange={(o) => !o && closeSignIn()}
        reloginAccountId={signIn?.reloginAccountId}
        namingAccountId={signIn?.namingAccountId}
        provider={signIn?.provider}
        onSuccess={() => closeSignIn()}
      />
      {newSessionProjectId && (
        <NewSessionPopover projectId={newSessionProjectId} open={!!newSession} onOpenChange={(o) => !o && closeNewSession()} />
      )}
      {!sessionWindow && !projectWindow && <NewWorkspaceDialog open={newWorkspaceOpen} onOpenChange={setNewWorkspaceOpen} />}
      {!sessionWindow && <SaveFirstDialog />}
      {/* The tear-off's drag images (DESIGN §6.20, §6.21): the main window and a project window have sessions to drag out; only the main
          window has projects to. */}
      {!sessionWindow && <TearOffGhost />}
      {!sessionWindow && !projectWindow && <ProjectTearOffGhost />}
    </>
  );
}

/** Title-bar centre for views without a session, in the R1 style of TitleBarSessionTitle ("Mission control · 11 sessions"). */
function CenterTitle({ children, meta }: { children: ReactNode; meta?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 whitespace-nowrap text-text-3">
      <span className="truncate font-medium">{children}</span>
      {meta && (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">{meta}</span>
        </>
      )}
    </span>
  );
}

function MissionTitle() {
  const sessions = useProjectsStore((s) => s.summaries.length);
  const projects = useProjectsStore((s) => new Set(s.summaries.map((x) => x.conversation.projectId)).size);
  return <CenterTitle meta={`${plural(sessions, 'session')} · ${plural(projects, 'project')}`}>Mission control</CenterTitle>;
}

/** The first paint while the data loads; a session window's has no sidebar (it has none to show). */
function BootSkeleton({ sidebar = true }: { sidebar?: boolean }) {
  return (
    <AppShell
      titleCenter={null}
      sidebar={sidebar ? <div className="flex flex-col gap-3 p-3"><Skeleton height={14} width="70%" /><Skeleton lines={6} height={10} /></div> : undefined}
    >
      <div className="flex flex-col gap-4 p-8" aria-busy="true" aria-label="Loading">
        <Skeleton height={22} width={280} />
        <Skeleton height={12} width={420} />
        <Skeleton height={84} rounded="md" />
        <Skeleton height={84} rounded="md" />
      </div>
    </AppShell>
  );
}
