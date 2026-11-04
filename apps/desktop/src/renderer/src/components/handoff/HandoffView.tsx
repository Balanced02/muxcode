// Continue with another account (DESIGN §6.3; A LRtDc): handoffPreview → options (full history · summary · clean) → optional
// regenerateHandoffSummary → continueOn({ mode, package, acknowledgeCrossOrg }) → back to the session. A move to or from Grok
// (ARCHITECTURE §2e, §5.16) shows the modes it can't take disabled with their reason, and always asks for the provider acknowledgement.

import {
  ArrowLeftRight, CircleAlert, MoveRight, Plug, RotateCw, ShieldCheck, TriangleAlert, type LucideProps,
} from 'lucide-react';
import { useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import type { Account, AccountUsageState, HandoffMode, HandoffPreview, Project, SwitchWarningKind } from '@shared/models';
import { accountAvailability, orgLabel } from '@shared/accounts';
import { crossProviderAckDetail, crossProviderModelLine, PROVIDER_CAPS, providerOf, runsOnDriver } from '@shared/providers';
import { cn } from '../../lib/cn';
import { findModelOption, modelOptionName } from '../../lib/models';
import { formatTokens, plural } from '../../lib/format';
import { readLocation } from '../../lib/router';
import { useAccount, useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import {
  continueBlocker, modeUnavailable, regenerateBlocker, requiresCrossOrgAck, useHandoffStore, type BlockerContext, type HandoffDraft,
} from '../../state/handoffStore';
import { useProject, useSummary } from '../../state/projectsStore';
import { selectAnyOverlayOpen, useUiStore } from '../../state/uiStore';
import { useUsage } from '../../state/usageStore';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { Checkbox, RadioCard, RadioCardGroup } from '../ui/Controls';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { CompactContextLine, ContextCard } from './ContextCard';

export interface HandoffViewProps {
  conversationId: string;
  toAccountId: string;
}

const TEXT_DESC = 'text-[color-mix(in_srgb,var(--mux-text-2)_88%,var(--mux-text))]';   // #8F9298
const TEXT_SOFT = 'text-[color-mix(in_srgb,var(--mux-text)_60%,var(--mux-text-2))]';   // #C9CBCE

export function HandoffView({ conversationId, toAccountId }: HandoffViewProps) {
  const draft = useHandoffStore((s) => (s.draft?.conversationId === conversationId && s.draft.toAccountId === toAccountId ? s.draft : null));
  const summary = useSummary(conversationId);
  const project = useProject(summary?.conversation.projectId);
  const target = useAccount(toAccountId);
  const targetUsage = useUsage(toAccountId);
  const fromAccountId = draft?.preview?.fromAccountId ?? summary?.live?.accountId ?? summary?.accountId;
  const from = useAccount(fromAccountId);
  const settings = useAppStore((s) => s.settings);
  const grokSessions = useAppStore((s) => s.appInfo?.grokBinary !== undefined);
  const copilotSessions = useAppStore((s) => s.appInfo?.copilotBinary !== undefined);
  const codexSessions = useAppStore((s) => s.appInfo?.codexBinary !== undefined);
  const navigate = useUiStore((s) => s.navigate);
  const rootRef = useRef<HTMLDivElement>(null);
  const blockerContext: BlockerContext = { target, source: from, grokSessions, copilotSessions, codexSessions, targetUsage, settings, project };

  useEffect(() => {
    void useHandoffStore.getState().open(conversationId, toAccountId);
    return () => {
      const s = useHandoffStore.getState();
      if (s.draft?.conversationId === conversationId && s.draft.toAccountId === toAccountId && s.draft.submit !== 'submitting') s.close();
    };
  }, [conversationId, toAccountId]);

  const backToSession = () => navigate({ name: 'session', conversationId, tab: 'chat' });
  const blocker = draft ? continueBlocker(draft, blockerContext) : 'Loading the handoff preview…';
  const submitting = draft?.submit === 'submitting';
  const alias = target?.alias ?? 'another account';
  const showBlocker = !!blocker && !submitting && draft?.status === 'ready';
  // Only the acknowledgement is missing: the blocker points at the organisation notice.
  const ackBlocker = !!draft && showBlocker && !draft.acknowledgeCrossOrg && requiresCrossOrgAck(draft.preview, settings)
    && continueBlocker({ ...draft, acknowledgeCrossOrg: true }, blockerContext) === null;

  function revealCrossOrgNotice() {
    const notice = rootRef.current?.querySelector<HTMLElement>('[data-testid="handoff-cross-org"]');
    notice?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    notice?.querySelector<HTMLElement>('[role="checkbox"]')?.focus({ preventScroll: true });
  }

  async function submit() {
    const s = useHandoffStore.getState();
    const d = s.draft;
    if (!d || d.conversationId !== conversationId || d.toAccountId !== toAccountId) return;
    if (continueBlocker(d, blockerContext) || d.submit === 'submitting') return;
    const ok = await s.submit();
    if (ok) {
      useAppStore.getState().pushNotice({
        level: 'success',
        message: `Continued on ${alias}`,
        detail: d.mode === 'full_history' ? 'Full history carried forward' : d.mode === 'summary' ? 'Started with the handoff summary' : 'Started clean',
      });
      // Only when the user is still here: navigating elsewhere while continueOn ran must not be undone.
      const here = readLocation().route;
      if (here.name === 'handoff' && here.conversationId === conversationId && here.toAccountId === toAccountId) backToSession();
    }
  }

  // ↵ / ⌘↵ continue (not while typing in the summary), esc cancels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || selectAnyOverlayOpen(useUiStore.getState())) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      // Only keys aimed at this screen: not ones typed into an overlay that is closing (palette ⌘↵, switcher ↵) or a toast.
      if (el && el !== document.body && el !== document.documentElement && !rootRef.current?.contains(el)) return;
      // Radix checkboxes and radios prevent a plain ↵ (WAI-ARIA); ⌘↵ still continues from there.
      if (e.defaultPrevented && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return;
      const typing = !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        const mod = e.metaKey || e.ctrlKey;
        // Plain ↵ keeps its meaning in text fields and on buttons, links and checkboxes.
        const ownsEnter = typing || (!!el && (el.tagName === 'A' || el.getAttribute('role') === 'checkbox' || (el.tagName === 'BUTTON' && el.getAttribute('role') !== 'radio')));
        if (ownsEnter && !mod) return;
        e.preventDefault();
        void submit();
      } else if (e.key === 'Escape' && !typing && !submitting) {
        e.preventDefault();
        backToSession();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!draft || (draft.status === 'loading' && !draft.preview)) return <HandoffSkeleton />;
  if (draft.status === 'error' || !draft.preview) {
    return (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        tone="error"
        title="Couldn't prepare the handoff"
        action={
          <>
            <Button variant="secondary" onClick={backToSession}>Back to session</Button>
            <Button variant="primary" icon={RotateCw} onClick={() => void useHandoffStore.getState().reload()}>Try again</Button>
          </>
        }
      >
        <span className="selectable">{draft.error}</span>
      </EmptyState>
    );
  }

  const preview = draft.preview;
  if (!target) {
    return (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        title="This account isn't connected"
        action={<Button variant="secondary" onClick={() => useUiStore.getState().openSwitcher({ conversationId })}>Pick another account</Button>}
      >
        The account for this handoff was removed from MuxCode.
      </EmptyState>
    );
  }

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col bg-bg" data-testid="handoff-view">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full flex-col items-center justify-center px-10 py-10">
          <div className="flex w-full max-w-[880px] flex-col gap-[26px]">
            <Transition from={from} to={target} />

            <div className="flex flex-col gap-2.5">
              <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.4px] text-text">Continue this session with {target.alias}</h1>
              <p className={cn('max-w-[600px] text-[14px] leading-[1.6]', TEXT_DESC)}>
                This session's project, repository and local context stay here. New requests in this session will run as {target.alias}.
                {project ? ` Other sessions in ${project.name} keep the account they already use.` : ' Other sessions keep the account they already use.'}
              </p>
              {/* A Grok, Copilot or Codex side has no MCP servers MuxCode reads (its home is no Claude profile): no line saying they "stay the same". */}
              {!runsOnDriver(providerOf(from)) && !runsOnDriver(providerOf(target)) && <McpLine preview={preview} />}
            </div>

            <Availability draft={draft} target={target} project={project} conversationId={conversationId} />

            <ModeOptions draft={draft} preview={preview} target={target} from={from} />

            {draft.mode === 'summary' ? (
              <ContextCard
                draft={draft}
                preview={preview}
                targetAlias={target.alias}
                regenerateBlocked={regenerateBlocker(target, targetUsage, undefined, {
                  crossOrg: requiresCrossOrgAck(preview, settings), acknowledged: draft.acknowledgeCrossOrg, ...(from ? { source: from } : {}),
                  grokSessions, copilotSessions, codexSessions, ...(preview.regenerateUnavailable ? { unavailable: preview.regenerateUnavailable } : {}),
                  crossesProvider: preview.crossesProvider === true,
                })}
              />
            ) : (
              <CompactContextLine mode={draft.mode} preview={preview} targetAlias={target.alias} targetProvider={providerOf(target)} />
            )}

            <Changes
              preview={preview}
              target={target}
              model={summary?.live?.model ?? summary?.conversation.model}
              from={from}
              mode={draft.mode}
              banner={availabilityBanner(preview, target, targetUsage)}
              crossOrgNotice={requiresCrossOrgAck(preview, settings)}
            />

            {requiresCrossOrgAck(preview, settings) && (
              <CrossOrgNotice draft={draft} from={from} to={target} />
            )}
          </div>
        </div>
      </div>

      <footer className="flex h-[68px] shrink-0 items-center gap-3 border-t border-border bg-surface px-10">
        <div className="flex min-w-0 flex-1 items-center gap-2" aria-live="polite">
          {draft.submit === 'error' && draft.submitError ? (
            <>
              <CircleAlert size={14} aria-hidden className="shrink-0 text-error" />
              <span role="alert" className="min-w-0 truncate text-[12px] text-error" title={draft.submitError}>
                Couldn't continue: {draft.submitError}
              </span>
            </>
          ) : submitting ? (
            <span className="min-w-0 truncate text-[12px] text-text-2">{progressText(draft.mode, target.alias)}</span>
          ) : (
            // Below lg a shown blocker needs the room: the reassurance note gives way.
            <span className={cn('min-w-0 items-center gap-2', showBlocker ? 'hidden lg:flex' : 'flex')}>
              <ShieldCheck size={14} aria-hidden className="shrink-0 text-text-3" />
              <span className="min-w-0 truncate text-[12px] text-text-3">Accounts stay separate. Credentials are never shared or displayed.</span>
            </span>
          )}
        </div>
        {/* Always shown (also below lg: the minimum window is 1002 px): why Continue is disabled. The organisation notice sits below
            the fold on short windows, so that reason is a link to it. */}
        {showBlocker &&
          (ackBlocker ? (
            <button
              type="button"
              onClick={revealCrossOrgNotice}
              title={blocker ?? undefined}
              className="min-w-0 max-w-[240px] truncate rounded-chip text-[11.5px] text-warning-text underline-offset-2 hover:underline lg:max-w-[320px]"
              data-testid="handoff-blocker"
            >
              {blocker}
            </button>
          ) : (
            <span className="min-w-0 max-w-[240px] truncate text-[11.5px] text-text-3 lg:max-w-[320px]" title={blocker ?? undefined} data-testid="handoff-blocker">
              {blocker}
            </span>
          ))}
        <Button variant="secondary" onClick={backToSession} disabled={submitting}>
          Cancel
        </Button>
        {/* title, not Tooltip: the button must not remount when the blocker clears (focus, pending clicks). */}
        <span className="inline-flex" title={blocker && !submitting ? blocker : undefined}>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={!!blocker}
            loading={submitting}
            shortcut={submitting ? undefined : '↵'}
            data-testid="handoff-continue"
          >
            {submitting ? `Continuing as ${target.alias}…` : `Continue as ${target.alias}`}
          </Button>
        </span>
      </footer>
    </div>
  );
}

