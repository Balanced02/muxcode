// The overlay a display shows while Claude has the Mac (plan §6.1, Direction B "Unmistakable", samples b-hud*): a border around the whole
// screen, a small tab under the menu bar, a light outline and tag on every window Claude may see or use, the held target while it waits
// for the owner, and on one display the Stop pill. Everything is click-through except the pill (main toggles `setIgnoreMouseEvents` from
// `pointer`), and the windows never take focus, so the pill is for the pointer; the keyboard's stop is Esc twice.
//
// The owner, after seeing it live (2026-09-27): "so much smaller … the border around already gives me a notice". So the border stays
// the signal, and the rest is quiet: the pill is ✱ and Stop in the corner of the work area (it grows to the left on hover to say what
// Claude is doing, its bottom-right corner fixed), and the tab is one small line.
//
// Four looks: controlling (clay, solid), paused (amber: an action waits while the owner uses the Mac, its target a small ring of at most
// 24 px with a one-line label, never in the way of a click), viewing (a dashed clay border and a neutral tab: Claude can only see, so
// nothing says "controlling"), and reconnecting (amber, while main restarts the helper).

import { Asterisk, Clock, Eye, Keyboard, MousePointerClick, Pause, RotateCw, Square } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { STOP_PILL, type ComputerLevel } from '@shared/computer';
import { STOP_KEYS, appList } from '../lib/computer';
import { cn } from '../lib/cn';
import { localRect, onDisplay, type OverlayView } from './overlayModel';

export interface OverlayPageProps {
  view: OverlayView;
  onStop(): void;
  onPointer(overBar: boolean): void;
  /** dev:web only (`?hover=1`): draw the pill as it is with the pointer on it. */
  hover?: boolean;
}

/** The border and tab colour. */
function frameColor(phase: OverlayView['model']['phase']): string {
  return phase === 'paused' || phase === 'reconnecting' ? 'var(--mux-warning)' : 'var(--mux-primary)';
}

/** The same colour as text or an icon on `elevated` (the -text tokens keep their contrast in light). */
function frameText(phase: OverlayView['model']['phase']): string {
  return phase === 'paused' || phase === 'reconnecting' ? 'var(--mux-warning-text)' : 'var(--mux-primary-text)';
}

