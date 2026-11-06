// remote.* for the browser mock (docs/REMOTE.md §4, DESIGN §6.15): the LAN listener as Settings › Remote control sees it, a pairing
// attempt a fake phone claims, and two paired devices — one connected with "Files and Git" armed, one last seen two days ago.
//
// There is no socket in a browser, so "listening" here is a state and nothing more. What the mock does keep is every refusal main
// makes, word for word: pairing before the listener is on, a code that expired, digits that do not match, a device that is not
// paired, and the eight-device limit. A mock that said yes where main says no would let a flow be built that cannot work.
//
// The six digits belong on the phone's screen and are never rendered on the Mac (§4.1), so the fake phone "shows" them the only way
// it can here — a notice, clearly labelled as the mock's.

import type { MuxApi } from '@shared/ipc';
import type { RemoteCap, RemoteCaps, RemoteDeviceView, RemotePairingState } from '@shared/models';
import { CAP_TTL_MS, REMOTE_CAPS, normaliseCaps } from '@protocol/policy';
import type { MockContext } from './context';
import { MOCK_REMOTE_PORT } from './data';

/** The six digits the mock's fake phone displays. Anything else mismatches, so the §4.2 ending can be walked through too. */
export const MOCK_REMOTE_SAS = '418250';
/** How long the fake phone takes to scan the QR and finish its half of the handshake. */
export const MOCK_CLAIM_DELAY_MS = 2_500;
export const MOCK_PAIRING_WINDOW_MS = 90_000;
export const MOCK_MAX_PAIRED_DEVICES = 8;
/** The address the Mac shows, and the one the fake phone connects from. Placeholders, like every other address in the mock. */
export const MOCK_REMOTE_HOST = '192.168.1.24';
export const MOCK_REMOTE_CLAIM_FROM = '192.168.1.31';

