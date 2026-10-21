# MuxCode

MuxCode is an open-source macOS Electron + React + TypeScript app that runs Claude Code sessions across several Claude accounts, one config dir per account. When one account hits a usage limit, you can continue the same conversation on another account.

- `docs/ARCHITECTURE.md` holds the contracts: the module APIs, the IPC API, the domain types and the UI spec. Follow them exactly. If a contract has to change, update the doc in the same change.
- `docs/DESIGN.md` is the UI spec: it is the source of truth for the UI, uses Geist Sans and Geist Mono, and is dark-first. It was drawn from a pencil.dev design file (`designs/designs.pen`, Variant A) that is not in the repo; where a local copy exists it may only be read through the pencil MCP tools, never edited.
- `docs/technical-findings.md` holds the verified facts about CLI 2.1.292 behind every rule: keychain naming, the env recipe, resume/fork, rate-limit frames, the control protocol. Its §10 holds the same for the Grok Build CLI 1.0.62 (homes, ACP, sessions, permissions, billing). Cite its section numbers (TF x.y) in code comments where a rule is non-obvious.
- `docs/REMOTE.md` is the contract for remote control from a phone: the wire protocol, the policy table and the four capabilities, pairing, the LAN-only WebSocket transport (no relay, no push), and the threat model. Phases 0–5 are built (the desktop listener, pairing, and the phone's read and write paths), except the phone's offline cache and local notifications; the later phases are open. The wire envelope is `ARCHITECTURE.md` §4c and `RemoteService` is §5.20.

## Hard rules
- This is a public repo. Never commit personal data: real names, emails, org names, UUIDs, `/Users/<real name>` paths, or real project names. Use placeholders (`alex@example.com`, `Acme Ltd`, `/Users/alex`, Harbor/Tempo). `npm run check:privacy` must pass.
- Never read, copy, log or refresh OAuth tokens or API keys. Keychain access is attribute-only: no `security … -w` or `-g`, and no `dump-keychain -d`.
- The default account is `configDir: null`, meaning `CLAUDE_CONFIG_DIR` is unset. Pass other accounts' config dirs byte for byte. Never pass `~`, a trailing slash, `""`, or `$HOME/.claude`.
- Build every child process env with `buildChildEnv()`. Never inherit `CLAUDE*` or `ANTHROPIC_*` variables.
- Talk to the CLI over the stream-json control protocol (`ClaudeProcess`). Never send `systemPrompt` in `initialize`. Always pass `--permission-mode`. Use `@anthropic-ai/claude-agent-sdk` for types and the pinned binary only.
- Never write into, log out of, or delete a profile the app did not create.
- One live writer per Claude session id, across chat and terminal.
- MuxCode.app itself never holds Screen Recording or Accessibility; only MuxCode Computer Helper does, launched through LaunchServices.
- Tests must not touch real profiles. Use `MUXCODE_HOME`, `MUXCODE_USER_DATA` and `MUXCODE_CLAUDE_BIN=tests/fixtures/fake-claude.mjs`, plus an injected fake keychain (`MUXCODE_KEYCHAIN_FILE` for the built app in E2E). Real-account tests live in `tests/live` and run only with `MUXCODE_LIVE=1`. Computer control is tested against the fake helper (`MUXCODE_COMPUTER_HELPER=fake:tests/fixtures/fake-computer-helper.mjs`); nothing a test runs may raise a macOS permission prompt.

## Commands
- `npm run dev`: run the app
- `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run build`
- `npm run check:privacy`: scans for personal data (local `.personal-denylist` + generic patterns)
- `npm run test:live`: real accounts. Uses a haiku model and a scratch cwd, and cleans up its scratch session dirs. It skips `tests/live/browserHeadful.test.ts`, which puts a visible Chrome on the screen and lets dialogs take the focus: that one runs only with the owner at the Mac, on its own (`MUXCODE_LIVE=1 MUXCODE_LIVE_HEADFUL=1 npx vitest run tests/live/browserHeadful.test.ts` in `apps/desktop`; no account). It also skips `tests/live/grokCapture.test.ts` (TF 10.12), which drives the real `grok` in the owner's default `~/.grok` and deletes only the sessions it creates: `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokCapture.test.ts` in `apps/desktop`.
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
