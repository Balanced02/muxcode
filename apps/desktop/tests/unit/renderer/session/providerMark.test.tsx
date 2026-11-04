// @vitest-environment jsdom
// A Grok turn is visibly Grok's (DESIGN §6.1, §2; grok design §9 Marks): the turn header's mark and label follow the segment that wrote the
// turn, a Claude turn keeps ClaudeMark exactly as before, and the pending turn names the agent the session runs on now.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { AgentProvider } from '@shared/providers';
import type { LiveSessionState } from '@shared/models';
import { SessionChatProvider, currentProviderOf, segmentProviders } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { ProviderMark } from '../../../../src/renderer/src/components/ui/Surfaces';
import { ClaudeSaid } from '../../../../src/renderer/src/components/mission/inbox/ClaudeSaid';
import { HARBOR, installDomShims, result, seedAccounts, text, tool, user } from './fixtures';

beforeAll(installDomShims);
beforeEach(seedAccounts);
afterEach(cleanup);

const items: ChatItem[] = [
  user('u0', 'Plan the berth screen'),
  text('a0', 'Here is the plan.'),
  result('r0'),
  { kind: 'account_switch', id: 'switch:seg-1', fromAccountId: 'acc-claude', toAccountId: 'acc-grok', ts: Date.now(), segmentIndex: 1, handoffMode: 'summary' },
  user('u1', 'Continue the plan', { segmentIndex: 1, handoffSummary: true }),
  tool('w1', 'Write', { file_path: `${HARBOR}/probe.txt`, content: 'hi' }, 'done', { segmentIndex: 1 }),
  text('a1', 'Wrote probe.txt.', { segmentIndex: 1 }),
];

const withProviders = (ui: React.ReactElement, providerAt?: (i?: number) => AgentProvider) => (
  <SessionChatProvider value={{ conversationId: 'conv-1', cwd: HARBOR, userInitial: 'A', focusBanner: () => true, ...(providerAt ? { providerAt } : {}) }}>{ui}</SessionChatProvider>
);

describe('the turn header follows the segment\'s agent', () => {
  it('a Claude segment\'s turn keeps ClaudeMark and "Claude"; a Grok segment\'s turn has the Grok mark and "Grok"', () => {
    render(withProviders(<Transcript items={items} />, segmentProviders([1], 1, 'grok')));
    const turns = screen.getAllByTestId('assistant-turn');
    expect(turns).toHaveLength(2);
    expect(turns[0]!.getAttribute('data-provider')).toBeNull();
    expect(within(turns[0]!).getByLabelText('Claude')).toBeTruthy();
    expect(turns[0]!.querySelector('[data-provider-mark]')).toBeNull();
    expect(turns[0]!.querySelector('svg')).toBeTruthy();   // the asterisk
    expect(turns[1]!.getAttribute('data-provider')).toBe('grok');
    expect(within(turns[1]!).getByLabelText('Grok')).toBeTruthy();
    expect(turns[1]!.querySelector('[data-provider-mark="grok"]')?.textContent).toBe('G');
  });

  it('without a lookup (the Inbox, older callers) every turn is Claude\'s, as before', () => {
    render(withProviders(<Transcript items={items} />));
    expect(screen.getAllByTestId('assistant-turn').map((t) => t.getAttribute('data-provider'))).toEqual([null, null]);
    expect(document.querySelector('[data-provider-mark]')).toBeNull();
  });

  it('the pending turn and the typing dots name the agent the session runs on now', () => {
    render(withProviders(<Transcript items={items.slice(0, 5)} running />, segmentProviders([1], 1, 'grok')));
    expect(screen.getByRole('status', { name: 'Grok is working' })).toBeTruthy();
    cleanup();
    render(withProviders(<Transcript items={items.slice(0, 3)} running />, segmentProviders([], 0, 'claude')));
    expect(screen.getByRole('status', { name: 'Claude is working' })).toBeTruthy();
  });
});

describe("the Inbox's last words (ClaudeSaid)", () => {
  it('a Grok session\'s carry the Grok mark and read "Grok said:"; a Claude one keeps the asterisk and "Claude said:"', () => {
    const { rerender } = render(<ClaudeSaid text="Wrote probe.txt." loading={false} provider="grok" />);
    const said = screen.getByTestId('inbox-claude-said');
    expect(said.textContent).toContain('Grok said: ');
    expect(said.querySelector('[data-provider-mark="grok"]')?.textContent).toBe('G');
    rerender(<ClaudeSaid text="Here is the plan." loading={false} />);
    expect(screen.getByTestId('inbox-claude-said').textContent).toContain('Claude said: ');
    expect(document.querySelector('[data-provider-mark]')).toBeNull();
  });
});

describe('segmentProviders', () => {
  it('reads recorded segments by index; an index not recorded yet, or none, is the session\'s current agent', () => {
    const at = segmentProviders([1, 3], 3, 'grok');
    expect([0, 1, 2, 3].map((i) => at(i))).toEqual(['claude', 'grok', 'claude', 'grok']);
    expect(at(4)).toBe('grok');
    expect(at()).toBe('grok');
    expect(segmentProviders([], -1, 'claude')(0)).toBe('claude');
    const mixed = segmentProviders([1], 2, 'copilot', [2]);
    expect([0, 1, 2, 3].map((i) => mixed(i))).toEqual(['claude', 'grok', 'copilot', 'copilot']);
    const withCodex = segmentProviders([1], 3, 'codex', [2], [3]);
    expect([0, 1, 2, 3, 4].map((i) => withCodex(i))).toEqual(['claude', 'grok', 'copilot', 'codex', 'codex']);
  });
});

describe('currentProviderOf (SessionView: the agent the session runs on now)', () => {
  it('an open session\'s live state is untagged (main does not tag it): the latest segment decides, else the account', () => {
    // As SessionManager.open returns it (getLive): no provider.
    const live: LiveSessionState = { conversationId: 'conv-1', phase: 'closed', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [] };
    expect(currentProviderOf(live, { provider: 'grok' }, {})).toBe('grok');
    expect(currentProviderOf(live, {}, { provider: 'grok' })).toBe('claude');
    expect(currentProviderOf(live, undefined, { provider: 'grok' })).toBe('grok');
    expect(currentProviderOf(undefined, undefined, undefined)).toBe('claude');
    expect(currentProviderOf({ provider: 'grok' }, {}, {})).toBe('grok');
  });
});

describe('ProviderMark', () => {
  it('is ClaudeMark for Claude and a neutral "G" tile of the same size for Grok', () => {
    const { container } = render(<div><ProviderMark provider="claude" size={24} /><ProviderMark provider="grok" size={24} /></div>);
    const [claude, grok] = Array.from(container.firstElementChild!.children) as HTMLElement[];
    expect(claude!.querySelector('svg')).toBeTruthy();
    expect(grok!.textContent).toBe('G');
    expect(grok!.getAttribute('aria-hidden')).toBe('true');
    expect([grok!.style.width, grok!.style.height, grok!.style.borderRadius]).toEqual([claude!.style.width, claude!.style.height, claude!.style.borderRadius]);
    expect(grok!.className).toContain('bg-surface-3');
  });
});