export function createRemoteMock(ctx: MockContext): MuxApi['remote'] {
  const { data } = ctx;
  /** The fake phone's timer, so a spent attempt never gets claimed afterwards. */
  let claimTimer: ReturnType<typeof setTimeout> | undefined;

  const emit = () => ctx.emit({ type: 'remote.state', state: structuredClone(data.remote) });

  const endAttempt = () => {
    if (claimTimer) clearTimeout(claimTimer);
    claimTimer = undefined;
    delete data.remote.pairing;
  };

  /** The attempt in flight, applying expiry lazily exactly as PairingManager.current() does. */
  const attempt = (): RemotePairingState | undefined => {
    const a = data.remote.pairing;
    if (!a) return undefined;
    if (ctx.now() >= a.expiresAt) {
      endAttempt();
      return undefined;
    }
    return a;
  };

  const find = (id: string): RemoteDeviceView | undefined => data.remote.devices.find((d) => d.id === id);

  return {
    getState: () => ctx.reply(data.remote),

    setEnabled: (on) => {
      data.remote.enabled = on === true;
      if (data.remote.enabled) {
        // No socket to wait for: the mock goes straight to listening, and `starting` only ever shows in the real app.
        data.remote.phase = 'listening';
        data.remote.host = MOCK_REMOTE_HOST;
        data.remote.addresses = [MOCK_REMOTE_HOST, '10.0.0.8'];
        delete data.remote.lastError;
      } else {
        endAttempt();
        data.remote.phase = 'off';
        data.remote.host = '';
        data.remote.addresses = [];
      }
      emit();
      return ctx.reply(data.remote);
    },

    setTailscale: (on) => {
      data.remote.tailscale = on === true;
      if (data.remote.tailscale) data.remote.tailnetAddress = '100.101.102.103';
      else delete data.remote.tailnetAddress;
      endAttempt();
      emit();
      return ctx.reply(data.remote);
    },

    beginPairing: () => {
      if (data.remote.phase !== 'listening') return ctx.fail('Turn remote access on before pairing a device.');
      endAttempt();
      const attemptId = `pair-${ctx.uuid().slice(0, 8)}`;
      data.remote.pairing = { attemptId, expiresAt: ctx.now() + MOCK_PAIRING_WINDOW_MS };
      emit();
      // The fake phone scans, runs its half of the handshake and waits for the owner. It never races a second claim: main refuses
      // a second socket while one claim stands, so there is nothing here for a second one to do.
      claimTimer = setTimeout(() => {
        claimTimer = undefined;
        const live = attempt();
        if (!live || live.attemptId !== attemptId) return;
        live.claim = { device: { id: 'dev-mock-phone', name: "Alex's iPad", platform: 'ios', app: '1.0.3 (42)' }, from: MOCK_REMOTE_CLAIM_FROM };
        emit();
        ctx.emit({ type: 'notice', level: 'info', message: `Mock phone: the six digits on its screen are ${MOCK_REMOTE_SAS}` });
      }, MOCK_CLAIM_DELAY_MS);
      return ctx.reply({ attemptId, url: pairingUrl(attemptId), expiresAt: data.remote.pairing.expiresAt });
    },

    confirmPairing: (attemptId, sas) => {
      const live = attempt();
      if (!live) {
        emit();
        return ctx.fail('That pairing attempt is no longer open.');
      }
      if (live.attemptId !== attemptId) return ctx.fail('That pairing attempt is no longer open.');
      const claim = live.claim;
      if (!claim) {
        endAttempt();
        emit();
        return ctx.fail('No device has scanned the code yet.');
      }
      // Right or wrong, the attempt is spent: that is what stops a photographed QR being guessed at (§4.2).
      endAttempt();
      if (String(sas ?? '').replace(/\s+/g, '') !== MOCK_REMOTE_SAS) {
        emit();
        return ctx.fail('Those six digits did not match the ones on the device. Start again, and check nobody else is trying to pair.');
      }
      if (data.remote.devices.length >= MOCK_MAX_PAIRED_DEVICES) {
        emit();
        return ctx.fail(`You can pair ${MOCK_MAX_PAIRED_DEVICES} devices. Revoke one on your Mac first.`);
      }
      data.remote.devices = [
        ...data.remote.devices,
        {
          id: `dev-${ctx.uuid().slice(0, 8)}`, name: claim.device.name, platform: claim.device.platform, app: claim.device.app,
          pairedAt: ctx.now(), lastSeenAt: ctx.now(), connected: true, caps: noCaps(), notify: true,
        },
      ];
      emit();
      // The `ActivityKind`s for pairing and revoking land with the main-process half of this phase; the notice is what main raises
      // today, so the mock raises the same one.
      ctx.emit({ type: 'notice', level: 'info', message: `${claim.device.name} can now control MuxCode from your network.` });
      return ctx.reply(data.remote);
    },

    devices: () => ctx.reply(data.remote.devices),

    setCapabilities: (deviceId, caps) => {
      const device = find(deviceId);
      if (!device) return ctx.fail('That device is not paired with this Mac.');
      const patch = normaliseCaps(caps);
      const next: Record<RemoteCap, boolean> = { ...device.caps };
      let armed = false;
      for (const cap of REMOTE_CAPS) {
        if (!(caps && typeof caps === 'object' && cap in caps)) continue;
        if (patch[cap] && !next[cap]) armed = true;
        next[cap] = patch[cap];
      }
      device.caps = next;
      // Arming restarts the one countdown the four capabilities share (§3.4); disarming the last one drops it.
      if (!REMOTE_CAPS.some((cap) => next[cap])) delete device.capsUntil;
      else if (armed || device.capsUntil === undefined) device.capsUntil = ctx.now() + CAP_TTL_MS;
      emit();
      return ctx.reply(device);
    },

    revokeDevice: (deviceId) => {
      const device = find(deviceId);
      data.remote.devices = data.remote.devices.filter((d) => d.id !== deviceId);
      emit();
      if (device) ctx.emit({ type: 'notice', level: 'info', message: `${device.name} can no longer control MuxCode.` });
      return ctx.reply(undefined);
    },
  };
}

const noCaps = (): RemoteCaps => ({ write: false, shell: false, bypass: false, rules: false });

/**
 * The shape §4.1 specifies. The key and the psk are obvious placeholders: the mock has no identity, and a QR that looked real would
 * be a QR someone tried to scan.
 */
const pairingUrl = (attemptId: string) =>
  `muxcode://pair?v=1&h=${MOCK_REMOTE_HOST}&p=${MOCK_REMOTE_PORT}&s=mock-static-key&k=mock-psk-${attemptId}`;