function progressText(mode: HandoffMode, alias: string): string {
  if (mode === 'full_history') return `Forking the conversation onto ${alias} and resuming…`;
  if (mode === 'summary') return `Starting a fresh session on ${alias} with the handoff summary…`;
  return `Starting a clean session on ${alias}…`;
}

function Transition({ from, to }: { from?: Account; to: Account }) {
  return (
    <div className="flex items-center gap-3" aria-label={`From ${from?.alias ?? 'the current account'} to ${to.alias}`}>
      <div className="flex items-center gap-[9px] rounded-card border border-border bg-surface py-1.5 pr-[11px] pl-1.5">
        <span className="opacity-60">
          <AccountMonogram account={from} size={26} decorative />
        </span>
        <span className="flex flex-col gap-px">
          <span className="font-mono text-[12.5px] leading-tight font-medium text-[color-mix(in_srgb,var(--mux-text-2)_56%,var(--mux-text-3))]">
            {from?.alias ?? 'Unknown account'}
          </span>
          <span className="text-[10.5px] leading-tight text-text-3">Ending session</span>
        </span>
      </div>
      <MoveRight size={18} aria-hidden className="text-text-3" />
      <div
        className="flex items-center gap-[9px] rounded-card bg-surface-3/70 py-1.5 pr-[11px] pl-1.5"
        style={{ boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${to.color} 32%, var(--mux-border))` }}
      >
        <AccountMonogram account={to} size={26} decorative />
        <span className="flex flex-col gap-px">
          <span className="font-mono text-[12.5px] leading-tight font-medium text-text">{to.alias}</span>
          <span className="text-[10.5px] leading-tight text-text-3">{to.identity.email ?? to.planLabel ?? `${PROVIDER_CAPS[providerOf(to)].name} account`}</span>
        </span>
      </div>
    </div>
  );
}

function McpLine({ preview }: { preview: HandoffPreview }) {
  const before = preview.mcpBefore;
  const after = preview.mcpAfter;
  const same = before.length === after.length && before.every((n) => after.includes(n));
  const names = (list: string[]) => (list.length ? list.join(' · ') : 'none');
  return (
    <div className="flex flex-wrap items-center gap-x-[9px] gap-y-1 pt-1" data-testid="handoff-mcp">
      <Plug size={13} aria-hidden className={same ? 'text-text-3' : 'text-warning'} />
      <span className={cn('text-[12.5px] font-semibold', TEXT_SOFT)}>{same ? 'MCP servers stay the same' : 'MCP servers change with the account'}</span>
      <span className="flex min-w-0 items-center gap-[7px] font-mono text-[10.5px]">
        {!same && (
          <>
            <span className="text-text-3">{names(before)}</span>
            <MoveRight size={12} aria-hidden className="text-text-3" />
          </>
        )}
        <span className="text-text-2">{names(after)}</span>
      </span>
    </div>
  );
}

/** The banner Availability shows for this target (its fact is not repeated as a warning row), or null. */
export function availabilityBanner(
  preview: Pick<HandoffPreview, 'fromAccountId' | 'toAccountId' | 'blockedByProjectPolicy'>, target: Account, usage: AccountUsageState | undefined, now?: number,
): 'same_account' | 'project_policy' | 'disconnected' | 'limited' | null {
  if (preview.fromAccountId === preview.toAccountId) return 'same_account';
  if (preview.blockedByProjectPolicy) return 'project_policy';
  const kind = accountAvailability(target, usage, undefined, now).kind;
  return kind === 'disconnected' || kind === 'limited' ? kind : null;
}

/**
 * What crosses the organisation boundary in each mode, naming the target with the one shared orgLabel — with the company first when the
 * provider changes (`from`: the session's account; "xAI (Acme Ltd)", "Anthropic (claude, personal account)").
 */
export function crossOrgText(mode: HandoffMode, to: Account, from?: Account): string {
  const org = orgLabel(to, from);
  if (mode === 'clean') return `This session continues under ${org}; no conversation history is sent`;
  if (mode === 'summary') return `The handoff summary is sent to ${org}`;
  return `This conversation's history is sent to ${org}`;
}

export interface HandoffWarningContext {
  mode: HandoffMode;
  target: Account;
  /** The session's account: a change of provider puts the company in the crossing's words. */
  from?: Account;
  /** availabilityBanner(): that fact is already a banner. */
  banner: ReturnType<typeof availabilityBanner>;
  /** The organisation notice (checkbox) is shown: it says what crosses. */
  crossOrgNotice: boolean;
  /** The screen shows its own "<model> isn't available" row. */
  modelRow: boolean;
  /** Legacy fallback when the preview has no warningKinds. */
  model?: string;
}

/**
 * Preview warnings worth a row on the handoff screen: not the ones a banner, the organisation notice or the model row already
 * says, the org crossing worded for the chosen mode, and the large-context note only for full history (the option says it).
 */
export function handoffWarnings(preview: Pick<HandoffPreview, 'warnings' | 'warningKinds'>, c: HandoffWarningContext): string[] {
  const kinds = preview.warningKinds?.length === preview.warnings.length ? preview.warningKinds : undefined;
  const out: string[] = [];
  preview.warnings.forEach((w, i) => {
    const kind: SwitchWarningKind | undefined = kinds?.[i];
    if (!kind) {
      if (!(c.modelRow && c.model && w.startsWith(`${c.model} may not be available`))) out.push(w);
      return;
    }
    switch (kind) {
      case 'same_account':
      case 'project_policy':
      case 'disconnected':
      case 'limited':
        if (c.banner !== kind) out.push(w);
        return;
      case 'cross_org':
        if (!c.crossOrgNotice) out.push(crossOrgText(c.mode, c.target, c.from));
        return;
      case 'model':
        if (!c.modelRow) out.push(w);
        return;
      case 'large_context':
        if (c.mode === 'full_history') out.push(w);
        return;
      default:
        out.push(w);
    }
  });
  return [...new Set(out)];
}

function Availability({ draft, target, project, conversationId }: { draft: HandoffDraft; target: Account; project?: Project; conversationId: string }) {
  const usage = useUsage(target.id);
  const accounts = useAccountsStore((s) => s.accounts);
  const preview = draft.preview!;
  const ui = useUiStore.getState();
  const pickAnother = <Button size="sm" variant="secondary" icon={ArrowLeftRight} onClick={() => ui.openSwitcher({ conversationId })}>Pick another account</Button>;
  const banner = availabilityBanner(preview, target, usage);

  if (banner === 'same_account') {
    return <Banner tone="info" title={`This session already runs on ${target.alias}`} actions={pickAnother}>Pick another account to continue this session with it.</Banner>;
  }
  if (banner === 'project_policy') {
    const allowed = (project?.allowedAccountIds ?? []).map((id) => accounts.find((a) => a.id === id)?.alias).filter(Boolean);
    return (
      <Banner
        tone="error"
        title={`${target.alias} isn't allowed in ${project?.name ?? 'this project'}`}
        actions={
          <>
            {project && <Button size="sm" variant="secondary" onClick={() => ui.navigate({ name: 'workspace', projectId: project.id })}>Project settings</Button>}
            {pickAnother}
          </>
        }
      >
        {allowed.length ? `Project policy: this project runs on ${allowed.join(', ')} only.` : 'The project policy limits which accounts can run its sessions.'}
      </Banner>
    );
  }
  const a = accountAvailability(target, usage);
  if (banner === 'disconnected') {
    return (
      <Banner
        tone="warning"
        title={`${target.alias} needs to be connected again`}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => ui.openSignIn({ reloginAccountId: target.id })}>Reconnect</Button>
            {pickAnother}
          </>
        }
      >
        Sign in again before continuing this session on it.
      </Banner>
    );
  }
  if (banner === 'limited') {
    return (
      <Banner tone="warning" title={`${target.alias} isn't available for new requests`} actions={pickAnother}>
        {a.label}. Wait for the reset, or continue with another connected account.
      </Banner>
    );
  }
  if (project?.allowedAccountIds) {
    const allowed = project.allowedAccountIds.map((id) => accounts.find((x) => x.id === id)?.alias).filter(Boolean);
    return (
      <p className="-mt-3 flex items-center gap-1.5 text-[11.5px] text-text-3" data-testid="handoff-policy">
        <ShieldCheck size={12} aria-hidden />
        Project policy: {project.name} allows {allowed.join(', ') || 'selected accounts'}.
      </p>
    );
  }
  return null;
}

