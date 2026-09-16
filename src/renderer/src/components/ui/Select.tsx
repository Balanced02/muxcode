import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SelectOption {
  value: string;
  label: ReactNode;
  /** Second line (e.g. "2 MCP servers · linear, github"). */
  description?: ReactNode;
  /** Leading element (monogram, icon). */
  leading?: ReactNode;
  disabled?: boolean;
  /** Plain text for typeahead when `label` is not a string. */
  textValue?: string;
}

export interface SelectProps {
  value: string | undefined;
  onValueChange(value: string): void;
  options: SelectOption[];
  placeholder?: string;
  label?: ReactNode;
  /** Required when there is no visible label. */
  'aria-label'?: string;
  disabled?: boolean;
  /** `md` 38 px input look; `rich` = taller trigger showing leading + description (account select); `pill` = compact header pill ("Default ⌄"). */
  size?: 'md' | 'rich' | 'pill';
  className?: string;
  contentClassName?: string;
}

/** Radix Select styled like InputField (DESIGN §4). Items: 13/500, description 11.5 text-3, check on the selected one. */
export function Select({ value, onValueChange, options, placeholder = 'Select…', label, disabled, size = 'md', className, contentClassName, ...aria }: SelectProps) {
  const id = useId();
  const selected = options.find((o) => o.value === value);
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={id} className="text-[12px] font-medium text-text-2">
          {label}
        </label>
      )}
      <RadixSelect.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <RadixSelect.Trigger
          id={id}
          aria-label={aria['aria-label']}
          className={cn(
            'group flex w-full min-w-0 items-center gap-2.5 text-left transition-colors duration-150 outline-none disabled:opacity-50',
            'focus-visible:border-primary data-[state=open]:border-primary',
            size === 'pill'
              ? 'h-7 w-auto rounded-control border border-border bg-transparent px-2.5 text-[12px] font-medium text-text-2 hover:bg-surface-2 hover:text-text'
              : 'rounded-input border border-border bg-surface-2 px-2.5 text-[13px] font-medium text-text hover:border-border-strong light:border-border-strong light:bg-surface light:hover:border-input-border',
            size === 'md' && 'h-[38px] px-3',
            size === 'rich' && 'min-h-[46px] py-2',
          )}
        >
          {size === 'rich' && selected?.leading}
          <span className="flex min-w-0 flex-1 flex-col">
            <RadixSelect.Value placeholder={<span className="text-text-3">{placeholder}</span>}>
              {selected ? <span className={cn('truncate', size === 'rich' && 'font-mono text-[12.5px]')}>{selected.label}</span> : undefined}
            </RadixSelect.Value>
            {size === 'rich' && selected?.description && <span className="truncate text-[11.5px] font-normal text-text-3">{selected.description}</span>}
          </span>
          <RadixSelect.Icon asChild>
            <ChevronsUpDown size={13} aria-hidden className="shrink-0 text-text-3" />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>
        <RadixSelect.Portal>
          <RadixSelect.Content
            position="popper"
            sideOffset={4}
            collisionPadding={8}
            className={cn(
              'no-drag z-[60] max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 shadow-popover',
              'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
              contentClassName,
            )}
          >
            <RadixSelect.Viewport>
              {options.map((o) => (
                <RadixSelect.Item
                  key={o.value}
                  value={o.value}
                  disabled={o.disabled}
                  textValue={o.textValue ?? (typeof o.label === 'string' ? o.label : o.value)}
                  className={cn(
                    'relative flex cursor-default select-none items-center gap-2.5 rounded-[7px] py-1.5 pr-8 pl-2 text-[13px] font-medium text-text outline-none',
                    'data-[highlighted]:bg-surface-hover data-[disabled]:opacity-45',
                  )}
                >
                  {o.leading}
                  <span className="flex min-w-0 flex-col">
                    <RadixSelect.ItemText>{o.label}</RadixSelect.ItemText>
                    {o.description && <span className="truncate text-[11.5px] font-normal text-text-3">{o.description}</span>}
                  </span>
                  <RadixSelect.ItemIndicator className="absolute right-2 flex items-center text-primary">
                    <Check size={13} strokeWidth={2.5} aria-hidden />
                  </RadixSelect.ItemIndicator>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
    </div>
  );
}
