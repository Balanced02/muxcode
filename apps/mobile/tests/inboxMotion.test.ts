// How the deck moves (src/inbox/motion.ts): acting slides the next card in, and reduced motion makes it a cut (DESIGN §7).

import { describe, expect, it } from 'vitest';

import { CONFIRMATION_MS, cardEntrance } from '@mobile/inbox/motion';

const order = ['a', 'b', 'c'];

describe('the card entrance', () => {
  it('slides the next card in from a quarter of the width, at the design\'s slow step', () => {
    expect(cardEntrance({ reduceMotion: false, width: 400, from: 'a', to: 'b', order })).toEqual({ kind: 'slide', fromX: 100, durationMs: 160 });
    // Decided and gone from the deck: what arrives comes forward.
    expect(cardEntrance({ reduceMotion: false, width: 400, from: 'gone', to: 'a', order })).toEqual({ kind: 'slide', fromX: 100, durationMs: 160 });
    // An earlier card, picked from the queue, comes from the other side.
    expect(cardEntrance({ reduceMotion: false, width: 400, from: 'c', to: 'a', order })).toEqual({ kind: 'slide', fromX: -100, durationMs: 160 });
  });

  it('is a cut under reduced motion, for the first card, for the same card, and before the width is known', () => {
    expect(cardEntrance({ reduceMotion: true, width: 400, from: 'a', to: 'b', order })).toEqual({ kind: 'cut' });
    expect(cardEntrance({ reduceMotion: false, width: 400, from: undefined, to: 'a', order })).toEqual({ kind: 'cut' });
    expect(cardEntrance({ reduceMotion: false, width: 400, from: 'a', to: 'a', order })).toEqual({ kind: 'cut' });
    expect(cardEntrance({ reduceMotion: false, width: 0, from: 'a', to: 'b', order })).toEqual({ kind: 'cut' });
    expect(cardEntrance({ reduceMotion: false, width: 400, from: 'a', to: undefined, order })).toEqual({ kind: 'cut' });
  });

  it('keeps the confirmation up long enough to read one line', () => {
    expect(CONFIRMATION_MS).toBeGreaterThanOrEqual(2_000);
  });
});