function ModeOptions({ draft, preview, target, from }: { draft: HandoffDraft; preview: HandoffPreview; target: Account; from?: Account }) {
  const setMode = useHandoffStore((s) => s.setMode);
  const targetAlias = target.alias;
  const engine = PROVIDER_CAPS[providerOf(target)].name;
  const recommended = preview.recommendedMode;
  const tokens = preview.contextTokens;
  const badge = (mode: HandoffMode) =>
    mode === recommended ? (
      <span className="inline-flex items-center rounded-[5px] bg-primary-soft px-[7px] py-0.5 text-[10px] leading-[13px] font-semibold text-primary-text">
        Recommended
      </span>
    ) : undefined;
  const options: { value: HandoffMode; title: string; description: string; detail?: ReactNode }[] = [
    {
      value: 'full_history',
      title: 'Continue with full history',
      description: 'The new account resumes the complete conversation.',
      detail: tokens
        ? `Slower first reply: ~${formatTokens(tokens)} tokens of context are rebuilt on ${targetAlias}.${tokens >= 100_000 ? ' Large contexts use a big part of its allowance.' : ''}`
        : `Slower first reply: the whole conversation is rebuilt on ${targetAlias}.`,
    },
    {
      value: 'summary',
      title: 'Continue with summary',
      description: `Start a fresh ${engine} session using a compact summary of the current work.`,
      detail: `${plural(preview.package.messageCount, 'message')} → ${plural(preview.package.wordCount, 'word')}, editable before you continue.`,
    },
    {
      value: 'clean',
      title: 'Start clean',
      description: "Keep the repository open, but don't pass any previous conversation context.",
    },
  ];
  return (
    <RadioCardGroup value={draft.mode} onValueChange={(v) => setMode(v as HandoffMode)} aria-label="How to continue">
      {options.map((o) => {
        // A mode the target can't take stays listed, disabled, with why (a Grok side has no full history, §2e handoffModes).
        const unavailable = modeUnavailable(o.value, preview, { target, ...(from ? { source: from } : {}) });
        return (
          <RadioCard
            key={o.value}
            value={o.value}
            title={o.title}
            description={o.description}
            detail={unavailable ? undefined : o.detail}
            badge={badge(o.value)}
            recommended={o.value === recommended}
            disabled={draft.submit === 'submitting' || !!unavailable}
            disabledReason={unavailable}
          />
        );
      })}
    </RadioCardGroup>
  );
}

