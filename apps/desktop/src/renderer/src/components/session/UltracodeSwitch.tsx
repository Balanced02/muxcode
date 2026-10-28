// Ultracode switch (DESIGN §6.1): workflow orchestration at any effort level (SDK `Settings.ultracode`, TF 5.10), beside the effort
// dragger rather than a stop on it. Off it is a plain switch; on, the track and the label carry the `sheen` gradient (globals.css) so it
// reads as more than a level. Disabled with its reason on a model that cannot run it (no xhigh, @shared/effort supportsUltracode).
// Used by the Model & effort picker and the New session popover; not rendered for a provider without ultracode (a Grok session).

import * as RadixSwitch from '@radix-ui/react-switch';
import { useId } from 'react';
import { ULTRACODE_LABEL } from '@shared/effort';
import { cn } from '../../lib/cn';
import { Tooltip } from '../ui/Tooltip';

export const ULTRACODE_UNSUPPORTED_REASON = 'Needs an xhigh-capable model';

export interface UltracodeSwitchProps {
  /** Ultracode is on. A stored preference on a model that cannot run it shows off (the caller passes `on && supported`). */
  on: boolean;
  /** The model can run ultracode (it accepts xhigh effort). */
  supported: boolean;
  onChange(on: boolean): void;
  disabled?: boolean;
  className?: string;
}

export function UltracodeSwitch({ on, supported, onChange, disabled, className }: UltracodeSwitchProps) {
  const id = useId();
  const checked = on && supported;
  const inert = !!disabled || !supported;
  const row = (
    <div data-testid="ultracode-switch-row" className={cn('flex items-center justify-between gap-3', inert && 'opacity-50', className)}>
      <label htmlFor={id} className={cn('type-section', !inert && 'cursor-pointer')}>
        <span data-testid="ultracode-label" className={cn(checked && 'sheen-text')}>{ULTRACODE_LABEL}</span>
      </label>
      <RadixSwitch.Root
        id={id}
        data-testid="ultracode-switch"
        checked={checked}
        disabled={inert}
        onCheckedChange={onChange}
        className={cn(
          'relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border transition-colors duration-150',
          checked ? 'border-transparent sheen-fill' : 'border-input-border bg-surface-3 light:bg-border-strong',
        )}
      >
        <RadixSwitch.Thumb
          className={cn(
            'block size-3 rounded-full shadow-sm transition-transform duration-150 ease-out',
            checked ? 'translate-x-[14px] bg-on-primary light:bg-white' : 'translate-x-[2px] bg-text-2 light:bg-white light:shadow-[0_1px_2px_rgb(20_20_18/0.25)]',
          )}
        />
      </RadixSwitch.Root>
    </div>
  );
  // A disabled switch takes no pointer events of its own, so the reason hangs on the row.
  return supported ? row : <Tooltip side="bottom" content={ULTRACODE_UNSUPPORTED_REASON}>{row}</Tooltip>;
}
