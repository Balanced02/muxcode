import { AppWindowMac, Bot, Folder, GitBranch, ListChecks, MessageSquare, SquareTerminal, type LucideIcon } from 'lucide-react';
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { SESSION_TABS, type SessionTab } from '../../lib/router';
import { TAB_SHORTCUTS, shortcutGlyph } from '../../lib/shortcuts';
import { cn } from '../../lib/cn';
import { Tooltip } from '../ui/Tooltip';

export interface SessionToolbarProps {
  tab: SessionTab;
  onTabChange(tab: SessionTab): void;
  /** Uncommitted files ("Git 9"). */
  gitCount?: number;
  /** Open tasks ("Tasks 3"). */
  taskCount?: number;
  /** Running background agents/workflows ("Agents 2"). */
  agentCount?: number;
  /**
   * B9: the agent browser's live state for the Browser tab's dot — `live` while Claude is using it, `waiting` while a page waits for the
   * owner (it wins). A dot says "happening now", never a count (DESIGN §5 gives the Browser tab no count). Hidden on the Browser tab itself.
   */
  browserState?: 'live' | 'waiting';
  /** Right side (McpIndicator). */
  right?: ReactNode;
}

export const TAB_META: Record<SessionTab, { label: string; icon: LucideIcon }> = {
  chat: { label: 'Chat', icon: MessageSquare },
  files: { label: 'Files', icon: Folder },
  git: { label: 'Git', icon: GitBranch },
  tasks: { label: 'Tasks', icon: ListChecks },
  agents: { label: 'Agents', icon: Bot },
  terminal: { label: 'Terminal', icon: SquareTerminal },
  browser: { label: 'Browser', icon: AppWindowMac },
};

/**
 * Toolbar 36 (DESIGN §5; A SrMh4): Chat / Files / Git N / Tasks N / Agents N / Terminal / Browser (⌘1…7) and the MCP indicator on the right.
 *
 * Seven labelled tabs measure about 520 px and the browser chip + MCP indicator about 290, so they stop fitting long before the main
 * column reaches its 520 px floor (DESIGN §5 size limits). Below 860 px of toolbar every tab but the selected one drops to its icon;
 * the selected one keeps its label, because a row of unlabelled icons naming nothing is a worse trade than a narrow row that at least
 * says where you are.
 */
const BROWSER_STATE_NAME = { live: ', Claude is using the browser', waiting: ', a page is waiting for you' } as const;

export function SessionToolbar({ tab, onTabChange, gitCount, taskCount, agentCount, browserState, right }: SessionToolbarProps) {
  const refs = useRef<Partial<Record<SessionTab, HTMLButtonElement | null>>>({});
  const counts: Partial<Record<SessionTab, number | undefined>> = { git: gitCount, tasks: taskCount, agents: agentCount };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = SESSION_TABS.indexOf(tab);
    let next: SessionTab | undefined;
    if (e.key === 'ArrowRight') next = SESSION_TABS[(i + 1) % SESSION_TABS.length];
    else if (e.key === 'ArrowLeft') next = SESSION_TABS[(i - 1 + SESSION_TABS.length) % SESSION_TABS.length];
    else if (e.key === 'Home') next = SESSION_TABS[0];
    else if (e.key === 'End') next = SESSION_TABS.at(-1);
    if (!next) return;
    e.preventDefault();
    onTabChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div className="@container/tabs flex h-9 shrink-0 items-center gap-1 border-b border-border px-3.5" data-testid="session-toolbar">
      <div role="tablist" aria-label="Session views" className="flex min-w-0 items-center gap-1" onKeyDown={onKeyDown}>
        {SESSION_TABS.map((t) => {
          const { label, icon: Icon } = TAB_META[t];
          const selected = t === tab;
          const count = counts[t];
          return (
            <Tooltip key={t} content={label} shortcut={shortcutGlyph(TAB_SHORTCUTS[t])}>
              <button
                ref={(el) => {
                  refs.current[t] = el;
                }}
                type="button"
                role="tab"
                id={`session-tab-${t}`}
                aria-selected={selected}
                aria-controls="session-tabpanel"
                tabIndex={selected ? 0 : -1}
                onClick={() => onTabChange(t)}
                className={cn(
                  'inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-[7px] px-[9px] text-[12px] leading-none transition-colors duration-150',
                  selected
                    ? 'bg-surface-3 font-semibold text-text'
                    : 'font-medium text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))] hover:bg-surface-2 hover:text-text',
                )}
              >
                {t === 'browser' && browserState && !selected ? (
                  <span className="relative inline-flex shrink-0">
                    <Icon size={13} strokeWidth={2} aria-hidden className="text-text-3" />
                    <span
                      aria-hidden
                      data-testid="session-tab-browser-dot"
                      data-state={browserState}
                      className={cn(
                        'absolute -top-[3px] -right-[3px] size-1.5 rounded-full ring-2 ring-bg',
                        browserState === 'waiting' ? 'bg-warning' : 'mux-live-pulse bg-primary',
                      )}
                    />
                  </span>
                ) : (
                  <Icon size={13} strokeWidth={2} aria-hidden className={selected ? 'text-text' : 'text-text-3'} />
                )}
                {/* `sr-only`, never `hidden`: the label is the tab's accessible name, and an icon-only tab that has lost its name is unusable. */}
                <span className={selected ? undefined : '@max-[860px]/tabs:sr-only'}>{label}</span>
                {t === 'browser' && browserState && !selected && <span className="sr-only">{BROWSER_STATE_NAME[browserState]}</span>}
                {count !== undefined && count > 0 && <span className="font-mono text-[10px] font-normal text-text-4 tabular">{count}</span>}
              </button>
            </Tooltip>
          );
        })}
      </div>
      <div className="min-w-2 flex-1" />
      {right}
    </div>
  );
}
