// Settings › Remote control › Pair a device (docs/REMOTE.md §4.1–§4.2, DESIGN §6.15).
//
// Two steps, and the split between them is the whole security argument. Step 1 shows a QR of the invite, a 90-second countdown, and
// the same invite as a copyable link for a camera that cannot read the code — a link, never a bare address, because pairing needs the
// Mac's static key and the one-time psk and those exist only in the link (§4.1).
// Step 2 comes when a device has driven the pairing handshake to completion: the Mac shows **who is asking** — the name, the
// platform and the address it connected from — and asks the owner to **type** the six digits their phone is displaying.
//
// The Mac never renders those digits. A Mac that could show them would turn this into compare-and-tap, which is the thing people
// confirm without looking, and comparing is exactly what converts "whoever reached the listener first" into "the device I am
// holding" (§4.2). For the same reason nothing here treats the code as a secret: it is not masked, not called a password, and the
// copy says plainly that it only has to match.
//
// Every ending is a state here, because every one of them happens: the window expires (with no event to announce it, §4.1), the
// digits do not match and the attempt burns, the device that scanned is not the owner's, or the owner simply closes the dialog —
// which ends the window, since §4.1 only allows one while the owner is standing at the Mac with this open.

import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useRemoteStore } from '../../state/remoteStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Spinner } from '../ui/Spinner';
import { formatCountdown, pairingUrlFor, useNow } from './remoteModel';

export const SAS_LENGTH = 6;
/** DESIGN §6.15: about 240 px, with the four-module quiet zone the spec requires, on white in both themes so it always scans. */
export const QR_SIZE = 240;

export function RemotePairingDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const invite = useRemoteStore((s) => s.invite);
  const pairError = useRemoteStore((s) => s.pairError);
  const pairing = useRemoteStore((s) => s.state.pairing);
  const listening = useRemoteStore((s) => s.state.phase === 'listening');
  const host = useRemoteStore((s) => s.state.host);
  const port = useRemoteStore((s) => s.state.port);
  const [sas, setSas] = useState('');
  const [busy, setBusy] = useState(false);
  const now = useNow(1_000, open);

  // A claim only belongs to the attempt this dialog opened: a state event for a replaced attempt is not this owner's device.
  const claim = invite && pairing?.attemptId === invite.attemptId ? pairing.claim : undefined;
  const remaining = invite ? invite.expiresAt - now : 0;
  const expired = !!invite && remaining <= 0;
  // A failed confirmation spends the attempt, right or wrong (§4.2), so there is never a second guess at the same code.
  const over = pairError !== undefined || expired;

  useEffect(() => {
    if (open) {
      setSas('');
      setBusy(false);
    }
  }, [open, invite?.attemptId]);

  const close = () => {
    void useRemoteStore.getState().cancelPairing();
    onOpenChange(false);
  };

  const confirm = async () => {
    if (busy || sas.length !== SAS_LENGTH) return;
    setBusy(true);
    const paired = await useRemoteStore.getState().confirmPairing(sas);
    setBusy(false);
    setSas('');
    // Only a real pairing closes it. A mismatch stays on screen with what happened and an offer of a fresh code.
    if (paired) onOpenChange(false);
  };

  const again = async () => {
    setSas('');
    setBusy(true);
    await useRemoteStore.getState().beginPairing();
    setBusy(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title="Pair a device"
      description="Scan the code with MuxCode on your phone, then type the six digits it shows."
      showTitle
      width={480}
      placement="center"
      actions={
        over ? (
          <>
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
            <Button variant="primary" loading={busy} disabled={!listening} onClick={() => void again()}>
              Show a new code
            </Button>
          </>
        ) : claim ? (
          <>
            {/* Refusing is a first-class answer, not a cancel: §4.2's owner rejects a device they do not recognise. */}
            <Button variant="ghost" onClick={close} disabled={busy}>
              Don't pair
            </Button>
            <Button
              data-testid="remote-confirm"
              variant="primary"
              loading={busy}
              disabled={sas.length !== SAS_LENGTH}
              onClick={() => void confirm()}
            >
              Confirm
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
        )
      }
    >
      <div data-testid="remote-pair-dialog" className="flex flex-col gap-4 px-5 py-4">
        {over ? (
          <Ended message={pairError} expired={expired} listening={listening} />
        ) : !invite ? (
          <div className="flex items-center gap-2.5 py-6 text-[12.5px] text-text-2" aria-busy="true">
            <Spinner size={14} />
            Opening a pairing code…
          </div>
        ) : claim ? (
          <ClaimStep
            name={claim.device.name}
            platform={claim.device.platform === 'ios' ? 'iOS' : 'Android'}
            app={claim.device.app}
            from={claim.from}
            remaining={remaining}
            sas={sas}
            onSas={setSas}
            onSubmit={() => void confirm()}
          />
        ) : (
          <QrStep url={pairingUrlFor(invite.url, host, port)} remaining={remaining} />
        )}
      </div>
    </Dialog>
  );
}

