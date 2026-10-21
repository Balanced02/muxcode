// A project's own window (DESIGN §6.21, ARCHITECTURE §6.2 project windows): MuxCode itself, scoped to one project — the sidebar with that
// project's sessions, its page, every tab of its sessions, the docks and the composer. The routes are App's (RouteView in a project
// window); these are the pieces only a project window has: its title-bar centre on the project's page, a labelled "Move back" button
// (the project goes back to the main window, which comes forward at what this window shows), the "N need you" pill for the sessions
// outside it, its window title, and the state it shows when the project was removed from MuxCode while it was out here.

import { FolderOpen, SearchX } from 'lucide-react';
import { useEffect } from 'react';
import { moveProjectBackToMain } from '../../lib/projectWindows';
import { useProject, useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/Surfaces';
import { Tooltip } from '../ui/Tooltip';
import { NeedYouPill } from './NeedYouPill';
import { SESSION_TITLEBAR_COMPACT_WIDTH } from './sessionWindowLayout';
import { AppWindowArrowIn } from './windowIcons';

/** The project was removed from MuxCode while it was out here (it is no longer listed once the list has loaded). */
export function useProjectGone(projectId: string): boolean {
  const listed = useProjectsStore((s) => s.projects.some((p) => p.id === projectId));
  const ready = useProjectsStore((s) => s.status.projects === 'ready');
  return ready && !listed;
}

/** The window's name in the Window menu, the Dock and macOS Mission Control: the project's (main stays "MuxCode"). */
export function useProjectWindowTitle(projectId: string): void {
  const name = useProject(projectId)?.name.trim();
  useEffect(() => {
    if (name) document.title = name;
  }, [name]);
}

/** Title-bar centre on the project's page: the folder glyph and its name. Its sessions' routes keep the usual "<session> · <project>". */
export function ProjectWindowTitle({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  if (!project) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 whitespace-nowrap text-text-3" data-testid="titlebar-project">
      <FolderOpen aria-hidden size={13} strokeWidth={2} className="shrink-0" />
      <span className="truncate font-medium">{project.name}</span>
    </span>
  );
}

/** Title-bar right in a project window: Move back (none once the project is gone: nothing of it goes back) and the pill. */
export function ProjectWindowTitleRight({ projectId }: { projectId: string }) {
  const gone = useProjectGone(projectId);
  return (
    <>
      {!gone && <ProjectMoveBackButton projectId={projectId} />}
      <NeedYouPill excludeProject={projectId} />
    </>
  );
}

/** "Move back": the project goes back to the main window, which comes forward at what this window shows (compact: the glyph only). */
export function ProjectMoveBackButton({ projectId }: { projectId: string }) {
  const compact = useUiStore((s) => s.windowWidth < SESSION_TITLEBAR_COMPACT_WIDTH);
  return (
    <Tooltip
      content={(
        <span className="flex flex-col">
          <span>Move project back to main window</span>
          <span className="font-normal text-text-3">Closing this window does the same</span>
        </span>
      )}
    >
      <button
        type="button"
        aria-label="Move project back to main window"
        onClick={() => void moveProjectBackToMain(projectId)}
        className={
          'no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control text-[12px] font-medium text-text-2 transition-colors duration-150 '
          + 'hover:bg-chrome-hover hover:text-text '
          + (compact ? 'w-7 justify-center' : 'pr-[9px] pl-[7px]')
        }
        data-testid="project-window-move-back"
      >
        <AppWindowArrowIn size={compact ? 16 : 15} strokeWidth={1.9} aria-hidden className="shrink-0" />
        {!compact && <span>Move back</span>}
      </button>
    </Tooltip>
  );
}

/** The project went while it was out here (removed from MuxCode): nothing to show, and the window only closes. */
export function ProjectWindowGone({ projectId }: { projectId: string }) {
  return (
    <EmptyState
      className="flex-1"
      icon={SearchX}
      title="This project was removed from MuxCode"
      action={<Button variant="primary" onClick={() => window.close()} data-testid="project-window-close">Close window</Button>}
    >
      <span data-testid="project-window-gone" data-project-id={projectId}>
        It was removed while it was out here. Its folder, its git history and the Claude transcripts stay on disk.
      </span>
    </EmptyState>
  );
}
