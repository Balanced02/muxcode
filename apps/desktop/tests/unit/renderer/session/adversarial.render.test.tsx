// @vitest-environment jsdom
// Streaming render cost (DESIGN §7 "streaming text appears without layout jumps"): with a long transcript, a streaming delta
// re-renders only the turn it changes and the DOM stays bounded by the transcript window. Markdown is replaced by a counter.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { TRANSCRIPT_WINDOW, Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { upsertItems } from '../../../../src/renderer/src/state/sessionStore';
import { HARBOR, installDomShims, result, seedAccounts, text, tool, user } from './fixtures';

const renders = new Map<string, number>();
vi.mock('../../../../src/renderer/src/components/ui/Markdown', () => ({
  Markdown: ({ children }: { children: string }) => {
    renders.set(children, (renders.get(children) ?? 0) + 1);
    return <div data-testid="md">{children}</div>;
  },
}));

beforeAll(() => {
  installDomShims();
  seedAccounts();
});
afterEach(cleanup);

const withContext = (ui: React.ReactElement) => (
  <SessionChatProvider value={{ conversationId: 'conv-1', cwd: HARBOR, userInitial: 'A', focusBanner: () => true }}>{ui}</SessionChatProvider>
);

describe('Transcript streaming render cost', () => {
  it('3k items: a streaming delta re-renders only the active turn, and the DOM stays windowed', async () => {
    const base: ChatItem[] = [];
    for (let i = 0; i < 750; i++) {
      base.push(user(`u${i}`, `Prompt ${i}`), text(`a${i}`, `Answer number ${i}`), tool(`t${i}`, 'Read', { file_path: `${HARBOR}/src/f${i}.ts` }), result(`r${i}`));
    }
    let state = upsertItems([], {}, base, true);
    const { rerender } = render(withContext(<Transcript items={state.items} running />));
    expect(screen.getAllByTestId('assistant-turn').length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW);
    // A new prompt ends the previous turn's "working" state (one re-render of that turn).
    state = upsertItems(state.items, state.index, [user('u-live', 'One more thing')]);
    await act(async () => {
      rerender(withContext(<Transcript items={state.items} running />));
    });
    const visibleAnswer = `Answer number ${749}`;
    const before = renders.get(visibleAnswer) ?? 0;
    expect(before).toBeGreaterThan(0);

    let body = '';
    const started = performance.now();
    for (let i = 0; i < 400; i++) {
      body += `token${i} `;
      state = upsertItems(state.items, state.index, [text('msg_live:0', body, { streaming: true })]);
      await act(async () => {
        rerender(withContext(<Transcript items={state.items} running />));
      });
    }
    const perDelta = (performance.now() - started) / 400;
    expect(renders.get(visibleAnswer)).toBe(before);   // older turns are memoised
    expect(state.items).toHaveLength(3002);
    expect(screen.getAllByTestId('assistant-turn').length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW * 2 + 1);
    expect(perDelta).toBeLessThan(25);
    // Throttled while streaming, but the latest text always lands.
    await waitFor(() => expect(screen.getAllByTestId('md').at(-1)!.textContent).toBe(body));
    const live = renders.get(body) ?? 0;
    expect(live).toBeGreaterThan(0);
  });

  it('throttles markdown renders of a long streaming block and renders the committed block at once', async () => {
    const para = 'The header uses a fixed height, so compact windows overlap the avatar. ';
    let body = para.repeat(400);   // ~28 KB: at most one render every ~140 ms
    const items = (streaming: boolean): ChatItem[] => [user('u1', 'Explain'), text('msg_long:0', body, { streaming })];
    const { rerender } = render(withContext(<Transcript items={items(true)} running />));
    let distinct = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      body += `more${i} `;
      await act(async () => {
        rerender(withContext(<Transcript items={items(true)} running />));
      });
    }
    for (const [k] of renders) if (k.startsWith(para) && !seen.has(k)) {
      seen.add(k);
      distinct++;
    }
    expect(distinct).toBeLessThan(10);   // 60 deltas in well under a second
    await act(async () => {
      rerender(withContext(<Transcript items={items(false)} running={false} />));
    });
    expect(screen.getAllByTestId('md').at(-1)!.textContent).toBe(body);
  });
});
