// accounts.refresh (ARCHITECTURE §5.10 IPC table): a Claude account's Refresh also re-reads its usage (UsageMonitor.refresh), so an early
// reset — a spent usage-limit reset credit — lifts its limit at once (TF 4.5). Grok and Codex read their usage in AccountService (D14).
import { describe, expect, it, vi } from 'vitest';
import type { Account } from '@shared/models';
import { createHandlers, type HandlerDeps, type HandlerScope } from '../../../../src/main/ipc/handlers';

const scope: HandlerScope = {
  owner: 'main', released: false, watches: new Map(), agentWatches: new Map(), browserWatches: new Set(), browserSurfaces: new Map(),
  terminals: new Set(), handlers: undefined,
};

function setup(accounts: Partial<Account>[]) {
  const order: string[] = [];
  const accountService = {
    get: (id: string) => accounts.find((a) => a.id === id) as Account | undefined,
    refresh: vi.fn(async (id: string) => { order.push(`accounts:${id}`); return accounts.find((a) => a.id === id) as Account; }),
  };
  const usage = { refresh: vi.fn(async (id?: string) => { order.push(`usage:${id}`); return []; }) };
  const h = createHandlers({ accounts: accountService, usage } as unknown as HandlerDeps, scope, new Map());
  return { h, accountService, usage, order };
}

describe('accounts.refresh', () => {
  it('a Claude account: the account check and a usage refresh of that account, both awaited', async () => {
    const { h, usage, order } = setup([{ id: 'claude-work', alias: 'Work' }]);
    const a = await h.accounts.refresh('claude-work');
    expect(a).toMatchObject({ id: 'claude-work' });
    expect(usage.refresh).toHaveBeenCalledWith('claude-work');
    expect(order.sort()).toEqual(['accounts:claude-work', 'usage:claude-work']);
  });

  it('a Grok, Codex or Copilot account, or an unknown id: no usage refresh from here', async () => {
    const { h, usage } = setup([{ id: 'grok-team', provider: 'grok' }, { id: 'codex-1', provider: 'codex' }, { id: 'gh', provider: 'copilot' }] as Partial<Account>[]);
    await h.accounts.refresh('grok-team');
    await h.accounts.refresh('codex-1');
    await h.accounts.refresh('gh');
    await h.accounts.refresh('acc-gone').catch(() => undefined);
    expect(usage.refresh).not.toHaveBeenCalled();
  });
});
