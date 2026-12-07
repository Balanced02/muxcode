# MuxCode user guide

The [README](../README.md) is the short version. This guide covers each feature in detail, how MuxCode works, what it does and does
not touch on your Mac, and how to build and pair the phone app.

## Contents

- [Feature tour](#feature-tour)
  - [Bring the accounts you already have](#bring-the-accounts-you-already-have)
  - [Continue on another account](#continue-on-another-account)
  - [Grok Build sessions](#grok-build-sessions)
  - [OpenAI Codex CLI](#openai-codex-cli)
  - [GitHub Copilot CLI](#github-copilot-cli)
  - [Mission Control](#mission-control)
  - [The Agents view](#the-agents-view)
  - [Your phone, on your Wi-Fi](#your-phone-on-your-wi-fi)
  - [Switch from the keyboard](#switch-from-the-keyboard)
  - [The session workspace](#the-session-workspace)
  - [Home, projects and routines](#home-projects-and-routines)
  - [The agent browser](#the-agent-browser)
- [How it works](#how-it-works)
- [Privacy and security](#privacy-and-security)
- [A note on Anthropic's terms](#a-note-on-anthropics-terms)
- [The phone app](#the-phone-app)

## Feature tour

### Bring the accounts you already have

On first launch MuxCode checks this Mac, read-only. It looks for the default `~/.claude` profile, profiles your shell points at with
`CLAUDE_CONFIG_DIR` (aliases, functions and exports in your rc files), `~/.claude-*` directories, the matching Keychain items
(attributes only), your git identity and your recent repositories. You choose which profiles to import and what to call them.

To add an account, MuxCode creates a new profile directory and runs the unmodified `claude auth login` in it, so you sign in through
Claude's own flow in your browser. It can also add a shell alias such as `claude-work`, so the same profile works in your terminal.

The Accounts page shows each account's status, its 5-hour, weekly and per-model usage, its MCP servers, and how many sessions and
projects use it. Usage comes from zero-cost probes that make no model call, the CLI's own cached figures, and the rate-limit events
of running sessions.

<p align="center">
  <img src="images/desktop-accounts.png" alt="The Accounts page: one row per account with status, 5-hour, weekly and model usage, MCP servers, sessions and projects, and a footer saying MuxCode never reads or displays tokens." width="100%">
</p>

### Continue on another account

This is the reason MuxCode exists. When a session's account reaches a limit, a banner says when it resets and offers **Switch
account**. The handoff screen then shows what will change before anything moves: MCP servers that come and go with the account, a
different plan, a model the other account doesn't offer, and differences in settings, hooks and CLAUDE.md. You pick one of three
modes:

- **Full history.** The CLI forks the transcript into the other account's profile (`--resume … --fork-session`), and the original
  stays untouched. Recommended while the context is under 100k tokens.
- **Summary.** A fresh session starts from a handoff summary (objective, decisions, next steps, files, working-tree state). MuxCode
  builds it locally without a model call, and you can edit it before it is sent.
- **Start clean.** A new session in the same project. Nothing is sent until you type.

If MuxCode cannot show that both accounts belong to the same organisation, it asks you to confirm and names the organisation or
personal account that will receive the conversation (on by default; Settings › Safety). Switching is always your decision: nothing
fails over on its own. It works for chat sessions and for the Claude TUI running in MuxCode's terminal.

<p align="center">
  <img src="images/desktop-handoff.png" alt="Continue this session with claude-client: options for full history (recommended), summary and start clean, the MCP servers that change with the account, the plan change, and a ticked cross-organisation confirmation." width="100%">
</p>

### Grok Build sessions

MuxCode also runs xAI's Grok Build CLI. Install it (`npm i -g @xai-official/grok`) and MuxCode finds `grok` on your login shell's
`PATH`; Settings › Grok Build shows the binary and version in use, or takes a custom path. It was tested with Grok 1.0.77: another
version still runs, with a warning there.

- **Accounts.** Each Grok account is one Grok home (`GROK_HOME`). First launch (or **Add account › Import an existing Grok home…**, the
  same scan as Settings › About › Re-run setup) offers your signed-in `~/.grok`, checked only when you import it. **Add account › Grok account** runs grok's own `grok login --device-auth` in a new home MuxCode creates: the dialog shows
  the device code, and you confirm it at xAI in your browser. MuxCode never opens grok's `auth.json`.
- **Weekly credits.** A Grok account's usage is its weekly credit period, shown as a **Weekly credits** meter with its reset time and
  ranked like a weekly limit. It comes from grok's billing call, checked at most every 30 minutes and after each turn of a session.
- **Chat.** A session on a Grok account streams, queues, stops and resumes after a restart like a Claude one, with tool cards, diffs
  and permission cards (Deny ends Grok's turn; a note you type goes out as your next message). Its permission modes are Ask, and
  Bypass behind the same Settings opt-in. Grok runs with its Claude and Cursor compatibility off, so it never loads your
  `~/.claude` hooks, MCP servers, skills, rules or agents. Two things of `~/.claude` (and of a project's `.claude/`) Grok follows
  anyway: the permission rules (`permissions.allow`, `ask`, `deny`), which MuxCode doesn't read, so an allow rule there can approve a
  tool in a session shown as Ask, as it would in Claude Code; and `permissions.defaultMode`, which MuxCode does read: a bypass-like one
  refuses the start unless the session runs in Bypass, and another shows a warning chip in the session header. A top-level `CLAUDE.md`
  is read too.
- **Across providers.** Claude → Grok, Grok → Claude and Grok → Grok continue with a summary or a clean start. Full history moves only
  between Claude accounts. A move to the other provider always asks you to confirm that the conversation goes to xAI or Anthropic.
- **Images.** A Grok session takes the same image attachments as a Claude one (png, jpeg, gif, webp, heic, heif, avif, bmp, tiff): drop,
  pick, paste or @-mention. MuxCode sends each image to grok as an ACP image block. grok still advertises that its prompts take no
  images; the blocks are accepted anyway.
- **Not in this version:** the Accept edits, Plan, Auto and Don't ask modes, ultracode, Claude in Chrome, the agent browser,
  computer control, the Agents view of background work, routines, a Grok account as the default account, and the Grok TUI (no Grok
  TUI, no Claude TUI and no copyable resume command for a Grok session; its Terminal tab's shells export its account's `GROK_HOME`, so a
  `grok` you run there is on that account, and MuxCode can't see it as a second writer on the session).

### OpenAI Codex CLI

MuxCode also runs OpenAI's Codex CLI (`codex`). Install it (`npm install -g @openai/codex` or Homebrew), and MuxCode finds it.

- **Accounts.** Each Codex account is one Codex home (`CODEX_HOME`). Sign in through your browser from Add account, or with a device code. Device codes need "Enable device code sign-in for Codex" turned on in your ChatGPT security settings. The scan can offer `~/.codex`, which the ChatGPT app may also be using.
- **Chat.** A session runs through `codex app-server`. Model and effort changes apply on your next message. Ask and Bypass are the modes, and switching them restarts Codex. Images attach as on Claude.
- **Usage.** ChatGPT-plan accounts show their limit windows and rank for a switch like Claude ones. MuxCode never spends a rate-limit reset credit.
- **Across providers.** A move that involves Codex continues with a summary or a clean start, and asks you to confirm that the conversation goes to OpenAI.
- **Not in this version:** Accept edits, Plan, Auto and Don't ask modes, a Codex terminal session, routines, and Codex as the default account.

### GitHub Copilot CLI

MuxCode also runs GitHub's Copilot CLI, the terminal coding agent (`copilot`), not IDE autocomplete. Install the CLI and MuxCode finds `copilot` on your login shell's `PATH`. Settings can point at a custom path, and `MUXCODE_COPILOT_BIN` overrides both. There is no tested-version warning: MuxCode has not captured a live signed-in `copilot` (see [`docs/technical-findings.md` §12](technical-findings.md#12-github-copilot-cli-documentation-sourced)).

- **Accounts.** Each Copilot account is one Copilot home (`COPILOT_HOME`). The scan can offer `~/.copilot` when a `copilot` binary was resolved. It checks that the directory exists and does not open `config.json`. **Add account › Copilot account** runs `copilot login --device-code` in a new home MuxCode creates. You confirm the device code at `https://github.com/login/device`. There is no code to paste into MuxCode.
- **Chat.** A session is `copilot --acp --stdio`. It streams, queues, stops and resumes like a Claude one. Ask and Bypass are the permission modes, and Bypass still needs the Settings opt-in. Switching Ask and Bypass, or picking a model or an effort, restarts the process, because those are launch flags (`--allow-all`, `--model`, `--effort`). Images attach the same way as on Claude. Deny does not end the turn.
- **Across providers.** A move that involves Copilot continues with a summary or a clean start, and asks you to confirm that the conversation goes to GitHub. Full history moves only between Claude accounts. Copilot cannot rewrite the handoff summary.
- **Not in this version:** a usage meter (MuxCode does not invent credit windows for Copilot), Accept edits, Plan, Auto, Don't ask, ultracode, Claude in Chrome, the agent browser, computer control, the Agents view, routines, a Copilot account as the default account, and a terminal handover. The Terminal tab's shells can still export that account's `COPILOT_HOME`. The Copilot process MuxCode starts does not inherit `GH_TOKEN` or `GITHUB_TOKEN`. The sign-in process does, so `copilot login` can use them.

### Mission Control

**⌘O** opens an inbox of your sessions across every project and account, with whatever needs you at the top, so you can act on a
session without opening it. Permission requests, plans and questions come first, then usage limits, then errors, each oldest first;
below them are sessions ready to review, running and idle. The selected item fills the right side: what Claude last said, the
request itself, a reply box and what the session has been doing. The toolbar shows each account's 5-hour usage.

It is made for the keyboard. **j** and **k** move, **a** allows a request or approves a plan, **d** denies, the number keys answer a
question, **r** replies (or writes the note that goes with a denial), **c** goes to the commit box of a session with changes, and
**o** opens the session. A limited session can continue on another account or resume when its limit resets. Decision keys wait a
moment after a card appears and ignore key repeat, so a held key can't approve three things. Each decision moves the item to Cleared
today and selects the next one; **?** lists every key.

The board is one toggle away: every session in the columns Running, Awaiting you, Ready to review and Idle.

<p align="center">
  <img src="images/desktop-mission-control.png" alt="Mission Control's inbox: five sessions need you, a Bash request first, then an edit, a question, a usage limit and an error, above one ready to review, two running and one idle. The selected request, Berth allocator overhaul, shows what Claude last said, an Allow, Always allow and Deny card for npm run migrate:berths, a reply box that denies with a note, and the session's latest tool calls. The toolbar shows each account's 5-hour usage, and the status bar the keys." width="100%">
</p>

### The Agents view

**⌘6** shows a session's sub-agents, workflows and background tasks, live, in one of three views:

- **Graph**, the default: a workflow's phases as columns, each agent at work as a card with a small live monitor of what it is doing
  (the edit, the command's output, the test result), and a timeline underneath. Click a card for a full monitor with its activity
  feed and the agent's transcript.
- **Office**: the same agents at their desks in an office at night, lit by their monitors. Click a monitor to look over the agent's
  shoulder. It is 3D, loads only when you open it, and falls back to the graph on a Mac without hardware WebGL 2.
- **List**: every agent, workflow and task as a row with its type, model, elapsed time, tokens and tool uses.

Settings › Appearance picks the view a session opens with. An agent's own transcript is read-only, and in a live chat session you
can stop an agent (with a confirmation). A header pill and badges in the sidebar and in Mission Control show when background work is
still running after the main turn has finished.

<p align="center">
  <img src="images/desktop-agents.png" alt="The Agents tab's graph: a lead session, then the workflow's Plan, Implement and Verify phases as columns. Agents at work are cards with live monitors, two of them showing the diff they are writing to src/lib/repeat.ts and one a search; queued agents are dashed, a failed typecheck is marked, and a timeline runs underneath." width="100%">
</p>

<p align="center">
  <img src="images/desktop-agents-office.png" alt="The Agents tab's Office view: the same workflow as agents at desks in a dark office at night, lit by their monitors, with a city beyond the glass. Queued agents stand in beams of light, each agent has a tag with its task, state and time, and a strip at the bottom shows the three phases." width="100%">
</p>

### Your phone, on your Wi-Fi

The companion app pairs your phone with your Mac over the local network:

- **Sessions**, with everything waiting on you lifted to the top and the rest grouped by project.
- **Live transcripts** and a composer that can send, queue and interrupt, with `/` commands and `@` file mentions.
- **Approvals**: one inbox for every pending request across your sessions. Deny is one tap. Requests that run a command or write a
  file need a press-and-hold, then your phone's biometric check or passcode if it has one set up (one check lasts up to five
  minutes while the app stays open). That check is a speed bump for an unlocked phone; what a device may do is decided at the Mac.
- **Session controls**: sheets for the model, the effort and the permission mode.
- **Handoff**: continue on another account, with the Mac's own preview and the same organisation confirmation.

Remote control is off until you turn it on. A newly paired phone can read sessions, send prompts, answer requests and switch
accounts. Anything more (files and git, terminals, Bypass mode, lasting permission rules) is switched on per device at the Mac, for
eight hours at a time. Approving a request from the phone runs that command or edit on your Mac, so treat a paired phone like a key
to it: keep the terminal and Bypass capabilities off unless you are using them, and revoke a lost phone at the Mac.

There is no relay, no push and no phone notification: the phone has to be on the same Wi-Fi as the Mac, or, with **Settings › Remote
control › Reach over Tailscale** switched on, on the same tailnet (Tailscale on both devices; off by default). It is connected only
while the app is on screen. A session that needs you while the app is closed simply waits, and shows up in Approvals when you next
open it. A terminal, files and git on the phone are not built yet.

<p align="center">
  <img src="images/phone-sessions.png" alt="Phone, Sessions: an Awaiting you block above the project groups, with account badges." width="23%">
  <img src="images/phone-transcript.png" alt="Phone, a session transcript with an edit, a diff and test output, model, effort and mode chips, and the composer." width="23%">
  <img src="images/phone-approvals.png" alt="Phone, Approvals: a Bash request with Deny and Hold to run it, and a multiple-choice question card." width="23%">
  <img src="images/phone-handoff.png" alt="Phone, Continue with work: full history, summary or start clean, and a notice that the conversation moves to Acme Ltd." width="23%">
</p>

To build it and pair it, see [The phone app](#the-phone-app).

### Switch from the keyboard

**⌘⇧A** opens the account switcher. Apply an account to this session (which opens the handoff screen), make it the project's
default, or use it for all new sessions. Each row shows availability and 5-hour and weekly usage, and the best candidate is
highlighted. **⌘K** opens the command palette: account, session, project and app commands, with their keyboard shortcuts where they
have one.

<p align="center">
  <img src="images/desktop-account-switcher.png" alt="The account switcher: apply to this session, project default or all new sessions; accounts with 5-hour and weekly usage, MCP servers and Limited, Available or Disconnected status; a Continue here button." width="100%">
</p>

<p align="center">
  <img src="images/desktop-command-palette.png" alt="The command palette with account and session commands, some with their keyboard shortcuts." width="60%">
</p>

### The session workspace

The screenshot at the top of this page shows a session: Claude Code's conversation, with a workspace around it.

- **Transcript:** markdown, grouped tool rows, diffs for edits, Bash output, task checklists and screenshots from browser tools.
- **Composer:** `@` file mentions, attachments, the `/` menu with your project's own commands and skills, prompt history on ↑, and a
  queue while Claude works (⌘↵ interrupts and sends). The whole chat column takes a drop, including images dragged from a web page
  and pasted screenshots, and a key typed anywhere on the Chat tab lands in the composer.
- **Model and effort:** the model list comes from the account's CLI. Effort runs from Low to Max, plus Ultracode where the model
  supports it.
- **Permissions:** all six modes (Ask, Accept edits, Plan, Auto, Don't ask and Bypass). ⇧Tab cycles them as in the CLI; Don't ask
  is in the menu only. There are cards for tool approvals, plans and multiple-choice questions. Bypass is off until you enable it in
  Settings.
- **Tabs:** Files (a tree and a Monaco editor), Git (diffs and commits), Tasks, Terminal, Agents and Browser. The right panel holds
  the Changes list with a commit box, and docks for the terminal and the browser.
- **Terminal:** login shells that run with the session's account, and **Open session in Claude TUI** (it runs the interactive
  `claude` on the same session). Only one process writes a session at a time, whether it is the chat or the terminal.
- **Notifications:** macOS notifications, sounds and a Dock badge when a session needs you, finishes a turn or hits a limit.

### Home, projects and routines

Home picks up where you left off: your projects with their branch, uncommitted changes and accounts, notices when a default account
is limited or disconnected, git repositories found on this Mac, and recent activity. Drop a folder or paste a Git URL to add a
project. Each project can have its own default account and a list of the accounts allowed to run it.

**Routines** are saved prompts that run on a schedule (hourly, daily, weekdays, weekly or a cron expression) while MuxCode is open.
Each run starts a new session.

<p align="center">
  <img src="images/desktop-home.png" alt="Home: a greeting, an availability notice, Continue where you left off project cards, recent projects, an accounts column and recent activity." width="100%">
</p>

### The agent browser

MuxCode can give a session a Chrome of its own: a Chrome profile that MuxCode creates and only agents use. Sign in to your tools in
it once, and every session that uses the profile opens pages already signed in. Anything you sign in to in that profile, an agent
using it can act on, on the sites you approve. The browser tools (navigate, snapshot, click, type, screenshot and more) come from an
MCP server that runs inside MuxCode, and you approve each site once per session.

That Chrome runs without a window by default, and you use it inside MuxCode. The Browser tab (⌘7) and the dock (⌘⇧J) show the
session's pages at the panel's own size and sharpness, and take the mouse, the keyboard, the clipboard and page dialogs, with tabs,
back, forward, reload and an address bar. You and Claude share the pages: the view follows Claude from tab to tab until you use it,
the agent can't close a tab you opened, and on a site Claude may use it can read what you type there. For a site that refuses a
browser without a window, turn on **Show window** for that profile in Settings › Browser.

Separately, a per-session switch turns on Claude in Chrome (`--chrome`), so Claude can use your own Chrome through Anthropic's
extension; a chat session with an agent browser leaves it off, so Claude has one browser to use. The agent browser needs Google
Chrome 136 or later, and works in chat sessions but not in the Claude TUI.

## How it works

MuxCode is a GUI around the unmodified `claude` binary, not a reimplementation of it.

- **The CLI does the work.** Each chat session is a `claude` process that MuxCode drives over the CLI's stream-json control protocol
  (`ClaudeProcess`). `@anthropic-ai/claude-agent-sdk` provides only TypeScript types and the pinned CLI binary. The pinned versions
  are recorded in [`docs/BUILD-NOTES.md` §1](BUILD-NOTES.md#1-versions).
- **Sessions behave as they would in a terminal.** MuxCode never sends a custom system prompt: it refuses to send an `initialize`
  that carries one. Every session starts with an explicit `--permission-mode`. The CLI loads your CLAUDE.md files, settings, hooks,
  skills and MCP servers as usual, and the model list, slash commands and effort levels come from the CLI, not from MuxCode.
- **One environment recipe.** Every child process gets its environment from `buildChildEnv()`. It starts from your login shell's
  environment and drops every inherited `CLAUDE*`, `ANTHROPIC_*`, `GROK_*`, `XAI_*`, `GROVE_*` and `COPILOT_*` variable. It then sets
  `CLAUDE_CONFIG_DIR` (or, for a Grok account, `GROK_HOME`, or for a Copilot account, `COPILOT_HOME`) only for non-default accounts, passing the directory byte for byte. The
  default account leaves it unset, exactly as a plain `claude`, `grok` or `copilot` would.
- **Grok the same way.** A Grok session is the unmodified `grok agent --no-leader stdio`, driven over ACP (`GrokDriver`): never grok's
  TUI, never a system prompt of MuxCode's, and always an explicit approval mode.
- **Copilot the same way.** A Copilot session is the unmodified `copilot --acp --stdio`, driven over ACP (`CopilotDriver`): never a system prompt of MuxCode's. Model, effort and allow-all are launch flags.
- **One writer per session.** A Claude session is never written by two processes at once, across the chat and the terminal.
- **A narrow bridge.** The Electron main process owns everything that touches the system: CLI processes, accounts, Keychain checks,
  git, files, terminals, the agent browser and remote control. The sandboxed renderer reaches it only through a typed `window.mux`
  bridge. When that bridge is absent (in a plain browser) the renderer falls back to an in-memory mock, which is how the UI is
  developed and screenshotted. A paired phone calls the same API, narrowed by a policy table.
- **A monorepo.** The desktop app, the phone app and two shared pure-TypeScript packages live side by side (see
  [Project layout](../README.md#project-layout)).

Verified facts about the CLI's behaviour that these rules rest on are collected in
[`docs/technical-findings.md`](technical-findings.md), and code comments cite them by section (TF x.y).

## Privacy and security

- **MuxCode never reads, stores, logs or refreshes your OAuth tokens or API keys.** Sign-in always runs the provider's own CLI.
  - **Claude:** `claude auth login`. MuxCode opens its sign-in link in your browser and, if the automatic return doesn't work, passes
    the code you paste straight to the CLI without keeping it. The CLI exchanges it for tokens and stores them, and your credentials
    stay where Claude Code keeps them: normally the macOS Keychain, or a profile's own plaintext `.credentials.json`, which MuxCode
    checks for (and flags) but never opens. It checks `settings.json` only for whether an API key is set.
  - **Grok:** `grok login --device-auth`, in the sign-in dialog. You confirm the device code at xAI in your browser, and grok keeps
    the credentials in its home's `auth.json`. MuxCode only checks that `auth.json` exists, and never opens it, `mcp_credentials.json`
    or `logs/unified.jsonl` (an agent's Read monitor never shows them either).
  - **Copilot:** `copilot login --device-code`. You confirm the device code on GitHub. MuxCode does not open the Copilot home's `config.json`, `settings.json`, `session-state/` or `session-store.db`. The session process unsets `GH_TOKEN` and `GITHUB_TOKEN`. The sign-in process does not.
- **Access to Claude's Keychain items is attribute-only.** MuxCode checks whether they exist and never asks for a secret; a unit
  test fails if that code ever gains a flag that would read one. MuxCode's own remote-control keys are encrypted with Electron
  `safeStorage`.
- **Your existing profiles are left to the CLI.** MuxCode only logs out of or deletes profiles, Grok homes and Copilot homes it created. Removing an
  imported profile or home just makes MuxCode forget it. For a Copilot home that removal does not run `copilot logout` and does not read `config.json`. The only thing MuxCode deletes from an imported profile is a session you ask it to delete,
  from the session menu or from the review in Settings › Storage (which also lists sessions MuxCode never started). It deletes that
  session's own files, lists them before you confirm, and the deletion is permanent.
- **MCP servers are listed by name and status only.** MuxCode reads their config only to list server names; their environment,
  headers, arguments and URLs are never shown or sent anywhere.
- **No telemetry.** MuxCode sends no analytics and has no update check. Network traffic comes from the `claude` CLI, the `grok`
  CLI, git, Chrome and, if you turn it on, the LAN listener. What the `grok` CLI uploads beyond the conversation isn't known, so a
  Grok session never claims to be "Saved locally". Your own opt-outs hold for every grok MuxCode starts: `DISABLE_TELEMETRY=1`,
  `DISABLE_ERROR_REPORTING=1` and a `GROK_TELEMETRY_ENABLED` / `GROK_TELEMETRY_TRACE_UPLOAD` set to `false` in your shell.
- **A hardened Electron app.** The renderer runs sandboxed with context isolation and a strict content security policy. Main accepts
  IPC only from its own windows, and file and git calls stay inside known project folders.
- **Remote control is LAN-only and off by default.** The listener accepts only loopback and private or link-local addresses, and
  refuses connections that come from a web page. Pairing needs a six-digit code typed at the Mac. After that, every frame is
  encrypted and authenticated with Noise against keys pinned at pairing. Even with no extra capabilities, a paired phone can approve
  the tool requests Claude makes. Extra capabilities (files and git, terminals, Bypass mode, permission rules) are granted per
  device at the Mac and expire after eight hours. Sign-in, sign-out and pairing can never be reached from a phone, and Revoke cuts a
  device off at once. The threat model is in [`docs/REMOTE.md`](REMOTE.md).
- **No personal data in this repository.** Placeholders (`alex@example.com`, Acme Ltd, `/Users/alex`, Harbor and Tempo, `claude-work`)
  stand in for real values. `npm run check:privacy` scans the working tree and the full git history for strings on your local
  denylist, home-directory paths, non-placeholder email addresses, unknown UUIDs and credential patterns. It reads text only, so
  screenshots are checked by hand.

To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## A note on Anthropic's terms

MuxCode launches the unmodified `claude` binary, one account per config directory. Sign-in is Claude Code's own `claude auth login`
(see [Privacy and security](#privacy-and-security)), and MuxCode never reads, stores or refreshes your credentials. Moving a
conversation to another account is always something you start: nothing fails over on its own, and a routine whose account is
limited is skipped, not moved.

Claude Code's [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) says Anthropic does not permit
third-party developers to offer Claude.ai login in their own applications, or to route requests through Free, Pro or Max plan
credentials on behalf of their users. It also says this does not prevent an end user from signing in to the unmodified Claude Code
binary with their own subscription. MuxCode is built to stay within that second sentence. The same page says products built on the
Agent SDK should use API keys, though, and Anthropic has been quoted in the press saying that third-party harnesses using Claude
subscriptions are prohibited by its terms. Anthropic has not endorsed tools like this one, and where MuxCode falls is not settled.
Four parts of MuxCode are worth weighing against those terms:

- **Continuing on a second account.** The same page says advertised Pro and Max limits assume ordinary, individual usage of Claude
  Code. Continuing a conversation on a second account after the first reaches its limit is MuxCode's main feature, and it sits
  closest to that wording.
- **Work seats.** Claude Code is governed by the Consumer Terms for Free, Pro and Max plans and by the Commercial Terms for Team and
  Enterprise. A work seat is also subject to your organisation's own policies, and moving a conversation between organisations sends
  its content to the other one, which is why MuxCode asks you to confirm.
- **Routines.** They run saved prompts on a schedule while MuxCode is open, without you at the keyboard. The Consumer Terms restrict
  automated access except where Anthropic explicitly permits it, so check that scheduled runs fit your plan before you rely on them.
  A phone can't create or edit a routine.
- **Remote control.** It is a remote keyboard and screen for your own Mac, used from your own phone on your own network. No Claude
  credential or token crosses the wire, there is no relay or cloud service (the only listener is MuxCode's own, on your Mac), and it
  stays off until you turn it on. Handing someone your paired phone would mean sharing your account.

Using MuxCode with your accounts is your decision and your responsibility under Anthropic's terms. The sources are collected in
[`docs/technical-findings.md` §8.2](technical-findings.md#82-policy-considerations-stated-neutrally-with-sources). This is not
legal advice.

## The phone app

The phone app lives in `apps/mobile` (Expo SDK 57, React Native). It is built for iPhone and iPad, and it also builds as an Android APK
you can sideload. It isn't in any app store, and there is no TestFlight build, so you build it yourself.

On an iPad it has a tablet layout of its own rather than a phone's screen scaled up: a rail down the left instead of the tab bar, the
open session beside the sessions list, the Inbox's queue beside its card, and sheets as centred cards. It turns every way and works in
Split View, Slide Over and Stage Manager; a window narrower than 700 points gets the phone's layout.

```bash
npm run ios -w apps/mobile               # build and run on the iOS Simulator (needs Xcode)
npm run ios -w apps/mobile -- --device   # build and run on a connected iPhone (needs an Apple account for signing)
npm run android -w apps/mobile           # build and run on an Android emulator or device
npm run mobile                           # start the Expo dev server (Metro) on its own, for a build already installed
npm run apk -w apps/mobile               # Android release APK, for your own devices
npm run mobile:eas -- build --platform ios --profile preview   # an iPhone or iPad build from EAS, installed from a link
```

- `npm run ios` and `npm run android` make Debug builds that load their JavaScript from the Expo dev server on your Mac. For a phone
  you use without it, install a Release build: `npm run ios -w apps/mobile -- --configuration Release --device` (on Android, use
  the APK).
- If Xcode says `com.muxcode.remote` cannot be registered to your team, change `ios.bundleIdentifier` in
  `apps/mobile/app.config.ts` to one of your own, run `npm run mobile:prebuild` and build again. With a free Apple account the
  install expires after seven days.
- `ios/` and `android/` are generated from `apps/mobile/app.config.ts` and are not committed. `npm run mobile:prebuild` regenerates
  them.
- The APK is written to `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` and signed with Expo's debug keystore,
  so it is for your own devices only. Install it with `adb install -r <path>`.
- To install on an iPad or iPhone without Xcode and a cable, build it with EAS (`apps/mobile/eas.json`): sign in
  (`npm run mobile:eas -- login`), create the project on expo.dev (or with `-- init`, which creates it but cannot finish linking a
  dynamic config) and put its ID from expo.dev in `apps/mobile/eas.local.json` as `{ "projectId": "…" }` (gitignored), register the
  device (`-- device:create`, opened on the device), then build. EAS asks for
  your Apple Developer account and makes an ad hoc build for your registered devices. On the device, open the install link and turn on
  Settings › Privacy & Security › Developer Mode. The steps are in [docs/REMOTE.md](REMOTE.md) §7, "Building through EAS".

### Pair your phone

1. On the Mac, open **Settings › Remote control** and switch **Remote control** on. It is off by default and accepts connections
   only from your local network.
2. Click **Pair a device**. The Mac shows a QR code for 90 seconds.
3. Open MuxCode on your phone and scan the code, or paste the link from **Copy link** (the link is a one-time secret: don't paste
   it anywhere else). The phone shows six digits. On an iPhone, allow Local Network access when iOS asks. It asks only once, and a
   refusal looks like an unreachable Mac; turn it back on in the iPhone's Settings › Privacy & Security › Local Network.
4. Type the six digits on the Mac and confirm. The phone can now read your sessions, send prompts and answer requests (what you
   approve runs on the Mac). Use the same Settings page to allow more for that device, or to revoke it.

The phone and the Mac must be on the same Wi-Fi. Guest, hotel and café networks that keep devices apart, or a VPN on either device,
stop the phone reaching the Mac.

<p align="center">
  <img src="images/phone-pairing.png" alt="Phone, pairing: six digits to type on the Mac to finish pairing." width="200">
</p>

The phone disconnects when it leaves the foreground and reconnects when you open it. If the Mac's address changes, the phone's
Settings lets you point it at the new one. The protocol, the capability model and the threat model are in
[`docs/REMOTE.md`](REMOTE.md).
