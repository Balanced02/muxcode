// How this phone introduces itself in `hello` (docs/REMOTE.md §2.1), and where its own label comes from.
//
// Pure TypeScript: every value the device supplies is a parameter, so the one rule worth testing — that nothing here can produce
// an empty field — is testable without a device.
//
// **None of this is an identifier the Mac trusts.** The Mac keys its registry by the pinned static key and assigns the real device
// id at pairing; `id` here is the phone's own label, carried in IK's first payload so a log line has something to say. The Mac
// treats every field as untrusted input (`decodeDeviceInfo` in frames.ts), which is why a `hello` with an empty `id` is simply
// refused rather than corrected.

import type { RemoteDeviceInfo } from '@protocol/frames';

/** What the Mac shows beside the device when the phone has no name to offer. Never a real person's name. */
export const FALLBACK_DEVICE_NAMES: Readonly<Record<'ios' | 'android', string>> = Object.freeze({
  ios: 'iPhone',
  android: 'Android phone',
});

export interface DeviceFacts {
  /** `Constants.deviceName` — the name the owner gave their own phone. Absent on a simulator, and empty on some Android builds. */
  name?: string | null;
  platform?: string | null;
  /** The app version and build, e.g. "0.1.0 (3)". */
  appVersion?: string | null;
  buildNumber?: string | number | null;
}

/** ios unless the runtime says android; nothing else is on the wire, and an unknown platform is not a reason to refuse to pair. */
export function platformOf(platform: string | null | undefined): 'ios' | 'android' {
  return platform === 'android' ? 'android' : 'ios';
}

/**
 * "MuxCode 0.1.0 (3)" — the build string the Mac shows in Settings › Remote control beside the device. It is a display string and
 * never parsed, so a missing build number simply shortens it.
 */
export function appLabel(o: { name?: string; version?: string | null; build?: string | number | null }): string {
  const name = o.name ?? 'MuxCode';
  const version = trimmed(o.version) ?? '0.0.0';
  const build = trimmed(o.build === null || o.build === undefined ? undefined : String(o.build));
  return build ? `${name} ${version} (${build})` : `${name} ${version}`;
}

/**
 * The `hello` payload for this phone. `id` is generated once and kept in the vault beside the key, because a device that renamed
 * itself on every launch would be a different line in the Mac's log each time for no gain.
 */
export function describeDevice(o: { deviceId: string } & DeviceFacts): RemoteDeviceInfo {
  const platform = platformOf(o.platform);
  return {
    id: o.deviceId,
    name: trimmed(o.name) ?? FALLBACK_DEVICE_NAMES[platform],
    platform,
    app: appLabel({ version: o.appVersion, build: o.buildNumber }),
  };
}

/**
 * A fresh device label. Sixteen random bits as hex, not a UUID: it is a label the Mac never trusts, and a shorter one is kinder to
 * the Mac's log without being short enough to collide across the eight devices §2.2 allows.
 */
export function newDeviceId(randomBytes: (n: number) => Uint8Array): string {
  const bytes = randomBytes(4);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `phone-${hex}`;
}

function trimmed(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}
