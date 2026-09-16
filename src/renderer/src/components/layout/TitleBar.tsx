import { PanelLeft, PanelRight, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { hasBridge } from '../../lib/api';
import { cn } from '../../lib/cn';
import { routeConversationId } from '../../lib/router';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useProject, useSummary } from '../../state/projectsStore';
import { selectRightPanelVisible, useUiStore } from '../../state/uiStore';
import { IconButton } from '../ui/IconButton';
import { Tooltip } from '../ui/Tooltip';
import { useTitleBarSlot } from './TitleBarSlot';

export interface TitleBarProps {
  /** Centre content. Default: nothing (AppShell passes TitleBarSessionTitle). */
  center?: ReactNode;
  /** `full` (sidebar toggle, right-panel toggle, ⌘K pill) or `minimal` (traffic lights + centre only; onboarding). */
  variant?: 'full' | 'minimal';
  /** Extra right-side content before the right-panel toggle. */
  right?: ReactNode;
  /** Show the sidebar toggle (AppShell passes false for views without a sidebar). Default true. */
  sidebarToggle?: boolean;
  /** Show the right-panel toggle (AppShell passes true when the view has a right panel). Default false. */
  rightPanelToggle?: boolean;
}

/**
 * DESIGN §0 R1 title bar: a quiet 40 px drag region (surface, bottom border). Left: traffic lights + sidebar toggle; centre: the
 * current session title and project in text-3, or nothing; right: right-panel toggle + ⌘K pill. Controls opt out of the drag
 * region (globals.css `titlebar-drag`). macOS draws the real traffic lights in Electron (titleBarStyle hiddenInset); a plain
 * browser gets painted placeholders so screenshots match the design.
 */
export function TitleBar({ center, variant = 'full', right, sidebarToggle = true, rightPanelToggle = false }: TitleBarProps) {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const toggleRightPanel = useUiStore((s) => s.toggleRightPanel);
  const rightVisible = useUiStore(selectRightPanelVisible);
  const togglePalette = useUiStore((s) => s.togglePalette);
  const slot = useTitleBarSlot();
  const overridden = (slot?.claims ?? 0) > 0;
  const full = variant === 'full';

  return (
    <header
      className={cn(
        'titlebar-drag relative flex h-10 shrink-0 items-center gap-3 px-3.5 select-none',
        full ? 'border-b border-border bg-chrome' : 'bg-transparent',
      )}
    >
      {/* Both sides grow equally (so the centre stays centred) but never below their controls; only the centre truncates. */}
      <div className="flex min-w-max flex-1 basis-0 items-center gap-3.5">
        <TrafficLights />
        {full && sidebarToggle && (
          <IconButton
            icon={PanelLeft}
            label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            size="md"
            onClick={toggleSidebar}
            className="no-drag -ml-1.5"
          />
        )}
      </div>
      <div className="flex min-w-0 items-center justify-center" data-testid="titlebar-center">
        {!overridden && center}
        {slot && <div ref={slot.setSlot} className="no-drag flex min-w-0 items-center justify-center empty:hidden" />}
      </div>
      <div className="flex min-w-max flex-1 basis-0 items-center justify-end gap-2">
        {right}
        {full && rightPanelToggle && (
          <IconButton
            icon={PanelRight}
            label={rightVisible ? 'Hide right panel' : 'Show right panel'}
            shortcut={shortcutGlyph('rightPanel')}
            size="md"
            onClick={toggleRightPanel}
            className="no-drag"
          />
        )}
        {full && (
          <Tooltip content="Command palette" shortcut={shortcutGlyph('palette')}>
            <button
              type="button"
              onClick={togglePalette}
              aria-label="Open command palette"
              className="no-drag inline-flex h-5 items-center gap-[5px] rounded-chip border border-border bg-surface-2 px-[7px] text-[11px] font-medium text-text-3 light:bg-surface transition-colors duration-150 hover:border-border-strong hover:text-text"
            >
              <Search aria-hidden size={11} strokeWidth={2.2} />
              <span>{shortcutGlyph('palette')}</span>
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}

/** R1 centre: "Carer home layout pass · Harbor" in text-3 for the session in the route (session or handoff); nothing elsewhere. */
export function TitleBarSessionTitle() {
  const conversationId = useUiStore((s) => routeConversationId(s.route));
  const summary = useSummary(conversationId);
  const project = useProject(summary?.conversation.projectId);
  const title = summary?.conversation.title;
  if (!title) return null;
  const full = project ? `${title} · ${project.name}` : title;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 whitespace-nowrap text-text-3" title={full} data-testid="titlebar-session">
      <span className="truncate font-medium">{title}</span>
      {project && (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">{project.name}</span>
        </>
      )}
    </span>
  );
}

function TrafficLights() {
  // 3 × 12 px + 2 × 8 px gaps = 52 px, the same inset macOS uses at trafficLightPosition x = 14.
  if (hasBridge) return <span aria-hidden className="block h-3 w-[52px] shrink-0" />;
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-2">
      <span className="size-3 rounded-full bg-[#FF5F57]" />
      <span className="size-3 rounded-full bg-[#FEBC2E]" />
      <span className="size-3 rounded-full bg-[#28C840]" />
    </span>
  );
}
