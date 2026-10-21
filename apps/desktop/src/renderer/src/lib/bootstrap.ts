// Renderer bootstrap: wires MuxEvents into the stores (once), the hash router into uiStore, the theme into <html data-theme>,
// window width, global shortcuts, and loads the initial data. Idempotent (React StrictMode mounts twice in dev).

import type { MuxEvent } from '@shared/ipc';
import { useAccountsStore } from '../state/accountsStore';
import { useAppStore } from '../state/appStore';
import { useBrowserStore } from '../state/browserStore';
import { useComputerStore } from '../state/computerStore';
import { useEditorStore } from '../state/editorStore';
import { useProjectsStore } from '../state/projectsStore';
import { useRemoteStore } from '../state/remoteStore';
import { useRoutinesStore } from '../state/routinesStore';
import { useSessionStore } from '../state/sessionStore';
import { initialRightPanelOpen, useUiStore } from '../state/uiStore';
import { useUsageStore } from '../state/usageStore';
import { liveConversationId, useWindowsStore } from '../state/windowsStore';
import { pushAgentActivity } from './agentActivity';
import { pushBrowserCursor, pushBrowserFrame } from './browserFrames';
import { onMuxEvent } from './events';
import { api, hasBridge } from './api';
import { installDropGuard } from './dropGuard';
import { connectMenuActions } from './menuActions';
import { parseHash, routeConversationId, routeProjectId, subscribeLocation, type Route } from './router';
import { startSessionHandover } from './sessionHandover';
import { sayProjectWindowAsks } from './projectWindows';
import { sayWindowAsks } from './sessionWindows';
import { installGlobalShortcuts, setNativeMenuShortcuts } from './shortcuts';

/** Apply one MuxEvent to the foundation stores. Session/git/terminal events are handled by their own views/stores. */
export function applyEventToStores(e: MuxEvent): void {
  switch (e.type) {
    case 'accounts.changed':
      return useAccountsStore.getState().applyAccounts(e.accounts);
    case 'login.changed':
      return useAccountsStore.getState().applyLoginAttempt(e.attempt);
    case 'usage.changed':
      return useUsageStore.getState().applyStates(e.states);
    case 'projects.changed':
      return useProjectsStore.getState().applyProjects(e.projects);
    case 'summaries.changed':
      return useProjectsStore.getState().applySummaries(e.summaries);
    case 'activity.added':
      return useProjectsStore.getState().addActivity(e.entry);
    case 'routines.changed':
      return useRoutinesStore.getState().applyRoutines(e.routines);
    case 'browser.profiles':
      return useBrowserStore.getState().applyProfiles(e.profiles);
    case 'browser.status':
      return useBrowserStore.getState().applyStatus(e.status);
    case 'browser.view':
      return useBrowserStore.getState().applyView(e.view);
    case 'browser.frame':
      // Straight past the stores (§5.19a): up to 60 a second through zustand would re-render the session on every frame.
      return pushBrowserFrame(e.frame);
    case 'browser.cursor':
      // Past the stores too: it changes as the owner's pointer moves, and the surface sets it straight on its canvas.
      return pushBrowserCursor({ conversationId: e.conversationId, tabId: e.tabId, cursor: e.cursor });
    case 'browser.favicon':
      return useBrowserStore.getState().applyFavicon(e.conversationId, e.tabId, e.favicon);
    case 'browser.activity':
      // B9: sent whether or not anything watches, so the toolbar chip knows the session's tabs and when Claude is using them.
      return useBrowserStore.getState().applyActivity(e.activity);
    case 'session.agentActivity':
      // Past the stores too (§5.8): up to 4 a second per watched session, each with a preview per agent, for monitors that paint themselves.
      return pushAgentActivity(e.conversationId, e.agents);
    case 'remote.state':
      // docs/REMOTE.md §4: the event is Settings › Remote's only source of truth, so an action never writes the state itself.
      return useRemoteStore.getState().apply(e.state);
    case 'computer.state':
      // §5.21: the helper, its permissions and the lock holder. Like remote.state, the only source of truth for them.
      return useComputerStore.getState().apply(e.state);
    case 'conversation.updated':
      return useProjectsStore.getState().applyConversation(e.conversation);
    case 'windows.changed':
      // Session and project windows (§5.10): which sessions and projects are out, and which sessions wait for a window to take them over.
      // Main's list is the truth.
      return useWindowsStore.getState().apply({ popped: e.popped, handover: e.handover, projects: e.projects });
    case 'settings.changed':
      // Changed in another window, by a phone or by main (§5.10): the theme, notifications and everything else read here follow at once.
      return useAppStore.getState().applySettings(e.settings);
    case 'notice':
      void useAppStore.getState().pushNotice({ level: e.level, message: noticeMessage(e, useUiStore.getState().route, useProjectsStore.getState().summaries) });
      return;
    case 'session.open': {
      // A clicked notification (§5.8b). Main has already focused the window; this is the half that puts the session on screen, which
      // is the whole point of the click — a card waiting in a session the owner cannot see is what they were told about.
      // The summaries list every session that isn't archived. Once they have loaded, one missing from them was archived or deleted
      // after the notification was shown (main clears those from Notification Center, but a notification can outlive that): say so
      // rather than open a session that is in no list. Before they have loaded (a click that launched the app), just open it.
      const projects = useProjectsStore.getState();
      if (projects.status.summaries === 'ready' && !projects.summaries.some((s) => s.conversation.id === e.conversationId)) {
        void useAppStore.getState().pushNotice({
          level: 'info', message: 'That session is no longer open in MuxCode', detail: 'It was archived or deleted. Archived sessions are in Settings › Storage.',
        });
        return;
      }
      openFromNotification({ name: 'session', conversationId: e.conversationId, tab: 'chat' });
      return;
    }
    case 'window.navigate': {
      // Main shows this window a route (§5.10 session windows): a session's own when the owner asked for it from elsewhere ("Show
      // window" at its handoff, a notification), or an app page a session window handed over (windows.showMain). Main checked it; the
      // router parses it like any hash, and a route it does not know, or onboarding, is not followed.
      const { route } = parseHash(e.hash);
      if (route.name !== 'notFound' && route.name !== 'onboarding') openFromNotification(route);
      return;
    }
    case 'window.quitRefused':
      // A quit the owner asked for elsewhere (⌘Q in this window, the Dock's Quit) was called off by that session's window, which asks
      // about its unsaved edits where the owner may not see it (§5.10 A quit): say so here, with Show window. A project's window, the same.
      if (e.conversationId) sayWindowAsks(e.conversationId, 'quit');
      else if (e.projectId) sayProjectWindowAsks(e.projectId, 'quit');
      return;
    case 'routines.open':
      // A routine's notification with no session (it was skipped, or didn't start): the Runs tab, showing that routine's runs — the
      // run is there with its reason, and a filter left over from earlier must not hide it.
      useRoutinesStore.getState().setRunsFilter(e.routineId);
      openFromNotification({ name: 'routines', tab: 'runs' });
      return;
    default:
      return;
  }
}

