# MuxCode

**Run Claude Code across several accounts, and when one hits its usage limit, continue the same conversation on another.**

MuxCode is an open-source macOS app for people with more than one Claude account, say a personal Pro plan and a work Team seat. It
drives the real `claude` CLI, one config directory per account, and builds a desktop workspace around it. Grok Build, OpenAI Codex
and GitHub Copilot CLI sessions run in the same workspace.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-session-limit-dark.png">
  <img src="docs/images/desktop-session-limit-light.png" alt="A MuxCode session with a banner: claude-work isn't available for new requests. You can wait, or continue this session with another connected account.">
</picture>

> **Status: early.** macOS on Apple Silicon only. MuxCode is an independent project, not affiliated with or endorsed by Anthropic,
> xAI, OpenAI or GitHub. "Claude" and "Claude Code" are trademarks of Anthropic PBC; other product names belong to their owners.

## Features

- **Several accounts in one app.** MuxCode finds the Claude Code profiles you already use. New accounts sign in through Claude's own
  `claude auth login`.
- **Continue on another account.** When an account reaches its 5-hour or weekly limit, move the conversation to another one with
  its full history, an editable summary, or a clean start. You decide; nothing fails over on its own.
- **Usage at a glance.** 5-hour, weekly and per-model usage for every account, without spending a model request.
- **Mission Control.** One keyboard-driven inbox for every approval, question, limit and error across your projects.
- **A full workspace.** Chat, files, git, tasks, a terminal, a live view of sub-agents and workflows, and a browser for agents.
- **Phone companion.** Watch sessions, answer approvals and send prompts from your phone over your own Wi-Fi, or over your own
  Tailscale network if you switch that on. No relay, no cloud.
- **Other CLIs alongside.** Grok Build, OpenAI Codex and GitHub Copilot CLI accounts, each in its own home directory.
- **Your credentials stay with the CLI.** MuxCode never reads, stores or refreshes OAuth tokens or API keys.

<p align="center">
  <img src="docs/images/desktop-handoff.png" alt="Continue this session with claude-client: full history, summary or start clean, with the MCP servers and plan that change with the account." width="100%">
</p>

The [user guide](docs/GUIDE.md) walks through every feature with screenshots.

## Install

There are no downloads: you build MuxCode on your own Mac, which is one command once the tools are in place. Your build includes the
exact Claude Code version MuxCode is tested against.

You need:

- macOS on Apple Silicon
- Node.js 22.22.2+, 24.15+ or 26+, with npm 11
- The Xcode Command Line Tools (`xcode-select --install`)

```bash
git clone https://github.com/Balanced02/muxcode.git
cd muxcode
npm install             # over 1 GB: Electron, the pinned Claude Code binary and the Expo toolchain
npm run install:local   # builds MuxCode, installs it in /Applications and opens it
```

Computer control (agents using other apps on your Mac) needs your build signed with a certificate. It's free with any Apple ID, but
only the Xcode app can make it: in Xcode, **Settings › Accounts**, add your Apple ID, then **Manage Certificates › + › Apple
Development**. Without one, `npm run install:local -- --allow-adhoc` installs MuxCode with computer control off.

To update, run `git pull`, `npm install` and `npm run install:local` again. MuxCode doesn't check for updates.

Your build embeds Claude Code, which is Anthropic's (all rights reserved), so keep it to yourself: don't share the app or the DMG.
For hot reload while you work on MuxCode itself, run `npm run dev`.

On first launch MuxCode lists the Claude Code profiles it found on your Mac and imports only the ones you pick. Use **Add account**
to sign in another.

## How it works

- **The CLI does the work.** Each session is an unmodified `claude` process, driven over its stream-json control protocol. MuxCode
  never sends a custom system prompt, so your CLAUDE.md, settings, hooks, skills and MCP servers load as they would in a terminal.
- **One profile per account.** Every account is its own `CLAUDE_CONFIG_DIR`, and the default account leaves it unset, exactly like a
  plain `claude`. Moving a conversation with full history forks the transcript into the other profile; the original stays.
- **Grok, Codex and Copilot the same way:** their own unmodified CLIs (`grok agent` over ACP, `codex app-server`, `copilot --acp`),
  one home directory per account.
- **A narrow bridge.** The Electron main process owns processes, accounts, git, files and terminals. The sandboxed renderer reaches
  it only through a typed `window.mux` API.

