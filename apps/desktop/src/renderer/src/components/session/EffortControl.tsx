// Reasoning effort segmented control (ARCHITECTURE §2 EffortLevel; DESIGN §4 SegmentedControl look): Default · Low · Medium · High ·
// Extra high · Max. Levels the model does not accept stay visible but disabled, with a tooltip saying so. Used by the session header's
// Model & effort picker and the New session popover.

import type { KeyboardEvent } from 'react';
import type { EffortLevel } from '@shared/models';
import { EFFORT_LEVELS, effortDescription, effortLabel } from '@shared/effort';
import { cn } from '../../lib/cn';
import { Tooltip } from '../ui/Tooltip';

export interface EffortControlProps {
  /** The selected level; null = the model's default ("Default" is selected). */
  value: EffortLevel | null;
  /** Levels the model accepts ([] = no effort setting: every level is disabled, Default stays). */
  supported: readonly EffortLevel[];
  onChange(level: EffortLevel | null): void;
  /** Display name for the disabled tooltip ("Haiku"). */
  modelName?: string;
  /** Default's tooltip, e.g. "The model's default (High)". */
  defaultHint?: string;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
}

const segment = cn(
  'min-w-0 flex-auto truncate rounded-chip px-1.5 h-6 text-[11px] font-medium whitespace-nowrap transition-colors duration-150 outline-none',
  'text-text-3 hover:text-text-2 focus-visible:outline-2 focus-visible:outline-offset-1',
  'aria-checked:bg-surface-3 aria-checked:font-semibold aria-checked:text-text aria-checked:shadow-[inset_0_0_0_1px_var(--mux-border)]',
  'light:aria-checked:bg-surface light:aria-checked:shadow-[0_1px_2px_rgb(20_20_18/0.08),inset_0_0_0_1px_var(--mux-border)]',
  'aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:text-text-3',
);

export function EffortControl({ value, supported, onChange, modelName, defaultHint, disabled, className, ...aria }: EffortControlProps) {
  const options: { level: EffortLevel | null; label: string; enabled: boolean; hint: string }[] = [
    { level: null, label: 'Default', enabled: true, hint: defaultHint ?? "Use the model's default effort" },
    ...EFFORT_LEVELS.map((level) => {
      const enabled = supported.includes(level);
      return {
        level, label: effortLabel(level), enabled,
        hint: enabled ? effortDescription(level) : `${effortLabel(level)} isn't available for ${modelName ?? 'this model'}`,
      };
    }),
  ];
  const selectable = options.filter((o) => o.enabled);
  // One tab stop: the checked segment (Default when the value is not one of the options).
  const tabStop = options.some((o) => o.level === value) ? value : null;

  // Arrow keys move between the levels the model accepts (radio group pattern).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const at = Math.max(0, selectable.findIndex((o) => o.level === value));
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? selectable.length - 1
      : (at + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + selectable.length) % selectable.length;
    const o = selectable[next];
    if (!o) return;
    onChange(o.level);
    e.currentTarget.querySelector<HTMLElement>(`[data-effort="${o.level ?? 'default'}"]`)?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={aria['aria-label'] ?? 'Effort'}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      data-testid="effort-control"
      className={cn('flex w-full min-w-0 items-center gap-0.5 rounded-control border border-border bg-inset p-0.5', disabled && 'opacity-50', className)}
    >
      {options.map((o) => {
        const checked = o.level === value;
        const off = disabled || !o.enabled;
        return (
          <Tooltip key={o.level ?? 'default'} content={o.hint} side="bottom">
            <button
              type="button"
              role="radio"
              aria-checked={checked}
              aria-disabled={off || undefined}
              tabIndex={o.level === tabStop ? 0 : -1}
              data-effort={o.level ?? 'default'}
              onClick={() => {
                if (!off && !checked) onChange(o.level);
              }}
              className={segment}
            >
              {o.label}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
