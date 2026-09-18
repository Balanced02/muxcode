export {
  createBiometricGate,
  NO_AUTH_NOTE,
  REAUTH_WINDOW_MS,
  type AuthAttempt,
  type BiometricGate,
  type GateDeps,
  type GateVerdict,
} from './gate';
export { gate } from './localAuth';
// The vault gate's screen — a different lock from the one above, and `unlockCopy.ts` says which is which. Only its pure half is
// re-exported here: `UnlockGate` is React Native, it has exactly one call site (`app/_layout.tsx`), and this door is opened by
// `src/approvals`, which has no business importing a navigator.
export {
  describeUnlock,
  PAIR_AGAIN,
  UNLOCK_FOOTNOTE,
  UNLOCK_TITLE,
  USE_PASSCODE,
  type UnlockAction,
  type UnlockCopy,
} from './unlockCopy';
