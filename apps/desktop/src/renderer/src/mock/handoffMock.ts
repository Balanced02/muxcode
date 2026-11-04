// Mock: account switching + handoff (conversations.previewSwitch/handoffPreview/regenerateHandoffSummary/continueOn, usage.rankFor).
// Owner after renderer-foundation: renderer-switching. Rejections mirror SessionManager.continueOn (ARCHITECTURE §5.8), across
// providers too (§2e, §5.16): the modes a pair can take, no regenerate on Grok, the mandatory provider acknowledgement.

import type {
  Account, AccountId, Conversation, HandoffMode, HandoffPackage, HandoffPreview, RankedCandidate, Segment, SwitchPreview, SwitchWarningKind,
} from '@shared/models';
import { accountAvailability, crossesOrgBoundary, notConnectedText, orgLabel } from '@shared/accounts';
import { switchEffort } from '@shared/effort';
import {
  availableHandoffMode, crossProviderModelLine, handoffModeUnavailableReason, handoffUnavailable, providerOf, regenerateUnavailableReason,
  sessionModelSettings,
} from '@shared/providers';
import { formatResetsIn } from '@shared/usage/format';
import { rankAccounts } from '@shared/usage/rank';
import type { MuxApi } from '@shared/ipc';
import { modelAvailableOn } from '../lib/models';
import type { MockContext } from './context';
import { slugOfPath } from './data';

export interface HandoffMock {
  conversations: Pick<MuxApi['conversations'], 'previewSwitch' | 'handoffPreview' | 'regenerateHandoffSummary' | 'continueOn'>;
  usage: Pick<MuxApi['usage'], 'rankFor'>;
}

