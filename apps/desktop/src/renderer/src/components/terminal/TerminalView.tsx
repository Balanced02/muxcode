// xterm.js terminal over terminal.open/write/resize/close + terminal.data events; `dock` (right panel) or `tab` (session Terminal tab).
// DESIGN §4 Terminal dock (A SrMh4): terminal-bg, 32 px header (terminal icon, "zsh", mono cwd; new, split, maximise, collapse),
// Geist Mono 11.5 body. Sessions live in terminalStore and survive this view (⌘J, tab switches); see ARCHITECTURE §5.9.

import {
  Asterisk, ChevronDown, CircleAlert, Copy, Hourglass, Info, Minimize2, PanelBottom, PanelRight, Plus, RotateCcw, SquareTerminal, X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TerminalKind } from '@shared/models';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDuration, formatResetTime, tildify } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { PROVIDER_CAPS } from '@shared/providers';
import { useSessionProvider } from '../../lib/provider';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import {
  selectGroupSessions, selectHostOwner, useTerminalStore, type TerminalSession, type TerminalVariant,
} from '../../state/terminalStore';
import { useUiStore } from '../../state/uiStore';
import { SplitPane } from '../layout/ResizablePanes';
import { BG_TERMINAL_HEADER, TEXT_ICON_MID, TEXT_STRONG_MID } from '../panels/panelStyles';
import { PanelIconButton } from '../panels/PanelIconButton';
import { Button } from '../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { Spinner } from '../ui/Spinner';
import { EmptyState } from '../ui/Surfaces';
import { estimateTerminalSize, focusTerminal, mountTerminal, whenTerminalFontReady, type MountedTerminal } from './xtermScreens';

export interface TerminalViewProps {
  conversationId: string;
  kind: TerminalKind;
  variant: 'dock' | 'tab';
}

const basename = (p: string | undefined) => (p ? (p.replace(/\/+$/, '').split('/').at(-1) ?? p) : '');

/**
 * The dock starts its login shell only once it has stayed on screen this long (and the window is visible): clicking through sessions
 * with the dock open must not start a shell for every session passed on the way. The Terminal tab and the Claude TUI start at once.
 */
export const DOCK_SHELL_START_DELAY_MS = 400;

/**
 * `kind` is what this view asks for: `shell` shows the conversation's terminals (opening a login shell when there are none);
 * `claude` shows the session in the interactive Claude TUI (opening it, at most one per conversation). When the dock and the
 * Terminal tab are both mounted, one of them renders the terminals (the tab, unless "Show here" was used) and the other says where.
 */
