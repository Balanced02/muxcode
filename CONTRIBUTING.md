# Contributing to MuxCode

Thanks for helping. MuxCode is a small project, so a few rules carry a lot of weight. They exist because the app sits next to
people's Claude accounts and the repository is public. Please read this page before you open a pull request.

Looking for something to work on? See [CONTRIBUTIONS.md](CONTRIBUTIONS.md). For anything bigger than a small fix, open an issue
first, with a short design note ([how to propose work](CONTRIBUTIONS.md#how-to-propose-work)), so we can agree on the approach before
you write the code.

## Set up

You need:

- **macOS on Apple Silicon (arm64).** The app, its packaging and the bundled CLI are arm64-only.
- **Node.js 22.22.2+, 24.15+ or 26+** (developed on 26.x). The floor comes from jsdom and vitest.
- **npm 11.** The root `package.json` uses npm 11's `allowScripts` (npm ignores the field in a workspace's own `package.json`).
- **Xcode Command Line Tools** (`xcode-select --install`). `postinstall` rebuilds the native `node-pty` module for Electron, and
  the git features need a real git.
- **Only for phone work:** Xcode for iOS (plus an Apple account to install on a physical iPhone), or an Android SDK and JDK for
  Android.

Then:

```bash
git clone https://github.com/<you>/muxcode.git   # your fork
cd muxcode
npm ci                  # installs exactly the lockfile, for all four workspaces (including Expo / React Native)
npm run check:native    # confirms node-pty loads under Electron
npm run dev             # runs the desktop app
```

Run every command from the repository root. The root scripts delegate to the right workspace (`apps/desktop`, `apps/mobile`,
`packages/shared`, `packages/protocol`).

## Commands

```bash
npm run dev                      # the desktop app, with hot reload
npm run dev:web                  # the renderer alone in a browser, on the mock backend (http://localhost:5174)
npm run typecheck                # every workspace
npm test                         # vitest: desktop unit + integration, mobile, protocol
npm run test:e2e                 # builds, then Playwright journeys against the real app (fake CLI, temporary HOME)
npm run build                    # electron-vite build
npm run dist                     # a local DMG in apps/desktop/dist (not notarized; embeds Claude Code, so keep it to yourself)
npm run install:local            # npm run dist, then installs the app in /Applications and opens it (README, Install)
npm run dist:release             # a release DMG: Developer ID, notarized, no Claude Code binary (docs/RELEASING.md; not published)
npm run check:native             # node-pty under Electron
npm run check:terminal           # the terminal resume and fork path through a real pty, against the fake CLI
npm run check:privacy            # personal-data scan of the tree and the full history (see below)
npm run check:privacy:worktree   # the same, working tree only: a fast loop while you work
npm run clean                    # removes build output, packaged apps, the generated apps/mobile ios/ and android/, and leftover
                                 # test temp dirs (-- --dry-run previews)
npm run mobile                   # the Expo dev server for apps/mobile
npm run test:live                # REAL ACCOUNTS: read the rules below before you run this
```

Before you open a pull request, run at least:

```bash
npm run typecheck
npm test
npm run check:privacy    # needs a local denylist or --allow-missing-denylist (rule 1)
```

Also run `npm run test:e2e` if you changed a user flow, the main process or IPC. If you changed `apps/mobile`, run the app on a
simulator or a device as well (`npm run ios -w apps/mobile` or `npm run android -w apps/mobile`). Say in the pull request what you
ran.

## Rules every change follows

### 1. No personal data, anywhere

This is a public repository, and git history is public too: a string that is committed and later deleted still ships with every
clone. Never commit real names, email addresses, organisation or employer names, account or session UUIDs, `/Users/<your name>`
paths, host names, or the names of real projects, clients or products. That applies to code, tests, fixtures, mock data, docs,
screenshots, commit messages and branch names.

Use the placeholders the repo already uses: `alex@example.com`, `Acme Ltd`, `/Users/alex`, the projects Harbor and Tempo, and
account aliases such as `claude-work`. Email addresses belong under `example.com` (or another `example` domain), and UUIDs should be
obviously fake. Screenshots must show placeholder data only: take them from the mock backend (`npm run dev:web` with
`?mock=<scenario>`) or the E2E journeys, never from your own accounts or projects.

**Run `npm run check:privacy` before you push.** It scans the working tree, the git identities, and every blob and commit message
in the history for your personal strings, home-directory paths, non-placeholder email addresses, unknown UUIDs and credential
patterns. Findings are printed masked.

- **Recommended:** create a `.personal-denylist` file at the repository root with one case-insensitive entry per line: your name,
  your email addresses, your employer, clients and project names, your host names. The file is gitignored and never leaves your
  machine. Then run `npm run check:privacy`. To keep the list somewhere else, set `MUXCODE_DENYLIST_FILE=<path>`.
- **Without a denylist**, the check refuses to run (exit code 2) because it would be blind to your own strings. Run
  `npm run check:privacy -- --allow-missing-denylist` to use only the generic rules, plus a few entries it derives from this
  machine's user, home and host names.
- A hit in the history can't be fixed by editing the file. Rewrite your branch so that the commit that introduced it no longer
  exists.
- The identity pass checks every commit author and committer in the history. A `users.noreply.github.com` address on a commit is
  fine, which is why a fork or a fresh clone passes on the maintainer's commits. Any other address on a commit is a finding.
- Names on commits are checked against your denylist too. If you publish under your real name (as on your GitHub profile), run
  `git config muxcode.publicCommitNames true` in your clone: the check then accepts the names on commits and in `user.name`, and
  nothing else. The same name in an email address, a commit message or a file is still a finding.

To keep your own email address out of the history, commit with your GitHub noreply address (GitHub › Settings › Emails).

### 2. Tests never touch real profiles

No test may read or write your real `~/.claude`, your other Claude profiles, your `~/.grok` or other Grok homes, your Keychain or
MuxCode's real app data.

- Point the app at temporary directories with `MUXCODE_HOME` (stands in for the home directory) and `MUXCODE_USER_DATA` (stands in
  for the app's data folder).
- Use the fake CLI: `MUXCODE_CLAUDE_BIN=apps/desktop/tests/fixtures/fake-claude.mjs`. Extend it when a test needs new CLI behaviour.
- For Grok, use the fake Grok CLI: `MUXCODE_GROK_BIN=apps/desktop/tests/fixtures/fake-grok.mjs` (or inject it as the service graph's
  `resolveGrokBinary`, or the sessions harness's `grokBinary`). It refuses a real `~/.grok*` and exits 97 on any rule MuxCode must keep.
  A MuxCode whose home is not your own never looks for grok on the `PATH`, so a test gets a grok only by naming one.
- Use a fake keychain. Unit and integration tests inject one into the services. For the built app in E2E, point
  `MUXCODE_KEYCHAIN_FILE` at a JSON file; only unpackaged builds honour it.
- The vitest setup strips inherited `CLAUDE*`, `ANTHROPIC_*`, `GROK_*`, `XAI_*`, `GROVE_*` and `MUXCODE_GROK_BIN` variables. Don't
  reintroduce them.

Look at the existing integration and E2E tests for the helpers that set this up.

**Never run `npm run test:live` unless you mean to use your real accounts.** The script sets `MUXCODE_LIVE=1` itself. It never
signs in or out, but it runs real `haiku` turns on the accounts it finds on your Mac, in a scratch folder, and then deletes the
session files those turns created in your profiles. `MUXCODE_LIVE_SONNET=1` adds two small Sonnet 5.5 turns to the same run; a profile whose settings file turns ultracode on runs its turn at extra-high effort with workflow orchestration, which costs more. Live tests belong in `apps/desktop/tests/live` and nowhere else. The one that puts a visible Chrome on your screen (`tests/live/browserHeadful.test.ts`, no account; a page's dialog brings that Chrome to the front) is skipped unless you also set `MUXCODE_LIVE_HEADFUL=1`; run it on its own, at the Mac: `cd apps/desktop && MUXCODE_LIVE=1 MUXCODE_LIVE_HEADFUL=1 npx vitest run tests/live/browserHeadful.test.ts`. The live Grok suite (`tests/live/grokLive.test.ts`, MuxCode's own Grok code against the real `grok`: at most six small prompts) and the Grok capture (`tests/live/grokCapture.test.ts`) are skipped unless you also set `MUXCODE_LIVE_GROK=1`: they make real model calls in your default `~/.grok` (on the cheapest listed model, in scratch folders) and then delete only the sessions they created there; run each on its own: `cd apps/desktop && MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokLive.test.ts` (and again after every Grok CLI update).

### 3. Contracts live in the docs and change with the code

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) holds the contracts: module APIs, the IPC API, domain types and the UI routes.
  Follow them exactly. If your change needs a contract to change, update ARCHITECTURE.md **in the same pull request**.
- [`docs/DESIGN.md`](docs/DESIGN.md) is the source of truth for the UI. It is dark-first and uses Geist Sans and Geist Mono. Match
  its tokens and components rather than inventing new ones, and update it in the same pull request when the UI changes on purpose.
- [`docs/technical-findings.md`](docs/technical-findings.md) records verified CLI behaviour. Where a rule in the code is not
  obvious, cite the section in a comment, for example `// TF 3.5: fork across profiles with --resume <absolute path> --fork-session`.
  If you find the CLI behaving differently, record what you verified there.
- [`docs/REMOTE.md`](docs/REMOTE.md) is the contract for remote control. Every new IPC channel must be classified in the remote
  policy (`packages/protocol/src/policy.ts`); `npm run typecheck` fails until it is.

### 4. The hard rules

These are also in [`CLAUDE.md`](CLAUDE.md), which AI coding agents working in this repository read.

- Never read, copy, log or refresh OAuth tokens or API keys. Keychain access is attribute-only: no `security … -w` or `-g`, and no
  `dump-keychain -d`.
- The default account is `configDir: null`, which means `CLAUDE_CONFIG_DIR` is unset. Pass other accounts' config dirs byte for
  byte. Never pass `~`, a trailing slash, `""` or `$HOME/.claude`.
- Build every child-process environment with `buildChildEnv()`. Never inherit `CLAUDE*` or `ANTHROPIC_*` variables.
- Talk to the CLI over the stream-json control protocol (`ClaudeProcess`). Never send `systemPrompt` in `initialize`. Always pass
  `--permission-mode`. Use `@anthropic-ai/claude-agent-sdk` for its types and the pinned binary only.
- Never write into, log out of, or delete a profile the app did not create.
- One live writer per Claude session id, across chat and terminal.

### 5. Code conventions

- Timestamps are epoch milliseconds everywhere in app code.
- Decode protocol frames leniently: ignore unknown frame types and fields.
- `packages/shared/src` is pure TypeScript with no node or electron imports, because the phone app shares it. Source files reach it
  through the `@shared` alias.
- The renderer talks to main only through `window.mux` (`apps/desktop/src/renderer/src/lib/api.ts`). When you add or change an IPC
  method, update the mock in `apps/desktop/src/renderer/src/mock` too, so `dev:web` and the renderer tests keep working.
- Docs and user-facing text use British spelling (behaviour, organisation, licence as the noun).

## Submitting a pull request

1. Fork the repository and create a branch from `main`, with a name that contains no personal data.
2. Keep the pull request to one change. Add or update tests for what you changed.
3. Update ARCHITECTURE.md, DESIGN.md or technical-findings.md in the same pull request when your change touches what they
   describe.
4. Run `npm run typecheck`, `npm test` and `npm run check:privacy` (with no findings), plus
   `npm run test:e2e` for flow changes.
5. Open the pull request against `main`. Describe what changed and why, what you ran, and anything you could not test. For UI
   changes, attach before and after screenshots from the mock backend in both themes, by adding `theme=light` or `theme=dark` to
   the route's query (for example `#/home?mock=default&theme=light`).

Security issues do not go in pull requests or public issues. See [SECURITY.md](SECURITY.md).

By contributing, you agree that your contribution is licensed under the project's [MIT licence](LICENSE).
