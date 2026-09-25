# Contributions wanted

MuxCode is early, and there is a lot still to do. This page lists what is wanted, what already exists to build on, and where to start
on each item. Code, design, documentation, testing and ideas are all wanted.

[CONTRIBUTING.md](CONTRIBUTING.md) is the how-to: setup, the commands and checks, and the rules every change follows. This page is
the what: the work that is wanted. Read both before you start.

Sizes (S, M, L) are rough estimates from reading the code, not measurements. Where this page and the code disagree, the code is
right; please fix this page. Listing something is not a promise of a date, or that a particular implementation will be accepted.
Paths are relative to the repository root.

## Contents

- [Where to start](#where-to-start)
- [How to propose work](#how-to-propose-work)
- [A team of agents (not built)](#a-team-of-agents-not-built)
  - [A way to land it in small steps](#a-way-to-land-it-in-small-steps)
  - [Constraints and open questions](#constraints-and-open-questions)
- [More features wanted](#more-features-wanted)
  - [Distribution and platforms](#distribution-and-platforms)
  - [The phone](#the-phone)
  - [Sessions, git, review and usage](#sessions-git-review-and-usage)
  - [Quality, tooling and reach](#quality-tooling-and-reach)
  - [Parked: needs a maintainer decision first](#parked-needs-a-maintainer-decision-first)
- [Good first contributions](#good-first-contributions)

## Where to start

| You have | Start with |
|---|---|
| An hour or an afternoon | A [good first contribution](#good-first-contributions): 1 (a unit test for `killProcessGroup`), 2 (remove the unused `cmdk` dependency) or 4 (declare the supported Node and npm versions). Each has a "done when". |
| A week | One S or M item from [More features wanted](#more-features-wanted), for example the pure firing-rule module for [phone notifications while connected](#the-phone) (M), or the version-compare slice of [warning when a session runs on an untested CLI](#distribution-and-platforms). Say in an issue which one you are taking. |
| An opinion about the team of agents | Answer one of the [open design questions](docs/TEAM-OF-AGENTS.md#open-design-questions) in an issue, for example how role instructions reach a session when MuxCode never sends a custom system prompt (question 1). No code is needed. |
| A Linux or Windows machine | Run `npm run typecheck` and the unit suite there and report what fails (see [Windows and Linux](#distribution-and-platforms)). |

Most code work needs an Apple Silicon Mac ([CONTRIBUTING.md](CONTRIBUTING.md#set-up)). No Claude account is needed for most of it.

## How to propose work

- **Small fixes go straight to a pull request.** A typo, a documentation correction or a failing test.
- **Anything larger starts as an issue with a short design note.** That means a new feature, a new IPC channel group, a change to a
  contract, or anything in [the team-of-agents proposal](#a-team-of-agents-not-built). The note can be brief. It should say:
  1. the problem, and who has it;
  2. what you propose to build, and what you would leave out;
  3. which modules, IPC channels and documents change (ARCHITECTURE.md, DESIGN.md, technical-findings.md and the remote policy
     table; see rule 3 in [CONTRIBUTING.md](CONTRIBUTING.md#3-contracts-live-in-the-docs-and-change-with-the-code));
  4. which hard rules or contracts it touches, and how it stays inside them;
  5. how you will test it against the fake CLI, without real accounts;
  6. how it splits into pull requests that can each be reviewed and merged on its own.
- **Say which item you are picking up,** so two people do not build the same thing: in the design issue for a larger item, or in a
  short issue or a draft pull request for a good first contribution. Items marked *ask first* need the maintainer's answer in that
  issue before you write anything.
- **Ideas and design feedback count.** An issue that describes a problem well is useful even if you do not write the code. Design
  conversation happens in issues.
- **Security problems do not go in issues.** If you find a way to get past a rule in this repository, report it privately as
  described in [SECURITY.md](SECURITY.md). Design questions about the team idea are welcome as issues. Issues follow the
  no-personal-data rule too: use placeholders in notes, logs and screenshots.
- **Every pull request follows [CONTRIBUTING.md](CONTRIBUTING.md#submitting-a-pull-request):** one change, tests for what changed,
  docs updated with the code, the checks run, and a plain account of what you ran and could not test.

## A team of agents (not built)

> **Not built.** Nothing in this section exists in MuxCode today, and there is no settled design. It describes a direction, not a
> specification, written so that contributors can start from a shared picture and argue with it. The full proposal, with the evidence,
> the open questions and the constraints, is in [docs/TEAM-OF-AGENTS.md](docs/TEAM-OF-AGENTS.md). A MuxCode team is not Anthropic's Team
> plan and not a Claude Code feature: it would be MuxCode's own layer above ordinary sessions.

Today, when several sessions work on one feature, you are the message bus. You carry the requirements from one session to the next and
notice which one is blocked. The idea is that MuxCode would carry the messages and the bookkeeping, and you would keep the decisions.

A full path from an idea to reviewed code, run by a team of agents with a human in charge:

1. You give a **product manager** agent a feature to build.
2. The product manager writes the **product requirements document** (PRD) and hands it to the engineering team.
3. Engineering writes the **technical design document** (TDD).
4. The TDD goes to a **scrum master** agent, which creates the tickets.
5. **Engineer** agents are started, assigned tickets, and build them.
6. **Other engineer agents review** the work.

```mermaid
flowchart TB
    feature["You give a feature"] --> pm
    subgraph team["The team, with your review gates"]
        pm["Product manager writes the PRD"] --> gate1["You review the PRD"]
        gate1 --> eng["Engineering writes the TDD"]
        eng --> gate2["You review the TDD"]
        gate2 --> sm["Scrum master creates the tickets"]
        sm --> build["Engineers build the tickets"]
        build --> review["Other engineers review"]
        review -->|changes needed| build
    end
    review -->|approved| result["You look at the result"]
    pause["You can pause everything and ask, at any time"] -.-> team
```

*The diagram is the plan, not the state of the code. The feature would be off by default, and the review gates on.*

What would make it a team, and not just several sessions:

- **You stay in charge.** Any agent can pause and ask you, through the cards, Mission Control, macOS notifications and the phone's
  Approvals inbox that exist today, and you can pause every session at any time. No global pause exists yet, so it is step 1 below. Nothing approves on your
  behalf: a message from one agent never carries an approval.
- **The team talks.** Agents message and query each other, and hold standups, even when their sessions run on different accounts.
  MuxCode would relay the messages between separate CLI processes, and no credential, environment variable or config directory would
  ever move between accounts. Everything an agent writes is untrusted content and carries no authority.
- **You assign the accounts.** Each role runs on an account you gave it. Nothing rotates accounts to get around a limit: a limited role
  stops and asks you.
- **Budgets, a kill switch and an audit log** ship with the feature, not after it.

**What exists, and what is missing.** MuxCode can already create a session on a chosen account, send to it, queue and interrupt, show
its live state, host an in-process MCP server (the agent browser), start a session in its own git worktree, run a scheduler, and reach
a human through cards, Mission Control, notifications and the phone's Approvals inbox. It has no roles, tickets, messaging between
agents, global pause, budgets, or review-and-merge for a branch, and its in-process tool hook is specific to the browser. The
evidence, with the files to read first, is in
[What MuxCode already has to build on](docs/TEAM-OF-AGENTS.md#what-muxcode-already-has-to-build-on) and
[What is missing](docs/TEAM-OF-AGENTS.md#what-is-missing).

### A way to land it in small steps

Each step should be useful on its own, so it can land without the ones after it. Every step updates ARCHITECTURE.md, DESIGN.md, the
mock backend, the remote policy table and the tests in the same pull request, as
[CONTRIBUTING.md](CONTRIBUTING.md#3-contracts-live-in-the-docs-and-change-with-the-code) asks.

| Step | What lands | Useful without the later steps because |
|---|---|---|
| 1. Pause and ask (M) | A global pause (a menu item, a shortcut and a Mission Control action) that stops new sends, interrupts running turns, records what was running and lets you resume, kept in `SessionManager` so it does not depend on team code. Mission Control's inbox already answers pending cards from one queue without opening the session; what the team adds to it (and to the phone's Approvals inbox) is grouping by role and ticket. | Anyone running many sessions gets a stop control. |
| 2. A general in-process tool hook (M) | Make the browser-only wiring in `SessionManager.ts` host more than one in-process server, key approvals on the tool's origin, and give unknown in-process tools their own card wording and phone presentation. No behaviour change for the browser. First verify `mcp_server.source` on the pinned CLI with a live in-process tool call and record it in TF; it has so far been read only from the type declaration (TF §5.6 and the header). Until then the name check plus the real-tool-list check in ARCHITECTURE §5.19 is the guard. | It unblocks any future in-app tool, not only a team's. |
| 3. Messaging between sessions (L) | A team tool server with tools to list agents, send a message, ask a question and read messages. MuxCode relays it, labels the sender from its own records, refuses delivery to a limited, archived or terminal-held session with a clear result, applies the organisation check and the project's account list, and adds hop and rate limits, a cap on live agents, a persisted queue and an append-only log. The fake CLI gains the ability to script calls to any server's tools. | Two sessions you started by hand, on different accounts, can consult each other. |
| 4. Roles and templates (M) | Saved roles: model, effort, permission mode, the account you assign, a brief, and per-agent turn or budget caps (`--max-turns`, `--max-budget-usd`, TF §5.2). A saved role may not store Bypass; that mode is chosen for each launch, and only while the Settings switch is on. The route for the brief is [an open question](docs/TEAM-OF-AGENTS.md#open-design-questions). | The same saved setup is a session template, wanted anyway (see [Sessions, git, review and usage](#sessions-git-review-and-usage)). |
| 5. Tickets and a board (L) | A `Ticket` type in `packages/shared`, a persisted store, an IPC group with policy entries, a ticket board in Mission Control (a view beside its inbox and its board of sessions) and a read-only phone view. Assigning a ticket starts or feeds a session in its own worktree. | A board of work you hand to sessions yourself. |
| 6. Review and merge support (M) | A base-to-branch diff and a merge into an integration branch in `GitService`, never a push, and a review panel for a finished worktree. | It is the worktree review queue listed under [Sessions, git, review and usage](#sessions-git-review-and-usage). |
| 7. The pipeline (L) | An `OrchestratorService` that runs product manager, TDD, scrum master, engineers and reviewers, with human gates that are on at every stage by default (you may loosen a stage's gate, but no setting lets an agent answer a permission prompt for another), and standups built from the log. It also needs a small `awaitTurn` helper, since `send` does not wait for the turn to end. Off by default. | It is the team feature itself, so nothing comes after it. |

### Constraints and open questions

The hard rules in [CLAUDE.md](CLAUDE.md) and [CONTRIBUTING.md](CONTRIBUTING.md#4-the-hard-rules) apply to all of it. Beyond them, the
proposal suggests that you assign every account, that a limit stops the role and asks you instead of moving work, that no agent answers
a permission prompt for another, and that unattended team runs are off by default. Running agents unattended, on one account or
several, is a use that [the README's note on Anthropic's terms](README.md#a-note-on-anthropics-terms) does not cover, and MuxCode makes
no claim that it fits any plan, so check the terms that apply to you first. The full list, with each item marked as an existing rule or
a proposal, is in
[Constraints any work here must respect](docs/TEAM-OF-AGENTS.md#constraints-any-work-here-must-respect).

Eight [open design questions](docs/TEAM-OF-AGENTS.md#open-design-questions) are waiting for an answer, for example how role
instructions reach a session when MuxCode never sends a custom system prompt. Answering one in an issue is a contribution.

## More features wanted

Only items that the code confirms are missing, or partly missing, are listed. "Start here" names the files to read first. Several
rely on a maintainer's decision before code is written; those say so.

### Distribution and platforms

- **A release people can download (L).** There are no releases. A build embeds Anthropic's `claude` binary (all rights reserved),
  which the README says not to redistribute. The app is signed ad hoc or with a local identity and is not notarized (`hardenedRuntime`
  and `notarize` are off, and there is no entitlements file). No third-party notices file exists, and Geist's licence text must
  travel with copies. See the notes below. *Start here:* `apps/desktop/electron-builder.yml`, `apps/desktop/build/sign.cjs`,
  `apps/desktop/src/main/claude/binary.ts`, README (Licence).
- **Warn when a session runs on an untested CLI (S for a first slice).** TF §8.1 names a version gate on
  `system/init.claude_code_version` as the answer to drift in undocumented internals. The field is typed and nothing reads it, so a
  custom, system or `MUXCODE_CLAUDE_BIN` binary gets no warning, and that becomes the normal case if a release stops bundling the CLI.
  Partly built: `binary.ts` warns when a system `claude` is newer than the bundled one. A first slice is a pure version-compare
  function in `packages/shared` and a warning through the existing `notice` event (S). A surface in the UI also needs DESIGN.md and
  ARCHITECTURE.md updates and a mock scenario (M). *Start here:* `packages/shared/src/protocol.ts`,
  `apps/desktop/src/main/claude/binary.ts`, `apps/desktop/tests/fixtures/fake-claude.mjs`.
- **Intel Mac build (M).** README and CONTRIBUTING say Apple Silicon only. The blockers are configuration: the bundled CLI specifier
  is hard-coded to the arm64 package, and `electron-builder.yml` builds and unpacks arm64 only. The SDK ships an x64 CLI. Whether the
  tests pass on Intel is unknown. *Start here:* `apps/desktop/src/main/claude/binary.ts`, `apps/desktop/electron-builder.yml`,
  `apps/desktop/package.json`.
- **Windows and Linux (L).** The CLI is not the blocker: the SDK ships binaries for both. POSIX-only parts (fine on Linux, needing
  work on Windows): killing a process group. macOS-only parts: the Keychain check through `/usr/bin/security`, the inset title bar,
  macOS sound names, finding Chrome through `/Applications` and `mdfind`, and an account scan that calls `launchctl` and reads only
  zsh, bash and fish rc files. How the CLI stores credentials off macOS is unverified, so account status cannot be trusted there.
  There is no record in the repository of a run on either platform. A sensible first step is to run typecheck and the unit suite on
  Linux to learn what fails. *Start here:* `apps/desktop/src/main/claude/keychain.ts`, `apps/desktop/src/main/processGroup.ts`,
  `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/browser/chrome.ts`, `apps/desktop/src/main/accounts/scanner.ts`,
  `apps/desktop/src/main/sessions/notifier.ts`.

Notes on a release. Three routes are open: ship a build without the CLI and have MuxCode fetch the pinned platform package from the npm
registry on first launch, verifying its size and checksum (TF §9.3 sketches such a manager, written for an earlier native design);
require the user's own install, which Settings › Claude Code already supports through the `system` and `custom` sources; or stay
source-only and document the build. Whether fetching the CLI counts as redistribution is a legal and maintainer decision, not a code
question, so open an issue before writing code. A fetch is also new network traffic, and the README's privacy section says network
traffic comes from `claude`, git, Chrome and the LAN listener only. The phone has no public route either: there is no TestFlight
build, and the APK is signed with a debug keystore.

### The phone

- **Offline cache (M).** `docs/REMOTE.md` (§0, §2.5, §4.4) specifies a sealed cache of what the phone last saw and marks it not built. The code has none: the connection
  store keeps only a last-synced time, and after a relaunch away from the Mac the phone has nothing to show. Build it, sealed
  with the `@noble/ciphers` the protocol package already uses, under a key in secure storage and wiped on revoke.
  *Start here:* `docs/REMOTE.md` (§0, §2.5, §4.4), `apps/mobile/src/state/connectionStore.ts`,
  `apps/mobile/src/session/dataStore.ts`.
- **Notifications while connected (M).** `docs/REMOTE.md` §6 specifies local notifications for six kinds of event and marks them not built.
  `expo-notifications` is a dependency and nothing imports it. iOS suspends the socket seconds after the app leaves the screen, so
  this can only fire while the app is open or just left. A pure firing-rule module with the documented debounce is a good first
  slice. *Start here:* `docs/REMOTE.md` §6, `apps/mobile/src/approvals/inbox.ts`, `apps/mobile/app.config.ts`.
- **An Accounts screen with usage (M).** `docs/REMOTE.md` §7 plans an Accounts tab. The app has three tabs (Sessions, Approvals,
  Settings), and accounts appear only as badges on sessions, in the switch sheet and in the new-session sheet, as a name with an
  availability label. Nowhere shows the 5-hour, weekly or per-model usage bars. Needs a DESIGN.md §6.17 addition first, because the
  design canvas is not in the repository. *Start here:* `apps/mobile/app/(tabs)/_layout.tsx`,
  `apps/mobile/src/components/account/AccountRow.tsx`, `packages/shared/src/usage/format.ts`.
- **The remaining phone views: diff, files, tasks, agents, routines, activity, search (L).** The Mac side is ready: the policy table
  already classifies the read channels for these. The phone has no screens for them. The pure diff code is already in
  `packages/shared`. Each is its own pull request, from S (Tasks, a read-only Routines list, Activity) to M (Changes and diff,
  Agents, Files). Routines stay read-only, since creating or editing one is `never` from a phone. *Start here:*
  `packages/protocol/src/policy.ts`, `packages/shared/src/diff.ts`, `apps/mobile/app/`.
- **A terminal on the phone (L).** Policy and streaming are done on the Mac. The phone screen and the terminal bridge are not built.
  Blocked on a maintainer decision (REMOTE.md §11.1: does the shell capability ship at all?), and a WebView would falsify the "no
  WebView" justification of the Android cleartext plugin. *Start here:* `docs/REMOTE.md` (§7, §11.1),
  `apps/desktop/src/main/remote/RemoteSession.ts`, `apps/mobile/plugins/withAndroidLanCleartext.ts`.
- **Away-from-home access over Tailscale (M).** The address check already understands the 100.64.0.0/10 range and is unit-tested,
  but nothing turns it on: no setting, no caller. The maintainer must first decide whether to give up "cannot be reached from outside
  this network" (REMOTE.md §11.1). A phone must not be able to widen its own reach, so the new setting must be classified `never` for
  a phone in the settings guard. *Start here:* `apps/desktop/src/main/remote/addresses.ts`,
  `apps/desktop/src/main/remote/server.ts`, `docs/REMOTE.md` §5.6.
- **Remote hardening (M).** REMOTE.md's last phase lists a "keep the Mac awake" setting, audit entries for elevated use and a
  hostile-LAN simulator. None exists: no `powerSaveBlocker`, no activity entries beyond pairing, allowing and revoking a device, and
  no simulator. The keep-awake setting and the audit entries are the smallest. REMOTE.md §3.4 also says the first `shell` or `bypass`
  use of a connection raises a Mac-side notice and an activity entry; the code raises neither. *Start here:* `docs/REMOTE.md` (§3.4,
  §8, §9), `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/remote/RemoteService.ts`,
  `apps/desktop/tests/integration/remote/harness.ts`.
- **Phone UI tests (M).** The mobile tests are pure-logic files. No screen or component is rendered under test. The approval cards and
  the hold-to-confirm control are the riskiest UI and the place to start. `apps/mobile/vitest.config.ts` records that vitest stays
  pure-logic and that component tests should use jest-expo with `@testing-library/react-native` as a separate script; agree that in
  an issue first. *Start here:* `apps/mobile/package.json`, `apps/mobile/vitest.config.ts`,
  `apps/mobile/src/approvals/HoldToConfirm.tsx`.

### Sessions, git, review and usage

- **A review queue for session worktrees (L).** Sessions can start in a worktree, and Mission Control's inbox lists them under READY
  TO REVIEW with their changed files and a commit box, but there is no review of the branch. `WorktreeInfo.baseBranch` is stored and
  never used to diff, the diff is working tree against `HEAD` only,
  and there is no merge or apply flow. Needs a base-to-branch diff in `GitService` and a review panel. Also step 6 of
  [the team-of-agents plan](#a-way-to-land-it-in-small-steps). *Start here:* `apps/desktop/src/main/git/GitService.ts`,
  `apps/desktop/src/renderer/src/components/mission/inbox/cards/ReviewCard.tsx`, `packages/shared/src/models.ts`.
- **Git push, pull requests and CI status (M).** `git.commit` never pushes, and `GitService` has no push, fetch, checkout, stash or
  hosting code. Prefer the user's own `git` and `gh` and never store a hosting token. Every new channel needs a remote policy entry,
  and status polling should be opt-in because the README promises no telemetry. *Start here:* `packages/shared/src/ipc.ts`,
  `apps/desktop/src/main/git/GitService.ts`, `packages/protocol/src/policy.ts`.
- **Session templates (M).** A session can be created with an account, model, permission mode, title, effort and worktree, but there
  is no saved starting prompt or preset. Routines already store a prompt with those settings, so the shape exists without a
  schedule. *Start here:* `packages/shared/src/routines.ts`,
  `apps/desktop/src/renderer/src/components/home/NewSessionPopover.tsx`.
- **Export a session (M).** No export exists. A Markdown renderer belongs in `packages/shared` so the phone can share it. Transcripts
  can hold secrets and personal paths, so export needs a preview and redaction, and any new channel needs a remote policy entry.
  *Start here:* `packages/shared/src/transcript/blocks.ts`, `packages/shared/src/transcript/tools.ts`,
  `packages/protocol/src/policy.ts`.
- **Full-text search across sessions (M).** Search matches titles, branches, account aliases and project names only. A content index
  needs design: in memory or on disk, incremental updates, and privacy. The index must stay in the app's data folder, be deletable
  from Settings › Storage and never leave the machine. *Start here:*
  `apps/desktop/src/renderer/src/components/sidebar/sidebarModel.ts`, `apps/desktop/src/main/sessions/TranscriptIndex.ts`.
- **Routine triggers beyond a schedule (M).** A routine runs on a clock only. Seams exist (`git.watch`, scheduling a resume at a
  limit's reset). Triggers must stay opt-in, must never move work to another account, and a phone can never create or edit a routine.
  The README's note on Anthropic's terms already flags routines as automated access. *Start here:* `packages/shared/src/routines.ts`,
  `apps/desktop/src/main/routines/RoutineService.ts`.
- **MCP server reconnect and toggle (M).** MuxCode lists MCP servers by name and status only. The CLI has `mcp_reconnect` and
  `mcp_toggle`, and MuxCode sends neither. Reconnect and toggle on a live session need no configuration writes. Editing server
  configuration stays out of scope: it would write into profiles, and environment, headers and URLs must stay unseen. *Start here:*
  `packages/shared/src/protocol.ts`, `apps/desktop/src/renderer/src/components/session/McpIndicator.tsx`, TF §5.6.
- **Rewind, and other unused CLI requests (M).** TF §5.6 lists control requests MuxCode never sends, such as `rewind_files`,
  `get_session_cost` and `list_permission_rules`. Rewind is the most visible, but TF §3.8 records that `/rewind` fails after an
  account switch because file history is not migrated, and TF §8.3 item 4 asks whether copying it fixes that. Rewinding edits files,
  so it goes through the write-safety rules and needs a policy entry. *Start here:* `docs/technical-findings.md` (§3.8, §5.6, §8.3),
  `packages/shared/src/protocol.ts`.
- **Usage history, forecasts and budgets (M).** `UsageMonitor` keeps only the latest state for each account, with no persistence, and
  the activity log records limit hits but no usage samples. Per-turn cost is collected and shown nowhere. A JSONL of usage samples
  with retention, a trend view and a time-to-limit estimate would be a start. Check what `total_cost_usd` means on subscription
  accounts before showing it as money. *Start here:* `apps/desktop/src/main/usage/UsageMonitor.ts`,
  `apps/desktop/src/main/activity/ActivityLog.ts`, `packages/shared/src/transcript/reducer.ts`.

### Quality, tooling and reach

- **Continuous integration and lint (M).** There is no `.github` directory, no workflow, no linter and no formatter; typecheck is the
  only static check. A first workflow would run typecheck, `npm test` and `npm run check:privacy` on a macOS arm64 runner, with E2E
  nightly. `npm ci` installs the Expo toolchain (about 2.6 GB), so cache it. `check:privacy` needs full history and its identity pass
  accepts only GitHub noreply addresses, so a pull request job may need `--worktree-only`. Which tests pass on a clean runner is
  unknown until it is tried. Not a good first issue. *Start here:* `package.json`, `apps/desktop/playwright.config.ts`,
  `scripts/check-privacy.mjs`, `docs/BUILD-NOTES.md`.
- **Automated CLI re-verification (M).** Bumping the pinned SDK means re-running the TF §8.4 suite by hand, and items 1 and 2 were not
  repeated on 2.1.280. The credential-free items (a fake `security` on `PATH`, the initialize keys, the SDK type diff, checksum and
  size against `manifest.json`) could be a script. Items that need real accounts stay with someone who has them. *Start here:*
  `docs/technical-findings.md` §8.4, `docs/BUILD-NOTES.md`, `scripts/check-native.cjs`.
- **An accessibility audit (M).** The groundwork is real: many `aria-label` and `role` attributes, reduced-motion handling, and a
  contrast revision recorded in DESIGN.md §0. Missing: any automated check, and a documented keyboard and screen-reader pass on
  desktop and phone. Add an axe check to the existing jsdom render tests for the main views, then triage. *Start here:*
  `apps/desktop/package.json`, `apps/desktop/src/renderer/src/styles/globals.css`, `docs/DESIGN.md`.
- **Localisation (L).** No i18n library exists, strings are inline in components and shared modules, and ARCHITECTURE and DESIGN quote
  UI copy as contract, so translation touches contracts. Start by putting shared strings behind one catalogue that desktop and phone
  can both use, before adding a second locale. *Start here:* `packages/shared/src/format.ts`, `packages/shared/src/accounts.ts`,
  `apps/desktop/src/renderer/index.html`.

Some open questions in [TF §8.3](docs/technical-findings.md#83-open-questions-with-how-to-settle-them) need real accounts. Several of
them (items 1, 9 and 18) would mean reading, copying or replaying a credential, or running a login, which the hard rules forbid, so
please do not write scripts for those. Credential-free checks, such as the TF §8.4 items in the CLI re-verification bullet above, can
be scripted and fixture-tested here. Anything that needs real accounts is run by someone who has them, on their own machine, and
reported in an issue with placeholders only.

### Parked: needs a maintainer decision first

Please do not start these without an explicit go-ahead in an issue. Each is either ruled out by a document today or has no decision
behind it; the bullet says which.

- **Push notifications, or an optional relay.** The README says there is no relay and no push, so this would contradict it. The full
  design is kept in `docs/REMOTE.md` §5.6 and §8.1 and needs a hosted service and an Apple push key.
- **A plugin or extension API.** Nothing in the docs promises or forbids one. It would freeze the IPC contract and the remote policy
  table, which CONTRIBUTING rule 3 currently lets change with the code, and it would open a code-execution path beside the Claude
  accounts. Decide in an issue first.
- **Automatic failover or account rotation, in any form.** The README, REMOTE.md §10 and ARCHITECTURE §0 rule 7 say nothing fails
  over on its own. TF §6 and §8.2 discuss an opt-in version, and no code implements it. Any change would need the maintainer to amend
  those documents first.
- **API-key accounts.** The hard rules forbid reading, storing or passing API keys. This would need the maintainer to change them
  first.

## Good first contributions

Each of these is small and was checked against the code when this page was written. If one has already been done, the code will show
it; please say so in an issue so this page can be corrected. Items marked *ask first* need the maintainer's answer in an issue before
you write anything. They are ordered roughly by effort and value.

| # | Task | Kind |
|---|---|---|
| 1 | Test `killProcessGroup` directly | test |
| 2 | Remove the unused `cmdk` dependency | dependency |
| 3 | Let the phone's bundle identifier be overridden | config, test |
| 4 | Declare the supported Node and npm versions | config |
| 5 | Run the fake CLI's self-test from a script | tooling |
| 6 | Document `MUXCODE_SKIP_CHROME` | docs |
| 7 | Refresh the CLI version shown in the mock | mock data |
| 8 | Replace an invented command in the mock terminal | mock data |
| 9 | Make a timing test deterministic | test |
| 10 | Add a code of conduct (ask first) | project files |
| 11 | Add issue and pull request templates | project files |
| 12 | Use one label for the same action (ask first) | UI copy |

1. **Test `killProcessGroup` directly.**
   - *Where:* `apps/desktop/src/main/processGroup.ts` refuses an undefined pid, a non-integer, a pid of 1 or below (`kill(-1)` would
     signal every process the user owns) and this process, and swallows any error, including `ESRCH` and `EPERM`. No test file
     references it; it is exercised only indirectly.
   - *Done when* a new unit test spies on `process.kill` and asserts that `undefined`, `NaN`, `0`, `1`, `-5`, `2.5` and
     `process.pid` return false without calling it, that a valid pid calls `process.kill(-pid, signal)` and returns true, and that a
     thrown `ESRCH` and a thrown generic error each return false.
2. **Remove the unused `cmdk` dependency.**
   - *Where:* it appears only in `apps/desktop/package.json`, and BUILD-NOTES §1 already calls it "currently unused ... a candidate for
     removal" (the palette is hand-built).
   - *Done when* `npm uninstall cmdk -w apps/desktop` has been run, the lockfile diff is limited to it and its exclusive dependencies,
     the BUILD-NOTES row is gone, and `npm run typecheck`, `npm test` and `npm run build` pass.
3. **Let the phone's bundle identifier be overridden.**
   - *Where:* `apps/mobile/app.config.ts` hard-codes `com.muxcode.remote` for both `ios.bundleIdentifier` and `android.package`, and the
     README tells contributors to edit the tracked file, which risks committing a personal identifier (REMOTE.md §11.2 keeps those
     out of the tree).
   - *Done when* an environment variable (for example `MUXCODE_MOBILE_BUNDLE_ID`) overrides both, unset behaviour is unchanged and
     asserted by a new unit test that imports `app.config.ts`, an invalid value throws a clear message, and README and CONTRIBUTING
     document the variable.
4. **Declare the supported Node and npm versions.**
   - *Where:* no `package.json` has an `engines` field and there is no `.nvmrc`, although the dependencies need Node
     `^22.22.2 || ^24.15.0 || >=26.0.0` (the floor is set by jsdom; CONTRIBUTING says "jsdom and vitest", and vitest's own floor is
     lower) and `apps/desktop/package.json` uses npm 11's `allowScripts`. `.gitignore` excludes `.npmrc`, so `engine-strict` cannot be
     committed and `engines` will only warn; a small `preinstall` check is the alternative.
   - *Done when* the root `package.json` declares `engines.node` and `engines.npm >=11`, a `.nvmrc` pins a supported major, and README
     and CONTRIBUTING point to them.
5. **Run the fake CLI's self-test from a script.**
   - *Where:* `apps/desktop/tests/fixtures/fake-claude.smoke.mjs` (19 checks, which passed when tried; BUILD-NOTES recorded 17) is
     excluded from vitest and no npm script runs it. ARCHITECTURE §1 and §8 and BUILD-NOTES record the manual `node` command.
     CONTRIBUTING does not mention it, although it tells contributors to extend the fake CLI, so an edit can break it silently.
   - *Done when* an npm script (for example `test:fake-cli` in `apps/desktop`, delegated from the root) runs it and exits non-zero on
     failure, and CONTRIBUTING lists it beside `npm test`.
6. **Document `MUXCODE_SKIP_CHROME`.**
   - *Where:* `apps/desktop/tests/integration/browser/agentBrowser.test.ts` skips its suite when `MUXCODE_SKIP_CHROME=1`, and no
     document mentions it. It also skips itself when Chrome is missing or older than 136, and E2E journey 13 skips without Chrome in
     `/Applications`.
   - *Done when* CONTRIBUTING lists the variable, says which tests need Chrome and which skip themselves, and points to BUILD-NOTES §9
     for the other test switches.
7. **Refresh the CLI version shown in the mock.**
   - *Where:* `apps/desktop/src/renderer/src/mock/data.ts` reports `2.1.273` as `binary.version` and `binary.systemVersion`, and
     `apps/desktop/src/renderer/src/components/ui/gallery/GalleryView.tsx` hard-codes `v2.1.273`. The pinned CLI is 2.1.280
     (BUILD-NOTES §1). Leave the model descriptions and the fake CLI's own `2.1.273` strings alone: BUILD-NOTES §9 records that they
     are deliberately left as they were and that refreshing them is cosmetic, and the fake CLI's version string is asserted in dozens
     of test literals (67 lines in 29 files under `apps/desktop/tests` at this commit).
   - *Done when* the mock and the gallery read 2.1.280, ideally from one shared constant, and `npm test` passes.
8. **Replace an invented command in the mock terminal.**
   - *Where:* `apps/desktop/src/renderer/src/mock/terminalMock.ts` prints `claude fix-snapshot --workspace harbor`. The pinned CLI
     has no `fix-snapshot` subcommand and no `--workspace` flag. The line is visible in the terminal dock of the README's session
     screenshots (`docs/images/desktop-session-limit-dark.png` and `-light.png`).
   - *Done when* the mock prints a command the real CLI accepts (the `claude-work` alias with `-p` and a prompt, or plain `claude`)
     and the output line after it matches. Re-shooting the README images is optional and needs the maintainer, because the recipe
     that produced them is not documented (`apps/desktop/tests/ui/shoot.mjs` and BUILD-NOTES §8 describe the tool).
9. **Make a timing test deterministic.**
   - *Where:* `apps/desktop/tests/unit/renderer/session/adversarial.render.test.tsx` asserts a 25 ms wall-clock budget per streamed
     delta, which can fail on a heavily loaded machine (one run timed out at 20 s under CPU saturation when this page was checked).
     The test already asserts memoisation directly, so the timer adds nothing to it. Similar wall-clock assertions sit in
     `adversarial.store.test.ts`, `review.model.test.ts`, `review.components.test.tsx` and `ClaudeProcess.test.ts` under
     `apps/desktop/tests/unit`, for a follow-up.
   - *Done when* the file no longer calls `performance.now()` and the per-delta check becomes a count (for example, the total
     Markdown renders across the 400 deltas stays within a small constant per delta) that passes under load.
10. **Add a code of conduct (ask first).**
    - *Where:* there is no `CODE_OF_CONDUCT.md`. The enforcement contact is the maintainer's choice, so ask in an issue first.
      [SECURITY.md](SECURITY.md) refuses email reports, so the contact should be a GitHub channel or a project address.
    - *Done when* one exists at the root (the Contributor Covenant 2.1 is a common choice), is linked from CONTRIBUTING.md, and names
      an enforcement contact that is not a personal email address. `npm run check:privacy` scans Markdown, so use placeholders only.
11. **Add issue and pull request templates.**
    - *Where:* there is no `.github` directory. A CI workflow is a separate, larger task, not a good first issue.
    - *Done when* `.github/ISSUE_TEMPLATE/bug_report.yml` (asking for the commit, the macOS version and, for remote issues, the phone
      model, and warning against pasting tokens, pairing links, transcripts or real names), `feature_request.yml` and a `config.yml`
      that links the private advisory URL from SECURITY.md exist, together with `.github/PULL_REQUEST_TEMPLATE.md` carrying the
      checklist from CONTRIBUTING's "Submitting a pull request". `npm run check:privacy` still passes.
12. **Use one label for the same action (ask first).**
    - *Where:* `apps/desktop/src/renderer/src/components/terminal/TerminalView.tsx` calls it "Open in Claude TUI" on the empty-state
      button, "Open session in Claude TUI" in the New terminal menu, and "Couldn't open the Claude TUI" in the error title. README uses
      the menu wording. "TUI" is jargon, and DESIGN.md does not specify the label. The wording is the maintainer's choice, so propose
      it in an issue.
    - *Done when* one constant supplies the label everywhere, the README matches, and `npm test` passes.
