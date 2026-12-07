// Right panel (DESIGN §4, §5, §0 R2; A SrMh4 right column): Changes + commit box on top, the terminal dock below it in a vertical
// SplitPane (⌘J; 120 px .. 75 %), double-click resets. The dock collapses to its header row, and steps aside on the session's Terminal
// tab. The panel's width and visibility belong to AppShell.
import { ChevronUp, SquareTerminal } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '../../lib/cn';
import { useProjectsStore } from '../../state/projectsStore';
import { useTerminalStore } from '../../state/terminalStore';
import { PANE_SIZES, useUiStore } from '../../state/uiStore';
import { SplitPane } from '../layout/ResizablePanes';
import { TerminalView } from '../terminal/TerminalView';
import { Tooltip } from '../ui/Tooltip';
import { ChangesPanel } from './ChangesPanel';
import { BG_TERMINAL_HEADER, TEXT_ICON_MID, TEXT_STRONG_MID } from './panelStyles';

export interface RightPanelProps {
  conversationId: string;
}

/** Changes pane keeps at least this much height when the dock grows (ARCHITECTURE §6.1 recipe). */
export const CHANGES_MIN_HEIGHT = 120;

export function RightPanel({ conversationId }: RightPanelProps) {
  const terminalOpen = useUiStore((s) => s.terminalOpen);
  const terminalHeight = useUiStore((s) => s.terminalHeight);
  const setTerminalHeight = useUiStore((s) => s.setTerminalHeight);
  const rootRef = useRef<HTMLDivElement>(null);
  // On this session's Terminal tab the terminals are shown there; the dock steps aside to its header bar (the preference stays).
  const terminalTab = useUiStore((s) => s.route.name === 'session' && s.route.conversationId === conversationId && s.route.tab === 'terminal');
  const dockVisible = terminalOpen && !terminalTab;
  // Likewise on the Git tab: it has the commit box, so the Changes panel doesn't repeat it.
  const gitTab = useUiStore((s) => s.route.name === 'session' && s.route.conversationId === conversationId && s.route.tab === 'git');

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col" data-testid="right-panel">
      <SplitPane
        direction="vertical"
        side="end"
        storageKey="terminalDock"
        size={terminalHeight}
        onSizeChange={setTerminalHeight}
        defaultSize={PANE_SIZES.terminalDock.default}
        minSize={PANE_SIZES.terminalDock.min}
        maxSize={PANE_SIZES.terminalDock.max}
        minOtherSize={CHANGES_MIN_HEIGHT}
        label="Resize terminal"
        className="flex-1"
      >
        <ChangesPanel conversationId={conversationId} drawerAnchorRef={rootRef} hideCommit={gitTab} />
        {dockVisible && <TerminalView conversationId={conversationId} kind="shell" variant="dock" />}
      </SplitPane>
      {!dockVisible && <CollapsedDock conversationId={conversationId} inTerminalTab={terminalTab} />}
    </div>
  );
}

/**
 * The dock's header row while it is hidden: one click (or ⌘J) brings the terminal back. On the Terminal tab it says so, and a click
 * moves the terminal back into the dock (Chat tab).
 */
function CollapsedDock({ conversationId, inTerminalTab }: { conversationId: string; inTerminalTab: boolean }) {
  const cwd = useProjectsStore((s) => s.summaries.find((x) => x.conversation.id === conversationId)?.conversation.cwd);
  const running = useTerminalStore((s) =>
    (s.groups[conversationId]?.tabs ?? []).filter((k) => s.sessions[k]?.status === 'running').length,
  );
  const name = cwd?.replace(/\/+$/, '').split('/').at(-1) ?? '';
  const label = inTerminalTab ? 'Move terminal to the right panel' : 'Show terminal';
  const onClick = () => {
    const ui = useUiStore.getState();
    ui.setTerminalOpen(true);
    if (inTerminalTab) ui.navigate({ name: 'session', conversationId, tab: 'chat' });
  };
  return (
    <Tooltip content={label} shortcut={inTerminalTab ? undefined : '⌘J'} side="top">
      <button
        type="button"
        aria-label={label}
        aria-expanded={false}
        onClick={onClick}
        className={cn(
          'group flex h-8 w-full shrink-0 items-center gap-2 border-t border-border pr-2.5 pl-2.5 text-left transition-colors duration-150',
          BG_TERMINAL_HEADER,
          'hover:bg-surface-2',
        )}
        data-testid="terminal-dock-collapsed"
      >
        <SquareTerminal size={13} strokeWidth={2} aria-hidden className={cn('shrink-0', TEXT_ICON_MID)} />
        <span className={cn('shrink-0 text-[11.5px] font-semibold', TEXT_STRONG_MID)}>Terminal</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-4">{name}</span>
        {inTerminalTab ? (
          <span className="shrink-0 text-[10.5px] text-text-4">In the Terminal tab</span>
        ) : (
          running > 0 && <span className="shrink-0 text-[10.5px] text-text-4">{running} running</span>
        )}
        <ChevronUp size={13} aria-hidden className="shrink-0 text-text-4 group-hover:text-text" />
      </button>
    </Tooltip>
  );
}
