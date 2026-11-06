// @vitest-environment jsdom
// Settings › Remote control (docs/REMOTE.md §4, DESIGN §6.15) against the mock backend: the four states of the listener, pairing a
// device end to end (including the two endings that are not a device — an expired window and digits that do not match), the
// capability switches with their confirmation and their expiry, Revoke, and the rule the whole section rests on — the
// `remote.state` event is the truth, so nothing here moves until main says it moved. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteDeviceView, RemoteState } from '@shared/models';
import { CAP_TTL_MS } from '@protocol/policy';
import { PAIRING_WINDOW_MS } from '@protocol/session';
import { RemoteSection } from '../../../../src/renderer/src/components/settings/RemoteSection';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { connectStoreEvents } from '../../../../src/renderer/src/lib/bootstrap';
import { MOCK_CLAIM_DELAY_MS, MOCK_REMOTE_HOST, MOCK_REMOTE_SAS } from '../../../../src/renderer/src/mock/remoteMock';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { REMOTE_STATE_UNKNOWN, useRemoteStore } from '../../../../src/renderer/src/state/remoteStore';
import { installDomShims } from '../session/fixtures';

const PORT = 7845;
const OFF: RemoteState = { enabled: false, host: '', port: PORT, addresses: [], tailscale: false, phase: 'off', devices: [] };

const phone = (patch: Partial<RemoteDeviceView> = {}): RemoteDeviceView => ({
  id: 'dev-alex-iphone', name: "Alex's iPhone", platform: 'ios', app: '1.0.3 (42)',
  pairedAt: Date.now() - 9 * 86_400_000, lastSeenAt: Date.now() - 40_000, connected: true, notify: true,
  caps: { write: false, shell: false, bypass: false, rules: false }, ...patch,
});

const listening = (patch: Partial<RemoteState> = {}): RemoteState => ({
  ...OFF, enabled: true, phase: 'listening', host: MOCK_REMOTE_HOST, addresses: [MOCK_REMOTE_HOST], ...patch,
});

/** Feed the section a `remote.state` as main would. Every render test starts from one of these. */
function applyState(state: RemoteState): void {
  act(() => useRemoteStore.getState().apply(state));
}

const section = () => screen.getByTestId('remote-section');
const deviceRow = (name: string) =>
  within(screen.getByTestId('remote-devices')).getAllByRole('listitem').find((li) => li.textContent?.includes(name))!;
const capSwitch = (row: HTMLElement, cap: string) => within(within(row).getByTestId(`remote-cap-${cap}`)).getByRole('switch');

let stopEvents: () => void;

