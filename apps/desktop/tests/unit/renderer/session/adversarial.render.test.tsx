// @vitest-environment jsdom
// Streaming render cost (DESIGN §7 "streaming text appears without layout jumps"): with a long transcript, a streaming delta
// re-renders only the turn it changes and the DOM stays bounded by the transcript window. Markdown is replaced by a counter.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { TRANSCRIPT_WINDOW, Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { upsertItems } from '@shared/transcript/items';
import { HARBOR, installDomShims, result, seedAccounts, text, threadCpuMs, tool, user } from './fixtures';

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

/**
 * The cost of one streaming delta into a 3k-item transcript, as a multiple of a delta into a 40-item one (the same work minus the
 * transcript's length). The windowed DOM and the memoised turns keep it a small constant; anything that grows with the length
 * (old turns re-rendering, a pass over every item that is quadratic) shows up in it. It used to be a 25 ms wall-clock mean, which
 * measured the machine instead: it read 34 ms under the full suite. How it is measured now, each part against one kind of noise:
 * - this thread's CPU time, not the wall clock: time spent waiting for a core is not work this code does;
 * - a ratio, because on a saturated machine even CPU time stretches (slower cores, cold caches): 4–13 ms per delta at load
 *   averages of 500–750 on 16 cores, while the ratio stayed at 1.9–3.5 in every run measured;
 * - the two sizes in alternating blocks of batches, each block opening with an unmeasured batch: the large transcript's leftover
 *   work spilled into whatever ran next (one batch each in turn doubled the small median) and hid regressions;
 * - medians over many short batches: GC and a throttle timer landing mid-batch are real but lumpy.
 * Negative check: de-duplicating the items by id with findIndex on every delta (quadratic) reads 9–14 and fails.
 */
const MAX_LENGTH_FACTOR = 6;
const BLOCKS = 4;
const PER_BLOCK = 6;
const PER_BATCH = 5;

/** A rendered transcript of `rounds` prompt / answer / Read / result rounds and a live prompt, that streams deltas into its answer. */
function mountTranscript(rounds: number, prefix = `r${rounds}-`) {
  const base: ChatItem[] = [];
  for (let i = 0; i < rounds; i++) {
    base.push(user(`u${i}`, `Prompt ${i}`), text(`a${i}`, `Answer number ${i}`), tool(`t${i}`, 'Read', { file_path: `${HARBOR}/src/f${i}.ts` }), result(`r${i}`));
  }
  let state = upsertItems([], {}, base, true);
  const r = render(withContext(<Transcript items={state.items} running />));
  let body = '';
  let n = 0;
  return {
    container: r.container,
    state: () => state,
    body: () => body,
    async update(items: ChatItem[]) {
      state = upsertItems(state.items, state.index, items);
      await act(async () => {
        r.rerender(withContext(<Transcript items={state.items} running />));
      });
    },
    /** Streams `count` deltas into the live answer; resolves this thread's mean CPU ms per delta. */
    async stream(count: number): Promise<number> {
      const c0 = threadCpuMs();
      for (let i = 0; i < count; i++) {
        body += `${prefix}${n++} `;
        state = upsertItems(state.items, state.index, [text('msg_live:0', body, { streaming: true })]);
        await act(async () => {
          r.rerender(withContext(<Transcript items={state.items} running />));
        });
      }
      return (threadCpuMs() - c0) / count;
    },
  };
}

describe('Transcript streaming render cost', () => {
  it('3k items: a streaming delta re-renders only the active turn, and the DOM stays windowed', async () => {
    const t = mountTranscript(750);   // 3000 items (+ the live prompt)
    const ref = mountTranscript(10);  // 40 items (+ the live prompt): the same work, minus the transcript's length
    const view = within(t.container);
    expect(view.getAllByTestId('assistant-turn').length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW);
    // A new prompt ends the previous turn's "working" state (one re-render of that turn).
    await t.update([user('u-live', 'One more thing')]);
    await ref.update([user('u-live', 'One more thing')]);
    const visibleAnswer = `Answer number ${749}`;
    const before = renders.get(visibleAnswer) ?? 0;
    expect(before).toBeGreaterThan(0);

    await t.stream(PER_BATCH);   // warm-up (JIT), not measured
    await ref.stream(PER_BATCH);
    // CPU ms per delta, batch by batch.
    const big: number[] = [];
    const small: number[] = [];
    for (let r = 0; r < BLOCKS; r++) {
      const order = r % 2 ? ([[ref, small], [t, big]] as const) : ([[t, big], [ref, small]] as const);
      for (const [x, into] of order) {
        await x.stream(PER_BATCH);   // settles what the other size left behind; not measured
        for (let b = 0; b < PER_BLOCK; b++) into.push(await x.stream(PER_BATCH));
      }
    }
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
    expect(med(big) / med(small)).toBeLessThan(MAX_LENGTH_FACTOR);

    expect(renders.get(visibleAnswer)).toBe(before);   // older turns are memoised
    expect(t.state().items).toHaveLength(3002);
    expect(view.getAllByTestId('assistant-turn').length).toBeLessThanOrEqual(TRANSCRIPT_WINDOW * 2 + 1);
    // Throttled while streaming, but the latest text always lands.
    await waitFor(() => expect(view.getAllByTestId('md').at(-1)!.textContent).toBe(t.body()));
    expect(renders.get(t.body()) ?? 0).toBeGreaterThan(0);
  }, 60_000);

  it('throttles markdown renders of a long streaming block and renders the committed block at once', async () => {
    // The throttle reads Date.now() and sets timeouts, so the clock is faked and a delta arrives every 10 ms of it: on a loaded
    // machine the real 60 deltas can take seconds, and then more renders are simply correct.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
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
          vi.advanceTimersByTime(10);
        });
      }
      for (const [k] of renders) if (k.startsWith(para) && !seen.has(k)) {
        seen.add(k);
        distinct++;
      }
      expect(distinct).toBeGreaterThan(1);   // it does update while streaming...
      expect(distinct).toBeLessThan(10);     // ...but not 60 times in 600 ms
      await act(async () => {
        rerender(withContext(<Transcript items={items(false)} running={false} />));
      });
      expect(screen.getAllByTestId('md').at(-1)!.textContent).toBe(body);
    } finally {
      vi.useRealTimers();
    }
  });
});
