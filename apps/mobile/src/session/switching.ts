// Continuing a session on another account, from the sofa (DESIGN §6.3, docs/REMOTE.md §8 phase 5).
//
// This is the reason the app exists: an account hits its limit at nine in the evening, and the owner should be able to move the
// session onto another one without getting up. The Mac does all the thinking — `conversations.previewSwitch` and
// `handoffPreview` come back with the warnings, the organisation crossing and the recommended mode already computed — so this
// module never re-derives any of it. What it does is turn that preview into the four things a sheet needs: the stage it is in,
// the lines to show, whether Continue is allowed, and what the acknowledgement says.
//
// **Shown honestly** means two things in particular. The warnings are the Mac's own strings, not a summary of them. And an
// organisation boundary is never quietly crossed: the tick box names the target's organisation and says what is about to be
// sent to it, because `continueOn` refuses without `acknowledgeCrossOrg` and a phone must not learn that by failing. A move to or from
// Grok (ARCHITECTURE §2e) offers only the modes the pair can take — Full history stays listed, with why it can't — and always asks for
// the tick, which then names the other company.
//
// Pure TypeScript: no React, no React Native.

import { accountAvailability, orgLabel } from '@shared/accounts';
import { plural } from '@shared/format';
import {
  availableHandoffMode, crossProviderAckDetail, handoffModeUnavailableReason, handoffUnavailable, PROVIDER_CAPS, providerOf, summaryOnlyHandoff,
} from '@shared/providers';
import type {
  Account, AccountId, AccountUsageState, ContextItemKey, HandoffMode, HandoffPackage, HandoffPreview, HandoffSections, RankedCandidate,
  SwitchPreview,
} from '@shared/models';

/** Where the switch flow is. One value, so a sheet cannot show a preview and a spinner at once. */
export type SwitchStage =
  | { kind: 'idle' }
  /** The owner picked a target; `previewSwitch` (then `handoffPreview`) is in flight. */
  | { kind: 'loading'; toAccountId: AccountId }
  | { kind: 'failed'; toAccountId: AccountId; message: string }
  | { kind: 'ready'; toAccountId: AccountId; preview: SwitchPreview | HandoffPreview }
  /** `continueOn` is running. It restarts the session on the other account, so it is not instant and must not look it. */
  | { kind: 'continuing'; toAccountId: AccountId }
  | { kind: 'done'; toAccountId: AccountId };

/**
 * The flow as the sheet holds it: the stage, and the notice's tick — which belongs to the target on screen. Picking a target (again)
 * and going Back both start unticked, so a tick given for one account is never shown, or sent, for the next: the one thing in this
 * flow that must never be sticky, and for a change of provider the consent every such move needs (ARCHITECTURE §5.16, R6).
 */
export interface SwitchFlow {
  stage: SwitchStage;
  acknowledged: boolean;
}

export type SwitchFlowEvent =
  /** The sheet opened, or the owner went Back to the list. */
  | { type: 'open' | 'back' }
  | { type: 'choose'; toAccountId: AccountId }
  | { type: 'previewed'; toAccountId: AccountId; preview: SwitchPreview | HandoffPreview }
  | { type: 'failed'; toAccountId: AccountId; message: string }
  | { type: 'acknowledge'; on: boolean }
  | { type: 'continuing' }
  /** `continueOn` refused: the same screen again, with the tick the owner gave on it. */
  | { type: 'refused'; toAccountId: AccountId; preview: SwitchPreview | HandoffPreview }
  | { type: 'done'; toAccountId: AccountId };

export const SWITCH_FLOW_START: SwitchFlow = { stage: { kind: 'idle' }, acknowledged: false };

