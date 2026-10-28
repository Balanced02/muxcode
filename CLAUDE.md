# MuxCode

MuxCode is an open-source macOS Electron + React + TypeScript app that runs Claude Code and Grok Build sessions across several accounts: one config dir per Claude account, one Grok home (`GROK_HOME`) per Grok account. When one account hits a usage limit, you can continue the same conversation on another account (with its full history between Claude accounts; any move that involves a Grok account takes a summary or a clean start).

- `docs/ARCHITECTURE.md` holds the contracts: the module APIs, the IPC API, the domain types and the UI spec. Follow them exactly. If a contract has to change, update the doc in the same change.
- `docs/DESIGN.md` is the UI spec: it is the source of truth for the UI, uses Geist Sans and Geist Mono, and is dark-first. It was drawn from a pencil.dev design file (`designs/designs.pen`, Variant A) that is not in the repo; where a local copy exists it may only be read through the pencil MCP tools, never edited.
- `docs/technical-findings.md` holds the verified facts about CLI 2.1.312 behind every rule: keychain naming, the env recipe, resume/fork, rate-limit frames, the control protocol. Its §10 holds the same for the Grok Build CLI 1.0.62 (homes, ACP, sessions, permissions, billing). Cite its section numbers (TF x.y) in code comments where a rule is non-obvious.
- `docs/REMOTE.md` is the contract for remote control from a phone: the wire protocol, the policy table and the four capabilities, pairing, the LAN-only WebSocket transport (no relay, no push), and the threat model. Phases 0–5 are built (the desktop listener, pairing, and the phone's read and write paths), except the phone's offline cache and local notifications; the later phases are open. The wire envelope is `ARCHITECTURE.md` §4c and `RemoteService` is §5.20.

## Hard rules
- This is a public repo. Never commit personal data: real names, emails, org names, UUIDs, `/Users/<real name>` paths, or real project names. Use placeholders (`alex@example.com`, `Acme Ltd`, `/Users/alex`, Harbor/Tempo). `npm run check:privacy` must pass.
- Never read, copy, log or refresh OAuth tokens or API keys. Keychain access is attribute-only: no `security … -w` or `-g`, and no `dump-keychain -d`. A Grok home's `auth.json` (and `mcp_credentials.json`, `logs/unified.jsonl`) is only ever stat'ed, never opened.
- The default account is `configDir: null`, meaning `CLAUDE_CONFIG_DIR` is unset; for a Grok account it means `GROK_HOME` is unset (`~/.grok`). Pass other accounts' config dirs and Grok homes byte for byte. Never pass `~`, a trailing slash, `""`, `$HOME/.claude` or `$HOME/.grok` (`assertValidConfigDir`, `assertValidGrokHome`).
- Build every child process env with `buildChildEnv()`. Never inherit `CLAUDE*`, `ANTHROPIC_*`, `GROK_*`, `XAI_*` or `GROVE_*` variables (nor `CODEX_HOME`), in any child. (The owner's telemetry opt-outs hold for grok: `DISABLE_TELEMETRY` / `DISABLE_ERROR_REPORTING` are kept, and a `GROK_TELEMETRY_*` switch the shell turns off is set back as MuxCode's own `false`, TF 10.2.)
- Talk to the CLI over the stream-json control protocol (`ClaudeProcess`). Never send `systemPrompt` in `initialize`. Always pass `--permission-mode`. Use `@anthropic-ai/claude-agent-sdk` for types and the pinned binary only.
- Talk to grok only over ACP, through `GrokDriver` (`AcpProcess`), as `grok agent --no-leader stdio`: never its TUI, `-p`, `-r` or `--leader`. Never send a system prompt override (`_meta.systemPromptOverride`, `rules`, `agentProfile`, `pluginDirs`); always send explicit `yoloMode` and `autoMode`. Never start or resume a Grok session in a signed-out home (TF 10.3).
- Never write into, log out of, or delete a profile or Grok home the app did not create. `grok login --device-auth` runs only from the visible sign-in dialog; `grok logout` only in an app-created home.
- One live writer per session id (Claude or Grok), across chat and terminal. Grok sessions get no Grok TUI, no Claude TUI and no copyable resume command (no way to see a second grok on them); their shell terminals export the account's `GROK_HOME`, so a `grok` typed there runs on that account.
- MuxCode.app itself never holds Screen Recording or Accessibility; only MuxCode Computer Helper does, launched through LaunchServices.
- Tests must not touch real profiles. Use `MUXCODE_HOME`, `MUXCODE_USER_DATA`, `MUXCODE_CLAUDE_BIN=tests/fixtures/fake-claude.mjs` and `MUXCODE_GROK_BIN=tests/fixtures/fake-grok.mjs` (or an injected binary), plus an injected fake keychain (`MUXCODE_KEYCHAIN_FILE` for the built app in E2E). A home that is not the OS user's own never searches the PATH for grok, so a test gets one only by naming it. Real-account tests live in `tests/live` and run only with `MUXCODE_LIVE=1`. Computer control is tested against the fake helper (`MUXCODE_COMPUTER_HELPER=fake:tests/fixtures/fake-computer-helper.mjs`); nothing a test runs may raise a macOS permission prompt.

## Commands
- `npm run dev`: run the app
- `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run build`
- `npm run check:privacy`: scans for personal data (local `.personal-denylist` + generic patterns)
- `npm run test:live`: real accounts. Uses a haiku model and a scratch cwd, and cleans up its scratch session dirs. It skips `tests/live/browserHeadful.test.ts`, which puts a visible Chrome on the screen and lets dialogs take the focus: that one runs only with the owner at the Mac, on its own (`MUXCODE_LIVE=1 MUXCODE_LIVE_HEADFUL=1 npx vitest run tests/live/browserHeadful.test.ts` in `apps/desktop`; no account). It also skips `tests/live/grokLive.test.ts` (TF 10.13) and `tests/live/grokCapture.test.ts` (TF 10.12), which drive the real `grok` in the owner's default `~/.grok` and delete only the sessions they create: `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokLive.test.ts` in `apps/desktop` (re-run on every Grok CLI bump).
- `npm run build:helper`: builds MuxCode Computer Helper and `muxcode-peercheck` (release, unsigned; `predist` runs it). `MUXCODE_SKIP_HELPER=1` skips it.
- `npm run helper:dev`: builds and signs the dev helper (`app.muxcode.computer.dev`, its own TCC identity). Rebuild it after every Electron update.
- `npm run test:helper`: the Swift tests (not part of `npm test`).
- `npm run helper:probe [-- --negative]`: runs main's HelperClient against the dev helper, with no permission granted.

## Conventions
- Timestamps are epoch milliseconds everywhere in app code.
- The repo is an npm-workspaces monorepo: `apps/desktop` (the Electron app), `packages/shared` (`@muxcode/shared`), `packages/protocol` (`@muxcode/protocol`), and `apps/mobile` (the Expo phone app). Run commands from the root; they delegate to the workspaces.
- `packages/shared/src` is pure TS with no node or electron imports — the mobile app shares it. Source files reach it through the `@shared` alias.
- The renderer only talks to main through `window.mux` (`apps/desktop/src/renderer/src/lib/api.ts`). When `window.mux` is absent it falls back to `apps/desktop/src/renderer/src/mock/mockMux.ts`.
- Decode protocol frames leniently: ignore unknown frame types and fields.
