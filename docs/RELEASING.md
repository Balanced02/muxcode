# Releasing MuxCode

> **Not in use.** MuxCode publishes no prebuilt DMGs for now: everyone builds it from source (README, Install), and that build
> embeds the exact Claude Code version MuxCode is tested against, which a published DMG can't. This pipeline is kept, and tested,
> so that a signed release can be made if that changes.

How a downloadable MuxCode build is made: a DMG signed with a Developer ID certificate, with the hardened runtime, notarized by
Apple and stapled, so it opens on any Mac without a Gatekeeper warning. GitHub Actions builds it from a version tag
([`.github/workflows/release.yml`](../.github/workflows/release.yml)); you can also build one on your own Mac.

## What a release build is

`npm run dist:release` is `npm run dist` with `MUXCODE_RELEASE=1` and
[`electron-builder.release.cjs`](../apps/desktop/electron-builder.release.cjs). Compared with a local build it:

| | Local (`npm run dist`) | Release (`npm run dist:release`) |
|---|---|---|
| Signing identity | Developer ID, else Apple Development, else ad hoc | Developer ID only |
| Hardened runtime | Computer helper and peercheck only | Everything ([`entitlements.mac.plist`](../apps/desktop/build/entitlements.mac.plist): `allow-jit` only) |
| Secure timestamp | No | Yes |
| Loose binaries in `Resources` (node-pty) | Sealed as resources | Signed one by one |
| Claude Code binary | Embedded | **Left out**, and the build fails if it is there; so is the Agent SDK package (types only) |
| Notarization | No | The app (stapled before the DMG is made), then the DMG |
| Extras | | `Resources/licenses/` (MIT, Geist OFL), `SHA256SUMS.txt` |

A release build leaves Claude Code out because it is Anthropic's (all rights reserved) and can't be redistributed. MuxCode then
uses the user's own install (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, or the path in Settings › Claude Code;
`apps/desktop/src/main/claude/binary.ts`). Settings › Claude Code offers no Bundled source in such a build, and with no install at all
it, and every session start, says to install Claude Code (`?mock=release` shows the screen). That install's version is whatever the
user has, not the pinned one MuxCode was verified against (docs/BUILD-NOTES.md §1).

The signing logic is in [`build/sign.cjs`](../apps/desktop/build/sign.cjs) (afterPack),
[`build/release.cjs`](../apps/desktop/build/release.cjs) and [`build/release-artifacts.cjs`](../apps/desktop/build/release-artifacts.cjs)
(afterAllArtifactBuild). Nothing in the build log names the certificate's owner or team.

## Whose name a release carries

A signature names its certificate. Anyone with the DMG can read the holder's name and team ID (`codesign -dvv`, or Finder's
Get Info), and Apple's notarization ties the build to that developer account. With an individual Apple Developer membership the name
is the member's legal name; with an organisation membership it is the organisation's legal name (enrolling one needs a legal entity
and a D-U-N-S number). Decide which name should be public **before** you create the certificate.

This holds for every signed build, not only tagged releases: a dry-run DMG (signed with Developer ID in CI, or with your Apple
Development identity locally) names you too, so don't share one you wouldn't publish. The build log never prints the name.

## One-time setup

These steps are the maintainer's: each one is a sign-in to an Apple or GitHub account.

1. **Join the Apple Developer Program** (paid, yearly) with the account that will publish MuxCode, as an individual or an
   organisation (see above). A free account can't make a Developer ID certificate.
2. **Create a Developer ID Application certificate**: Xcode › Settings › Accounts › Manage Certificates › + › Developer ID
   Application. Only the team's Account Holder can create one.
3. **Export it for CI**: in Keychain Access, find "Developer ID Application: …" under My Certificates, export the certificate with its
   private key as a `.p12`, and set a strong password.
4. **Create an App Store Connect API key for notarization**: App Store Connect › Users and Access › Integrations › App Store Connect
   API › Team Keys › +, with the Developer role. Download the `.p8` (you can only download it once), and note the Key ID and the
   Issuer ID shown above the list.
5. **Add the secrets on GitHub**: Settings › Environments › New environment, name it `release`, add yourself as a required reviewer,
   then add these environment secrets:

   | Secret | Value |
   |---|---|
   | `MACOS_CERTIFICATE_P12_BASE64` | `base64 -i DeveloperID.p12 \| pbcopy` |
   | `MACOS_CERTIFICATE_PASSWORD` | the `.p12` password |
   | `APPLE_API_KEY_P8_BASE64` | `base64 -i AuthKey_XXXXXXXXXX.p8 \| pbcopy` |
   | `APPLE_API_KEY_ID` | the key's ID |
   | `APPLE_API_ISSUER` | the issuer ID |

   Then delete the exported `.p12` and the `.p8` from your disk, or keep them in a password manager. Never commit them:
   `.gitignore` already excludes `*.p12`, `*.p8` and `*.pem`.

## Cutting a release

1. Bump `version` in `apps/desktop/package.json` (the computer helper takes the same version) and in the root `package.json`, and
   merge that to `main`.
2. Tag the merge commit and push the tag:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The **Release** workflow checks the tag matches the version, builds, signs, notarizes (a few minutes of waiting on Apple), verifies
   the DMG, and creates a **draft** release with `MuxCode-<version>-arm64.dmg` and `SHA256SUMS.txt`.
4. Open the draft on GitHub, edit the notes, and publish it.

To try the pipeline without notarizing, run the workflow by hand (Actions › Release › Run workflow) with **dry run** ticked. It
signs, verifies, and uploads the DMG as a workflow artifact for seven days.

## Building a release on your own Mac

With the Developer ID certificate in your login keychain, store the notary credentials once (this prompts for them and keeps them
in your keychain):

```bash
xcrun notarytool store-credentials muxcode --key ~/Downloads/AuthKey_XXXXXXXXXX.p8 --key-id XXXXXXXXXX --issuer <issuer-id>
```

Then build:

```bash
MUXCODE_NOTARY_PROFILE=muxcode npm run dist:release
```

Without a Developer ID certificate you can still run the whole path as a dry run. It signs with your Apple Development identity and
skips notarization, so the result only opens on your own Mac:

```bash
MUXCODE_RELEASE_DRY_RUN=1 npm run dist:release
```

## Checking a download

```bash
shasum -a 256 -c SHA256SUMS.txt
spctl --assess --type open --context context:primary-signature -v MuxCode-0.2.0-arm64.dmg
xcrun stapler validate MuxCode-0.2.0-arm64.dmg
```

After installing, `spctl --assess --type execute -v /Applications/MuxCode.app` should say `source=Notarized Developer ID`.

## Not covered yet

- **Updates.** MuxCode has no update check (README, Privacy), so people would download each release by hand.
- **Intel Macs.** Releases are arm64 only (CONTRIBUTIONS.md, Distribution and platforms).
- **The phone app.** It isn't in an app store; people build it themselves (docs/GUIDE.md, The phone app).
- **A full third-party notices file.** The release carries MuxCode's licence and Geist's OFL; Electron ships Chromium's notices in
  the app. A generated list of every bundled npm package's licence is still wanted (CONTRIBUTIONS.md).
