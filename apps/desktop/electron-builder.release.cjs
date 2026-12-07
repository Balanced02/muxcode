// The release build's electron-builder config: electron-builder.yml plus what a DMG for download needs (docs/RELEASING.md).
// `npm run dist:release` uses it, with MUXCODE_RELEASE=1 so build/sign.cjs signs for distribution and notarizes.
//
//   - No Claude Code binary. The SDK's platform package is © Anthropic PBC, all rights reserved, and may not be redistributed, so it
//     is left out of app.asar and app.asar.unpacked; build/release.cjs checks it is gone. MuxCode then uses the owner's own install
//     (src/main/claude/binary.ts falls back to ~/.local/bin, /opt/homebrew/bin or /usr/local/bin, or the path set in Settings).
//   - The licences that must travel with a copy: MuxCode's MIT licence, and Geist Sans and Geist Mono's SIL Open Font License.
//   - build/release-artifacts.cjs signs, notarizes and staples the DMG, and writes SHA256SUMS.txt beside it.

const { readFileSync } = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const CLAUDE_BINARY_PACKAGE = '@anthropic-ai/claude-agent-sdk-darwin-arm64';
// The SDK itself is used for types only (electron-builder.yml already drops its code); a release leaves out its licence and
// package.json too, so nothing of Anthropic's ships.
const AGENT_SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
const base = yaml.load(readFileSync(path.join(__dirname, 'electron-builder.yml'), 'utf8'));

module.exports = {
  ...base,
  files: [...base.files, `!**/node_modules/${CLAUDE_BINARY_PACKAGE}/**`, `!**/node_modules/${AGENT_SDK_PACKAGE}/**`],
  asarUnpack: base.asarUnpack.filter((pattern) => !pattern.includes(CLAUDE_BINARY_PACKAGE)),
  extraResources: [
    ...(base.extraResources ?? []),
    { from: '../../LICENSE', to: 'licenses/MuxCode-LICENSE.txt' },
    { from: '../../node_modules/@fontsource-variable/geist/LICENSE', to: 'licenses/Geist-OFL.txt' },
    { from: '../../node_modules/@fontsource-variable/geist-mono/LICENSE', to: 'licenses/GeistMono-OFL.txt' },
  ],
  afterAllArtifactBuild: 'build/release-artifacts.cjs',
};