/** The sheet's reducer. An answer for a target the owner has since left (Back, another pick) changes nothing. */
export function switchFlow(flow: SwitchFlow, e: SwitchFlowEvent): SwitchFlow {
  const at = (kind: SwitchStage['kind'], toAccountId: AccountId) =>
    flow.stage.kind === kind && flow.stage.kind !== 'idle' && flow.stage.toAccountId === toAccountId;
  switch (e.type) {
    case 'open':
    case 'back':
      return SWITCH_FLOW_START;
    case 'choose':
      return { stage: { kind: 'loading', toAccountId: e.toAccountId }, acknowledged: false };
    case 'previewed':
      return at('loading', e.toAccountId) ? { stage: { kind: 'ready', toAccountId: e.toAccountId, preview: e.preview }, acknowledged: false } : flow;
    case 'failed':
      return at('loading', e.toAccountId) ? { stage: { kind: 'failed', toAccountId: e.toAccountId, message: e.message }, acknowledged: false } : flow;
    case 'acknowledge':
      return flow.stage.kind === 'ready' ? { ...flow, acknowledged: e.on } : flow;
    case 'continuing':
      return flow.stage.kind === 'ready' ? { ...flow, stage: { kind: 'continuing', toAccountId: flow.stage.toAccountId } } : flow;
    case 'refused':
      return at('continuing', e.toAccountId) ? { ...flow, stage: { kind: 'ready', toAccountId: e.toAccountId, preview: e.preview } } : flow;
    case 'done':
      return at('continuing', e.toAccountId) ? { stage: { kind: 'done', toAccountId: e.toAccountId }, acknowledged: false } : flow;
  }
}

/** The line under a row that can only take a summary or a clean start (DESIGN §6.3). */
export const SUMMARY_ONLY_ROW = "Summary only: the whole conversation can't move to this account";

/**
 * What a row of "Run this session with" (canvas s08) says under the account, and whether it is a choice at all. A handoff to or from
 * Grok only while the Mac runs Grok sessions (ARCHITECTURE §2e): otherwise the Mac refuses it, so it is no choice. Then the Mac's
 * reason a candidate can't take the session now (`usage.rankFor`); else, for a move that carries a summary or nothing, that it does.
 * A good candidate's reason is the row's accessibility hint, not a line; the current account says nothing.
 */
export function switchRowReason(
  a: Account, ctx: { from?: Account; current: boolean; rank?: RankedCandidate; grokSessions: boolean; copilotSessions?: boolean; codexSessions?: boolean },
): { reason?: string; unavailable?: true } {
  if (ctx.current) return {};
  const grok = handoffUnavailable(ctx.from, a, ctx.grokSessions, ctx.copilotSessions === true, ctx.codexSessions === true);
  if (grok) return { reason: grok, unavailable: true };
  if (ctx.rank?.eligible === false && ctx.rank.reason) return { reason: ctx.rank.reason };
  return summaryOnlyHandoff(providerOf(ctx.from), providerOf(a)) ? { reason: SUMMARY_ONLY_ROW } : {};
}

/** A preview that carries a handoff package is a `HandoffPreview`, and only then is "continue with a summary" offered. */
export function isHandoffPreview(p: SwitchPreview | HandoffPreview | undefined): p is HandoffPreview {
  return !!p && 'package' in p && 'recommendedMode' in p;
}

export interface SwitchContext {
  /** The target, as the catalogue knows it. Absent when it has gone (a revoked account, a stale preview). */
  target?: Account;
  targetUsage?: AccountUsageState;
  /** The account the session runs on now, for the acknowledgement's "…and… belong to different organisations". */
  from?: Account;
  /** `settings.confirmCrossOrgSwitch`. Only `false` turns the acknowledgement off (ARCHITECTURE §0 rule 7) — never for a change of provider. */
  confirmCrossOrgSwitch?: boolean;
  /** The owner has ticked the organisation notice. */
  acknowledged?: boolean;
  /** The Mac runs Grok sessions (RemoteCatalogue.grokSessions): without them a Grok side is no choice, as the Mac refuses it. */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (RemoteCatalogue.copilotSessions). Absent is off, as grokSessions is. */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (RemoteCatalogue.codexSessions). Absent is off, as grokSessions is. */
  codexSessions?: boolean;
  now?: number;
}

