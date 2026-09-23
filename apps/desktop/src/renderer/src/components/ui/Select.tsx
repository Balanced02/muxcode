import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Fragment, useId, useRef, type ReactNode, type Ref } from 'react';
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
  /** Heading of the group this option belongs to ("On this Mac"): consecutive options with the same group sit under one label. */
  group?: string;
  /**
   * An action row ("Choose a folder…"): choosing it from the open list calls this instead of `onValueChange`, and it never becomes the
   * value. Typeahead on the closed trigger never runs it.
   */
  onSelect?(): void;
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
  /** The trigger button, e.g. to give focus back to it when a dialog stacked over the select's own closes. */
  triggerRef?: Ref<HTMLButtonElement>;
}

/** Consecutive options with the same `group` (none counts as one too), in order. */
function optionRuns(options: SelectOption[]): { group?: string; options: SelectOption[] }[] {
  const runs: { group?: string; options: SelectOption[] }[] = [];
  for (const o of options) {
    const last = runs.at(-1);
    if (last && last.group === o.group) last.options.push(o);
    else runs.push({ group: o.group, options: [o] });
  }
  return runs;
}

/**
 * Radix Select styled like InputField (DESIGN §4). Items: 13/500, description 11.5 text-3, check on the selected one. Options can be
 * grouped (a section label per group, like DropdownMenuLabel, and a separator between runs) and can be actions (`onSelect`).
 */
export function Select({
  value, onValueChange, options, placeholder = 'Select…', label, disabled, size = 'md', className, contentClassName, triggerRef, ...aria
}: SelectProps) {
  const id = useId();
  const selected = options.find((o) => o.value === value);
  const hasActions = options.some((o) => o.onSelect);
  const ranAction = useRef(false);
  const open = useRef(false);   // mirrors Radix's own open state
  const change = (v: string) => {
    const action = options.find((o) => o.value === v)?.onSelect;
    if (!action) {
      ranAction.current = false;
      onValueChange(v);
      return;
    }
    // Radix's typeahead on the closed trigger picks the next matching item by itself, action rows included: 'c' would open the folder
    // picker from a keystroke. Only a row chosen in the open list runs; the value stays as it was (controlled, see below).
    if (!open.current) return;
    ranAction.current = true;
    action();
  };
  const item = (o: SelectOption) => (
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
  );
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={id} className="text-[12px] font-medium text-text-2">
          {label}
        </label>
      )}
      {/* An action never becomes the value, so a Select with actions stays controlled ('' shows the placeholder): uncontrolled, Radix
          would keep the action as its value. */}
      <RadixSelect.Root
        value={hasActions ? (value ?? '') : value}
        onValueChange={change}
        // Choosing an item reports the value before the close, so `open` is still true for a row picked in the list.
        onOpenChange={(o) => {
          open.current = o;
        }}
        disabled={disabled}
      >
        <RadixSelect.Trigger
          ref={triggerRef}
          id={id}
          aria-label={aria['aria-label']}
          className={cn(
            'group flex w-full min-w-0 items-center gap-2.5 text-left transition-colors duration-150 outline-none disabled:opacity-50',
            'focus-visible:border-primary data-[state=open]:border-primary',
            size === 'pill'
              ? 'h-7 w-auto rounded-control border border-border bg-transparent px-2.5 text-[12px] font-medium text-text-2 hover:bg-surface-2 hover:text-text'
              : 'rounded-input border border-border bg-surface-2 px-2.5 text-[13px] font-medium text-text hover:border-border-strong light:border-input-border light:bg-surface light:hover:border-text-3',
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
            // Closing puts focus back on the trigger, a tick later. An action that moved focus on its own (a dialog it opened) keeps it.
            onCloseAutoFocus={(e) => {
              const moved = ranAction.current && document.activeElement !== null && document.activeElement !== document.body;
              ranAction.current = false;
              if (moved) e.preventDefault();
            }}
            className={cn(
              'no-drag z-[90] max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 shadow-popover',
              'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
              contentClassName,
            )}
          >
            <RadixSelect.Viewport>
              {optionRuns(options).map((run, i) => (
                <Fragment key={i}>
                  {i > 0 && <RadixSelect.Separator className="mx-1 my-1 h-px bg-border" />}
                  {run.group ? (
                    <RadixSelect.Group>
                      <RadixSelect.Label className="type-section truncate px-2 pt-2 pb-1">{run.group}</RadixSelect.Label>
                      {run.options.map(item)}
                    </RadixSelect.Group>
                  ) : (
                    run.options.map(item)
                  )}
                </Fragment>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
    </div>
  );
}
