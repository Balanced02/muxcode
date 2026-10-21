// Reasoning effort dragger (ARCHITECTURE §2 EffortLevel, §5.8; DESIGN §4 colour tokens, §6.1): one slider over the seven choices in order
// — Default · Low · Medium · High · Extra high · Max · Ultracode — rather than seven pills, which crowded the 340 px popover and had to be
// abbreviated to fit. Effort is a scale, so it gets a scale: a thumb you drag (pointer capture, so a drag that leaves the popover keeps
// tracking), a track you can click anywhere on, and arrow keys. Only the two ends are labelled under the track; the current choice is
// named in full in the header row.
//
// Ultracode is the top stop rather than a switch beside the control — in MuxCode it is xhigh effort plus workflow orchestration (§5.8:
// main turns it on together with xhigh, since from CLI 2.1.284 the CLI no longer moves the level itself, TF 5.10), so it
// belongs at the top of the same scale — but it stays a UI-side value: a pick is stored as effort + ultracode (@shared/effort
// effortChoiceState) and only a real level is ever sent to the CLI. It also reads as more than a level: while it is the current choice the
// filled track, the thumb and the value label carry the `sheen` gradient (globals.css), the way Claude Code's own CLI shimmers the word.
// Choices the model does not accept stay visible as dimmed ticks the thumb skips, each naming its reason on hover.
//
// Used by the session header's Model & effort picker and the New session popover. A Grok session's control has no Ultracode stop
// (`ultracode={false}`): ultracode is Claude Code's own workflow orchestration (ARCHITECTURE §2e), so its scale ends at the last level.

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { EffortLevel } from '@shared/models';
import { EFFORT_LEVELS, ULTRACODE_CHOICE, effortChoiceDescription, effortChoiceLabel, isUltracodeChoice, type EffortChoice } from '@shared/effort';
import { cn } from '../../lib/cn';
import { Tooltip } from '../ui/Tooltip';
import { edgeStop, stepStop, stopAtPoint, stopFraction } from './effortTrack';

export interface EffortControlProps {
  /** The selected choice; null = the model's default ("Default" is the first stop). */
  value: EffortChoice;
  /** Levels the model accepts ([] = no effort setting: every stop but Default is dimmed). Ultracode needs 'xhigh' among them. */
  supported: readonly EffortLevel[];
  onChange(choice: EffortChoice): void;
  /** Display name for the dimmed stops' tooltips ("Haiku"). */
  modelName?: string;
  /** Default's tooltip, e.g. "The model's default (High)". */
  defaultHint?: string;
  disabled?: boolean;
  /** Left of the header row, opposite the current choice's name; the default is the section label "Effort". */
  heading?: ReactNode;
  /** The Ultracode stop at the top of the scale. Default true; false on a provider without it (a Grok session, PROVIDER_CAPS). */
  ultracode?: boolean;
  'aria-label'?: string;
  className?: string;
}

/** Thumb diameter; the stops are inset by half of it at each end, so the first and last thumb positions sit inside the track. */
const THUMB = 14;
const INSET = THUMB / 2;

/** `left`/`width` for a fraction of the track: the stops span the track minus one thumb width, offset by the thumb's radius. */
const along = (fraction: number) => `calc(${INSET}px + ${fraction.toFixed(4)} * (100% - ${THUMB}px))`;