/** What the sheet renders for a loaded preview. */
export interface SwitchView {
  /** The Mac's own warning lines, verbatim. The organisation crossing is left out while the acknowledgement says it instead. */
  warnings: string[];
  /** The organisation notice must be ticked before Continue. */
  needsAck: boolean;
  /** The tick box's label — it names the target's organisation, and what a given mode actually sends there. */
  ackLabel: string;
  ackDetail: string;
  /** Why Continue is unavailable, or null. */
  blocker: string | null;
  /** The modes worth offering. `summary` only when the preview carries a package to summarise. */
  modes: SwitchModeOption[];
  /** `HandoffPreview.recommendedMode`, or 'full_history' for a plain switch preview. */
  recommended: HandoffMode;
}

export interface SwitchModeOption {
  value: HandoffMode;
  title: string;
  description: string;
  recommended: boolean;
  /** Why this way can't be taken (a pair involving Grok has no full history): the row explains rather than disappears. */
  unavailable?: string;
}

/**
 * A cross-organisation continuation needs the tick unless the owner turned the confirmation off. A change of provider always does
 * (`crossesProvider`: what the handoff carries goes to another company, ARCHITECTURE §2e).
 */
export function requiresCrossOrgAck(preview: SwitchPreview | undefined, ctx: SwitchContext): boolean {
  return !!preview?.crossesProvider || (!!preview?.crossesOrgBoundary && ctx.confirmCrossOrgSwitch !== false);
}

/**
 * Why `mode` can't be taken for this move, or undefined: the Mac's own `unavailableModes`, else the shared rule for the two accounts'
 * providers (a Mac that sends none and still offers a Grok side) — the Mac refuses it either way, so a stale pick never reaches it.
 */
export function modeUnavailable(mode: HandoffMode, preview: SwitchPreview | undefined, ctx: Pick<SwitchContext, 'target' | 'from'>): string | undefined {
  const own = preview?.unavailableModes?.[mode];
  if (own) return own;
  return ctx.target ? handoffModeUnavailableReason(mode, ctx.from ? providerOf(ctx.from) : undefined, providerOf(ctx.target), ctx.target.alias) : undefined;
}

/** The mode a sheet starts on: the Mac's recommendation (a plain preview's full history), never one the target can't take. */
export function defaultMode(preview: SwitchPreview | HandoffPreview, ctx: Pick<SwitchContext, 'target' | 'from'>): HandoffMode {
  const unavailable = Object.fromEntries((['full_history', 'summary', 'clean'] as const).map((m) => [m, modeUnavailable(m, preview, ctx)]));
  // Without a package there is no summary to send: a plain preview falls back to the clean start.
  if (!isHandoffPreview(preview)) unavailable.summary ??= 'no summary';
  return availableHandoffMode(isHandoffPreview(preview) ? preview.recommendedMode : 'full_history', unavailable);
}

/**
 * Why Continue is off, or null.
 *
 * Deliberately a small list, and every entry is something the Mac itself would refuse: this is not a second policy, it is the
 * phone declining to make a call whose failure it can already predict. The order is the desktop's — the target first, then the
 * project's own rules, then the target's state, then the acknowledgement — so the owner is told the most fundamental problem
 * rather than the last one checked.
 */
export function continueBlocker(preview: SwitchPreview | undefined, ctx: SwitchContext, mode?: HandoffMode): string | null {
  if (!preview) return 'Working out what changes…';
  const alias = ctx.target?.alias ?? 'that account';
  if (!ctx.target) return 'That account is no longer connected to MuxCode.';
  if (preview.fromAccountId === preview.toAccountId) return `This session already runs on ${alias}.`;
  const grok = handoffUnavailable(ctx.from, ctx.target, ctx.grokSessions === true, ctx.copilotSessions === true, ctx.codexSessions === true);
  if (grok) return grok;
  const unavailable = mode ? modeUnavailable(mode, preview, ctx) : undefined;
  if (unavailable) return unavailable;
  if (preview.blockedByProjectPolicy) return `${alias} isn't allowed in this project.`;
  const availability = accountAvailability(ctx.target, ctx.targetUsage, undefined, ctx.now);
  if (availability.kind === 'disconnected') return `${alias} needs to be connected again, on your Mac.`;
  if (availability.kind === 'limited') return `${alias} is ${lowerFirst(availability.label)}.`;
  if (requiresCrossOrgAck(preview, ctx) && ctx.acknowledged !== true) {
    return preview.crossesProvider ? 'Confirm the provider notice to continue.' : 'Confirm the organisation notice to continue.';
  }
  return null;
}

