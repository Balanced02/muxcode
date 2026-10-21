// The selected item's header (DESIGN §6.8 Inbox): "NEEDS YOU · PERMISSION" with the pager (k ˄ 1 of 5 ˅ j), the session title, "Open
// session o" and a menu of what else exists (copy the resume command; dismiss an error), then project · branch · account · mode ·
// "waiting 6m" (omitted when unknown). When the request was answered somewhere else, it says so here instead of moving on.

import { AppWindow, ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp, Clock, Copy, Ellipsis, GitBranch, Info, Shield, X } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import type { Account, PermissionMode } from '@shared/models';
import { MODE_META } from '@shared/permissionModes';
import { cn } from '../../../lib/cn';
import { AccountTag } from '../../ui/Account';
import { Button } from '../../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../ui/DropdownMenu';
import { ButtonKey, ariaKeyShortcuts } from '../../ui/Kbd';
import { Tooltip } from '../../ui/Tooltip';
import { PermissionModeBadge, permissionModeBadge } from '../../session/PermissionModeBadge';
import { providerOfSession } from '../../../lib/provider';
import { GROK_NO_TERMINAL, PROVIDER_CAPS, effectiveModeFor } from '@shared/providers';
import { KIND_LABEL, SECTION_LABEL, type InboxItem } from '@shared/inbox/model';
import { BAR_TONE, CAPS_LABEL, KIND_TONE } from './inboxStyles';
import { useIsPopped, useSessionHost } from '../../../state/windowsStore';
import { OwnWindowBadge } from '../../windows/OwnWindowBadge';

export interface DetailHeaderProps {
  item: InboxItem;
  titleId: string;
  titleRef: Ref<HTMLHeadingElement>;
  projectName: string;
  account?: Account;
  waiting?: string;
  position?: { index: number; of: number };
  /** An external resolution note ("This request is no longer waiting."). */
  note?: string;
  onDismissNote(): void;
  onPrev(): void;
  onNext(): void;
  onOpen(): void;
  onCopyResume(): void;
  onDismissError?(): void;
  /** One-pane widths: back to the queue. */
  onBackToQueue?(): void;
}

function PagerButton({ label, glyph, onClick, children }: { label: string; glyph: string; onClick(): void; children: ReactNode }) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={ariaKeyShortcuts(glyph)}
        onClick={onClick}
        className="inline-flex h-[22px] items-center gap-1 rounded-chip border border-border-soft pr-[5px] pl-1 text-text-3 transition-colors duration-150 hover:border-border hover:bg-surface-2 hover:text-text-2 light:border-border"
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function ModeChip({ mode, pending }: { mode: PermissionMode; pending?: boolean }) {
  if (permissionModeBadge(mode)) return <PermissionModeBadge mode={mode} pending={pending} />;
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-[5px] rounded-chip border border-border bg-surface-2 px-[7px] text-[11px] font-medium text-text-2" data-testid="inbox-mode">
      <Shield size={11} aria-hidden />
      {MODE_META[mode]?.title ?? mode}
    </span>
  );
}

/**
 * One item of the project · branch · account · waiting row. Its "•" sits in the 23 px before it (10 + 3 px dot + 10, the row's rhythm);
 * the row pulls itself 23 px left inside an overflow-hidden frame, so the dot of whichever item starts a line falls outside it and is
 * clipped. A row that wraps at a narrow detail pane (DESIGN §6.8 Inbox, one pane from 520 px) never ends or begins with a stray "•".
 */
const META_ITEM =
  'relative inline-flex min-w-0 items-center pl-[23px] before:absolute before:top-1/2 before:left-[10px] before:size-[3px] before:-translate-y-1/2 before:rounded-full before:bg-text-4';

