# MuxCode — Design Guide

This document is the source of truth. It was drawn from a pencil.dev file (`designs/designs.pen`, kept outside the repo). **Variant A is the chosen direction.** Variants B and C are references,
and C's Mission Control board is also in scope. Every screen in the design file uses placeholder data: workspaces Harbor, Tempo, Lumen Studio
and Nimbus API; accounts `claude`, `claude-work`, `claude-client` and `claude-ops`; email addresses `@example.com`. Keep to that placeholder style
in mocks, tests and docs (see ARCHITECTURE §0 rule 9).

**Fonts differ from the .pen file.** The design file uses Inter and JetBrains Mono. MuxCode uses **Geist Sans** for UI text and
**Geist Mono** for code, paths, shortcuts, branch names, aliases and the terminal. Keep the design's sizes and weights, and swap the families.

## 0. Revisions that override the .pen file (owner feedback)

**R1: Claude Code-style navigation, no workspace selector.**
- **Title bar:** no workspace/branch selector in the middle, and no "Connected" status. It's a quiet 40 px drag region with:
  - left: traffic lights and a sidebar toggle;
  - centre: the current session title and project name in text-3 (e.g. `Carer home layout pass · Harbor`), or nothing;
  - right: a right-panel toggle and the ⌘K pill.
- **The UI says "Project", not "Workspace":** "New project", "Add project…", "Project default". The code type stays `Project`.
- **Sidebar** (see the reference below), top to bottom:
  1. A **New session** row (`+` icon, "New session", ⌘⇧N; it opens the New session popover for the current project) and a **Search** row (⌘F).
  2. **Project groups.** Header row: project name (12.5/500 text-3), collapsible. Hover actions: `+` (new session in this project), search/filter, and a sort/filter menu (recent / status / account). Right-click or `…` offers: Project settings (default account, allowed accounts), Reveal in Finder, Remove from MuxCode.
  3. **Session rows** under each group:
     - Leading status mark: grey dot = idle; green dot = running (subtle pulse); amber dot = awaiting you; amber hourglass = limited; branch icon (purple) = worktree session that is idle.
     - Title: 13 px, text when selected, text-2 otherwise, truncated with an ellipsis.
     - On the right, a small account monogram badge. Relative time replaces the badge on hover.
     - Selected row: `chrome-selected` fill (`surface-3` in dark), radius 8.
     - Groups show 8 sessions and then "Show N more".
  4. An **"Add project…"** row at the end of the list (also: drop a folder onto the sidebar).
  5. **Footer:** Accounts, Mission Control ⌘O, Settings ⌘,.
- **Session titles:**
  - Generated automatically: the CLI's `ai-title` for the session; before that exists, the first prompt trimmed to one line.
  - Renamable: double-click the title (sidebar row or session header), or choose Rename in the row's context menu. Enter saves; Esc cancels.
  - A user rename becomes a custom title that auto-titles never overwrite. It's persisted in MuxCode, and also written to the session through the CLI's `rename_session` control request when the session is live.
  - Context menu on a session row: Rename, Switch account… (⌘⇧A), Open in terminal, Copy resume command, Archive, Remove worktree… (only for a worktree MuxCode created), Remove from MuxCode (app record only; never deletes transcripts).
  - **Remove worktree…** opens a danger confirmation that names the folder and the branch that stays, then lists what is lost: "Uncommitted changes that are lost" and "Ignored files that are deleted too" (mono lists in a `surface-2` box, 160 px max, with counts). The action reads "Delete files and remove" when either list has entries, else "Remove worktree".
- **Reference pattern (placeholder names):**
  ```text
  Harbor                          +  ⌕  ⇅
    ● Carer home layout pass           CW
    ● Routine editor work              CL
    ⎇ Availability sync fix            CC
  Tempo                           +
    ⎇ PR review and merge preparation  CL
  ```

**R2: every pane is resizable.**
- **Sidebar:** width 200–420 px, default 248. Drag its right edge; double-click the edge to reset; dragging below 160 collapses it.
- **Right panel:** width 280–640 px, default 360. Drag its left edge; dragging below 220 hides it.
- **Right panel split** between Changes and the terminal dock: terminal height 120 px up to 75% of the panel, default 336. Drag the divider; double-click to reset; ⌘J toggles the dock.
- **Git tab and Files tab** (list | preview): list width 220–520, default 300.
- **Sizes persist per window** (localStorage, wrapped in try/catch).
- **Handle look:** a 1 px border line, with a 6 px invisible hit area and a `col-resize`/`row-resize` cursor. On hover or drag the line shows in `primary` at 40%. It is keyboard-accessible: focusable, with arrow keys moving it 10 px.
- **Size limits:** the main column is never narrower than 520 px. When the window shrinks, the right panel hides first, then the sidebar.