// ---- steps ---------------------------------------------------------------------------------------------------------------------

/** How long "Copied" stays on the button. Long enough to be read, short enough that the dialog is not still claiming it later. */
const COPIED_FOR_MS = 1_800;

/**
 * Step 1. The QR is the path; the link under it is the fallback for a camera that cannot read the code — and it is the *same*
 * string, `pairingUrlFor` called once above, so what the owner copies and what the camera reads can never drift apart.
 *
 * It is a link and not an address on purpose. An address alone cannot pair: the handshake needs this Mac's static key (which the
 * phone pins, and which is what makes a machine in the middle pointless) and the one-time psk, and both of those live only in the
 * link. The phone's manual entry refuses a bare `host:port` for exactly that reason, so offering one here would send the owner
 * down a path the phone will close. The address on its own belongs to the already-paired case, and it is on screen behind this
 * dialog, on the listener's state line.
 */
function QrStep({ url, remaining }: { url: string; remaining: number }) {
  // 'failed' is a real outcome: a clipboard write can be refused, and a button that says "Copied" when nothing was copied sends
  // the owner to paste an old link into their phone.
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await api.app.copyText(url);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    timer.current = setTimeout(() => setCopyState('idle'), COPIED_FOR_MS);
  };

  return (
    <>
      <div className="flex flex-col items-center gap-3">
        {/* Always dark-on-white, whatever the app's theme: a QR inverted for dark mode is a QR a camera struggles with. */}
        <div data-testid="remote-qr" className="rounded-card border border-border bg-white p-3">
          <QRCodeSVG value={url} size={QR_SIZE} level="M" marginSize={4} bgColor="#FFFFFF" fgColor="#0D0E10" title="Pairing code for this Mac" />
        </div>
        <p className="text-[12.5px] text-text-2">
          Scan it with MuxCode on your phone. This code works for <span className="tabular font-medium text-text">{formatCountdown(remaining)}</span>.
        </p>
      </div>
      <div data-testid="remote-pair-link" className="flex flex-col gap-2 rounded-control border border-border-soft bg-surface-2 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-text-2">If the camera can't read it</span>
          <Button
            data-testid="remote-copy-link"
            variant="ghost"
            size="sm"
            icon={copyState === 'copied' ? Check : Copy}
            onClick={() => void copy()}
          >
            {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? "Couldn't copy" : 'Copy link'}
          </Button>
        </div>
        <p className="text-[11.5px] leading-relaxed text-text-3">
          Paste this link into MuxCode on your phone, under <span className="font-medium text-text-2">Pair a device › Enter the code's
          link</span>. It is the same code the camera reads, written out. An address on its own cannot pair — that field is in the
          phone's Settings, for moving a phone you have already paired to a new address.
        </p>
        <code
          data-testid="remote-pair-url"
          className="selectable block max-h-[76px] overflow-y-auto rounded-control border border-border bg-inset px-2 py-1.5 font-mono text-[11px] leading-[17px] break-all text-text-2"
        >
          {url}
        </code>
      </div>
      <p className="rounded-control border border-border-soft bg-surface-2 px-3 py-2.5 text-[11.5px] leading-relaxed text-text-3">
        Don't show this code on a screen share, and don't pair on a network you don't control. It only works on this network, and only
        for the next minute and a half. The link carries this Mac's key and a one-time secret, so copying it hands both to the
        clipboard, where every app on this Mac can read them — copy it when the phone is ready to paste, and it is spent either way
        when the code runs out.
      </p>
    </>
  );
}

