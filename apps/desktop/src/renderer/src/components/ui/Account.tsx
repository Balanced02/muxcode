// Account primitives (DESIGN §2, §4): AccountMonogram, AccountChip (+ "Session account" header variant), AccountLabel, AccountTag.
// Badges use Account.monogram + Account.color (ARCHITECTURE §6 renderer data rules). A Grok account's monogram carries the provider pip
// (DESIGN §2: a neutral in-house mark in the bottom-right corner, never xAI's logo); a Claude one stays unmarked, its DOM as before.

import { forwardRef, type ButtonHTMLAttributes, type CSSProperties } from 'react';
import { ChevronDown, ChevronsUpDown } from 'lucide-react';
import type { Account } from '@shared/models';
import { accountMonogram } from '@shared/accounts';
import { PROVIDER_CAPS, providerOf, runsOnDriver } from '@shared/providers';
import { NEUTRAL_ACCOUNT_COLOR, accountFill, accountStroke, accountText } from '../../lib/accountColor';
import { cn } from '../../lib/cn';

/** The fields the account primitives read. Accepts a full Account. */
export type AccountLike = Pick<Account, 'alias' | 'color'> & Partial<Pick<Account, 'monogram' | 'id' | 'provider'>>;

export type MonogramSize = 16 | 17 | 20 | 22 | 24 | 26 | 28 | 30 | 32;

const MONO_METRICS: Record<MonogramSize, { radius: number; font: number }> = {
  16: { radius: 4, font: 7.5 },
  17: { radius: 5, font: 8 },
  20: { radius: 5, font: 9 },
  22: { radius: 6, font: 9.5 },
  24: { radius: 6, font: 10 },
  26: { radius: 7, font: 10.5 },
  28: { radius: 7, font: 11 },
  30: { radius: 8, font: 11 },
  32: { radius: 8, font: 12 },
};

export interface AccountMonogramProps {
  account?: AccountLike | null;
  /** Explicit monogram/colour when there is no Account object. */
  monogram?: string;
  color?: string;
  size?: MonogramSize;
  shape?: 'square' | 'circle';
  /** `soft` = tinted fill (Variant A rows); `outline` adds the 1 px ~45 % stroke (C tables, DESIGN §2). */
  variant?: 'soft' | 'outline';
  className?: string;
  /** Accessible name; defaults to the alias. Pass `decorative` when the alias is already next to it. */
  decorative?: boolean;
}

export function AccountMonogram({ account, monogram, color, size = 20, shape = 'square', variant = 'soft', className, decorative }: AccountMonogramProps) {
  const c = color ?? account?.color ?? NEUTRAL_ACCOUNT_COLOR;
  const text = monogram ?? account?.monogram ?? (account ? accountMonogram(account.alias) : '?');
  const m = MONO_METRICS[size];
  const provider = providerOf(account);
  const grok = provider === 'grok';
  const copilot = provider === 'copilot';
  const codex = provider === 'codex';
  const style: CSSProperties = {
    width: size,
    height: size,
    borderRadius: shape === 'circle' ? 999 : m.radius,
    fontSize: m.font,
    backgroundColor: accountFill(c),
    color: accountText(c),
    boxShadow: variant === 'outline' ? `inset 0 0 0 1px ${accountStroke(c)}` : undefined,
  };
  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : runsOnDriver(provider) ? `${account?.alias ?? text} (${PROVIDER_CAPS[provider].name})` : (account?.alias ?? text)}
      aria-hidden={decorative || undefined}
      title={decorative ? undefined : account?.alias}
      data-monogram={text}
      data-provider={runsOnDriver(provider) ? provider : undefined}
      className={cn('inline-flex shrink-0 select-none items-center justify-center leading-none font-bold tracking-[0.01em]', runsOnDriver(provider) && 'relative', className)}
      style={style}
    >
      {text}
      {grok && <ProviderPip size={size} />}
      {copilot && <CopilotPip size={size} />}
      {codex && <CodexPip size={size} />}
    </span>
  );
}

/**
 * The Grok pip (DESIGN §2): a round tile 40 % of the badge (never under 7 px) on its bottom-right corner, `surface-3` with a `surface`
 * ring that cuts it out of the badge, holding a neutral "G" from 10 px up. An in-house mark, not xAI's logo (grok design Q9).
 */
export function ProviderPip({ size }: { size: number }) {
  const pip = Math.max(7, Math.round(size * 0.4));
  return (
    <span
      aria-hidden
      data-provider-pip="grok"
      className="absolute flex items-center justify-center rounded-full bg-surface-3 font-sans font-bold text-text-2"
      style={{
        width: pip, height: pip, right: -Math.round(pip / 3), bottom: -Math.round(pip / 3), fontSize: Math.max(6, Math.round(pip * 0.62)),
        lineHeight: 1, boxShadow: '0 0 0 1.5px var(--mux-surface)',
      }}
    >
      {pip >= 10 ? 'G' : null}
    </span>
  );
}