/** The whole of what the sheet shows for a preview. */
export function switchView(preview: SwitchPreview | HandoffPreview, ctx: SwitchContext, mode: HandoffMode): SwitchView {
  const needsAck = requiresCrossOrgAck(preview, ctx);
  return {
    warnings: visibleWarnings(preview, needsAck),
    needsAck,
    ackLabel: ackLabel(mode, ctx.target, ctx.from),
    ackDetail: ackDetail(ctx.from, ctx.target, preview.crossesProvider === true),
    blocker: continueBlocker(preview, ctx, mode),
    modes: modeOptions(preview, ctx),
    recommended: defaultMode(preview, ctx),
  };
}

/**
 * The warning lines to show. `warningKinds[i]` describes `warnings[i]`, so a crossing the acknowledgement is already spelling
 * out in full is dropped rather than said twice — the desktop's handoff view does the same.
 */
export function visibleWarnings(preview: SwitchPreview, hidingCrossOrg: boolean): string[] {
  const kinds = preview.warningKinds;
  return preview.warnings.filter((_, i) => !(hidingCrossOrg && kinds?.[i] === 'cross_org'));
}

/**
 * What the tick box says. It is the one place this screen names the target's organisation — with the company first when the provider
 * changes ("xAI (Acme Ltd)", "Anthropic (claude, personal account)").
 */
export function ackLabel(mode: HandoffMode, target: Account | undefined, from?: Account): string {
  const org = target ? orgLabel(target, from) : 'another organisation';
  if (mode === 'clean') return `I understand this session continues under ${org}`;
  if (mode === 'summary') return `I understand the handoff summary is sent to ${org}`;
  return `I understand this conversation's history is sent to ${org}`;
}

/** The tick box's second line: the two organisations, or — for a change of provider — which runs what, and at which company. */
export function ackDetail(from: Account | undefined, target: Account | undefined, crossesProvider = false): string {
  const to = target?.alias ?? 'the other account';
  if (crossesProvider) return crossProviderAckDetail(from?.alias ?? 'The current account', providerOf(from), to, providerOf(target));
  return `${from?.alias ?? 'The current account'} and ${to} belong to different organisations. Required before continuing.`;
}

/**
 * The ways to continue. `summary` needs a package to summarise, which only `handoffPreview` brings back — a plain
 * `previewSwitch` offers the two that need nothing (`full_history`, `clean`), so the sheet still works if the richer call fails.
 */
export function modeOptions(preview: SwitchPreview | HandoffPreview, ctx: Pick<SwitchContext, 'target' | 'from'> = {}): SwitchModeOption[] {
  const recommended = defaultMode(preview, ctx);
  const option = (o: Omit<SwitchModeOption, 'unavailable'>): SwitchModeOption => {
    const unavailable = modeUnavailable(o.value, preview, ctx);
    return unavailable ? { ...o, unavailable } : o;
  };
  const options: SwitchModeOption[] = [
    option({
      value: 'full_history',
      title: 'Continue with full history',
      description: contextLine(preview.contextTokens),
      recommended: recommended === 'full_history',
    }),
  ];
  if (isHandoffPreview(preview)) {
    options.push(option({
      value: 'summary',
      title: 'Continue with a summary',
      description: `${plural(preview.package.messageCount, 'message')} condensed to ${plural(preview.package.wordCount, 'word')}.`,
      recommended: recommended === 'summary',
    }));
  }
  options.push(option({
    value: 'clean',
    title: 'Start clean',
    description: ctx.target && providerOf(ctx.target) !== providerOf(ctx.from)
      ? `Keep the project open; ${PROVIDER_CAPS[providerOf(ctx.target)].name} starts without this conversation.`
      : 'Keep the project open, but carry nothing over from this conversation.',
    recommended: recommended === 'clean',
  }));
  return options;
}

