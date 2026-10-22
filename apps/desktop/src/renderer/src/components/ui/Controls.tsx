// Switch, Checkbox, SegmentedControl, RadioCardGroup/RadioCard (Radix primitives, DESIGN §4 / §6.2 / §6.3).

import * as RadixCheckbox from '@radix-ui/react-checkbox';
import * as RadixRadio from '@radix-ui/react-radio-group';
import * as RadixSwitch from '@radix-ui/react-switch';
import * as RadixToggleGroup from '@radix-ui/react-toggle-group';
import { Check, Minus } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Tooltip } from './Tooltip';

// ---- Switch -------------------------------------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  'aria-label'?: string;
  /** A description elsewhere on the page (its element id), for a switch without its own `description`. */
  'aria-describedby'?: string;
  className?: string;
}

export function Switch({ checked, onCheckedChange, label, description, disabled, className, ...aria }: SwitchProps) {
  const id = useId();
  const control = (
    <RadixSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={aria['aria-label']}
      aria-describedby={aria['aria-describedby']}
      className={cn(
        'relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border transition-colors duration-150 disabled:opacity-50',
        checked ? 'border-primary bg-primary' : 'border-input-border bg-surface-3 light:bg-border-strong',
      )}
    >
      <RadixSwitch.Thumb
        className={cn(
          'block size-3 rounded-full shadow-sm transition-transform duration-150 ease-out',
          checked ? 'translate-x-[14px] bg-on-primary light:bg-white' : 'translate-x-[2px] bg-text-2 light:bg-white light:shadow-[0_1px_2px_rgb(20_20_18/0.25)]',
        )}
      />
    </RadixSwitch.Root>
  );
  if (!label) return <span className={className}>{control}</span>;
  return (
    <div className={cn('flex items-start gap-3', className)}>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-[13px] font-medium text-text">
          {label}
        </label>
        {description && <p className="mt-0.5 text-[12px] text-text-2">{description}</p>}
      </div>
      <span className="pt-0.5">{control}</span>
    </div>
  );
}

// ---- Checkbox -----------------------------------------------------------------------------------------------------

export interface CheckboxProps {
  checked: boolean | 'indeterminate';
  onCheckedChange(checked: boolean): void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
  /** `primary` (filled primary, New session popover) or `success` (tinted check, context checklist). */
  tone?: 'primary' | 'success';
}

export function Checkbox({ checked, onCheckedChange, label, description, disabled, className, tone = 'primary', ...aria }: CheckboxProps) {
  const id = useId();
  const on = checked === true || checked === 'indeterminate';
  const box = (
    <RadixCheckbox.Root
      id={id}
      checked={checked}
      onCheckedChange={(v) => onCheckedChange(v === true)}
      disabled={disabled}
      aria-label={aria['aria-label']}
      className={cn(
        'flex size-[15px] shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-150 disabled:opacity-50',
        !on && 'border-input-border bg-transparent hover:border-text-3',
        on && tone === 'primary' && 'border-primary bg-primary text-on-primary',
        on && tone === 'success' && 'border-success/60 bg-success-soft text-success',
      )}
    >
      <RadixCheckbox.Indicator>
        {checked === 'indeterminate' ? <Minus size={11} strokeWidth={3} aria-hidden /> : <Check size={11} strokeWidth={3} aria-hidden />}
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  );
  if (!label) return <span className={cn('inline-flex', className)}>{box}</span>;
  return (
    <div className={cn('flex items-start gap-2.5', className)}>
      <span className="pt-[2px]">{box}</span>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-[13px] leading-5 font-medium text-text">
          {label}
        </label>
        {description && <p className="text-[11.5px] text-text-3">{description}</p>}
      </div>
    </div>
  );
}

// ---- SegmentedControl ---------------------------------------------------------------------------------------------

export interface SegmentOption<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  /** Accessible name when the visible label is not enough on its own ("Inbox, 5 need you" for "Inbox 5"). */
  ariaLabel?: string;
  /**
   * Why this option cannot be picked right now. Unlike `disabled`, the item stays focusable (aria-disabled, dimmed), so keyboard
   * and screen-reader users reach the reason: it is the item's tooltip and sr-only text. Picking it does nothing.
   */
  disabledReason?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  onValueChange(value: NoInfer<T>): void;
  options: SegmentOption<NoInfer<T>>[];
  'aria-label': string;
  className?: string;
  size?: 'sm' | 'md';
}

