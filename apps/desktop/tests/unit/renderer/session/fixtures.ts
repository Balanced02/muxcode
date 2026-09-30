// Shared helpers for the session view tests (jsdom). Placeholder data only.
import { vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Account } from '@shared/models';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';

export const HARBOR = '/Users/alex/Projects/harbor';

/**
 * This thread's CPU time in ms (user + system), for cost budgets. Unlike the wall clock it leaves out the time the thread waits for a
 * core, which under the full suite (every core busy with other test workers) can be most of it.
 */
export function threadCpuMs(): number {
  const p = process as NodeJS.Process & { threadCpuUsage?: () => NodeJS.CpuUsage };
  const u = p.threadCpuUsage ? p.threadCpuUsage() : process.cpuUsage();
  return (u.user + u.system) / 1000;
}

/** jsdom gaps Radix and the transcript touch. */
export function installDomShims(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!('ResizeObserver' in globalThis)) {
    class FakeResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
  if (!('requestAnimationFrame' in globalThis)) vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
}

export function resetSessionStore(): void {
  useSessionStore.setState({ sessions: {}, drafts: {}, attachments: {}, sending: {} });
}

const account = (id: string, alias: string, color: string, monogram: string): Account => ({
  id, alias, color, monogram, configDir: null, origins: [{ kind: 'default' }], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0,
});

export const ACCOUNTS = {
  claude: account('acc-claude', 'claude', '#D97757', 'CL'),
  work: account('acc-claude-work', 'claude-work', '#8C7AE6', 'CW'),
};

export function seedAccounts(): void {
  useAccountsStore.setState({ accounts: [ACCOUNTS.claude, ACCOUNTS.work], status: 'ready' });
}

let seq = 0;
const base = () => ({ ts: 1_000 + ++seq, segmentIndex: 0 });

export const user = (id: string, text: string, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text, ...base(), ...extra });
export const text = (id: string, body: string, extra: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem =>
  ({ kind: 'assistant_text', id, text: body, ...base(), ...extra });
export const tool = (
  id: string, name: string, input: unknown, status: 'running' | 'done' | 'error' | 'denied' = 'done', extra: Partial<Extract<ChatItem, { kind: 'tool_use' }>> = {},
): Extract<ChatItem, { kind: 'tool_use' }> => ({ kind: 'tool_use', id, toolUseId: `toolu_${id}`, name, input, status, ...base(), ...extra });
export const result = (id: string, extra: Partial<Extract<ChatItem, { kind: 'turn_result' }>> = {}): ChatItem =>
  ({ kind: 'turn_result', id, durationMs: 1_200, isError: false, ...base(), ...extra });
