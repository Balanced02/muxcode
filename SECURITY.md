# Security policy

MuxCode runs next to your Claude accounts, spawns the Claude Code CLI and, if you turn remote control on, listens on your local
network. Reports that help keep those parts safe are very welcome.

## Reporting a vulnerability

Report it privately through GitHub's private vulnerability reporting:

**<https://github.com/Balanced02/muxcode/security/advisories/new>**

Please don't open a public issue, pull request or discussion about a vulnerability, and don't send reports by email. The advisory
thread is where we will talk it through. If that page does not offer a report form, open an issue that says only that you have a
security report, with no details, and we will arrange a private channel.

A useful report includes:

- the commit you tested (`git rev-parse HEAD`) and your macOS version, plus the phone model and OS version for remote-control
  issues;
- the steps to reproduce, and what an attacker needs first (same Wi-Fi, a paired phone, a malicious repository or web page, local
  access);
- the impact, as you understand it;
- a proof of concept, if you have one.

Leave real secrets out. Never include OAuth tokens, API keys, Keychain contents, pairing links or keys, or your own transcripts.
Use placeholder data (`alex@example.com`, `Acme Ltd`, `/Users/alex`) and redact anything else.

MuxCode is maintained on a best-effort basis. You will get a reply in the advisory thread. Once a fix is on `main`, the advisory is
published, and you are credited unless you ask not to be.

## Supported versions

MuxCode publishes no prebuilt downloads: everyone builds it from source (README, Install). Only the latest `main` is supported, and
fixes land there. To pick one up, pull and rebuild (`git pull`, `npm install`, `npm run install:local`).

## Scope

In scope: anything in this repository that lets someone do more than the design allows, in particular:

- **The LAN remote-control listener** (`apps/desktop/src/main/remote`): reaching it from outside loopback and private or
  link-local ranges or from a web page, and getting around its connection and rate limits.
- **Pairing and the Noise transport** (`packages/protocol` and the pairing flow on the Mac and the phone): pairing without the
  typed six-digit code; impersonating the Mac or a paired device; reading, forging, replaying or reordering frames; a revoked
  device getting back in; and weaknesses in how the phone stores its key.
- **Capability and policy enforcement:** a paired phone calling a channel the policy marks `never`, using a capability it has not
  been granted or that has expired, or getting past an argument guard.
- **Credential handling:** any path by which MuxCode reads a Claude credential: a secret from a Claude Keychain item, or the
  contents of a profile's `.credentials.json` (only its presence may be checked). Keychain access must be attribute-only. This also
  covers MuxCode's own remote-control keys, which are stored with Electron `safeStorage`.
- **Child-process environment construction** (`buildChildEnv`): inherited `CLAUDE*` or `ANTHROPIC_*` variables reaching the CLI,
  a session running under a different config directory from the account shown, or environment injection.
- **File, terminal and git services:** reading or writing outside the project folder, following symlinks out of it, command or
  argument injection (in clone URLs, branch names or paths, for example), and terminal output reaching a device without the
  terminal capability.
- **The agent browser:** getting past the per-site approval, `upload_file` reading files outside the session's folder, one session
  acting on another session's tabs, and leaks of the data in the Chrome profiles MuxCode creates.
- **The Electron boundary:** getting script to run in the renderer, for example through transcript content, links or images, or
  bypassing the IPC sender checks, the sandbox or the content security policy.
- **Profile safety:** MuxCode logging out of, deleting or writing into a profile it did not create.

Out of scope:

- **The Claude Code CLI itself and Anthropic's services.** Report those to Anthropic through its
  [responsible disclosure policy](https://www.anthropic.com/responsible-disclosure-policy).
- **Bugs in upstream dependencies** (Electron, Chromium, node-pty, Playwright, Expo, React Native, `@noble/*`), unless the way
  MuxCode uses them is the cause. Report those upstream.
- **Limits the design accepts and documents** in [`docs/REMOTE.md`](docs/REMOTE.md) §1 (trust model) and §9 (honest limits): for
  example, someone on your network seeing traffic timing and volume or blocking the connection, a paired phone doing what its
  capabilities allow, and the absence of post-quantum protection.
- **Attacks that need control of your Mac already**, such as code running as your user, root access, or physical access to an
  unlocked machine.
- **Model behaviour, such as prompt injection, within permissions you granted,** including Bypass mode. It is in scope when MuxCode
  shows a request differently from what then runs.
- **Modified builds.** A build of `main` as it is, signed with your own certificate or ad hoc, is in scope. A build you have
  changed yourself is not. Your own build is not notarized, by design: it never leaves your Mac.

If you are unsure whether something is in scope, report it anyway.
