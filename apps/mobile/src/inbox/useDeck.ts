// The deck as the screens read it: the phone's deck memory as React state, and the one count the tab bar's badge and the Inbox's
// title pill both show. One function builds the deck for both (deck.ts `buildDeck`), so the badge and the screen can never disagree.

import { useMemo, useSyncExternalStore } from 'react';

import type { RemoteCatalogue } from '../session/remote';
import { buildDeck } from './deck';
import { deckMemory, type DeckMemoryState } from './memory';

export function useDeckMemory(): DeckMemoryState {
  return useSyncExternalStore(deckMemory.subscribe, deckMemory.get, deckMemory.get);
}

/** Sessions that need the owner, as the deck counts them (answered and settling cards already out). */
export function useDeckCount(catalogue: RemoteCatalogue, now: number): number {
  const memory = useDeckMemory();
  return useMemo(
    () => buildDeck({
      summaries: catalogue.summaries, accounts: catalogue.accounts, usage: catalogue.usage, answered: memory.answered,
      dismissedErrors: memory.dismissedErrors, dismissedLimits: memory.dismissedLimits, settling: deckMemory.settling(now), now,
    }).needs,
    [catalogue.summaries, catalogue.accounts, catalogue.usage, memory, now],
  );
}