export function EffortControl({ value, supported, onChange, modelName, defaultHint, disabled, heading, ultracode = true, className, ...aria }: EffortControlProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const [dragging, setDragging] = useState(false);

  const stop = (choice: EffortChoice, enabled: boolean, hint: string) => ({ choice, enabled, hint, name: effortChoiceLabel(choice) });
  // Ultracode runs at xhigh, so an xhigh-incapable model cannot carry it (@shared/effort supportsUltracode) — the same reason the
  // Ultracode switch used to give.
  const ultraOk = supported.includes('xhigh');
  const stops = [
    stop(null, true, defaultHint ?? effortChoiceDescription(null)),
    ...EFFORT_LEVELS.map((level) => {
      const ok = supported.includes(level);
      return stop(level, ok, ok ? effortChoiceDescription(level) : `${effortChoiceLabel(level)} isn't available for ${modelName ?? 'this model'}`);
    }),
    ...(ultracode ? [stop(ULTRACODE_CHOICE, ultraOk, ultraOk ? effortChoiceDescription(ULTRACODE_CHOICE) : 'Needs an xhigh-capable model')] : []),
  ];
  const enabled = stops.map((s) => s.enabled);
  // The value is already clamped to the model by its callers (@shared/effort effortChoiceOf); anything unknown parks on Default.
  const index = Math.max(0, stops.findIndex((s) => s.choice === value));
  const current = stops[index]!;
  const fraction = stopFraction(index, stops.length);
  const ultra = isUltracodeChoice(current.choice);
  /** Nothing the thumb can move to: the caller says so, or the model has no effort setting at all (Haiku). */
  const inert = !!disabled || supported.length === 0;
  // aria-valuenow counts the stops the thumb can actually reach, so a model with three levels announces "3 of 4", not "3 of 6".
  const reachable = stops.filter((s) => s.enabled);
  const valueNow = Math.max(0, reachable.findIndex((s) => s.choice === current.choice));

  const pick = (i: number) => {
    const next = stops[i];
    if (!disabled && next?.enabled && next.choice !== value) onChange(next.choice);
  };
  const pickAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (rect) pick(stopAtPoint(clientX, rect, enabled, INSET));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();   // no text selection, and the focus goes to the thumb rather than the track
    setDragging(true);
    // Capture on the track keeps the move/up events coming here once the pointer leaves the popover. Only a real pointer can be
    // captured: a synthetic event carries no active pointer id (and jsdom has no pointer capture at all).
    if (e.nativeEvent.isTrusted) e.currentTarget.setPointerCapture?.(e.pointerId);
    thumbRef.current?.focus({ preventScroll: true });
    pickAt(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging && !disabled) pickAt(e.clientX);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // Arrow keys move one stop the model accepts, Home/End to the ends of those. A slider does not wrap (the segmented control did).
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (disabled) return;
    const next = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? stepStop(index, -1, enabled)
      : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? stepStop(index, 1, enabled)
        : e.key === 'Home' ? edgeStop('first', enabled)
          : e.key === 'End' ? edgeStop('last', enabled) : -1;
    if (next < 0) return;
    e.preventDefault();
    pick(next);
  };

  return (
    <div data-testid="effort-control" className={cn('flex w-full min-w-0 flex-col gap-1.5', disabled && 'opacity-50', className)}>
      <div className="flex items-baseline justify-between gap-2">
        {heading ?? <span className="type-section">Effort</span>}
        <span
          data-testid="effort-value"
          className={cn('min-w-0 truncate text-[11.5px] font-semibold', ultra ? 'sheen-text' : 'text-text-2')}
        >
          {current.name}
        </span>
      </div>

      <div
        ref={trackRef}
        data-testid="effort-track"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={cn(
          'relative h-5 w-full min-w-0 touch-none select-none',
          !inert && 'cursor-pointer',
          // Nothing to drag on a model without an effort setting: the track reads as inert rather than as a slider parked on Default.
          !disabled && inert && 'opacity-60',
        )}
      >
        <span aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-inset shadow-[inset_0_0_0_1px_var(--mux-border)]" />
        <span
          aria-hidden
          data-testid="effort-fill"
          style={{ width: along(fraction) }}
          className={cn(
            'absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full',
            ultra ? 'sheen-fill' : 'bg-primary',
            !dragging && 'transition-[width] duration-150 ease-out',
          )}
        />
        {stops.map((s, i) => (
          <Tooltip
            key={s.choice ?? 'default'}
            side="bottom"
            content={
              <span className="flex flex-col gap-0.5">
                <span>{s.name}</span>
                <span className="font-normal text-text-3">{s.hint}</span>
              </span>
            }
          >
            <span
              data-effort={s.choice ?? 'default'}
              data-enabled={s.enabled ? 'true' : 'false'}
              style={{ left: along(stopFraction(i, stops.length)) }}
              className="absolute top-0 bottom-0 flex w-[14px] -translate-x-1/2 items-center justify-center"
            >
              <span
                aria-hidden
                className={cn(
                  'size-[3px] rounded-full',
                  !s.enabled ? 'bg-text-4 opacity-40'
                    : i <= index ? 'bg-[color-mix(in_srgb,var(--mux-on-primary)_45%,transparent)]'
                      : 'bg-border-strong',
                )}
              />
            </span>
          </Tooltip>
        ))}
        {/* The stops carry `data-effort`; the thumb carries `data-value` — where it currently stands. */}
        <span
          ref={thumbRef}
          role="slider"
          tabIndex={0}
          aria-label={aria['aria-label'] ?? 'Effort'}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, reachable.length - 1)}
          aria-valuenow={valueNow}
          aria-valuetext={current.name}
          aria-disabled={inert || undefined}
          data-testid="effort-thumb"
          data-value={current.choice ?? 'default'}
          onKeyDown={onKeyDown}
          style={{ left: along(fraction) }}
          className={cn(
            'absolute top-1/2 size-[14px] -translate-x-1/2 -translate-y-1/2 rounded-full',
            ultra ? 'sheen-fill' : 'bg-primary',
            // A 2 px halo in the popover's own fill separates the knob from the track it sits on, in both themes.
            'shadow-[0_0_0_2px_var(--mux-elevated),0_1px_3px_rgb(0_0_0/0.4)] light:shadow-[0_0_0_2px_var(--mux-elevated),0_1px_2px_rgb(20_20_18/0.22)]',
            !dragging && 'transition-[left] duration-150 ease-out',
          )}
        />
      </div>

      {/* Only the ends are named: seven labels under a 312 px track is the crowding the pills had. */}
      <div className="flex items-center justify-between text-[10.5px] leading-none text-text-4">
        <span>{effortChoiceLabel(null)}</span>
        {ultracode ? (
          <span className={cn(!ultraOk && 'opacity-50')}>{effortChoiceLabel(ULTRACODE_CHOICE)}</span>
        ) : (
          <span className={cn(!stops.at(-1)!.enabled && 'opacity-50')}>{stops.at(-1)!.name}</span>
        )}
      </div>
    </div>
  );
}
