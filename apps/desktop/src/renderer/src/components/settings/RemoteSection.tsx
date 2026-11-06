// Settings › Remote control (docs/REMOTE.md §4, DESIGN §6.15): the master switch, where the Mac is listening, pairing a device,
// and what each paired device is allowed to do.
//
// Three rules from the contract shape everything below.
//   1. **The `remote.state` event is the truth** (remoteStore). Nothing here flips a switch itself: off means the socket is not
//      bound at all (§4.3), and a switch that ran ahead of main would be a claim about this Mac's network that is not true.
//   2. **A capability is the security boundary, the phone's biometrics are not** (§3.4). So arming one asks at this keyboard, says
//      what it actually unlocks, and shows the countdown it turns itself off on.
//   3. **Say what this cannot do.** No push (§6), and off this network only over Tailscale, switched on here (§5.4, §5.6). Both read as
//      bugs otherwise.

import { MonitorSmartphone, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { RemoteCap, RemoteDeviceView, RemoteState } from '@shared/models';
import { formatDuration, timeAgo } from '../../lib/format';
import { cn } from '../../lib/cn';
import type { LoadStatus } from '../../state/appStore';
import { useRemoteStore } from '../../state/remoteStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { Badge, StatusDot } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { SectionLabel } from '../ui/SectionLabel';
import { Spinner } from '../ui/Spinner';
import { Skeleton } from '../ui/Surfaces';
import { RemotePairingDialog } from './RemotePairingDialog';
import {
  CAP_DANGEROUS, CAP_DESCRIPTIONS, CAP_LABELS, CAP_TTL_HOURS, REMOTE_CAPS, REMOTE_MAX_DEVICES,
  addressLabel, capArmed, capsExpired, otherAddresses, useNow,
} from './remoteModel';

/** The countdowns are hours long, so a slow tick is enough; the pairing dialog runs its own at one second. */
const TICK_MS = 30_000;

export function RemoteSection() {
  const state = useRemoteStore((s) => s.state);
  const status = useRemoteStore((s) => s.status);
  const [pairOpen, setPairOpen] = useState(false);
  const [arming, setArming] = useState<{ device: RemoteDeviceView; cap: RemoteCap }>();
  const [armOpen, setArmOpen] = useState(false);
  const [revoking, setRevoking] = useState<RemoteDeviceView>();
  const [revokeOpen, setRevokeOpen] = useState(false);
  const now = useNow(TICK_MS);

  const openPairing = () => {
    // The dialog opens first and then asks for a code, so a refusal ("turn remote access on first") lands where the owner looked.
    setPairOpen(true);
    void useRemoteStore.getState().beginPairing();
  };

  return (
    <section aria-labelledby="settings-remote-control" data-testid="remote-section" className="flex flex-col gap-2">
      <SectionLabel as="h2" id="settings-remote-control" className="px-0.5">
        Remote control
      </SectionLabel>
      <div className="divide-y divide-border-soft rounded-[11px] border border-border bg-surface">
        <MasterSwitchRow state={state} />
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <StateLine state={state} status={status} />
          <p className="text-[11.5px] leading-relaxed text-text-3">
            {state.tailscale ? 'Devices on this Wi-Fi network and on your Tailscale network can reach this Mac' : 'Only devices on this Wi-Fi network can reach this Mac'}, and alerts reach your phone only while its app is open and
            connected — there is no push notification, so a session waiting for you simply waits.
          </p>
        </div>
        <TailscaleRow state={state} />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
          <div className="min-w-[240px] flex-1">
            <div className="text-[13px] font-medium text-text">Pair a device</div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
              {state.phase === 'listening'
                ? 'Show a code for 90 seconds, scan it with MuxCode on your phone, then type the six digits it shows. A new device can read your sessions and send prompts, and nothing more until you allow it below.'
                : 'Turn remote control on first: there is nothing for a phone to connect to yet.'}
            </p>
          </div>
          <Button
            data-testid="remote-pair"
            variant="secondary"
            size="sm"
            icon={QrCode}
            disabled={state.phase !== 'listening'}
            onClick={openPairing}
          >
            Pair a device
          </Button>
        </div>
        <DevicesBlock
          devices={state.devices}
          status={status}
          now={now}
          onArm={(device, cap) => {
            setArming({ device, cap });
            setArmOpen(true);
          }}
          onDisarm={(device, cap) => void useRemoteStore.getState().setCapability(device.id, cap, false)}
          onRevoke={(device) => {
            setRevoking(device);
            setRevokeOpen(true);
          }}
        />
      </div>

      <RemotePairingDialog open={pairOpen} onOpenChange={setPairOpen} />

      {/*
        §3.4's first gate: a capability is armed at the Mac, deliberately, per device. There is no local unlock to ask for here, so
        this confirmation is the whole of it — which is why it names the device and says what the bit actually allows.
      */}
      <ConfirmDialog
        open={armOpen}
        onOpenChange={setArmOpen}
        title={arming ? `Allow “${CAP_LABELS[arming.cap]}” on ${arming.device.name}?` : ''}
        tone={arming && CAP_DANGEROUS[arming.cap] ? 'danger' : 'primary'}
        confirmLabel="Allow it"
        onConfirm={async () => {
          if (arming) await useRemoteStore.getState().setCapability(arming.device.id, arming.cap, true);
        }}
      >
        {arming && (
          <>
            {CAP_DESCRIPTIONS[arming.cap]} It turns itself off {CAP_TTL_HOURS} hours from now, and anyone holding that phone can use
            it until then.
            {CAP_DANGEROUS[arming.cap] && ' A phone that is lost or stolen with this on is a shell on this Mac: the phone’s own Face ID is convenience, not the control.'}
          </>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title={revoking ? `Revoke ${revoking.name}?` : ''}
        tone="danger"
        confirmLabel="Revoke device"
        onConfirm={async () => {
          if (revoking) await useRemoteStore.getState().revoke(revoking.id);
        }}
      >
        Its key is deleted here and now, and its connection closes. There is nothing to wait out: it can only come back by pairing
        again at this Mac. Your sessions, files and accounts are untouched.
      </ConfirmDialog>
    </section>
  );
}

// ---- the section's rows --------------------------------------------------------------------------------------------------------

function MasterSwitchRow({ state }: { state: RemoteState }) {
  const switching = useRemoteStore((s) => s.switching);
  return (
    <div className="flex items-start gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-text">Remote control</div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
          {state.tailscale
            ? 'Your phone can control MuxCode over this Wi-Fi network, or over Tailscale from anywhere.'
            : 'Your phone can control MuxCode over this Wi-Fi network. Nothing leaves your network.'}
        </p>
      </div>
      {/* The test id sits on a wrapper because the switch is a Radix primitive shared across the app. */}
      <span data-testid="remote-switch" className="inline-flex pt-0.5">
        <Switch
          aria-label="Remote control"
          checked={state.enabled}
          disabled={switching}
          onCheckedChange={(v) => void useRemoteStore.getState().setEnabled(v)}
        />
      </span>
    </div>
  );
}

/** Reach from anywhere (REMOTE.md §5.6). Off by default, and it says what it costs: a lost phone is no longer stopped by distance. */
function TailscaleRow({ state }: { state: RemoteState }) {
  const switching = useRemoteStore((s) => s.switching);
  const listening = state.phase === 'listening';
  return (
    <div className="flex items-start gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-text">Reach over Tailscale</div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
          Your phone can reach this Mac from anywhere, while both are on your Tailscale network and this Mac is awake. A lost phone can then
          reach it from anywhere too, so revoke it here if that happens.
        </p>
        {state.tailscale && listening && (
          state.tailnetAddress ? (
            <p data-testid="remote-tailscale-address" className="mt-1 text-[11.5px] leading-relaxed text-text-3">
              Pair a new device while it's on Tailscale. On a paired one, type <span className="font-mono">{addressLabel(state.tailnetAddress, state.port)}</span> or pair again.
            </p>
          ) : (
            <p role="status" data-testid="remote-tailscale-missing" className="mt-1 text-[11.5px] leading-relaxed text-warning">
              Tailscale isn't running on this Mac.
            </p>
          )
        )}
      </div>
      <span data-testid="remote-tailscale-switch" className="inline-flex pt-0.5">
        <Switch
          aria-label="Reach over Tailscale"
          checked={state.tailscale}
          disabled={switching}
          onCheckedChange={(v) => void useRemoteStore.getState().setTailscale(v)}
        />
      </span>
    </div>
  );
}

function StateLine({ state, status }: { state: RemoteState; status: LoadStatus }) {
  const load = useRemoteStore((s) => s.load);
  const error = useRemoteStore((s) => s.error);
  const address = addressLabel(state.host, state.port);
  const others = otherAddresses(state);

  if (status === 'error') {
    return (
      <div data-testid="remote-address" className="flex flex-wrap items-center gap-2">
        <p role="alert" className="min-w-0 flex-1 text-[12px] text-error" title={error}>
          Couldn't read the remote control state.
        </p>
        <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }
  // 'idle' too: saying "off" before main has answered would be a claim about this Mac's network that has not been checked.
  if (status === 'loading' || status === 'idle') return <Skeleton height={16} width={220} />;

  return (
    <div data-testid="remote-address" className="flex flex-col gap-1">
      {state.phase === 'listening' ? (
        <>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-text-2">
            <StatusDot tone="success" size={7} />
            Listening on <span className="selectable font-mono text-[12px] text-text">{address}</span>
          </div>
          {others.length > 0 && (
            <p className="text-[11.5px] text-text-3">
              Also reachable at{' '}
              {others.map((a, i) => (
                <span key={a}>
                  {i > 0 && ', '}
                  <span className="selectable font-mono text-[11.5px] text-text-2">{addressLabel(a, state.port)}</span>
                </span>
              ))}
              . Give this Mac a fixed address on your router and it stops moving.
            </p>
          )}
        </>
      ) : state.phase === 'starting' ? (
        <div className="flex items-center gap-2 text-[12.5px] text-text-2" aria-busy="true">
          <Spinner size={13} />
          Starting…
        </div>
      ) : state.phase === 'error' ? (
        <>
          <p role="alert" className="selectable text-[12.5px] text-error">
            {state.lastError ?? 'The remote listener could not start.'}
          </p>
          <p className="text-[11.5px] text-text-3">
            Nothing is listening, so no phone can reach this Mac. Another app may already be using port{' '}
            <span className="font-mono text-[11.5px] text-text-2">{state.port}</span>; turning remote control off and on again tries
            once more.
          </p>
        </>
      ) : (
        <div className="flex items-center gap-2 text-[12.5px] text-text-2">
          <StatusDot tone="neutral" size={7} />
          Off. Nothing is listening, so no phone can reach this Mac.
        </div>
      )}
    </div>
  );
}

interface DevicesBlockProps {
  devices: RemoteDeviceView[];
  status: LoadStatus;
  now: number;
  onArm(device: RemoteDeviceView, cap: RemoteCap): void;
  onDisarm(device: RemoteDeviceView, cap: RemoteCap): void;
  onRevoke(device: RemoteDeviceView): void;
}

function DevicesBlock({ devices, status, now, onArm, onDisarm, onRevoke }: DevicesBlockProps) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div>
        <div className="text-[13px] font-medium text-text">
          Paired devices
          {devices.length > 0 && <span className="ml-2 text-[11.5px] font-normal text-text-3">{devices.length} of {REMOTE_MAX_DEVICES}</span>}
        </div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
          Each device reads your sessions and sends prompts. Everything below that is off until you allow it, and turns itself off
          again after {CAP_TTL_HOURS} hours.
        </p>
      </div>
      {devices.length === 0 && status !== 'ready' ? (
        <Skeleton height={64} rounded="md" />
      ) : devices.length === 0 ? (
        <p className="text-[12px] text-text-3">No devices yet.</p>
      ) : (
        <ul
          role="list"
          aria-label="Paired devices"
          data-testid="remote-devices"
          className="flex flex-col divide-y divide-border-soft overflow-hidden rounded-control border border-border"
        >
          {devices.map((d) => (
            <DeviceRow key={d.id} device={d} now={now} onArm={onArm} onDisarm={onDisarm} onRevoke={onRevoke} />
          ))}
        </ul>
      )}
    </div>
  );
}

interface DeviceRowProps {
  device: RemoteDeviceView;
  now: number;
  onArm(device: RemoteDeviceView, cap: RemoteCap): void;
  onDisarm(device: RemoteDeviceView, cap: RemoteCap): void;
  onRevoke(device: RemoteDeviceView): void;
}

function DeviceRow({ device: d, now, onArm, onDisarm, onRevoke }: DeviceRowProps) {
  const expired = capsExpired(d, now);
  const until = d.capsUntil !== undefined && d.capsUntil > now ? d.capsUntil : undefined;
  const meta = [
    d.platform === 'ios' ? 'iOS' : 'Android',
    d.app ? `MuxCode ${d.app}` : undefined,
    `paired ${timeAgo(d.pairedAt, now, 'long')}`,
  ].filter(Boolean);

  return (
    <li data-testid="remote-device" data-device-id={d.id} className="flex flex-col gap-2.5 px-3 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <MonitorSmartphone aria-hidden size={14} className="shrink-0 text-text-3" />
        <span className="min-w-0 truncate text-[13px] font-medium text-text" title={d.name}>
          {d.name}
        </span>
        {d.connected ? (
          <Badge tone="success" dot>
            Connected
          </Badge>
        ) : (
          <span className="text-[11.5px] text-text-3">
            {d.lastSeenAt ? `Last seen ${timeAgo(d.lastSeenAt, now, 'long')}` : 'Not connected yet'}
          </span>
        )}
        <span className="flex-1" />
        <Button data-testid="remote-revoke" variant="danger" size="sm" icon={Trash2} onClick={() => onRevoke(d)}>
          Revoke
        </Button>
      </div>
      <div className="text-[11.5px] text-text-3">{meta.join(' · ')}</div>
      {expired && (
        <p className="text-[11.5px] text-warning">
          What you allowed has run out, so this device is back to reading sessions and sending prompts. Allow it again if you still
          need it.
        </p>
      )}
      <div className="flex flex-col gap-2.5 rounded-control border border-border-soft bg-inset px-3 py-2.5">
        {REMOTE_CAPS.map((cap) => {
          const armed = capArmed(d, cap, now);
          return (
            <div key={cap} className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className={cn('text-[12.5px] font-medium', armed ? 'text-text' : 'text-text-2')}>{CAP_LABELS[cap]}</span>
                  {armed && until !== undefined && (
                    <span className="text-[11px] text-text-3">Turns off in {formatDuration(until - now)}</span>
                  )}
                </div>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-text-3">{CAP_DESCRIPTIONS[cap]}</p>
              </div>
              <span data-testid={`remote-cap-${cap}`} className="inline-flex pt-0.5">
                <Switch
                  aria-label={`${CAP_LABELS[cap]} for ${d.name}`}
                  checked={armed}
                  onCheckedChange={(v) => (v ? onArm(d, cap) : onDisarm(d, cap))}
                />
              </span>
            </div>
          );
        })}
      </div>
    </li>
  );
}
