// The session toolbar's Computer chip, its popover and the banner under the toolbar (plan §6.2, Direction B sample b-chip).
//
// The chip says what computer control is doing in this session, in six phases (lib/computer chipPhase): off (muted, dashed), idle
// ("Computer" and the granted apps' tiles), waiting (a computer card is pending: a warn dot), and viewing / controlling / paused — a
// split chip whose right half is a red Stop. The popover says the same in words, lists what the session may do app by app (See / Click /
// Type, ✕ takes an app back), the apps refused this turn with their never reason, a full-width Stop, and the session's switch.
//
// Honest wording (the owner's brief): a session that can only see is "Viewing" / "Claude can see Preview", never "controlling".

import { Ban, Check, ChevronDown, Eye, Minus, Monitor, Pause, Settings as SettingsIcon, Square, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { levelAtLeast, type ComputerGrant, type ComputerSessionState } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import {
  CHIP_LABEL, NEVER_LABEL, SETUP_LEFT_TEXT, STOP_KEYS, activeHeadline, bannerHeadline, chipAriaLabel, chipPhase, clickBlocker, isActivePhase,
  setupButtonLabel, setupLeft, sortedGrants, type ChipPhase,
} from '../../lib/computer';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { useComputerState, useComputerStore } from '../../state/computerStore';
import { useUiStore } from '../../state/uiStore';
import { ClickBlockerNote } from '../computer/AccessibilityAction';
import { AppIcon } from '../computer/AppIcon';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { IconButton } from '../ui/IconButton';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';

export interface ComputerIndicatorProps {
  conversationId: string;
  /** Conversation.computer === true: the session's choice. */
  enabled: boolean;
  /** LiveSessionState.computer: the running process's grants and phase (absent without computer control). */
  computer?: ComputerSessionState;
  pending: readonly PermissionRequest[];
  /** A process runs for the session. */
  running: boolean;
}

/** Whether Esc twice stops Claude now: the helper's keyboard watch needs Accessibility (owner decision 4). */
function useEscStops(): boolean {
  return useComputerState()?.accessibility === 'granted';
}

export function ComputerIndicator({ conversationId, enabled, computer, pending, running }: ComputerIndicatorProps) {
  const state = useComputerState();
  const [optimistic, setOptimistic] = useState<boolean>();
  const shown = optimistic ?? enabled;
  useEffect(() => {
    if (optimistic !== undefined && optimistic === enabled) setOptimistic(undefined);
  }, [enabled, optimistic]);

  // A build without the helper has nothing to offer here; Settings says why.
  if (!state?.included) return null;

  const waiting = pending.some((p) => !!p.computer);
  const phase = chipPhase(shown, computer, waiting);
  const grants = computer?.grants ?? [];
  const label = chipAriaLabel(phase, grants);

  const toggle = async (on: boolean) => {
    setOptimistic(on);
    try {
      await api.conversations.setComputer(conversationId, on);
    } catch (err) {
      setOptimistic(undefined);
      useAppStore.getState().pushNotice({ level: 'error', message: on ? "Couldn't turn on computer control" : "Couldn't turn off computer control", detail: errorMessage(err) });
    }
  };

  const active = isActivePhase(phase);
  return (
    <Popover>
      <span className="mr-1.5 inline-flex shrink-0 items-stretch" data-testid="computer-chip-group">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            title={label}
            data-testid="computer-chip"
            data-phase={phase}
            className={cn(
              'inline-flex h-[26px] shrink-0 items-center gap-1.5 border px-2 text-[11px] leading-[14px] transition-colors duration-150',
              active ? 'rounded-l-[7px] border-r-0' : 'rounded-[7px]',
              phase === 'off' && 'border-dashed border-border text-text-3 hover:bg-surface-2 data-[state=open]:bg-surface-2',
              (phase === 'idle' || phase === 'waiting') && 'border-border text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))] hover:bg-surface-2 data-[state=open]:bg-surface-2',
              phase === 'waiting' && 'border-[color-mix(in_srgb,var(--mux-warning)_40%,transparent)]',
              phase === 'controlling' && 'border-[color-mix(in_srgb,var(--mux-primary)_55%,transparent)] bg-primary-soft font-semibold text-primary-text',
              phase === 'viewing' && 'border-[color-mix(in_srgb,var(--mux-primary)_55%,transparent)] font-semibold text-primary-text hover:bg-surface-2',
              phase === 'paused' && 'border-warning-border bg-warning-soft font-semibold text-warning-text',
            )}
          >
            <ChipIcon phase={phase} />
            <span className="@max-[700px]/tabs:hidden">{CHIP_LABEL[phase]}</span>
            {phase !== 'off' && grants.length > 0 && (
              <span className="flex items-center gap-[3px]" aria-hidden>
                {sortedGrants(grants).slice(0, 3).map((g) => <AppIcon key={g.app.bundleId} app={g.app} size={13} />)}
              </span>
            )}
            {phase === 'waiting' && <span aria-hidden data-testid="computer-chip-waiting" className="size-[7px] rounded-full bg-warning" />}
            <ChevronDown size={11} aria-hidden className={active ? undefined : 'text-text-4'} />
          </button>
        </PopoverTrigger>
        {active && (
          <button
            type="button"
            aria-label="Stop Claude using your Mac"
            title="Stop"
            data-testid="computer-chip-stop"
            onClick={() => void useComputerStore.getState().stop(conversationId)}
            className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-r-[7px] bg-error text-on-primary transition-[filter] duration-150 hover:brightness-110 light:text-white"
          >
            <Square size={9} fill="currentColor" strokeWidth={0} aria-hidden />
          </button>
        )}
      </span>
      <PopoverContent
        width="auto"
        align="end"
        className="w-[380px]"
        data-testid="computer-popover"
        aria-label="Computer control"
        tabIndex={-1}
        // Focus the popover itself, not its first ✕ (whose tooltip would open at once): Tab reaches the controls in order.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <PopoverBodyFor
          conversationId={conversationId}
          phase={phase}
          shown={shown}
          computer={computer}
          running={running}
          grants={grants}
          onToggle={(on) => void toggle(on)}
        />
      </PopoverContent>
    </Popover>
  );
}

function ChipIcon({ phase }: { phase: ChipPhase }) {
  if (phase === 'controlling') return <span aria-hidden className="mux-live-pulse size-1.5 shrink-0 rounded-full bg-primary" />;
  if (phase === 'viewing') return <Eye size={12} strokeWidth={2.2} aria-hidden className="shrink-0" />;
  if (phase === 'paused') return <Pause size={11} strokeWidth={2.4} aria-hidden className="shrink-0" />;
  return <Monitor size={12} aria-hidden className={cn('shrink-0', phase === 'off' ? 'text-text-4' : 'text-text-3')} />;
}

function Sec({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('border-t border-border px-3.5 py-3 text-[12px] first:border-t-0', className)}>{children}</section>;
}

function PopoverBodyFor({ conversationId, phase, shown, computer, running, grants, onToggle }: {
  conversationId: string; phase: ChipPhase; shown: boolean; computer?: ComputerSessionState; running: boolean; grants: ComputerGrant[];
  onToggle(on: boolean): void;
}) {
  const state = useComputerState();
  const settings = useAppStore((s) => s.settings);
  const escStops = useEscStops();
  const stopping = useComputerStore((s) => !!s.busy.stop);
  const navigate = useUiStore((s) => s.navigate);
  const setupDone = !!state?.setupDone;
  // Exactly what is left of setup, never "Set up … first" to someone who is nearly done (lib/computer.ts setupLeft).
  const left = setupLeft(state);
  const masterOn = settings?.computerControl === true;
  const active = isActivePhase(phase);
  const refused = computer?.refused ?? [];
  // The session may click an app, and something stands in the way (the helper's Accessibility, most often): say so where it is given.
  const blocker = clickBlocker(state);
  const clickBlocked = blocker && grants.some((g) => levelAtLeast(g.level, 'click')) ? blocker : undefined;

  const status = (() => {
    if (!shown) return computer?.connected ? 'Turns off when the current task finishes.' : undefined;
    if (!running) return 'Connects when the session starts.';
    if (!computer?.connected) return 'Turns on when the current task finishes.';
    return undefined;
  })();

  return (
    <>
      <Sec>
        {active ? (
          <>
            <div className="flex items-center gap-2">
              <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', phase === 'paused' ? 'bg-warning' : 'mux-live-pulse bg-primary')} />
              <span className="text-[13px] font-semibold text-text" data-testid="computer-popover-headline">{activeHeadline(phase, grants)}</span>
            </div>
            <p className="mt-1 leading-normal text-text-2">
              {computer?.action ? `${computer.action}. ` : ''}
              {phase === 'viewing' && 'Screenshots only: Claude can’t click or type. Your screen has a dashed border while it looks.'}
              {phase === 'controlling' && 'Your screen has a clay border until this stops.'}
              {phase === 'paused' && 'Claude waits until you’ve stopped using your Mac for 2 seconds.'}
            </p>
          </>
        ) : (
          <>
            <div className="text-[13px] font-semibold text-text" data-testid="computer-popover-headline">
              {phase === 'off' ? 'Computer control' : phase === 'waiting' ? 'Claude asked to use an app' : 'Computer control is on'}
            </div>
            <p className="mt-1 leading-normal text-text-2">
              {phase === 'off' && 'Claude can see and click in the apps you allow, after asking you each time. It can’t type yet.'}
              {phase === 'idle' && 'Claude asks before it sees any app, and you choose what it may do.'}
              {phase === 'waiting' && 'Answer the card under the conversation to choose what Claude may do.'}
            </p>
            {status && <p className="mt-1.5 text-text-3" data-testid="computer-popover-status">{status}</p>}
          </>
        )}
      </Sec>

      {(grants.length > 0 || refused.length > 0) && (
        <Sec>
          <div className="grid grid-cols-[minmax(0,1fr)_44px_44px_44px_24px] items-center" role="table" aria-label="What this session may do">
            <div role="row" className="contents">
              <span role="columnheader" className="type-section pb-1 text-[9.5px] font-bold tracking-[0.07em]">This session may</span>
              {['See', 'Click', 'Type'].map((h) => (
                <span key={h} role="columnheader" className="type-section pb-1 text-center text-[9.5px] font-bold tracking-[0.07em]">{h}</span>
              ))}
              <span role="columnheader"><span className="sr-only">Take back</span></span>
            </div>
            {sortedGrants(grants).map((g) => (
              <div role="row" key={g.app.bundleId} className="contents">
                <span role="cell" className="flex h-[34px] min-w-0 items-center gap-2 text-[12.5px] font-medium text-text">
                  <AppIcon app={g.app} size={18} />
                  <span className="min-w-0">
                    <span className="block truncate">{g.app.name}</span>
                    {g.by !== 'owner' && <span className="block text-[10.5px] leading-none font-normal text-text-3">{BY[g.by]}</span>}
                  </span>
                </span>
                {(['see', 'click', 'type'] as const).map((l, i) => {
                  const yes = ['see', 'click', 'type'].indexOf(g.level) >= i;
                  return (
                    <span role="cell" key={l} className="flex justify-center" aria-label={yes ? 'yes' : 'no'}>
                      {yes ? <Yes warn={l === 'type'} /> : <Minus size={14} aria-hidden className="text-text-4" />}
                    </span>
                  );
                })}
                <span role="cell" className="flex justify-center">
                  <IconButton
                    icon={X}
                    size="xs"
                    label={`Take back ${g.app.name}`}
                    data-testid={`computer-revoke-${g.app.bundleId}`}
                    onClick={() => void useComputerStore.getState().revokeApp(conversationId, g.app.bundleId, g.app.name)}
                  />
                </span>
              </div>
            ))}
            {refused.map((r) => (
              <div role="row" key={`refused-${r.app.bundleId}`} className="col-span-5 flex h-[34px] min-w-0 items-center gap-2" data-testid={`computer-refused-${r.app.bundleId}`}>
                <span role="cell" className="flex min-w-0 items-center gap-2 text-[12.5px] text-text-3">
                  <AppIcon app={r.app} size={18} className="opacity-70" />
                  <span className="truncate">{r.app.name}</span>
                </span>
                <span role="cell" className="ml-auto flex shrink-0 items-center">
                  <span className="inline-flex h-5 items-center gap-1 rounded-chip border border-[color-mix(in_srgb,var(--mux-error)_35%,transparent)] bg-error-soft px-1.5 text-[10.5px] font-semibold whitespace-nowrap text-error-text">
                    <Ban size={10} aria-hidden />
                    {r.reason === 'ceiling' ? 'Not offered: default limit' : `Never: ${NEVER_LABEL[r.reason]}`}
                  </span>
                </span>
              </div>
            ))}
          </div>
          {clickBlocked && <ClickBlockerNote blocker={clickBlocked} testId="computer-popover-click-blocked" className="mt-2" />}
        </Sec>
      )}

      {active && (
        <Sec>
          <button
            type="button"
            data-testid="computer-popover-stop"
            disabled={stopping}
            onClick={() => void useComputerStore.getState().stop(conversationId)}
            className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-[10px] bg-error text-[15px] font-bold text-on-primary transition-[filter] duration-150 hover:brightness-110 disabled:opacity-60 light:text-white"
          >
            <Square size={11} fill="currentColor" strokeWidth={0} aria-hidden />
            Stop Claude
            {escStops && <StopKeys />}
          </button>
          <p className="mt-2 text-center text-[11px] leading-normal text-text-3">
            Ends this turn and takes back every app above.
            {phase !== 'viewing' && ' One session controls your Mac at a time, across all your accounts.'}
          </p>
        </Sec>
      )}

      <Sec className="bg-elevated-footer">
        <div data-testid="computer-session-switch">
          <Switch
            label="Let Claude use apps on this Mac in this session"
            description={!setupDone ? SETUP_LEFT_TEXT[left === 'none' ? 'install' : left] : !masterOn ? 'Computer control is off in Settings.' : undefined}
            checked={shown && setupDone && masterOn}
            disabled={!setupDone || !masterOn}
            onCheckedChange={onToggle}
          />
        </div>
        {(!setupDone || !masterOn) && (
          <div className="mt-2.5 flex gap-2">
            {!setupDone ? (
              <Button size="sm" variant="secondary" icon={Monitor} data-testid="computer-open-setup" onClick={() => navigate({ name: 'computerSetup' })}>
                {setupButtonLabel(left, true)}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" icon={SettingsIcon} onClick={() => navigate({ name: 'settings', section: 'computer-control' })}>
                Open Settings
              </Button>
            )}
          </div>
        )}
      </Sec>
    </>
  );
}

const BY: Readonly<Record<Exclude<ComputerGrant['by'], 'owner'>, string>> = { rule: 'by your rule', bypass: 'bypass mode', phone: 'from your phone' };

function Yes({ warn }: { warn?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-5 items-center justify-center rounded-full',
        warn ? 'bg-warning-soft text-warning-text' : 'bg-success-soft text-success-text shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-success)_30%,transparent)]',
      )}
    >
      <Check size={12} strokeWidth={2.8} />
    </span>
  );
}