/**
 * What a notice says. One about a session (`conversationId`, §5.10 session windows) starts with that session's title, “Fix flaky login
 * test”: …, unless this window is showing that session (its tabs or its handoff): a notice elsewhere must say which session it means.
 */
export function noticeMessage(
  e: Extract<MuxEvent, { type: 'notice' }>, route: Route, summaries: readonly { conversation: { id: string; title: string } }[],
): string {
  const id = e.conversationId;
  if (id === undefined || routeConversationId(route) === id) return e.message;
  const title = summaries.find((s) => s.conversation.id === id)?.conversation.title.trim();
  return title ? `“${title}”: ${e.message}` : e.message;
}

/**
 * Where a clicked notification sends the owner. The palette, the account switcher and the New session popover close first: each is a
 * passing picker that would otherwise cover what the click asked for. Sign-in and New project stay (they hold work in progress).
 */
function openFromNotification(route: Route): void {
  const ui = useUiStore.getState();
  if (ui.paletteOpen) ui.setPaletteOpen(false);
  if (ui.switcher) ui.closeSwitcher();
  if (ui.newSession) ui.closeNewSession();
  ui.navigate(route);
}

/**
 * The edited dot in the window's close button (DESIGN §6.20): on while the Files editor has unsaved edits in this window, in every
 * window (windows.setEdited). Returns the unsubscribe.
 */
export function followEditedDot(): () => void {
  let edited = false;
  const update = () => {
    const now = useEditorStore.getState().dirtyTabs().length > 0;
    if (now === edited) return;
    edited = now;
    api.windows.setEdited(now).catch(() => undefined);
  };
  update();
  return useEditorStore.subscribe((s, prev) => {
    if (s.byCwd !== prev.byCwd) update();
  });
}

/**
 * Session › Interrupt (§5.10, DESIGN §6.20): enabled while the session on this window's screen has a turn running, and greyed when nothing
 * runs — there is nothing for it to stop, and an interrupt never stops background agents (§5.8, TF 5.8). Main greys the native item from
 * what each window says (windows.setInterruptible). Returns the unsubscribe.
 */