interface ChangesProps {
  preview: HandoffPreview;
  target: Account;
  model?: string;
  from?: Account;
  mode: HandoffMode;
  banner: ReturnType<typeof availabilityBanner>;
  crossOrgNotice: boolean;
}

function Changes({ preview, target, model, from, mode, banner, crossOrgNotice }: ChangesProps) {
  // The model's display name from the source account's CLI model list (e.g. "Fable"), else the raw model string.
  const modelName = model ? modelOptionName(findModelOption(from?.models, model) ?? { value: model }) : undefined;
  // Across providers no model crosses (D20): the row says what runs on the target instead, from main's own line.
  const providerLine = preview.crossesProvider
    ? preview.warnings.find((w, i) => preview.warningKinds?.[i] === 'model') ?? crossProviderModelLine(providerOf(target), target.alias)
    : undefined;
  const modelRow = !!providerLine || (preview.modelAvailable === false && !!modelName);
  const warnings = handoffWarnings(preview, { mode, target, ...(from ? { from } : {}), banner, crossOrgNotice, modelRow, model });
  if (providerLine) warnings.unshift(`${providerLine}.`);
  else if (modelRow) warnings.unshift(`${modelName} isn't available on ${target.alias}; the session uses its default model.`);
  if (preview.configDiffs.length === 0 && warnings.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={`What changes on ${target.alias}`}>
      {preview.configDiffs.length > 0 && (
        <>
          <h2 className="type-section">
            What changes on <span className="font-mono tracking-normal normal-case">{target.alias}</span>
          </h2>
          <ul className="flex flex-col divide-y divide-border-soft rounded-card border border-border bg-surface">
            {preview.configDiffs.map((line, i) => (
              <li key={`${i}:${line}`} className="flex items-center gap-2.5 px-3.5 py-2">
                <span aria-hidden className="size-1 shrink-0 rounded-full bg-text-4" />
                <DiffLine line={line} />
              </li>
            ))}
          </ul>
        </>
      )}
      {warnings.map((w) => (
        <Row key={w} icon={TriangleAlert} className="text-warning-text">
          {w}
        </Row>
      ))}
    </section>
  );
}

