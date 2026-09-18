// What remote control writes into the activity feed (ARCHITECTURE §5.15, §5.20; docs/REMOTE.md §4).
//
// Pairing, arming a capability and revoking a device are the three moments where the owner grants or takes away access to this Mac,
// and all three are things they will want to find later: a notice is gone by the time you wonder about it. So each leaves an entry,
// and the entries are written by the `RemoteService` the graph built — `services.remote`, with `Services.activity` behind it — not
// by a stand-in.
//
// The feed is a plain, readable record, so the last assertion here is about what must NOT be in it: never the six digits, never a
// key. A device's name comes from the phone and is the only untrusted string in the sentence.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAP_TTL_MS } from '@protocol/policy';
import { toBase64Url } from '@protocol/noise/bytes';
import { DEVICE_IDLE_REVOKE_MS } from '@protocol/session';
import { startHarness, type RemoteHarness } from './harness';

let h: RemoteHarness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h?.cleanup();
});

describe('the activity feed', () => {
  it('records pairing a device, allowing it something, and revoking it', async () => {
    await h.startRemote({ clock: 'real' });
    expect(await h.api.activity.list()).toEqual([]);

    const paired = await h.pair({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    expect((await h.api.activity.list())[0]).toMatchObject({ kind: 'device_paired', text: 'Paired Alex phone for remote control' });

    // The sentence names the capability the switch names and the countdown it starts, so the feed and Settings say the same thing.
    await h.arm(paired.deviceId, { shell: true });
    expect((await h.api.activity.list())[0]).toMatchObject({
      kind: 'device_allowed', text: `Allowed “Terminals” on Alex phone for ${CAP_TTL_MS / 3_600_000} hours`,
    });

    // Arming what is already armed grants nothing (the registry does not even restart the countdown), and turning one off is a
    // de-escalation the owner just made at this keyboard. Neither is an entry.
    await h.arm(paired.deviceId, { shell: true });
    await h.arm(paired.deviceId, { shell: false });
    expect((await h.api.activity.list()).filter((e) => e.kind === 'device_allowed')).toHaveLength(1);

    await h.remote.revokeDevice(paired.deviceId);
    expect((await h.api.activity.list())[0]).toMatchObject({ kind: 'device_revoked', text: 'Revoked remote access for Alex phone' });

    const feed = await h.api.activity.list();
    expect(feed.map((e) => e.kind)).toEqual(['device_revoked', 'device_allowed', 'device_paired']);
    expect(JSON.stringify(feed)).not.toContain(paired.sas);
    expect(JSON.stringify(feed)).not.toContain(toBase64Url(paired.staticKeyPair.publicKey));
    expect(JSON.stringify(feed)).not.toContain(paired.deviceId);
  });

  it('says so when a device is revoked for having been away 30 days, rather than letting it fail silently', async () => {
    await h.startRemote({ clock: 'real' });
    const paired = await h.pair({ device: { name: 'Old phone', platform: 'android', app: '1.0.0 (1)' } });
    paired.probe.close();

    // A second service over the same encrypted registry, a month later on its own clock: `start()` is where the idle sweep runs.
    h.advance(DEVICE_IDLE_REVOKE_MS + 60_000);
    await h.startRemote({ clock: 'fake' });

    expect(h.remote.state().devices).toEqual([]);
    expect(h.notices.some((n) => n.message.includes('had not connected for 30 days'))).toBe(true);
    expect((await h.api.activity.list())[0]).toMatchObject({
      kind: 'device_revoked', text: 'Revoked remote access for Old phone after 30 days without a connection',
    });
  });
});