**R3: a clear way back from full-page views (Mission Control, Accounts, Settings).**
- **Keep the normal sidebar** on these routes (AppShell with the Sidebar and the same resizable width). The matching footer row (Mission Control / Accounts / Settings) shows as active, and clicking any session in the sidebar returns to it.
- **Add a back affordance** at the top-left of the page toolbar: a ghost button "← Back to <last session title>" (or "← Back to sessions" when there is no previous session). It returns to the previous route.
- **Keyboard:** ⌘O toggles Mission Control (from Mission Control it returns to the previous route). Esc returns to the previous route from Mission Control, Accounts and Settings when no overlay, input or menu is focused. ⌘[ is also "back".
- **Router:** keep a small back stack in `uiStore` (the last 20 routes). Opening a card or a session pushes; Back pops. It never pops into the onboarding route.

## 1. Where to look

PNG exports sit in `designs/exports/<variant>/<nodeId>.png` (gitignored, like the .pen file itself). Regenerate them from a local .pen if you have one.
To read exact spacing, colour or text from the file, use the pencil MCP tools **read-only**:
`mcp__pencil__execute` with `filePath: designs/designs.pen` and snippets like `Print(Get("<nodeId>", {depth: 3}))`, when a local copy of the file is present. Never modify the .pen file.

| Screen | Variant / node | Notes |
|---|---|---|
| **Active coding workspace** (main screen) | A `SrMh4` | Three panes. Chat transcript, tool summary rows, diff card, Changes + commit, terminal dock |
| **Account switcher** (⌘⇧A) | A `HvNQ4` | Modal over the workspace. "Apply to" segmented control, account rows, account actions, explanation footer |
| **Continue with another account** (handoff) | A `LRtDc` | Full-window step. From → to chips, handoff options, context checklist, editable summary |
| **Workspace home** + New session popover | A `J0H63` | Greeting, availability banner, workspaces, recent projects, drop zone; right column Accounts + Recent activity |
| **First launch: system discovery** | A `AmE5L`, C `mprF0` | Checklist of detected Claude Code, accounts, Git identity, recent repositories; "Advanced details" |
| **Command palette** (⌘K) | A `hDHZ0`, C `tuqlf` | Sections Accounts / Session / Workspaces, shortcut + meta on the right, footer hints |
| Import existing account | B `eXacd` | "We found an existing Claude account" + alias field |
| Connect more accounts / Name this account | B `ry65w`, B `GFAXV` | Alias examples chips: `claude`, `claude-work`, `claude-personal`, `claude-client` |
| Accounts (management) | C `GGacX` (table), B `SPkXQ` (row menu) | Columns Account, Status, MCP servers, Sessions, Projects, Actions |
| Session availability banner | B `smqda` | "This account isn't currently available for new requests" + Switch account / View account |
| Empty & error states | B `NR8vN` | No workspaces, no additional accounts, account disconnected |
| **Mission Control** | C `HnVxs` | Board: Running / Awaiting you / Ready to review / Idle |
| Component library | B `rWwdG`, B `k44rNO` | Reusable components (see §4) |

## 2. Tokens

The .pen file is dark, and dark is the default theme. The light theme is a first-class theme with its own values and a few light-only
treatments (see **Light theme** below the table); it is not an inversion of dark. Settings › Appearance offers System / Light / Dark, and the
palette's "Toggle theme" flips between light and dark (and saves that choice).

| Token | Dark (design) | Light | Use |
|---|---|---|---|
| `bg` | `#0D0E10` | `#FAFAF9` | window background, conversation canvas |
| `surface` | `#141518` | `#FFFFFF` | right panel, cards, home rail |
| `chrome` | `#141518` | `#F3F3F0` | title bar and sidebar (dark: same as `surface`) |
| `chrome-hover` / `chrome-selected` | `#1A1C20` / `#212328` | `#E9E9E5` / `#E3E3DE` | sidebar row hover / selected (dark: `surface-2` / `surface-3`) |
| `surface-2` | `#1A1C20` | `#F2F2EF` | inputs (dark), chips, buttons (secondary), hover fills |
| `surface-3` | `#212328` | `#E8E8E4` | hover/selected rows, pressed |
| `terminal-bg` | `#0A0B0D` | `#FBFBFA` | terminal dock |
| `border` | `#27292E` | `#E3E3DE` | panel dividers, card strokes |
| `border-soft` | `#1F2126` | `#EDEDEA` | row separators |
| `border-strong` / `input-border` | `#33363C` / `#3C4046` | `#D3D3CD` / `#C9C9C3` | modal and popover strokes / input and checkbox strokes |
| `text` | `#F3F3F2` | `#1B1B19` | primary text |
| `text-2` | `#96989D` | `#56575C` | secondary text, icons |
| `text-3` | `#6B6E74` | `#6C6D72` | tertiary text, meta, shortcuts |
| `text-4` | `#55585E` | `#848589` | shortcut glyphs, faint meta |
| `primary` | `#D97757` | `#C8643F` | primary buttons, Claude mark, focus ring, active tab underline |
| `primary-hover` / `primary-text` | `#E08565` / `#E09878` | `#D2714C` / `#A54C2B` | primary button hover / text in the primary hue |
| `primary-soft` | `#33201A` | `#FBEAE3` | primary badge background, recommended option background |
| `success` | `#4E9F72` | `#1F7A4A` | connected, added lines, passing |
| `warning` | `#C99A45` | `#8F6614` | awaiting you, paused, needs attention |
| `error` | `#D65C5C` | `#C23B3B` | removed lines, failures, disconnect |
| `purple` | `#8C7AE6` | `#6A55D0` | second account colour, running sessions |
| `blue` | `#5B8DEF` | `#2F6BD6` | links, info |
| scrim | `rgb(8 9 11 / .72)` | `rgb(20 20 18 / .16)` | behind modals |
| diff add bg | `#12261B`-ish (`success` at ~14%) | `success` at 12% over `terminal-bg`; row text `success-text` | diff rows |
| diff del bg | `#2A1414`-ish (`error` at ~14%) | `error` at 12% over `terminal-bg`; row text `error-text` | diff rows |

**Account colours**, assigned in order and stored per account: `primary #D97757` (CL), `purple #8C7AE6` (CW), `success #4E9F72` (CC),
`blue #5B8DEF` (CO), then `#C99A45`, `#D66BA0`. The account badge is a 2-letter uppercase monogram derived from the alias: `claude` → **CL**,
`claude-work` → **CW**, `claude-client` → **CC**, `claude-ops` → **CO**. For other aliases, use the first letters of the first two words, or the first
two letters of a single word. Monogram badges: 20–28 px rounded square (radius 6) or circle, 9–12 px 600-weight text on the account colour
at ~18% with a 1 px stroke of the account colour at ~45%. Inline alias tags (C): a 2 px coloured left bar, then the mono alias.

**Light theme.** The light theme uses one warm-neutral ramp (the stone family, which sits well with the clay primary) and these rules:
- **Frame:** the title bar and sidebar use the tinted `chrome` around a near-white canvas, like a macOS sidebar. Cards, the right panel and
  the home rail stay white. Chrome rows use `chrome-hover` / `chrome-selected`, because `surface-2` would vanish on the tint. Inputs placed on
  chrome (the ⌘K pill, the project filter) are white.
- **Contrast (WCAG AA):**
  - `text-2` is at least 5.6:1 and `text-3` at least 4.5:1 on white, `bg`, `chrome` and `surface-2`; `text-4` is at least 3.2:1.
  - Status colours are darkened to at least 4.5:1 on white, `bg` and `surface-2`, so a status badge or "2 uncommitted" passes as text.
  - Text in the primary hue (badge tone, kicker, toast action, links) uses `primary-text` (5.7:1). `primary` itself is 3.9:1 on white, so it
    is kept for fills and icons.
- **Primary button:** keeps the dark `#1C0E07` label (4.8:1). Its hover *lightens* to `#D2714C`, so the label never drops below 4.5:1.
- **Fills get darker on hover and press, never lighter:** `surface-2` → `surface-3`. A light-only `hover:` class fixes any spot where a dark
  rule would lighten, such as the advanced-details row and the alias example chips.
- **Controls:**
  - Inputs and selects are white, with a `border-strong` hairline that goes to `input-border` on hover. This keeps them apart from the grey
    secondary buttons. A disabled field goes back to `surface-2` with `text-2`, so a white box always means the field can be edited.
  - The selected segment of a segmented control is a raised white pill with a 1 px shadow.
  - An unchecked switch has a `border-strong` track and a white thumb with a shadow.
- **Account colours:** monograms mix a 14% tint (`--mux-account-fill-pct`) with text that takes the colour 36% toward black
  (`--mux-account-text-pct: 64%`). Every account colour reaches at least 5:1 at 8–12 px bold.
- **Elevation:** a light scrim (16%) with two-layer shadows: a 1 px contact shadow plus a soft warm drop.
  - Modal: `0 1px 3px /.08, 0 24px 64px -12px /.28`.
  - Popover: `0 1px 2px /.06, 0 12px 32px -10px /.2`.
- **Focus ring:** `primary` at 85% instead of 60%, which is at least 3:1 on white.
- **Warning outlines:** the disconnected-account row and ring use `warning` at 45% mixed into `border`, over `warning-soft`, instead of a
  heavy brown outline.

**Radii:** 6 (badges, chips, small controls), 8 (buttons, nav rows, account chip, palette rows), 9 (primary/secondary buttons in onboarding,
inputs), 10–12 (cards, modals, window). **Borders:** always 1 px.

## 3. Typography (Geist Sans / Geist Mono)

| Role | Size / weight | Colour |
|---|---|---|
| Onboarding and handoff title | 28–30 / 600 | text |
| Page title (Accounts, greeting) | 22–24 / 600 | text |
| Session title (header) | 13.5 / 600 | text |
| Transcript body | 13.5 / 400, line-height 1.55 | `#DCDDDE` (text at ~90%) |
| UI default (rows, buttons, inputs) | 13 / 500 | text or text-2 |
| Secondary line (email, detail) | 12 / 400 | text-2 |
| Section label (CONNECTED ACCOUNTS, ACCOUNT ACTIONS) | 10.5–11 / 600, uppercase, letter-spacing 0.06em | text-3 |
| Meta (message count, context, time) | 11–11.5 / 400 | text-3 |
| Mono: paths, aliases, branch, code, diffs, terminal | 11–11.5 / 400 (500 for emphasis) | text-2 / text |
| Shortcut hints (⌘K, ⌘⇧A) | Mono 10.5–11, in a 6-radius `surface-2` pill with a border | text-3 |

## 4. Components (from the design library)

- **TitleBar** (40 px, `chrome`, bottom border). *Superseded by R1: no workspace selector and no connection status.* Original design:
  - Traffic lights on the left, plus a sidebar toggle.
  - Centre: the **workspace selector** pill, with an account-coloured dot, the workspace name, `/`, the mono branch and a chevron.
  - Right: connection status (green dot, "Connected"), a divider, and a **⌘K** hint pill.
  - The whole bar is a drag region; controls are no-drag.
- **Button/Primary:** `primary` fill, dark `#1C0E07` text 13/600 (every Variant A screen in the .pen file; it also keeps contrast ≥ 4.5:1 on the light-theme primary, where white reaches 3.9:1), padding 9×16, radius 8, optional 14 px icon and trailing mono shortcut glyph (e.g. `⏎`, `⌘N`).
- **Button/Secondary (Outline):** `surface-2` fill, `border` stroke, text 13/500–600.
- **Button/Ghost:** transparent fill, text-2 13/600.
- **Badge/Status:** `surface-2`, padding 3×8, radius 6, 11/600 in the status colour ("Connected" success, "Disconnected" warning, "Available" text-3, "Current" primary).
- **Badge (soft):** `primary-soft` fill, 11/500 `primary` text, pill radius ("Recommended").
- **AccountChip:** `surface-2`, `border`, padding 6×10, radius 8, 8 px dot in the account colour, alias 13/500, chevron.
  - The header variant (**Session account**) shows the monogram badge, a tiny "Session account" label above the mono alias, the ⌘⇧A hint and up/down chevrons.
- **AccountLabel:** 7 px dot plus 12 px alias (text-2). Used in the composer footer ("● claude-work").
- **NavItem / SidebarNavRow:** 16 px icon, 13 px label, padding 8×10, radius 8. Selected row: `chrome-selected` fill (`surface-3` in dark), text colour, and a small leading status dot.
- **Session row (sidebar):**
  - Leading status icon: green dot = running; branch icon = idle with a worktree; amber `!` = awaiting you.
  - Title 13 px, truncated.
  - Trailing account monogram badge (16–18 px, 8–9 px text).
  - New session row: `+` icon, "New session", ⌘⇧N hint.
- **CheckRow / DiscoveryRow:**
  - 32 px icon tile (`surface-2`, radius 8).
  - Title 13/500–600, detail 12 text-2.
  - Right side: mono meta (version, email, count) plus a green "✓ Found" badge.
  - Rows are separated by `border-soft` inside a bordered card.
- **InputField:** label 12/500 text-2; box 38 px high, `surface-2`, `border`, radius 9, value 13/500. Focus: `primary` 1 px stroke.
- **AccountRow (switcher/palette):**
  - 28–32 px monogram, then alias (mono 13/600) with email (12 text-2) below.
  - An MCP chip: plug icon, "2 MCP" and mono server names in text-3.
  - Status text; for the current account, a primary-outlined "● Current" pill.
  - Hover or selected: `surface-2` fill plus a trailing "↵ Continue here" pill.
- **PaletteCommandRow:** 16 px icon, label 13/500, spacer, then meta in text-3 mono or a shortcut pill. Selected: `surface-2`/`surface-3` fill.
- **Chip:** pill, `surface-2` + `border`, 12 px icon + mono 11/500 text-2 (branch chips, file chips `CarerHome.tsx`).
- **Tool summary card (transcript):**
  - Bordered `surface`-ish card with one row per tool call: 14 px icon, tool name 12.5/600 (Read, Grep, Edit), then the mono target.
  - Right-aligned mono meta: "142 lines", "3 matches", "+18 −4" in success/error colours.
  - A check icon when the row is done, and a spinner while running.
- **Diff card:**
  - Header: file icon, mono path, `+18 −4`, copy button.
  - Body: mono 11.5, a line-number gutter, add/remove rows tinted success/error at ~14%, with `+`/`−` markers.
- **Task checklist (transcript + Tasks tab):**
  - 14 px checkbox icons: success-tinted check for done, a primary spinner for in progress, an empty box for pending.
  - Label 13 px. In-progress rows get a right-aligned "in progress" in `primary`.
- **Continuation divider:** a centred pill on a hairline, reading "⇄ Continued with `claude-work` · 18 min ago". The alias is mono, in the account colour.
- **Composer:**
  - `surface` card with `border`, radius 12.
  - Placeholder "Ask Claude to change something…" (13.5 text-3).
  - Footer: attach, `@` mention and image icons; mono `repo · branch`; spacer; the **permission mode chip**; `● claude-work` AccountLabel; a round 28 px `primary` send button with an up-arrow. While running it becomes a stop square; once something is typed, the up-arrow button (**Queue**) sits beside it again.
  - **"/" command menu (MuxCode addition; ARCHITECTURE §6, TF 5.6):** typing "/" at the start of the input opens a popover above the card, like
    the `@` file list (same surface, radius, 420 px): a "COMMANDS" header (10.5/600 caps text-3, a spinner while loading) and 32 px rows with
    `/name` in Geist Mono 12.5/500 text, the argument hint in mono 11 text-4 (at most 160 px), and the description in 11.5 text-3 truncated;
    the highlighted row gets `surface-hover`. The list scrolls past 300 px. Empty states: "No commands match “/x”", or "Commands appear once
    the session has started". Tab or ↵ completes the name ("/compact "); ↵ on a fully typed name sends it. `/model`, `/effort` and
    `/rename` with an argument change the session through MuxCode's own controls; `/clear` and `/exit` are not listed and are refused with a
    toast. Output of local commands (/context, /usage) appears in the transcript as info notes rendered as Markdown (small headings, bold, tables)
    in the note's muted tone. While the menu fades out it keeps its own content.
  - **Message queue (MuxCode addition; ARCHITECTURE §5.8 · §6):** while Claude works the placeholder reads "Claude is working — ↵ queues a
    message, ⌘↵ interrupts and sends". Queued messages sit above the attachments as compact rows (26 px, radius 7, dashed `border-strong`,
    `surface` fill — `surface-2` in light): a 11 px clock glyph (text-3) and "Queued" 10.5/500 text-3 — or a `primary` return glyph and
    "Next" for one that interrupted the turn — then the message in 12 text-2 truncated to one line, and 20 px ghost icon buttons: **Send now**
    (return glyph; only while a turn runs; interrupts it), **Edit** (pencil; back into the input) and **Remove** (x). ↑ in an empty input
    takes them all back for editing, and Stop puts them back into the input instead of sending them.
  - **Prompt history (MuxCode addition; ARCHITECTURE §5.18 · §6, TF 5.12):** like the Claude Code CLI, ↑ (or ⌃P) with the caret on the
    input's first row brings back the message sent before, with its attachment chips and the caret at the end; repeated ↑ walks older
    messages, this session's first, then the project's other sessions'. ↓ (or ⌃N) on the last row walks back, and past the newest the text
    that was typed before comes back. Inside a longer text the arrows move the caret as usual. Edits to a recalled message are kept while
    browsing. While a recalled message is shown unedited, the footer shows "History 3/12" after repo · branch (10.5 text-4, tabular
    figures) and the "/" and @ menus stay closed.
  - **Drag-to-upload (MuxCode addition; ARCHITECTURE §6):** dragging files over the card reveals a dashed `primary` drop zone filling it, with
    "Drop files to attach" (13 text-2) centred over a `surface-2` wash (~92% opacity; both themes). Dropped files become **attachment chips** under
    the textarea — the same chips `@`-mentions use (mono filename, an `x` to remove; an image gets the image glyph, as when picked) — de-duped
    against existing attachments. The overlay appears only for a file drag, never a text selection.
