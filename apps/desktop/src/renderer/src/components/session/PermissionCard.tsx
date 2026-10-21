// The permission card itself (DESIGN §6.1; §6.8 Inbox): the generic tool card (tool + target, the command or diff preview, Allow / the
// request's own suggestions / Deny) or, for ExitPlanMode, the plan card (PERMISSION_SPEC §C). Presentational: PermissionPrompt (the
// session, ↵ / esc) and Mission Control's inbox (a / ⇧A / d) own the keys and the answering; both build decisions with
// permissionDecisions.ts, so the card is the same card on both surfaces. A request the CLI marks default_to_no (TF 5.5) is drawn the
// CLI's way: Deny first and the default, the approving buttons not primary and without a key.
//
// A Grok request (DESIGN §6.22) asks "Allow Grok to use Write?" (or its subagent), offers Allow for this session only for a session-scoped
// option (grok design D27), and — since Grok's deny ends the whole turn (denyEndsTurn, TF 10.5) — says so under its buttons; the note
// typed below goes as the next message (D26).

import { ClipboardList, ShieldAlert } from 'lucide-react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { ComputerAccessRequest, ComputerLevel } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import { computerCardModel } from '../../lib/computer';
import { cn } from '../../lib/cn';
import type { PermissionDecision } from '../../state/sessionStore';
import { Button, type ButtonProps } from '../ui/Button';
import { DiffView } from '../ui/DiffView';
import { ButtonKey, ariaKeyShortcuts } from '../ui/Kbd';
import { Markdown } from '../ui/Markdown';
import { TOOL_TARGET_TONE, TOOL_VERB_TONE, toolIcon } from './chat/ToolCard';
import { EDIT_TOOLS, editHunks, hunksToPatch, inputOf, relativePath, toolTarget } from './chat/toolInfo';
import {
  APPROVE_ASK, APPROVE_AUTO_ACCEPT, allowDecision, alwaysAllowDecision, alwaysAllowHint, alwaysAllowLabel, computerAllowDecision, denyDecision,
  requestDetail, requestTitle,
} from './permissionDecisions';
import { ComputerAccessCard } from './ComputerAccessCard';
import { EXIT_PLAN_MODE, asToolItem, denyEndsTurnLine, oneKeyApprove, requestTarget, requestVerb } from '@shared/permissionRequest';

/** A command preview is for reading, not for a heredoc of a whole file. */
const COMMAND_PREVIEW_CHARS = 4_000;

export type CardSurface = 'session' | 'inbox';

export interface PermissionCardKeys {
  /** Absent on a request that is never approved by one key (oneKeyApprove, TF 5.5 default_to_no). */
  allow?: string;
  always?: string;
  deny: string;
  approveAsk?: string;
  keepPlanning?: string;
}

export interface PermissionCardProps {
  request: PermissionRequest;
  /** Requests waiting in total (shows "1 of N" when more than one). */
  waiting: number;
  busy: boolean;
  cwd?: string;
  /** The plan Claude wrote before ExitPlanMode (latestAssistantText); '' when none. */
  planText: string;
  /** `session`: above the composer, an alertdialog (today's DOM). `inbox`: a group inside Mission Control's detail pane. */
  variant: CardSurface;
  keys: PermissionCardKeys;
  onDecide(decision: PermissionDecision): void;
  onKeepPlanning(): void;
  /** Right end of the button row (the inbox's "then the next item"). */
  aside?: ReactNode;
  diffMaxHeight?: number;
  /** The session the request belongs to: the computer card names it and its account. */
  conversationId?: string;
  /** A computer card's chosen level (the container's, so its keys allow the same level); the card keeps its own when absent. */
  computerLevel?: ComputerLevel;
  onComputerLevel?(level: ComputerLevel): void;
  /** The agent the session runs on: a Grok card asks "Allow Grok to use …?" and names a subagent's request. Default Claude. */
  provider?: AgentProvider;
  /**
   * What a deny carries on a request whose deny ends the turn (denyEndsTurn, Grok): the session's composer draft, which main sends as the
   * next message (grok design D26). Undefined where the card has no note of its own (the inbox, whose reply box sends one).
   */
  denyNote?: string;
}

export function PermissionCard(props: PermissionCardProps) {
  if (props.request.computer) return <ComputerPermissionCard {...props} request={props.request as ComputerRequest} />;
  return props.request.toolName === EXIT_PLAN_MODE ? <PlanCard {...props} /> : <ToolPermissionCard {...props} />;
}

