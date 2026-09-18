# MuxCode

**Run Claude Code sessions across several Claude accounts — and continue a conversation on another account when one hits its usage limit.**

MuxCode is an open-source macOS desktop app (Electron + React + TypeScript) that works like the Claude Code desktop experience, but for **multiple Claude accounts** at once. Each account is its own Claude Code config directory; MuxCode drives the real `claude` CLI over its stream-json control protocol, so your sessions behave exactly like Claude Code — just with the ability to switch accounts and keep going.

> **Status:** early, unsigned developer build (macOS Apple Silicon). See [Requirements](#requirements) and [Building the app](#building-the-app).

---

## Why

If you use more than one Claude account (say a personal Pro account and a work Team seat), you hit two annoyances:

- Juggling `CLAUDE_CONFIG_DIR` and shell aliases to switch between them.
- Losing momentum when one account hits its five-hour or weekly usage limit.

MuxCode makes accounts first-class. When a session runs out of allowance, you continue **the same conversation** on another account — with full history, a summary, or a clean start — without leaving the app.

## What it does

- **Multiple accounts.** Each account is a Claude Code config dir (the default `~/.claude`, plus any number of `CLAUDE_CONFIG_DIR` profiles). First launch scans your Mac for existing accounts, shell aliases and git identity.
- **Sign in through Claude's own flow.** Adding an account uses Claude's OAuth (`claude auth login`) in the unmodified CLI. MuxCode **never reads, stores, or refreshes your tokens** — credentials stay in the macOS Keychain, managed by Claude Code. Keychain access is attribute-only.
- **Continue on another account** when you hit a limit, three ways:
  - **Full history** — a CLI fork that carries the whole transcript forward.
  - **Summary** — a fresh session seeded with an editable handoff summary.
  - **Clean start** — a new session in the same project.
  Crossing a personal ↔ organization boundary always asks first.
- **Model & effort per session.** Each account's model list comes from the CLI itself (nothing is hardcoded); pick the model and the reasoning effort (low → max) where the model supports it.
- **Permission modes.** All six Claude Code modes — Ask, Accept edits, Plan, Auto, Don't ask, and (opt-in) Bypass — with ⇧Tab cycling like the CLI, a plan-approval card, and clear safety cues. Bypass is off by default and asks for confirmation.
- **See background work.** A per-session **Agents** view shows sub-agents, workflows and background tasks in progress — live, with progress, a read-only transcript drawer, and Stop.
- **A familiar workspace.** Projects in a sidebar grouped like Claude Code; a chat transcript; Files, Git, Tasks, Agents and Terminal tabs; a Changes panel with commit; the ⌘K command palette; the ⌘⇧A account switcher; and Mission Control (⌘O) across every project.
- **Light and dark themes.**

## How it works

MuxCode speaks the Claude Code **stream-json control protocol** directly (it uses `@anthropic-ai/claude-agent-sdk` only for its TypeScript types and the pinned CLI binary). It builds each child process's environment from scratch, always passes an explicit `--permission-mode`, and never sends a custom system prompt — so a MuxCode session is indistinguishable from one you'd start in a terminal.

- The **renderer** talks to the main process only through a typed `window.mux` bridge.
- The **main process** owns the CLI processes, the keychain lookups (attribute-only), git, files, and the account/usage/session services.
- Contracts (domain types, the IPC API, module APIs) live in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). The UI spec is [`docs/DESIGN.md`](docs/DESIGN.md). Verified facts about the CLI's behaviour are in [`docs/technical-findings.md`](docs/technical-findings.md).

## A note on Anthropic's terms

Anthropic's policies do not allow third-party apps to offer Claude.ai login, or to route requests through a user's subscription on their behalf. They **do** allow a user to sign in to the unmodified `claude` binary with their own subscription. MuxCode stays in that lane: it launches Claude's own CLI and its own OAuth sign-in, one account per config directory, and never touches your credentials. The same applies to remote control (planned, see [`docs/REMOTE.md`](docs/REMOTE.md)): it drives your own CLI on your own Mac from your own phone on your own network, and the consumer terms describe ordinary, individual use. Using MuxCode with your accounts is your responsibility under Anthropic's terms.

