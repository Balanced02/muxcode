// The unlock screen, wired to the lock that already exists.
//
// It **watches** the connection store; it never starts it. `useRemote` calls `start()` on first render, and start is what
// schedules the keychain read — so a gate that used the hook would move the system prompt from "the first screen mounted" to
// "the root layout mounted", which is a different moment for no gain. Subscribing directly keeps the prompt exactly where it is
// today and adds only the screen around it (see `unlockCopy.ts` for why that is the whole point).
//
// Mounted once, from `app/_layout.tsx`, above the navigator: the relock of §3.4 can land on any screen, and a gate that lived in
// one tab would leave the other two showing an app whose key is back behind the device lock.

import { router } from 'expo-router';
import { useStore } from 'zustand';

import { remoteActions, remoteStore } from '../state/remote';
import { UnlockScreen } from './UnlockScreen';
import { describeUnlock } from './unlockCopy';

export function UnlockGate() {
  // Two subscriptions rather than one selector returning an object: zustand v5 compares snapshots by identity, and a fresh
  // object per render is a render loop.
  const phase = useStore(remoteStore, (state) => state.machine.phase);
  const problem = useStore(remoteStore, (state) => state.vaultProblem);

  const copy = describeUnlock({ phase, problem });
  if (!copy) return null;

  return (
    <UnlockScreen
      copy={copy}
      onAct={() => {
        if (copy.action.does === 'unlock') {
          // The store guards this: one keychain prompt at a time, so a tap that lands while the sheet is already up is a no-op
          // rather than a second sheet.
          void remoteActions().unlock();
          return;
        }
        // The key is gone for good. `forget()` clears the record and the marker — which is also what takes the phase out of
        // `locked`, so this screen goes with it — and pairing is where the owner has to start again.
        void remoteActions()
          .forget()
          .then(() => router.push('/pair'));
      }}
    />
  );
}
