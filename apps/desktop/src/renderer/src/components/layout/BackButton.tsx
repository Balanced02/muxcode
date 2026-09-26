// DESIGN §0 R3: "← Back to <last session title>" at the top-left of full-page views (Mission Control, Accounts, Settings).
// It returns to the previous route (lib/back goBack); the label names where that is.

import { ArrowLeft } from 'lucide-react';
import { backTarget, goBack } from '../../lib/back';
import { shortcutGlyph } from '../../lib/shortcuts';
import { cn } from '../../lib/cn';
import type { Route } from '../../lib/router';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

/**
 * "Back to <session title>" for a session, "Back to <project name>" for a project overview, the page name for the other full-page
 * views, else "Back to sessions".
 */
export function backLabel(target: Route | undefined, sessionTitle: (conversationId: string) => string | undefined,
  projectName: (projectId: string) => string | undefined = () => undefined, hasSessions = true): string {
  // Home is where "back" lands when there is no better target; call it "sessions" only when some exist, else "home" (an empty app
  // must not say "Back to sessions" when there are none).
  const home = hasSessions ? 'Back to sessions' : 'Back to home';
  switch (target?.name) {
    case 'session':
    case 'handoff': {
      const title = sessionTitle(target.conversationId);
      return title ? `Back to ${title}` : home;
    }
    case 'workspace': {
      const name = projectName(target.projectId);
      return name ? `Back to ${name}` : home;
    }
    case 'mission': return 'Back to Mission Control';
    case 'accounts': return 'Back to Accounts';
    case 'routines': return 'Back to Routines';
    case 'settings': return 'Back to Settings';
    case 'computerSetup': return 'Back to computer control setup';
    default: return home;
  }
}

export function BackButton({ className }: { className?: string }) {
  // Re-render when the stack or the titles change; the target itself is resolved on render.
  useUiStore((s) => s.backStack);
  useProjectsStore((s) => s.summaries);
  useProjectsStore((s) => s.projects);
  const target = backTarget();
  const label = backLabel(
    target,
    (id) => useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)?.conversation.title,
    (id) => useProjectsStore.getState().projects.find((p) => p.id === id)?.name,
    useProjectsStore.getState().summaries.length > 0,
  );
  return (
    <Tooltip content={`${label} (esc or ${shortcutGlyph('back')})`}>
      <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={goBack} className={cn('-ml-2 max-w-[360px] justify-start', className)} data-testid="back-button">
        <span className="truncate">{label}</span>
      </Button>
    </Tooltip>
  );
}