- **Permission mode chip** (MuxCode addition, composer footer left of the AccountLabel; ARCHITECTURE §6, TF 5.9):
  - `surface-2` + `border` pill, radius 6, a 12 px lucide icon plus the mode's short label 11/500 (icon + label from `permissionModes.MODE_META`).
  - Colour by mode: **Ask** (default) muted text-2; **Accept edits** / **Auto** / **Don't ask** in a `warning` tint; **Plan** in `purple`;
    **Bypass** in `error` with a `shield-off` icon.
  - Click opens a menu of all six modes, each a row with its title and one-line description; an unavailable mode is disabled with the reason
    ("Enable in Settings › Permissions" for Bypass; "Not available on this plan/model" for Auto).
  - **⇧Tab** while the composer has focus cycles the available modes (Ask → Accept edits → Plan → Bypass* → Auto*, skipping the two unless
    available; Don't ask is menu-only) with a small toast naming the new mode, exactly like the Claude Code TUI.
  - **Pending state (MuxCode addition; ARCHITECTURE §5.8 `permissionModePending`):** switching to **Bypass** mid-turn on a session that was
    not launched with the gate flag defers the restart to the next idle boundary, so the chip must not read as already switched. While the
    change is queued the chip keeps its optimistic mode label and colour but is subdued (reduced opacity) with a small 12 px clock/loader glyph
    left of the label and the tooltip "Starts when the current task finishes."; the transcript also gets an info note ("Bypass permissions will
    start when the current task finishes."). The pending look clears the moment the restart runs. The same applies to the bypass-off drop.
- **Model & effort popover** (MuxCode addition, the session-header model pill; ARCHITECTURE §5 header right · §6.1 · §5.8):
  - The header pill reads `<model> · <effort>` ("Opus (1M context) · High"), or just the model name when the model has no effort setting or
    nothing is chosen; a chevron opens the popover.
  - The popover lists the account's CLI models (name + description, the running model marked) and an **Effort control** — the levels the model
    accepts as a segmented row, the rest disabled with a reason tooltip, plus a **Default** option — with a one-line note under it (the level's
    description, or a warning when the org caps or the model lowers it).
  - **"Use a specific model…" row** (MuxCode addition, at the bottom of the model list): a row that reveals a small text input (radius 6,
    `surface-2` fill, `input-border` hairline, mono value) with the muted helper "e.g. claude-opus-4-8". A non-empty, trimmed id runs that model
    verbatim (`--model <id>`) — for a model the CLI accepts but does not advertise. The header pill then names that model: its catalog name when
    the list has that exact id ("Opus 4.8"), else the id as typed (`claude-opus-4-8`) — never a same-family entry such as "Opus (1M context)" —
    and no model row shows the check.
  - **Ultracode row** (below the Effort control): a toggle switch labelled **Ultracode** with the muted 11.5 caption "xhigh effort + workflow
    orchestration". On (`primary`) forces the Effort control to show xhigh; the row is **disabled** (dimmed, switch off) with the tooltip
    "Needs an xhigh-capable model" when the session's model is not xhigh-capable. Flipping it is optimistic; if the account lacks workflows or
    the model can't run it, a `warning` toast explains ("Ultracode needs workflows enabled and an xhigh-capable model on this account") and the
    switch falls back.
- **Usage popover** (MuxCode addition, on the composer account chip; ARCHITECTURE §6 · §5.8; like Claude Code `/usage`):
  - The composer account chip (the `● claude-work` AccountLabel) is a button; clicking it opens a popover anchored **above** the chip (fade +
    4 px rise, Esc closes, focus handling like the other popovers).
  - **Context window** row (only when a live session's window total is known): `787.6k / 1M (79%)` in mono, a thin `primary` progress bar on a
    `surface-2` track, and a muted 11.5 line "Compacts automatically at 92%".
  - **Plan usage limits · Max 20x** section (`{planLabel}` after the ·): one row per usage window (Session / Weekly / model windows) — the
    label, "Resets 3:45 PM" (or a relative time), the used % in mono, and a thin bar coloured like the Mission Control / limit-card meters
    (`warning` past the threshold).
  - Footer link "See detailed breakdown" opens the Accounts page for that account.
  - Tokens format as "787.6k / 1M"; reset and percentage formatting reuse the shared usage helpers (never re-implemented). Both themes, Geist,
    accessible (button + popover).
- **Toasts:** a 360 px stack at the top right, 136 px from the top (below the title bar, the session header with its Session account chip, and the session toolbar), newest last. They sit above dialogs but below menus, popovers and tooltips, so an open menu stays clickable while a notice shows. Never at the bottom: there they covered the composer's AccountLabel and Send / Stop (right panel hidden) or the terminal dock.
- **Narrow windows (the 1002 × 640 minimum):** a toolbar's primary action and a footer's alerts never scroll out of view. Mission Control's filter tabs scroll in their own group (faded edge) with shorter labels ("Awaiting", "Review"), and its footer drops the worktrees note, then shows one alert plus "+N more". Modals end 24 px above the window bottom (their middle scrolls). The handoff footer always shows why Continue is disabled.
- **Changes panel** (right, 360 px):
  - Header: "Changes", a count badge, total `+126 −14`, filter and refresh icons.
  - Rows: status letter tile (`M` warning, `A` success, `D` error, 16 px mono), mono path with the directory in text-3 and filename in text, and `+x −y` on the right.
  - Commit box: message input, then mono branch on the left and a "Commit N files" secondary button on the right.
  - The filter (All / Staged / Unstaged) belongs to the session's folder. A partly staged file is listed under both Staged and Unstaged; with Staged the button commits exactly what is staged (the rest of such a file stays an edit). The Git tab lists every file and its commit box always commits the listed files.
  - A commit git warned about (an embedded repository, an identity git made up) shows a warning toast "Git warned about this commit" with git's warnings as the detail. A failed commit (a hook) leaves the staging as it was.
  - A diff with no changed lines says what changed instead of "No changes": "Made executable (100644 → 100755)", "New empty file", "Deleted an empty file", "Renamed with no content changes".
- **Terminal dock:**
  - `terminal-bg` background.
  - Header: terminal icon, `zsh` label and mono workspace name in text-3; `+`, split, maximise and collapse icons.
  - Body: Geist Mono 11.5 with ANSI colours tuned to the tokens.
  - The dock starts its shell only once it stays on screen (a moment after the session opens), so clicking through sessions starts no shells; a shell of a session nobody shows or uses for 15 minutes is closed and a fresh one starts when the dock shows that session again.
- **Modal** (switcher, palette):
  - 620 px wide, `#191B1F` (elevated) with a `#33363C` stroke, radius 12, a large soft shadow, over a `rgb(8 9 11 / .72)` scrim (the .pen values).
  - Search header row: icon, 15 px input, and a context chip on the right.
  - Footer hint bar: `↑↓ Navigate`, `↵ Select`, `esc Close` in text-3 with small key pills.

## 5. Variant A layout (1440 × 900 reference; must work down to 1100 × 700)

```text
┌ TitleBar 40 ─────────────────────────────────────────────────────────────────────────────────────┐
├ Sidebar 248 ─────┬ Main (flex) ───────────────────────────────────────┬ Right panel 360 (toggle) ─┤
│ Search ⌘F   38   │ Header 52: title / meta · model · Session account   │ Changes header 40         │
│ Workspace groups │ Toolbar 36: Chat Files Git Tasks Agents Terminal·MCP│ File list (scroll)        │
│  sessions…       │ Conversation (scroll; padding 20×28; gap 22)        │ Commit box                │
│ + New session    │  max text width ~760                                │ Terminal dock (resizable) │
│ Footer: Accounts │ Composer ~96                                        │                           │
│         Settings │                                                     │                           │
└──────────────────┴─────────────────────────────────────────────────────┴───────────────────────────┘
```

- **Resizing:** follow R2. **Collapsing:** the sidebar collapses with the title-bar toggle. The right panel can be hidden (⌘⇧C) and hides automatically below 1180 px width.
- **Toolbar tabs:** 16 px icon + 13 px label; active tab gets a `surface-2` fill with text colour; counts sit in text-3 ("Git 9", "Tasks 3", "Agents 2"). The **Agents** tab (bot/workflow icon) sits between Tasks and Terminal; Terminal keeps ⌘5 and Agents is ⌘6. Its count is the running background-task count.
- **MCP indicator** (right of the toolbar): a plug icon, "3 MCP servers", "from claude-work" in text-3, and a chevron that opens a popover listing servers with status.
- **Browser chip** (MuxCode addition, left of the MCP indicator; §6.13, §6.14): an app-window icon, the label 11 (max 140, truncated), a 7 px status dot and a chevron, in the MCP indicator's 26 px outlined style. With an agent browser profile: the profile's 7 px colour dot and its name, the dot for its Chrome; otherwise "Chrome" while Claude in Chrome is on (the dot for its connection) or "Browser", dashed and muted, when both are off.
- **Agents pill** (MuxCode addition, left of the MCP indicator): shown whenever any non-ambient background task is running — a small `primary` spinner and mono "3 agents · 1 workflow" (TUI wording), even while the session's main phase is idle. Clicking it opens the Agents tab. Hidden when nothing runs. See §6.1.
- **Header right:** a model select pill showing the resolved display name from the session account's CLI model list ("Opus (1M context) ⌄"; the .pen file's "Opus 4.5" is a placeholder, never hardcoded), then the Session account chip.

## 6. Screen specs

### 6.1 Active coding workspace (A `SrMh4`)
- **Transcript:**
  - Assistant turns start with a 20 px Claude mark (primary asterisk tile, radius 6). User turns start with a 20 px monogram of the user's initial (from git `user.name`, else "Y").
  - No chat bubbles; turns are left-aligned blocks with gap 22.
  - Assistant text uses markdown: headings stay small (14/600), code spans are mono with a `surface-2` pill, and code blocks get the diff-card styling without +/−.
  - Tool calls in a turn group into one tool summary card. Edit/Write/MultiEdit also show a diff card, collapsed after 12 lines with "Show all".
  - Bash output shows in a mono block, max 12 lines with expand.
  - Subagent (Task/Agent) calls appear as a tool row that expands to nested rows.
  - Thinking appears as a collapsed "Thinking…" row in text-3.
  - TodoWrite/Task tool updates render as the task checklist, showing the latest state only.
  - User attachments and @-mentions render as file chips under the message.
  - A long conversation opens with its newest messages. At the top, after "Show N earlier messages" has revealed everything loaded, a pill "Load N earlier messages" (same style) fetches the previous page; the reader stays on the message they were reading.
  - Output Claude Code retracts (a refused response retried on another model) disappears, and a small info note says it was retried.
- **Continuation divider** wherever the session changed account (ARCHITECTURE: segments).
- **Permission request:** an inline card above the composer, styled like a tool card with a warning left bar.
  - Tool + target, then buttons **Allow** (primary), **Always allow** (secondary, only when suggestions exist) and **Deny** (ghost).
  - Hints: ↵ allow, esc deny.
- **Plan card (MuxCode addition; ARCHITECTURE §6, TF 5.9):** when the pending permission is an `ExitPlanMode` request, the prompt becomes a
  distinct plan card in `purple`/planMode rather than the generic tool prompt. It renders the plan markdown (from the assistant's last message,
  since the tool input carries no plan) and three actions, each with a keyboard shortcut: **Approve & auto-accept edits** (primary — switches the
  session to Accept edits), **Approve & ask before edits** (secondary — switches to Ask), and **Keep planning** (ghost — stays in Plan; a small
  field can carry feedback). The composer mode chip updates to the chosen mode once Claude acknowledges.
- **Question card (MuxCode addition; ARCHITECTURE §6, TF 5.5):** when Claude asks with AskUserQuestion, the prompt becomes a question card
  instead of Allow / Deny: the same card frame with a `primary` left stripe and a message-question glyph, the title "Claude has a question" (or
  "Claude has N questions"), then each question — its header as a small mono chip (10 text-3, `border`), the question in 12.5/500 text, "Choose
  any" (11 text-4) when several answers are allowed — followed by its options as full-width rows (radius 8, `border`; hover `surface-hover`):
  a 14 px round radio or rounded-square checkbox, the label 12.5/500 and its description 11.5 text-3. A chosen row gets a `primary` border, a
  faint `primary` wash and a filled `primary` control with a check. Under the options, a 32 px "Other…" field (radius 8) takes a free-text
  answer. The body scrolls past 380 px. Actions: **Submit answers** (primary, ↵; disabled until something is answered) and **Skip** (ghost,
  esc — Claude is told no answer was given).
- **Bypass confirmation (MuxCode addition):** the first time a session switches to **Bypass** (once the setting allows it) a confirmation dialog
  appears — an `error`-toned warning "Claude will run tools and edit files without asking", a **Turn on Bypass** primary, a Cancel, and a
  "Don't ask again" checkbox. The mode only changes after confirming (a session restart may follow, shown as the normal starting state).
- **Mode badges (MuxCode addition):** the session header shows a subtle badge when the session runs in **Bypass** (`error` tint, `shield-off`) or
  **Plan** (`purple`); the same badge appears on the sidebar Session row and the Mission Control card (see §6.8). Other modes show only the
  composer chip.
- **Availability banner** (B `smqda` style):
  - Pinned under the toolbar when the session account is limited or disconnected, with an hourglass icon.
  - Title: "claude-work isn't available for new requests".
  - Detail: "Session limit resets at 3:45 PM (in 1h 12m). You can wait, or continue this session with another connected account."
  - Buttons: **Switch account** (secondary; opens the switcher) and **View account**, plus a dismiss ×.
  - When the account is disconnected, the button is "Reconnect".
- **Agents tab (background work — MuxCode addition, not in the .pen file; ARCHITECTURE §5.8 / §6, TF 5.8):** the ⌘6 tab that lists this
  session's sub-agents, workflows and background tasks (live frames merged with the on-disk journals). Two groups: **Running** and
  **Finished** (collapsed, newest activity first). Reuses the transcript/tool-card vocabulary from this section; ambient tasks are hidden.
  - **Agent row:** a kind icon (bot for an agent, workflow glyph, terminal for a shell, radar for a monitor, cloud for a remote/cloud agent),
    the title, then a mono meta line in text-3 (`agentType · model · elapsed · tokens · tool uses`), a last-activity line in text-2, and a
    branch **Chip** when the agent runs in a worktree (opens Git/Files at that path). A running row shows the `primary` spinner; a finished
    row a success check, a failed row an `error` mark, a stopped/`ended` row a muted dot.
  - **Stop** (secondary, live chat sessions only) sits on a running row and confirms before sending `stopBackgroundTask`. Terminal/external
    (disk-only) rows have no Stop and read "stop from the terminal with /tasks" in text-3; an `ended` row reads "Ended (process exited)".
  - **Workflow row:** the `name`, its description, and mono "12/20 agents · 3 running". It expands to the phase list (each a small header with
    its title/detail), then the workflow's agent rows with **state dots**: queued (text-3 hollow), running (`primary` spinner), done
    (`success`), cached (text-3 "cached" tag), error (`error`). A workflow may show compact phase progress inline in the transcript too.
  - **Transcript drawer:** clicking an agent (standalone or workflow) row opens a **read-only** drawer over the main column that renders that
    agent's transcript with the existing ChatItem components (`agentTranscript`, paged/capped, no composer). It never opens a notification
    `output_file`.
  - The chat **tool card** for an `Agent`/`Workflow` call whose result is `async_launched` reads "Running in background" with the spinner
    (instead of a done check) until its task completes.
- **Running-agents indicator (Mission Control card + sidebar Session row):** when `SessionSummary.backgroundTasks.running > 0`, a small
  bot/workflow icon + count (e.g. "◐ 3") next to the status, and the activity line may read "3 agents running" / "workflow Verify 12/20". A
  session with running background work reads as **running** even when its main turn is idle (ARCHITECTURE §3 mission rule).

### 6.2 Account switcher (A `HvNQ4`, ⌘⇧A)
- **Search header:** "Search accounts for this session…", with a chip on the right showing the session title.
- **"Apply to" segmented control:**
  - **This session** leads into the handoff screen.
  - **Workspace default** sets the project's default account.
  - **All new sessions** sets the global default.
  - Right: "3 other sessions keep their own".
- **CONNECTED ACCOUNTS:** one AccountRow per account.
  - Status is "Current", "Available", "Limited · resets 3:45 PM" (warning) or "Disconnected" (warning).
  - Also shows compact usage in mono text-3: `5h 12% · wk 40%` (MuxCode addition, same style as the MCP chip).
  - Limited or disconnected rows are dimmed and not selectable for "This session" (still selectable for defaults).
- **ACCOUNT ACTIONS:** Connect another account…, Rename alias for <current>, Set default account for this workspace.
- **Info footer:** an ⓘ line explaining what stays and what changes, e.g. "Use claude for this session only. Repository, branch, files and local transcript stay here. claude connects its own MCP servers (linear, github). Other sessions in Harbor keep the account they already use."
- **Footer hints:** ↑↓ Navigate · ↵ Select · esc Close.

### 6.3 Continue with another account (A `LRtDc`)
- **Header:** chips `CW claude-work / Ending session` → `CL claude / alex@example.com`.
- **Title:** "Continue this session with claude". The paragraph below explains that workspace, repo and local context stay.
- **MCP line:** "MCP servers change with the account", then the old list → new list, in mono.
- **Options** (radio cards; the recommended one gets a soft `primary` background and a **Recommended** badge):
  1. **Continue with full history** (MuxCode addition). The new account resumes the complete conversation. Recommended when context is under 100k tokens. Detail: "Slower first reply: ~38k tokens of context are rebuilt on claude."
  2. **Continue with summary.** Starts a fresh Claude session using a compact summary of the current work. Recommended at 100k tokens or more.
  3. **Start clean.** Keeps the repository open, but doesn't pass any previous conversation context.
- **"Context being carried forward"** (collapsible card, "6 of 6 included"):
  - Left: checklist of Current objective, Conversation summary (`14 messages → 280 words`), Files referenced, Working tree state, Recent decisions, Pending tasks.
  - Right: **Handoff summary** marked "editable", with a Regenerate button. It's a mono-labelled sectioned editor: PROJECT / OBJECTIVE / DECISIONS / NEXT.
  - The card only shows for the summary option; for full history, show a compact line instead.
- **Cross-organisation notice**, when moving between a personal and an organisation account: a warning-tinted row with a checkbox, "I understand this conversation's history is sent to <organisation>". It is required before continuing.
- **Footer bar:** 🛡 "Accounts stay separate. Credentials are never shared or displayed." on the left; **Cancel** and **Continue as claude ↵** (primary) on the right.

### 6.4 Workspace home (A `J0H63`)
- **Top:** sidebar header shows the user (from git name) and "N accounts connected". Main area: greeting "Good morning, <first name>" (from git `user.name`; fall back to "Welcome back"), with a subline "Three workspaces open. Last session 18 minutes ago as claude-work." and a **New workspace ⌘N** primary button.
- **Availability banner** when any default account is limited.
- **Workspaces list** (bordered rows):
  - Name, mono path, branch, `6 uncommitted` in warning.
  - "4 sessions" with account monograms, a running-timer icon, last activity time, and a chevron.
- **Recent projects** (title "~/Projects" on the right): mono name, mono branch, last commit subject, time. Clicking one opens it as a workspace.
- **Drop zone:** dashed border, "Drop a folder here to add a project" (R1), "or paste a Git URL with ⌘V".
- **Right column (300):**
  - **Accounts:** monogram, mono alias, email, status line "Connected · 3 workspaces", a coloured status dot, and a "+ Connect another account" row.
  - **Recent activity:** icon + text + time, e.g. "Switched Harbor to claude-work", "Summarised session for handoff", "Committed 4 files on feat/routines", "Connected claude-client", "Created workspace Lumen Studio".
- **New session popover** (anchored to "New session"):
  - Title "New session in Harbor · ~/Projects/harbor" and a Session name input.
  - **Worktree:** checkbox "Create git worktree", then a mono branch input `session/<slug>` with "from main" on the right.
  - **Account for this session:** a select showing monogram, alias and "2 MCP servers · linear, github".
  - Info: "Sessions in the same project can run on different accounts. MCP servers come from the account you pick here."
  - Buttons: Cancel and **Create session ⌘↵**.

### 6.5 First launch (A `AmE5L`)
- **Header:** a centred column 680 px wide, starting with a 44 px primary-soft tile holding the Claude mark. Title "Let's set up MuxCode" (R1 rewords the .pen's "Let's set up your workspace"). Paragraph "We checked this machine for an existing Claude Code configuration, your Claude accounts, Git and recent projects. Everything below stays local."
- **CheckRows:**
  - **Claude Code:** version + path.
  - **Claude accounts:** one row per detected account, with the email, "default profile" or "alias claude-work in ~/.zshrc", and a Found or Needs sign-in badge.
  - **Git:** identity.
  - **Projects:** "14 in ~/Projects".
  - A final row: "› Show advanced details" (config paths, versions, shell environment).
- **Buttons:** **Continue ↵** and **Review detected setup**. On the right, 🔒 "Credentials stay in the macOS Keychain, managed by Claude Code".
- **Next step (B `eXacd`):** each detected account, with the alias field prefilled (`claude`, `claude-work`), an Import toggle, and **Use these accounts**.
- **Then (B `ry65w`):** Connect more accounts — the list of connected accounts plus "Add account", which opens the OAuth sign-in dialog and then Name this account (B `GFAXV`). The name step shows alias example chips and an optional "Add `claude-client` alias to ~/.zshrc" checkbox with a mono preview of the line.
- **The flow waits for the user.** No background event or timer moves a step on or closes the dialog; a background click does not dismiss Name this account. Its footer reads "You can rename it later in Accounts." with **Skip** (keeps the proposed alias; Esc does the same) and **Add account**.
- **Resume.** A reload keeps the current step, the scan and the edited aliases. If the app reloads, crashes or restarts after a sign-in but before Name this account was answered, onboarding reopens that step for the account (after onboarding: a banner on Accounts, see §6.7).

### 6.6 Command palette (A `hDHZ0`, ⌘K)
- **Search input.** A context chip on the right shows the session title and account.
- **Sections:**
  - **ACCOUNTS:** Switch account for this session ⌘⇧A (meta `claude-work → claude`); Continue session with another account (meta "carries local context"); Add Claude account ("OAuth"); Rename account alias.
  - **SESSION:** New session in <workspace> ⌘⇧N; Summarise this session for handoff (`14 messages`); Open terminal ⌘J; Show git changes (`6 files`); Commit changes; Permission mode: <label> (one per available mode, meta the current mode); Cycle permission mode ⇧⇥; Stop / Interrupt.
  - **WORKSPACES:** Open workspace — <name> (mono path); New workspace ⌘N; Mission Control ⌘O.
  - **APP:** Accounts, Settings ⌘,, Toggle theme.
- **Footer:** "✱ 10 commands" on the left; on the right "↵ Run", "⌘↵ Run in new session" and "esc Close".

### 6.7 Accounts (C `GGacX` + B `SPkXQ`)
- **Header:** "Accounts" with "4 connected · 1 needs attention" and **+ Add account**.
- **Table columns:**
  - **Account:** monogram, mono alias, star when it's the default for new sessions, email.
  - **Status** badge: Connected / Limited · resets 3:45 PM / Disconnected.
  - **Usage:** mono `5h 12% · wk 40%` with tiny bars (MuxCode addition).
  - **MCP servers:** mono chips, "+N" overflow.
  - **Sessions** count and **Projects** count.
  - **Actions:** rename ✎, reconnect ↻ (warning colour when disconnected), set default ☆, disconnect ⎋.
- **Row menu:** Rename alias, Add shell alias… (only for a profile without a shell alias that is not the default profile: a confirmation with the mono line that is appended and the rc file; disabled when the alias is already defined), Reconnect, Set as default for workspace, Disconnect (error colour).
- **Unnamed account banner** (MuxCode addition): an account connected by a sign-in whose Name this account step was interrupted shows an info banner above the table, "claude-2 hasn't been named yet", with **Name `claude-2`**, which opens the sign-in dialog directly at Name this account.
  - Disconnect on an **imported** profile only removes it from MuxCode, never logs it out.
  - On an app-created account it logs out and deletes the config dir after a typed confirmation.
- **Footer:** 🔒 "Credentials are stored in the macOS Keychain by Claude Code. MuxCode never reads or displays tokens."

### 6.8 Mission Control (C `HnVxs`, ⌘O)
- **Top bar:** filter tabs All / Running / Awaiting you / Ready to review / Idle, each with a count. On the right, "Group by status ⌄" and **+ New session ⌘⇧N**.
- **Columns:** one per status, with a coloured dot, title, count and `+`.
- **Session cards:**
  - Title 13/600 with a time on the right; below it, workspace · mono branch.
  - Activity line in mono: spinner + current tool, or "! question", or "✓ finished · all checks green".
  - Bottom row: account tag (coloured left bar + mono alias) on the left; "9 files · +126 −14" on the right.
  - The card's left border uses the account colour.
- **Footer status bar:** "11 sessions across 4 projects · 3 running · 1 waiting on you" on the left; on the right, account alerts ("claude-ops needs reconnecting") and "all worktrees clean · synced 14:31".

### 6.9 Empty and error states (B `NR8vN`)
- **No projects:** folder icon tile, "Add a project folder to start working with Claude.", secondary **Add project…** (the header's **New project** stays the one primary button; the subline reads "No projects yet.").
- **No additional accounts:** "Connect another authorised Claude account when you need a separate work or personal identity." **Add account**.
- **Account disconnected:** "claude-work needs to be connected again before it can run new sessions." An account row with a warning outline and **Reconnect**.

### 6.10 Settings › Permissions (MuxCode addition; ARCHITECTURE §6, TF 5.9)
A section in Settings, in the design language (no .pen artboard).
- **Default permission mode for new sessions:** a select over Ask / Accept edits / Plan / Auto only (Bypass and Don't ask are never defaults),
  each option showing its one-line description. Sets `settings.defaultPermissionMode`; the New session popover inherits it.
- **Allow bypass permissions mode:** a switch, off by default, wrapped in an `error`-toned danger card: "Lets sessions run every tool and edit
  files without asking. Only enable this for trusted, sandboxed work." When off, Bypass is hidden from the ⇧Tab cycle and disabled in the
  composer chip menu (with the reason). Turning it off while a session runs in Bypass drops that session back to Ask at its next idle point.
- **Mode reference:** a compact list explaining each of the six modes in one line (Ask, Accept edits, Plan, Auto, Bypass, Don't ask), matching
  the composer chip menu wording, so the danger of Bypass/Auto/Don't ask is legible before anyone picks it.

### 6.11 Routines (MuxCode addition; ARCHITECTURE §6, §5.17, TF 5.11)
A page in the design language (no .pen artboard), modelled on Claude Code Desktop's scheduled tasks: prompts MuxCode runs on a schedule
while it is open, each run in a new session.
- **Sidebar:** a **Routines** row (calendar-clock icon) after Accounts, with the number of active routines as its trailing count (none when 0).
  The command palette has a "Routines" command. The page has the Back button and Esc / ⌘[ like Accounts.
- **Header:** "Routines" (page title) with "2 active of 3 · MuxCode runs them while it's open, each run in a new session" and a primary
  **+ New routine**.
- **Empty state:** calendar-clock tile, "No routines yet", "Save a prompt and when to run it — every weekday at 9:00 AM, every hour, or on a
  cron schedule. A slot missed while MuxCode was closed runs once when it opens again.", primary **New routine**.
- **Routine card** (surface card, one per routine, `aria-label` = its name):
  - Left: a 32 px tile with the calendar-clock icon, `primary` when active, `text-4` when paused. Then the name 13.5/600 (a neutral
    **Paused** badge when paused) and the first line of the instructions in 12 `text-3`, truncated, the full text as its tooltip.
  - Right: the **Active** switch ("Pause <name>" / "Resume <name>"), a secondary small **▶ Run now** (disabled while it starts) and a ⋯ menu
    with **Edit** and **Delete** (error colour).
  - Meta row (11.5, indented under the name): the schedule in words in `text-2` ("Weekdays at 9:00 AM"), "Harbor · claude-work" ("Removed
    project" / "Removed account" when gone), and the next run: "Next run 9:00 AM", "Paused", "Runs when you press Run now" or "No upcoming run".
  - Latest run line: a status icon (success ✓ started, `text-4` ⃠ skipped, error ⚠ didn't start), "Started" / "Skipped" / "Didn't start",
    the time · "Scheduled" / "Caught up" / "Run now", the reason truncated with a tooltip ("claude-work is limited · resets 2:00 PM"), and a
    `primary` **Open session** link. **History (N) ⌄** on the right expands the older runs in the same format.
- **Delete:** a danger confirmation "Delete “Morning PR summary”?", "It won't run again. Sessions from earlier runs stay.", **Delete routine**.
- **Run now** that is skipped or fails shows a warn notice with the reason ("The routine was skipped" · "claude-work needs to be connected
  again").
- **New / Edit routine dialog** (560 px, centred; "MuxCode runs it on schedule while the app is open. Each run starts a new session."):
  - **Name** (placeholder "Morning PR summary") and **Instructions** (5 rows; hint "Sent as the first message of each run. Runs can start late
    (a catch-up), so say what period to look at.").
  - A 2 × 2 grid: **Project**, **Account** (defaults: the project's default account, else the app default), **Model** ("Account default" plus
    the account's models; changing the account resets it) and **Permission mode** (Bypass only when allowed in Settings or already set). Under
    it in 11.5 `text-3`: "A run stops at a permission prompt until you answer it, so pick a mode that lets the routine do its work unattended."
  - **Schedule:** a segmented control Manual / Hourly / Daily / Weekdays / Weekly / Cron (default Weekdays at 09:00). Daily, Weekdays and
    Weekly show a time input (Weekly also a day select, default Monday); Hourly an "At minute" number (0–59); Cron a mono input with the hint
    "5 fields in local time: minute hour day-of-month month day-of-week (e.g. */30 * * * * for every 30 minutes)".
  - A live preview line in 12 `text-2`: "Weekdays at 9:00 AM · next run 9:00 AM", "Runs only when you press Run now." for Manual, or the
    validation error in `error-text` (`role="alert"`, e.g. "“MON” isn't valid in the day of week field").
  - Actions: **Cancel** and primary **Create routine** / **Save**, disabled until the name, instructions, project, account and schedule are
    valid. A failed save keeps the dialog open with an error notice.

### 6.12 Files tab editor (MuxCode addition; ARCHITECTURE §6, §5.12)
The Files tab is the session folder's tree beside a code editor (Monaco, VS Code's editor), so a file can be changed without another app.
- **Layout:** the tree | editor split of the list | preview recipe (tree 220–520, default 300).
- **Tree header (40):** the "Filter files" field, then 24 px icon buttons **New file**, **New folder**, **Collapse folders**.
- **Tree rows (26):** as before, plus git colours: a modified file's name in `warning-text` with a mono "M" on the right, an added or untracked
  one in `success-text` with "A" / "U" (renamed "R"), a conflicted one in `error-text` with "!"; a folder holding changes takes the colour and a
  6 px dot. New File / New Folder / Rename show a 22 px field in place of the row (`primary` border; `error` border and an `error-soft` note under
  it for a bad name); ↵ commits, esc cancels. Right-click: Open, New File…, New Folder…, Rename… F2, Move to Trash ⌘⌫ (error colour), Copy Path,
  Copy Relative Path, Reveal in Finder (on empty space: New File…, New Folder…, Reveal in Finder, Refresh). Move to Trash confirms (danger
  dialog "Move “x” to the Trash?").
- **Tabs (36, `surface`):** one per open file: file glyph, name 12 (text-3; the active tab text on the editor background with a 2 px
  `primary` underline), a folder hint when two tabs share a name, a warning icon when the file changed on disk, and a 20 px close button whose
  unsaved dot turns into × on hover. Middle-click closes. The strip scrolls sideways.
- **Banners (under the tabs):** `warning-soft` bar with the warning glyph — "Changed on disk while you were editing." with **Use the version
  on disk** and **Save mine over it**, or "Deleted on disk." with **Save to restore it** and **Close** (the file name in the tooltip) — or a muted
  "Read-only" note.
- **Editor:** the editor background is `terminal` (like code previews); Geist Mono 12.5 / 19; line numbers in the diff-gutter tone, the current
  line on `surface-2`, the cursor and selection in `primary`; GitHub Default token colours (as code blocks); minimap without characters; sticky
  scroll. Both themes. Binary / non-UTF-8 files and files over 10 MB show an empty state with **Reveal in Finder**.
- **Status bar (24, `surface`, 10.5 text-3, tabular):** path (mono, truncated) · Saving… / Unsaved (`warning-text`) · Ln 12, Col 4 · Spaces: 2 ·
  LF · UTF-8 · TypeScript.
- **No tabs:** "Open a file to edit it" — "Pick a file on the left. ⌘S saves, ⌘W closes the tab."
- **Unsaved edits:** closing such a tab asks "Save changes to “x”?" (Don't Save · Cancel · **Save**); closing the window or quitting with
  unsaved edits lists the files (Don't Save · Cancel · **Save All**).

### 6.13 Claude in Chrome (MuxCode addition; ARCHITECTURE §5.8 · §6, TF 5.13)
Claude can use Chrome through Anthropic's Claude in Chrome extension: open pages, click, type, fill forms and take screenshots, asking before
each site.
- **Browser chip (toolbar):** see §5 (the popover's second section; the agent browser's is first, §6.14). Claude in Chrome's dot: none while off (dashed border), `text-4` waiting for the session to start, a 10 px spinner while
  checking, `success` connected, `warning` no browser connected or a change waiting for the running task, `error` unavailable.
- **Popover (340 wide, below the agent browser section):** a "Claude in Chrome" switch with the description "Claude can open pages, click, fill forms and take screenshots in
  Chrome. It asks before acting on a site." Under it the status, 12 text-2:
  - connected: a "Connected browsers" list (rows ≥ 32: green 7 px dot, name 12 text, "macOS · this Mac" 10.5 text-4, "In use" 11 text-3 or a
    ghost **Use** button); with several and none picked: "Claude asks which browser to use. Pick one to skip the question."; **Check again**;
  - not connected: "No Chrome is connected for `alex@example.com`. Open Chrome, add Claude in Chrome and sign in to it with that account." with
    **Get the extension** (external-link icon) and **Check again**;
  - unavailable: "Claude in Chrome isn't available in this session." in `error-text`, the CLI's reason 11.5 text-3, **Check again**;
  - off: "Off for this session. Turning it on restarts a running session." / waiting: "Chrome turns on (off) when the current task finishes."
    / no process yet: "On. Chrome connects when the session starts."
  Footer (`elevated-footer`, 11 text-3): "Chrome connects through the Claude in Chrome extension, signed in with the same Claude account as the
  session (email). Each account needs its own Chrome profile."
- **Transcript:** a restart reads as a system note ("Restarting session to turn on Claude in Chrome"). Browser steps are tool rows with the
  app-window icon, verb "Chrome" and a mono target ("staging.harbor.example.com/onboarding", "click (412, 318)", "type “Berths”",
  "screenshot"); a row with images says "screenshot" / "3 screenshots" on the right and expands to thumbnails (radius 7, `border-soft`, at most
  280×160) that open a 720 dialog "Image 2 of 3" with **Previous** / **Next**. Other MCP tools' images show the same way ("2 images").
- **Permission card:** "Allow Claude to use Chrome?", the target row, and the CLI's line ("Allow Claude in Chrome to click on example.com?")
  as detail; the suggestion button reads "Allow on example.com for this session" (any suggestion that only lasts for the session says "…for
  this session" instead of "Always allow").
- **Settings › Browser:** a switch "Claude in Chrome for new sessions" with its description and a **Get the extension** text link.

### 6.14 Agent browser (MuxCode addition; ARCHITECTURE §5.19 · §6, TF 5.14)
Chrome profiles only agents use. The user signs in to their tools once in a profile ("Harbor tools", "Client portal"); a session given the
profile opens pages already signed in, in its own tabs, and asks once per site. No cookies are imported.
- **Browser chip (toolbar):** see §5. With a profile, the dot is the profile's Chrome: `text-4` waiting for the session to start or restart
  (or not open), a 10 px spinner while opening, `success` open, `warning` open for signing in, `error` couldn't start.
- **Popover, first section (340 wide, `border-b`):** "Agent browser" 13/500 and "A Chrome profile only agents use, signed in to your tools."
  12 text-2. A Select (full width) "None" + each profile with its 7 px colour dot. For a profile, 12 text-2:
  - the status row with the dot: "Connects when the session starts." / "Connects when the session restarts." / "Chrome is open · 2 tabs" /
    "Opening Chrome…" / "Open for signing in. Click Done signing in when you've finished." / the error in `error-text` (selectable) /
    "Chrome opens when Claude needs a page.";
  - "Allowed this session: `calendar.example.com, staging.harbor.example.com`" 11.5 text-3 (sites mono) when any;
  - **Sign in to sites…** (secondary sm, log-in icon; while signing in it brings the window back) and, while open, **Close Chrome** (ghost
    sm), or while signing in **Done signing in** (primary sm: quits that Chrome, which keeps running on macOS after its window closes).
  No profiles: "No profiles yet." with **Create one in Settings** (secondary sm).
- **Transcript:** connecting or disconnecting restarts the session with a system note ("Restarting session to connect the agent browser";
  during a task "The agent browser changes when the current task finishes."). Steps are tool rows with the app-window icon, verb "Browser"
  and a mono target ("calendar.example.com/team/harbor", "read the page", "Save button", "type “Berths” into Search field", "press Enter",
  "screenshot"); screenshots as in §6.13.
- **Permission card:** "Allow Claude to use the browser?", the target row, "Allow Claude to <open pages | read pages | click | type | take
  screenshots | run JavaScript | …> on calendar.example.com?" as detail, and **Allow on calendar.example.com for this session** (the site is
  then allowed for every browser action in the session) beside **Allow** and **Deny**. Listing, switching and closing the session's tabs never
  ask. An upload always asks and names the files: "Allow Claude to upload invoice-0412.pdf on billing.example.com?", "2 files" on the target
  row and each full path on its own line under the detail (mono 11, `terminal` background, at most 96 tall then scrolls), with only **Allow**
  and **Deny**.
- **Settings › Browser › Agent browser** (rows of the Browser card, under Claude in Chrome):
  - Header: "Agent browser" 13/500, "Chrome profiles only agents use. Sign in to your tools once in a profile, and sessions that use it open
    pages already signed in. Claude asks before acting on each site." 12 text-2, "Google Chrome 152.0.7977.83" 11.5 text-3.
  - Chrome missing: a `warning` Banner "Google Chrome isn't installed" / "The agent browser runs in Google Chrome. Install it, then check
    again." with **Get Chrome** (external link) and **Check again**; too old: "Google Chrome <version> is too old for the agent browser" /
    "Update Chrome to version 136 or later, then check again."
  - Profiles list (`rounded-control` border, `border-soft` dividers, rows ≥ 46): 8 px colour dot; name 13/500 over the state 11.5 text-3
    ("Not open" / "Opening…" / "Open · 1 tab" / "Open for signing in" / the error in `error`); right: "Show window" 11.5 text-3 with a
    switch, **Sign in…** (secondary sm, log-in icon; while signing in it brings the window back), **Close** while open, **Done** (secondary
    sm) while signing in, Rename (pencil) and Delete (trash) icon buttons. Rename edits the
    name in place (22 tall, `primary` border). Delete confirms: "Delete “Harbor tools”?" / "Its Chrome folder and every sign-in in it are
    deleted. Sessions that use it lose the agent browser." / **Delete profile** (danger).
  - Add row: a 260 input "Profile name" and **Add profile** (secondary, plus icon; disabled while the name is empty).
  - Row "Agent browser for new sessions" / "New sessions start with this profile. None starts them without the agent browser." with a 240
    Select (None + profiles), disabled without profiles.

### 6.15 Settings › Remote control (MuxCode addition; docs/REMOTE.md §4 · §6, ARCHITECTURE §5.20)
A section in Settings, in the design language (no .pen artboard), between Notifications and Appearance: the LAN listener, pairing a phone, and what each
paired device is allowed to do. `docs/REMOTE.md` is the contract and this is only how it looks — but three things in it are UI decisions, and the
copy must never soften them: the six digits are **compared, not secret**; the capability armed here is the control and the phone's Face ID is not
(§3.4); and while the app on the phone is closed, **nothing reaches it at all** (§6).
- **Section** (`remote-section`, label "Remote control" over a bordered card of rows):
  - **Master switch** (`remote-switch`): "Remote control" 13/500 with "Your phone can control MuxCode over this Wi-Fi network. Nothing leaves your
    network." It follows `remote.state` and never the click: disabled while the call is in flight, and a refusal is an error notice that leaves it
    where it was. Off unbinds the socket, so the row below it goes quiet rather than saying "refusing".
  - **State line** (`remote-address`), one of four: a `text-3` dot and "Off. Nothing is listening, so no phone can reach this Mac."; a 13 px spinner
    and "Starting…"; a `success` dot, "Listening on" and the mono `192.168.1.24:7845`; or the reason in `error` ("The remote listener could not
    start.") over "Nothing is listening, so no phone can reach this Mac. Another app may already be using port `7845`; turning remote control off
    and on again tries once more." A multi-homed Mac adds 11.5 `text-3`: "Also reachable at `10.0.0.8:7845`. Give this Mac a fixed address on your
    router and it stops moving."
  - **What it is and is not**, 11.5 `text-3`, directly under the state and shown once: "Only devices on this Wi-Fi network can reach this Mac, and
    alerts reach your phone only while its app is open and connected — there is no push notification, so a session waiting for you simply waits."
  - **Pair a device** row: a secondary **Pair a device** (`remote-pair`, QR icon) with "Show a code for 90 seconds, scan it with MuxCode on your
    phone, then type the six digits it shows. A new device can read your sessions and send prompts, and nothing more until you allow it below."
    Disabled unless the listener is listening, where the line reads "Turn remote control on first: there is nothing for a phone to connect to yet."
  - **Paired devices** (`remote-devices`): "Paired devices" with "N of 8" in 11.5 `text-3` beside it, then "Each device reads your sessions and sends
    prompts. Everything below that is off until you allow it, and turns itself off again after 8 hours." Empty: "No devices yet."
- **Pair a device dialog** (`remote-pair-dialog`; form Dialog, 480, centred, "Pair a device"). It opens first and asks for a code second, so a refusal
  lands where the owner is looking. Four states, because all four happen:
  - **Waiting:** the QR (`remote-qr`) at 240 px with the 4-module quiet zone, **always dark-on-white in both themes** (a QR inverted for dark mode is
    one a camera struggles with), drawn in the renderer from `RemotePairingInvite.url` — no image crosses IPC. Under it "Scan it with MuxCode on your
    phone. This code works for **1:24**.", then "Or type `192.168.1.24:7845` into the app on your phone." in 11.5 `text-3`, then a `surface-2` note:
    "Don't show this code on a screen share, and don't pair on a network you don't control. It only works on this network, and only for the next
    minute and a half." The QR re-renders on the live address if the Mac's address changes mid-window (§2.2); the key and the psk in it never change.
  - **A device has scanned it:** a `surface-2` card with the device name 13/500 over "iOS · MuxCode 1.0.3 (42) · connected from `192.168.1.31`" —
    the address is what a LAN gives us in place of the relay's observed region. Then the six-digit field (`remote-sas`): mono 22/0.34em, 190 × 46,
    digits only, **never masked and never called a password**, labelled "Your phone is showing six digits. Type them here. They aren't a password and
    nothing about them is secret — they only have to match, which is what proves this is the device in your hand." Under it: "If that name or address
    isn't your phone, choose **Don't pair**: someone else on this network scanned the code. Digits that don't match end this attempt, which is the
    right ending." Actions: ghost **Don't pair** and primary **Confirm** (`remote-confirm`, disabled under six digits). The countdown keeps running in
    11.5 `text-4`. **The Mac never renders the digits**: showing them would make this compare-and-tap, which is the thing people confirm without looking.
  - **Ended** — expired, mismatched, or refused: a `warning` triangle (`error` shield for a mismatch) over main's own sentence in `role="alert"`, then
    either "A code lasts 90 seconds and can be used once. Show a new one when your phone is ready to scan." or, for a mismatch, "Nothing was paired and
    the code is spent. If your phone was showing different digits, something else on this network scanned the code — worth knowing, and worth pairing
    again only once you trust the network." Actions: **Close** and primary **Show a new code**.
  - **Closing it ends the window.** §4.1 only allows a pairing window while the owner is at the Mac with this dialog open, so Cancel, Don't pair and
    Esc all spend the attempt rather than leaving 90 unattended seconds of it running.
- **Device row** (`remote-device`, rows of the `remote-devices` list): a 14 px phone icon, the name 13/500, then either a `success` **Connected** badge
  or "Last seen 18 min ago" / "Not connected yet" in 11.5 `text-3`, and a small danger **Revoke** (`remote-revoke`) on the right. Meta line, 11.5
  `text-3`: "iOS · MuxCode 1.0.3 (42) · paired Tuesday". An arming that ran out adds a `warning` line: "What you allowed has run out, so this device is
  back to reading sessions and sending prompts."
  - **The four capabilities**, in an inset box, each a switch (`remote-cap-write` · `-shell` · `-bypass` · `-rules`) with its name 12.5/500 and one
    honest line: Files and Git "Write and delete files, commit, remove worktrees, and add or remove projects."; Terminals "Open a terminal on this Mac
    and type into it. The most dangerous one: leave it off unless you are using it."; Bypass mode "Let a session skip every permission prompt. It also
    needs bypass mode allowed in Settings › Permissions."; Permission rules "Answer “Always allow”, which writes a lasting permission rule into that
    account's profile." An armed one shows "Turns off in 5h 58m" beside its name; a bit whose shared countdown has passed reads **off**, because that
    is what the policy gate says.
  - **Arming asks first** (§3.4's gate, and the whole of it here — there is no local unlock to ask for): a confirmation "Allow “Terminals” on Alex's
    iPhone?" with the capability's line plus "It turns itself off 8 hours from now, and anyone holding that phone can use it until then.", danger-toned
    for Terminals and Bypass mode, which add "A phone that is lost or stolen with this on is a shell on this Mac: the phone's own Face ID is
    convenience, not the control." **Allow it**. Turning one off never asks.
  - **Revoke** confirms in danger tone: "Revoke Alex's iPhone?" / "Its key is deleted here and now, and its connection closes. There is nothing to wait
    out: it can only come back by pairing again at this Mac. Your sessions, files and accounts are untouched." / **Revoke device**.

### 6.16 Settings › Notifications (MuxCode addition; ARCHITECTURE §5.8b · §6)
A section in Settings, in the design language (no .pen artboard), between Browser and Remote control — both are about a session reaching the owner
when nobody is watching its window. Three events are worth interrupting for, and each line has to say when that event stays **quiet**: a notification
that never arrives is indistinguishable from a broken one, and the owner would blame the app rather than the setting.
- **Section** (`notifications-section`, label "Notifications" over a bordered card of rows). The renderer decides none of this — it writes
  `settings.notifications` and nothing else — so every line describes what main does (ARCHITECTURE §5.8b), never what the window promises.
- **The three events**, each a switch row with the name 13/500 and one plain line in 12 `text-2`:
  - **When a session needs you** (`notify-approvals`): "A permission card or a question is waiting, and the session cannot go on until you answer. This
    one also notifies while MuxCode is open, because a card is easy to miss in a long transcript while you are reading somewhere else." The exception
    belongs in the line rather than in a footnote: it is the one event that fires with a window focused, and discovering that by surprise is worse than
    reading it here.
  - **When a turn finishes** (`notify-turns`): "Claude has stopped and the session is idle, with nothing left to answer."
  - **When a session hits a limit or an error** (`notify-limits`): "An account has run into its 5-hour or weekly limit, or a session stopped with an error."
- **What stays quiet**, 11.5 `text-3`, directly under the three switches and said once: "Apart from a session needing you, MuxCode stays quiet while one
  of its windows is focused — you are already looking. Background tasks never notify: a sub-agent finishing is not something to come back for."
- **Two sounds**, one row each: **Needs you** (`notify-sound-needsyou`, "Plays when a session is waiting for you.") and **Finished**
  (`notify-sound-done`, "Plays when a turn finishes."). Each is a 180 px select listing **Silent** and the macOS system sounds by name
  (`/System/Library/Sounds`, alphabetical: Basso … Tink — the app ships no audio of its own), then a 24 px outlined play button ("Play the Needs you
  sound"), disabled on Silent. **Picking a sound plays it**, as macOS's own sound picker does: "Purr" and "Morse" mean nothing on paper. Defaults are
  Glass for needs you and Tink for finished — Tink is the quieter of the two, so a finished turn never sounds more urgent than a card waiting. A stored
  name this Mac has no file for falls back to the default rather than to silence, because a mute "needs you" is the failure nobody notices.
- **Dock badge** (`notify-badge`): "The Dock icon carries the number of sessions waiting for you, and bounces once when a new one arrives." The number
  counts sessions, not cards: five prompts in one session are one session to go back to.
- **Test it** row: a secondary **Send a test notification** (`notify-test`, bell icon) with "Sends one the way a real notification goes out — its sound,
  the Dock badge and all." It goes down the real path, so an OS that is refusing to show notifications for MuxCode refuses this one too — and that
  refusal is an error notice, never a button that appears to do nothing.
- **The previews go through main** (`app.testNotification({ sound })`, no banner and no badge) rather than an `<audio>` in the renderer: the app's CSP is
  `default-src 'self'`, which blocks a `file:///System/Library/Sounds` source, and in `npm run dev:web` there is no such file at all. In the browser mock
  the whole section is usable and simply stays silent.

### 6.17 The companion phone app (MuxCode addition; docs/REMOTE.md §7 · ARCHITECTURE §4c)
The phone's ten screens come from their own canvas — "MuxCode Companion App", flat frames at 393×852 — rather than from the .pen file, which has no
mobile artboards. It is the same system in a smaller room: the §2 tokens value for value, Geist Sans and Geist Mono, hairlines instead of shadows, one
accent. Its ramp is a step down from the desktop's, because a phone is held closer: **page title 22/600** at 27.5 (Sessions, Approvals), **screen-header
title 17/600** beside a back chevron (Enter address, Continue with <alias>), **row title 13.5/600** at 17.55 in a 64 pt row, body 13.5, secondary 12,
mono 11.5, meta 11, and the uppercase section label 10.5/600 at 0.63 tracking. Screen gutter 20, list gutter 16, card gutter 14; buttons 50 pt for a
full-width call to action and 44 pt in a row of them.
- **Sessions.** The sessions waiting on the owner are lifted out of their project groups into one block at the top: a 2 px `warning` rail down the left,
  a 6 % `warning` wash, rounded on the right only, under an uppercase amber "Awaiting you". It is the reason the app exists, so it is the first thing
  under the title. Then the project groups, their rows separated by `border-soft` hairlines.
- **Approvals.** A count pill beside the title — `primary` at 18 % under a 45 % hairline, the number in `primary-text`. A **dangerous** request inverts
  the card: `error` at 6 % under a 40 % hairline, the payload's mono in `error`, and the affirmative becomes a **hold** rather than a tap.
- **Transcript.** A user turn is a `surface-2` bubble; an assistant turn is bare `transcript` text on the background, and that contrast is the column's
  whole rhythm. Rows sit a uniform 18 apart. An account handoff is a centred caption between two hairlines — a seam, not a message.
- **Three deliberate departures from the canvas**, each because the canvas is a still and the app is not. The plan card shows the real
  `ExitPlanMode` answer set (`matchingExitPlanModeSuggestions`) rather than the canvas's simplified Deny/Allow. The danger button is worded per tool
  kind ("Hold to run it") rather than a flat "Hold to allow". And a diff's counts are computed from the patch, so the canvas's `+3 −1` renders as the
  `+2 −1` its four lines actually describe.
- **The canvas draws only happy paths.** Every state it does not — not connected, Mac asleep, Local Network denied, a capability not armed, an empty
  list, a send that failed, the age of the last sync — stays, in the same language. They are what separates an honest client from a spinner, and
  `REMOTE.md` §5.3 is why each one has to name itself rather than spin.

## 7. Motion & interaction
- Transitions are 120–160 ms ease-out, applied to hover fills, popovers (fade + 4 px rise) and modals (fade + scale 0.98 → 1). No bouncy motion.
- Streaming text appears without layout jumps. Tool rows show a small spinner while running.
- **Global shortcuts:**

  | Shortcut | Action |
  |---|---|
  | ⌘K | Palette |
  | ⌘⇧A | Account switcher |
  | ⌘⇧N | New session |
  | ⌘N | New workspace |
  | ⌘F | Search sessions |
  | ⌘J | Toggle terminal |
  | ⌘⇧C | Toggle right panel |
  | ⌘O | Mission Control |
  | ⌘, | Settings |
  | ⌘1…5 | Chat / Files / Git / Tasks / Terminal |
  | ↵ | Send (⇧↵ adds a newline); while a turn runs it queues the message |
  | ⌘↵ | While a turn runs: interrupt it and send the message |
  | ⌘S | Files tab editor: save the file |
  | ⌘W | Close the Files tab's open file (the window when no file is open); ⌘⇧W closes the window |
  | ↑ | In an empty composer: take queued messages back for editing; otherwise, on the first row: the previous message sent (⌃P too) |
  | ↓ | While browsing sent messages, on the last row: the next one, then the draft again (⌃N too) |
  | esc | Interrupt when focused in a running session (queued messages return to the composer) |
- **Focus ring:** 2 px `primary` at 60% with a 1 px offset.