export function DetailHeader({
  item, titleId, titleRef, projectName, account, waiting, position, note, onDismissNote, onPrev, onNext, onOpen, onCopyResume, onDismissError, onBackToQueue,
}: DetailHeaderProps) {
  const c = item.summary.conversation;
  const provider = providerOfSession(item.live, c, account);
  const mode = effectiveModeFor(provider, item.live?.permissionMode ?? c.permissionMode);
  // A Grok session has no resume command (GROK_NO_TERMINAL): the item stays, greyed, saying why.
  const resumeOff = PROVIDER_CAPS[provider].terminalCommand ? undefined : GROK_NO_TERMINAL;
  // Out in a window of its own (DESIGN §6.20): "Open session" is "Show window" (it raises that window), and the row says where it is.
  const popped = useSessionHost(item.conversationId) === 'elsewhere';
  // Elsewhere is its own window, or its project's (DESIGN §6.21).
  const ownWindow = useIsPopped(item.conversationId);
  return (
    <div className="flex flex-col">
      {onBackToQueue && (
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBackToQueue} aria-label="Back to the queue" className="-ml-2 mb-2 self-start" data-testid="inbox-back-to-queue">
          Queue
        </Button>
      )}
      <div className="flex h-[22px] items-center gap-2">
        <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', BAR_TONE[KIND_TONE[item.kind]])} />
        <span className={CAPS_LABEL} data-testid="inbox-kicker">
          {SECTION_LABEL[item.section]}{item.kind !== item.section && item.kind !== 'review' ? ` · ${KIND_LABEL[item.kind]}` : ''}
        </span>
        <div className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-text-3">
          <PagerButton label="Previous item (k)" glyph="k" onClick={onPrev}>
            <ButtonKey>k</ButtonKey>
            <ChevronUp size={13} aria-hidden />
          </PagerButton>
          {position && <span className="tabular" data-testid="inbox-position">{position.index} of {position.of}</span>}
          <PagerButton label="Next item (j)" glyph="j" onClick={onNext}>
            <ChevronDown size={13} aria-hidden />
            <ButtonKey>j</ButtonKey>
          </PagerButton>
        </div>
      </div>
      <div className="mt-2 flex min-w-0 items-center gap-3">
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="min-w-0 truncate text-[21px] font-semibold tracking-[-0.01em] text-text outline-none" data-testid="inbox-detail-title">
          {c.title}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="secondary" size="sm" icon={popped ? AppWindow : ArrowUpRight} onClick={onOpen} aria-keyshortcuts="O" data-testid="inbox-open-session">
            {popped ? 'Show window' : 'Open session'}
            <ButtonKey>o</ButtonKey>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More actions"
                className="flex size-7 items-center justify-center rounded-control border border-border bg-surface-2 text-text-2 transition-colors duration-150 hover:border-border-strong hover:text-text"
                data-testid="inbox-more"
              >
                <Ellipsis size={15} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[200px]">
              <DropdownMenuItem icon={Copy} disabled={!!resumeOff} description={resumeOff} onSelect={onCopyResume}>Copy resume command</DropdownMenuItem>
              {onDismissError && <DropdownMenuItem icon={X} onSelect={onDismissError}>Dismiss</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="mt-[9px] min-w-0 overflow-hidden">
        <div className="-ml-[23px] flex min-w-0 flex-wrap items-center gap-y-1.5 text-[12px] text-text-2">
          <span className={cn(META_ITEM, 'shrink-0')}>{projectName}</span>
          {item.summary.branch && (
            <span className={cn(META_ITEM, 'gap-[5px] font-mono text-[11.5px]')} data-testid="inbox-branch">
              <GitBranch size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{item.summary.branch}</span>
            </span>
          )}
          <span className={cn(META_ITEM, 'shrink-0 gap-2.5')}>
            {account ? <AccountTag account={account} className="h-5 text-[11px]" /> : <span className="text-text-4">no account</span>}
            <ModeChip mode={mode} pending={item.live?.permissionModePending} />
          </span>
          {waiting && (
            <span className={cn(META_ITEM, 'shrink-0 gap-[5px] text-warning-text')} data-testid="inbox-waiting">
              <Clock size={12} aria-hidden />
              {waiting}
            </span>
          )}
          {popped && (
            <span className={cn(META_ITEM, 'shrink-0')}>
              <OwnWindowBadge {...(ownWindow ? {} : { label: 'In its project’s window' })} />
            </span>
          )}
        </div>
      </div>
      {note && (
        <div role="note" className="mt-3 flex items-center gap-2 rounded-control border border-border bg-surface-2 px-3 py-2 text-[12px] text-text-2" data-testid="inbox-gone-note">
          <Info size={13} aria-hidden className="shrink-0 text-text-3" />
          <span className="min-w-0 flex-1">{note}</span>
          <button type="button" aria-label="Dismiss note" onClick={onDismissNote} className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-3 hover:bg-surface-3 hover:text-text">
            <X size={12} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
