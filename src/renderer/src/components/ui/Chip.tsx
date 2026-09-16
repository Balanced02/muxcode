import { forwardRef, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react';
import { FileText, GitBranch, type LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 12 px icon. Use `kind` for the common ones. */
  icon?: ComponentType<LucideProps>;
  /** `branch` (git-branch icon), `file` (file icon), or `plain`. */
  kind?: 'branch' | 'file' | 'plain';
  children: ReactNode;
  /** Chips are static spans unless onClick is set. */
  onClick?: ButtonHTMLAttributes<HTMLButtonElement>['onClick'];
  /** Trailing element (e.g. a remove IconButton). */
  trailing?: ReactNode;
  /** `pill` (DESIGN §4) or `rounded` (6 px, attachment chips under a message). */
  shape?: 'pill' | 'rounded';
  mono?: boolean;
}

/** DESIGN §4 Chip: surface-2 + border, 12 px icon + mono 11/500 text-2 (branch chips, file chips `CarerHome.tsx`). */
export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { icon, kind = 'plain', children, onClick, trailing, shape = 'pill', mono = true, className, type = 'button', ...rest },
  ref,
) {
  const Icon = icon ?? (kind === 'branch' ? GitBranch : kind === 'file' ? FileText : undefined);
  const cls = cn(
    'inline-flex h-[22px] max-w-full shrink-0 items-center gap-1.5 border border-border bg-surface-2 px-2 text-[11px] font-medium text-text-2',
    shape === 'pill' ? 'rounded-full' : 'rounded-chip',
    mono && 'font-mono',
    onClick && 'transition-colors duration-150 hover:border-border-strong hover:bg-surface-3 hover:text-text',
    className,
  );
  const content = (
    <>
      {Icon && <Icon size={12} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />}
      <span className="truncate">{children}</span>
      {trailing}
    </>
  );
  if (!onClick) return <span className={cls}>{content}</span>;
  return (
    <button ref={ref} type={type} onClick={onClick} className={cls} {...rest}>
      {content}
    </button>
  );
});