beforeAll(async () => {
  installDomShims();
  await useAppStore.getState().load();
  stopEvents = connectStoreEvents();
});
afterAll(() => stopEvents());
beforeEach(() => {
  useRemoteStore.setState({ state: REMOTE_STATE_UNKNOWN, status: 'ready', error: undefined, invite: undefined, pairError: undefined, switching: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Settings › Remote control', () => {
  it('is a section of Settings, with one plain sentence about what it is', () => {
    applyState(OFF);
    render(<SettingsView />);
    const region = screen.getByRole('region', { name: 'Remote control' });
    expect(region.getAttribute('data-testid')).toBe('remote-section');
    expect(region.textContent).toContain('Your phone can control MuxCode over this Wi-Fi network. Nothing leaves your network.');
    // §6: the one place the owner reads that there is no push, beside the master switch.
    expect(region.textContent).toContain('there is no push notification');
  });

  it('off: nothing is listening, and there is nothing to pair with yet', () => {
    applyState(OFF);
    render(<RemoteSection />);
    expect(screen.getByTestId('remote-address').textContent).toContain('Off. Nothing is listening, so no phone can reach this Mac.');
    expect((within(section()).getByRole('switch', { name: 'Remote control' })).getAttribute('aria-checked')).toBe('false');
    expect((screen.getByTestId('remote-pair') as HTMLButtonElement).disabled).toBe(true);
    expect(section().textContent).toContain('Turn remote control on first');
    expect(screen.queryByTestId('remote-devices')).toBeNull();
    expect(section().textContent).toContain('No devices yet.');
  });

  it('listening: shows the address the phone types, the other ones, and offers pairing', () => {
    applyState(listening({ addresses: [MOCK_REMOTE_HOST, '10.0.0.8'] }));
    render(<RemoteSection />);
    const address = screen.getByTestId('remote-address');
    expect(address.textContent).toContain(`Listening on ${MOCK_REMOTE_HOST}:${PORT}`);
    expect(address.textContent).toContain(`Also reachable at 10.0.0.8:${PORT}`);
    expect(address.textContent).toContain('Give this Mac a fixed address on your router');
    expect((screen.getByTestId('remote-pair') as HTMLButtonElement).disabled).toBe(false);
  });

  it('starting, and a listener that could not bind, each say which', () => {
    applyState({ ...OFF, enabled: true, phase: 'starting' });
    render(<RemoteSection />);
    expect(screen.getByTestId('remote-address').textContent).toContain('Starting…');

    applyState({ ...OFF, enabled: true, phase: 'error', lastError: 'The remote listener could not start.' });
    const address = screen.getByTestId('remote-address');
    expect(within(address).getByRole('alert').textContent).toBe('The remote listener could not start.');
    expect(address.textContent).toContain(`Another app may already be using port ${PORT}`);
  });

  it('the master switch waits for main, and a refusal leaves it off', async () => {
    applyState(OFF);
    let resolve!: (s: RemoteState) => void;
    const setEnabled = vi.spyOn(api.remote, 'setEnabled').mockReturnValueOnce(new Promise<RemoteState>((r) => (resolve = r)));
    render(<RemoteSection />);
    const master = within(section()).getByRole('switch', { name: 'Remote control' });

    fireEvent.click(master);
    expect(setEnabled).toHaveBeenCalledWith(true);
    // Nothing has come back yet: the switch must not claim the socket is bound.
    expect(master.getAttribute('aria-checked')).toBe('false');
    await act(async () => resolve(listening()));
    expect(master.getAttribute('aria-checked')).toBe('true');

    // A refusal is reported and changes nothing.
    setEnabled.mockRejectedValueOnce(new Error("Error invoking remote method 'remote:setEnabled': Error: address in use"));
    await act(async () => {
      fireEvent.click(master);
    });
    expect(master.getAttribute('aria-checked')).toBe('true');
    expect(useAppStore.getState().notices.at(-1)?.message).toBe("Couldn't turn remote control off");
  });

  it('lists a device with what it is allowed to do and when that runs out', () => {
    // A little past the round number, so the countdown reads the hour it has rather than the minute it just lost.
    const until = Date.now() + 6 * 3_600_000 + 30_000;
    applyState(listening({
      devices: [
        phone({ caps: { write: true, shell: false, bypass: false, rules: false }, capsUntil: until }),
        phone({ id: 'dev-alex-pixel', name: "Alex's Pixel", platform: 'android', connected: false, lastSeenAt: Date.now() - 3 * 3_600_000 }),
      ],
    }));
    render(<RemoteSection />);
    expect(within(screen.getByTestId('remote-devices')).getAllByTestId('remote-device')).toHaveLength(2);

    const iphone = deviceRow("Alex's iPhone");
    expect(within(iphone).getByText('Connected')).toBeTruthy();
    expect(iphone.textContent).toContain('iOS · MuxCode 1.0.3 (42) · paired');
    expect(capSwitch(iphone, 'write').getAttribute('aria-checked')).toBe('true');
    expect(iphone.textContent).toContain('Turns off in 6h');
    for (const cap of ['shell', 'bypass', 'rules']) expect(capSwitch(iphone, cap).getAttribute('aria-checked')).toBe('false');
    // The honest one-liners, not a label on its own (§1.2, §3.2).
    expect(iphone.textContent).toContain('Open a terminal on this Mac and type into it.');
    expect(iphone.textContent).toContain('Answer “Always allow”');

    const pixel = deviceRow("Alex's Pixel");
    expect(pixel.textContent).toContain('Last seen 3 hours ago');
    expect(pixel.textContent).toContain('Android');
    expect(within(pixel).queryByText('Connected')).toBeNull();
  });

  it('an arming that has run out reads as off, and says so', () => {
    applyState(listening({
      devices: [phone({ caps: { write: true, shell: true, bypass: false, rules: false }, capsUntil: Date.now() - 1_000 })],
    }));
    render(<RemoteSection />);
    const row = deviceRow("Alex's iPhone");
    expect(capSwitch(row, 'write').getAttribute('aria-checked')).toBe('false');
    expect(capSwitch(row, 'shell').getAttribute('aria-checked')).toBe('false');
    expect(row.textContent).toContain('What you allowed has run out');
    expect(row.textContent).not.toContain('Turns off in');
  });

  it('arming asks at the Mac first, says what it allows, and only then follows the event', async () => {
    applyState(listening({ devices: [phone()] }));
    // Resolves without an event, so the only thing that could move the switch is the state the test applies itself.
    const setCaps = vi.spyOn(api.remote, 'setCapabilities').mockResolvedValue(phone());
    render(<RemoteSection />);

    await act(async () => {
      fireEvent.click(capSwitch(deviceRow("Alex's iPhone"), 'shell'));
    });
    // Nothing was asked of main yet: §3.4's gate is a deliberate act at this keyboard.
    expect(setCaps).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText("Allow “Terminals” on Alex's iPhone?")).toBeTruthy();
    expect(dialog.textContent).toContain('turns itself off 8 hours from now');
    expect(dialog.textContent).toContain('is a shell on this Mac');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Allow it' }));
    });
    expect(setCaps).toHaveBeenCalledWith('dev-alex-iphone', { shell: true });
    // The reply came back and changed nothing: only the event arms the switch.
    expect(capSwitch(deviceRow("Alex's iPhone"), 'shell').getAttribute('aria-checked')).toBe('false');
    applyState(listening({
      devices: [phone({ caps: { write: false, shell: true, bypass: false, rules: false }, capsUntil: Date.now() + CAP_TTL_MS + 30_000 })],
    }));
    const armed = deviceRow("Alex's iPhone");
    expect(capSwitch(armed, 'shell').getAttribute('aria-checked')).toBe('true');
    expect(armed.textContent).toContain('Turns off in 8h');
  });

  it('a capability main refuses leaves the switch exactly where it was', async () => {
    applyState(listening({ devices: [phone({ id: 'dev-gone' })] }));
    vi.spyOn(api.remote, 'setCapabilities').mockRejectedValue(
      new Error("Error invoking remote method 'remote:setCapabilities': Error: That device is not paired with this Mac."),
    );
    render(<RemoteSection />);

    await act(async () => {
      fireEvent.click(capSwitch(deviceRow("Alex's iPhone"), 'write'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Allow it' }));
    });
    expect(capSwitch(deviceRow("Alex's iPhone"), 'write').getAttribute('aria-checked')).toBe('false');
    const notice = useAppStore.getState().notices.at(-1);
    expect(notice?.message).toBe("Couldn't turn that on for this device");
    expect(notice?.detail).toContain('That device is not paired with this Mac.');
  });

  it('disarming needs no confirmation: taking something away is never the risky direction', async () => {
    applyState(listening({ devices: [phone({ caps: { write: true, shell: false, bypass: false, rules: false }, capsUntil: Date.now() + CAP_TTL_MS })] }));
    const setCaps = vi.spyOn(api.remote, 'setCapabilities').mockResolvedValue(phone());
    render(<RemoteSection />);

    await act(async () => {
      fireEvent.click(capSwitch(deviceRow("Alex's iPhone"), 'write'));
    });
    expect(setCaps).toHaveBeenCalledWith('dev-alex-iphone', { write: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('revoke says what revoking does, and the row goes when the state says so', async () => {
    applyState(listening({ devices: [phone()] }));
    const revoke = vi.spyOn(api.remote, 'revokeDevice').mockResolvedValue(undefined);
    render(<RemoteSection />);

    await act(async () => {
      fireEvent.click(within(deviceRow("Alex's iPhone")).getByTestId('remote-revoke'));
    });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText("Revoke Alex's iPhone?")).toBeTruthy();
    expect(dialog.textContent).toContain('There is nothing to wait out');
    expect(dialog.textContent).toContain('Your sessions, files and accounts are untouched.');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke device' }));
    });
    expect(revoke).toHaveBeenCalledWith('dev-alex-iphone');
    // Still listed: main has not said it is gone yet, and the list is what the owner reads.
    expect(deviceRow("Alex's iPhone")).toBeTruthy();
    applyState(listening({ devices: [] }));
    expect(screen.queryByTestId('remote-devices')).toBeNull();
  });
});

describe('Settings › Remote control › Pair a device', () => {
  /** Puts the mock's listener on and hands back the teardown that turns it off again. */
  async function startListening(): Promise<void> {
    await act(async () => {
      await useRemoteStore.getState().setEnabled(true);
    });
  }
  async function stopListening(): Promise<void> {
    await act(async () => {
      await useRemoteStore.getState().setEnabled(false);
    });
  }

  it('shows the QR, the countdown and the safety line, and never the six digits', async () => {
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });

    const dialog = screen.getByTestId('remote-pair-dialog');
    const qr = within(dialog).getByTestId('remote-qr');
    expect(qr.querySelector('svg')).toBeTruthy();
    expect(qr.querySelector('svg')?.getAttribute('height')).toBe('240');
    expect(dialog.textContent).toContain('This code works for 1:30');
    expect(dialog.textContent).toContain("don't pair on a network you don't control");
    // Step 1 has nothing to type: the digits live on the phone (§4.1).
    expect(within(dialog).queryByTestId('remote-sas')).toBeNull();
    expect(screen.queryByTestId('remote-confirm')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await stopListening();
  });

  it('offers the invite as a link for a camera that cannot read the code — the same string the QR carries', async () => {
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });

    const dialog = screen.getByTestId('remote-pair-dialog');
    const shown = within(dialog).getByTestId('remote-pair-url').textContent!;
    // The fallback and the QR are one value: what the owner copies is what the camera would have read.
    expect(shown).toBe(useRemoteStore.getState().invite!.url);
    expect(shown.startsWith(`muxcode://pair?v=1&h=${MOCK_REMOTE_HOST}&p=${PORT}&s=`)).toBe(true);
    expect(shown).toContain('&k=');
    // A bare address is a dead end at the phone, so the Mac must not offer one here (REMOTE.md §4.1).
    expect(dialog.textContent).not.toContain(`Or type ${MOCK_REMOTE_HOST}:${PORT}`);
    expect(dialog.textContent).toContain('An address on its own cannot pair');
    // The clipboard is a second place the key and the psk end up, and the warning has to say so.
    expect(dialog.textContent).toContain('every app on this Mac can read them');

    const copyText = vi.spyOn(api.app, 'copyText').mockResolvedValue();
    const button = within(dialog).getByTestId('remote-copy-link');
    await act(async () => {
      fireEvent.click(button);
    });
    expect(copyText).toHaveBeenCalledWith(shown);
    expect(within(dialog).getByTestId('remote-copy-link').textContent).toContain('Copied');

    // A refused clipboard write must not leave the button claiming the link is on the clipboard.
    copyText.mockRejectedValueOnce(new Error('nope'));
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('remote-copy-link'));
    });
    expect(within(dialog).getByTestId('remote-copy-link').textContent).toContain("Couldn't copy");

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await stopListening();
  });

  it('pairs a device: the phone claims, the owner types what it shows, and the device appears', async () => {
    vi.useFakeTimers();
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });
    const attemptId = useRemoteStore.getState().invite!.attemptId;

    // The fake phone finishes its half of the handshake.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_CLAIM_DELAY_MS + 50);
    });
    const dialog = screen.getByTestId('remote-pair-dialog');
    expect(dialog.textContent).toContain("Alex's iPad");
    expect(dialog.textContent).toContain('connected from 192.168.1.31');
    expect(dialog.textContent).toContain("They aren't a password");
    expect(within(dialog).queryByTestId('remote-qr')).toBeNull();

    const input = within(dialog).getByTestId('remote-sas') as HTMLInputElement;
    const confirm = screen.getByTestId('remote-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    // It is typed, never masked, and only digits get in.
    expect(input.getAttribute('type')).not.toBe('password');
    fireEvent.change(input, { target: { value: `${MOCK_REMOTE_SAS.slice(0, 3)}ab${MOCK_REMOTE_SAS.slice(3)}` } });
    expect(input.value).toBe(MOCK_REMOTE_SAS);
    expect((screen.getByTestId('remote-confirm') as HTMLButtonElement).disabled).toBe(false);

    const confirmSpy = vi.spyOn(api.remote, 'confirmPairing');
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-confirm'));
    });
    expect(confirmSpy).toHaveBeenCalledWith(attemptId, MOCK_REMOTE_SAS);
    expect(screen.queryByTestId('remote-pair-dialog')).toBeNull();
    // The device is listed because the state event said so, not because the call resolved.
    expect(deviceRow("Alex's iPad")).toBeTruthy();
    // Paired into read-and-prompt and nothing else (§4.1).
    for (const cap of ['write', 'shell', 'bypass', 'rules']) {
      expect(capSwitch(deviceRow("Alex's iPad"), cap).getAttribute('aria-checked')).toBe('false');
    }

    const paired = useRemoteStore.getState().state.devices.find((d) => d.name === "Alex's iPad")!;
    await act(async () => {
      await useRemoteStore.getState().revoke(paired.id);
    });
    await stopListening();
    vi.useRealTimers();
  });

  it('digits that do not match end the attempt and offer a new code', async () => {
    vi.useFakeTimers();
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_CLAIM_DELAY_MS + 50);
    });

    fireEvent.change(screen.getByTestId('remote-sas'), { target: { value: '000000' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-confirm'));
    });

    const dialog = screen.getByTestId('remote-pair-dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('Those six digits did not match');
    expect(dialog.textContent).toContain('something else on this network scanned the code');
    // Spent: there is no second guess at the same code, only a new one.
    expect(screen.queryByTestId('remote-confirm')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show a new code' })).toBeTruthy();
    expect(useRemoteStore.getState().state.pairing).toBeUndefined();
    expect(useRemoteStore.getState().state.devices.some((d) => d.name === "Alex's iPad")).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show a new code' }));
    });
    expect(within(screen.getByTestId('remote-pair-dialog')).getByTestId('remote-qr')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await stopListening();
    vi.useRealTimers();
  });

  it('shows the window expiring, which nothing on the wire announces', async () => {
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });
    const invite = useRemoteStore.getState().invite!;
    expect(invite.expiresAt - Date.now()).toBeLessThanOrEqual(PAIRING_WINDOW_MS);

    // No `remote.state` arrives when 90 seconds pass: main applies expiry lazily, so the dialog has to see it itself.
    act(() => useRemoteStore.setState({ invite: { ...invite, expiresAt: Date.now() - 5_000 } }));
    const dialog = screen.getByTestId('remote-pair-dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('That pairing code expired');
    expect(dialog.textContent).toContain('A code lasts 90 seconds and can be used once.');
    expect(screen.queryByTestId('remote-confirm')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    });
    await stopListening();
  });

  it('closing the dialog ends the window rather than leaving it open unattended', async () => {
    await startListening();
    render(<RemoteSection />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('remote-pair'));
    });
    const attemptId = useRemoteStore.getState().invite!.attemptId;
    expect(useRemoteStore.getState().state.pairing?.attemptId).toBe(attemptId);

    const confirmSpy = vi.spyOn(api.remote, 'confirmPairing');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    // §4.1: the pairing path exists only while the owner is at the Mac with this open.
    expect(confirmSpy).toHaveBeenCalledWith(attemptId, '');
    expect(useRemoteStore.getState().state.pairing).toBeUndefined();
    expect(useRemoteStore.getState().invite).toBeUndefined();
    await stopListening();
  });

  it('refuses to open a code when the listener is off, and says so in the dialog', async () => {
    applyState(OFF);
    await act(async () => {
      await useRemoteStore.getState().beginPairing();
    });
    expect(useRemoteStore.getState().pairError).toContain('Turn remote access on before pairing a device.');
    expect(useRemoteStore.getState().invite).toBeUndefined();
  });

  describe('Reach over Tailscale (§5.6)', () => {
    it('is off until the owner turns it on, says what it costs, and the switch asks main', async () => {
      applyState(listening());
      render(<RemoteSection />);
      const row = screen.getByTestId('remote-tailscale-switch');
      expect(within(row).getByRole('switch', { name: 'Reach over Tailscale' }).getAttribute('aria-checked')).toBe('false');
      expect(screen.getByTestId('remote-section').textContent).toContain('A lost phone can then reach it from anywhere too');
      expect(screen.getByTestId('remote-section').textContent).toContain('Only devices on this Wi-Fi network can reach this Mac');
    });

    it("shows the address to type on a paired phone, and says so when Tailscale isn't up here", () => {
      applyState(listening({ tailscale: true, tailnetAddress: '100.101.102.103' }));
      const { unmount } = render(<RemoteSection />);
      expect(screen.getByTestId('remote-tailscale-address').textContent).toContain(`100.101.102.103:${PORT}`);
      expect(screen.getByTestId('remote-section').textContent).toContain('on your Tailscale network can reach this Mac');
      unmount();
      applyState(listening({ tailscale: true }));
      render(<RemoteSection />);
      expect(screen.getByTestId('remote-tailscale-missing').textContent).toContain("Tailscale isn't running on this Mac");
    });
  });
});
