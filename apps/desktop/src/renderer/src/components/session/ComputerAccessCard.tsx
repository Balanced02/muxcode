// The computer control card (plan §6.2, Direction B sample b-approval): MuxCode's own card, raised by the muxcode-computer server when
// Claude calls request_access (never by the CLI). The head names the app, then which app that is — its bundle id and who signed it —,
// the session, the account and "for this session only"; Claude's
// reason is labelled as Claude's words; a See / Click / Type & keys matrix chooses what Claude may do, preselecting what it asked for; the
// warnings (finance, a shell, any file, an unsigned app) sit under the matrix; a locked line says what stays blocked whatever is chosen;
// Allow names the chosen level. Presentational like PermissionCard: the container owns the chosen level, the keys and the answering.
//
// This version gives View only and Click (Phase C). Full control is drawn, disabled, "Not in this version of MuxCode", and a level above a
// default ceiling says so ("Browsers stop at See"), so the owner sees exactly what is and is not being given. When Click is chosen and
// something stands in the way of clicking — the helper doesn't hold Accessibility yet — the card says so under the matrix, with the one
// button that asks macOS for it, for MuxCode Computer Helper (never MuxCode).

import { Check, Lock, Minus, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { appSignerLabel, levelAtLeast, type ComputerAccessRequest, type ComputerLevel } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import {
  ALLOW_LABEL, LEVEL_COLUMN, LEVEL_NAME, UNSIGNED_TEXT, cardFootnote, cardTitle, clickBlocker, computerCardModel, type CardOption,
} from '../../lib/computer';
import { cn } from '../../lib/cn';
import { useAccount } from '../../state/accountsStore';
import { useComputerState } from '../../state/computerStore';
import { ClickBlockerNote } from '../computer/AccessibilityAction';
import { useSummary } from '../../state/projectsStore';
import { AppIcon } from '../computer/AppIcon';
import { AccountMonogram } from '../ui/Account';
import { ClaudeMark } from '../ui/Surfaces';
import { CardFrame, DecisionButton, useCardAria, type CardSurface, type PermissionCardKeys } from './PermissionCard';

export interface ComputerAccessCardProps {
  request: PermissionRequest & { computer: ComputerAccessRequest };
  conversationId?: string;
  waiting: number;
  busy: boolean;
  variant: CardSurface;
  keys: PermissionCardKeys;
  /** The level the radio shows (the container's; undefined when nothing can be given). */
  level: ComputerLevel | undefined;
  onLevel(level: ComputerLevel): void;
  onAllow(level: ComputerLevel): void;
  onDeny(): void;
  aside?: ReactNode;
}

const GRID = 'grid grid-cols-[minmax(0,1.3fr)_64px_64px_88px_minmax(0,1fr)] items-center';

export function ComputerAccessCard({
  request, conversationId, waiting, busy, variant: surface, keys, level, onLevel, onAllow, onDeny, aside,
}: ComputerAccessCardProps) {
  const req = request.computer;
  const { titleId, root } = useCardAria(surface, 'computer', 'computer-card');
  const matrixId = useId();
  const summary = useSummary(conversationId);
  const account = useAccount(summary?.accountId);
  const model = computerCardModel(req);
  const app = req.app.name;
  const warnings = [...req.warnings, ...(req.unsigned ? [UNSIGNED_TEXT] : [])];
  const inbox = surface === 'inbox';
  // What stands in the way of a click, shown only while Click (or more) is what the owner is about to give.
  const blocker = clickBlocker(useComputerState());
  const clickBlocked = blocker && level !== undefined && levelAtLeast(level, 'click') ? blocker : undefined;

  const onRadioKey = (e: KeyboardEvent<HTMLInputElement>, l: ComputerLevel) => {
    // ↵ on a focused option allows it: the arrows choose, ↵ answers, the way the rest of the card's keys work.
    if (e.key !== 'Enter' || busy) return;
    e.preventDefault();
    e.stopPropagation();
    onAllow(l);
  };

  return (
    <CardFrame surface={surface}>
      <div
        {...root}
        data-app={req.app.bundleId}
        className={cn(
          'relative flex flex-col overflow-hidden rounded-[12px] border border-border-strong bg-tool-card shadow-[0_10px_30px_-14px_rgb(0_0_0/0.55)] light:bg-surface light:shadow-popover',
        )}
      >
        <div className={cn('flex min-w-0 items-center gap-3 border-b border-warning-border bg-warning-soft py-3', inbox ? 'px-5' : 'px-4')}>
          <AppIcon app={req.app} size={34} />
          <div className="min-w-0 flex-1">
            <div id={titleId} className="truncate text-[14.5px] font-semibold text-text">{cardTitle(req.asked, app)}</div>
            {/* Which app this is, whatever it calls itself: a copy of Messages renamed "Build Preview" still reads com.apple.MobileSMS. */}
            <div className="mt-px truncate font-mono text-[11px] text-text-3" data-testid="computer-card-identity">
              {req.app.bundleId} · {appSignerLabel(req.app)}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-text-2">
              {summary && <span className="truncate">{summary.conversation.title}</span>}
              {summary && <span aria-hidden>·</span>}
              {account && <AccountMonogram account={account} size={16} decorative />}
              {account && <span className="font-mono text-[11px]">{account.alias}</span>}
              {account && <span aria-hidden>·</span>}
              <span className="shrink-0">for this session only</span>
            </div>
          </div>
          {waiting > 1 && (
            <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${waiting} requests waiting`}>1 of {waiting}</span>
          )}
          <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-chip border border-warning-border bg-[color-mix(in_srgb,var(--mux-warning)_8%,transparent)] px-2 text-[11.5px] font-semibold text-warning-text">
            <ShieldAlert size={13} aria-hidden />
            Computer control
          </span>
        </div>

        <Section surface={surface} className="flex items-start gap-2.5">
          <ClaudeMark size={20} />
          <div className="min-w-0 flex-1">
            <div className="type-section text-[10px]">In Claude’s words</div>
            <p className="selectable mt-[3px] text-[13px] leading-[1.55] break-words text-transcript" data-testid="computer-card-reason">{req.reason}</p>
          </div>
        </Section>

        <Section surface={surface} className="pt-2.5">
          <div role="radiogroup" aria-labelledby={matrixId}>
            {/* The heads are drawn for the eye; the group is named by the first one (aria-labelledby reads hidden text too) and each
                radio's own label says its level, what it gives and whether Claude asked for it. */}
            <div className={cn(GRID, 'items-end')} aria-hidden>
              <span id={matrixId} className="type-section pr-2 pb-1.5 text-[10px] leading-[1.35] font-bold tracking-[0.07em]">Choose what Claude may do in {app}</span>
              {(['see', 'click', 'type'] as const).map((l) => (
                <span key={l} className="type-section pb-1.5 text-center text-[10px] font-bold tracking-[0.07em]">{LEVEL_COLUMN[l]}</span>
              ))}
              <span />
            </div>
            {model.options.map((o) => (
              <OptionRow
                key={o.level}
                option={o}
                name={`computer-level-${request.requestId}`}
                checked={level === o.level}
                disabled={!o.enabled || busy}
                onChange={() => onLevel(o.level)}
                onKeyDown={(e) => onRadioKey(e, o.level)}
              />
            ))}
          </div>
          {model.ceilingHint && <p className="mt-2 text-[11.5px] text-text-3">{model.ceilingHint}</p>}
          {clickBlocked && <ClickBlockerNote blocker={clickBlocked} testId="computer-card-click-blocked" className="mt-2.5" />}
          {warnings.length > 0 && (
            <ul className="mt-2.5 flex flex-col gap-1.5" aria-label="Warnings" data-testid="computer-card-warnings">
              {warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 rounded-[8px] border border-warning-border bg-warning-soft px-2.5 py-2 text-[12px] leading-snug text-text">
                  <TriangleAlert size={14} aria-hidden className="mt-px shrink-0 text-warning" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section surface={surface} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 bg-inset text-[11.5px] text-text-2" data-testid="computer-card-blocked">
          <Lock size={13} aria-hidden className="text-text-3" />
          <b className="font-semibold text-text">Blocked whatever you choose:</b>
          <span>other apps</span>
          <Dot />
          <span>password fields</span>
          <Dot />
          <span className="inline-flex gap-1">
            {['⌘Q', '⌘Tab', '⌘Space'].map((k) => (
              <kbd key={k} className="rounded-[4px] border border-border bg-surface-2 px-[5px] py-px font-mono text-[10.5px] text-text-2">{k}</kbd>
            ))}
          </span>
          <Dot />
          <span>MuxCode itself</span>
        </Section>

        <Section surface={surface} className="flex flex-wrap items-center gap-2">
          <DecisionButton
            surface={surface}
            variant="primary"
            glyph={keys.allow}
            primaryAction
            disabled={busy || !level}
            onClick={() => level && onAllow(level)}
            data-testid="computer-card-allow"
          >
            {ALLOW_LABEL[level ?? req.asked]}
          </DecisionButton>
          <DecisionButton surface={surface} variant="secondary" glyph={keys.deny} disabled={busy} onClick={onDeny} data-testid="computer-card-deny">
            Deny
          </DecisionButton>
          {aside ? (
            <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-text-4">{aside}</span>
          ) : (
            <p className="ml-auto max-w-[360px] text-right text-[11.5px] leading-[1.45] text-text-3" data-testid="computer-card-footnote">
              {cardFootnote(level, app)}
            </p>
          )}
        </Section>
      </div>
    </CardFrame>
  );
}

function Section({ surface, className, children, ...rest }: { surface: CardSurface; className?: string; children: ReactNode; 'data-testid'?: string }) {
  return (
    <div className={cn('border-t border-border-soft py-3 first:border-t-0', surface === 'inbox' ? 'px-5' : 'px-4', className)} {...rest}>
      {children}
    </div>
  );
}

const Dot = () => <span aria-hidden className="text-text-4">·</span>;

function Yes({ warn }: { warn?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex size-5 items-center justify-center rounded-full',
        warn
          ? 'bg-warning-soft text-warning-text shadow-[inset_0_0_0_1px_var(--mux-warning-border)]'
          : 'bg-success-soft text-success-text shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-success)_30%,transparent)]',
      )}
    >
      <Check size={12} strokeWidth={2.8} />
    </span>
  );
}

function No() {
  return (
    <span className="inline-flex size-5 items-center justify-center text-text-4">
      <Minus size={14} strokeWidth={2} />
    </span>
  );
}

function OptionRow({ option, name, checked, disabled, onChange, onKeyDown }: {
  option: CardOption; name: string; checked: boolean; disabled: boolean; onChange(): void; onKeyDown(e: KeyboardEvent<HTMLInputElement>): void;
}) {
  const { level } = option;
  const rank = level === 'see' ? 0 : level === 'click' ? 1 : 2;
  return (
    <label
      data-testid={`computer-row-${level}`}
      data-checked={checked || undefined}
      data-disabled={!option.enabled || undefined}
      className={cn(
        GRID,
        'mt-1.5 min-h-10 rounded-[9px] border border-border bg-surface py-1 transition-colors duration-150',
        'has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-1 has-[input:focus-visible]:outline-solid',
        checked && 'border-primary bg-[color-mix(in_srgb,var(--mux-primary)_9%,var(--mux-surface))] shadow-[inset_0_0_0_1px_var(--mux-primary)]',
        !option.enabled ? 'opacity-60' : !checked && 'hover:border-border-strong',
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5 pl-3 text-[13px] font-semibold text-text">
        <input
          type="radio"
          name={name}
          value={level}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
          onKeyDown={onKeyDown}
          data-testid={`computer-option-${level}`}
          aria-label={`${LEVEL_NAME[level]}: ${option.note}${option.asked ? '. Claude asked for this' : ''}`}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className={cn(
            'inline-flex size-[15px] shrink-0 items-center justify-center rounded-full border-[1.5px]',
            checked ? 'border-primary' : 'border-input-border',
          )}
        >
          {checked && <span className="size-[7px] rounded-full bg-primary" />}
        </span>
        <span className="truncate">{LEVEL_NAME[level]}</span>
        {option.asked && (
          <span
            data-testid="computer-card-asked"
            className="shrink-0 rounded-[4px] border border-[color-mix(in_srgb,var(--mux-primary)_45%,transparent)] px-[5px] py-[2px] text-[9.5px] leading-none font-bold tracking-[0.05em] text-primary-text uppercase"
          >
            Claude asked
          </span>
        )}
      </span>
      <span aria-hidden className="flex justify-center"><Yes /></span>
      <span aria-hidden className="flex justify-center">{rank >= 1 ? <Yes /> : <No />}</span>
      <span aria-hidden className="flex justify-center">{rank >= 2 ? <Yes warn /> : <No />}</span>
      <span className={cn('line-clamp-2 pr-3 text-[11.5px] leading-[1.3]', option.enabled ? 'text-text-3' : 'text-text-3 italic')} aria-hidden>{option.note}</span>
    </label>
  );
}