More in the [user guide](docs/GUIDE.md#how-it-works) and [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Privacy and security

- Sign-in always runs the provider's own CLI. Keychain access is attribute-only: MuxCode checks that an item exists and never asks
  for its secret.
- No telemetry and no update check. Network traffic comes from the CLIs, git, Chrome and, if you turn it on, the LAN listener.
- Remote control is off by default, reachable only from your local network (and your tailnet, if you turn on **Reach over
  Tailscale**), paired with a code typed at the Mac, and encrypted with Noise. Risky capabilities
  (terminals, files, Bypass mode) are granted per device and expire after eight hours. See [REMOTE.md](docs/REMOTE.md).
- MuxCode only signs out of or deletes profiles it created itself.

Details are in the [user guide](docs/GUIDE.md#privacy-and-security). Report vulnerabilities privately, as [SECURITY.md](SECURITY.md)
describes.

## Anthropic's terms

MuxCode launches the unmodified `claude` binary and leaves sign-in to Claude Code. Anthropic permits end users to sign in to Claude
Code with their own subscription, but it has not endorsed tools like this one, and its terms say advertised Pro and Max limits
assume ordinary, individual use. Continuing a conversation on a second account is MuxCode's main feature and sits closest to that
wording. Using MuxCode with your accounts is your decision and your responsibility. The
[full note](docs/GUIDE.md#a-note-on-anthropics-terms) quotes the sources. It is not legal advice.

## Phone app

The companion app in `apps/mobile` (Expo, React Native) runs on iPhone, iPad and Android. It isn't in an app store yet, so you build
it yourself; [the guide](docs/GUIDE.md#the-phone-app) covers building and pairing.

<p align="center">
  <img src="docs/images/phone-sessions.png" alt="Phone, Sessions: an Awaiting you block above the project groups." width="23%">
  <img src="docs/images/phone-approvals.png" alt="Phone, Approvals: a Bash request with Deny and Hold to run it, and a question card." width="23%">
  <img src="docs/images/phone-handoff.png" alt="Phone, Continue with work: full history, summary or start clean." width="23%">
</p>

## Development

Run everything from the repository root.

```bash
npm run typecheck      # every workspace
npm test               # vitest: desktop, mobile and protocol
npm run test:e2e       # Playwright journeys against the built app, with a fake CLI
npm run dev:web        # the UI alone in a browser, on a mock backend
npm run check:privacy  # scans the tree and git history for personal data
```

Tests never touch real Claude profiles: they run against a fake CLI with temporary home directories and a fake keychain. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before your first change.

### Project layout

```text
apps/desktop        the Electron app (main process, preload bridge, React renderer, tests)
apps/mobile         the Expo / React Native phone app
packages/shared     domain types and pure logic shared by desktop and phone
packages/protocol   the remote-control wire contract and Noise handshakes
docs                the user guide, contracts, UI spec and verified CLI behaviour
```

### Documentation

| Doc | What's in it |
|---|---|
| [GUIDE.md](docs/GUIDE.md) | Every feature in detail, privacy, the phone app |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Contracts: domain types, the IPC API, module APIs |
| [DESIGN.md](docs/DESIGN.md) | The UI spec |
| [technical-findings.md](docs/technical-findings.md) | Verified facts about each CLI, cited in code as TF x.y |
| [REMOTE.md](docs/REMOTE.md) | Remote control: protocol, pairing, threat model |
| [BUILD-NOTES.md](docs/BUILD-NOTES.md) | Pinned versions and build quirks |
| [RELEASING.md](docs/RELEASING.md) | Signed, notarized DMG builds (not published for now) |

## Contributing

Code, design, docs and testing help are all welcome, and most of it needs no Claude account. [CONTRIBUTIONS.md](CONTRIBUTIONS.md)
lists what's wanted, with good first issues; [CONTRIBUTING.md](CONTRIBUTING.md) is the how-to. For anything bigger than a small
fix, open an issue with a short design note first.

## License

[MIT](LICENSE). Two things in a build are not covered by it:

- **Claude Code** (© Anthropic PBC, all rights reserved). `npm install` fetches it from npm and your build embeds it; its use is
  governed by [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). Don't redistribute your build.
- **Geist Sans and Geist Mono**, under the [SIL Open Font License 1.1](https://openfontlicense.org/).