/** "MCP servers: linear, github → linear" -> label in text-2, the values in mono. */
function DiffLine({ line }: { line: string }) {
  const i = line.indexOf(': ');
  if (i < 0) return <span className="min-w-0 text-[12px] text-text-2">{line}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[12px]">
      <span className="text-text-2">{line.slice(0, i)}</span>
      <span className="min-w-0 font-mono text-[11.5px] break-words text-text">{line.slice(i + 2)}</span>
    </span>
  );
}

function Row({ icon: Icon, className, children }: { icon: ComponentType<LucideProps>; className?: string; children: ReactNode }) {
  return (
    <p className={cn('flex items-start gap-2 text-[12px] leading-snug', className)}>
      <Icon size={13} aria-hidden className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function CrossOrgNotice({ draft, from, to }: { draft: HandoffDraft; from?: Account; to: Account }) {
  const setAcknowledge = useHandoffStore((s) => s.setAcknowledge);
  // The one place this screen names the target's organisation (the warning rows skip the crossing while this shows). A change of provider
  // names the company first ("xAI (Acme Ltd)") and says which runs what: the conversation goes to another company (grok design R6).
  const org = orgLabel(to, from);
  const label =
    draft.mode === 'clean'
      ? `I understand this session continues under ${org}`
      : draft.mode === 'summary'
      ? `I understand the handoff summary is sent to ${org}`
      : `I understand this conversation's history is sent to ${org}`;
  const fromProvider = providerOf(from);
  const description = draft.preview?.crossesProvider
    ? crossProviderAckDetail(from?.alias ?? 'The current account', fromProvider, to.alias, providerOf(to))
    : `${from?.alias ?? 'The current account'} and ${to.alias} belong to different organisations. Required before continuing.`;
  return (
    <div className="rounded-card border border-warning-border bg-warning-soft px-3.5 py-3" data-testid="handoff-cross-org">
      <Checkbox
        checked={draft.acknowledgeCrossOrg}
        onCheckedChange={setAcknowledge}
        disabled={draft.submit === 'submitting'}
        label={label}
        description={description}
      />
    </div>
  );
}

function HandoffSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-10" aria-busy="true" aria-label="Preparing the handoff">
      <div className="flex w-full max-w-[880px] flex-col gap-[26px]">
        <div className="flex items-center gap-3">
          <Skeleton width={134} height={40} rounded="md" />
          <Skeleton width={18} height={4} />
          <Skeleton width={148} height={40} rounded="md" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton width={460} height={30} />
          <Skeleton width={600} height={12} />
          <Skeleton width={520} height={12} />
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton height={62} rounded="md" />
          <Skeleton height={62} rounded="md" />
          <Skeleton height={62} rounded="md" />
        </div>
      </div>
    </div>
  );
}
