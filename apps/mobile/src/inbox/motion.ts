// How the deck moves (docs/REMOTE.md §7, DESIGN §7): acting slides the next card in; under the system's reduced motion it is a cut.
//
// DESIGN §7 keeps every motion to 120–160 ms, ease-out, nothing bouncy, and a card crossing the whole width is the largest thing the
// phone animates, so it takes the slow end of that and travels only part of the way: the new card arrives from a quarter of the
// width off, which reads as "the next one" without dragging the eye across the screen. Going back (the queue sheet, or "Next"
// wrapping round) comes from the other side.
//
// Pure TypeScript: no React, no React Native.

import { motion } from '../theme/tokens';

export type CardEntrance =
  /** No movement at all: reduced motion, the first card, or the same card staying on screen. */
  | { kind: 'cut' }
  | { kind: 'slide'; fromX: number; durationMs: number };

/** The share of the width a new card travels in from. */
export const SLIDE_FRACTION = 0.25;

/** How long the confirmation over the next card stays up: long enough to read one line, as the desktop's key echo. */
export const CONFIRMATION_MS = 2_400;

/**
 * How the card on screen arrives. `from` is the card that was on screen, `to` the one arriving, `order` the deck's card order; a
 * card later in the deck slides in from the right, an earlier one from the left.
 */
export function cardEntrance(o: {
  reduceMotion: boolean;
  width: number;
  from: string | undefined;
  to: string | undefined;
  order: readonly string[];
}): CardEntrance {
  if (o.reduceMotion || o.from === undefined || o.to === undefined || o.from === o.to || !(o.width > 0)) return { kind: 'cut' };
  const from = o.order.indexOf(o.from);
  const to = o.order.indexOf(o.to);
  // The card that was on screen has left the deck (it was just decided): whatever comes next comes forward.
  const forward = from < 0 || to < 0 || to > from;
  const distance = Math.round(o.width * SLIDE_FRACTION);
  return { kind: 'slide', fromX: forward ? distance : -distance, durationMs: motion.slow };
}
