// Renderer bootstrap: wires MuxEvents into the stores (once), the hash router into uiStore, the theme into <html data-theme>,
// window width, global shortcuts, and loads the initial data. Idempotent (React StrictMode mounts twice in dev).

import type { MuxEvent } from '@shared/ipc';
import { useAccountsStore } from '../state/accountsStore';
import { useAppStore } from '../state/appStore';
import { useBrowserStore } from '../state/browserStore';
import { useProjectsStore } from '../state/projectsStore';
import { useRemoteStore } from '../state/remoteStore';
import { useRoutinesStore } from '../state/routinesStore';
import { useUiStore } from '../state/uiStore';
import { useUsageStore } from '../state/usageStore';
import { onMuxEvent } from './events';
import { hasBridge } from './api';
import { installDropGuard } from './dropGuard';
import { connectMenuActions } from './menuActions';
import { routeConversationId, routeProjectId, subscribeLocation } from './router';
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
    case 'remote.state':
      // docs/REMOTE.md §4: the event is Settings › Remote's only source of truth, so an action never writes the state itself.
      return useRemoteStore.getState().apply(e.state);
    case 'conversation.updated':
      return useProjectsStore.getState().applyConversation(e.conversation);
    case 'notice':
      void useAppStore.getState().pushNotice({ level: e.level, message: e.message });
      return;
    case 'session.open':
      // A clicked notification (§5.8b). Main has already focused the window; this is the half that puts the session on screen, which
      // is the whole point of the click — a card waiting in a session the owner cannot see is what they were told about.
      useUiStore.getState().navigate({ name: 'session', conversationId: e.conversationId, tab: 'chat' });
      return;
    default:
      return;
  }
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
  ]);
  const settings = useAppStore.getState().settings;
  if (settings) useUiStore.setState({ rightPanelOpen: settings.rightPanelOpen });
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
