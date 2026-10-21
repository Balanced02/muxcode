// Permission-mode safety badge (DESIGN §6.1 session header, §4 composer; PERMISSION_SPEC §D). A subtle badge shown wherever a
// session is surfaced (session header, sidebar row, Mission Control card) when it runs in a mode worth flagging: Bypass (error
// tint) or Plan (purple). Every other mode returns null — the resting "Ask" state needs no badge. Pure presentational.

import { ClipboardList, ShieldOff, type LucideProps } from 'lucide-react';
import type { ComponentType } from 'react';
import type { PermissionMode } from '@shared/models';
import { MODE_META } from '@shared/permissionModes';
import { effectiveModeFor, type AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';

export interface PermissionBadgeInfo {
  tone: 'plan' | 'bypass';
  label: string;
  Icon: ComponentType<LucideProps>;
}

/** The badge to show for a mode, or null when the mode is not one that needs flagging (default / acceptEdits / auto / dontAsk). */
export function permissionModeBadge(mode: PermissionMode | undefined): PermissionBadgeInfo | null {
  if (mode === 'plan') return { tone: 'plan', label: MODE_META.plan.title, Icon: ClipboardList };
  if (mode === 'bypassPermissions') return { tone: 'bypass', label: MODE_META.bypassPermissions.title, Icon: ShieldOff };
  return null;
}

const TONE_PILL: Record<PermissionBadgeInfo['tone'], string> = {
  plan: 'border-purple/30 bg-purple/10 text-purple-text',
  bypass: 'border-error/40 bg-error-soft text-error-text',
};
const TONE_ICON: Record<PermissionBadgeInfo['tone'], string> = {
  plan: 'text-purple',
  bypass: 'text-error',
};

export interface PermissionModeBadgeProps {
  mode: PermissionMode | undefined;
  /** The session's agent: a stored mode it lacks runs as Ask (effectiveModeFor), so a Grok session never shows Plan. Default Claude. */
  provider?: AgentProvider;
  /** The mode is optimistic and not yet active — a bypass switch deferred to the next idle boundary (LiveSessionState.permissionModePending). */
  pending?: boolean;
  /** Cramped surfaces (sidebar row, Mission card): a square icon-only chip instead of icon + label. */
  iconOnly?: boolean;
  className?: string;
}

/** Renders the Bypass / Plan badge, or nothing for the other modes. A `pending` badge is muted and says it starts after the task. */
export function PermissionModeBadge({ mode: stored, provider, pending, iconOnly, className }: PermissionModeBadgeProps) {
  const mode = stored && provider ? effectiveModeFor(provider, stored) : stored;
  const badge = permissionModeBadge(mode);
  if (!badge) return null;
  const { tone, label, Icon } = badge;
  // While pending, the badge must NOT claim the mode is active (that is the exact confusion the pending state removes): muted, dashed,
  // and a "starts when the current task finishes" title.
  const title = pending ? `${label} starts when the current task finishes` : `Running in ${label} mode`;
  const pendingCls = pending ? 'opacity-70 [border-style:dashed]' : '';
  if (iconOnly) {
    return (
      <span
        aria-label={pending ? `${label} mode pending` : `${label} mode`}
        title={title}
        data-testid="permission-mode-badge"
        data-mode={mode}
        data-pending={pending || undefined}
        className={cn('inline-flex size-[16px] shrink-0 items-center justify-center rounded-[4px] border', TONE_PILL[tone], pendingCls, className)}
      >
        <Icon size={10} strokeWidth={2.2} aria-hidden className={TONE_ICON[tone]} />
      </span>
    );
  }
  return (
    <span
      title={title}
      data-testid="permission-mode-badge"
      data-mode={mode}
      data-pending={pending || undefined}
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-1 rounded-chip border px-1.5 text-[10.5px] font-semibold whitespace-nowrap',
        TONE_PILL[tone],
        pendingCls,
        className,
      )}
    >
      <Icon size={10} strokeWidth={2.2} aria-hidden className={TONE_ICON[tone]} />
      {label}
    </span>
  );
}
