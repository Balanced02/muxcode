// Tones of the inbox (DESIGN §2 tokens only, so light is first-class: fills step darker there, and status text uses the -text tones
// that meet AA on white). One place for the tile, verb and section colours every inbox component uses.

import {
  CircleDot, CirclePlay, ClipboardList, GitCommitHorizontal, Hourglass, MessageCircleQuestion, OctagonAlert, type LucideIcon,
} from 'lucide-react';
import { toolIcon } from '../../session/chat/ToolCard';
import type { InboxItem, InboxKind, InboxSection, RowTone } from '@shared/inbox/model';

export const KIND_TONE: Record<InboxKind, RowTone> = {
  permission: 'warning', plan: 'purple', question: 'primary', limit: 'warning', error: 'error', timeLimit: 'warning', review: 'purple',
  running: 'success', scheduled: 'muted', idle: 'muted',
};

/** Row tiles: a soft fill with a hairline in the same hue. */
export const TILE_TONE: Record<RowTone, string> = {
  warning: 'bg-warning-soft text-warning shadow-[inset_0_0_0_1px_var(--mux-warning-border)]',
  primary: 'bg-primary-soft text-primary shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_30%,transparent)]',
  error: 'bg-error-soft text-error shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-error)_30%,transparent)]',
  purple: 'bg-purple/10 text-purple shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-purple)_30%,transparent)]',
  success: 'bg-success-soft text-success shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-success)_28%,transparent)]',
  muted: 'bg-surface-2 text-text-4 shadow-[inset_0_0_0_1px_var(--mux-border-soft)]',
};

/** Verbs ("Bash", "Question", "Limited"): the -text tones, which light needs for AA. */
export const VERB_TONE: Record<RowTone, string> = {
  warning: 'text-warning-text', primary: 'text-primary-text', error: 'text-error-text', purple: 'text-purple-text', success: 'text-success-text',
  muted: 'text-text-3',
};

/** The card's left bar and the kicker dot. */
export const BAR_TONE: Record<RowTone, string> = {
  warning: 'bg-warning', primary: 'bg-primary', error: 'bg-error', purple: 'bg-purple', success: 'bg-success', muted: 'bg-text-4',
};

export const SECTION_DOT: Record<InboxSection | 'cleared', string> = {
  needs: 'bg-warning', review: 'bg-purple', running: 'bg-success', idle: 'bg-text-4', cleared: 'bg-success',
};

const KIND_ICON: Partial<Record<InboxKind, LucideIcon>> = {
  plan: ClipboardList, question: MessageCircleQuestion, limit: Hourglass, error: OctagonAlert, review: GitCommitHorizontal, running: CirclePlay,
  scheduled: Hourglass, idle: CircleDot,
};

export function itemIcon(item: Pick<InboxItem, 'kind' | 'request'>): LucideIcon {
  if (item.kind === 'permission' && item.request) return toolIcon(item.request.toolName);
  return KIND_ICON[item.kind] ?? CircleDot;
}

/** Section and card labels: 10.5 / 600 / tracked caps in text-3. */
export const CAPS_LABEL = 'text-[10.5px] font-semibold tracking-[0.06em] uppercase text-text-3';
