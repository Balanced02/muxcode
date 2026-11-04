// Handoff draft (DESIGN §6.3, ARCHITECTURE §6 renderer data rules): conversations.handoffPreview -> the user's choices (mode,
// included context items, edited summary sections, cross-org acknowledgement) -> optional regenerateHandoffSummary on the
// TARGET account -> conversations.continueOn({ mode, package, acknowledgeCrossOrg }). One draft at a time (the handoff route).
// A move to or from Grok (ARCHITECTURE §2e, §5.16) takes the modes the preview leaves available, and always the acknowledgement.

import { create } from 'zustand';
import type {
  Account, AccountUsageState, AppSettings, ContextItemKey, HandoffMode, HandoffPackage, HandoffPreview, HandoffSections, Project,
} from '@shared/models';
import type { ContinueOnOptions } from '@shared/ipc';
import type { HandoffDraftCarry } from '@shared/sessionWindows';
import { accountAvailability } from '@shared/accounts';
import {
  availableHandoffMode, crossesProvider, handoffModeUnavailableReason, handoffUnavailable, providerOf, regenerateUnavailableReason,
} from '@shared/providers';
import { api, errorMessage } from '../lib/api';
import { useAccountsStore } from './accountsStore';
import { useAppStore, type LoadStatus } from './appStore';
import { useProjectsStore } from './projectsStore';
import { useUsageStore } from './usageStore';

export const SECTION_KEYS = ['project', 'objective', 'decisions', 'next'] as const satisfies readonly (keyof HandoffSections)[];
export type SectionKey = (typeof SECTION_KEYS)[number];

export interface SectionInclusion {
  /** 'dropped': the whole section is left out; 'trimmed': some of its lines are; 'included': sent as edited. */
  state: 'included' | 'trimmed' | 'dropped';
  /** Short hint for the section label ("file list left out"). */
  note?: string;
}

/**
 * What the unchecked context items do to one summary section, mirroring renderHandoffSummary (main sessions/handoff.ts): OBJECTIVE and
 * DECISIONS are dropped with their items; PROJECT and NEXT are always sent, minus their "Files:" / "Changed:" / task lines; OBJECTIVE
 * loses its "Progress:" lines without the conversation summary. The label must not claim text is withheld when it is still sent.
 */
export function sectionInclusion(key: SectionKey, included: Readonly<Record<ContextItemKey, boolean>>): SectionInclusion {
  const trimmed = (parts: string[]): SectionInclusion => (parts.length ? { state: 'trimmed', note: `${parts.join(' and ')} left out` } : { state: 'included' });
  switch (key) {
    case 'project':
      return trimmed([...(included.files ? [] : ['file list']), ...(included.working_tree ? [] : ['working tree'])]);
    case 'objective':
      return included.objective ? trimmed(included.conversation ? [] : ['progress']) : { state: 'dropped', note: 'not included' };
    case 'decisions':
      return included.decisions ? { state: 'included' } : { state: 'dropped', note: 'not included' };
    case 'next':
      return trimmed(included.tasks ? [] : ['task list']);
  }
}

export type SubmitPhase = 'idle' | 'submitting' | 'done' | 'error';

/**
 * The draft is HandoffDraftCarry (@shared/sessionWindows: what goes with the session to another window) plus what only means something
 * while it runs here: the session, a regenerate in flight, and the submit.
 */
export interface HandoffDraft extends HandoffDraftCarry {
  conversationId: string;
  status: LoadStatus;
  regenerating: boolean;
  submit: SubmitPhase;
  submitError?: string;
  /**
   * Brought from another window with its session (the carry): the handoff view that opens on it keeps it as it is — the edited
   * sections, the mode, the acknowledgement — and asks for no new preview (a regenerate costs a request on the target account).
   */
  restored?: boolean;
}

const EMPTY_SECTIONS: HandoffSections = { project: '', objective: '', decisions: '', next: '' };
const ALL_INCLUDED: Record<ContextItemKey, boolean> = { objective: true, conversation: true, files: true, working_tree: true, decisions: true, tasks: true };

export function countWords(sections: HandoffSections): number {
  return SECTION_KEYS.map((k) => sections[k]).join(' ').split(/\s+/).filter(Boolean).length;
}

