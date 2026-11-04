// Command palette ⌘K (DESIGN §6.6; A hDHZ0). Mounted by App from uiStore.paletteOpen.
// Fuzzy search · context chip (session title · account) · sections Recent / Accounts / Session / Projects / App · ↑↓ navigate,
// ↵ run, ⌘↵ run in new session (where it applies), esc close. Recently run commands come first (paletteStore).

import { Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { errorMessage } from '../../lib/api';
import { popOutBlocker } from '../../lib/sessionCarry';
import { projectPopOutBlocker } from '../../lib/projectWindows';
import { isSessionWindow, projectWindowId } from '../../lib/windowMode';
import { cn } from '../../lib/cn';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { flattenSections, rankCommands, usePaletteStore } from '../../state/paletteStore';
import { useProjectsStore } from '../../state/projectsStore';
import { countMessages, useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { liveConversationId, useWindowsStore } from '../../state/windowsStore';
import { Dialog, DialogSearchHeader } from '../ui/Dialog';
import { buildCommands, paletteProjectId, sessionAccountId, type PaletteCommand } from './commands';
import { consumeKey, isOtherControl, keepInputFocus } from './listKeys';

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** hDHZ0 mid-tones: #B9BBBF row labels, #83868C key text. */
const TEXT_BODY = 'text-[color-mix(in_srgb,var(--mux-text)_38%,var(--mux-text-2))]';
const TEXT_KEY = 'text-[color-mix(in_srgb,var(--mux-text-2)_56%,var(--mux-text-3))]';

/** Snapshot of everything the command list depends on (only recomputed while open). */
function usePaletteCommands(open: boolean): { commands: PaletteCommand[]; chip?: { title: string; alias?: string; color?: string } } {
  const route = useUiStore((s) => s.route);
  // The session on screen only when this window holds it: the main window's card for a popped session offers none of its commands.
  const popped = useWindowsStore((s) => s.popped);
  const projectsOut = useWindowsStore((s) => s.projects);
  const conversationId = liveConversationId(route, { popped, projects: projectsOut });
  const summaries = useProjectsStore((s) => s.summaries);
  const projects = useProjectsStore((s) => s.projects);
  const selectedProjectId = useProjectsStore((s) => s.selectedProjectId);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const theme = useAppStore((s) => s.theme);
  const uiScale = useAppStore((s) => s.settings?.uiScale);
  const home = useAppStore((s) => s.appInfo?.home);
  const grokSessions = useAppStore((s) => s.appInfo?.grokBinary !== undefined);
  const grokSignIn = useAppStore((s) => !!s.appInfo?.grokBinary?.path);
  const copilotSessions = useAppStore((s) => s.appInfo?.copilotBinary !== undefined);
  const copilotSignIn = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);
  const codexSessions = useAppStore((s) => s.appInfo?.codexBinary !== undefined);
  const codexSignIn = useAppStore((s) => !!s.appInfo?.codexBinary?.path);
  const session = useSessionStore((s) => (conversationId ? s.sessions[conversationId] : undefined));

  const last = useRef<{ commands: PaletteCommand[]; chip?: { title: string; alias?: string; color?: string } }>({ commands: [] });
  return useMemo(() => {
    if (!open) return last.current;   // keep the list while the close animation runs
    const summary = conversationId ? summaries.find((s) => s.conversation.id === conversationId) : undefined;
    const projectId = paletteProjectId(route, summary, selectedProjectId);
    const project = projects.find((p) => p.id === projectId);
    const messageCount = session?.status === 'ready' ? countMessages(session.items, session.earlier) : undefined;
    const commands = buildCommands({
      route, summary, project, projects, accounts, usage, home, theme, uiScale, messageCount, grokSessions, grokSignIn, copilotSessions, copilotSignIn, codexSessions, codexSignIn,
      sessionWindow: isSessionWindow(),
      ...(conversationId ? { popOutBlocked: popOutBlocker(conversationId) } : {}),
      ...(projectWindowId() !== undefined ? { projectWindow: projectWindowId() } : {}),
      ...(isSessionWindow() && summary && projectsOut.includes(summary.conversation.projectId) ? { moveBackTo: 'project' as const } : {}),
      ...(project ? { projectOut: projectsOut.includes(project.id), projectPopOutBlocked: projectPopOutBlocker(project.id) } : {}),
    });
    const account = accounts.find((a) => a.id === sessionAccountId(summary));
    const chip = summary
      ? { title: summary.conversation.title, alias: account?.alias, color: account?.color }
      : project
        ? { title: project.name }
        : undefined;
    last.current = { commands, chip };
    return last.current;
  }, [open, route, conversationId, summaries, projects, selectedProjectId, accounts, usage, theme, uiScale, home, grokSessions, grokSignIn, copilotSessions, copilotSignIn, codexSessions, codexSignIn, session, projectsOut]);
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { commands, chip } = usePaletteCommands(open);
  const recent = usePaletteStore((s) => s.recent);
  const [query, setQuery] = useState('');
  const [activeRaw, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  // The mouse only takes over the highlight once it actually moves (not when the list scrolls under a resting pointer).
  const pointerMoved = useRef(false);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      pointerMoved.current = false;
    }
  }, [open]);

  const sections = useMemo(() => rankCommands(commands, query, recent), [commands, query, recent]);
  const flat = useMemo(() => flattenSections(sections), [sections]);

  useLayoutEffect(() => {
    setActive(0);
  }, [query]);
  // The list can shrink under the highlight (a command disappears while open): clamp when reading.
  const active = Math.max(0, Math.min(activeRaw, flat.length - 1));

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const activeCommand = flat[active];

  function run(command: PaletteCommand | undefined, inNewSession: boolean) {
    // Closed (the list stays mounted during the close animation): a second ↵ must not run the command again.
    if (!command || !open) return;
    // ⌘↵ falls back to a plain run for commands that have no "new session" meaning.
    const action = (inNewSession && command.runInNewSession) || command.run;
    usePaletteStore.getState().recordRun(command.id);
    onOpenChange(false);
    try {
      const result: unknown = action();
      if (result instanceof Promise) {
        result.catch((err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't run "${command.label}"`, detail: errorMessage(err) }));
      }
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't run "${command.label}"`, detail: errorMessage(err) });
    }
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!open || isOtherControl(e.target, inputRef.current)) return;
    const n = flat.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      consumeKey(e);
      if (n === 0) return;
      pointerMoved.current = false;
      setActive(e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n);
    } else if ((e.key === 'Home' || e.key === 'End') && !query) {
      consumeKey(e);
      if (n) setActive(e.key === 'Home' ? 0 : n - 1);
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      consumeKey(e);
      if (n) setActive(Math.max(0, Math.min(n - 1, active + (e.key === 'PageDown' ? 8 : -8))));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      // Consumed even when nothing runs: ↵ / ⌘↵ typed here never reaches the page underneath (the handoff screen continues on ↵).
      consumeKey(e);
      run(activeCommand, e.metaKey || e.ctrlKey);
    }
  }

  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  let index = 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Command palette"
      footerLabel={`${flat.length} ${flat.length === 1 ? 'command' : 'commands'}`}
      hints={[{ keys: '↵', label: 'Run' }, { keys: '⌘↵', label: 'Run in new session' }, { keys: 'esc', label: 'Close' }]}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        inputRef.current?.focus();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown} onMouseDown={keepInputFocus}>
        <DialogSearchHeader
          ref={inputRef}
          icon={Search}
          placeholder="Type a command or search…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded
          aria-controls={listboxId}
          aria-activedescendant={activeCommand ? optionId(active) : undefined}
          aria-autocomplete="list"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          context={
            chip && (
              <span
                className="inline-flex h-[22px] max-w-[280px] shrink-0 items-center gap-1.5 rounded-chip bg-surface-3 px-2 text-[11px] text-text-2"
                data-testid="palette-context"
              >
                {chip.color && <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: chip.color }} />}
                <span className="truncate">
                  {chip.title}
                  {chip.alias && ` · ${chip.alias}`}
                </span>
              </span>
            )
          }
        />
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Commands"
          className="max-h-[min(484px,calc(100vh-260px))] min-h-0 flex-1 overflow-y-auto pb-2"
          onMouseMove={() => {
            pointerMoved.current = true;
          }}
        >
          {flat.length === 0 && (
            <p className="px-[18px] py-6 text-center text-[12.5px] text-text-3" role="status">
              {commands.length === 0 ? 'No commands available.' : `No commands match "${query.trim()}".`}
            </p>
          )}
          {sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.title}>
              <div className="px-[18px] pt-3 pb-1.5 text-[10px] font-bold tracking-[0.08em] text-text-4 uppercase" aria-hidden>
                {section.title}
              </div>
              <div className="flex flex-col gap-0.5 px-2">
                {section.commands.map((command) => {
                  const i = index++;
                  return (
                    <CommandRow
                      key={command.id}
                      id={optionId(i)}
                      index={i}
                      command={command}
                      active={i === active}
                      onHover={() => {
                        if (pointerMoved.current) setActive(i);
                      }}
                      onRun={(e) => run(command, e.metaKey || e.ctrlKey)}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

function CommandRow(props: { id: string; index: number; command: PaletteCommand; active: boolean; onHover(): void; onRun(e: React.MouseEvent): void }) {
  const { id, index, command, active, onHover, onRun } = props;
  const Icon = command.icon;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      data-index={index}
      data-command-id={command.id}
      onMouseMove={onHover}
      onClick={onRun}
      className={cn(
        'flex h-[38px] min-w-0 items-center gap-[11px] rounded-control px-2.5 transition-colors duration-150 ease-out',
        active ? 'bg-surface-hover' : 'hover:bg-surface-hover/50',
      )}
    >
      <Icon size={15} strokeWidth={2} aria-hidden className={cn('shrink-0', active ? 'text-primary' : 'text-text-3')} />
      <span className={cn('min-w-0 flex-1 truncate text-[13px]', active ? 'font-semibold text-text' : cn('font-medium', TEXT_BODY))}>{command.label}</span>
      {command.meta && <span className="max-w-[240px] shrink-0 truncate font-mono text-[10.5px] text-text-4">{command.meta}</span>}
      {command.shortcut && (
        <kbd
          className={cn(
            'inline-flex h-[21px] shrink-0 items-center rounded-chip px-[7px] font-sans text-[10.5px] leading-none',
            TEXT_KEY,
            active ? 'bg-[color-mix(in_srgb,var(--mux-surface-3)_50%,var(--mux-border-strong))]' : 'bg-surface-2',
          )}
        >
          {command.shortcut}
        </kbd>
      )}
    </div>
  );
}
