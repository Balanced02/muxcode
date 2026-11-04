// Layout-level primitives: Card, Divider, ScrollArea, Skeleton, EmptyState, Banner, ClaudeMark, ProviderMark.

import * as RadixScroll from '@radix-ui/react-scroll-area';
import { Asterisk, Hourglass, Info, OctagonAlert, CircleCheck, X, type LucideProps } from 'lucide-react';
import { forwardRef, type ComponentType, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import type { AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { IconButton } from './IconButton';

// ---- Card ---------------------------------------------------------------------------------------------------------

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Adds hover fill (clickable rows/cards). */
  interactive?: boolean;
  padding?: 'none' | 'sm' | 'md';
}

/** Bordered surface card, radius 10 (DESIGN §2). */
export const Card = forwardRef<HTMLDivElement, CardProps>(function Card({ interactive, padding = 'none', className, ...rest }, ref) {
  return (
    <div
      ref={ref}
      className={cn(
        'rounded-card border border-border bg-surface',
        padding === 'sm' && 'p-3',
        padding === 'md' && 'p-4',
        interactive && 'transition-colors duration-150 hover:border-border-strong hover:bg-surface-2',
        className,
      )}
      {...rest}
    />
  );
});

export function CardHeader({ title, aside, className }: { title: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex h-[42px] items-center gap-2 border-b border-border px-3.5', className)}>
      <div className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text">{title}</div>
      {aside && <div className="flex shrink-0 items-center gap-1">{aside}</div>}
    </div>
  );
}

// ---- Divider ------------------------------------------------------------------------------------------------------

export function Divider({ orientation = 'horizontal', soft, className }: { orientation?: 'horizontal' | 'vertical'; soft?: boolean; className?: string }) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn('shrink-0', soft ? 'bg-border-soft' : 'bg-border', orientation === 'horizontal' ? 'h-px w-full' : 'h-3.5 w-px', className)}
    />
  );
}

// ---- ScrollArea ---------------------------------------------------------------------------------------------------

export interface ScrollAreaProps {
  children: ReactNode;
  className?: string;
  viewportClassName?: string;
  /** Ref to the scrolling viewport (for scroll-to-bottom, virtualisation). */
  viewportRef?: React.Ref<HTMLDivElement>;
  orientation?: 'vertical' | 'horizontal' | 'both';
  style?: CSSProperties;
}

/** Radix scroll area with a thin overlay thumb. */
export function ScrollArea({ children, className, viewportClassName, viewportRef, orientation = 'vertical', style }: ScrollAreaProps) {
  const bar = (o: 'vertical' | 'horizontal') => (
    <RadixScroll.Scrollbar
      orientation={o}
      className={cn('flex touch-none p-[2px] transition-opacity duration-150 select-none', o === 'vertical' ? 'w-2' : 'h-2 flex-col')}
    >
      <RadixScroll.Thumb className="relative flex-1 rounded-full bg-text-3/50 hover:bg-text-3/75" />
    </RadixScroll.Scrollbar>
  );
  return (
    <RadixScroll.Root type="hover" scrollHideDelay={500} className={cn('relative min-h-0 overflow-hidden', className)} style={style}>
      <RadixScroll.Viewport ref={viewportRef} className={cn('size-full rounded-[inherit]', viewportClassName)}>
        {children}
      </RadixScroll.Viewport>
      {(orientation === 'vertical' || orientation === 'both') && bar('vertical')}
      {(orientation === 'horizontal' || orientation === 'both') && bar('horizontal')}
      <RadixScroll.Corner />
    </RadixScroll.Root>
  );
}

// ---- Skeleton -----------------------------------------------------------------------------------------------------

export interface SkeletonProps {
  className?: string;
  width?: number | string;
  height?: number | string;
  /** Render N text-line skeletons (the last one shorter). */
  lines?: number;
  rounded?: 'sm' | 'md' | 'full';
}

export function Skeleton({ className, width, height = 12, lines, rounded = 'sm' }: SkeletonProps) {
  const r = rounded === 'full' ? 'rounded-full' : rounded === 'md' ? 'rounded-control' : 'rounded-[4px]';
  if (lines && lines > 1) {
    return (
      <div className={cn('flex flex-col gap-2', className)} aria-hidden>
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className={cn('animate-shimmer bg-surface-3', r)} style={{ height, width: i === lines - 1 ? '62%' : '100%' }} />
        ))}
      </div>
    );
  }
  return <div aria-hidden className={cn('animate-shimmer bg-surface-3', r, className)} style={{ width, height }} />;
}