/** The (edited) package continueOn receives: the preview's items with the user's included flags, the edited sections. */
export function draftPackage(d: Pick<HandoffDraft, 'preview' | 'included' | 'sections' | 'generatedBy' | 'generatedAt'>): HandoffPackage | undefined {
  const pkg = d.preview?.package;
  if (!pkg) return undefined;
  return {
    ...pkg,
    items: pkg.items.map((i) => ({ ...i, included: d.included[i.key] ?? i.included })),
    sections: { ...d.sections },
    wordCount: countWords(d.sections),
    generatedBy: d.generatedBy,
    generatedAt: d.generatedAt,
  };
}

/**
 * Cross-organisation continuation needs the checkbox (ARCHITECTURE §0 rule 7) unless the user turned the confirmation off. A change of
 * provider (`crossesProvider`: Claude ↔ Grok) always does: what the handoff carries goes to another company (grok design R6).
 */
export function requiresCrossOrgAck(
  preview: Pick<HandoffPreview, 'crossesOrgBoundary' | 'crossesProvider'> | undefined, settings: Pick<AppSettings, 'confirmCrossOrgSwitch'> | undefined,
): boolean {
  return !!preview?.crossesProvider || (!!preview?.crossesOrgBoundary && settings?.confirmCrossOrgSwitch !== false);
}

/**
 * Why `mode` is not available for this move (the reason its disabled card shows), or undefined: the preview's own
 * `unavailableModes`, else the shared rule for the two accounts' providers (§2e handoffModes) — main refuses it either way.
 */
export function modeUnavailable(
  mode: HandoffMode, preview: Pick<HandoffPreview, 'unavailableModes'> | undefined, o: Pick<BlockerContext, 'target' | 'source'>,
): string | undefined {
  const own = preview?.unavailableModes?.[mode];
  if (own) return own;
  return o.target ? handoffModeUnavailableReason(mode, o.source ? providerOf(o.source) : undefined, providerOf(o.target), o.target.alias) : undefined;
}

export function continueOptions(d: Pick<HandoffDraft, 'mode' | 'acknowledgeCrossOrg' | 'preview' | 'included' | 'sections' | 'generatedBy' | 'generatedAt'>): ContinueOnOptions {
  const opts: ContinueOnOptions = { mode: d.mode };
  if (d.acknowledgeCrossOrg) opts.acknowledgeCrossOrg = true;
  if (d.mode === 'summary') opts.package = draftPackage(d);
  return opts;
}

export interface BlockerContext {
  target?: Account;
  /** The account the session runs on now (the preview's `fromAccountId`), when known: its provider decides the modes, as the target's. */
  source?: Account;
  /** The Mac runs Grok sessions (AppInfo.grokBinary present): without them a Grok side blocks, as main refuses it (§2e handoffUnavailable). */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (AppInfo.copilotBinary present). Absent leaves them on. */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (AppInfo.codexBinary present). Absent is off. */
  codexSessions?: boolean;
  targetUsage?: AccountUsageState;
  settings?: Pick<AppSettings, 'confirmCrossOrgSwitch'>;
  /** The session's project: its current `allowedAccountIds` are checked too (the preview can predate a policy change). */
  project?: Pick<Project, 'allowedAccountIds'>;
  now?: number;
}

/**
 * Why Continue is disabled, or null. Order: loading, target gone, already continued, same account, a Grok side while the Mac runs no
 * Grok sessions (ARCHITECTURE §2e — main refuses it too), a mode the target can't take (a stale pick: full history across providers),
 * policy, target state, acknowledgement.
 */
export function continueBlocker(d: Pick<HandoffDraft, 'status' | 'preview' | 'acknowledgeCrossOrg' | 'submit' | 'mode'>, o: BlockerContext): string | null {
  const p = d.preview;
  if (d.status !== 'ready' || !p) return 'Loading the handoff preview…';
  const alias = o.target?.alias ?? 'this account';
  if (!o.target) return 'This account is no longer connected to MuxCode';
  if (d.submit === 'done') return `This session already continues on ${alias}`;
  if (p.fromAccountId === p.toAccountId) return `This session already runs on ${alias}`;
  const grok = handoffUnavailable(o.source, o.target, o.grokSessions === true, o.copilotSessions === true, o.codexSessions === true);
  if (grok) return grok;
  const mode = modeUnavailable(d.mode, p, o);
  if (mode) return mode;
  const allowed = o.project?.allowedAccountIds;
  if (p.blockedByProjectPolicy || (allowed && !allowed.includes(p.toAccountId))) return `${alias} isn't allowed in this project`;
  const availability = accountAvailability(o.target, o.targetUsage, undefined, o.now);
  if (availability.kind === 'disconnected') return `${alias} needs to be connected again`;
  if (availability.kind === 'limited') return `${alias} is ${availability.label.charAt(0).toLowerCase()}${availability.label.slice(1)}`;
  if (requiresCrossOrgAck(p, o.settings) && !d.acknowledgeCrossOrg) return `Confirm the ${noticeName(p)} to continue`;
  return null;
}

