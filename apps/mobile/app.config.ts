import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ExpoConfig } from 'expo/config';

// TypeScript rather than app.json so the Info.plist keys can carry the reason they exist. Every one of them below is load-bearing
// for docs/REMOTE.md §5.3, and a future reader deleting one would only find out on a device.
//
// ios/ and android/ are NOT committed (see .gitignore): `expo prebuild --clean` regenerates them from this file. The repo is
// public, and prebuild output carries the Apple Team ID, the bundle identifier's provisioning and a pile of machine-shaped paths
// in the .xcodeproj — none of which belongs in a public tree, and all of which is derivable from here. The cost is that a native
// edit has to become a config plugin instead of a checked-in patch, which is the right pressure anyway.

/** Shown by iOS in the Local Network prompt, and by the app when a connection fails and a denial is one of the explanations. */
const LOCAL_NETWORK_REASON = 'MuxCode connects to your Mac on this Wi-Fi network. Nothing leaves your network.';
const CAMERA_REASON = 'MuxCode uses the camera once, to scan the pairing code your Mac shows.';
const FACE_ID_REASON = 'MuxCode unlocks the key that identifies this phone to your Mac.';

/**
 * The EAS project this app builds under (eas.json; docs/REMOTE.md §7, "Building through EAS"). Never written in this file: it is a
 * UUID that belongs to the owner's Expo account, and this tree is public (CLAUDE.md; `npm run check:privacy` rejects one). The first
 * of three wins:
 *   1. `EAS_BUILD_PROJECT_ID`, which EAS sets on its own builders, where this file is evaluated a second time for the native build;
 *   2. `MUXCODE_EAS_PROJECT_ID`, for a shell or a CI job that exports it;
 *   3. `eas.local.json` beside this file, `{ "projectId": "…" }` — gitignored, so never committed and never uploaded with a build —
 *      which is where the id `eas init` prints goes on the owner's Mac.
 * With none of them there is no `extra.eas` at all, which is what every command that is not EAS's (prebuild, start, the APK) wants.
 */
export function easProjectId(env: Readonly<Record<string, string | undefined>>, readLocal: () => string | undefined): string | undefined {
  for (const candidate of [env.EAS_BUILD_PROJECT_ID, env.MUXCODE_EAS_PROJECT_ID, readLocal()]) {
    const id = candidate?.trim();
    if (id) return id;
  }
  return undefined;
}

/** `eas.local.json`'s `projectId`, or undefined when the file is absent or says nothing usable. */
function readLocalEasProjectId(): string | undefined {
  // `__dirname` where Expo's config loader and the EAS CLI evaluate this file (CommonJS); the working directory as a fallback,
  // which is this app's folder whenever either is run as the docs say.
  const here = typeof __dirname === 'string' ? __dirname : process.cwd();
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(here, 'eas.local.json'), 'utf8'));
    const id = (parsed as { projectId?: unknown } | null)?.projectId;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

const EAS_PROJECT_ID = easProjectId(process.env, readLocalEasProjectId);