// ---- EmptyState ---------------------------------------------------------------------------------------------------

export interface EmptyStateProps {
  icon: ComponentType<LucideProps>;
  title?: ReactNode;
  children?: ReactNode;
  /** Usually a primary <Button>. */
  action?: ReactNode;
  className?: string;
  /** `md` (views) or `sm` (panels, lists). */
  size?: 'sm' | 'md';
  tone?: 'neutral' | 'error';
}

/** B NR8vN: icon tile, centred text, action button. */
export function EmptyState({ icon: Icon, title, children, action, className, size = 'md', tone = 'neutral' }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', size === 'md' ? 'gap-3 px-6 py-10' : 'gap-2.5 px-4 py-6', className)}>
      <span
        aria-hidden
        className={cn(
          'flex items-center justify-center bg-surface-2',
          size === 'md' ? 'size-12 rounded-modal' : 'size-10 rounded-card',
          tone === 'error' ? 'text-error' : 'text-text-2',
        )}
      >
        <Icon size={size === 'md' ? 20 : 17} strokeWidth={1.8} />
      </span>
      {title && <div className={cn('font-semibold text-text', size === 'md' ? 'text-[14px]' : 'text-[13px]')}>{title}</div>}
      {children && <div className={cn('max-w-[380px] text-text-2', size === 'md' ? 'text-[13px] leading-relaxed' : 'text-[12px]')}>{children}</div>}
      {action && <div className="mt-1 flex items-center gap-2">{action}</div>}
    </div>
  );
}

// ---- Banner -------------------------------------------------------------------------------------------------------

export type BannerTone = 'warning' | 'error' | 'info' | 'success';

export interface BannerProps {
  tone?: BannerTone;
  icon?: ComponentType<LucideProps>;
  title: ReactNode;
  children?: ReactNode;
  /** Buttons on the right (use <Button size="sm" variant="secondary">). */
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  /**
   * `regular` (default): the availability banner's card. `compact` (DESIGN §6.1 background time-limit notice): one 40 px line — a 24 px
   * tile, the title 12.5/600 with `children` as an inline detail in 12 text-3 — that wraps to two lines, the actions underneath, below
   * about 720 px of column (`wrapBelow`); the detail truncates and then drops first, and the title truncates only once it has none left.
   * A compact banner is a polite `status`, whatever its tone.
   */
  size?: 'regular' | 'compact';
  /** compact: a control right after the detail that must never be cut off with it (the notice's ⓘ). */
  detailAside?: ReactNode;
  /**
   * compact: the column width below which the actions wrap under the text — about 720 px (`default`, two actions), or 900 px (`wide`:
   * three, as the stopped notice has, which leave a one-line 800 px column no room for its title and command).
   */
  wrapBelow?: 'default' | 'wide';
  'data-testid'?: string;
  'data-state'?: string;
}

const bannerTone: Record<BannerTone, { box: string; tile: string; icon: ComponentType<LucideProps> }> = {
  warning: { box: 'border-warning-border bg-warning-soft', tile: 'bg-[color-mix(in_srgb,var(--mux-warning)_12%,transparent)] text-warning', icon: Hourglass },
  error: { box: 'border-[color-mix(in_srgb,var(--mux-error)_30%,var(--mux-border))] bg-error-soft', tile: 'bg-[color-mix(in_srgb,var(--mux-error)_14%,transparent)] text-error', icon: OctagonAlert },
  info: { box: 'border-border bg-surface', tile: 'bg-surface-2 text-text-2', icon: Info },
  success: { box: 'border-[color-mix(in_srgb,var(--mux-success)_30%,var(--mux-border))] bg-success-soft', tile: 'bg-[color-mix(in_srgb,var(--mux-success)_14%,transparent)] text-success', icon: CircleCheck },
};

