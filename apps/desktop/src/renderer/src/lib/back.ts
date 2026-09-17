// DESIGN §0 R3 "a clear way back": the Back button, ⌘[, Esc on full-page views and ⌘O from Mission Control all go through goBack().
// The back stack itself lives in uiStore (setLocation records, back() pops).

import { routeConversationId, sameRoute, type Route } from './router';
import { useProjectsStore } from '../state/projectsStore';
import { useUiStore } from '../state/uiStore';

/** False for a session or project that is gone (removed / archived); unknown while the lists are still loading counts as usable. */
export function routeUsable(route: Route): boolean {
  const p = useProjectsStore.getState();
  const conversationId = routeConversationId(route);
  if (conversationId && p.status.summaries === 'ready' && !p.summaries.some((s) => s.conversation.id === conversationId)) return false;
  if (route.name === 'workspace' && p.status.projects === 'ready' && !p.projects.some((x) => x.id === route.projectId)) return false;
  return true;
}

export function goBack(): void {
  useUiStore.getState().back(routeUsable);
}

/** The route goBack() would open now (undefined = home). */
export function backTarget(): Route | undefined {
  const { backStack, route } = useUiStore.getState();
  for (let i = backStack.length - 1; i >= 0; i--) {
    const r = backStack[i]!;
    if (r.name !== 'onboarding' && r.name !== 'notFound' && !sameRoute(r, route) && routeUsable(r)) return r;
  }
  return undefined;
}
