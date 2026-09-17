// Adversarial review (renderer-foundation): the mock implements the whole MuxApi like IPC does (always a promise), with placeholder
// data only (ARCHITECTURE §0 rule 9).
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, splitChannel } from '@shared/ipc';
import { MOCK_SCENARIOS, createMockMux } from '../../../../src/renderer/src/mock/mockMux';
import { createMockData } from '../../../../src/renderer/src/mock/data';

describe('mock MuxApi', () => {
  it('has a function for every IPC channel plus the preload-local members', () => {
    const mux = createMockMux();
    const missing = IPC_CHANNELS.filter((ch) => {
      const { group, method } = splitChannel(ch);
      return typeof (mux[group] as unknown as Record<string, unknown>)[method] !== 'function';
    });
    expect(missing).toEqual([]);
    expect(typeof mux.onEvent).toBe('function');
    expect(typeof mux.pathForFile).toBe('function');
  });

  it('rejects unknown ids instead of throwing synchronously (like ipcRenderer.invoke)', async () => {
    const mux = createMockMux({ loginDelayMs: 1 });
    const calls: [string, () => unknown][] = [
      ['accounts.update', () => mux.accounts.update('acc-nope', { alias: 'x' })],
      ['accounts.refresh', () => mux.accounts.refresh('acc-nope')],
      ['accounts.forget', () => mux.accounts.forget('acc-nope')],
      ['accounts.setDefault', () => mux.accounts.setDefault('acc-nope')],
      ['accounts.mcpServers', () => mux.accounts.mcpServers('acc-nope')],
      ['projects.update', () => mux.projects.update('proj-nope', { name: 'x' })],
      ['conversations.open', () => mux.conversations.open('conv-nope')],
      ['conversations.rename', () => mux.conversations.rename('conv-nope', 'x')],
      ['conversations.send', () => mux.conversations.send('conv-nope', 'hi')],
      ['conversations.handoffPreview', () => mux.conversations.handoffPreview('conv-nope', 'acc-claude')],
      ['conversations.previewSwitch', () => mux.conversations.previewSwitch('conv-carer-home', 'acc-nope')],
      ['git.removeWorktree', () => mux.git.removeWorktree('conv-nope')],
      ['usage.rankFor', () => mux.usage.rankFor('conv-nope')],
    ];
    for (const [name, call] of calls) {
      let result: unknown;
      expect(() => (result = call()), name).not.toThrow();
      expect(result, name).toBeInstanceOf(Promise);
      await expect(result as Promise<unknown>, name).rejects.toThrow(/unknown|not/i);
    }
  });

  it('replies with copies: mutating a reply never changes the backend state', async () => {
    const mux = createMockMux();
    const accounts = await mux.accounts.list();
    accounts[0]!.alias = 'mutated';
    expect((await mux.accounts.list())[0]!.alias).toBe('claude');
  });

  it('events stop after unsubscribe', async () => {
    const mux = createMockMux();
    const seen: string[] = [];
    const off = mux.onEvent((e) => seen.push(e.type));
    await mux.projects.update('proj-tempo', { name: 'Tempo 2' });
    off();
    await mux.projects.update('proj-tempo', { name: 'Tempo 3' });
    expect(seen).toEqual(['projects.changed']);
  });

  it('applies `latencyMs` to replies', async () => {
    const mux = createMockMux({ latencyMs: 40 });
    const t = Date.now();
    await mux.accounts.list();
    expect(Date.now() - t).toBeGreaterThanOrEqual(35);
  });
});

describe('mock data is placeholder-only (ARCHITECTURE §0 rule 9)', () => {
  const ALLOWED_EMAIL = /@example\.com$|\.example$/;
  const strings = (v: unknown, out: string[] = []): string[] => {
    if (typeof v === 'string') out.push(v);
    else if (v instanceof Map) for (const [k, x] of v) (strings(k, out), strings(x, out));
    else if (Array.isArray(v)) for (const x of v) strings(x, out);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
    return out;
  };

  it.each(MOCK_SCENARIOS)('%s: only example.com emails, all-zero UUIDs, /Users/alex paths and placeholder workspaces', (scenario) => {
    const all = strings(createMockData(Date.UTC(2026, 8, 16, 12), scenario));
    const emails = all.flatMap((s) => s.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []);
    expect(emails.filter((e) => !ALLOWED_EMAIL.test(e))).toEqual([]);
    const uuids = all.flatMap((s) => s.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi) ?? []);
    expect(uuids.filter((u) => !u.startsWith('00000000-0000-'))).toEqual([]);
    const homes = all.flatMap((s) => s.match(/\/Users\/[^/\s'"]+/g) ?? []);
    expect([...new Set(homes)].filter((h) => h !== '/Users/alex')).toEqual([]);
  });

  it('uses the design workspaces and account aliases', () => {
    const d = createMockData(0, 'default');
    expect(d.projects.map((p) => p.name)).toEqual(['Harbor', 'Tempo', 'Lumen Studio', 'Nimbus API']);
    expect(d.accounts.map((a) => a.alias)).toEqual(['claude', 'claude-work', 'claude-client', 'claude-ops']);
    expect(d.accounts.map((a) => a.monogram)).toEqual(['CL', 'CW', 'CC', 'CO']);
    // exact config dirs (ARCHITECTURE §0 rule 2): default null, others absolute without a trailing slash or ~
    expect(d.accounts.map((a) => a.configDir)).toEqual([null, '/Users/alex/.claude-work', '/Users/alex/.claude-client', '/Users/alex/.claude-ops']);
  });
});