type ComputerRequest = PermissionRequest & { computer: ComputerAccessRequest };

/** MuxCode's own computer control card (plan §6.2): answered with exactly one of the request's grant suggestions, never a plain allow. */
function ComputerPermissionCard({ request, computerLevel, onComputerLevel, onDecide, ...props }: PermissionCardProps & { request: ComputerRequest }) {
  const initial = useMemo(() => computerCardModel(request.computer).initial, [request]);
  const [own, setOwn] = useState<{ requestId: string; level: ComputerLevel }>();
  const level = computerLevel ?? (own?.requestId === request.requestId ? own.level : initial);
  return (
    <ComputerAccessCard
      request={request}
      conversationId={props.conversationId}
      waiting={props.waiting}
      busy={props.busy}
      variant={props.variant}
      keys={props.keys}
      level={level}
      onLevel={(l) => (onComputerLevel ? onComputerLevel(l) : setOwn({ requestId: request.requestId, level: l }))}
      onAllow={(l) => onDecide(computerAllowDecision(request, l))}
      onDeny={() => onDecide(denyDecision())}
      aside={props.aside}
    />
  );
}

/** The session card sits in a centred column above the composer; the inbox card is a block of the detail pane. */
export function CardFrame({ surface, children }: { surface: CardSurface; children: ReactNode }) {
  if (surface === 'inbox') return <>{children}</>;
  return (
    <div className="mx-auto w-full max-w-[832px] shrink-0 px-4 pb-2" data-testid="permission-prompt">
      {children}
    </div>
  );
}

/**
 * Role and label wiring: the session card is an alertdialog labelled by #permission-title (unchanged); the inbox card is a group, so
 * it never blocks R3 Esc-back the way an open dialog must (lib/shortcuts OPEN_LAYER_SELECTOR).
 */
export function useCardAria(surface: CardSurface, kind: string, sessionTestId?: string) {
  const id = useId();
  const titleId = surface === 'session' ? 'permission-title' : id;
  const root = surface === 'session'
    ? { role: 'alertdialog' as const, 'aria-modal': false, 'aria-labelledby': titleId, 'data-testid': sessionTestId }
    : { role: 'group' as const, 'aria-labelledby': titleId, 'data-testid': 'inbox-action-card', 'data-kind': kind };
  return { titleId, root };
}

/** Light: a white card lifted by the soft two-layer popover shadow (a black 40 % drop reads as a smudge on white). */
export const CARD_SURFACE =
  'relative flex flex-col overflow-hidden rounded-card border border-border bg-tool-card shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)] light:bg-surface light:shadow-popover';
export const CARD_PADDING: Record<CardSurface, string> = { session: 'py-2.5 pr-3 pl-4', inbox: 'py-3.5 pr-4 pl-5' };
export const CARD_TITLE: Record<CardSurface, string> = { session: 'text-[13px]', inbox: 'text-[14px]' };

export interface DecisionButtonProps extends ButtonProps {
  surface: CardSurface;
  /** The key that answers it: plain glyph in the session (↵ / esc), a key cap in the inbox (a / d). Announced as aria-keyshortcuts. */
  glyph?: string;
  /** The control ↵ on a queue row focuses (the inbox's "go to the card"). */
  primaryAction?: boolean;
}

export function DecisionButton({ surface, glyph, primaryAction, children, variant, ...rest }: DecisionButtonProps) {
  const inbox = surface === 'inbox';
  return (
    <Button
      variant={variant}
      size={inbox ? 'md' : 'sm'}
      shortcut={inbox ? undefined : glyph}
      aria-keyshortcuts={glyph ? ariaKeyShortcuts(glyph) : undefined}
      data-inbox-primary={inbox && primaryAction ? '' : undefined}
      {...rest}
    >
      {children}
      {inbox && glyph && <ButtonKey onPrimary={variant === 'primary'}>{glyph}</ButtonKey>}
    </Button>
  );
}

/** Under a default_to_no request's buttons (TF 5.5): why Allow has no key and Deny comes first. */
export const DELIBERATE_NOTE = 'Claude Code asks you to confirm this one deliberately.';

function DeliberateNote() {
  return <p className="text-[11.5px] leading-snug text-text-3" data-testid="permission-deliberate">{DELIBERATE_NOTE}</p>;
}

