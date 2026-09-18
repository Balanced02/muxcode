// The remote bridge: one `{ ch, args }` from a paired device turned into a call on this Mac's own handlers (docs/REMOTE.md §3, §7).
//
// This is the whole of what a phone may do. It applies REMOTE_POLICY and the argument guards from @muxcode/protocol and then calls
// `dispatchChannel` — the same router `registerIpc` uses — so every check that lives in the handlers applies to the phone too: the cwd
// guard, assertExternalUrl / assertAbsolutePath, matchingPermissionSuggestions, the single-writer LiveLock, a project's
// allowedAccountIds, the cross-org acknowledgement, the FILE_CHANGED_MESSAGE `expected` check and the worktree-removal review. None of
// those is restated here, because a second copy is a copy that will disagree.
//
// The owner is `remote:<deviceId>`, so `handlersFor` gives the device its own git-watch refs and terminal ids and `releaseOwner`
// unwatches and closes them when it disconnects (ARCHITECTURE §5.10) — the phone never fights a window over a pty.
//
// Nothing about Electron's IPC trust model is touched: this path never goes through `ipcMain`, so `registerIpc`'s isTrustedSender
// still guards every renderer invocation.

import type { MuxHandlers } from '@shared/ipc';
import { isIpcChannel } from '@protocol/channels';
import type { IpcChannel } from '@protocol/channels';
import { MAX_REQ_ARGS, RemoteError, isRemoteError } from '@protocol/frames';
import { applyGuard } from '@protocol/guards';
import type { GuardEnv } from '@protocol/guards';
import { capActive, capMessage, ruleFor } from '@protocol/policy';
import type { RemoteCapHolder } from '@protocol/policy';
import { dispatchChannel } from '../ipc/dispatch';

/** The device this call arrived from, as the policy needs it. Keys, tokens and push refs stay in the registry (Phase 2, devices.ts). */
export interface RemoteDispatchDevice extends RemoteCapHolder {
  id: string;
}

/** The part of the owner's `HandlerScope` the `terminalOwned` guard reads: the terminal ids this device opened. */
export interface RemoteOwnerScope {
  terminals: ReadonlySet<string>;
}

export interface RemoteDispatchOptions {
  /** `services.handlersFor`. Called per request, because a released scope must hand out a fresh one. */
  handlers: (owner: string) => MuxHandlers;
  /**
   * The device record as it is *now*. Read per call, never captured: a capability expires mid-connection (CAP_TTL_MS) and a
   * revocation must take effect on the next call, not on the next connection.
   */
  device: () => RemoteDispatchDevice;
  /**
   * The scope `handlers` resolves to for this device. Phase 2 passes `() => scopeFor(remoteOwner(id))` from inside `createServices`,
   * where the scope map lives, so nothing new has to leave services.ts.
   */
  scope: () => RemoteOwnerScope;
  /** `settings().allowBypassPermissions`: the Mac-wide gate the `bypass` capability sits on top of. Read per call. */
  allowBypassPermissions: () => boolean;
  /** Test seam. */
  now?: () => number;
}

/** One call off the wire. `ch` is deliberately a plain string: an unknown channel must be answered, not decoded away (frames.ts). */
export interface RemoteCall {
  ch: string;
  args?: readonly unknown[];
}

export type RemoteDispatch = (call: RemoteCall) => Promise<unknown>;

/** The handler owner of a device. One string, in one place, because `releaseOwner` has to use the same one. */
export function remoteOwner(deviceId: string): string {
  return `remote:${deviceId}`;
}

/**
 * A channel name as it may appear in an error message. The name is attacker-controlled (that is the point of UNKNOWN_CHANNEL), so it
 * is trimmed and stripped of anything that is not a channel character before it reaches a phone screen or a log line.
 */
function describeChannel(ch: string): string {
  return ch.slice(0, 64).replace(/[^\w:.-]/g, '?');
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : String(e);
}

/**
 * Builds the dispatch for one device's session. Every refusal is a `RemoteError` with a code the phone branches on and a message it
 * shows as it is; anything the handler itself throws comes back as HANDLER_ERROR with the handler's own wording, which is what the
 * desktop shows for the same failure.
 */
export function createRemoteDispatch(o: RemoteDispatchOptions): RemoteDispatch {
  const now = o.now ?? Date.now;
  return async (call: RemoteCall): Promise<unknown> => {
    if (!isIpcChannel(call.ch)) throw new RemoteError('UNKNOWN_CHANNEL', `This Mac has no "${describeChannel(call.ch)}" call.`);
    const ch: IpcChannel = call.ch;
    const rule = ruleFor(ch);
    // `never` first, and with its reason: the phone greys the control with that sentence instead of offering a call that cannot work.
    if (rule.mode === 'never') throw new RemoteError('REMOTE_DENIED', rule.reason);

    const raw = call.args ?? [];
    if (!Array.isArray(raw)) throw new RemoteError('BAD_ARGS', `${ch} needs a list of arguments.`);
    // No MuxApi method takes more (MAX_REQ_ARGS): a longer list is a malformed call, not a call with extra arguments to ignore.
    if (raw.length > MAX_REQ_ARGS) throw new RemoteError('BAD_ARGS', `${ch} was sent too many arguments.`);

    const device = o.device();
    // Defence in depth: the session closes on revocation (Phase 2), but a revoked device must not reach a handler even if a frame
    // is already in flight, and `allow` channels do not pass through capActive.
    if (device.revokedAt !== undefined) throw new RemoteError('REMOTE_DENIED', 'This device was removed on your Mac. Pair it again to use it.');

    if (rule.mode === 'cap' && !capActive(device, rule.cap, now())) throw new RemoteError('NEEDS_CAP', capMessage(rule.cap));

    let args: readonly unknown[] = raw;
    if (rule.guard) {
      const env: GuardEnv = {
        now: now(),
        allowBypassPermissions: o.allowBypassPermissions(),
        // Fail closed: with no scope there is no terminal this device owns, and the guard refuses (NOT_OWNER).
        ownsTerminal: (terminalId) => o.scope().terminals.has(terminalId),
      };
      args = applyGuard(rule.guard, ch, args, device, env);
    }

    try {
      return await dispatchChannel(o.handlers(remoteOwner(device.id)), ch, args);
    } catch (e) {
      if (isRemoteError(e)) throw e;
      const wrapped = new RemoteError('HANDLER_ERROR', messageOf(e));
      wrapped.cause = e;   // the original keeps its stack for the Mac's log; only the message crosses the wire
      throw wrapped;
    }
  };
}