/** "esc esc": the double-Esc stop, as two small key caps. */
export function StopKeys({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('inline-flex h-5 items-center rounded-[6px] bg-[rgb(0_0_0/0.16)] px-1.5 text-[11px] font-semibold light:bg-[rgb(255_255_255/0.22)]', className)}>
      {STOP_KEYS}
    </span>
  );
}

/** The banner under the toolbar while the session is using the computer (plan §6.2). */
export function ComputerBanner({ conversationId, computer }: { conversationId: string; computer?: ComputerSessionState }) {
  const escStops = useEscStops();
  const stopping = useComputerStore((s) => !!s.busy.stop);
  const phase = computer?.phase;
  if (!computer || (phase !== 'viewing' && phase !== 'controlling' && phase !== 'paused')) return null;
  const action = computer.action ? computer.action[0]!.toLowerCase() + computer.action.slice(1) : undefined;
  return (
    <div
      role="status"
      data-testid="computer-banner"
      data-phase={phase}
      className={cn(
        'flex h-10 shrink-0 items-center gap-2.5 border-b pr-3 pl-4',
        phase === 'paused'
          ? 'border-warning-border bg-warning-soft'
          : 'border-[color-mix(in_srgb,var(--mux-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--mux-primary)_12%,var(--mux-bg))]',
      )}
    >
      <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', phase === 'paused' ? 'bg-warning' : 'mux-live-pulse bg-primary')} />
      <span className="truncate text-[12.5px] font-semibold text-text">{bannerHeadline(phase, computer.grants)}</span>
      {action && <span className="min-w-0 truncate text-[12px] text-text-2">· {action}</span>}
      <span className="flex-1" />
      <button
        type="button"
        data-testid="computer-banner-stop"
        disabled={stopping}
        onClick={() => void useComputerStore.getState().stop(conversationId)}
        className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-control bg-error px-2.5 text-[12px] font-semibold text-on-primary transition-[filter] duration-150 hover:brightness-110 disabled:opacity-60 light:text-white"
      >
        <Square size={8} fill="currentColor" strokeWidth={0} aria-hidden />
        Stop
        {escStops && <StopKeys className="h-4 text-[10px]" />}
      </button>
    </div>
  );
}
