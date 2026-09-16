// Per-account usage states (usage.changed) and a short-lived cache of usage.rankFor per conversation.

import { create } from 'zustand';
import type { AccountId, AccountUsageState, RankedCandidate } from '@shared/models';
import { api, errorMessage } from '../lib/api';
import type { LoadStatus } from './appStore';

/** rankFor results older than this are refetched. usage.changed clears the cache. */
export const RANK_CACHE_MS = 30_000;

export interface RankCacheEntry {
  at: number;
  candidates: RankedCandidate[];
}

export interface UsageStoreState {
  states: Record<AccountId, AccountUsageState>;
  status: LoadStatus;
  error?: string;
  refreshing: boolean;
  ranks: Record<string, RankCacheEntry>;

  load(): Promise<void>;
  /** Probe now: one account or all. */
  refresh(accountId?: AccountId): Promise<void>;
  /** usage.rankFor with a RANK_CACHE_MS cache (`force` skips it). */
  rankFor(conversationId: string, o?: { force?: boolean }): Promise<RankedCandidate[]>;
  applyStates(states: AccountUsageState[]): void;
}

const byId = (states: AccountUsageState[]) => Object.fromEntries(states.map((s) => [s.accountId, s]));
/**
 * The latest rankFor request per conversation. Only that request may fill the cache: an answer superseded by a forced refetch, or
 * requested before usage changed (the map is cleared then), is returned to its caller but never cached.
 */
const inflightRanks = new Map<string, Promise<RankedCandidate[]>>();

export const useUsageStore = create<UsageStoreState>()((set, get) => ({
  states: {},
  status: 'idle',
  refreshing: false,
  ranks: {},

  async load() {
    set({ status: Object.keys(get().states).length ? 'ready' : 'loading', error: undefined });
    try {
      set({ states: byId(await api.usage.getAll()), status: 'ready' });
    } catch (err) {
      set({ status: 'error', error: errorMessage(err) });
    }
  },

  async refresh(accountId) {
    set({ refreshing: true });
    try {
      const states = await api.usage.refresh(accountId);
      inflightRanks.clear();
      // A one-account refresh may answer with just that account: merge instead of dropping the others.
      set({ states: accountId ? { ...get().states, ...byId(states) } : byId(states), status: 'ready', ranks: {} });
    } catch (err) {
      set({ error: errorMessage(err) });
    } finally {
      set({ refreshing: false });
    }
  },

  async rankFor(conversationId, o = {}) {
    const cached = get().ranks[conversationId];
    if (!o.force && cached && Date.now() - cached.at < RANK_CACHE_MS) return cached.candidates;
    const pending = inflightRanks.get(conversationId);
    if (pending && !o.force) return pending;
    const p: Promise<RankedCandidate[]> = api.usage.rankFor(conversationId).then((candidates) => {
      if (inflightRanks.get(conversationId) === p) set({ ranks: { ...get().ranks, [conversationId]: { at: Date.now(), candidates } } });
      return candidates;
    }).finally(() => {
      if (inflightRanks.get(conversationId) === p) inflightRanks.delete(conversationId);
    });
    inflightRanks.set(conversationId, p);
    return p;
  },

  applyStates(states) {
    inflightRanks.clear();
    set({ states: byId(states), status: 'ready', error: undefined, ranks: {} });
  },
}));

export function useUsage(accountId: AccountId | undefined): AccountUsageState | undefined {
  return useUsageStore((s) => (accountId ? s.states[accountId] : undefined));
}
