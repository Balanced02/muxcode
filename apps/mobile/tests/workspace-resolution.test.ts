// The phone resolves the workspace packages, and gets the same code the desktop gets.
//
// This is the test the whole scaffold hangs on. `@shared/*` and `@protocol/*` are a tsconfig `paths` entry, a vitest alias and
// a Metro resolver hook, and all three have to agree; the moment one drifts, the phone either fails to build or — worse —
// quietly bundles a second copy of the transcript reducer. Importing a real module that reaches into both packages catches
// that here rather than on a device.

import { describe, expect, it } from 'vitest';

import { REMOTE_DEFAULT_PORT } from '@protocol/crypto';
import { PROTOCOL_VERSION } from '@protocol/version';
import { applyItemsEvent } from '@shared/transcript/items';
import type { ChatItem } from '@shared/chat';

import {
  applyTranscriptEvent,
  emptyTranscript,
  MOBILE_CONTRACT,
  readPairingInvite,
  readTypedAddress,
} from '@mobile/lib/remoteContract';

const item = (id: string, text: string): ChatItem => ({
  kind: 'assistant_text',
  id,
  text,
  ts: 1,
  segmentIndex: 0,
});

describe('workspace resolution', () => {
  it('reads the protocol contract from @protocol, not from a copy', () => {
    expect(MOBILE_CONTRACT.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(MOBILE_CONTRACT.defaultPort).toBe(REMOTE_DEFAULT_PORT);
    // docs/REMOTE.md §2.2 and §11.1 name this number; a drift here means someone hardcoded a port on the phone.
    expect(REMOTE_DEFAULT_PORT).toBe(7845);
  });

  it('is read-only: phase 4 claims no capability', () => {
    expect(MOBILE_CONTRACT.capabilities).toEqual([]);
  });

  it('folds transcript items with the desktop renderer’s own reducer', () => {
    const buffer = emptyTranscript();
    const first = applyTranscriptEvent(buffer, { items: [item('a', 'one'), item('b', 'two')] });
    expect(first.items.map((i) => i.id)).toEqual(['a', 'b']);

    // A streaming block committed in place keeps its position: the behaviour lives in @shared, and this asserts the phone is
    // calling it rather than re-implementing it.
    const second = applyTranscriptEvent({ ...buffer, ...first }, { items: [item('a', 'one (final)')] });
    expect(second.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(second.items[0]).toMatchObject({ text: 'one (final)' });

    // …and it is literally the same function.
    const direct = applyItemsEvent({ ...buffer, ...first }, { items: [item('a', 'one (final)')] });
    expect(direct.items.map((i) => i.id)).toEqual(second.items.map((i) => i.id));
  });
});

describe('pairing input', () => {
  it('refuses a QR that is not a MuxCode invite, without throwing', () => {
    const scanned = readPairingInvite('https://example.com/some-other-qr');
    expect(scanned.ok).toBe(false);
    if (!scanned.ok) expect(scanned.problem).toBe('scheme');
  });

  it('accepts a typed address, defaulting the port', () => {
    expect(readTypedAddress('192.168.1.24')).toEqual({ host: '192.168.1.24', port: REMOTE_DEFAULT_PORT });
    expect(readTypedAddress('192.168.1.24:7999')).toEqual({ host: '192.168.1.24', port: 7999 });
    expect(readTypedAddress('not an address')).toBeNull();
  });
});
