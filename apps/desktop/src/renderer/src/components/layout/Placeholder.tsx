import { Construction } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface PlaceholderProps {
  /** Component name, e.g. "SessionView". */
  name: string;
  /** Owning agent, e.g. "renderer-session". */
  owner: string;
  /** Props summary shown under the name. */
  details?: ReactNode;
  className?: string;
  compact?: boolean;
}

/** Temporary body for components the next renderer agents replace (ARCHITECTURE §6 ownership table). */
export function Placeholder({ name, owner, details, className, compact }: PlaceholderProps) {
  return (
    <div
      className={cn('flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center', compact && 'p-3', className)}
      data-testid={`placeholder-${name}`}
    >
      <span aria-hidden className="flex size-10 items-center justify-center rounded-card border border-dashed border-border-strong text-text-3">
        <Construction size={17} strokeWidth={1.8} />
      </span>
      <div className="text-[13px] font-semibold text-text-2">{name}</div>
      <div className="font-mono text-[11px] text-text-3">{owner}</div>
      {details && <div className="max-w-[320px] font-mono text-[11px] break-all text-text-4">{details}</div>}
    </div>
  );
}