/** A HvNQ4 "Apply to" control: inset track, border, radius 8, 2 px padding; selected segment filled, 11.5/600. */
export function SegmentedControl<T extends string>({ value, onValueChange, options, className, size = 'md', ...aria }: SegmentedControlProps<T>) {
  return (
    <RadixToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && !options.find((o) => o.value === v)?.disabledReason && onValueChange(v as T)}
      aria-label={aria['aria-label']}
      className={cn('inline-flex shrink-0 items-center gap-0.5 rounded-control border border-border bg-inset p-0.5', className)}
    >
      {options.map((o) => {
        const item = (
          <RadixToggleGroup.Item
            key={o.value}
            value={o.value}
            disabled={o.disabled}
            aria-label={o.ariaLabel}
            aria-disabled={o.disabledReason ? true : undefined}
            className={cn(
              'rounded-chip whitespace-nowrap transition-colors duration-150 disabled:opacity-40',
              size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-[25px] px-2.5 text-[11.5px]',
              'font-medium text-text-3 hover:text-text-2',
              'data-[state=on]:bg-surface-3 data-[state=on]:font-semibold data-[state=on]:text-text data-[state=on]:shadow-[inset_0_0_0_1px_var(--mux-border)]',
              // Light: the selected segment is a raised white pill on the inset track, not a darker pressed fill.
              'light:data-[state=on]:bg-surface light:data-[state=on]:shadow-[0_1px_2px_rgb(20_20_18/0.08),inset_0_0_0_1px_var(--mux-border)]',
              o.disabledReason && 'cursor-not-allowed opacity-40 hover:text-text-3',
            )}
          >
            {o.label}
            {o.disabledReason && <span className="sr-only">{`, unavailable: ${o.disabledReason}`}</span>}
          </RadixToggleGroup.Item>
        );
        return o.disabledReason ? (
          <Tooltip key={o.value} content={o.disabledReason}>
            {item}
          </Tooltip>
        ) : (
          item
        );
      })}
    </RadixToggleGroup.Root>
  );
}

// ---- RadioCard ----------------------------------------------------------------------------------------------------

export interface RadioCardGroupProps {
  value: string;
  onValueChange(value: string): void;
  children: ReactNode;
  'aria-label': string;
  className?: string;
}

export function RadioCardGroup({ value, onValueChange, children, className, ...aria }: RadioCardGroupProps) {
  return (
    <RadixRadio.Root value={value} onValueChange={onValueChange} aria-label={aria['aria-label']} className={cn('flex flex-col gap-2', className)}>
      {children}
    </RadixRadio.Root>
  );
}

export interface RadioCardProps {
  value: string;
  title: ReactNode;
  description?: ReactNode;
  /** Extra line under the description (mono meta, e.g. "~38k tokens of context are rebuilt on claude"). */
  detail?: ReactNode;
  /** Badge next to the title (e.g. <Badge variant="soft" tone="primary">Recommended</Badge>). */
  badge?: ReactNode;
  /** Soft primary background (DESIGN §6.3: the recommended option). */
  recommended?: boolean;
  disabled?: boolean;
  /** Why the option can't be picked (DESIGN §6.3: Full history on a Grok side): shown on the card in place of its detail, and as its title. */
  disabledReason?: string;
  className?: string;
}

/** A LRtDc handoff option: radius 11, padding 13×15, 16 px radio; selected = primary radio + primary-tinted stroke. */
export function RadioCard({ value, title, description, detail, badge, recommended, disabled, disabledReason, className }: RadioCardProps) {
  return (
    <RadixRadio.Item
      value={value}
      disabled={disabled}
      title={disabledReason}
      data-unavailable={disabledReason ? '' : undefined}
      className={cn(
        'group flex w-full items-start gap-3 rounded-[11px] border px-[15px] py-[13px] text-left transition-colors duration-150',
        'border-border bg-surface hover:border-border-strong disabled:opacity-50',
        recommended && 'bg-[color-mix(in_srgb,var(--mux-primary)_6%,var(--mux-bg))]',
        'data-[state=checked]:border-[color-mix(in_srgb,var(--mux-primary)_38%,var(--mux-border))]',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'mt-[1px] flex size-4 shrink-0 items-center justify-center rounded-full border border-input-border bg-surface',
          'group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary',
        )}
      >
        <span className="size-1.5 rounded-full bg-on-primary opacity-0 group-data-[state=checked]:opacity-100" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold text-text">
          {title}
          {badge}
        </span>
        {description && <span className="text-[12.5px] leading-snug text-text-2">{description}</span>}
        {detail && <span className="font-mono text-[11px] text-text-3">{detail}</span>}
        {disabledReason && <span className="text-[11.5px] leading-snug text-text-3">{disabledReason}</span>}
      </span>
    </RadixRadio.Item>
  );
}