/** What the acknowledgement is called where a blocker points at it: the provider notice for a change of provider, else the organisation's. */
export function noticeName(preview: Pick<HandoffPreview, 'crossesProvider'> | undefined): string {
  return preview?.crossesProvider ? 'provider notice' : 'organisation notice';
}

export interface HandoffState {
  draft: HandoffDraft | null;
  /** Mode requested before the view opens (palette "Summarise this session for handoff"), by conversation id. */
  modeRequests: Record<string, HandoffMode>;

  requestMode(conversationId: string, mode: HandoffMode): void;
  /** Puts back a draft that came with its session from another window (`restored`: the next `open` keeps it). */
  restore(conversationId: string, carry: HandoffDraftCarry): void;
  /** The session's draft as it goes to another window, without what only means something here (a regenerate, a submit); undefined when none. */
  carryOf(conversationId: string): HandoffDraftCarry | undefined;
  /** Start (or restart) a draft for this conversation and target and load the preview. */
  open(conversationId: string, toAccountId: string): Promise<void>;
  reload(): Promise<void>;
  close(): void;
  setMode(mode: HandoffMode): void;
  toggleItem(key: ContextItemKey): void;
  setSection(key: SectionKey, value: string): void;
  setAcknowledge(value: boolean): void;
  setContextOpen(open: boolean): void;
  regenerate(): Promise<void>;
  undoRegenerate(): void;
  /** conversations.continueOn with the current choices. Resolves true on success. */
  submit(): Promise<boolean>;
}

const sameDraft = (d: HandoffDraft | null, conversationId: string, toAccountId: string) =>
  !!d && d.conversationId === conversationId && d.toAccountId === toAccountId;

/** The current target and source accounts, the target's usage, settings and the session's project, from the other stores (client-side enforcement). */
export function handoffContext(d: Pick<HandoffDraft, 'conversationId' | 'toAccountId' | 'preview'>): BlockerContext {
  const projects = useProjectsStore.getState();
  const projectId = projects.summaries.find((s) => s.conversation.id === d.conversationId)?.conversation.projectId;
  const accounts = useAccountsStore.getState().accounts;
  return {
    target: accounts.find((a) => a.id === d.toAccountId),
    source: d.preview ? accounts.find((a) => a.id === d.preview!.fromAccountId) : undefined,
    grokSessions: useAppStore.getState().appInfo?.grokBinary !== undefined,
    copilotSessions: useAppStore.getState().appInfo?.copilotBinary !== undefined,
    codexSessions: useAppStore.getState().appInfo?.codexBinary !== undefined,
    targetUsage: useUsageStore.getState().states[d.toAccountId],
    settings: useAppStore.getState().settings,
    project: projectId ? projects.projects.find((p) => p.id === projectId) : undefined,
  };
}

/**
 * Why Regenerate can't run on the target now (it is one request on the TARGET account, ARCHITECTURE §5.16), or null. The request
 * carries a conversation excerpt, so an organisation crossing needs the acknowledgement first (`crossOrg` = requiresCrossOrgAck). It is
 * a `claude` turn: a Grok target can't host it (`unavailable`, the preview's `regenerateUnavailable`; §2e regenerateUnavailableReason).
 */
