// The Android cleartext declaration (docs/REMOTE.md §5.3), asserted the only way it can be without a device.
//
// This is the one test in this suite whose failure mode is completely invisible in development: a debug build allows cleartext for
// Metro, so a missing declaration only shows up as "every connection fails instantly" on a **release** APK, on someone else's
// phone, with no error worth reading. Neither `expo prebuild` nor Gradle runs in CI, so what is checked here is the plugin's own
// transform — against a manifest parsed from the XML Expo actually generates, not a hand-shaped object — plus the resource file it
// writes. Together those are the two halves of the declaration, and the manifest merger does the rest.

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AndroidConfig, XML } from '@expo/config-plugins';
import { describe, expect, it } from 'vitest';

import withAndroidLanCleartext, {
  declareLanCleartext,
  networkSecurityConfigPath,
  NETWORK_SECURITY_CONFIG_RESOURCE,
  NETWORK_SECURITY_CONFIG_XML,
} from '../plugins/withAndroidLanCleartext';

/**
 * `android/app/src/main/AndroidManifest.xml` as `expo prebuild` writes it for this app, trimmed to the parts that matter here and
 * otherwise byte for byte. `android/` is gitignored, so this is a copy rather than a read: a test that read the generated tree
 * would pass or fail depending on whether someone had run prebuild.
 */
const GENERATED_MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.CAMERA"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:name=".MainApplication" android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:allowBackup="true" android:theme="@style/AppTheme" android:supportsRtl="true">
    <meta-data android:name="expo.modules.updates.ENABLED" android:value="false"/>
    <activity android:name=".MainActivity" android:launchMode="singleTask" android:exported="true" android:screenOrientation="portrait">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
      <intent-filter>
        <action android:name="android.intent.action.VIEW"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <category android:name="android.intent.category.BROWSABLE"/>
        <data android:scheme="muxcode"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;

async function generated(): Promise<AndroidConfig.Manifest.AndroidManifest> {
  return (await XML.parseXMLAsync(GENERATED_MANIFEST)) as unknown as AndroidConfig.Manifest.AndroidManifest;
}

describe('the release manifest', () => {
  it('has no cleartext declaration of its own, which is the bug this plugin exists for', async () => {
    const attributes = AndroidConfig.Manifest.getMainApplicationOrThrow(await generated()).$;
    expect(attributes['android:networkSecurityConfig']).toBeUndefined();
    expect(attributes['android:usesCleartextTraffic']).toBeUndefined();
  });

  it('points <application> at the network security config', async () => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(declareLanCleartext(await generated()));
    expect(application.$['android:networkSecurityConfig']).toBe('@xml/network_security_config');
    expect(NETWORK_SECURITY_CONFIG_RESOURCE).toBe('@xml/network_security_config');
  });

  it('serialises to an <application> tag a release build can be read off', async () => {
    const xml = XML.format(declareLanCleartext(await generated()));
    expect(xml).toMatch(/<application[^>]*android:networkSecurityConfig="@xml\/network_security_config"/);
  });

  it('changes nothing else: the deep link, the launcher and every other attribute survive', async () => {
    const before = XML.format(await generated());
    const after = XML.format(declareLanCleartext(await generated()));
    // The one and only difference is the new attribute.
    expect(after.replace(' android:networkSecurityConfig="@xml/network_security_config"', '')).toBe(before);
    expect(after).toContain('android:scheme="muxcode"');
  });

  it('is idempotent, so a second prebuild does not stack attributes', async () => {
    const once = XML.format(declareLanCleartext(await generated()));
    const twice = XML.format(declareLanCleartext(declareLanCleartext(await generated())));
    expect(twice).toBe(once);
  });

  it('fails loudly rather than silently if Expo stops generating a .MainApplication', async () => {
    const empty = { manifest: { $: { 'xmlns:android': 'x' }, queries: [] } } as unknown as AndroidConfig.Manifest.AndroidManifest;
    expect(() => declareLanCleartext(empty)).toThrow();
  });
});

describe('the network security config it writes', () => {
  it('permits cleartext, and says so in a form aapt will accept', async () => {
    const parsed = (await XML.parseXMLAsync(NETWORK_SECURITY_CONFIG_XML)) as {
      'network-security-config': { 'base-config': { $: { cleartextTrafficPermitted: string } }[] };
    };
    const base = parsed['network-security-config']['base-config'][0];
    expect(base.$.cleartextTrafficPermitted).toBe('true');
  });

  it('keeps TLS trust where the platform default has it', () => {
    // Naming a <base-config> replaces the default one, so the system anchors have to be restated or TLS elsewhere changes shape.
    expect(NETWORK_SECURITY_CONFIG_XML).toContain('<certificates src="system" />');
    // The blanket scope is deliberate and documented (§5.3); if it is ever narrowed, this comment is the thing to read first.
    expect(NETWORK_SECURITY_CONFIG_XML).not.toContain('<domain-config');
  });

  it('lands at the path the manifest attribute names', () => {
    expect(networkSecurityConfigPath('/tmp/android')).toBe('/tmp/android/app/src/main/res/xml/network_security_config.xml');
  });
});

describe('the plugin, driven the way prebuild drives it', () => {
  it('registers both mods and each one does its half', async () => {
    const config = withAndroidLanCleartext({ name: 'MuxCode', slug: 'muxcode-remote' } as never) as {
      mods?: { android?: { manifest?: (c: unknown) => Promise<{ modResults: AndroidConfig.Manifest.AndroidManifest }>; dangerous?: (c: unknown) => Promise<unknown> } };
    };
    const manifestMod = config.mods?.android?.manifest;
    const dangerousMod = config.mods?.android?.dangerous;
    expect(typeof manifestMod).toBe('function');
    expect(typeof dangerousMod).toBe('function');

    const applied = await manifestMod!({ modRequest: {}, modResults: await generated() });
    expect(AndroidConfig.Manifest.getMainApplicationOrThrow(applied.modResults).$['android:networkSecurityConfig']).toBe(
      NETWORK_SECURITY_CONFIG_RESOURCE,
    );

    // A scratch directory, never a real project: the mod only needs somewhere to put a file (CLAUDE.md's rule about profiles).
    const platformProjectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'muxcode-prebuild-'));
    try {
      await dangerousMod!({ modRequest: { platformProjectRoot }, modResults: {} });
      const written = await fs.readFile(networkSecurityConfigPath(platformProjectRoot), 'utf8');
      expect(written).toBe(NETWORK_SECURITY_CONFIG_XML);
    } finally {
      await fs.rm(platformProjectRoot, { recursive: true, force: true });
    }
  });
});
