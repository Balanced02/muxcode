import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { PANE_SIZES, selectRightPanelVisible, useUiStore } from '../../state/uiStore';
import { SplitPane } from './ResizablePanes';
import { computeShellLayout } from './shellLayout';
import { TitleBar, TitleBarSessionTitle } from './TitleBar';
import { TitleBarSlotProvider } from './TitleBarSlot';
import { TearOffDropZone } from '../windows/TearOffDropZone';

export interface AppShellProps {
  /** Left sidebar (resizable 200–420, default 248; title-bar toggle). Omit for full-window views (handoff, Mission Control). */
  sidebar?: ReactNode;
  /** Right panel (resizable 280–640, default 360; ⌘⇧C; auto-hidden below 1180 px). Omit when the view has none. */
  rightPanel?: ReactNode;
  children: ReactNode;
  /** Title-bar centre. Default: the current session's title and project (R1). `null` renders nothing. */
  titleCenter?: ReactNode | null;
  /** Title-bar right, before the right-panel toggle: a session window's Move back button and "need you" pill (DESIGN §6.20). */
  titleRight?: ReactNode;
  titleBar?: 'full' | 'minimal';
  className?: string;
}

/**
 * Variant A frame (DESIGN §5, §0 R1/R2): TitleBar 40 · [Sidebar | Main flex (>= 520) | Right panel], both side panes resizable.
 * Dragging the sidebar edge below 160 px closes it, the right panel edge below 220 px hides it; the toggles restore the last width.
 * Views can replace the title-bar centre with <TitleBarCenter> (layout/TitleBarSlot.tsx). While a session is dragged out of this window
 * the tear-off's drop zone covers everything right of the sidebar (DESIGN §6.20; it renders nothing otherwise).
 */
export function AppShell({ sidebar, rightPanel, children, titleCenter, titleRight, titleBar = 'full', className }: AppShellProps) {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const rightVisible = useUiStore(selectRightPanelVisible);
  const windowWidth = useUiStore((s) => s.windowWidth);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const rightPanelWidth = useUiStore((s) => s.rightPanelWidth);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const setRightPanelWidth = useUiStore((s) => s.setRightPanelWidth);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const setRightPanelOpen = useUiStore((s) => s.setRightPanelOpen);

  // Rendered widths come from the fit; the panes get the *preferences* as their size and the fitted maximum as maxSize, which
  // renders the same widths (clamp(preference, min, max) === fitted) but keeps a collapse or reset at a narrow window from
  // overwriting the preferred width with the squeezed one.
  const layout = computeShellLayout({
    width: windowWidth,
    sidebar: sidebar && sidebarOpen ? sidebarWidth : null,
    right: rightPanel && rightVisible ? rightPanelWidth : null,
  });

  return (
    <TitleBarSlotProvider>
      <div className={cn('flex h-full min-h-0 flex-col bg-bg text-text', className)}>
        <TitleBar
          variant={titleBar}
          sidebarToggle={!!sidebar}
          rightPanelToggle={!!rightPanel}
          center={titleCenter === undefined ? <TitleBarSessionTitle /> : titleCenter}
          right={titleRight}
        />
        <SplitPane
          direction="horizontal"
          side="start"
          storageKey="sidebar"
          size={sidebarWidth}
          onSizeChange={setSidebarWidth}
          defaultSize={PANE_SIZES.sidebar.default}
          minSize={PANE_SIZES.sidebar.min}
          maxSize={layout.sidebarMax}
          collapseBelow={PANE_SIZES.sidebar.collapseBelow}
          onCollapse={() => setSidebarOpen(false)}
          label="Resize sidebar"
          className="flex-1"
          fillClassName="relative"
        >
          {layout.sidebar !== null && (
            <aside aria-label="Sidebar" className="flex min-h-0 flex-1 flex-col bg-chrome" data-testid="shell-sidebar">
              {sidebar}
            </aside>
          )}
          <>
            <SplitPane
              direction="horizontal"
              side="end"
              storageKey="rightPanel"
              size={rightPanelWidth}
              onSizeChange={setRightPanelWidth}
              defaultSize={PANE_SIZES.rightPanel.default}
              minSize={PANE_SIZES.rightPanel.min}
              maxSize={layout.rightMax}
              collapseBelow={PANE_SIZES.rightPanel.collapseBelow}
              onCollapse={() => setRightPanelOpen(false)}
              label="Resize right panel"
              className="flex-1"
            >
              <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="shell-main">
                {children}
              </main>
              {layout.right !== null && (
                <aside aria-label="Changes and terminal" className="flex min-h-0 flex-1 flex-col bg-surface" data-testid="shell-right">
                  {rightPanel}
                </aside>
              )}
            </SplitPane>
            <TearOffDropZone />
          </>
        </SplitPane>
      </div>
    </TitleBarSlotProvider>
  );
}