const config: ExpoConfig = {
  name: 'MuxCode',
  slug: 'muxcode-remote',
  version: '0.1.0',
  // The pairing invite is a `muxcode://pair?v=1&h=…` URL (docs/REMOTE.md §4.1), so the scheme is also the app's deep link.
  scheme: 'muxcode',
  // The iPhone's orientation, and only the iPhone's: a phone is held one way, and the screens were drawn for it. An iPad gets all
  // four from Expo's own plugin as soon as `supportsTablet` is on (`UISupportedInterfaceOrientations~ipad`, which is what iPad
  // multitasking requires), and the layout follows the window rather than the orientation (src/layout).
  orientation: 'portrait',
  // Dark-first (docs/DESIGN.md §2), but light is a first-class theme: 'automatic' lets iOS report the system scheme and the
  // ThemeProvider follows it, falling back to dark when there is no preference.
  userInterfaceStyle: 'automatic',
  backgroundColor: '#16181C',
  // The mark is a spliced cord: three strands — one per account colour — plaited into one and cut square at both ends, which is
  // what a multiplexer does to a conversation. Source of truth is assets/icon.svg; both PNGs are exported from it (the opaque
  // one for iOS, the transparent one for Android's adaptive foreground). The strands are re-valued from the DESIGN §2 palette
  // into a light/mid/dark ladder on purpose: at 48 px the hues are unreadable and only lightness keeps three strands apart.
  icon: './assets/icon.png',
  // No `newArchEnabled`: SDK 57 has no old architecture to opt out of, and the key is gone from the config type.
  ios: {
    bundleIdentifier: 'com.muxcode.remote',
    // A first-class iPad app, not a phone app scaled up (DESIGN §6.17 "On a tablet"): a rail instead of the tab bar, the session
    // beside its list, centred sheets, a readable measure. It is still the same deliberate subset of the Mac (docs/REMOTE.md §7) —
    // the tablet changes the layout, never what a paired device may do.
    supportsTablet: true,
    // Off, explicitly: an iPad app that demands the whole screen cannot sit in Split View, Slide Over or a Stage Manager window,
    // and the layout is built to be any of those (a window under 700 pt wide is the phone's layout, src/layout/windowClass.ts).
    requireFullScreen: false,
    // Export compliance, ITSAppUsesNonExemptEncryption = false: the owner's answer to EAS's "only standard/exempt encryption?"
    // (2026-11-13). The app's cryptography is all published standards and none of it proprietary: the link to the Mac is
    // Noise_XXpsk0_25519_ChaChaPoly_SHA256 (X25519, ChaCha20-Poly1305, SHA-256, HKDF; packages/protocol) and the key lives in the
    // iOS Keychain. It is declared here rather than answered at each build because EAS writes the answer into the app config
    // otherwise, and it cannot write into this dynamic one: its bundled config loader cannot load this project's TypeScript
    // plugins, and that write is what stopped the first build. Check it against App Store Connect's own export questions before a
    // TestFlight or App Store release; an ad hoc build never asks.
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      // iOS asks the owner before any connection to a LAN address or any Bonjour browse; without this string the prompt cannot be
      // shown and the connection simply fails (§5.3). A denial is indistinguishable from an unreachable Mac, so the app has to name
      // it as one of the possibilities rather than spin.
      NSLocalNetworkUsageDescription: LOCAL_NETWORK_REASON,
      // The Bonjour service types this app may browse (§2.2, §5.3). iOS refuses a browse for a type that is not listed, and the app
      // sees that only as a scan that found nothing, so each entry is load-bearing:
      //  - `_muxcode._tcp` is what the Mac announces and this phone browses, to find the Mac again when its address has moved: a new
      //    DHCP lease, another network, a Mac that fell back to an ephemeral port. It is a lookup, never a trust anchor - the
      //    handshake against the key pinned at pairing still decides who is at the address (§1.1).
      //  - `_bonjour._tcp` and `_lnp._tcp` are what @dawidzawada/bonjour-zeroconf's own Local Network permission check browses and
      //    publishes (ios/LocalNetworkAuthorization.swift). They come FIRST and are not optional: with them missing the check reports
      //    "denied" without ever showing the prompt, and no scan runs at all - which looks exactly like a Mac that is not on the
      //    network. The library's README says the same: the first two are needed for permissions, ours goes after them.
      // No trailing dot on any of them; that is how Info.plist spells a service type.
      NSBonjourServices: ['_bonjour._tcp', '_lnp._tcp', '_muxcode._tcp'],
      NSAppTransportSecurity: {
        // The link is plain ws:// with Noise above it, on purpose (§5.2). NSAllowsLocalNetworking permits cleartext to private
        // addresses and .local names only — it is the narrow key for exactly this case, and NOT NSAllowsArbitraryLoads.
        NSAllowsLocalNetworking: true,
      },
    },
  },
  android: {
    package: 'com.muxcode.remote',
    // iOS-first; Android is built because Expo builds it, and the glass surfaces fall back to solid colour there (src/theme).
    // foregroundImage is transparent outside the art, and its subject sits inside the centred 66 % circle: Android crops every
    // adaptive icon to its own mask and anything outside that is simply gone.
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#16181C' },
    // The cleartext declaration that matches NSAllowsLocalNetworking above is NOT here: `usesCleartextTraffic` is not a key of
    // ExpoConfig, so it is the local plugin below (§5.3).
    //
    // Nothing here for discovery, and that is deliberate rather than forgotten. Android browses with NsdManager, which needs no
    // permission and no multicast lock (the system's mDNS daemon does the listening, not this process), and
    // @dawidzawada/bonjour-zeroconf's own AndroidManifest declares nothing. `INTERNET` is already in the generated manifest for the
    // socket itself, and expo-network's manifest adds the ACCESS_NETWORK_STATE and ACCESS_WIFI_STATE that the network-change
    // listener needs. If targetSdk is ever raised past 36, check whether the platform has put a local-network permission in front of
    // NSD by then.
  },
  plugins: [
    'expo-router',
    // Android's answer to the ATS block above. Without it a **release** APK cannot open the ws:// socket at all — the platform
    // kills the connect inside the process, so it fails instantly on every network, while a debug build keeps working because
    // Expo's debug manifest allows cleartext for Metro. The plugin file carries the full reasoning and the scope it can and
    // cannot express (docs/REMOTE.md §5.3).
    './plugins/withAndroidLanCleartext',
    // iOS 27 will not launch an app built with its SDK unless the app adopts the UIScene life cycle, and Expo's template does not
    // yet: this wires Expo's own scene delegate in (Info.plist and AppDelegate.swift). The plugin file carries the detail.
    './plugins/withSceneLifecycle',
    // These three own their own usage strings: their config plugins write the Info.plist key themselves and run after the
    // `infoPlist` block above, so the value has to be given here or the plugin's generic default would overwrite it.
    ['expo-camera', { cameraPermission: CAMERA_REASON, recordAudioAndroid: false }],
    ['expo-local-authentication', { faceIDPermission: FACE_ID_REASON }],
    ['expo-secure-store', { faceIDPermission: FACE_ID_REASON, configureAndroidBackup: false }],
    // The splash is a dark plate that matches `bg` and nothing else: artwork the font load would hide within a frame or two is not
    // worth drawing. The image is a 96-byte transparent PNG rather than nothing, because the plugin's generated Android theme
    // references `drawable/splashscreen_logo` whether or not the config asked for a logo, and the build fails without it.
    ['expo-splash-screen', {
      backgroundColor: '#16181C', image: './assets/splash-icon.png', imageWidth: 64,
      dark: { backgroundColor: '#16181C', image: './assets/splash-icon.png' },
    }],
  ],
  experiments: {
    // Off deliberately: typed routes are generated into .expo/types by `expo start`, and `npm run typecheck` must pass on a
    // clean checkout where nobody has started the bundler.
    typedRoutes: false,
  },
  // Only for EAS (see `easProjectId` above). No `owner`: EAS takes the signed-in account, and an account name is the owner's.
  ...(EAS_PROJECT_ID ? { extra: { eas: { projectId: EAS_PROJECT_ID } } } : {}),
};

export default config;
