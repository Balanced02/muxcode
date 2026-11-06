// Settings › Remote control (docs/REMOTE.md §4, DESIGN §6.15): the LAN listener's state, the pairing attempt in flight and the
// paired devices.
//
// **The `remote.state` event is the source of truth.** Every action calls main and then waits for the event (main emits one on every
// change), so the switch, a device row and a capability only ever show what the Mac actually did. That matters more here than in the
// other stores: "off" means the socket is not bound at all (§4.3) and "armed" means a phone can open a shell (§3.4), so a UI that
// runs ahead of main would be claiming something about the network and about a stolen phone that is not true.
//
// Every action reports its own failure — a notice for the section's actions, `pairError` inside the dialog for the pairing steps,
// because that is where the owner is looking — and changes nothing on the way out.

import { create } from 'zustand';
import type { RemoteCap, RemotePairingInvite, RemoteState } from '@shared/models';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

/** What the section renders before `remote.getState()` answers: nothing is listening until main says so. */
export const REMOTE_STATE_UNKNOWN: RemoteState = { enabled: false, host: '', port: 0, addresses: [], tailscale: false, phase: 'off', devices: [] };

export interface RemoteStoreState {
  state: RemoteState;
  status: LoadStatus;
  error?: string;
  /** The invite behind the open Pair-a-device dialog: the URL the QR draws and the moment the 90 seconds run out. */
  invite?: RemotePairingInvite;
  /** Why the last pairing step failed. Set means the attempt is spent, right or wrong (§4.2). */
  pairError?: string;
  /** The master switch has a call in flight, so it is disabled rather than flipping twice. */
  switching: boolean;
  load(): Promise<void>;
  /** Apply a `remote.state` event. */
  apply(state: RemoteState): void;
  setEnabled(on: boolean): Promise<boolean>;
  setTailscale(on: boolean): Promise<boolean>;
  beginPairing(): Promise<boolean>;
  /** The six digits the owner typed, compared at the Mac. True when the device was paired. */
  confirmPairing(sas: string): Promise<boolean>;
  /** Closes the window without pairing anything. */
  cancelPairing(): Promise<void>;
  setCapability(deviceId: string, cap: RemoteCap, on: boolean): Promise<boolean>;
  revoke(deviceId: string): Promise<boolean>;
}

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

export const useRemoteStore = create<RemoteStoreState>()((set, get) => ({
  state: REMOTE_STATE_UNKNOWN,
  status: 'idle',
  switching: false,

  async load() {
    set({ status: get().status === 'ready' ? 'ready' : 'loading', error: undefined });
    try {
      set({ state: await api.remote.getState(), status: 'ready' });
    } catch (err) {
      set({ status: 'error', error: errorMessage(err) });
    }
  },

  apply(state) {
    set({ state, status: 'ready', error: undefined });
  },

  async setEnabled(on) {
    if (get().switching) return false;
    const before = get().state;
    set({ switching: true });
    try {
      const next = await api.remote.setEnabled(on);
      // main's own state, not a guess — but an event may already have carried a newer one (binding emits `starting` then
      // `listening`), so an older reply never overwrites it.
      if (get().state === before) set({ state: next, status: 'ready' });
      return true;
    } catch (err) {
      fail(on ? "Couldn't turn remote control on" : "Couldn't turn remote control off", err);
      return false;
    } finally {
      set({ switching: false });
    }
  },

  async setTailscale(on) {
    if (get().switching) return false;
    const before = get().state;
    set({ switching: true });
    try {
      const next = await api.remote.setTailscale(on);
      if (get().state === before) set({ state: next, status: 'ready' });
      return true;
    } catch (err) {
      fail(on ? "Couldn't turn on Tailscale access" : "Couldn't turn off Tailscale access", err);
      return false;
    } finally {
      set({ switching: false });
    }
  },

  async beginPairing() {
    set({ invite: undefined, pairError: undefined });
    try {
      set({ invite: await api.remote.beginPairing() });
      return true;
    } catch (err) {
      // Inside the dialog, not as a toast: the owner opened it to see this.
      set({ pairError: errorMessage(err) });
      return false;
    }
  },

  async confirmPairing(sas) {
    const invite = get().invite;
    if (!invite) return false;
    try {
      await api.remote.confirmPairing(invite.attemptId, sas);
      set({ invite: undefined, pairError: undefined });
      return true;
    } catch (err) {
      // A mismatch burns the attempt (§4.2), so the dialog offers a fresh code rather than a second guess.
      set({ pairError: errorMessage(err) });
      return false;
    }
  },

  async cancelPairing() {
    const invite = get().invite;
    const spent = get().pairError !== undefined;
    set({ invite: undefined, pairError: undefined });
    if (!invite || spent) return;
    // The `remote` group has no cancel channel, and §4.1 is explicit that the pairing path exists only while the owner is standing
    // at the Mac with the dialog open — so closing it has to end the window rather than leave 90 unattended seconds of it running.
    // A confirmation that cannot match is exactly the refusal of §4.2: the attempt is spent and the claimed key discarded. The
    // refusal it throws is the expected answer here, so it is swallowed.
    await api.remote.confirmPairing(invite.attemptId, '').catch(() => undefined);
  },

  async setCapability(deviceId, cap, on) {
    try {
      await api.remote.setCapabilities(deviceId, { [cap]: on });
      return true;
    } catch (err) {
      fail(on ? "Couldn't turn that on for this device" : "Couldn't turn that off for this device", err);
      return false;
    }
  },

  async revoke(deviceId) {
    try {
      await api.remote.revokeDevice(deviceId);
      return true;
    } catch (err) {
      fail("Couldn't revoke that device", err);
      return false;
    }
  },
}));
