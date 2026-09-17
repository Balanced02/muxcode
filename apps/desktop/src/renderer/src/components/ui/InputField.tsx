import { forwardRef, useId, type ComponentType, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

interface FieldChrome {
  /** Label 12/500 text-2 above the box. */
  label?: ReactNode;
  /** Helper line under the box (12 text-3). */
  hint?: ReactNode;
  /** Error line (replaces hint, error colour) and error stroke. */
  error?: ReactNode;
  /** Right side of the label row ("from main", "optional"). */
  labelAside?: ReactNode;
  mono?: boolean;
  className?: string;
}

/** Shared box classes (DESIGN §4 InputField: 38 px, surface-2, border, radius 9, 13/500; focus = primary 1 px stroke). */
export const fieldBoxClass = (o: { invalid?: boolean; size?: 'sm' | 'md' } = {}) =>
  cn(
    // Light: fields are white with a stronger hairline, so they read as editable next to grey secondary buttons (DESIGN §2).
    'flex w-full items-center gap-2 rounded-input border bg-surface-2 px-3 transition-colors duration-150 light:bg-surface',
    'focus-within:border-primary hover:border-border-strong light:hover:border-input-border focus-within:hover:border-primary',
    o.invalid ? 'border-error' : 'border-border light:border-border-strong',
    o.size === 'sm' ? 'h-[33px]' : 'h-[38px]',
    // Light: a disabled field drops back to the grey fill, so a white box always means editable.
    'light:has-[input:disabled]:border-border light:has-[input:disabled]:bg-surface-2',
  );

export interface InputFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'>, FieldChrome {
  /** 14 px leading icon. */
  icon?: ComponentType<LucideProps>;
  /** Right side inside the box (kbd hint, "from main", clear button). */
  trailing?: ReactNode;
  size?: 'sm' | 'md';
  inputClassName?: string;
}

function FieldFrame({ id, label, labelAside, hint, error, className, children }: FieldChrome & { id: string; children: ReactNode }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {(label || labelAside) && (
        <div className="flex items-center gap-2">
          {label && (
            <label htmlFor={id} className="flex-1 text-[12px] font-medium text-text-2">
              {label}
            </label>
          )}
          {labelAside && <span className="text-[11.5px] text-text-3">{labelAside}</span>}
        </div>
      )}
      {children}
      {error ? (
        <p id={`${id}-msg`} role="alert" className="text-[12px] text-error">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-msg`} className="text-[12px] text-text-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export const InputField = forwardRef<HTMLInputElement, InputFieldProps>(function InputField(
  { label, hint, error, labelAside, mono, className, icon: Icon, trailing, size = 'md', inputClassName, id: idProp, ...rest },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? autoId;
  return (
    <FieldFrame id={id} label={label} labelAside={labelAside} hint={hint} error={error} className={className}>
      <div className={fieldBoxClass({ invalid: !!error, size })}>
        {Icon && <Icon size={14} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />}
        <input
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${id}-msg` : undefined}
          className={cn(
            'selectable h-full min-w-0 flex-1 bg-transparent text-[13px] font-medium text-text outline-none placeholder:font-normal placeholder:text-text-3 light:disabled:text-text-2',
            mono && 'font-mono text-[12px]',
            inputClassName,
          )}
          {...rest}
        />
        {trailing && <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-text-3">{trailing}</span>}
      </div>
    </FieldFrame>
  );
});

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldChrome {
  textareaClassName?: string;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, hint, error, labelAside, mono, className, textareaClassName, id: idProp, rows = 4, ...rest },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? autoId;
  return (
    <FieldFrame id={id} label={label} labelAside={labelAside} hint={hint} error={error} className={className}>
      <textarea
        ref={ref}
        id={id}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-msg` : undefined}
        className={cn(
          'selectable w-full resize-y rounded-input border bg-surface-2 px-3 py-2.5 text-[13px] leading-relaxed text-text outline-none transition-colors duration-150 light:bg-surface',
          'placeholder:text-text-3 hover:border-border-strong light:hover:border-input-border focus:border-primary focus:hover:border-primary',
          error ? 'border-error' : 'border-border light:border-border-strong',
          'light:disabled:border-border light:disabled:bg-surface-2 light:disabled:text-text-2',
          mono && 'font-mono text-[12px]',
          textareaClassName,
        )}
        {...rest}
      />
    </FieldFrame>
  );
});
