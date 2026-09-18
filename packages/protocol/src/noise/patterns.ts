// The handshake patterns this build can run, as token lists (Noise spec rev 34 §7, §9.3).
//
// MuxCode Remote only ever speaks two of them:
//   - `XXpsk0` to pair, so the psk from the QR authenticates both sides from the first byte and each side learns the other's static;
//   - `IK` to reconnect, so the phone's static travels encrypted in message 1 and the Mac needs no lookup before authentication.
//
// The other four are here *only* so the same engine can be run against the published Noise test vectors, because no published
// corpus contains `Noise_XXpsk0_25519_ChaChaPoly_SHA256` itself (see tests/fixtures/noise-vectors.json). Between them they cover
// every ingredient of XXpsk0: `XX` pins the token sequence, `NNpsk0` pins the psk token at position 0 together with the PSK-mode
// rule that `e` also mixes into the chaining key, `XXpsk3` pins a psk in the XX flow, and `KKpsk0` pins psk0 alongside pre-messages
// on both sides. They are never negotiated on the wire: `RemoteSession` names the two constants below and nothing else.

export type NoiseToken = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk';

export type NoisePatternName = 'XXpsk0' | 'IK' | 'XX' | 'XXpsk3' | 'NNpsk0' | 'KKpsk0';

export interface NoisePattern {
  name: NoisePatternName;
  /** Public keys each side sends ahead of the handshake; only `e` and `s` may appear (§7.1). */
  preMessages: { initiator: readonly ('e' | 's')[]; responder: readonly ('e' | 's')[] };
  messages: readonly (readonly NoiseToken[])[];
  /** True when a psk token appears, which switches on the §9.3 rules: a 32-byte psk is required and `e` also calls MixKey. */
  psk: boolean;
}

const PATTERNS: Record<NoisePatternName, NoisePattern> = {
  // -> psk, e
  // <- e, ee, s, es
  // -> s, se
  XXpsk0: {
    name: 'XXpsk0',
    preMessages: { initiator: [], responder: [] },
    messages: [['psk', 'e'], ['e', 'ee', 's', 'es'], ['s', 'se']],
    psk: true,
  },
  // <- s
  // ...
  // -> e, es, s, ss
  // <- e, ee, se
  IK: {
    name: 'IK',
    preMessages: { initiator: [], responder: ['s'] },
    messages: [['e', 'es', 's', 'ss'], ['e', 'ee', 'se']],
    psk: false,
  },
  XX: {
    name: 'XX',
    preMessages: { initiator: [], responder: [] },
    messages: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se']],
    psk: false,
  },
  XXpsk3: {
    name: 'XXpsk3',
    preMessages: { initiator: [], responder: [] },
    messages: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se', 'psk']],
    psk: true,
  },
  NNpsk0: {
    name: 'NNpsk0',
    preMessages: { initiator: [], responder: [] },
    messages: [['psk', 'e'], ['e', 'ee']],
    psk: true,
  },
  KKpsk0: {
    name: 'KKpsk0',
    preMessages: { initiator: ['s'], responder: ['s'] },
    messages: [['psk', 'e', 'es', 'ss'], ['e', 'ee', 'se']],
    psk: true,
  },
};

/** The pairing pattern: the psk from the QR is mixed at message 0, and both sides record the other's static. */
export const NOISE_PAIRING_PATTERN: NoisePatternName = 'XXpsk0';
/** The reconnect pattern, used for every connection after pairing. */
export const NOISE_RECONNECT_PATTERN: NoisePatternName = 'IK';

/** The suite is fixed: X25519, ChaCha20-Poly1305, SHA256. There is no negotiation, so there is no downgrade to negotiate. */
export const NOISE_SUITE = '25519_ChaChaPoly_SHA256';

export function noisePattern(name: NoisePatternName): NoisePattern {
  return PATTERNS[name];
}

/** The full Noise protocol name, which is also the string InitializeSymmetric hashes. */
export function noiseProtocolName(name: NoisePatternName): string {
  return `Noise_${name}_${NOISE_SUITE}`;
}

/** `Noise_XXpsk0_25519_ChaChaPoly_SHA256`. */
export const PAIRING_PROTOCOL_NAME = noiseProtocolName(NOISE_PAIRING_PATTERN);
/** `Noise_IK_25519_ChaChaPoly_SHA256`. */
export const RECONNECT_PROTOCOL_NAME = noiseProtocolName(NOISE_RECONNECT_PATTERN);
