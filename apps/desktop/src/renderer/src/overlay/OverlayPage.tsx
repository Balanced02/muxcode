// The overlay a display shows while Claude has the Mac (plan §6.1, Direction B "Unmistakable", samples b-hud*): a border around the whole
// screen, a tab under the menu bar, an outline and a tag on every window Claude may see or use, the held target while it waits for the
// owner, and on one display the Stop bar. Everything is click-through except the bar (main toggles `setIgnoreMouseEvents` from
// `pointer`), and the windows never take focus, so the bar's button is for the pointer; the keyboard's stop is Esc twice.
//
// Four looks: controlling (clay, solid), paused (amber), viewing (a dashed clay border and a neutral tab: Claude can only see, so nothing
// says "controlling"), and reconnecting (amber, while main restarts the helper).

import { Asterisk, Clock, Eye, Keyboard, MousePointerClick, Pause, RotateCw, Square } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import type { ComputerLevel } from '@shared/computer';
import { appList } from '../lib/computer';
import { cn } from '../lib/cn';
import { AppTile } from '../components/computer/AppTile';
import { localRect, onDisplay, type AppChip, type OverlayView } from './overlayModel';

export interface OverlayPageProps {
  view: OverlayView;
  onStop(): void;
  onPointer(overBar: boolean): void;
}

/** The border and tab colour. */
function frameColor(phase: OverlayView['model']['phase']): string {
  return phase === 'paused' || phase === 'reconnecting' ? 'var(--mux-warning)' : 'var(--mux-primary)';
}

export function OverlayPage({ view, onStop, onPointer }: OverlayPageProps) {
  const { model, display } = view;
  if (model.phase === 'off') return <div data-testid="overlay-root" data-phase="off" />;
  const viewing = model.phase === 'viewing';
  const fc = frameColor(model.phase);
  const tabTop = Math.max(0, display.workArea.y - display.bounds.y);
  const windows = model.windows.filter((w) => onDisplay(w.frame, display));
  const held = model.held && onDisplay({ x: model.held.at.x - 22, y: model.held.at.y - 22, w: 44, h: 44 }, display) ? model.held : undefined;
  const bar = model.barDisplayId === display.id ? localRect(model.stopBar, display) : undefined;

  return (
    <div
      data-testid="overlay-root"
      data-phase={model.phase}
      className="pointer-events-none fixed inset-0 overflow-hidden font-sans select-none"
      style={{ '--bfc': fc } as CSSProperties}
    >
      {windows.map((w, i) => (
        <WindowOutline key={`${w.app}-${i}`} frame={localRect(w.frame, display)} level={w.level} app={w.app} viewing={viewing} color={fc} />
      ))}
      {held && <HeldRing at={{ x: held.at.x - display.bounds.x, y: held.at.y - display.bounds.y }} label={held.label} />}

      <div
        data-testid="overlay-border"
        aria-hidden
        className="absolute inset-0"
        style={viewing
          ? { border: '3px dashed var(--bfc)' }
          : { border: '6px solid var(--bfc)', boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.25), inset 0 0 38px color-mix(in srgb, var(--bfc) 45%, transparent)' }}
      />
      <Tab top={tabTop} view={view} />
      {bar && <StopBar rect={bar} view={view} onStop={onStop} onPointer={onPointer} />}
    </div>
  );
}

function Tab({ top, view }: { top: number; view: OverlayView }) {
  const { model } = view;
  const seeNames = model.scope.see.map((a) => a.name);
  const stopHint = model.esc ? 'esc twice stops' : 'stop with the button';
  if (model.phase === 'viewing') {
    return (
      <div
        data-testid="overlay-tab"
        className="absolute left-1/2 flex h-[30px] -translate-x-1/2 items-center gap-[9px] rounded-b-[12px] bg-elevated pr-3.5 pl-3 text-[11.5px] font-bold tracking-[0.08em] whitespace-nowrap text-text uppercase shadow-[inset_0_0_0_1.5px_var(--mux-primary)]"
        style={{ top }}
      >
        <Eye size={14} strokeWidth={2.4} aria-hidden className="text-primary light:text-primary-text" />
        Claude can see {appList(seeNames)} — screenshots only
        <TabKey className="bg-surface-3 text-text-2">{stopHint}</TabKey>
      </div>
    );
  }
  const icon = model.phase === 'paused' ? <Pause size={13} strokeWidth={2.6} aria-hidden />
    : model.phase === 'reconnecting' ? <RotateCw size={13} strokeWidth={2.6} aria-hidden />
    : <Asterisk size={14} strokeWidth={2.6} aria-hidden />;
  const text = model.phase === 'paused' ? 'Paused — you’re using your Mac'
    : model.phase === 'reconnecting' ? 'Reconnecting to the helper…'
    : 'Claude is controlling your Mac';
  return (
    <div
      data-testid="overlay-tab"
      className="absolute left-1/2 flex h-[30px] -translate-x-1/2 items-center gap-[9px] rounded-b-[12px] pr-3.5 pl-3 text-[11.5px] font-bold tracking-[0.08em] whitespace-nowrap text-on-primary uppercase"
      style={{ top, background: 'var(--bfc)' }}
    >
      {icon}
      {text}
      <TabKey className="bg-[rgb(0_0_0/0.14)]">{stopHint}</TabKey>
    </div>
  );
}

function TabKey({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-[18px] items-center rounded-[5px] px-1.5 text-[10px] font-semibold tracking-normal normal-case', className)}>
      {children}
    </span>
  );
}

const TAG: Record<ComputerLevel, { text: string; icon: typeof Eye }> = {
  see: { text: 'Claude can see this', icon: Eye },
  click: { text: 'Claude can click here', icon: MousePointerClick },
  type: { text: 'Claude can type here', icon: Keyboard },
};

function WindowOutline({ frame, level, app, viewing, color }: {
  frame: { x: number; y: number; w: number; h: number }; level: ComputerLevel; app: string; viewing: boolean; color: string;
}) {
  const see = level === 'see';
  const { text, icon: Icon } = TAG[level];
  // The tag sits above the window's top-left corner, or just inside it when the window touches the top of the display.
  const tagTop = frame.y - 32 >= 0 ? frame.y - 32 : frame.y + 6;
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
          border: see ? `2px dashed color-mix(in srgb, ${color} ${viewing ? 100 : 70}%, transparent)` : `2.5px solid ${color}`,
        }}
      />
      <span
        className={cn(
          'absolute inline-flex h-6 items-center gap-1.5 rounded-[7px] px-[9px] text-[11.5px] font-[650] whitespace-nowrap',
          see ? 'bg-elevated text-text' : 'text-on-primary',
        )}
        style={{
          left: frame.x, top: tagTop,
          ...(see
            ? { boxShadow: `inset 0 0 0 1px ${viewing ? 'color-mix(in srgb, var(--mux-primary) 55%, transparent)' : 'var(--mux-border-strong)'}` }
            : { background: color }),
        }}
      >
        <Icon size={13} strokeWidth={2.2} aria-hidden />
        {see && viewing ? `${text} · screenshots only` : text}
      </span>
    </>
  );
}

