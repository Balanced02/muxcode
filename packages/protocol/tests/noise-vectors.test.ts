// The Noise core against published test vectors.
//
// No published corpus contains `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, the pattern MuxCode pairs with — cacophony stops at XXpsk3 and
// snow only publishes XXpsk0 in combination with another psk. So this file does two things:
//   1. runs the engine against five *official* cacophony vectors that between them exercise every ingredient of XXpsk0 — `XX` for the
//      token sequence, `NNpsk0` for a psk at position 0 including the §9.3 rule that `e` also mixes into the chaining key, `XXpsk3`
//      for a psk inside the XX flow, `KKpsk0` for psk0 alongside pre-messages on both sides, and `IK`, which is the reconnect
//      pattern itself and needs no substitute;
//   2. pins a self-generated XXpsk0 vector, clearly marked as such, purely as a regression fixture.
// If an official XXpsk0 vector is ever published, drop the self-generated entry and pin that instead — nothing else changes.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HandshakeState, type NoiseKeyPair, type NoisePatternName, noisePattern } from '@protocol/noise/index';
import { generateKeyPair } from '@protocol/noise/handshake';
import { hex, toHex } from './helpers/bytes';

interface Vector {
  protocol_name: string;
  origin: string;
  self_generated?: boolean;
  init_prologue: string;
  init_psks?: string[];
  init_static?: string;
  init_ephemeral: string;
  init_remote_static?: string;
  resp_prologue: string;
  resp_psks?: string[];
  resp_static?: string;
  resp_ephemeral: string;
  resp_remote_static?: string;
  handshake_hash: string;
  messages: { payload: string; ciphertext: string }[];
}

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/noise-vectors.json', import.meta.url)), 'utf8'),
) as { sources: { id: string; url: string; sha256_of_whole_file?: string }[]; vectors: Vector[] };

/** A vector's ephemeral is a *private* key; the engine takes key pairs, so derive the public half the same way the app does. */
function pair(secretHex: string): NoiseKeyPair {
  return generateKeyPair(() => hex(secretHex));
}

function patternOf(protocolName: string): NoisePatternName {
  const m = /^Noise_(.+)_25519_ChaChaPoly_SHA256$/.exec(protocolName);
  if (!m) throw new Error(`unexpected suite: ${protocolName}`);
  return m[1] as NoisePatternName;
}

function run(v: Vector): void {
  const pattern = patternOf(v.protocol_name);
  const initiator = new HandshakeState({
    pattern,
    role: 'initiator',
    randomBytes: () => {
      throw new Error('a vector run must not need entropy');
    },
    prologue: hex(v.init_prologue),
    staticKeyPair: v.init_static ? pair(v.init_static) : undefined,
    remoteStatic: v.init_remote_static ? hex(v.init_remote_static) : undefined,
    psk: v.init_psks?.[0] ? hex(v.init_psks[0]) : undefined,
    ephemeralKeyPairs: [pair(v.init_ephemeral)],
  });
  const responder = new HandshakeState({
    pattern,
    role: 'responder',
    randomBytes: () => {
      throw new Error('a vector run must not need entropy');
    },
    prologue: hex(v.resp_prologue),
    staticKeyPair: v.resp_static ? pair(v.resp_static) : undefined,
    remoteStatic: v.resp_remote_static ? hex(v.resp_remote_static) : undefined,
    psk: v.resp_psks?.[0] ? hex(v.resp_psks[0]) : undefined,
    ephemeralKeyPairs: [pair(v.resp_ephemeral)],
  });

  const handshakeMessages = noisePattern(pattern).messages.length;
  for (let i = 0; i < v.messages.length; i++) {
    const { payload, ciphertext } = v.messages[i];
    // Cacophony's message list is one strict alternation: even index from the initiator, odd from the responder, handshake and
    // transport alike.
    const fromInitiator = i % 2 === 0;
    const writer = fromInitiator ? initiator : responder;
    const reader = fromInitiator ? responder : initiator;
    if (i < handshakeMessages) {
      const written = writer.writeMessage(hex(payload));
      expect(toHex(written), `${v.protocol_name} handshake message ${i}`).toBe(ciphertext);
      expect(toHex(reader.readMessage(written))).toBe(payload);
    } else {
      const ws = writer.split();
      const rs = reader.split();
      const sealed = ws.send.encryptWithAd(new Uint8Array(0), hex(payload));
      expect(toHex(sealed), `${v.protocol_name} transport message ${i}`).toBe(ciphertext);
      expect(toHex(rs.recv.decryptWithAd(new Uint8Array(0), sealed))).toBe(payload);
    }
  }

  expect(toHex(initiator.split().handshakeHash)).toBe(v.handshake_hash);
  expect(toHex(responder.split().handshakeHash)).toBe(v.handshake_hash);
}

describe('Noise vectors', () => {
  it('pins the source corpus it was extracted from', () => {
    const cacophony = fixture.sources.find((s) => s.id === 'cacophony');
    expect(cacophony?.url).toContain('cacophony.txt');
    expect(cacophony?.sha256_of_whole_file).toHaveLength(64);
  });

  for (const v of fixture.vectors) {
    const label = v.self_generated ? `${v.protocol_name} (SELF-GENERATED, not official)` : v.protocol_name;
    it(label, () => {
      run(v);
    });
  }

  it('covers the reconnect pattern with an official vector', () => {
    const ik = fixture.vectors.find((v) => v.protocol_name === 'Noise_IK_25519_ChaChaPoly_SHA256');
    expect(ik).toBeDefined();
    expect(ik?.self_generated).toBeUndefined();
  });

  it('covers every token and psk placement of the pairing pattern with official vectors', () => {
    // XXpsk0 = XX's tokens with the psk token at position 0. Both halves are pinned officially, even though their combination is not.
    const official = fixture.vectors.filter((v) => !v.self_generated).map((v) => v.protocol_name);
    expect(official).toContain('Noise_XX_25519_ChaChaPoly_SHA256');
    expect(official).toContain('Noise_NNpsk0_25519_ChaChaPoly_SHA256');
  });
});
