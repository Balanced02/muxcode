// @vitest-environment jsdom
// A lost race on an approval card no longer brings the card back (plan §7 P5 commit 23, sessionStore respondPermission; §6.2). With a
// session in its own window, its cards can be answered there, in the main window's Inbox, or from a phone, and the first answer wins
// (SessionManager.respondPermission). The window that lost removed the card at once and, when its own answer failed, used to put it back
// from its stale copy. Now it comes back only while main still waits on it: its latest session.state lists it, and main did not say it
// was answered already. An answer that failed for any other reason (the window closed mid-call) still brings the card back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { ensureSessionEvents, useSessionStore } from '../../../../src/renderer/src/state/sessionStore';

const CONV = 'conv-carer-home';
const request = (id: string): PermissionRequest => ({ requestId: id, toolName: 'Bash', toolUseId: `t-${id}`, input: { command: 'npm run migrate' } } as PermissionRequest);
const live = (pending: PermissionRequest[]): LiveSessionState =>
  ({ conversationId: CONV, phase: pending.length ? 'requires_action' : 'running', mode: 'chat', permissionMode: 'default', pendingPermissions: pending } as LiveSessionState);
const pending = () => useSessionStore.getState().sessions[CONV]!.live!.pendingPermissions.map((p) => p.requestId);

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

beforeEach(() => {
  ensureSessionEvents();
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live([request('r1')]) } }, drafts: {}, attachments: {}, sending: {} });
  emitLocalMuxEvent({ type: 'session.state', state: live([request('r1')]) });
});
afterEach(() => vi.restoreAllMocks());

describe('a lost race on an approval card', () => {
  it('another window answered first and main\'s new state arrived before the failure: the card stays gone', async () => {
    const call = deferred<void>();
    vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise);
    const answering = useSessionStore.getState().respondPermission(CONV, 'r1', { behavior: 'allow' });
    expect(pending()).toEqual([]);
    emitLocalMuxEvent({ type: 'session.state', state: live([]) });   // the Inbox (or the phone) answered it
    call.reject(new Error('Some other failure'));
    expect(await answering).toBe(false);
    expect(pending()).toEqual([]);
  });

  it('main says it was answered already: the card stays gone even before main\'s new state arrives', async () => {
    vi.spyOn(api.conversations, 'respondPermission').mockRejectedValue(
      new Error("Error invoking remote method 'conversations:respondPermission': Error: No pending permission request r1"),
    );
    expect(await useSessionStore.getState().respondPermission(CONV, 'r1', { behavior: 'allow' })).toBe(false);
    expect(pending()).toEqual([]);
    // …and a state that still lists it (sent before main heard the other answer) is not what brings it back either: a newer one decides.
    emitLocalMuxEvent({ type: 'session.state', state: live([]) });
    expect(pending()).toEqual([]);
  });

  it('an answer that failed while main still waits on the request brings the card back, to be answered again', async () => {
    vi.spyOn(api.conversations, 'respondPermission').mockRejectedValue(new Error('The window closed'));
    expect(await useSessionStore.getState().respondPermission(CONV, 'r1', { behavior: 'allow' })).toBe(false);
    expect(pending()).toEqual(['r1']);
    expect(useSessionStore.getState().sessions[CONV]!.answeredPermissions).toEqual([]);
  });

  it('a later session.state that still lists it (the answer was lost) brings it back once the answer failed', async () => {
    const call = deferred<void>();
    vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise);
    const answering = useSessionStore.getState().respondPermission(CONV, 'r1', { behavior: 'allow' });
    emitLocalMuxEvent({ type: 'session.state', state: live([request('r1'), request('r2')]) });
    expect(pending()).toEqual(['r2']);   // hidden while this window's answer is in flight
    call.reject(new Error('The window closed'));
    await answering;
    expect(pending()).toEqual(['r1', 'r2']);
  });
});
