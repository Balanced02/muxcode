# A team of agents (not built)

> **Not built.** Nothing in this section exists in MuxCode today, and there is no settled design. It describes a direction, not a
> specification: what is wanted, what the code already offers, what is missing, and one possible way to slice the work. It is written
> so that contributors can start from a shared picture and argue with it. A MuxCode team is not Anthropic's Team plan and not a Claude
> Code feature: it would be MuxCode's own layer above ordinary sessions.

This page is the full proposal behind the flagship item in [CONTRIBUTIONS.md](../CONTRIBUTIONS.md#a-team-of-agents-not-built): what the
code already offers, what is missing, one possible design, the open questions and the constraints. The shorter version, with the plan in
small steps, is in CONTRIBUTIONS.md. Code paths in code spans are relative to the repository root.

## Contents

- [The idea](#the-idea)
- [The human stays in charge](#the-human-stays-in-charge)
- [How the team talks](#how-the-team-talks)
- [What MuxCode already has to build on](#what-muxcode-already-has-to-build-on)
- [What is missing](#what-is-missing)
- [One possible design](#one-possible-design)
- [A way to land it in small steps](#a-way-to-land-it-in-small-steps)
- [Open design questions](#open-design-questions)
- [Constraints any work here must respect](#constraints-any-work-here-must-respect)

Today, when several sessions work on one feature, you are the message bus. You carry the requirements from one session to the next and
notice which one is blocked. The idea is that MuxCode would carry the messages and the bookkeeping, and you would keep the decisions.

## The idea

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

## The human stays in charge

- **Any agent can pause and ask.** When a role needs a decision about the flow, a design or a trade-off, it stops and asks you
  instead of guessing. The question should arrive through the surfaces you already have: a question card in the session, Mission
  Control's inbox (under NEEDS YOU, answered there without opening the session), a macOS notification and the phone's Approvals inbox.
- **You can pause every session at any time, and the team can stop itself to bring you its open questions.** No global pause exists
  today. It is the first step in [the plan below](#a-way-to-land-it-in-small-steps).
- **Nothing approves on your behalf.** A message from one agent must never carry an approval, and no agent answers a permission
  prompt for another.
- **Pausing has honest limits.** The CLI has no pause request. Interrupting a session abandons its current turn only: MuxCode declares
  `perTaskStopAffordance`, so its running sub-agents and workflows keep going (TF §5.8), and a pause that means to stop them has to
  stop each one (`stop_task`, the Agents view's Stop all). The CLI keeps no task state across a process exit. So "pause, then resume"
  means resuming the conversation in a new process and re-issuing any background work that was lost. It is not a suspend.

## How the team talks

- **Agents message and query each other.** An engineer asks the author of the TDD about an ambiguity, a reviewer asks the author why a
  change was made, a scrum master asks the product manager about scope.
- **Everything an agent writes is untrusted.** Every message, PRD, TDD and ticket is untrusted content written by a model that may
  have read something hostile. It never carries authority: not to approve, not to widen another agent's tools, permission mode or
  account, and not to change a setting.
- **Across accounts.** Each role would run on the account you gave it. Sessions on different accounts are just different CLI
  processes under one MuxCode, so the main process can relay messages between them, and that is the intended route. No credential,
  environment variable or config directory path should ever move between accounts. A message's text does reach the recipient's
  account through its own CLI, so it crosses an organisation boundary when the accounts belong to different organisations (see
  [the constraints](#constraints-any-work-here-must-respect)).
- **Standups.** A regular round in which each role reports what it did, what is blocked and what is next, with a digest for you. Each
  report from an agent is a real model call on the account that runs it, so it uses allowance. A digest built from a log of team
  events that MuxCode keeps itself (no such log exists yet), rather than by asking every agent again, would avoid that.

## What MuxCode already has to build on

None of these is the team:

- **Routines** run a saved prompt on a schedule, one new session per run, on one fixed account.
- **The Agents tab** shows, and can stop, the sub-agents, workflows and background tasks that the CLI runs inside one session.
- **Mission Control** is an inbox of sessions, not of tickets: by default a triage queue of what needs you (permissions, plans and
  questions first, then limits and errors), what is ready to review, what runs and what is idle, each acted on without opening the
  session; the board of sessions, in status columns, is one toggle away (DESIGN §6.8).
- **Handoff** is you moving a conversation to another account.

A sub-agent lives inside one CLI process, on one account. MuxCode can show and stop it, but cannot create it, address it or send it a
message, so sub-agents cannot carry a message between accounts. They stay useful inside a single role.

What a team layer could use, checked against the code. Evidence levels come from [`docs/technical-findings.md`](technical-findings.md) (TF).

| Building block | What it gives a team layer, and where to read first |
|---|---|
| One session per agent | Create a session in a project on a chosen account; send, queue, interrupt and stop it; change its model, effort and permission mode. Its CLI process starts on the first send and can be resumed after a restart. Routines already drive this from the main process with no UI.<br>**Read first:** `apps/desktop/src/main/sessions/SessionManager.ts`, `apps/desktop/src/main/routines/RoutineService.ts` |
| Live state and events | Per session: a phase (`idle`, `running`, `requires_action`, `limited` and others), pending permission requests, queued messages, context use. Events stream from main to the renderer.<br>**Read first:** `packages/shared/src/models.ts` (`LiveSessionState`), `apps/desktop/src/main/services.ts` |
| An in-process MCP server | The agent browser: tools that run inside MuxCode's main process, declared to the CLI at `initialize`, with MuxCode answering every tool request and approval itself. Exercised against the real CLI on 2.1.273 in throwaway directories (TF §5.14, ten scenarios), and not re-run on the pinned 2.1.280.<br>**Read first:** `apps/desktop/src/main/browser/mcpServer.ts`, `apps/desktop/src/main/browser/browserTools.ts`, TF §5.14, ARCHITECTURE §5.19 |
| Worktrees | A session can start in its own git worktree on a new branch. This is opt-in and off by default. Worktrees the app created can be removed after you review what would go.<br>**Read first:** `apps/desktop/src/main/git/GitService.ts`, `CreateConversationOptions` in `packages/shared/src/ipc.ts` |
| Account data | Per-account 5-hour, weekly and per-model usage, availability, pure ranking helpers, and per-project lists of allowed accounts.<br>**Read first:** `apps/desktop/src/main/usage/UsageMonitor.ts`, `packages/shared/src/usage/rank.ts`, `packages/shared/src/accounts.ts` |
| Ways to reach a human | Permission cards, question cards (`AskUserQuestion`), plan cards, Mission Control's inbox (NEEDS YOU, oldest first, where those same cards are answered without opening the session, with the board one toggle away), macOS notifications with a Dock badge, and the phone's Approvals inbox. The CLI has no timeout on a permission request, so a session waiting on a card simply waits.<br>**Read first:** `apps/desktop/src/renderer/src/components/session/PermissionPrompt.tsx`, `apps/desktop/src/renderer/src/components/session/QuestionCard.tsx`, `packages/shared/src/transcript/mission.ts`, `apps/desktop/src/renderer/src/components/mission/inbox/inboxModel.ts` (ARCHITECTURE §6 "Mission Control inbox"), `apps/desktop/src/main/sessions/notifier.ts` |
| A scheduler | Routines start sessions from the main process on a clock, and skip (never move) a run whose account is limited or disconnected.<br>**Read first:** `apps/desktop/src/main/routines/RoutineService.ts`, `packages/shared/src/routines.ts` |
| Persistence | Every JSON store is written atomically with a migration hook. A `team.json` would sit beside `routines.json`. Team data belongs in the app's data folder, never in a Claude profile.<br>**Read first:** `apps/desktop/src/main/store/jsonStore.ts`, `apps/desktop/src/main/sessions/ConversationStore.ts` |
| A test story | A fake CLI, and a harness that builds two temporary profiles (a personal one and a Team one) plus a temporary git repository. The fake CLI can already script calls to the browser tools.<br>**Read first:** `apps/desktop/tests/fixtures/fake-claude.mjs`, `apps/desktop/tests/integration/sessions/harness.ts`, `apps/desktop/tests/integration/sessions/scripted-claude.mjs` |

Two of these rest on weaker evidence. The question card's answer path has only been exercised against the fake CLI (TF §5.5), and plan
cards are read from the CLI's code and not exercised live (TF §5.9). Anything that leans on either should be checked against the
pinned CLI first.

## What is missing

- **Roles, teams and tickets.** The domain model has none of them (a conversation has a title and nothing else that could name a role),
  `createServices` builds no team service, and the IPC contract has no team group.
- **Messaging between agents.** There is no tool, channel or address book. Nothing decides what happens when the target is busy,
  limited, archived, open in a terminal or crashed, and the message queue lives in memory only.
- **A global pause, and budgets.** Nothing pauses every session. The CLI has `--max-turns` and `--max-budget-usd` flags (TF §5.2),
  but MuxCode passes neither for a session. There is no cap on live CLI processes, and the cost of running many was not measured.
- **An unattended approver.** With several agents in the default mode, every tool call that the mode or an existing allow rule does not
  already cover waits for a person. The modes that avoid this are per session (`auto`, `dontAsk`, and Bypass, which needs the Settings
  switch), and no per-role rule engine exists.
- **A queue of questions with context.** A question from an agent appears in that agent's session and in Mission Control's inbox,
  which already answers it without opening the session, with what Claude last said and what the session has been doing. Nothing groups
  questions by role or ticket.
- **Send and await.** `send` returns when the message is written or queued, not when the turn ends, and the turn-result item carries
  no result text. A caller has to watch the session go idle and read the last assistant message itself.
- **Reviewing and merging a branch.** `GitService` has no base-to-branch diff, merge, rebase or push.
- **A general in-process tool hook.** The browser wiring in `SessionManager.ts` is spread over several places (`browserInit`, the
  `mcp_message` branch and the browser branch of `can_use_tool` in `onControlRequest`, the per-site approval state,
  `setBrowserProfile`). It is keyed on the single `BROWSER_MCP_SERVER` name, and any other kind of request from the CLI (another
  server, a hook callback, an elicitation) is answered with "MuxCode does not handle `<subtype>` requests".
- **An organisation check on messages.** The cross-organisation confirmation applies to switching accounts only.
- **A way to script the tools in tests.** The fake CLI only scripts calls to the browser tools.

## One possible design

This is one possible design, offered to be argued with. Read every statement below as a proposal.

- **A team layer above `SessionManager`, not inside it.** An `OrchestratorService` built in `createServices`, modelled on
  `RoutineService`, that owns roles, tickets and assignments. Every agent is an ordinary conversation, created and driven through
  `SessionManager`, so account handling, the environment recipe, permission modes and the one-writer rule stay where they are.
  Conversations that belong to a team would be tagged in main and hidden from the project groups, as routine runs are.
- **Team state under the app's data folder.** `team.json` for roles, tickets, assignments and conversation ids, through the existing
  JSON store. Messages and decisions go in a separate append-only log that agents cannot write to, because `activity.json` is a UI
  feed capped at 500 entries and the JSON store rewrites a whole file.
- **A team tool set as an in-process MCP server**, following the agent browser: for example `list_agents`, `send_message`,
  `ask_human`, `read_messages`, `list_tickets` and `update_ticket`, all running in the main process. The sender is taken from
  MuxCode's records, never from message text.
  - *Delivery has two shapes.* A reply to a `send_message` or `ask_human` call can return as that call's tool result. Waking an idle
    recipient needs a user turn through `SessionManager.send`, which is exactly the route that looks like a person typing. So a
    `read_messages` tool that the recipient polls is preferable, and a push should be clearly delimited text that names the sender and
    says it is not the user.
  - *Automatic allow.* Only read-only tools (`list_agents`, `list_tickets`) are candidates for an automatic allow, and it should key
    on the tool's origin (TF §5.6 recommends `mcp_server.source === 'sdk'`), not on the `mcp__<server>__` name prefix, which is only a
    name. Tools that send, write or ask (`send_message`, `update_ticket`, `ask_human`) would need a grant that you give when you set
    the team up: which role may message which, for that session only, in the way a per-site approval works for the browser. Whether
    that counts as human-granted is a maintainer decision.
- **Artefacts as files.** The PRD, the TDD and ticket bodies live as files in a shared folder, and messages point at them, instead of
  pasting long documents into a conversation.
- **Human gates through the existing cards.** A role asks with `AskUserQuestion`. The PRD or TDD can be gated by a plan-mode
  `ExitPlanMode` card. Answering it changes the session's mode, so approving it has to be a human act.
- **A pause gate below the team layer.** It refuses new sends, holds queues, interrupts running turns and records what was running so
  the team can resume. It lives with `SessionManager`, not in the orchestrator, so it still works if the orchestrator misbehaves. It
  needs a control on the Mac, and a decision on what a phone may do (see the last bullet).
- **One worktree per ticket** for engineers, with reviewers reading the branch. One writer per session is not one writer per working
  tree: two engineers in one checkout can overwrite each other.
- **Explicit account per role**, chosen by you when you set the team up, shown on every card, and stored as an account id.
- **Limits and budgets that ship with the step they limit** (see [the plan](#a-way-to-land-it-in-small-steps)): a cap on live agents, a
  hop counter and rate limit on messages, per-agent turn or budget caps, and a preflight that refuses to start a role on a limited or
  disconnected account.
- **Remote control.** By analogy with the rows that exist in the policy table: starting or restarting a team from a phone is `never`
  until a maintainer decides otherwise (REMOTE.md §10 rules out remotely-triggered unattended runs). Pause, stop all, read-only team
  status and answering a question are allowed, as stopping only makes things safer. Creating or editing a team is `never`, as
  `routines:create` and `routines:update` are today. Whether inter-agent traffic should reach the phone at all is open, because it
  would multiply the volume the event coalescer was tuned for.

## A way to land it in small steps

Each step should be useful on its own, so it can land without the ones after it. Every step updates ARCHITECTURE.md, DESIGN.md, the
mock backend, the remote policy table and the tests in the same pull request, as
[CONTRIBUTING.md](../CONTRIBUTING.md#3-contracts-live-in-the-docs-and-change-with-the-code) asks.

| Step | What lands | Useful without the later steps because |
|---|---|---|
| 1. Pause and ask (M) | A global pause (a menu item, a shortcut and a Mission Control action) that stops new sends, interrupts running turns, records what was running and lets you resume, kept in `SessionManager` so it does not depend on team code. Mission Control's inbox already answers pending cards from one queue without opening the session; what the team adds to it (and to the phone's Approvals inbox) is grouping by role and ticket. | Anyone running many sessions gets a stop control. |
| 2. A general in-process tool hook (M) | Make the browser-only wiring in `SessionManager.ts` host more than one in-process server, key approvals on the tool's origin, and give unknown in-process tools their own card wording and phone presentation. No behaviour change for the browser. First verify `mcp_server.source` on the pinned CLI with a live in-process tool call and record it in TF; it has so far been read only from the type declaration (TF §5.6 and the header). Until then the name check plus the real-tool-list check in ARCHITECTURE §5.19 is the guard. | It unblocks any future in-app tool, not only a team's. |
| 3. Messaging between sessions (L) | A team tool server with tools to list agents, send a message, ask a question and read messages. MuxCode relays it, labels the sender from its own records, refuses delivery to a limited, archived or terminal-held session with a clear result, applies the organisation check and the project's account list, and adds hop and rate limits, a cap on live agents, a persisted queue and an append-only log. The fake CLI gains the ability to script calls to any server's tools. | Two sessions you started by hand, on different accounts, can consult each other. |
| 4. Roles and templates (M) | Saved roles: model, effort, permission mode, the account you assign, a brief, and per-agent turn or budget caps (`--max-turns`, `--max-budget-usd`, TF §5.2). A saved role may not store Bypass; that mode is chosen for each launch, and only while the Settings switch is on. The route for the brief is [an open question](#open-design-questions). | The same saved setup is a session template, wanted anyway (see [Sessions, git, review and usage](../CONTRIBUTIONS.md#sessions-git-review-and-usage)). |
| 5. Tickets and a board (L) | A `Ticket` type in `packages/shared`, a persisted store, an IPC group with policy entries, a ticket board in Mission Control (a view beside its inbox and its board of sessions) and a read-only phone view. Assigning a ticket starts or feeds a session in its own worktree. | A board of work you hand to sessions yourself. |
| 6. Review and merge support (M) | A base-to-branch diff and a merge into an integration branch in `GitService`, never a push, and a review panel for a finished worktree. | It is the worktree review queue listed under [Sessions, git, review and usage](../CONTRIBUTIONS.md#sessions-git-review-and-usage). |
| 7. The pipeline (L) | An `OrchestratorService` that runs product manager, TDD, scrum master, engineers and reviewers, with human gates that are on at every stage by default (you may loosen a stage's gate, but no setting lets an agent answer a permission prompt for another), and standups built from the log. It also needs a small `awaitTurn` helper, since `send` does not wait for the turn to end. Off by default. | It is the team feature itself, so nothing comes after it. |

## Open design questions

1. **How do role instructions reach a session, given that MuxCode never sends a custom system prompt?** The options, none settled:
   - *The first user message.* It needs no contract change, and it survives a full-history fork. It does not survive a summary
     handoff, a clean handoff or clearing the context unless it is sent again, it probably competes with auto-compaction, and it
     looks like human input in the transcript.
   - *The `instructions` field of the team tool server's manifest.* The browser server already sets one in
     `sdkMcpServerManifests[...].initializeResult`. TF does not record that the CLI passes an in-process server's instructions to the
     model at all: it notes only an `mcp_instructions_delta` attachment on resume (TF §3.4), and that every spawn declares the
     servers again is inferred (TF §5.14, [I]). Whether the model receives and follows it, compared with a user turn, needs a check
     on the pinned CLI first. If it is delivered, it reaches the model's context alongside the system prompt, so keep it short and
     never put anything sensitive or per-user in it.
   - *Role files the CLI loads.* Listing commands and skills from an `--add-dir` folder was verified against the real CLI on 2.1.273
     (TF §5.6), but invoking them in a team session was not. No session caller passes `--add-dir` today, although `sessionArgs`
     already accepts `addDirs`, so the change is in the caller; the flag is not restored on resume. Files cannot be written into a
     profile MuxCode did not create, and files in the project pollute the user's repository; a roles folder in the app's data folder
     avoids both. Use a dedicated subfolder that holds role files only, and never pass the app's data folder itself, which holds the
     remote-control key store and the team log. Any folder passed with `--add-dir` becomes reachable by the agent's file tools.
   - *`appendSystemPrompt` in `initialize`, and the CLI's other routes to a prompt.* Not available without the maintainer. The README
     says MuxCode never sends a custom system prompt; CLAUDE.md and ARCHITECTURE §0 rule 5 forbid the `systemPrompt` key in
     `initialize`, and the guard in `ClaudeProcess` refuses only that key. None of them addresses `appendSystemPrompt`, which is typed
     in the wire model and never sent, so the code does not enforce what the README promises. The CLI also has
     `--append-system-prompt`, `--agent` and `--agents` flags (pinned 2.1.280 `--help`) and an `agents` initialize field (TF §5.6).
     None was exercised for this purpose, and each raises the same custom-system-prompt question. Using any of them would need the
     maintainer to amend the README, CLAUDE.md and ARCHITECTURE §0 first. Please do not build on them.
2. **Where does team state live?** Under the app's data folder is the working answer. The open part is the shared artefacts: in the
   project (versioned, but visible in the user's repository) or in the data folder (invisible to it).
3. **How is prompt injection between agents contained?** Treat every PRD, TDD, ticket and message as untrusted data written by a model
   that may have read something hostile. Starting rules: a closed, default-deny tool surface for agents, modelled on the phone's policy
   table; sender identity from MuxCode's records; no message carries an approval; a recipient's permission mode is its own; hop
   counters and rate limits; escape anything before it is displayed. [SECURITY.md](../SECURITY.md) puts prompt injection within
   permissions you granted out of scope, so the permission gates are the real control. It keeps in scope any case where MuxCode shows a
   request differently from what then runs, so sender spoofing, a card that answers the wrong request, and a message that smuggles an
   approval are MuxCode bugs, not model behaviour.
4. **How does a blocking "ask the human" work?** A tool call can wait as long as its configured timeout (TF §5.14: at least a second,
   about 27.8 hours by default), or the tool can return at once and deliver the answer later as a message. The browser server
   declares 120 seconds.
5. **What should "pause" mean?** Interrupt now, or let the current turn finish and then hold the queue. Both may be worth offering.
6. **How does a team make progress without a person at every tool call, without MuxCode approving on the person's behalf?** The
   per-role modes and their limits are described under [the constraints](#constraints-any-work-here-must-respect). Many agents in the
   default mode create approval fatigue, which pushes people towards Bypass. The answer is grouping and clarity, not an automatic
   approver.
7. **How many agents at once?** Every agent on an account draws on that account's one 5-hour window. No cap on live CLI processes
   exists, and the cost of many was not measured.
8. **Does the CLI already offer anything to use instead?** Its vocabulary includes an `in_process_teammate` task type, and
   `system/init` carries a `messaging_socket_path`. MuxCode deliberately drops the related environment variables (TF §1.5) and treats
   undocumented internals as a risk (TF §8.1). A short verification on the pinned CLI, recorded in TF, would settle whether either is
   usable. Until then, assume they are not.

## Constraints any work here must respect

Two kinds of constraint apply. Those marked *rule* already bind every change ([CLAUDE.md](../CLAUDE.md),
[CONTRIBUTING.md](../CONTRIBUTING.md), [docs/ARCHITECTURE.md](ARCHITECTURE.md) §0 and the README). Those marked *proposed* are
suggestions from this page that a maintainer has not confirmed.

**The hard rules, and what they mean for a team**

- *(rule)* **The hard rules** in [CLAUDE.md](../CLAUDE.md) and [CONTRIBUTING.md](../CONTRIBUTING.md#4-the-hard-rules) all apply. Four bite
  hardest here:
  - **Accounts by id, never by path.** A role maps to an account id. Every process starts through `SessionManager`, so the exact
    `configDir` is used, and no credential, environment variable or config path travels in a message, log or tool result.
  - **One live writer per session id.** All agent input and output goes through `SessionManager`, never a parallel `claude --resume`.
    If a person opens the Claude TUI on an agent's session, the orchestrator's send fails, and it must handle that.
  - **No writing into a profile MuxCode did not create.** Role files, skills and agent definitions cannot be installed into an
    imported profile.
  - **Placeholders, the fake CLI and the contracts.** Sample PRDs, tickets, mock teams and screenshots use Harbor, Tempo and
    `alex@example.com`. Tests use the fake CLI, temporary directories and a fake keychain. Team types go in `packages/shared`, every
    new IPC channel is classified in the remote policy, and a UI change ships a DESIGN.md section and a mock scenario. The other
    conventions in [CONTRIBUTING.md](../CONTRIBUTING.md#5-code-conventions) apply too.
- *(rule)* **Where team data goes.** At runtime, team data stays in the app's data folder. It leaves the Mac only through the CLI (as
  part of a conversation, to the recipient's account) and, for a paired phone, over the LAN under the remote policy. MuxCode itself
  sends it nowhere else.

**Accounts and Anthropic's terms**

- *(proposed)* **You assign accounts to roles, explicitly.** A team setup names the account for each role, you choose it, and it is
  visible on every card and on the board, as an account is on a routine. MuxCode does not pick the account that does the work by
  headroom. Usage and ranking data may help you choose. It does not choose for you. Splitting one workload across several of your own
  accounts to gain allowance is not a purpose of this feature. The team UI must not show pooled capacity, pre-select an account by
  headroom, or offer a bulk action that moves several roles to another account at once. Each move is one role, one confirmation.
- *(rule)* **Honour the project's allowed accounts** (ARCHITECTURE §0 rule 7).
- *(rule)* **A limit stops the role and asks you. It is never moved automatically.** Nothing fails over on its own today (README;
  ARCHITECTURE §0 rule 7; [REMOTE.md](REMOTE.md#10-anthropics-terms)). For a team, that means marking the role limited, holding
  what depends on it, notifying you, offering **Switch account** as one click through the existing handoff preview, and offering a
  resume at reset that you arm, on the same account. It does not mean a standing rule such as "if limited, use the next account",
  an automatic `continueOn`, a retry on another account, or placing agents by headroom. A "remember my answer" toggle is a standing
  rule, so treat it as automatic. Automatic failover, and any standing rule that moves work between accounts, is not wanted and is
  listed under [Parked](../CONTRIBUTIONS.md#parked-needs-a-maintainer-decision-first). Please do not start it.
- *(rule)* **Messages across accounts are cross-organisation data flows.** The README says moving a conversation between
  organisations sends its content to the other one, which is why MuxCode asks you to confirm. Today that check exists for account
  switching only, and nothing applies it to `conversations.send`. A messaging layer must apply the same organisation test and the
  project's account list to every cross-account delivery, and an agent must have no route to switch the confirmation off.
- *(proposed)* **Check the terms before unattended use.** Running several agents unattended, on one or several accounts, is not
  covered by the README's note on Anthropic's terms, and MuxCode makes no claim that it fits any plan. The Consumer Terms restrict
  automated access except where Anthropic explicitly permits it, and Team and Enterprise seats fall under the Commercial Terms and
  your organisation's own policies. Every account in a team must be one you own and do not share with anyone else. MuxCode is
  independent and not affiliated with or endorsed by Anthropic; nothing on this page speaks for Anthropic. Read the sources collected
  in [TF §8.2](technical-findings.md#82-policy-considerations-stated-neutrally-with-sources) and Anthropic's
  [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance), and check the terms that apply to you. This is
  not legal advice. Unattended team runs should be off by default, and any pull request that lands a team feature should add it to
  the list in the README's note on Anthropic's terms.
- *(rule)* **API keys are not a route inside MuxCode:** it has no API-key account and its rules forbid handling keys.

**Permissions, trust and control**

- *(rule)* **Permission prompts reach a human.** Every "allow" sent to a tool request comes from a person, with one exception: the
  agent browser auto-allows tools that touch no page content, and sites you approved for that session. That per-scope, human-granted,
  session-only allowance is the ceiling for any fast path. The agent browser is the only automatic allow today. A second one needs a
  maintainer's decision and an entry in the README's note on Anthropic's terms. The CLI has no timeout on a permission request, and
  that is correct: no auto-approve on a timer.
- *(proposed)* **Permission modes per role.** Each role starts with a permission mode you chose, never a silent default. Bypass stays
  behind the Settings switch, which is off by default (the launch flag MuxCode passes follows from it and is not a second
  confirmation), and no team-wide "run everything in Bypass" switch is acceptable. Never answer with a lasting permission rule
  ("Always allow"), because the CLI writes a lasting allow rule into settings (the account's, or the project's local settings).
  Approving a plan changes the session's mode, so it is a human act. The safer modes for unattended roles are the more restrictive
  ones: `dontAsk` denies whatever is not pre-approved. `AskUserQuestion` still asks under Bypass, Accept edits and Plan, while
  `dontAsk` denies it and `auto` may (TF §5.5).
- *(rule)* **A relayed card shows the true request** and which role, agent and account is asking, taken from MuxCode's own records and
  not from text an agent wrote. One answered card must never answer another.
- *(proposed)* **Untrusted content and the confused deputy.** A role's tools, permission mode and account are set by you and by
  nothing an agent writes. A message from a role that reads the web (an agent using the agent browser, whose Chrome profile is signed
  in to your tools) must not be able to steer a role in Auto or Bypass into acting for it. Prefer delivering messages as a tool
  result that the recipient asks for (an inbox tool) over pushing them as a user turn. Say in the pull request what a hostile message
  could achieve, and test it against the fake CLI.
- *(proposed)* **Budgets, a kill switch and an audit log are part of the feature, not an afterthought.** That means the global pause, a
  cap on live agents, message limits, per-agent turn or budget caps, and a preflight that refuses to start a role on a limited or
  disconnected account. None of these exists yet, and nothing in this repository promises them until they are built. The kill switch
  is independent of the team layer: it lives with `SessionManager`, so it still works if the orchestrator hangs or misbehaves. No
  agent can disable or delay it, and it is reachable from the Mac and from a phone (stopping only makes things safer). There are two
  levels: pause (hold queues, interrupt turns) and stop all (end the CLI processes). The team keeps an audit log that agents cannot
  write to. Each entry has a timestamp, the sender and recipient role and account id from MuxCode's records, the delivery outcome, and
  every approval or decision with who gave it (which surface, which person, or which permission mode). Content is size-capped, shown
  and deletable in Settings › Storage, and never leaves the machine except through the CLI and the paired phone under the remote
  policy.
- *(proposed)* **Standups are opt-in.** Each report is an automated model call on the account that runs it, the same exposure as a
  routine with a larger multiplier (see [How the team talks](#how-the-team-talks)). Build digests from the log where you can.
- *(proposed)* **A phone must not be able to create, edit, start or restart a team,** for the reason it cannot create a routine: it
  would keep running after the device was revoked. There is also no push, so a team paused on a question does not page the phone. The
  Approvals inbox shows it when the app is next opened.
- *(proposed)* **A pull request that lands messaging extends the scope list in [SECURITY.md](../SECURITY.md)** (sender spoofing, approval
  smuggling, hop-limit or pause bypass, team-log disclosure).

In short: the human assigns, the human approves, MuxCode records, and nothing moves between accounts without a click.