function HeldRing({ at, label }: { at: { x: number; y: number }; label: string }) {
  return (
    <div data-testid="overlay-held" aria-hidden>
      <div className="absolute size-11 rounded-full border-2 border-dashed border-warning" style={{ left: at.x - 22, top: at.y - 22 }} />
      <span
        className="absolute inline-flex h-6 -translate-x-1/2 items-center gap-1.5 rounded-[7px] bg-elevated px-[9px] text-[11.5px] font-[650] whitespace-nowrap text-text shadow-[inset_0_0_0_1px_var(--mux-warning-border)]"
        style={{ left: at.x, top: at.y + 34 }}
      >
        <Clock size={13} aria-hidden className="text-warning" />
        {label}
      </span>
    </div>
  );
}

function StopBar({ rect, view, onStop, onPointer }: {
  rect: { x: number; y: number; w: number; h: number }; view: OverlayView; onStop(): void; onPointer(overBar: boolean): void;
}) {
  const { model } = view;
  const see = model.scope.see.map((a) => a.name);
  let tile: ReactNode;
  let big: string;
  let sub: string;
  switch (model.phase) {
    case 'viewing':
      tile = (
        <span className="inline-flex size-[46px] shrink-0 items-center justify-center rounded-[13px] bg-surface-3 text-text shadow-[inset_0_0_0_1px_var(--mux-border-strong)]">
          <Eye size={22} strokeWidth={2} aria-hidden />
        </span>
      );
      big = `Claude can see ${appList(see)}`;
      sub = `Taking screenshots · it can’t click or type · ${model.sessionTitle}`;
      break;
    case 'paused':
    case 'reconnecting':
      tile = (
        <span className="inline-flex size-[46px] shrink-0 items-center justify-center rounded-[13px] bg-warning-soft text-warning shadow-[inset_0_0_0_1px_var(--mux-warning-border)]">
          {model.phase === 'paused' ? <Pause size={22} strokeWidth={2.4} aria-hidden /> : <RotateCw size={22} strokeWidth={2.4} aria-hidden />}
        </span>
      );
      big = model.phase === 'paused' ? `Paused: you’re using ${model.pausedFront ?? 'your Mac'}` : 'Reconnecting to the helper…';
      sub = model.phase === 'paused'
        ? 'Claude waits until you’ve stopped for 2 seconds, then carries on.'
        : `Nothing Claude asked for runs until it’s back · ${model.sessionTitle}`;
      break;
    default:
      tile = (
        <span className="inline-flex size-[46px] shrink-0 items-center justify-center rounded-[13px] bg-primary-soft text-primary shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_45%,transparent),0_0_0_4px_color-mix(in_srgb,var(--mux-primary)_18%,transparent)] light:text-primary-text">
          <Asterisk size={26} strokeWidth={2.4} aria-hidden />
        </span>
      );
      big = 'Claude is controlling your Mac';
      sub = [model.action, model.sessionTitle].filter(Boolean).join(' · ');
  }
  const rows: { label: string; apps: AppChip[] }[] = [
    ...(model.scope.type.length ? [{ label: 'TYPE', apps: model.scope.type }] : []),
    { label: 'CLICK', apps: model.scope.click },
    { label: 'VIEW', apps: model.scope.see },
  ];
  return (
    <div
      data-testid="overlay-stop-bar"
      className="pointer-events-auto absolute flex items-center gap-4 rounded-[18px] pr-3.5 pl-[18px] shadow-modal"
      style={{
        left: rect.x, top: rect.y, width: rect.w, height: rect.h,
        background: 'color-mix(in srgb, var(--mux-elevated) 95%, transparent)',
        backdropFilter: 'blur(26px) saturate(1.4)',
        border: '1px solid color-mix(in srgb, var(--bfc) 60%, var(--mux-border-strong))',
      }}
      onMouseEnter={() => onPointer(true)}
      onMouseLeave={() => onPointer(false)}
    >
      {tile}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="truncate text-[15.5px] font-[650] tracking-[-0.005em] text-text">{big}</div>
        <div className="mt-[3px] line-clamp-2 text-[12.5px] leading-[1.35] text-text-2">{sub}</div>
      </div>
      <div className="flex h-[52px] shrink-0 flex-col justify-center gap-[5px] border-x border-border px-4">
        {rows.map((r) => (
          <span key={r.label} className="grid grid-cols-[44px_auto] items-center gap-2 text-[12px] whitespace-nowrap text-text">
            <b className="text-[9.5px] font-bold tracking-[0.07em] text-text-3">{r.label}</b>
            <ScopeApps apps={r.apps} />
          </span>
        ))}
      </div>
      <button
        type="button"
        data-testid="overlay-stop"
        aria-label={model.esc ? 'Stop Claude (Esc twice)' : 'Stop Claude'}
        onClick={onStop}
        className="inline-flex h-14 min-w-[150px] shrink-0 items-center justify-center gap-2.5 rounded-[13px] bg-error px-[18px] text-[17px] font-bold text-on-primary light:text-white"
      >
        <Square size={12} fill="currentColor" strokeWidth={0} aria-hidden />
        Stop
        {model.esc && (
          <span aria-hidden className="inline-flex h-5 items-center rounded-[6px] bg-[rgb(0_0_0/0.16)] px-1.5 text-[11px] font-semibold light:bg-[rgb(255_255_255/0.22)]">
            esc esc
          </span>
        )}
      </button>
    </div>
  );
}

function ScopeApps({ apps }: { apps: AppChip[] }) {
  if (apps.length === 0) return <span className="text-text-3">nothing</span>;
  const shown = apps.slice(0, 3);
  return (
    <span className="flex items-center gap-1.5">
      {shown.map((a, i) => (
        <span key={a.bundleId} className="inline-flex items-center gap-1.5">
          {i > 0 && <span aria-hidden className="text-text-4">·</span>}
          <AppTile name={a.name} icon={a.icon} size={16} />
          {a.name}
        </span>
      ))}
      {apps.length > shown.length && <span className="text-text-3">+{apps.length - shown.length}</span>}
    </span>
  );
}
