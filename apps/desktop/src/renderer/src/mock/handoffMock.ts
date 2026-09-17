// Mock: account switching + handoff (conversations.previewSwitch/handoffPreview/regenerateHandoffSummary/continueOn, usage.rankFor).
// Owner after renderer-foundation: renderer-switching. Rejections mirror SessionManager.continueOn (ARCHITECTURE §5.8).

import type {
  Account, AccountId, Conversation, HandoffPackage, HandoffPreview, RankedCandidate, Segment, SwitchPreview, SwitchWarningKind,
} from '@shared/models';
import { accountAvailability, crossesOrgBoundary, orgLabel } from '@shared/accounts';
import { switchEffort } from '@shared/effort';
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
    const modelAvailable = modelAvailableOn(to, c.model);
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
    if (to.status === 'needs_signin' || to.status === 'error') warn('disconnected', `${to.alias} needs to be connected again`);
    const block = targetState?.block;
    if (block && (block.resetsAt === null || block.resetsAt > now)) {
      warn('limited', `${to.alias} reached its usage limit${block.resetsAt !== null ? ` · ${formatResetsIn(block.resetsAt, now)}` : ''}`);
    }
    if (blockedByProjectPolicy) warn('project_policy', `${to.alias} is not allowed in ${project!.name}`);
    if (crosses) warn('cross_org', `This conversation's history is sent to ${orgLabel(to)}`);
    if (modelAvailable === false) warn('model', `${c.model} may not be available on ${to.alias}`);
    if (contextTokens >= 100_000) warn('large_context', `Large context (about ${Math.round(contextTokens / 1000)}k tokens): the first reply on ${to.alias} rebuilds it`);
    const { effort, warning: effortWarning } = switchEffort(c.effort, to, modelAvailable === false ? undefined : c.model);
    if (effortWarning) warn('effort', effortWarning);
    return {
      fromAccountId: from.id, toAccountId: to.id,
      crossesOrgBoundary: crosses,
      blockedByProjectPolicy,
      modelAvailable,
      contextTokens,
      configDiffs: configDiffs(from, to),
      targetUsage: targetState?.snapshot,
      warnings,
      warningKinds,
      effort,
    };
  };

  const conversations: HandoffMock['conversations'] = {
    previewSwitch: (id, toAccountId) => ctx.reply(previewSwitch(ctx.findConversation(id), toAccountId)),
    handoffPreview: (id, toAccountId) => {
      const c = ctx.findConversation(id);
      const base = previewSwitch(c, toAccountId);
      const names = (accountId: AccountId) => (ctx.accountById(accountId)?.mcpServers ?? []).map((s) => s.name);
      const preview: HandoffPreview = {
        ...base,
        mcpBefore: names(base.fromAccountId),
        mcpAfter: names(base.toAccountId),
        recommendedMode: (base.contextTokens ?? 0) >= 100_000 ? 'summary' : 'full_history',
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
      if (to.status === 'needs_signin' || to.status === 'error') return ctx.fail(`${to.alias} needs to be connected again`);
      const check = previewSwitch(c, to.id);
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
      const seg: Segment = {
        id: `seg-${sid.slice(0, 8)}`, index: c.segments.length, accountId: to.id, configDir: to.configDir, claudeSessionId: sid,
        transcriptPath: `${to.configDir ?? `${ctx.home}/.claude`}/projects/${slugOfPath(c.cwd)}/${sid}.jsonl`, startedAt: ctx.now(),
        forkedFromSegmentId: opts.mode === 'full_history' ? last?.id : undefined, handoffMode: opts.mode,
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
      // SessionManager: a clean continuation without a message still starts the target with CLEAN_START_PROMPT.
      if (opts.mode === 'clean' && !opts.message) return send(id, "Let's continue working on this project.");
      return send(id, opts.message ?? 'Continue from where you left off.');
    },
  };

  const usage: HandoffMock['usage'] = {
    rankFor: (conversationId) => {
      // The shared TF 4.6 ranking, like main's usage.rankFor (one candidate per account; the current one last and ineligible).
      const c = ctx.findConversation(conversationId);
      const ranked: RankedCandidate[] = rankAccounts({
        accounts: data.accounts, states: data.usage, currentAccountId: ctx.currentAccountId(c), sessionModel: c.model ?? data.live.get(c.id)?.model,
        now: ctx.now(), allowedAccountIds: ctx.projectOf(c.projectId)?.allowedAccountIds,
      });
      return ctx.reply(ranked);
    },
  };

  return { conversations, usage };
}