function PlanCard({ request, waiting, busy, planText, variant: surface, keys, onDecide, onKeepPlanning, aside }: PermissionCardProps) {
  const { titleId, root } = useCardAria(surface, 'plan', 'plan-card');
  // default_to_no (TF 5.5; no plan has been seen carrying it): Keep planning first and the default, no approval on a key.
  const deliberate = !oneKeyApprove(request);
  const keepPlanningButton = (
    <DecisionButton surface={surface} variant={deliberate ? 'secondary' : 'ghost'} glyph={keys.keepPlanning} primaryAction={deliberate} disabled={busy} onClick={onKeepPlanning} data-testid="plan-keep-planning">
      Keep planning
    </DecisionButton>
  );
  return (
    <CardFrame surface={surface}>
      <div {...root} className={cn(CARD_SURFACE, 'gap-2.5', CARD_PADDING[surface])}>
        <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-purple" />
        <div className="flex min-w-0 items-center gap-2">
          <ClipboardList size={14} aria-hidden className="shrink-0 text-purple" />
          <span id={titleId} className={cn('min-w-0 flex-1 truncate font-semibold text-text', CARD_TITLE[surface])}>
            {request.title?.trim() || 'Claude has a plan ready'}
          </span>
          {waiting > 1 && (
            <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${waiting} requests waiting`}>
              1 of {waiting}
            </span>
          )}
        </div>

        {planText ? (
          <div className="max-h-[300px] overflow-y-auto rounded-[8px] border border-border-soft bg-surface px-3 py-2 light:bg-surface-2" data-testid="plan-body">
            <Markdown className="text-[12.5px] leading-[1.6]">{planText}</Markdown>
          </div>
        ) : (
          <p className="text-[12px] leading-snug text-text-2">Claude is ready to start. Approve the plan to let it act, or keep planning to refine it.</p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {deliberate && keepPlanningButton}
          <DecisionButton surface={surface} variant={deliberate ? 'secondary' : 'primary'} glyph={deliberate ? undefined : keys.allow} primaryAction={!deliberate} disabled={busy} onClick={() => onDecide(APPROVE_AUTO_ACCEPT)} data-testid="plan-approve-auto">
            Approve &amp; auto-accept edits
          </DecisionButton>
          <DecisionButton surface={surface} variant="secondary" glyph={deliberate ? undefined : keys.approveAsk} disabled={busy} onClick={() => onDecide(APPROVE_ASK)} data-testid="plan-approve-ask">
            Approve &amp; ask before edits
          </DecisionButton>
          {!deliberate && keepPlanningButton}
          {aside && <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-text-4">{aside}</span>}
        </div>
        {deliberate && <DeliberateNote />}
      </div>
    </CardFrame>
  );
}

function ToolPermissionCard({ request, waiting, busy, cwd, variant: surface, keys, onDecide, aside, diffMaxHeight = 260, provider = 'claude', denyNote }: PermissionCardProps) {
  const { titleId, root } = useCardAria(surface, 'permission');
  const tool = useMemo(() => asToolItem(request), [request]);
  const Icon = toolIcon(request.toolName);
  const input = inputOf(tool);
  const isEdit = EDIT_TOOLS.has(request.toolName);
  const command = request.toolName === 'Bash' && typeof input.command === 'string' ? input.command : '';
  const verb = requestVerb(request);
  const title = requestTitle(request, provider);
  const detail = requestDetail(request);
  const always = alwaysAllowDecision(request);
  const alwaysLabel = alwaysAllowLabel(request);
  const alwaysHint = alwaysAllowHint(request);
  // Grok's deny ends the turn (TF 10.5): the deny carries the note typed below, which main sends next, and the card says so.
  const endsTurn = request.denyEndsTurn === true;
  const noteState = denyNote === undefined ? 'none' : denyNote.trim() ? 'typed' : 'empty';
  // default_to_no (TF 5.5): Deny first and the default (↵ on a queue row focuses it), Allow neither primary nor on a key.
  const deliberate = !oneKeyApprove(request);
  const preview = command.length > COMMAND_PREVIEW_CHARS ? `${command.slice(0, COMMAND_PREVIEW_CHARS)}\n…` : command;
  // The inbox decides from this card alone, with no transcript above it: a command is always shown as the command (the triage
  // sample's "$ npm run …" block, in place of the verb + target row). The session keeps a short one on the target row.
  const inboxCommand = surface === 'inbox' && command !== '';
  const denyButton = (
    <DecisionButton surface={surface} variant={deliberate ? 'secondary' : 'ghost'} glyph={keys.deny} primaryAction={deliberate} disabled={busy} onClick={() => onDecide(denyDecision(endsTurn ? denyNote : undefined))} data-testid={surface === 'inbox' ? 'inbox-deny' : undefined}>
      Deny
    </DecisionButton>
  );

  return (
    <CardFrame surface={surface}>
      <div {...root} className={cn(CARD_SURFACE, 'gap-2.5', CARD_PADDING[surface])}>
        <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-warning" />
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert size={14} aria-hidden className="shrink-0 text-warning" />
          <span id={titleId} className={cn('min-w-0 flex-1 truncate font-semibold text-text', CARD_TITLE[surface])}>{title}</span>
          {waiting > 1 && (
            <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${waiting} requests waiting`}>
              1 of {waiting}
            </span>
          )}
        </div>

        {inboxCommand ? (
          <pre
            className="selectable max-h-[160px] overflow-auto rounded-[8px] border border-border-soft bg-terminal px-3 py-2 font-mono text-[12.5px] leading-[20px] whitespace-pre-wrap break-words text-text light:border-border"
            data-testid="permission-command"
          >
            <span aria-hidden className="text-text-4 select-none">$ </span>
            {preview}
          </pre>
        ) : (
          <div className="flex h-[22px] min-w-0 items-center gap-2">
            <Icon size={12} aria-hidden className="shrink-0 text-text-3" />
            <span className={cn('shrink-0 text-[11.5px] font-semibold', TOOL_VERB_TONE)}>{verb}</span>
            {/* A blocked path inside the project reads relative, like the tool rows (an absolute temp or home path truncates away the file name). */}
            <span className={cn('min-w-0 flex-1 truncate font-mono text-[11px]', TOOL_TARGET_TONE)} title={request.blockedPath ?? toolTarget(tool, cwd)}>
              {requestTarget(request, cwd)}
            </span>
          </div>
        )}
        {detail && <p className={cn('text-[12px] leading-snug text-text-2', !inboxCommand && '-mt-1')}>{detail}</p>}

        {/* Files a call names (an agent browser upload): every path in full, one per line — the target row would truncate all but the first. */}
        {request.paths && request.paths.length > 0 && (
          <ul
            aria-label="Files"
            className="selectable flex max-h-[96px] flex-col gap-0.5 overflow-auto rounded-[7px] border border-border-soft bg-terminal px-2.5 py-1.5 font-mono text-[11px] leading-[16px] break-all text-text-2"
          >
            {request.paths.map((p, i) => <li key={`${p}-${i}`}>{relativePath(p, cwd)}</li>)}
          </ul>
        )}

        {isEdit && <DiffView path={toolTarget(tool, cwd)} patch={hunksToPatch(editHunks(tool))} collapseAfter={8} maxHeight={diffMaxHeight} />}
        {!inboxCommand && (command.includes('\n') || command.length > 80) ? (
          <pre className="selectable max-h-[132px] overflow-auto rounded-[7px] border border-border-soft bg-terminal px-2.5 py-1.5 font-mono text-[11.5px] leading-[18px] whitespace-pre-wrap break-words text-text-2">
            {preview}
          </pre>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {deliberate && denyButton}
          <DecisionButton surface={surface} variant={deliberate ? 'secondary' : 'primary'} glyph={deliberate ? undefined : keys.allow} primaryAction={!deliberate} disabled={busy} onClick={() => onDecide(allowDecision())} data-testid={surface === 'inbox' ? 'inbox-allow' : undefined}>
            Allow
          </DecisionButton>
          {always && alwaysLabel && (
            <DecisionButton
              surface={surface} variant="secondary" glyph={deliberate ? undefined : keys.always} disabled={busy} onClick={() => onDecide(always)}
              title={alwaysHint} data-testid={surface === 'inbox' ? 'inbox-always' : 'permission-always'}
            >
              {alwaysLabel}
            </DecisionButton>
          )}
          {!deliberate && denyButton}
          {aside && <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-text-4">{aside}</span>}
        </div>
        {deliberate && <DeliberateNote />}
        {endsTurn && (
          <p className={cn('text-[11.5px] leading-snug', noteState === 'typed' ? 'text-warning-text' : 'text-text-3')} data-testid="permission-deny-ends-turn" aria-live="polite">
            {/* Only Grok's deny ends the turn today, so a card that was not told its provider still names Grok (the line's default). */}
            {denyEndsTurnLine({ ...(PROVIDER_CAPS[provider].denyEndsTurn ? { agent: PROVIDER_CAPS[provider].name } : {}), note: noteState })}
          </p>
        )}
      </div>
    </CardFrame>
  );
}
