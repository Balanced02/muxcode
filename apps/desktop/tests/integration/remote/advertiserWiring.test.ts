// The DNS-SD announcement as the app's own service graph makes it (docs/REMOTE.md §5.1): `createServices` builds the real advertiser
// into `Services.remote`, and `MUXCODE_MDNS=off` turns it into a no-op. discovery.test.ts pins WHEN `RemoteService` announces, with a
// recording double; this file pins that the graph hands it the real one at all — drop that line from `createServices` and the shipped
// app stops announcing, every other test stays green, and no phone ever finds a Mac that has moved.
//
// `dns-sd` is never started: the graph is given a `spawn` that records (`remoteMdns`, fakeDnsSd.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { parsePairingInvite } from '@protocol/crypto';
import { macDiscoveryId } from '@protocol/discovery';
import { DNS_SD, advertiseArgs } from '../../../src/main/remote/advertise';
import { fakeDnsSd } from './fakeDnsSd';
import { startHarness, type RemoteHarness } from './harness';

let h: RemoteHarness | undefined;

afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** The id a phone computes from the key it pins: read off the invite, as in discovery.test.ts. */
function pinnedId(harness: RemoteHarness): string {
  const parsed = parsePairingInvite(harness.remote.beginPairing().url);
  if (!parsed.ok) throw new Error(`the Mac produced an invite this build cannot parse: ${parsed.problem}`);
  return macDiscoveryId(parsed.invite.staticKey);
}

describe('the service graph\'s announcement, with MUXCODE_MDNS unset', () => {
  it('starts dns-sd for the port the graph\'s listener bound and the id of the Mac\'s key', async () => {
    const dnsSd = fakeDnsSd();
    h = await startHarness({ mdns: { env: {}, spawn: dnsSd.spawn } });
    expect(dnsSd.spawned).toEqual([]);

    await h.startRemote({ clock: 'real' });

    // The harness holds the configured port, so this is the ephemeral one the listener took: the announcement names what answers.
    expect(h.port).not.toBe(h.blocker.port);
    expect(dnsSd.spawned.map((s) => [s.command, s.args])).toEqual([[DNS_SD, advertiseArgs({ port: h.port, id: pinnedId(h) })]]);
  });

  it('takes the announcement down when remote access is switched off, and makes it again when it is switched on', async () => {
    const dnsSd = fakeDnsSd();
    h = await startHarness({ mdns: { env: {}, spawn: dnsSd.spawn } });
    await h.startRemote({ clock: 'real' });
    const id = pinnedId(h);
    const firstPort = h.port;

    await h.remote.setEnabled(false);
    expect(dnsSd.spawned).toHaveLength(1);
    expect(dnsSd.spawned[0]!.child.signals).toEqual(['SIGTERM']);

    // Back on: the same id, and whichever port the listener took this time (the harness still holds the configured one).
    await h.remote.setEnabled(true);
    expect(dnsSd.spawned.map((s) => s.args)).toEqual([
      advertiseArgs({ port: firstPort, id }),
      advertiseArgs({ port: h.remote.state().port, id }),
    ]);
    expect(dnsSd.spawned[1]!.child.signals).toEqual([]);
  });

  it('gives dns-sd an environment from buildChildEnv: nothing from CLAUDE*, ANTHROPIC_*, GROK_*, XAI_*, GROVE_* or CODEX_HOME, and the graph\'s HOME', async () => {
    const dnsSd = fakeDnsSd();
    const inherited = {
      ANTHROPIC_BASE_URL: 'https://example.invalid', CLAUDE_CODE_ENTRYPOINT: 'cli',
      GROK_HOME: '/Users/alex/.grok-other', XAI_API_KEY: 'xai-placeholder', GROVE_TOKEN: 'placeholder', CODEX_HOME: '/Users/alex/.codex',
    };
    h = await startHarness({ claudeEnv: inherited, mdns: { env: {}, spawn: dnsSd.spawn } });
    expect(h.services.baseEnv()).toMatchObject(inherited);

    await h.startRemote({ clock: 'real' });

    // CLAUDE.md: no child inherits any of them, and dns-sd is a child like any other.
    const env = dnsSd.spawned[0]!.env;
    expect(Object.keys(env).filter((k) => /^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_)/.test(k) || k === 'CODEX_HOME')).toEqual([]);
    expect(env.HOME).toBe(h.home.home);
  });
});

describe('the service graph\'s announcement, with MUXCODE_MDNS=off', () => {
  it('starts no dns-sd, though the listener is up', async () => {
    const dnsSd = fakeDnsSd();
    h = await startHarness({ mdns: { env: { MUXCODE_MDNS: 'off' }, spawn: dnsSd.spawn } });
    await h.startRemote({ clock: 'real' });
    await h.remote.setEnabled(false);
    await h.remote.setEnabled(true);

    expect(h.remote.state().phase).toBe('listening');
    expect(dnsSd.spawned).toEqual([]);
  });

  it('is what the test setup leaves a graph with when nobody says otherwise, so no run announces on the network it runs on', async () => {
    // No `env`: the graph reads `process.env`, where tests/setup/scrubEnv.ts put `MUXCODE_MDNS=off`. Take that line out and this fails.
    const dnsSd = fakeDnsSd();
    h = await startHarness({ mdns: { spawn: dnsSd.spawn } });
    await h.startRemote({ clock: 'real' });

    expect(h.remote.state().phase).toBe('listening');
    expect(dnsSd.spawned).toEqual([]);
  });
});
