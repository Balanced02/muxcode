// Accounts + login attempts. Patched by `accounts.changed` / `login.changed` (lib/bootstrap.ts wires the events).

import { create } from 'zustand';
import type { Account, AccountId } from '@shared/models';
import type { LoginAttemptInfo } from '@shared/ipc';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

export interface AccountsState {
  accounts: Account[];
  status: LoadStatus;
  error?: string;
  /** Latest state of every login attempt seen this run, by attemptId (login.changed). */
  loginAttempts: Record<string, LoginAttemptInfo>;
  /** Accounts with a refresh in flight. */
  refreshing: Record<AccountId, boolean>;

  load(): Promise<void>;
  /** accounts.refresh for one account, or every account when omitted. */
  refresh(id?: AccountId): Promise<void>;
  /** "All new sessions" default (accounts.setDefault); null clears. Updates appStore.settings. */
  setDefault(id: AccountId | null): Promise<void>;
  update(id: AccountId, patch: { alias?: string; color?: string; tierWeight?: number }): Promise<Account | undefined>;
  applyAccounts(accounts: Account[]): void;
  applyLoginAttempt(attempt: LoginAttemptInfo): void;
}

export const useAccountsStore = create<AccountsState>()((set, get) => ({
  accounts: [],
  status: 'idle',
  loginAttempts: {},
  refreshing: {},

  async load() {
    set({ status: get().accounts.length ? 'ready' : 'loading', error: undefined });
    try {
      set({ accounts: await api.accounts.list(), status: 'ready' });
    } catch (err) {
      set({ status: 'error', error: errorMessage(err) });
    }
  },

  async refresh(id) {
    const ids = id ? [id] : get().accounts.map((a) => a.id);
    set({ refreshing: { ...get().refreshing, ...Object.fromEntries(ids.map((x) => [x, true])) } });
    await Promise.all(ids.map(async (accountId) => {
      try {
        const account = await api.accounts.refresh(accountId);
        set({ accounts: get().accounts.map((a) => (a.id === account.id ? account : a)) });
      } catch (err) {
        useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't refresh the account", detail: errorMessage(err) });
      } finally {
        const { [accountId]: _done, ...rest } = get().refreshing;
        void _done;
        set({ refreshing: rest });
      }
    }));
  },

  async setDefault(id) {
    try {
      const settings = await api.accounts.setDefault(id);
      const app = useAppStore.getState();
      useAppStore.setState({ settings, appInfo: app.appInfo ? { ...app.appInfo, settings } : undefined });
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't set the default account", detail: errorMessage(err) });
    }
  },

  async update(id, patch) {
    try {
      const account = await api.accounts.update(id, patch);
      set({ accounts: get().accounts.map((a) => (a.id === account.id ? account : a)) });
      return account;
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't update the account", detail: errorMessage(err) });
      return undefined;
    }
  },

  applyAccounts(accounts) {
    set({ accounts, status: 'ready', error: undefined });
  },

  applyLoginAttempt(attempt) {
    set({ loginAttempts: { ...get().loginAttempts, [attempt.attemptId]: attempt } });
  },
}));

/** Account by id (undefined while loading or when unknown). */
export function selectAccount(s: Pick<AccountsState, 'accounts'>, id: AccountId | undefined): Account | undefined {
  return id === undefined ? undefined : s.accounts.find((a) => a.id === id);
}

export function useAccount(id: AccountId | undefined): Account | undefined {
  return useAccountsStore((s) => selectAccount(s, id));
}