/** Availability banner (B smqda, A J0H63): tinted card, 26 px icon tile, title 13/600 + detail 12, actions, dismiss ×. */
export function Banner({
  tone = 'warning', icon, title, children, actions, onDismiss, className, size = 'regular', detailAside, wrapBelow = 'default', ...data
}: BannerProps) {
  const t = bannerTone[tone];
  const Icon = icon ?? t.icon;
  if (size === 'compact') {
    return (
      <div role="status" className={cn('@container/banner w-full', className)} data-tone={tone} {...data}>
        <div className={cn('flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-card border py-[5px] pr-1.5 pl-2', t.box)}>
          <span aria-hidden className={cn('flex size-6 shrink-0 items-center justify-center rounded-[6px]', t.tile)}>
            <Icon size={14} strokeWidth={2} />
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap">
            <span className="min-w-0 shrink truncate text-[12.5px] font-semibold text-text" data-banner-title>{title}</span>
            {children && (
              // A zero basis capped at its content (flex 1 1 0%, max-width max-content): the detail takes only what the title leaves, so
              // it truncates first and the title only once the detail is down to nothing; the ⓘ stays right after it.
              <span className="min-w-0 max-w-max flex-1 truncate text-[12px] text-text-3 @max-[600px]/banner:hidden" data-banner-detail>
                {children}
              </span>
            )}
            {detailAside}
          </div>
          {(actions || onDismiss) && (
            <div
              className={cn(
                'ml-auto flex shrink-0 items-center gap-1',
                wrapBelow === 'wide' ? '@max-[900px]/banner:w-full @max-[900px]/banner:justify-end' : '@max-[720px]/banner:w-full @max-[720px]/banner:justify-end',
              )}
              data-banner-actions
            >
              {actions}
              {onDismiss && <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} />}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-3 rounded-card border px-3.5 py-3', t.box, className)}>
      <span aria-hidden className={cn('flex size-[26px] shrink-0 items-center justify-center self-start rounded-[7px]', t.tile)}>
        <Icon size={14} strokeWidth={2} />
      </span>
      <div className="min-w-[200px] flex-1">
        <div className="text-[13px] font-semibold text-text">{title}</div>
        {children && <div className="mt-0.5 text-[12px] leading-relaxed text-text-2">{children}</div>}
      </div>
      {(actions || onDismiss) && (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {actions}
          {onDismiss && <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} />}
        </div>
      )}
    </div>
  );
}

// ---- ClaudeMark ---------------------------------------------------------------------------------------------------

type MarkSize = 16 | 20 | 24 | 32 | 44;
const markRadius = (size: MarkSize) => (size >= 44 ? 11 : size >= 32 ? 9 : size >= 24 ? 7 : 6);

/** Primary asterisk tile (DESIGN §6.1 assistant turns 20–24 px, onboarding header 44 px). */
export function ClaudeMark({ size = 20, className }: { size?: MarkSize; className?: string }) {
  const icon = Math.round(size * 0.55);
  const radius = markRadius(size);
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center bg-primary-soft text-primary', size >= 44 && 'ring-1 ring-inset ring-primary/25', className)}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <Asterisk size={icon} strokeWidth={2.4} />
    </span>
  );
}

// ---- ProviderMark -------------------------------------------------------------------------------------------------

/**
 * The mark of the agent that wrote a turn (DESIGN §6.1): ClaudeMark for Claude, and for Grok a neutral tile of the same size and radius,
 * `surface-3` holding a bold "G" in `text-2` at half its side — the account pip's glyph (DESIGN §2), an in-house mark, never xAI's logo.
 * Copilot is the same tile with a small square, Codex with a small diamond: no letter, never a vendor's mark.
 */
export function ProviderMark({ provider, size = 20, className }: { provider: AgentProvider; size?: MarkSize; className?: string }) {
  if (provider === 'claude') return <ClaudeMark size={size} className={className} />;
  const tile = 'inline-flex shrink-0 select-none items-center justify-center bg-surface-3 font-sans font-bold text-text-2';
  if (provider === 'copilot' || provider === 'codex') {
    const inner = Math.max(4, Math.round(size * 0.38));
    return (
      <span
        aria-hidden
        data-provider-mark={provider}
        className={cn(tile, size >= 44 && 'ring-1 ring-inset ring-border', className)}
        style={{ width: size, height: size, borderRadius: markRadius(size) }}
      >
        <span className={cn('bg-text-2', provider === 'codex' && 'rotate-45')} style={{ width: inner, height: inner, borderRadius: provider === 'codex' ? 1 : 2 }} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-provider-mark="grok"
      className={cn(tile, size >= 44 && 'ring-1 ring-inset ring-border', className)}
      style={{ width: size, height: size, borderRadius: markRadius(size), fontSize: Math.round(size * 0.5), lineHeight: 1 }}
    >
      G
    </span>
  );
}