export function OverlayPage({ view, onStop, onPointer, hover }: OverlayPageProps) {
  const { model, display } = view;
  if (model.phase === 'off') return <div data-testid="overlay-root" data-phase="off" />;
  const viewing = model.phase === 'viewing';
  const fc = frameColor(model.phase);
  const tabTop = Math.max(0, display.workArea.y - display.bounds.y);
  const windows = model.windows.filter((w) => onDisplay(w.frame, display));
  const held = model.held && onDisplay({ x: model.held.at.x - HELD_RING / 2, y: model.held.at.y - HELD_RING / 2, w: HELD_RING, h: HELD_RING }, display)
    ? model.held : undefined;
  const bar = model.barDisplayId === display.id ? localRect(model.stopBar, display) : undefined;

  return (
    <div
      data-testid="overlay-root"
      data-phase={model.phase}
      className="pointer-events-none fixed inset-0 overflow-hidden font-sans select-none"
      style={{ '--bfc': fc, '--bft': frameText(model.phase) } as CSSProperties}
    >
      {windows.map((w, i) => (
        <WindowOutline key={`${w.app}-${i}`} frame={localRect(w.frame, display)} level={w.level} app={w.app} viewing={viewing} color={fc} />
      ))}
      {held && <HeldMarker at={{ x: held.at.x - display.bounds.x, y: held.at.y - display.bounds.y }} label={held.label} width={display.bounds.w} />}

      {/* The border is the signal (the owner: it "already gives me a notice"): unchanged by the compact overlay. */}
      <div
        data-testid="overlay-border"
        aria-hidden
        className="absolute inset-0"
        style={viewing
          ? { border: '3px dashed var(--bfc)' }
          : { border: '6px solid var(--bfc)', boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.25), inset 0 0 38px color-mix(in srgb, var(--bfc) 45%, transparent)' }}
      />
      <Tab top={tabTop} view={view} />
      {bar && <StopPill rect={bar} view={view} onStop={onStop} onPointer={onPointer} hover={hover} />}
    </div>
  );
}

/**
 * The tab under the menu bar: one small line, quiet — the border already says it. Viewing names what Claude can see (the app list
 * truncates, "screenshots only" never does); the other phases say what is happening in their own words. How to stop is the pill's job.
 */
function Tab({ top, view }: { top: number; view: OverlayView }) {
  const { model } = view;
  const viewing = model.phase === 'viewing';
  const Icon = viewing ? Eye : model.phase === 'paused' ? Pause : model.phase === 'reconnecting' ? RotateCw : Asterisk;
  return (
    <div
      data-testid="overlay-tab"
      className={cn(
        'absolute left-1/2 flex h-[22px] max-w-[min(520px,calc(100vw-48px))] -translate-x-1/2 items-center gap-1.5 rounded-b-[8px] px-2.5 text-[11px] font-semibold whitespace-nowrap',
        viewing ? 'text-text-2' : 'text-text',
      )}
      style={{
        top,
        background: viewing ? 'color-mix(in srgb, var(--mux-elevated) 92%, transparent)' : 'color-mix(in srgb, var(--bfc) 14%, var(--mux-elevated))',
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, var(--bfc) ${viewing ? 45 : 70}%, transparent)`,
      }}
    >
      <Icon size={12} strokeWidth={2.4} aria-hidden className="shrink-0" style={{ color: 'var(--bft)' }} />
      {viewing ? (
        <span className="flex min-w-0">
          <span className="shrink-0">Claude can see&nbsp;</span>
          <span className="min-w-0 truncate" data-testid="overlay-tab-apps">{appList(model.scope.see.map((a) => a.name))}</span>
          <span className="shrink-0">&nbsp;— screenshots only</span>
        </span>
      ) : (
        <span className="truncate">
          {model.phase === 'paused' ? 'Paused — you’re using the Mac' : model.phase === 'reconnecting' ? 'Reconnecting to the helper…' : 'Claude is controlling your Mac'}
        </span>
      )}
    </div>
  );
}

const TAG: Record<ComputerLevel, { text: string; icon: typeof Eye }> = {
  see: { text: 'Claude can see this', icon: Eye },
  click: { text: 'Claude can click here', icon: MousePointerClick },
  type: { text: 'Claude can type here', icon: Keyboard },
};

/** A light outline 3 px outside each window Claude may use, and a small tag above its top-left corner. */
function WindowOutline({ frame, level, app, viewing, color }: {
  frame: { x: number; y: number; w: number; h: number }; level: ComputerLevel; app: string; viewing: boolean; color: string;
}) {
  const see = level === 'see';
  const { text, icon: Icon } = TAG[level];
  // The tag sits above the window's top-left corner, or just inside it when the window touches the top of the display.
  const tagTop = frame.y - 26 >= 0 ? frame.y - 26 : frame.y + 6;
  return (
    <>
      <div
        data-testid="overlay-outline"
        data-level={level}
        data-app={app}
        aria-hidden
        className="absolute rounded-[12px]"
        style={{
          left: frame.x - 3, top: frame.y - 3, width: frame.w + 6, height: frame.h + 6,
          border: see
            ? `1.5px dashed color-mix(in srgb, ${color} ${viewing ? 80 : 55}%, transparent)`
            : `2px solid color-mix(in srgb, ${color} 85%, transparent)`,
        }}
      />
      <span
        data-testid="overlay-outline-tag"
        className={cn(
          'absolute inline-flex h-5 items-center gap-1 rounded-[6px] px-1.5 text-[10.5px] font-semibold whitespace-nowrap',
          see ? 'text-text-2' : 'text-on-primary',
        )}
        style={{
          left: frame.x, top: tagTop,
          ...(see
            ? {
                background: 'color-mix(in srgb, var(--mux-elevated) 90%, transparent)',
                boxShadow: `inset 0 0 0 1px ${viewing ? 'color-mix(in srgb, var(--mux-primary) 45%, transparent)' : 'var(--mux-border)'}`,
              }
            : { background: `color-mix(in srgb, ${color} 88%, transparent)` }),
        }}
      >
        <Icon size={11} strokeWidth={2.2} aria-hidden />
        {see && viewing ? `${text} · screenshots only` : text}
      </span>
    </>
  );
}

/** The held target's ring: 20 px across (the owner's limit for anything drawn at the target is 24). */
export const HELD_RING = 20;
/** The held label's height and widest extent: one small line beside the ring, never over it. */
export const HELD_LABEL = { h: 20, maxW: 240, gap: 6 } as const;

/**
 * Where a held action will land, while it waits for the owner (paused): a 20 px dashed amber ring with a dot at the exact point, and a
 * one-line label beside it ("Held: click “Continue”"), to the right — or to the left near the display's right edge — so nothing covers
 * the point itself. All of it is click-through (the page is `pointer-events-none`; nothing here opts back in): the owner is using the
 * Mac, so the marker must never catch a click.
 */
function HeldMarker({ at, label, width }: { at: { x: number; y: number }; label: string; width: number }) {
  const left = at.x + HELD_RING / 2 + HELD_LABEL.gap + HELD_LABEL.maxW > width;
  return (
    <div data-testid="overlay-held" aria-hidden className="pointer-events-none">
      <div
        data-testid="overlay-held-ring"
        className="absolute flex items-center justify-center rounded-full border-2 border-dashed border-warning bg-[color-mix(in_srgb,var(--mux-warning)_14%,transparent)]"
        style={{ left: at.x - HELD_RING / 2, top: at.y - HELD_RING / 2, width: HELD_RING, height: HELD_RING }}
      >
        <span className="size-1 rounded-full bg-warning" />
      </div>
      <span
        data-testid="overlay-held-label"
        className="absolute inline-flex items-center gap-1 truncate rounded-[6px] bg-elevated px-1.5 text-[11px] leading-none font-semibold whitespace-nowrap text-text shadow-[inset_0_0_0_1px_var(--mux-warning-border)]"
        style={{
          top: at.y - HELD_LABEL.h / 2, height: HELD_LABEL.h, maxWidth: HELD_LABEL.maxW,
          ...(left ? { right: width - (at.x - HELD_RING / 2 - HELD_LABEL.gap) } : { left: at.x + HELD_RING / 2 + HELD_LABEL.gap }),
        }}
      >
        <Clock size={11} aria-hidden className="shrink-0 text-warning" />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    </div>
  );
}

/** What the pill says with the pointer on it: what Claude is doing now, in words that never overstate a look. */
export function pillWhat(model: OverlayView['model']): string {
  switch (model.phase) {
    case 'viewing': {
      const see = model.scope.see.map((a) => a.name);
      return see.length ? `Viewing ${appList(see)}` : 'Taking screenshots';
    }
    case 'paused': return `Paused: you’re using ${model.pausedFront ?? 'the Mac'}`;
    case 'reconnecting': return 'Reconnecting to the helper…';
    default: return model.action ?? 'Claude is controlling your Mac';
  }
}

/**
 * The Stop pill: the one thing on the overlay that takes a click, and all of it is Stop. `rect` (main's, `stopPillRect`) bounds the
 * collapsed pill — ✱ and the red Stop, no wider than its content — which sits in the rect's bottom-right corner. With the pointer on it,
 * it opens up and to the LEFT only into a small card (at most STOP_PILL.maxW × STOP_PILL.maxH): what Claude is doing now over the
 * session's title, the Stop exactly where it was. Its bottom-right corner never moves, so it is still under the pointer. The page reports
 * the pointer entering and leaving it, and main makes only this window take clicks while it is over it — the rest of every display
 * passes clicks through.
 */
function StopPill({ rect, view, onStop, onPointer, hover }: {
  rect: { x: number; y: number; w: number; h: number }; view: OverlayView; onStop(): void; onPointer(overBar: boolean): void; hover?: boolean;
}) {
  const { model } = view;
  const [pointerOn, setPointerOn] = useState(false);
  const open = pointerOn || hover === true;
  // Paused, the pill's mark is a pause sign: Claude is waiting for the owner, not acting.
  const Mark = model.phase === 'paused' ? Pause : Asterisk;
  const mark = <Mark size={15} strokeWidth={2.6} aria-hidden data-testid="overlay-stop-mark" data-mark={Mark === Pause ? 'pause' : 'asterisk'} className="shrink-0" style={{ color: 'var(--bft)' }} />;
  return (
    <div data-testid="overlay-stop-bar" className="absolute" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
      <button
        type="button"
        data-testid="overlay-stop"
        data-open={open ? 'true' : 'false'}
        aria-label={model.esc ? 'Stop Claude (Esc twice)' : 'Stop Claude'}
        onClick={onStop}
        onMouseEnter={() => {
          setPointerOn(true);
          onPointer(true);
        }}
        onMouseLeave={() => {
          setPointerOn(false);
          onPointer(false);
        }}
        className={cn(
          'group pointer-events-auto absolute right-0 bottom-0 w-max cursor-pointer p-[3px] text-left shadow-popover',
          open ? 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 rounded-[16px]' : 'flex items-center gap-2 rounded-full pl-2.5',
        )}
        style={{
          ...(open ? {} : { height: rect.h }),
          maxWidth: open ? STOP_PILL.maxW : rect.w,
          maxHeight: STOP_PILL.maxH,
          background: 'color-mix(in srgb, var(--mux-elevated) 94%, transparent)',
          backdropFilter: 'blur(20px) saturate(1.4)',
          border: '1px solid color-mix(in srgb, var(--bfc) 55%, var(--mux-border-strong))',
        }}
      >
        {open ? (
          <>
            <span data-testid="overlay-stop-what" className="col-span-2 flex min-w-0 items-center gap-2 pt-[5px] pr-1.5 pb-0.5 pl-[7px]">
              {mark}
              <span className="min-w-0 truncate text-[12px] leading-4 font-semibold text-text">{pillWhat(model)}</span>
            </span>
            <span data-testid="overlay-stop-session" className="min-w-0 truncate pb-[5px] pl-[30px] text-[11px] leading-4 text-text-3">
              {model.sessionTitle}
            </span>
          </>
        ) : mark}
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-error px-2.5 text-[12px] font-bold text-on-primary transition-[filter] duration-150 group-hover:brightness-110 light:text-white">
          <Square size={7} fill="currentColor" strokeWidth={0} aria-hidden />
          Stop
          {model.esc && (
            <span aria-hidden className="-mr-1 inline-flex h-4 items-center rounded-full bg-[rgb(0_0_0/0.16)] px-1.5 text-[10px] font-semibold light:bg-[rgb(255_255_255/0.22)]">
              {STOP_KEYS}
            </span>
          )}
        </span>
      </button>
    </div>
  );
}