function contextLine(contextTokens: number | undefined): string {
  if (!contextTokens) return 'The whole conversation is rebuilt on the other account, so the first reply is slower.';
  const big = contextTokens >= 100_000 ? ' That is a large part of an allowance.' : '';
  return `The whole conversation is rebuilt on the other account, so the first reply is slower.${big}`;
}

/** "Limited · resets 3:45 PM" reads wrongly mid-sentence; the Mac writes these labels for a column. */
function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * The switcher sheet's closing line (canvas s08). The one sentence that answers what an owner is actually worried about when
 * they move a session at nine in the evening: nothing on disk moves, and nothing already said is re-run.
 */
export const SWITCH_FOOTNOTE = 'Your project, files and local history stay where they are. Only new requests change account.';

/** The handoff screen's own paragraph (canvas s09). Same promise, said where the account it will run as can be named. */
export function handoffIntro(targetAlias: string | undefined): string {
  return `Your project, working tree and this app's own transcript stay here. New requests will run as ${targetAlias ?? 'the other account'}.`;
}

/** The handoff screen's title. */
export function handoffTitle(targetAlias: string | undefined): string {
  return `Continue with ${targetAlias ?? 'another account'}`;
}

/**
 * The summary, as the Mac will actually send it.
 *
 * The package is built on the Mac (`buildHandoffPackage`) and rendered there too (`renderHandoffSummary`), and the phone passes
 * the very package it showed back to `continueOn` — so this reads the same two things that render does, and nothing more: the
 * four sections, and the item flags that decide which of them survive. A block whose context item the Mac switched off is
 * dropped here as well, because a summary box that shows a paragraph the other account never receives is a lie with a
 * monospace font on it.
 */
const SUMMARY_BLOCKS: readonly { key: keyof HandoffSections; label: string; item?: ContextItemKey }[] = [
  { key: 'project', label: 'Project' },
  { key: 'objective', label: 'Objective', item: 'objective' },
  { key: 'decisions', label: 'Decisions', item: 'decisions' },
  { key: 'next', label: 'Next steps', item: 'tasks' },
];

export function summaryPreview(pkg: HandoffPackage): string {
  return SUMMARY_BLOCKS.filter((b) => !b.item || includes(pkg, b.item))
    .map((b) => [b.label, (pkg.sections[b.key] ?? '').trim()] as const)
    .filter(([, text]) => text.length > 0)
    .map(([label, text]) => `${label}\n${text}`)
    .join('\n\n');
}

/** The caption under the summary box: how long it is, and who wrote it — the Mac's own deterministic build, or a model call. */
export function summaryMeta(pkg: HandoffPackage): string {
  return `${plural(pkg.wordCount, 'word')} · ${pkg.generatedBy === 'claude' ? 'written by Claude' : 'built on your Mac'}`;
}

function includes(pkg: HandoffPackage, key: ContextItemKey): boolean {
  // Decoded leniently: a package that arrived without its item list counts as all-included, exactly as the desktop's own
  // `included()` does, so a summary is shown rather than silently emptied by a missing field.
  if (!Array.isArray(pkg.items)) return true;
  return pkg.items.find((i) => !!i && i.key === key)?.included !== false;
}

/** What the transcript will say happened, so the sheet's own confirmation matches the row the Mac writes. */
export function continuedLine(mode: HandoffMode, alias: string): string {
  switch (mode) {
    case 'full_history':
      return `Continuing on ${alias} with the full history.`;
    case 'summary':
      return `Continuing on ${alias} from a summary.`;
    case 'clean':
      return `Continuing on ${alias} with a clean context.`;
  }
}