interface ClaimStepProps {
  name: string;
  platform: string;
  app?: string;
  from?: string;
  remaining: number;
  sas: string;
  onSas(value: string): void;
  onSubmit(): void;
}

function ClaimStep({ name, platform, app, from, remaining, sas, onSas, onSubmit }: ClaimStepProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <>
      <div className="flex flex-col gap-1 rounded-control border border-border bg-surface-2 px-3.5 py-3">
        <div className="text-[13px] font-medium text-text">{name}</div>
        <div className="text-[11.5px] text-text-3">
          {platform}
          {app ? ` · MuxCode ${app}` : ''}
          {from ? (
            <>
              {' · connected from '}
              <span className="selectable font-mono text-[11.5px] text-text-2">{from}</span>
            </>
          ) : null}
        </div>
      </div>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <label htmlFor="remote-sas-input" className="text-[12.5px] leading-relaxed text-text-2">
          Your phone is showing six digits. Type them here. They aren't a password and nothing about them is secret — they only have
          to match, which is what proves this is the device in your hand.
        </label>
        <input
          id="remote-sas-input"
          data-testid="remote-sas"
          ref={ref}
          value={sas}
          aria-label="Six digits from your phone"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={SAS_LENGTH}
          onChange={(e) => onSas(e.target.value.replace(/\D/g, '').slice(0, SAS_LENGTH))}
          className="selectable h-[46px] w-[190px] rounded-input border border-border bg-surface-2 text-center font-mono text-[22px] tracking-[0.34em] text-text outline-none transition-colors duration-150 focus:border-primary light:border-border-strong light:bg-surface"
        />
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
      <p className="text-[11.5px] leading-relaxed text-text-3">
        If that name or address isn't your phone, choose <span className="font-medium text-text-2">Don't pair</span>: someone else on
        this network scanned the code. Digits that don't match end this attempt, which is the right ending.
      </p>
      <p className="text-[11.5px] text-text-4">
        <span className="tabular">{formatCountdown(remaining)}</span> left
      </p>
    </>
  );
}

function Ended({ message, expired, listening }: { message?: string; expired: boolean; listening: boolean }) {
  const mismatched = !!message && message.startsWith('Those six digits did not match');
  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex items-start gap-2.5">
        {mismatched ? (
          <ShieldAlert aria-hidden size={16} className="mt-px shrink-0 text-error" />
        ) : (
          <TriangleAlert aria-hidden size={16} className="mt-px shrink-0 text-warning" />
        )}
        <p role="alert" className="selectable text-[13px] leading-relaxed text-text">
          {message ?? (expired ? 'That pairing code expired. Nothing was paired.' : 'That pairing attempt is over.')}
        </p>
      </div>
      <p className="text-[12px] leading-relaxed text-text-2">
        {mismatched
          ? 'Nothing was paired and the code is spent. If your phone was showing different digits, something else on this network scanned the code — worth knowing, and worth pairing again only once you trust the network.'
          : 'A code lasts 90 seconds and can be used once. Show a new one when your phone is ready to scan.'}
      </p>
      {!listening && <p className="text-[12px] text-text-3">Remote control is off, so there is nothing to pair with yet.</p>}
    </div>
  );
}