/** `send` is injected so a continued session can post its first turn through the session mock. */
export function createHandoffMock(ctx: MockContext, send: MuxApi['conversations']['send']): HandoffMock {
  const { data } = ctx;

  const handoffPackage = (c: Conversation): HandoffPackage => {
    const items = data.items.get(c.id) ?? [];
    const tasks = ctx.tasksOf(items);
    const status = ctx.gitStatus(c.cwd);
    const open = tasks.filter((t) => t.status !== 'completed');
    const sections = {
      project: `${c.cwd.split('/').at(-1)} — Branch ${status.branch ?? 'main'}, ${status.files.length} files modified, tests passing.`,
      objective: open.find((t) => t.status === 'in_progress')?.content ?? c.title,
      decisions: 'Avatar extracted into its own component. Compact breakpoint added to theme/spacing. Greeting truncates instead of wrapping.',
      next: open.map((t) => t.content).join('. ') || 'Review the changes and commit.',
    };
    const wordCount = Object.values(sections).join(' ').split(/\s+/).filter(Boolean).length;
    const messageCount = items.filter((i) => i.kind === 'user' || i.kind === 'assistant_text').length;
    return {
      items: [
        { key: 'objective', label: 'Current objective', detail: sections.objective, included: true },
        { key: 'conversation', label: 'Conversation summary', detail: `${messageCount} messages → ${wordCount} words`, included: true },
        { key: 'files', label: 'Files referenced', detail: `${status.files.length} files`, included: true },
        { key: 'working_tree', label: 'Working tree state', detail: `${status.files.length} changed · ${status.branch ?? 'main'}`, included: true },
        { key: 'decisions', label: 'Recent decisions', detail: '3 entries', included: true },
        { key: 'tasks', label: 'Pending tasks', detail: `${open.length} open`, included: true },
      ],
      sections, wordCount, messageCount, generatedBy: 'local', generatedAt: ctx.now(),
    };
  };

  /**
   * "What changes on <alias>" lines, like sessions/configDiff.ts: MCP servers and plan. No organisation line (main has none): the
   * handoff screen names an organisation crossing once, in its notice.
   */
  const configDiffs = (from: Account, to: Account): string[] => {
    const names = (a: Account) => (a.mcpServers ?? []).map((m) => m.name);
    const list = (xs: string[]) => (xs.length ? xs.join(', ') : 'none');
    const out: string[] = [];
    if (list(names(from)) !== list(names(to))) out.push(`MCP servers: ${list(names(from))} → ${list(names(to))}`);
    if ((from.planLabel ?? '') !== (to.planLabel ?? '')) out.push(`Plan: ${from.planLabel ?? 'unknown'} → ${to.planLabel ?? 'unknown'}`);
    return out;
  };

  const previewSwitch = (c: Conversation, toAccountId: AccountId): SwitchPreview => {
    const from = ctx.findAccount(ctx.currentAccountId(c));
    const to = ctx.findAccount(toAccountId);
    const project = ctx.projectOf(c.projectId);
    const now = ctx.now();
    const crosses = crossesOrgBoundary(from, to);
    const blockedByProjectPolicy = !!project?.allowedAccountIds && !project.allowedAccountIds.includes(to.id);
    // Across providers no model crosses (§2e): the target runs its own provider's choice.
    const fromProvider = providerOf(c.segments.at(-1) ?? from);
    const toProvider = providerOf(to);
    const crossProvider = fromProvider !== toProvider;
    const modelAvailable = crossProvider ? false : modelAvailableOn(to, c.model);
    // A Claude target across providers runs the conversation's Claude model unless it lacks it: then its default (continueOn's dropModel).
    const own = sessionModelSettings(c, toProvider);
    const claudeModel = crossProvider && toProvider === 'claude' && modelAvailableOn(to, own.model) !== false ? own.model : undefined;
    const contextTokens = data.live.get(c.id)?.contextTokens ?? 38_400;
    const targetState = data.usage.find((u) => u.accountId === to.id);
    // The same warnings, kinds and order as SessionManager.switchPreview.
    const warnings: string[] = [];
    const warningKinds: SwitchWarningKind[] = [];
    const warn = (kind: SwitchWarningKind, text: string) => {
      warnings.push(text);
      warningKinds.push(kind);
    };
    if (from.id === to.id) warn('same_account', `This session already uses ${to.alias}`);
    if (to.status === 'needs_signin' || to.status === 'error') warn('disconnected', notConnectedText(to));
    const block = targetState?.block;
    if (block && (block.resetsAt === null || block.resetsAt > now)) {
      warn('limited', `${to.alias} reached its usage limit${block.resetsAt !== null ? ` · ${formatResetsIn(block.resetsAt, now)}` : ''}`);
    }
    if (blockedByProjectPolicy) warn('project_policy', `${to.alias} is not allowed in ${project!.name}`);
    if (crosses) warn('cross_org', `This conversation's history is sent to ${orgLabel(to, crossProvider ? from : undefined)}`);
    if (crossProvider) warn('model', crossProviderModelLine(toProvider, to.alias, toProvider === 'claude' ? claudeModel : own.model));
    else if (modelAvailable === false) warn('model', `${c.model} may not be available on ${to.alias}`);
    if (contextTokens >= 100_000) warn('large_context', `Large context (about ${Math.round(contextTokens / 1000)}k tokens): the first reply on ${to.alias} rebuilds it`);
    const switched = crossProvider ? (toProvider === 'claude' ? switchEffort(c.effort, to, claudeModel) : undefined)
      : switchEffort(c.effort, to, modelAvailable === false ? undefined : c.model);
    if (switched?.warning) warn('effort', switched.warning);
    const unavailableModes: Partial<Record<HandoffMode, string>> = {};
    for (const mode of ['full_history', 'summary', 'clean'] as const) {
      const reason = handoffModeUnavailableReason(mode, fromProvider, toProvider, to.alias);
      if (reason) unavailableModes[mode] = reason;
    }
    const regenerateUnavailable = regenerateUnavailableReason(toProvider, to.alias);
    const grokSide = fromProvider === 'grok' || toProvider === 'grok';
    return {
      fromAccountId: from.id, toAccountId: to.id,
      crossesOrgBoundary: crosses,
      blockedByProjectPolicy,
      modelAvailable,
      contextTokens,
      configDiffs: grokSide ? [] : configDiffs(from, to),
      targetUsage: targetState?.snapshot,
      warnings,
      warningKinds,
      ...(switched ? { effort: switched.effort } : {}),
      ...(Object.keys(unavailableModes).length ? { unavailableModes } : {}),
      ...(regenerateUnavailable ? { regenerateUnavailable } : {}),
      ...(crossProvider ? { crossesProvider: true as const } : {}),
    };
  };

  const grokSide = (c: Conversation, p: SwitchPreview) =>
    providerOf(c.segments.at(-1) ?? ctx.accountById(p.fromAccountId)) === 'grok' || providerOf(ctx.accountById(p.toAccountId)) === 'grok';

  /** What main refuses before anything stops (SessionManager.assertCanContinueOn): Grok without Grok sessions, a mode the pair can't take, the acknowledgement. */
  const refusal = (c: Conversation, to: Account, check: SwitchPreview, doing: string, mode: HandoffMode | undefined, acknowledged: boolean): string | undefined => {
    const from = ctx.accountById(check.fromAccountId);
    const off = handoffUnavailable(c.segments.at(-1) ?? from, to, !!data.grokBinary, data.copilotBinary !== undefined, data.codexBinary !== undefined);
    if (off) return off;
    if (mode && check.unavailableModes?.[mode]) return check.unavailableModes[mode];
    if (check.crossesProvider && !acknowledged) return `${doing} sends this conversation to ${orgLabel(to, from)}. Confirm the provider change first.`;
    return undefined;
  };

  const conversations: HandoffMock['conversations'] = {
    previewSwitch: (id, toAccountId) => ctx.reply(previewSwitch(ctx.findConversation(id), toAccountId)),
    handoffPreview: (id, toAccountId) => {
      const c = ctx.findConversation(id);
      const base = previewSwitch(c, toAccountId);
      const names = (accountId: AccountId) => (ctx.accountById(accountId)?.mcpServers ?? []).map((s) => s.name);
      const preview: HandoffPreview = {
        ...base,
        // A Grok side lists no MCP servers (its home is no Claude profile), as main.
        mcpBefore: grokSide(c, base) ? [] : names(base.fromAccountId),
        mcpAfter: grokSide(c, base) ? [] : names(base.toAccountId),
        recommendedMode: availableHandoffMode((base.contextTokens ?? 0) >= 100_000 ? 'summary' : 'full_history', base.unavailableModes),
        package: handoffPackage(c),
      };
      return ctx.reply(preview);
    },
    regenerateHandoffSummary: async (id, toAccountId, opts) => {
      const c = ctx.findConversation(id);
      const to = ctx.findAccount(toAccountId);
      const availability = accountAvailability(to, data.usage.find((u) => u.accountId === to.id), undefined, ctx.now());
      if (availability.kind === 'disconnected') return ctx.fail(`${to.alias} needs to be connected again`);
      if (availability.kind === 'limited') return ctx.fail(`${to.alias} is limited; the summary request was not sent`);
      const check = previewSwitch(c, to.id);
      const refused = refusal(c, to, check, `Regenerating on ${to.alias}`, undefined, !!opts?.acknowledgeCrossOrg) ?? check.regenerateUnavailable;
      if (refused) return ctx.fail(refused);
      if (check.blockedByProjectPolicy) return ctx.fail(`${to.alias} is not allowed in ${ctx.projectOf(c.projectId)?.name ?? 'this project'}`);
      if (check.fromAccountId !== to.id && check.crossesOrgBoundary && data.settings.confirmCrossOrgSwitch && !opts?.acknowledgeCrossOrg) {
        return ctx.fail(`Regenerating on ${to.alias} sends this conversation to another organisation; acknowledgeCrossOrg is required`);
      }
      await ctx.sleep(600);
      const pkg = handoffPackage(c);
      pkg.sections.decisions = `${pkg.sections.decisions} (regenerated)`;
      pkg.generatedBy = 'claude';
      ctx.logActivity({ kind: 'handoff_summarised', text: 'Summarised session for handoff', projectId: c.projectId, conversationId: c.id, accountId: toAccountId });
      return ctx.reply(pkg);
    },
    continueOn: (id, toAccountId, opts) => {
      const c = ctx.findConversation(id);
      const from = ctx.currentAccountId(c);
      const to = ctx.findAccount(toAccountId);
      const check = previewSwitch(c, to.id);
      const refused = refusal(c, to, check, `Continuing on ${to.alias}`, opts.mode, !!opts.acknowledgeCrossOrg);
      if (refused) return ctx.fail(refused);
      if (to.status === 'needs_signin' || to.status === 'error') return ctx.fail(notConnectedText(to));
      if (check.blockedByProjectPolicy) return ctx.fail(`${to.alias} is not allowed in ${ctx.projectOf(c.projectId)?.name ?? 'this project'}`);
      if (check.crossesOrgBoundary && data.settings.confirmCrossOrgSwitch && !opts.acknowledgeCrossOrg) {
        return ctx.fail(`Continuing on ${to.alias} crosses an organisation boundary; acknowledgeCrossOrg is required`);
      }
      const last = c.segments.at(-1);
      if (last && !last.endedAt) {
        last.endedAt = ctx.now();
        last.endReason = 'manual';
      }
      const sid = ctx.uuid();
      const toGrok = providerOf(to) === 'grok';
      const seg: Segment = {
        id: `seg-${sid.slice(0, 8)}`, index: c.segments.length, accountId: to.id, configDir: to.configDir, claudeSessionId: sid,
        transcriptPath: toGrok
          ? `${to.configDir ?? `${ctx.home}/.grok`}/sessions/${encodeURIComponent(c.cwd)}/${sid}/updates.jsonl`
          : `${to.configDir ?? `${ctx.home}/.claude`}/projects/${slugOfPath(c.cwd)}/${sid}.jsonl`,
        startedAt: ctx.now(), forkedFromSegmentId: opts.mode === 'full_history' ? last?.id : undefined, handoffMode: opts.mode,
        ...(toGrok ? { provider: 'grok' as const, grokCwd: c.cwd } : {}),
      };
      c.segments.push(seg);
      ctx.touch(c);
      ctx.pushItems(id, [{ kind: 'account_switch', id: `switch-${seg.id}`, fromAccountId: from, toAccountId: to.id, handoffMode: opts.mode, ts: ctx.now(), segmentIndex: seg.index }]);
      const project = ctx.projectOf(c.projectId);
      ctx.logActivity({ kind: 'account_switched', text: `Switched ${project?.name ?? 'session'} to ${to.alias}`, projectId: c.projectId, conversationId: c.id, accountId: to.id });
      // The target runs the session's effort clamped to its model (SessionManager.continueOn).
      const targetEffort = switchEffort(c.effort, to, modelAvailableOn(to, c.model) === false ? undefined : c.model).effort.target;
      ctx.setLive({
        ...ctx.liveState(c), accountId: to.id, phase: 'idle', limit: undefined, contextTokens: opts.mode === 'full_history' ? ctx.liveState(c).contextTokens : 0,
        effort: { requested: targetEffort, applied: targetEffort },
      });
      if (opts.mode === 'summary') {
        const pkg = opts.package ?? handoffPackage(c);
        const s = pkg.sections;
        const text = `Continuing a session from another account. Handoff summary:\n\nPROJECT\n${s.project}\n\nOBJECTIVE\n${s.objective}\n\nDECISIONS\n${s.decisions}\n\nNEXT\n${s.next}${opts.message ? `\n\n${opts.message}` : ''}`;
        ctx.pushItems(id, [{ kind: 'user', id: `u-handoff-${seg.id}`, text, handoffSummary: true, ts: ctx.now(), segmentIndex: seg.index }]);
        return ctx.reply(undefined);
      }
      // SessionManager: a clean continuation with nothing typed sends nothing at all — the target spawns idle.
      if (opts.mode === 'clean' && !opts.message) return ctx.reply(undefined);
      return send(id, opts.message ?? 'Continue from where you left off.');
    },
  };

  const usage: HandoffMock['usage'] = {
    rankFor: (conversationId) => {
      // The shared TF 4.6 ranking, like main's usage.rankFor (one candidate per account; the current one last and ineligible).
      const c = ctx.findConversation(conversationId);
      const ranked: RankedCandidate[] = rankAccounts({
        accounts: data.accounts, states: data.usage, currentAccountId: ctx.currentAccountId(c), sessionModel: c.model ?? data.live.get(c.id)?.model,
        now: ctx.now(), allowedAccountIds: ctx.projectOf(c.projectId)?.allowedAccountIds, ...(data.grokBinary ? { grokSessions: true } : {}),
        copilotSessions: data.copilotBinary !== undefined,
        codexSessions: data.codexBinary !== undefined,
      });
      return ctx.reply(ranked);
    },
  };

  return { conversations, usage };
}