/** A Copilot pip: the same corner tile as Grok's, with a small square instead of a letter or a GitHub mark. */
export function CopilotPip({ size }: { size: number }) {
  const pip = Math.max(7, Math.round(size * 0.4));
  const inner = Math.max(3, Math.round(pip * 0.38));
  return (
    <span
      aria-hidden
      data-provider-pip="copilot"
      className="absolute flex items-center justify-center rounded-full bg-surface-3"
      style={{
        width: pip, height: pip, right: -Math.round(pip / 3), bottom: -Math.round(pip / 3),
        boxShadow: '0 0 0 1.5px var(--mux-surface)',
      }}
    >
      <span className="bg-text-2" style={{ width: inner, height: inner, borderRadius: 1 }} />
    </span>
  );
}

/** A Codex pip: the same corner tile, with a small diamond instead of a letter or an OpenAI mark. */
export function CodexPip({ size }: { size: number }) {
  const pip = Math.max(7, Math.round(size * 0.4));
  const inner = Math.max(3, Math.round(pip * 0.38));
  return (
    <span
      aria-hidden
      data-provider-pip="codex"
      className="absolute flex items-center justify-center rounded-full bg-surface-3"
      style={{
        width: pip, height: pip, right: -Math.round(pip / 3), bottom: -Math.round(pip / 3),
        boxShadow: '0 0 0 1.5px var(--mux-surface)',
      }}
    >
      <span className="rotate-45 bg-text-2" style={{ width: inner, height: inner, borderRadius: 1 }} />
    </span>
  );
}

export interface AccountChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  account?: AccountLike | null;
  /** `default` (DESIGN §4 AccountChip) or `session` (header "Session account" chip with monogram, caption, ⌘⇧A, up/down chevrons). */
  variant?: 'default' | 'session';
  /** Session variant: shortcut glyph. Default ⌘⇧A. */
  shortcut?: string;
  /** Session variant caption. Default "Session account". */
  caption?: string;
  showChevron?: boolean;
  /** Shown when `account` is missing. */
  placeholder?: string;
}

export const AccountChip = forwardRef<HTMLButtonElement, AccountChipProps>(function AccountChip(
  { account, variant = 'default', shortcut = '⌘⇧A', caption = 'Session account', showChevron = true, placeholder = 'No account', className, type = 'button', ...rest },
  ref,
) {
  const color = account?.color ?? NEUTRAL_ACCOUNT_COLOR;
  if (variant === 'session') {
    return (
      <button
        ref={ref}
        type={type}
        aria-label={`${caption}: ${account?.alias ?? placeholder}`}
        className={cn(
          'group inline-flex h-10 shrink-0 items-center gap-2 rounded-input bg-surface-2 py-[5px] pr-2 pl-[5px] text-left transition-colors duration-150',
          'hover:bg-surface-3 disabled:opacity-50',
          className,
        )}
        style={{ boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 26%, var(--mux-border))` }}
        {...rest}
      >
        {account ? <AccountMonogram account={account} size={22} decorative /> : <span className="size-[22px] rounded-chip bg-surface-3" />}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[9px] leading-none font-semibold tracking-[0.03em] text-text-3">{caption}</span>
          <span className="truncate font-mono text-[11.5px] leading-tight font-medium text-text">{account?.alias ?? placeholder}</span>
        </span>
        {shortcut && <span aria-hidden className="ml-1 text-[10.5px] text-text-4">{shortcut}</span>}
        {showChevron && <ChevronsUpDown aria-hidden size={12} className="text-text-3" />}
      </button>
    );
  }
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-2 rounded-control border border-border bg-surface-2 px-2.5 text-[13px] font-medium text-text',
        'transition-colors duration-150 hover:border-border-strong hover:bg-surface-3 disabled:opacity-50',
        className,
      )}
      {...rest}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className="truncate">{account?.alias ?? placeholder}</span>
      {showChevron && <ChevronDown aria-hidden size={13} className="text-text-3" />}
    </button>
  );
});

export interface AccountLabelProps {
  account?: AccountLike | null;
  className?: string;
  /** Mono alias (default) or UI font. */
  mono?: boolean;
}

/** 7 px dot + alias in text-2 (composer footer "● claude-work"). */
export function AccountLabel({ account, className, mono = true }: AccountLabelProps) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-text-2', mono ? 'font-mono text-[11.5px]' : 'text-[12px]', className)}>
      <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: account?.color ?? NEUTRAL_ACCOUNT_COLOR }} />
      <span className="truncate">{account?.alias ?? '—'}</span>
    </span>
  );
}

export interface AccountTagProps {
  account?: AccountLike | null;
  className?: string;
}

/** C-style inline alias tag: 2 px coloured left bar, then the mono alias on a faint tint (Mission Control cards). */
export function AccountTag({ account, className }: AccountTagProps) {
  const c = account?.color ?? NEUTRAL_ACCOUNT_COLOR;
  return (
    <span
      className={cn('inline-flex h-[18px] max-w-full shrink-0 items-center gap-1.5 overflow-hidden rounded-[4px] pr-1.5 font-mono text-[10.5px] leading-none', className)}
      style={{ backgroundColor: `color-mix(in srgb, ${c} 14%, transparent)`, color: accountText(c) }}
    >
      <span aria-hidden className="h-full w-[2px] shrink-0" style={{ backgroundColor: c }} />
      <span className="truncate">{account?.alias ?? '—'}</span>
    </span>
  );
}
