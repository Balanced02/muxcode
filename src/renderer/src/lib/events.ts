// One MuxEvent subscription for the whole renderer (api.onEvent is called once), fanned out to in-process listeners.
// Stores and views subscribe here instead of calling api.onEvent themselves.

import type { MuxEvent } from '@shared/ipc';
import { api } from './api';

type Listener = (e: MuxEvent) => void;
export type MuxEventOf<T extends MuxEvent['type']> = Extract<MuxEvent, { type: T }>;

const listeners = new Set<Listener>();
let detach: (() => void) | null = null;

function dispatch(e: MuxEvent): void {
  for (const l of [...listeners]) {
    try {
      l(e);
    } catch (err) {
      console.error('[events] listener failed', e.type, err);
    }
  }
}

function ensureAttached(): void {
  if (!detach) detach = api.onEvent(dispatch);
}

/** Listen to every MuxEvent. Returns an unsubscribe function. */
export function onMuxEvent(listener: Listener): () => void {
  ensureAttached();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Listen to one event type, e.g. `onMuxEventType('session.items', (e) => …)`. */
export function onMuxEventType<T extends MuxEvent['type']>(type: T, listener: (e: MuxEventOf<T>) => void): () => void {
  return onMuxEvent((e) => {
    if (e.type === type) listener(e as MuxEventOf<T>);
  });
}

/** Test helper: deliver an event to the listeners as if it came from main. */
export function emitLocalMuxEvent(e: MuxEvent): void {
  dispatch(e);
}