## Requirements

- **macOS on Apple Silicon (arm64).**
- **Node.js** (for building from source).
- **Claude Code CLI** — the app bundles the pinned `@anthropic-ai/claude-agent-sdk` binary (CLI 2.1.273). You sign in to your accounts through it.

## Getting started (from source)

```bash
npm install       # workspace root: installs apps/desktop and packages/shared
npm run dev       # runs the desktop app
```

The repo is an npm-workspaces monorepo: `apps/desktop` is the Electron app, `packages/shared` is the pure-TypeScript domain layer it shares
with the mobile app, and `packages/protocol` is the remote-control wire contract. Root scripts (`dev`, `build`, `test`, `dist`, `check:privacy`) delegate to the right workspace.

`npm run dev` launches the app with hot reload (good for UI work). For manual testing of real flows, prefer a production-style build, since hot reload resets renderer state.

## Building the app

```bash
npm run dist
```

This produces an **unsigned** `MuxCode-<version>-arm64.dmg` under `dist/`. Because it is unsigned, macOS Gatekeeper will warn on first launch — open it from Finder with **right-click → Open**, or remove the quarantine attribute, to run it. (Signing/notarization is not set up in this repo.)

## Development

```bash
npm run typecheck       # node + web TypeScript
npm test                # vitest unit + integration (~2.2k tests)
npm run test:e2e        # Playwright journeys against a real build (fake CLI, temp HOME)
npm run check:native    # node-pty loads under Electron
npm run check:terminal  # the terminal fork/resume path
npm run check:privacy   # scans for personal data (must pass)
npm run clean           # removes build output, packaged apps and leftover test temp dirs
npm run build           # electron-vite build
```

Tests never touch real profiles — they use a fake CLI (`tests/fixtures/fake-claude.mjs`) and temporary `MUXCODE_HOME` / `MUXCODE_USER_DATA` directories. Real-account tests live in `tests/live` and run only with `MUXCODE_LIVE=1`.

## Privacy & security

- **This is a public repository. It never contains personal data** — no real names, emails, org names, or `/Users/<name>` paths. `npm run check:privacy` enforces this. Placeholders (`alex@example.com`, `Acme Ltd`, `/Users/alex`, Harbor/Tempo, `claude-work`) stand in for real values throughout.
- **The app never reads, stores, logs, or refreshes your OAuth tokens or API keys.** Keychain access is attribute-only. Sign-in always goes through Claude's own `claude auth login`.
- MuxCode only writes into, or signs out of, config directories **it created**. Your existing `~/.claude` and other profiles are left to the CLI.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — domain types, the IPC contract, module APIs.
- [`docs/DESIGN.md`](docs/DESIGN.md) — the UI spec (dark-first, Geist Sans / Geist Mono).
- [`docs/technical-findings.md`](docs/technical-findings.md) — verified facts about the Claude Code CLI.
- [`docs/REMOTE.md`](docs/REMOTE.md) — remote control from a phone over the local network: the wire protocol, the capability model, the
  threat model and the phases. Planned, not built yet.
- [`docs/BUILD-NOTES.md`](docs/BUILD-NOTES.md) — versions and build quirks.

## License

MuxCode is [MIT licensed](LICENSE). Two things in a build are not covered by it:

- **Claude Code itself.** `@anthropic-ai/claude-agent-sdk` brings the `claude` binary (© Anthropic PBC, all rights reserved), which
  `npm install` fetches for you and which a packaged build embeds. Its use is governed by
  [Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance), not by this licence, so build MuxCode yourself
  rather than passing a packaged app on.
- **Geist Sans and Geist Mono**, which arrive through npm under the [SIL Open Font License 1.1](https://openfontlicense.org/) and keep it
  wherever they are redistributed.
