# MuxCode

**Run Claude Code, Grok Build, GitHub Copilot and OpenAI Codex across several accounts. When one hits its usage limit, continue the same conversation on another.**

MuxCode is an open-source macOS app for people who use more than one Claude account, such as a personal Pro plan and a work Team seat,
and, beside them, xAI's Grok Build and the GitHub Copilot CLI. It drives the real `claude` CLI, one config directory per account, the real `grok` CLI, one Grok
home per account, and the real `copilot` CLI, one Copilot home per account, and builds a desktop workspace around them: projects, one inbox for everything that needs you, background agents, git,
a terminal, a browser for agents and a companion phone app.

> **Status:** early. macOS on Apple Silicon only. There are no pre-built releases yet, so you build it from source
> ([Getting started](#getting-started)).
>
> MuxCode is an independent project. It is not affiliated with or endorsed by Anthropic, xAI or GitHub. "Claude" and "Claude Code" are
> trademarks of Anthropic PBC, "Grok" is a trademark of xAI, "GitHub Copilot" is a trademark of GitHub, and "Codex" and "OpenAI" are trademarks of OpenAI, used here only to say what MuxCode runs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-session-limit-dark.png">
  <img src="docs/images/desktop-session-limit-light.png" alt="A MuxCode session in the middle of a conversation, with tool rows, an inline diff, a Changes panel with a commit box and a terminal. A banner at the top reads: claude-work isn't available for new requests. You can wait, or continue this session with another connected account. Buttons: Switch account, View account.">
</picture>

## Contents

- [Highlights](#highlights)
- [Feature tour](#feature-tour)
- [How it works](#how-it-works)
- [Privacy and security](#privacy-and-security)
- [A note on Anthropic's terms](#a-note-on-anthropics-terms)
- [Requirements](#requirements)
- [Getting started](#getting-started)
- [Building the app](#building-the-app)
- [The phone app](#the-phone-app)
- [Development](#development)
- [Project layout](#project-layout)
- [Documentation](#documentation)
- [Help build MuxCode](#help-build-muxcode)
- [Contributing](#contributing)
- [Security](#security)
- [Licence](#licence)

## Highlights

- **[Several accounts in one app.](#bring-the-accounts-you-already-have)** Each account is its own Claude Code config directory.
  MuxCode finds the ones you already use, and new ones sign in through Claude's own `claude auth login`.
- **[Continue on another account.](#continue-on-another-account)** When an account reaches its 5-hour or weekly limit, move the
  conversation to another account with its full history, an editable summary, or a clean start.
- **[Grok Build beside Claude.](#grok-build-sessions)** Add xAI Grok accounts with a device code and run native Grok sessions in the
  same workspace, with their weekly credits on the Accounts page.
- **[GitHub Copilot CLI beside them.](#github-copilot-cli)** Add a Copilot account with a GitHub device code and run `copilot` sessions in the same workspace. Copilot has no usage meter here.
- **[Usage you can see.](#bring-the-accounts-you-already-have)** 5-hour, weekly and per-model usage for every account, kept current
  without spending a model request.
- **[Mission Control.](#mission-control)** One keyboard-first queue of everything that needs you, across every project and
  account. Approve, answer, commit or continue on another account without opening the session.
- **[Background work in view.](#the-agents-view)** The Agents tab draws sub-agents and workflows as a live graph with a monitor for
  each agent at work, as an office at night, or as a list. You can open an agent's own transcript, and stop background work in a
  live chat session.
- **[Your phone, on your Wi-Fi.](#your-phone-on-your-wi-fi)** Watch sessions, answer approvals, send prompts and switch accounts
  from your phone. LAN-only and Noise-encrypted, with no relay and no cloud service.
- **[A full workspace.](#the-session-workspace)** Chat, Files, Git, Tasks, Terminal, Agents and Browser tabs, a ⌘K command palette,
  all six permission modes and scheduled routines.
- **[A browser you can use too.](#the-agent-browser)** The agent's Chrome, signed in to your tools, runs inside MuxCode: watch Claude
  work, or take over with tabs, an address bar, the mouse and the keyboard.
- **[Your credentials stay with Claude Code.](#privacy-and-security)** MuxCode never reads, stores or refreshes your tokens.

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
  <img src="docs/images/desktop-accounts.png" alt="The Accounts page: one row per account with status, 5-hour, weekly and model usage, MCP servers, sessions and projects, and a footer saying MuxCode never reads or displays tokens." width="100%">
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
  <img src="docs/images/desktop-handoff.png" alt="Continue this session with claude-client: options for full history (recommended), summary and start clean, the MCP servers that change with the account, the plan change, and a ticked cross-organisation confirmation." width="100%">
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

MuxCode also runs GitHub's Copilot CLI, the terminal coding agent (`copilot`), not IDE autocomplete. Install the CLI and MuxCode finds `copilot` on your login shell's `PATH`. Settings can point at a custom path, and `MUXCODE_COPILOT_BIN` overrides both. There is no tested-version warning: MuxCode has not captured a live signed-in `copilot` (see [`docs/technical-findings.md` §12](docs/technical-findings.md#12-github-copilot-cli-documentation-sourced)).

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
  <img src="docs/images/desktop-mission-control.png" alt="Mission Control's inbox: five sessions need you, a Bash request first, then an edit, a question, a usage limit and an error, above one ready to review, two running and one idle. The selected request, Berth allocator overhaul, shows what Claude last said, an Allow, Always allow and Deny card for npm run migrate:berths, a reply box that denies with a note, and the session's latest tool calls. The toolbar shows each account's 5-hour usage, and the status bar the keys." width="100%">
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
  <img src="docs/images/desktop-agents.png" alt="The Agents tab's graph: a lead session, then the workflow's Plan, Implement and Verify phases as columns. Agents at work are cards with live monitors, two of them showing the diff they are writing to src/lib/repeat.ts and one a search; queued agents are dashed, a failed typecheck is marked, and a timeline runs underneath." width="100%">
</p>

<p align="center">
  <img src="docs/images/desktop-agents-office.png" alt="The Agents tab's Office view: the same workflow as agents at desks in a dark office at night, lit by their monitors, with a city beyond the glass. Queued agents stand in beams of light, each agent has a tag with its task, state and time, and a strip at the bottom shows the three phases." width="100%">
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

There is no relay, no push and no phone notification: the phone has to be on the same Wi-Fi as the Mac, and it is connected only
while the app is on screen. A session that needs you while the app is closed simply waits, and shows up in Approvals when you next
open it. A terminal, files and git on the phone are not built yet.

<p align="center">
  <img src="docs/images/phone-sessions.png" alt="Phone, Sessions: an Awaiting you block above the project groups, with account badges." width="23%">
  <img src="docs/images/phone-transcript.png" alt="Phone, a session transcript with an edit, a diff and test output, model, effort and mode chips, and the composer." width="23%">
  <img src="docs/images/phone-approvals.png" alt="Phone, Approvals: a Bash request with Deny and Hold to run it, and a multiple-choice question card." width="23%">
  <img src="docs/images/phone-handoff.png" alt="Phone, Continue with work: full history, summary or start clean, and a notice that the conversation moves to Acme Ltd." width="23%">
</p>

To build it and pair it, see [The phone app](#the-phone-app).

### Switch from the keyboard

**⌘⇧A** opens the account switcher. Apply an account to this session (which opens the handoff screen), make it the project's
default, or use it for all new sessions. Each row shows availability and 5-hour and weekly usage, and the best candidate is
highlighted. **⌘K** opens the command palette: account, session, project and app commands, with their keyboard shortcuts where they
have one.

<p align="center">
  <img src="docs/images/desktop-account-switcher.png" alt="The account switcher: apply to this session, project default or all new sessions; accounts with 5-hour and weekly usage, MCP servers and Limited, Available or Disconnected status; a Continue here button." width="100%">
</p>

<p align="center">
  <img src="docs/images/desktop-command-palette.png" alt="The command palette with account and session commands, some with their keyboard shortcuts." width="60%">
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
  <img src="docs/images/desktop-home.png" alt="Home: a greeting, an availability notice, Continue where you left off project cards, recent projects, an accounts column and recent activity." width="100%">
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
  are recorded in [`docs/BUILD-NOTES.md` §1](docs/BUILD-NOTES.md#1-versions).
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
  [Project layout](#project-layout)).

Verified facts about the CLI's behaviour that these rules rest on are collected in
[`docs/technical-findings.md`](docs/technical-findings.md), and code comments cite them by section (TF x.y).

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
  device off at once. The threat model is in [`docs/REMOTE.md`](docs/REMOTE.md).
- **No personal data in this repository.** Placeholders (`alex@example.com`, Acme Ltd, `/Users/alex`, Harbor and Tempo, `claude-work`)
  stand in for real values. `npm run check:privacy` scans the working tree and the full git history for strings on your local
  denylist, home-directory paths, non-placeholder email addresses, unknown UUIDs and credential patterns. It reads text only, so
  screenshots are checked by hand.

To report a vulnerability, see [Security](#security).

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
[`docs/technical-findings.md` §8.2](docs/technical-findings.md#82-policy-considerations-stated-neutrally-with-sources). This is not
legal advice.

## Requirements

- **macOS on Apple Silicon (arm64).**
- **Node.js 22.22.2+, 24.15+ or 26+** (developed on 26.x) and **npm 11**.
- **Xcode Command Line Tools** (`xcode-select --install`): `postinstall` rebuilds the native `node-pty` module for Electron, and
  MuxCode's git features need a real git.
- **One or more Claude accounts.** You don't need to install Claude Code separately: `npm install` fetches the pinned CLI binary
  (see [BUILD-NOTES §1](docs/BUILD-NOTES.md#1-versions)). Settings › Claude Code can point MuxCode at a system install instead.
- **Optional:** Google Chrome 136+ for the agent browser, and the Claude in Chrome extension for Claude in Chrome. For Grok accounts,
  the Grok Build CLI (`npm i -g @xai-official/grok`; see [Grok Build sessions](#grok-build-sessions)).
- **For the phone app:** Xcode to build for iOS (plus an Apple account to install on a physical iPhone), or an Android SDK and JDK
  to build the Android APK. See [The phone app](#the-phone-app).

## Getting started

```bash
git clone https://github.com/Balanced02/muxcode.git
cd muxcode
npm install   # about 2.6 GB: Electron, the Claude Code binary and the Expo / React Native toolchain
npm run dev   # runs the desktop app with hot reload
```

On first launch MuxCode checks the Mac for Claude Code profiles you already use and asks which to import. Nothing is imported
until you confirm. Use **Add account** to sign in another account.

`npm run dev` suits UI work, but hot reload resets the renderer's state. To try real flows end to end, use a packaged build
([Building the app](#building-the-app)). For UI work without Electron, `npm run dev:web` serves the renderer in a plain browser on
the mock backend at `http://localhost:5174` (Vite prints the URL if that port is taken). Add a scenario to the route to see other states, for example
`http://localhost:5174/#/home?mock=limited` (other scenarios include `inbox`, `running`, `plan` and `onboarding`).

## Building the app

```bash
npm run dist
```

This writes `apps/desktop/dist/MuxCode-<version>-arm64.dmg`. Open the DMG and drag MuxCode to Applications. The app is **not
notarized**. After packing, a hook (`apps/desktop/build/sign.cjs`) code-signs it with the identity in `MUXCODE_SIGN_IDENTITY` if you
set one. Otherwise it uses your first "Developer ID Application" identity, then "Apple Development", and falls back to an ad-hoc
signature. macOS only delivers notifications from a signed app, and a stable identity keeps privacy permissions across rebuilds.

If macOS blocks the app on first launch, open **System Settings › Privacy & Security** and click **Open Anyway**. On macOS 15 and
later, right-click › Open no longer gets past Gatekeeper.

A packaged build embeds the Claude Code binary, which is © Anthropic PBC and not covered by the MIT licence. Don't redistribute the
DMG or the app, or attach it to issues or pull requests; build it yourself (see [Licence](#licence)).

## The phone app

The phone app lives in `apps/mobile` (Expo SDK 57, React Native). It is built for iPhone first, and it also builds as an Android APK
you can sideload. It isn't in any app store, and there is no TestFlight build, so you build it yourself.

```bash
npm run ios -w apps/mobile               # build and run on the iOS Simulator (needs Xcode)
npm run ios -w apps/mobile -- --device   # build and run on a connected iPhone (needs an Apple account for signing)
npm run android -w apps/mobile           # build and run on an Android emulator or device
npm run mobile                           # start the Expo dev server (Metro) on its own, for a build already installed
npm run apk -w apps/mobile               # Android release APK, for your own devices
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
  <img src="docs/images/phone-pairing.png" alt="Phone, pairing: six digits to type on the Mac to finish pairing." width="200">
</p>

The phone disconnects when it leaves the foreground and reconnects when you open it. If the Mac's address changes, the phone's
Settings lets you point it at the new one. The protocol, the capability model and the threat model are in
[`docs/REMOTE.md`](docs/REMOTE.md).

## Development

Run everything from the repository root; the scripts delegate to the right workspace.

```bash
npm run typecheck        # every workspace: desktop (node + web), mobile, protocol
npm test                 # vitest across desktop, mobile and protocol
npm run test:e2e         # builds, then runs Playwright journeys against the real app (fake CLI, temporary HOME)
npm run build            # electron-vite build
npm run dev:web          # the renderer alone, in a browser, on the mock backend
npm run check:native     # node-pty loads under Electron
npm run check:terminal   # the terminal resume and fork path through a real pty, against the fake CLI
npm run check:privacy    # scans the tree and the full history for personal data (needs a local denylist; see below)
npm run clean            # removes build output, packaged apps, the generated apps/mobile ios/ and android/, and test temp dirs
```

`check:privacy` refuses to run (exit 2) without a local, gitignored `.personal-denylist`. On a fresh clone run
`npm run check:privacy -- --allow-missing-denylist`, or create the file as
[CONTRIBUTING.md](CONTRIBUTING.md#1-no-personal-data-anywhere) describes.

At the time of writing `npm test` runs about 4,250 tests across desktop, mobile and protocol, and `test:e2e` runs a smoke test plus
21 journeys.

Tests never touch real profiles. They run against a fake CLI (`apps/desktop/tests/fixtures/fake-claude.mjs`) with temporary
`MUXCODE_HOME` and `MUXCODE_USER_DATA` directories and a fake keychain. Real-account tests live in `apps/desktop/tests/live` and run
only through `npm run test:live`, which runs real haiku turns on the accounts it finds (using your allowance; `MUXCODE_LIVE_SONNET=1`
adds two small Sonnet 5.5 turns, at extra-high effort with ultracode on a profile whose settings file turns it on) and deletes the scratch session files it created. Read CONTRIBUTING.md first.

## Project layout

```text
apps/desktop        the Electron app
  src/main            main process: CLI processes, accounts, usage, sessions, git, files, terminals, browser, remote
  src/preload         the window.mux bridge
  src/renderer        the React UI (and the mock backend in src/renderer/src/mock)
  tests               unit, integration, e2e (Playwright) and live tests, plus the fake CLI
apps/mobile         the Expo / React Native phone app
packages/shared     @muxcode/shared: domain types and pure logic shared by desktop and phone (no node or electron imports)
packages/protocol   @muxcode/protocol: the remote-control wire contract, the channel policy and the Noise handshakes
scripts             the privacy, native and terminal checks, and clean
docs                contracts, specs and verified CLI behaviour
```

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): the contracts, including domain types, the IPC API and module APIs.
- [`docs/DESIGN.md`](docs/DESIGN.md): the UI spec (dark-first, Geist Sans and Geist Mono), and the source of truth for the UI.
- [`docs/technical-findings.md`](docs/technical-findings.md): verified facts about the Claude Code CLI (keychain naming, the
  environment recipe, resume and fork, rate-limit frames, the control protocol), and in §10 the same for the Grok Build CLI 1.0.77
  (homes, ACP, sessions, permissions, billing).
- [`docs/REMOTE.md`](docs/REMOTE.md): the remote-control contract, covering the wire protocol, the policy and capabilities,
  pairing, the LAN transport and the threat model. Phases 0 to 5 are built, apart from the phone's offline cache and local notifications; the later phases are still open.
- [`docs/BUILD-NOTES.md`](docs/BUILD-NOTES.md): versions, including the pinned CLI, and build quirks.

## Help build MuxCode

MuxCode is early, and there is a lot to do. Code, design, documentation, testing and ideas are all welcome. You don't need a Claude
account for most of it, because the tests run against a fake CLI and the UI runs on a mock backend. [CONTRIBUTIONS.md](CONTRIBUTIONS.md)
lists what is wanted, what already exists to build on and where to start, and [CONTRIBUTING.md](CONTRIBUTING.md) is the how-to. For
anything larger than a small fix, open an issue with a short design note first.

### The big idea: a team of agents (not built)

The largest open idea is an orchestration layer for a whole team of agents. You hand a product manager agent a feature. It writes the
requirements, engineering writes the technical design, a scrum master turns that into tickets, engineers are started and assigned to
build them, and other engineers review the work. You can pause every session at any time so that the agents bring their questions back
to you, and between them the agents message, query and hold standups with one another, even when their sessions run on different
accounts. MuxCode would relay the messages without moving any credential, and each role would run on an account that you assign.

**None of this exists today, and there is no settled design.** [CONTRIBUTIONS.md](CONTRIBUTIONS.md#a-team-of-agents-not-built) has the
plan in small steps, each useful on its own, and [docs/TEAM-OF-AGENTS.md](docs/TEAM-OF-AGENTS.md) has the evidence, the open questions
and the constraints proposed for it: that you assign every account, that nothing moves work between accounts on its own, and that no
agent approves another agent's permission request. Running agents unattended, on one account or several, would be a use that
[the note on Anthropic's terms](#a-note-on-anthropics-terms) does not cover, so check those terms first.

### Also wanted

- **A release people can download,** without redistributing the Claude Code binary.
  [Distribution and platforms](CONTRIBUTIONS.md#distribution-and-platforms)
- **Windows, Linux and Intel Macs.** The repository has no record of a run there, so what breaks is unknown.
- **A fuller phone app:** an offline cache, notifications while connected, a usage screen, files, git, a terminal, and reaching your Mac
  away from home. [The phone](CONTRIBUTIONS.md#the-phone)
- **A review queue for session worktrees, and git push, pull request and CI status.**
  [Sessions, git, review and usage](CONTRIBUTIONS.md#sessions-git-review-and-usage)
- **Session templates, export and full-text search,** and usage history with forecasts and budgets.
- **Continuous integration, an accessibility audit and localisation.**
  [Quality, tooling and reach](CONTRIBUTIONS.md#quality-tooling-and-reach)

New here? Pick from the [good first contributions](CONTRIBUTIONS.md#good-first-contributions). Each has a "done when".

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and see [Help build MuxCode](#help-build-muxcode) for what is wanted. It covers setup, the checks to run, and the rules every
change follows: no personal data, tests that never touch real profiles, and contracts that change together with the code.

## Security

Please don't report vulnerabilities in public issues. Use GitHub's
[private vulnerability reporting](https://github.com/Balanced02/muxcode/security/advisories/new) instead. [SECURITY.md](SECURITY.md)
describes what is in scope.

## Licence

MuxCode is an independent project, not affiliated with or endorsed by Anthropic or xAI. It is [MIT licensed](LICENSE). Two things in a
build are not covered by that licence:

- **Claude Code itself.** `@anthropic-ai/claude-agent-sdk` brings the `claude` binary (© Anthropic PBC, all rights reserved), which
  `npm install` fetches for you and which a packaged build embeds. Its use is governed by
  [Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance), not by this licence, which grants no rights
  in it. Do not redistribute packaged builds (the `.dmg` or `.app`); build MuxCode from source.
- **Geist Sans and Geist Mono**, which arrive through npm under the [SIL Open Font License 1.1](https://openfontlicense.org/) and keep
  it wherever they are redistributed.

Other dependencies keep their own licences, as stated in their packages.