export function regenerateBlocker(
  target: Account | undefined, usage: AccountUsageState | undefined, now?: number,
  o?: { crossOrg?: boolean; acknowledged?: boolean; source?: Account; grokSessions?: boolean; copilotSessions?: boolean; codexSessions?: boolean; unavailable?: string; crossesProvider?: boolean },
): string | null {
  if (!target) return 'This account is no longer connected to MuxCode';
  const grok = handoffUnavailable(o?.source, target, o?.grokSessions === true, o?.copilotSessions === true, o?.codexSessions === true);
  if (grok) return grok;
  const refused = o?.unavailable ?? regenerateUnavailableReason(providerOf(target), target.alias);
  if (refused) return refused;
  const a = accountAvailability(target, usage, undefined, now);
  if (a.kind === 'disconnected') return `${target.alias} needs to be connected again before it can regenerate the summary`;
  if (a.kind === 'limited') return `${target.alias} is limited; regenerating needs a request on it`;
  if (o?.crossOrg && !o.acknowledged) {
    const notice = o.crossesProvider || (o.source && crossesProvider(o.source, target)) ? 'provider notice' : 'organisation notice';
    return `Confirm the ${notice} below first: regenerating sends this conversation to ${target.alias}`;
  }
  return null;
}

export const useHandoffStore = create<HandoffState>()((set, get) => {
  /** Patch the draft only while it is still the one an async call started for. */
  const patch = (conversationId: string, toAccountId: string, p: Partial<HandoffDraft>) => {
    const d = get().draft;
    if (sameDraft(d, conversationId, toAccountId)) set({ draft: { ...d!, ...p } });
  };

  const load = async (conversationId: string, toAccountId: string) => {
    patch(conversationId, toAccountId, { status: 'loading', error: undefined });
    try {
      const preview = await api.conversations.handoffPreview(conversationId, toAccountId);
      const d = get().draft;
      if (!sameDraft(d, conversationId, toAccountId)) return;
      const pkg = preview.package;
      set({
        draft: {
          ...d!,
          status: 'ready',
          preview,
          // Never a card the target can't take (main's recommendation is clamped already; a touched or carried pick may not be).
          mode: availableHandoffMode(d!.modeTouched ? d!.mode : preview.recommendedMode, preview.unavailableModes),
          included: d!.sectionsEdited ? d!.included : Object.fromEntries(pkg.items.map((i) => [i.key, i.included])) as Record<ContextItemKey, boolean>,
          sections: d!.sectionsEdited ? d!.sections : { ...pkg.sections },
          generatedBy: d!.sectionsEdited ? d!.generatedBy : pkg.generatedBy,
          generatedAt: d!.sectionsEdited ? d!.generatedAt : pkg.generatedAt,
        },
      });
    } catch (err) {
      patch(conversationId, toAccountId, { status: 'error', error: errorMessage(err) });
    }
  };

  return {
    draft: null,
    modeRequests: {},

    requestMode(conversationId, mode) {
      set({ modeRequests: { ...get().modeRequests, [conversationId]: mode } });
    },

    restore(conversationId, carry) {
      const { status } = carry;
      set({
        draft: {
          ...carry, conversationId, restored: true, regenerating: false, submit: 'idle',
          // A preview still loading in the other window is loaded again here; one that had loaded (or failed) stays as it was.
          status: status === 'ready' && !carry.preview ? 'idle' : status,
        },
      });
    },

    carryOf(conversationId) {
      const d = get().draft;
      if (!d || d.conversationId !== conversationId) return undefined;
      const { conversationId: _id, regenerating: _r, submit: _s, submitError: _e, restored: _x, ...rest } = d;
      void _id; void _r; void _s; void _e; void _x;
      return rest;
    },

    async open(conversationId, toAccountId) {
      // A remount while continueOn is in flight keeps that draft: resetting it would re-enable Continue (double submit).
      const current = get().draft;
      if (sameDraft(current, conversationId, toAccountId) && current!.submit === 'submitting') return;
      // A draft that came with its session from another window is kept as it was (no new preview request), unless it has none to show.
      if (sameDraft(current, conversationId, toAccountId) && current!.restored) {
        set({ draft: { ...current!, restored: false } });
        if (current!.status !== 'ready') await load(conversationId, toAccountId);
        return;
      }
      const { [conversationId]: requested, ...rest } = get().modeRequests;
      set({
        modeRequests: rest,
        draft: {
          conversationId, toAccountId, status: 'loading', mode: requested ?? 'full_history', modeTouched: !!requested,
          included: { ...ALL_INCLUDED }, sections: { ...EMPTY_SECTIONS }, sectionsEdited: false, generatedBy: 'local', generatedAt: 0,
          regenerating: false, acknowledgeCrossOrg: false, contextOpen: true, submit: 'idle',
        },
      });
      await load(conversationId, toAccountId);
    },

    async reload() {
      const d = get().draft;
      if (d) await load(d.conversationId, d.toAccountId);
    },

    close() {
      set({ draft: null });
    },

    setMode(mode) {
      const d = get().draft;
      // A mode the target can't take is never chosen (its card is disabled; a palette request is clamped like the default).
      if (d?.preview?.unavailableModes?.[mode]) return;
      if (d && d.submit !== 'submitting') set({ draft: { ...d, mode, modeTouched: true, submitError: undefined, submit: d.submit === 'error' ? 'idle' : d.submit } });
    },

    toggleItem(key) {
      const d = get().draft;
      if (d) set({ draft: { ...d, included: { ...d.included, [key]: !d.included[key] }, sectionsEdited: true } });
    },

    setSection(key, value) {
      const d = get().draft;
      if (d) set({ draft: { ...d, sections: { ...d.sections, [key]: value }, sectionsEdited: true } });
    },

    setAcknowledge(acknowledgeCrossOrg) {
      const d = get().draft;
      if (d) set({ draft: { ...d, acknowledgeCrossOrg } });
    },

    setContextOpen(contextOpen) {
      const d = get().draft;
      if (d) set({ draft: { ...d, contextOpen } });
    },

    async regenerate() {
      const d = get().draft;
      if (!d || d.regenerating || d.status !== 'ready' || d.submit === 'submitting' || d.submit === 'done') return;
      const { conversationId, toAccountId } = d;
      const ctx = handoffContext(d);
      const crossOrg = requiresCrossOrgAck(d.preview, ctx.settings);
      const blocked = regenerateBlocker(ctx.target, ctx.targetUsage, undefined, {
        crossOrg, acknowledged: d.acknowledgeCrossOrg, source: ctx.source, grokSessions: ctx.grokSessions, copilotSessions: ctx.copilotSessions, codexSessions: ctx.codexSessions,
        unavailable: d.preview?.regenerateUnavailable, crossesProvider: d.preview?.crossesProvider === true,
      });
      if (blocked) {
        set({ draft: { ...d, regenerateError: blocked } });
        return;
      }
      patch(conversationId, toAccountId, { regenerating: true, regenerateError: undefined });
      try {
        const pkg = await (d.acknowledgeCrossOrg
          ? api.conversations.regenerateHandoffSummary(conversationId, toAccountId, { acknowledgeCrossOrg: true })
          : api.conversations.regenerateHandoffSummary(conversationId, toAccountId));
        const cur = get().draft;
        if (!sameDraft(cur, conversationId, toAccountId)) return;
        set({
          draft: {
            ...cur!,
            regenerating: false,
            undoSections: cur!.sections,
            undoGeneratedBy: cur!.generatedBy,
            undoGeneratedAt: cur!.generatedAt,
            sections: { ...pkg.sections },
            sectionsEdited: true,
            generatedBy: pkg.generatedBy,
            generatedAt: pkg.generatedAt,
          },
        });
      } catch (err) {
        patch(conversationId, toAccountId, { regenerating: false, regenerateError: errorMessage(err) });
      }
    },

    undoRegenerate() {
      const d = get().draft;
      if (!d?.undoSections || d.regenerating || d.submit === 'submitting') return;
      set({
        draft: {
          ...d, sections: d.undoSections, generatedBy: d.undoGeneratedBy ?? 'local', generatedAt: d.undoGeneratedAt ?? d.generatedAt,
          undoSections: undefined, undoGeneratedBy: undefined, undoGeneratedAt: undefined,
        },
      });
    },

    async submit() {
      const d = get().draft;
      if (!d || d.status !== 'ready' || d.submit === 'submitting' || d.submit === 'done') return false;
      // Policy, target state and the cross-org acknowledgement are enforced here too, not only by the disabled button.
      if (continueBlocker(d, handoffContext(d))) return false;
      const { conversationId, toAccountId } = d;
      patch(conversationId, toAccountId, { submit: 'submitting', submitError: undefined });
      try {
        await api.conversations.continueOn(conversationId, toAccountId, continueOptions(d));
        patch(conversationId, toAccountId, { submit: 'done' });
        return true;
      } catch (err) {
        patch(conversationId, toAccountId, { submit: 'error', submitError: errorMessage(err) });
        return false;
      }
    },
  };
});