export function TerminalView({ conversationId, kind, variant }: TerminalViewProps) {
  const [hostId, setHostId] = useState<string>();
  useEffect(() => {
    const st = useTerminalStore.getState();
    const id = st.registerHost(conversationId, variant);
    setHostId(id);
    return () => useTerminalStore.getState().unregisterHost(conversationId, id);
  }, [conversationId, variant]);

  const hosts = useTerminalStore((s) => s.hosts[conversationId]);
  const owner = useMemo(() => selectHostOwner(hosts), [hosts]);
  const isOwner = !!hostId && owner?.id === hostId;
  const group = useTerminalStore((s) => s.groups[conversationId]);
  const allSessions = useTerminalStore((s) => s.sessions);
  const sessions = useMemo(
    () => (group?.tabs ?? []).map((k) => allSessions[k]).filter((s): s is TerminalSession => !!s),
    [group, allSessions],
  );
  const active = sessions.find((s) => s.key === group?.active) ?? sessions[0];
  const split = group?.split ? sessions.find((s) => s.key === group.split && s.key !== active?.key) : undefined;
  // A Grok session has no Claude TUI (GROK_NO_TERMINAL, ARCHITECTURE §2e): only its shell is offered.
  const claudeTui = PROVIDER_CAPS[useSessionProvider(conversationId)].claudeTui;

  const cwd = useProjectsStore((s) => s.summaries.find((x) => x.conversation.id === conversationId)?.conversation.cwd);
  const home = useAppStore((s) => s.appInfo?.home);
  const bodyRef = useRef<HTMLDivElement>(null);

  /** `focus` only for an explicit request: a view that opens a shell by itself must not take the keyboard from the composer. */
  const openTerminal = (k: TerminalKind, focus = true) => {
    const rect = bodyRef.current?.getBoundingClientRect();
    const size = rect && rect.width > 0 ? estimateTerminalSize(rect.width / (split ? 2 : 1), rect.height) : undefined;
    const st = useTerminalStore.getState();
    const opening = st.open(conversationId, k, size);
    const key = useTerminalStore.getState().groups[conversationId]?.active;
    if (key && focus) focusTerminal(key);
    return opening;
  };

  // Once this view renders the terminals: make sure there is something to show. The dock's automatic shell stays unfocused
  // (keys typed for the composer must never reach a shell) and starts lazily (DOCK_SHELL_START_DELAY_MS, window visible); the
  // Terminal tab and the Claude TUI were asked for, so they start at once and take focus.
  // Before anything opens, the terminals waiting for this window are taken over (terminal.adopt, §5.10 session windows): a session that
  // came here from another window brings its shells and its Claude TUI with it, and the dock must not start a second shell beside them,
  // nor the Claude view a second TUI (main would refuse it).
  const autoOpened = useRef<string | null>(null);
  const [autoStarting, setAutoStarting] = useState(false);
  useEffect(() => {
    if (!isOwner || autoOpened.current === conversationId) return;
    let cancelled = false;
    let stopTimer: (() => void) | undefined;
    const autoOpen = (): (() => void) | undefined => {
      const focus = variant === 'tab' || kind === 'claude';
      const existing = selectGroupSessions(useTerminalStore.getState(), conversationId);
      if (variant === 'dock' && kind === 'shell' && existing.length === 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const doc = typeof document === 'undefined' ? undefined : document;
        const arm = () => {
          if (timer !== undefined || doc?.visibilityState === 'hidden') return;
          timer = setTimeout(() => {
            doc?.removeEventListener('visibilitychange', arm);
            autoOpened.current = conversationId;
            setAutoStarting(false);
            if (selectGroupSessions(useTerminalStore.getState(), conversationId).length === 0) void openTerminal('shell', false);
          }, DOCK_SHELL_START_DELAY_MS);
        };
        setAutoStarting(true);
        doc?.addEventListener('visibilitychange', arm);
        arm();
        return () => {
          clearTimeout(timer);
          doc?.removeEventListener('visibilitychange', arm);
        };
      }
      autoOpened.current = conversationId;
      setAutoStarting(false);
      if (kind === 'claude') void openTerminal('claude', focus);
      else if (existing.length === 0) void openTerminal('shell', focus);
      else if (focus) {
        const g = useTerminalStore.getState().groups[conversationId];
        focusTerminal(g?.active ?? existing[0]!.key);
      }
      return undefined;
    };
    setAutoStarting(true);
    void useTerminalStore.getState().adopt(conversationId).then(() => {
      if (!cancelled) stopTimer = autoOpen();
    });
    return () => {
      cancelled = true;
      stopTimer?.();
      setAutoStarting(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwner, conversationId, kind, variant]);

  const closeSession = (key: string) => {
    const last = sessions.length === 1;
    void useTerminalStore.getState().close(key);
    if (last && variant === 'dock') useUiStore.getState().setTerminalOpen(false);
  };

  const ui = useUiStore.getState;
  // The right panel shows only a bar while the Terminal tab is open, and the dock comes back on the other tabs.
  const maximise = () => ui().navigate({ name: 'session', conversationId, tab: 'terminal' });
  const moveToDock = () => {
    ui().setTerminalOpen(true);
    if (!ui().rightPanelOpen) ui().setRightPanelOpen(true);
    ui().navigate({ name: 'session', conversationId, tab: 'chat' });
  };

  let body;
  if (!hostId) body = null;
  else if (!isOwner) {
    body = (
      <EmptyState
        size="sm"
        icon={SquareTerminal}
        className="flex-1"
        title={owner?.variant === 'tab' ? 'Terminal is open in the Terminal tab' : 'Terminal is open in the right panel'}
        action={<Button size="sm" variant="secondary" onClick={() => useTerminalStore.getState().claimHost(conversationId, hostId)}>Show here</Button>}
      />
    );
  } else if (!active && autoStarting) {
    body = <div className="flex-1" aria-busy="true" data-testid="terminal-pending" />;   // the lazy dock shell is about to start
  } else if (!active) {
    body = (
      <EmptyState
        size="sm"
        icon={SquareTerminal}
        className="flex-1"
        title="No terminal running"
        action={
          <>
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => void openTerminal('shell')}>New terminal</Button>
            {claudeTui && <Button size="sm" variant="ghost" icon={Asterisk} onClick={() => void openTerminal('claude')}>Open in Claude TUI</Button>}
          </>
        }
      />
    );
  } else if (split) {
    body = (
      <SplitPane
        direction={variant === 'tab' ? 'horizontal' : 'vertical'}
        side="end"
        storageKey={`terminalSplit.${variant}`}
        defaultSize={variant === 'tab' ? 520 : 150}
        minSize={variant === 'tab' ? 200 : 72}
        maxSize="80%"
        minOtherSize={variant === 'tab' ? 200 : 72}
        label="Resize split terminal"
        className="flex-1"
      >
        <TerminalPane session={active} variant={variant} />
        <TerminalPane session={split} variant={variant} />
      </SplitPane>
    );
  } else {
    body = <TerminalPane session={active} variant={variant} />;
  }

  const cwdName = basename(cwd);

  return (
    <section aria-label="Terminal" className="flex min-h-0 flex-1 flex-col bg-terminal" data-testid={`terminal-${variant}`}>
      <header className={cn('flex h-8 shrink-0 items-center gap-2 border-b border-border-soft pr-1.5 pl-2.5', BG_TERMINAL_HEADER)}>
        {active?.kind === 'claude' && sessions.length === 1 ? (
          <Asterisk size={13} strokeWidth={2.2} aria-hidden className="shrink-0 text-primary" />
        ) : (
          <SquareTerminal size={13} strokeWidth={2} aria-hidden className={cn('shrink-0', TEXT_ICON_MID)} />
        )}
        {isOwner && sessions.length > 0 ? (
          <div role="tablist" aria-label="Terminals" className="scrollbar-none flex min-w-0 shrink items-center gap-0.5 overflow-x-auto">
            {sessions.map((s) => (
              <TerminalTab
                key={s.key}
                session={s}
                single={sessions.length === 1}
                selected={s.key === active?.key || s.key === split?.key}
                onSelect={() => {
                  useTerminalStore.getState().setActive(conversationId, s.key);
                  focusTerminal(s.key);
                }}
                onClose={() => closeSession(s.key)}
              />
            ))}
          </div>
        ) : (
          <span className={cn('shrink-0 text-[11.5px] font-semibold', TEXT_STRONG_MID)}>{kind === 'claude' ? 'claude' : 'zsh'}</span>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-4" title={cwd ? tildify(cwd, home) : undefined}>
          {cwdName}
        </span>
        <div className="flex shrink-0 items-center">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <PanelIconButton icon={Plus} label="New terminal" disabled={!isOwner} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[230px]">
              <DropdownMenuItem icon={SquareTerminal} onSelect={() => void openTerminal('shell')}>New terminal</DropdownMenuItem>
              {claudeTui && (
                <DropdownMenuItem icon={Asterisk} meta="claude" onSelect={() => void openTerminal('claude')}>
                  Open session in Claude TUI
                </DropdownMenuItem>
              )}
              {active && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem icon={X} destructive onSelect={() => closeSession(active.key)}>
                    Close {active.label}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <PanelIconButton
            icon={PanelRight}
            label={split ? 'Unsplit terminal' : 'Split terminal'}
            active={isOwner && !!split}
            disabled={!isOwner || !active}
            onClick={() => void useTerminalStore.getState().toggleSplit(conversationId)}
          />
          {variant === 'dock' ? (
            <>
              <PanelIconButton icon={PanelBottom} label="Maximise terminal" onClick={maximise} />
              <PanelIconButton icon={ChevronDown} label="Hide terminal" shortcut="⌘J" onClick={() => ui().setTerminalOpen(false)} />
            </>
          ) : (
            <PanelIconButton icon={Minimize2} label="Move to right panel" onClick={moveToDock} />
          )}
        </div>
      </header>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1 flex-col">
        {body}
      </div>
    </section>
  );
}

function TerminalTab({ session, single, selected, onSelect, onClose }: {
  session: TerminalSession; single: boolean; selected: boolean; onSelect(): void; onClose(): void;
}) {
  const exited = session.status === 'exited' || session.status === 'error';
  return (
    <div
      role="presentation"
      className={cn(
        'group/tab flex h-[22px] shrink-0 items-center rounded-[5px] transition-colors duration-150',
        !single && (selected ? 'bg-surface-3' : 'hover:bg-surface-2'),
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        onClick={onSelect}
        className={cn(
          'flex h-full items-center gap-1.5 rounded-[5px] text-[11.5px] font-semibold whitespace-nowrap',
          single ? 'pr-0.5' : 'pr-1 pl-1.5',
          selected || single ? TEXT_STRONG_MID : 'text-text-3 hover:text-text-2',
        )}
      >
        {!single && session.kind === 'claude' && <Asterisk size={11} strokeWidth={2.4} aria-hidden className="text-primary" />}
        {session.label}
        {exited && <span aria-label={session.status === 'error' ? 'failed' : 'exited'} className="size-1.5 rounded-full bg-text-4" />}
      </button>
      {!single && (
        <button
          type="button"
          aria-label={`Close ${session.label}`}
          onClick={onClose}
          className={cn(
            'mr-0.5 flex size-4 items-center justify-center rounded-[4px] text-text-4 opacity-0 transition-opacity duration-150',
            'group-hover/tab:opacity-100 hover:bg-surface-3 hover:text-text focus-visible:opacity-100',
          )}
        >
          <X size={10} strokeWidth={2.4} aria-hidden />
        </button>
      )}
    </div>
  );
}

function TerminalPane({ session, variant }: { session: TerminalSession; variant: TerminalVariant }) {
  const failed = session.status === 'error';
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {session.limit && <LimitBanner session={session} />}
      {session.note && <TerminalNote note={session.note} busy={!!session.holding || !!session.typing} copy={session.copy} />}
      <div className={cn('relative min-h-0 flex-1', variant === 'tab' ? 'mx-3.5 my-2.5' : 'mx-2.5 my-2')}>
        <XtermHost sessionKey={session.key} />
        {session.status === 'opening' && <OpeningHint kind={session.kind} />}
      </div>
      {failed && (
        <div className="absolute inset-0 flex bg-terminal">
          <EmptyState
            size="sm"
            tone="error"
            icon={CircleAlert}
            className="flex-1"
            title={session.kind === 'claude' ? "Couldn't open the Claude TUI" : "Couldn't start the terminal"}
            action={
              <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => void useTerminalStore.getState().reopen(session.key)}>
                Try again
              </Button>
            }
          >
            <span className="selectable font-mono text-[11px] break-words">{session.error}</span>
          </EmptyState>
        </div>
      )}
      {session.status === 'exited' && (
        <div className={cn('flex h-9 shrink-0 items-center gap-2 border-t border-border-soft px-2.5', BG_TERMINAL_HEADER)} role="status">
          <span className="size-1.5 shrink-0 rounded-full bg-text-4" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-2">
            {session.exitCode === null || session.exitCode === undefined ? 'Process terminated' : 'Process exited'}
            {typeof session.exitCode === 'number' && <span className="ml-1.5 font-mono text-[10.5px] text-text-4">code {session.exitCode}</span>}
          </span>
          <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => {
            void useTerminalStore.getState().reopen(session.key);
            focusTerminal(session.key);
          }}>
            Reopen
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The info line over a tab with a command typed in (DESIGN §6.1): "Typed in for “Start the dev server”. Press ↵ to run it; this terminal
 * has no time limit." Until its first ↵; while the command waits for the shell to be ready, or that ↵ for the background copy to stop,
 * it says so with a spinner. A shell that never got ready had nothing typed in: the line offers the command to copy.
 */
function TerminalNote({ note, busy, copy }: { note: string; busy: boolean; copy?: string }) {
  const copyCommand = () => {
    if (!copy) return;
    void api.app.copyText(copy);
    useAppStore.getState().pushNotice({ level: 'success', message: 'Command copied' });
  };
  return (
    <div role="note" className="flex shrink-0 items-center gap-2 border-b border-border-soft bg-inset px-3 py-[7px] text-[11.5px] leading-4 text-text-2" data-testid="terminal-note">
      {busy ? <Spinner size={12} className="shrink-0 text-text-3" /> : <Info size={13} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />}
      <span className="min-w-0 flex-1">{note}</span>
      {copy && (
        <Button size="sm" variant="ghost" icon={Copy} onClick={copyCommand} className="-my-1 shrink-0" data-testid="terminal-note-copy">
          Copy the command
        </Button>
      )}
    </div>
  );
}

function OpeningHint({ kind }: { kind: TerminalKind }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 300);
    return () => clearTimeout(t);
  }, []);
  if (!show) return null;
  return (
    <div className="pointer-events-none absolute top-0 left-0 flex items-center gap-2 text-[11.5px] text-text-3" role="status">
      <Spinner size={12} />
      {kind === 'claude' ? 'Opening Claude…' : 'Starting shell…'}
    </div>
  );
}

function LimitBanner({ session }: { session: TerminalSession }) {
  const block = session.limit!;
  const alias = useAccountsStore((s) => s.accounts.find((a) => a.id === block.accountId)?.alias) ?? 'This account';
  const now = Date.now();
  const reset = block.resetsAt ? `${formatResetTime(block.resetsAt, now)}${block.resetsAt > now ? ` (in ${formatDuration(block.resetsAt - now)})` : ''}` : undefined;
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-warning-border bg-warning-soft px-3 py-2">
      <Hourglass size={13} strokeWidth={2} aria-hidden className="mt-[2px] shrink-0 self-start text-warning" />
      <div className="min-w-[160px] flex-1">
        <div className="text-[12px] leading-4 font-semibold text-text">
          <span className="font-mono text-[11.5px]">{alias}</span> isn't available for new requests
        </div>
        <div className="mt-0.5 text-[11.5px] leading-4 text-text-2">
          {reset ? <>Limit resets {reset}. </> : null}Switch account to continue this session.
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button size="sm" variant="secondary" onClick={() => useUiStore.getState().openSwitcher({ conversationId: session.conversationId })}>
          Switch account
        </Button>
        <PanelIconButton icon={X} label="Dismiss" onClick={() => useTerminalStore.getState().dismissLimit(session.key)} />
      </div>
    </div>
  );
}

/** The element an xterm instance is mounted into; refits on every size change (one per animation frame). */
function XtermHost({ sessionKey }: { sessionKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let mounted: MountedTerminal | null = null;
    let cancelled = false;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => mounted?.fit());
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    void whenTerminalFontReady().then(() => {
      if (cancelled) return;
      mounted = mountTerminal(sessionKey, host);
      mounted.fit();
      ro?.observe(host);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      ro?.disconnect();
      mounted?.detach();
    };
  }, [sessionKey]);
  return <div ref={ref} className="absolute inset-0" data-testid="terminal-host" data-session={sessionKey} />;
}