export function followInterruptible(): () => void {
  let on = false;
  const update = () => {
    const id = liveConversationId(useUiStore.getState().route);
    const phase = id ? useSessionStore.getState().sessions[id]?.live?.phase : undefined;
    const now = phase === 'running' || phase === 'requires_action';
    if (now === on) return;
    on = now;
    api.windows.setInterruptible(now).catch(() => undefined);
  };
  update();
  const route = useUiStore.subscribe((s, prev) => {
    if (s.route !== prev.route) update();
  });
  const sessions = useSessionStore.subscribe((s, prev) => {
    if (s.sessions !== prev.sessions) update();
  });
  // A session that pops out (or whose project does) leaves this window with nothing on its screen to stop (liveConversationId reads the
  // lists).
  const popped = useWindowsStore.subscribe((s, prev) => {
    if (s.popped !== prev.popped || s.projects !== prev.projects) update();
  });
  return () => {
    route();
    sessions();
    popped();
  };
}

/** Subscribe the foundation stores to MuxEvents. Returns an unsubscribe function. */
export function connectStoreEvents(subscribe: (cb: (e: MuxEvent) => void) => () => void = onMuxEvent): () => void {
  return subscribe(applyEventToStores);
}

/** Load everything the shell needs. Onboarding still loads accounts (the flow lists them as they are imported). */
export async function loadInitialData(): Promise<void> {
  await Promise.all([
    useAppStore.getState().load(),
    useAccountsStore.getState().load(),
    useUsageStore.getState().load(),
    useProjectsStore.getState().load(),
    useRoutinesStore.getState().load(),
    useBrowserStore.getState().load(),
    useRemoteStore.getState().load(),
    useComputerStore.getState().load(),
    useWindowsStore.getState().load(),
  ]);
  const settings = useAppStore.getState().settings;
  // A session window starts with the session windows' own right panel state (uiStore SESSION_RIGHT_PANEL_OPEN_KEY), else main's.
  if (settings) useUiStore.setState({ rightPanelOpen: initialRightPanelOpen(settings.rightPanelOpen) });
}

function syncSelection(): void {
  const { route } = useUiStore.getState();
  const conversationId = routeConversationId(route);
  const projectId = routeProjectId(route);
  if (conversationId || projectId) useProjectsStore.getState().select({ projectId, conversationId });
}

let stop: (() => void) | null = null;

export function startApp(): () => void {
  if (stop) return stop;
  const cleanups: (() => void)[] = [];

  cleanups.push(connectStoreEvents());
  // Session windows (§5.10): forget what left this window, take over what waits for it (at boot and on every windows.changed).
  cleanups.push(startSessionHandover());
  cleanups.push(followEditedDot());
  cleanups.push(followInterruptible());

  cleanups.push(subscribeLocation((loc) => {
    useUiStore.getState().setLocation(loc);
    useAppStore.getState().setThemeOverride(loc.query.theme);
    syncSelection();
  }));
  useAppStore.getState().setThemeOverride(useUiStore.getState().query.theme);
  syncSelection();

  // Theme: system preference + settings + ?theme= -> <html data-theme>.
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (mq) {
    const onScheme = () => useAppStore.getState().setSystemTheme(mq.matches ? 'dark' : 'light');
    onScheme();
    mq.addEventListener('change', onScheme);
    cleanups.push(() => mq.removeEventListener('change', onScheme));
  }
  const applyTheme = (theme: string) => {
    document.documentElement.dataset.theme = theme;
  };
  applyTheme(useAppStore.getState().theme);
  cleanups.push(useAppStore.subscribe((s, prev) => {
    if (s.theme !== prev.theme) applyTheme(s.theme);
  }));

  // Summaries arrive after the route: resolve the selected project for a session route once they load.
  cleanups.push(useProjectsStore.subscribe((s, prev) => {
    if (s.summaries !== prev.summaries) syncSelection();
  }));

  const onResize = () => useUiStore.getState().setWindowWidth(window.innerWidth);
  window.addEventListener('resize', onResize);
  cleanups.push(() => window.removeEventListener('resize', onResize));

  cleanups.push(installGlobalShortcuts());
  if (typeof document !== 'undefined') cleanups.push(installDropGuard());
  // Electron: the native menu owns some accelerators and sends `menu` events (also while the UI runs on a forced ?mock=, so they are
  // read from the bridge itself, not from api.onEvent).
  if (hasBridge && typeof window !== 'undefined' && window.mux) {
    setNativeMenuShortcuts(true);
    cleanups.push(connectMenuActions((cb) => window.mux!.onEvent(cb)));
    cleanups.push(() => setNativeMenuShortcuts(false));
  }

  void loadInitialData();

  stop = () => {
    for (const c of cleanups.reverse()) c();
    stop = null;
  };
  return stop;
}
