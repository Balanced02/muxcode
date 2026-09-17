import type { ComponentType, ReactNode } from 'react';
import { AlertTriangle, Check, CircleAlert, type LucideProps } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Badge } from './Badge';
import { Spinner } from './Spinner';

export type CheckStatus = 'found' | 'needs_signin' | 'missing' | 'error' | 'loading' | 'none';

export interface CheckRowProps {
  icon: ComponentType<LucideProps>;
  title: ReactNode;
  detail?: ReactNode;
  /** Right-aligned mono meta ("v2.1.273", "alex@example.com", "14 in ~/Projects"). */
  meta?: ReactNode;
  status?: CheckStatus;
  /** Custom right-side element instead of the status badge (toggle, button). */
  trailing?: ReactNode;
  className?: string;
}

/** DESIGN §4 CheckRow / DiscoveryRow: 32 px icon tile, title 13/500–600, detail 12 text-2, mono meta + status badge. */
export function CheckRow({ icon: Icon, title, detail, meta, status = 'none', trailing, className }: CheckRowProps) {
  return (
    <div className={cn('flex min-h-[66px] items-center gap-3 px-4 py-3', className)}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-surface-2 text-text-2" aria-hidden>
        <Icon size={15} strokeWidth={2} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-text">{title}</div>
        {detail && <div className="mt-0.5 truncate text-[12px] text-text-2">{detail}</div>}
      </div>
      {meta && <div className="hidden max-w-[40%] shrink truncate font-mono text-[11px] text-text-3 sm:block">{meta}</div>}
      {trailing ?? <CheckStatusBadge status={status} />}
    </div>
  );
}

export function CheckStatusBadge({ status }: { status: CheckStatus }) {
  switch (status) {
    case 'found':
      return <Badge variant="found" tone="success" icon={Check}>Found</Badge>;
    case 'needs_signin':
      return <Badge variant="found" tone="warning" icon={CircleAlert}>Needs sign-in</Badge>;
    case 'missing':
      return <Badge variant="found" tone="neutral">Not found</Badge>;
    case 'error':
      return <Badge variant="found" tone="error" icon={AlertTriangle}>Error</Badge>;
    case 'loading':
      return <Spinner size={14} className="text-text-3" label="Checking" />;
    default:
      return null;
  }
}

/** Bordered card holding CheckRows separated by border-soft. */
export function CheckList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('overflow-hidden rounded-[11px] border border-border bg-surface divide-y divide-border-soft', className)}>
      {children}
    </div>
  );
}
