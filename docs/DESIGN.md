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
  - centre: the current session title and project name in text-3 (e.g. `Carer home layout pass · Harbor`), or nothing (as on the card of
    a session that is in its own window, §6.20: the card names it);
  - right: a right-panel toggle and the ⌘K pill. On a session's route (and its handoff) the main window adds the **pop-out button** left
    of the toggle: the window-with-an-arrow-leaving glyph, tooltip "Open in new window ⌘⇧O"; greyed, its tooltip saying why, while the
    session cannot move (§6.20). A session window has its own title bar (§6.20).
- **The UI says "Project", not "Workspace":** "New project", "Add project…", "Project default". The code type stays `Project`.
- **Sidebar** (see the reference below), top to bottom:
  1. A **New session** row (`+` icon, "New session", ⌘⇧N; it opens the New session popover for the current project) and a **Search** row (⌘F).
  2. **Project groups.** Header row: project name (12.5/500 text-3), collapsible. Hover actions: `+` (new session in this project), search/filter, and a sort/filter menu (recent / status / account). Right-click or `…` offers: Project settings (default account, allowed accounts), Reveal in Finder, Remove from MuxCode.
     A session a routine started is not in its project's group (nor in search): it is listed on Routines › Runs (§6.11).
  3. **Session rows** under each group:
     - Leading status mark: grey dot = idle; green dot = running (subtle pulse); amber dot = awaiting you; amber hourglass = limited; branch icon (purple) = worktree session that is idle.
     - Title: 13 px, text when selected, text-2 otherwise, truncated with an ellipsis.
     - On the right, a small account monogram badge. Relative time replaces the badge on hover.
     - Selected row: `chrome-selected` fill (`surface-3` in dark), radius 8.
     - **A session in its own window** (§6.20) keeps its row and its mark, and gains a second line under the title: the **In its own
       window** badge (the window glyph and words, primary-text on primary-soft with a primary ring, 18 px) and its status in words in
       text-3 ("Awaiting you", "Running", "Idle"). A click shows its card in the main window; ⌘-click on any other row opens that session
       in a new window, and so does dragging it out of the window (§6.20). A session that has just come back says "↩ Back from its window" on that line for 2.4 s, and its row fills once
       with primary at 40 % and fades (1.6 s; no fill under reduced motion).
     - **A project in its own window** (§6.21) keeps its group and rows; its header gains the **Own window** badge and its `+` becomes
       Show window. Its header's menu opens a project in a new window (or shows it and moves it back), and the header can be dragged out.
     - Groups show 8 sessions and then "Show N more".
  4. An **"Add project…"** row at the end of the list (also: drop a folder onto the sidebar).
  5. **Footer:** Accounts, Routines (§6.11), Mission Control ⌘O, Settings ⌘,.
- **Session titles:**
  - Generated automatically: the CLI's `ai-title` for the session; before that exists, the first prompt trimmed to one line.
  - Renamable: double-click the title (sidebar row or session header), or choose Rename in the row's context menu. Enter saves; Esc cancels.
  - A user rename becomes a custom title that auto-titles never overwrite. It's persisted in MuxCode, and also written to the session through the CLI's `rename_session` control request when the session is live.
  - Context menu on a session row: first the session's window (§6.20), each item with a line of explanation in 12 px text-3 under its
    label — **Open in New Window** ⌘⇧O "Chat, files, terminals and browser go with it" (greyed, the line saying why, while it cannot
    move), or for a session in its own window **Show Window** "Switches to the desktop it's on" and **Move Back to Main Window** "Closes
    its window. Nothing is lost." — then a separator, then Rename, Switch account… (⌘⇧A; for a session in its own window the account
    you pick opens its handoff there, that window brought forward), Open in terminal (for a session in its own window: its Terminal tab
    there), Copy resume command, Archive, Remove worktree… (only for a worktree MuxCode created), Delete session and transcripts… (destructive: the record, what Claude keeps for the session on disk — transcripts, the subagent files beside them and the `file-history/` copies of the owner's own source files — and an app-created worktree). The Routines page's Runs rows have the same menu (§6.11).
    **Archive is not a trapdoor.** It takes the session out of the sidebar and deletes nothing, so its notice names where it went — Settings › Storage › Archived (§6.18) — and that list is the only place it appears, with Restore and the same delete beside it.
    **Delete asks about the working tree** rather than deciding: a worktree holds files the owner wrote, and `git worktree remove` takes the ignored ones without asking, so it is two radio cards (delete it too, recommended / keep it) plus a “Commit changes first” course when it has uncommitted changes.
  - **Remove worktree…** opens a danger confirmation that names the folder and the branch that stays, then lists what is lost: "Uncommitted changes that are lost" and "Ignored files that are deleted too" (mono lists in a `surface-2` box, 160 px max, with counts). The action reads "Delete files and remove" when either list has entries, else "Remove worktree". It deletes the worktree only: the session and its transcripts stay.
  - **Delete session and transcripts…** opens a danger confirmation titled "Delete “<session>”?". It asks `conversations.previewRemove` as it opens and keeps the action disabled until that answer is on screen — nothing may be deleted before the owner can see what goes; while it loads, two skeleton lines under the label "Checking what will be deleted", and a failure shows as inline error text with the action still disabled.
  - **The lead paragraph says only what the preview reports**, because a dialog may not promise a deletion it is not going to make. First sentence: with something to delete, "This deletes the session from MuxCode, and deletes from disk <what> — everything listed below.", where `<what>` names only the parts the preview actually found, in this order: "its transcripts, with the subagent files beside them", "the copies Claude keeps of your own files before it edits them (`file-history/`)", "the rest of the files this session left in the profile", "its worktree". With nothing to delete it is just "This removes the session from MuxCode." The `file-history/` copies are always named apart from the transcripts: they are the owner's own source files, and calling them transcripts would be the untruth this dialog exists to avoid. Second sentence, the only place the dialog may promise the session is gone for good — it reads the preview's `blocked` kinds, because a transcript that stays is a session `claude --resume` still opens:
    - transcripts go and **no** blocked entry is a transcript → "It can't be resumed afterwards — not here, and not from a terminal." (a worktree left behind does not withhold this: it does not make the session resumable).
    - a blocked entry **is** a transcript → "Not every transcript can be deleted: the ones under “Left behind” stay on disk, so the session can still be resumed from a terminal.", or, when none of them can be deleted, "Its transcripts can't be deleted — they stay on disk, listed under “Left behind”, so the session can still be resumed from a terminal." Never the "can't be resumed" promise, and never an "on disk it was not found" line over paths the box below is listing.
    - nothing was found for the session at all → "MuxCode found nothing on disk for this session."; something goes but no transcript was found → "No transcript of it was found to delete."
    - while the preview is still loading, the only promise is "This removes the session from MuxCode. What else it deletes on disk is being checked first."

    Every variant ends with "This can't be undone." Below the lead it names what the preview found, in the same mono `surface-2` list boxes as Remove worktree…:
    - **"Transcripts that are deleted"** — one row per transcript, since every account handoff wrote its own under its own profile: the path with `~` for home, the account alias on the right, counted as "2 files · 274 KB" (file count · total size).
    - **"Copies of your own files that are deleted"** — the preview's `fileHistory`: one row per `file-history/<sid>/` directory with its file count, counted in the header by total files. Its own box, never folded into the transcripts.
    - **"Other files this session left in the profile"** — the rest of the per-session footprint the preview lists (the `<sid>/` sidecar, the `<sid>.*.json` state files, `tasks/<sid>/`, the tmp mirror).
    - **The worktree**, when the preview reports one MuxCode created: "Its worktree `<path>` is deleted too. The branch `<branch>` stays.", followed by the same "Uncommitted changes that are lost" / "Ignored files that are deleted too" lists (or "The worktree has no changed or ignored files.").
    - **"Left behind"** — every `blocked` entry of the preview, each with a reason a person can read (a worktree MuxCode didn't create, a transcript another session in MuxCode also uses, a file MuxCode could not delete). A dialog that quietly does less than it says is worse than one that does nothing.
  - The action reads "Delete permanently" and calls `conversations.remove(id, { transcripts: true, worktree: { expected: preview.worktree } })`, asking for the worktree only when the preview found one that is actually removable. `expected` is the very `changedFiles`/`ignoredFiles` the owner just read, so the Mac can refuse when the worktree changed under them ("The worktree changed since you reviewed it"), exactly as Remove worktree… does. **A refusal or a part-way failure keeps the dialog open**, shows the message under the lists and reads the preview again, so what is on screen beneath the error is what is on disk now; the owner reads the changed lists and confirms again.
  - **After it runs**, the notice says what actually happened, from the result of `conversations.remove` — never a fixed sentence. Everything deleted: success, "Deleted “<session>” and 4 files from disk". Nothing was on disk: success, "Removed “<session>” from MuxCode; it had nothing left on disk". Something survived: a **warn** notice, "Removed “<session>”, but 2 files could not be deleted", with each surviving path and its reason on the detail line. A removal that deleted nothing may never read as a clean success.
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
- **Right panel split** between Changes and two docks — the in-app browser above (§6.14; 180 px up to 75% of the panel, default 300, ⌘⇧J; 180 because its header, toolbar and a usable page need it) and the terminal below it (120 px up to 75%, default 336, ⌘J). Terminal keeps the bottom so its muscle memory is untouched. Drag either divider; double-click to reset. Each dock collapses to its own 32 px header row (icon, name, the page Claude is on or the folder, chevron), and each steps aside on its own session tab — "In the Browser tab" / "In the Terminal tab" — rather than showing the same thing twice.
- **Git tab and Files tab** (list | preview): list width 220–520, default 300.
- **Sizes persist per window kind** (localStorage, wrapped in try/catch): the main window keeps its own, and session windows (§6.20)
  share a set of their own, so resizing a pane in one never moves the main window's. A session window's right panel open or closed is
  its own too (shared by session windows); toggling it there never changes the main window's.
- **Handle look:** a 1 px border line, with a 6 px invisible hit area and a `col-resize`/`row-resize` cursor. On hover or drag the line shows in `primary` at 40%. It is keyboard-accessible: focusable, with arrow keys moving it 10 px.
- **Size limits:** the main column is never narrower than 520 px. When the window shrinks, the right panel hides first, then the sidebar.
  A session window (§6.20) is at least 560 × 480 and has no sidebar: its right panel hides below 931 px (1180 less the default sidebar
  and its handle, so the main column keeps the same room), and ⌘⇧C still reveals it.

**R3: a clear way back from full-page views (Mission Control, Accounts, Settings).**
- **Keep the normal sidebar** on these routes (AppShell with the Sidebar and the same resizable width). The matching footer row (Mission Control / Accounts / Settings) shows as active, and clicking any session in the sidebar returns to it.
- **Add a back affordance** at the top-left of the page toolbar: a ghost button "← Back to <last session title>" (or "← Back to sessions" when there is no previous session). It returns to the previous route.
- **Keyboard:** ⌘O toggles Mission Control (from Mission Control it returns to the previous route). Esc returns to the previous route from Mission Control, Accounts and Settings when no overlay, input or menu is focused. ⌘[ is also "back".
- **Router:** keep a small back stack in `uiStore` (the last 20 routes). Opening a card or a session pushes; Back pops. It never pops into the onboarding route.

**R4: the dark ramp is re-tuned, and the whole UI can be scaled.**
- **What it overrides:** the **Dark (design)** column in §2 is no longer the .pen file's dark palette. The owner's report was "color contrast isn't that great, a bit biting in the eyes", and both halves of that are literal: they pull in opposite directions, so the fix is two-directional. Where the .pen file and the §2 table disagree on a dark neutral, the table wins. Light is untouched apart from two places where its own
  comments were provably wrong: the focus ring (see **Light theme**) and `on-primary-2`, the shortcut glyph on a primary button, now
  4.62:1 on `primary` where it measured 2.89:1.
- **The floor rises.** Muted text and borders were unreadable: `text-3` measured 3.78 / 3.57 / 3.34:1 on `bg` / `surface` / `surface-2` and `text-4` 2.71 / 2.56 / 2.39:1 — under WCAG AA, and under the bar the light theme already met. Now **text-3 3.34 → 5.10** and **text-4 2.39 → 3.62** on `surface-2`. `border` was 1.33:1 on `bg`, and `input-border` — the sole outline of a text field, a checkbox and a switch track — was 1.45–1.85:1, so a control had no visible edge at all.
- **The ceiling softens.** `text` on `bg` measured 17.39:1. Near-white on near-black is the halation that bites, so the surfaces are lifted off near-black rather than the text dimmed into mud: **text on `bg` 17.39 → 13.84**, and on `terminal-bg` 17.73 → 14.60. No rung of the surface ladder is lost and six of its steps are wider than before.
- **Unchanged:** `primary`, `primary-hover`, `primary-text`, `on-primary`, `success`, `warning`, `error`, `purple`, `blue`, the `-text` tones and the account colours. The hues were right; only the neutrals, the soft tints that sit on them, the `on-primary-2` glyph tone and the focus ring moved.
- **Text size (⌘+ / ⌘− / ⌘0):** the whole interface scales between **90% and 150%** in seven steps. It is the window's page-zoom factor, not a font-size multiplier, so type, icons, borders, radii and the fixed title-bar and sidebar widths all move together (§3). Settings › Appearance gains a **Text size** row, and the palette gains Increase / Decrease text size and Actual size (§6.6, §7).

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

The .pen file is dark, and dark is the default theme — but the **Dark (design)** column below no longer matches the .pen file: the dark ramp was
deliberately re-tuned on owner feedback (§0 **R4**), and this table is what ships. The light theme is a first-class theme with its own values and a
few light-only treatments (see **Dark theme** and **Light theme** below the table); it is not an inversion of dark. Settings › Appearance offers
System / Light / Dark plus a **Text size** row (90%–150%, §3), and the palette's "Toggle theme" flips between light and dark (and saves that choice).

| Token | Dark (design) | Light | Use |
|---|---|---|---|
| `bg` | `#16181C` | `#FAFAF9` | window background, conversation canvas |
| `surface` | `#202226` | `#FFFFFF` | right panel, cards, home rail |
| `chrome` | `#202226` | `#F3F3F0` | title bar and sidebar (dark: same as `surface`) |
| `chrome-hover` / `chrome-selected` | `#26282D` / `#2B2E33` | `#E9E9E5` / `#E3E3DE` | sidebar row hover / selected (dark: `surface-2` / `surface-3`) |
| `surface-2` | `#26282D` | `#F2F2EF` | inputs (dark), chips, buttons (secondary), hover fills |
| `surface-3` | `#2B2E33` | `#E8E8E4` | hover/selected rows, pressed |
| `terminal-bg` | `#101216` | `#FBFBFA` | terminal dock |
| `border` | `#4F5156` | `#E3E3DE` | panel dividers, card strokes |
| `border-soft` | `#42444A` | `#EDEDEA` | row separators |
| `border-strong` / `input-border` | `#64676D` / `#787C82` | `#D3D3CD` / `#8A8A84` | modal and popover strokes / input, select, checkbox, switch and radio strokes |
| `text` | `#E3E3E2` | `#1B1B19` | primary text |
| `text-2` | `#AFB1B6` | `#56575C` | secondary text, icons |
| `text-3` | `#95989E` | `#6C6D72` | tertiary text, meta, shortcuts |
| `text-4` | `#7B7E84` | `#848589` | shortcut glyphs, faint meta |
| `primary` | `#D97757` | `#C8643F` | primary buttons, Claude mark, the dark focus ring, active tab underline |
| `primary-hover` / `primary-text` | `#E08565` / `#E09878` | `#D2714C` / `#A54C2B` | primary button hover / text in the primary hue (and the light focus ring) |
| `primary-soft` | `#3D2820` | `#FBEAE3` | primary badge background, recommended option background |
| `success` | `#4E9F72` | `#1F7A4A` | connected, added lines, passing |
| `warning` | `#C99A45` | `#8F6614` | awaiting you, paused, needs attention |
| `error` | `#D65C5C` | `#C23B3B` | removed lines, failures, disconnect |
| `purple` | `#8C7AE6` | `#6A55D0` | second account colour, running sessions, the Ultracode sheen's second stop (§4) |
| `blue` | `#5B8DEF` | `#2F6BD6` | links, info |
| scrim | `rgb(8 9 11 / .72)` | `rgb(20 20 18 / .16)` | behind modals |
| diff add bg | `#16301F` (a fixed tint; row text `#8FD4AC`) | `success` at 12% over `terminal-bg`; row text `success-text` | diff rows |
| diff del bg | `#2C1519` (a fixed tint; row text `#D99A9A`) | `error` at 12% over `terminal-bg`; row text `error-text` | diff rows |

**One paint mixes two hues**, and only one: the Ultracode sheen (§4, §7) sweeps `primary` → `purple` on a fill and `primary-text` →
`purple-text` on a label. It is a pairing of existing entries, not a new one — the palette gains nothing for it.

**Account colours**, assigned in order and stored per account: `primary #D97757` (CL), `purple #8C7AE6` (CW), `success #4E9F72` (CC),
`blue #5B8DEF` (CO), then `#C99A45`, `#D66BA0`. The account badge is a 2-letter uppercase monogram derived from the alias: `claude` → **CL**,
`claude-work` → **CW**, `claude-client` → **CC**, `claude-ops` → **CO**. For other aliases, use the first letters of the first two words, or the first
two letters of a single word. Monogram badges: 20–28 px rounded square (radius 6) or circle, 9–12 px 600-weight text on the account colour
at ~18% with a 1 px stroke of the account colour at ~45%. Inline alias tags (C): a 2 px coloured left bar, then the mono alias.

**Provider pip** (MuxCode addition; ARCHITECTURE §2e). A Grok account's monogram badge carries a round pip on its bottom-right corner,
hanging a third of its own size past both edges: 40 % of the badge's side, never under 7 px (16 → 7, 20 → 8, 24 → 10, 28 → 11, 32 → 13),
`surface-3` with a 1.5 px `surface` ring that cuts it out of the badge, and a neutral bold "G" in `text-2` at 62 % of the pip from 10 px up
(an empty dot below that). It is an in-house mark, never xAI's logo, and it is the same on the phone (§6.17). A Claude account's badge has
no pip: Claude is the unmarked default. The badge's accessible name gains "(Grok)".

**Dark theme.** Dark carries the app, so it is held to a floor *and* a ceiling (§0 **R4**), on every surface a tone can actually land on:
- **Contrast (WCAG AA):** `text-2` is at least 5.6:1, `text-3` at least 4.5:1 and `text-4` at least 3.2:1 on `bg`, `surface`, `surface-2`,
  `chrome`, `surface-3`, `chrome-hover` **and** `chrome-selected` — a hovered or selected row included. (The light bullets below deliberately claim only the
  first four: light's `text-3` measures 4.20:1 on `surface-3` and 4.01:1 on `chrome-selected`.) The worst case in the app is the
  `surface-hover` fill, where the three tones still measure 6.15 / 4.56 / 3.24.
- **A ceiling as well:** `text` is held **below 15:1** on `bg` and on `terminal-bg` (13.84 and 14.60). Near-white on near-black measured
  17.39:1, and that halation is what "biting in the eyes" meant; the fix lifts the surfaces, it does not dim the text into mud.
- **`input-border` is at least 3:1 in BOTH themes**, on every surface a control is drawn on (dark 3.14:1 at its worst, light 3.10:1). It
  is the whole affordance of a text field, a select, an unchecked checkbox, a switch track and a radio — those have no fill of their own,
  so WCAG 1.4.11 applies to the stroke. It is the one border token either theme holds to a ratio; light reached it late (§0 R4), having
  drawn its fields with a `border-strong` hairline at 1.50:1.
- **The other borders are dividers, not controls:** `border` (2.24:1 on `bg`), `border-soft` a visible step below it, and `border-strong`
  (3.13:1 on `bg`) are held to "clearly visible" rather than to 3:1, so a card stroke separates without shouting.
- **The surface ladder stays monotonic:** `terminal` → `bg` → `surface` → `surface-2` → `surface-3` → `surface-hover`, every rung a visible
  step off the one below it, so depth still reads with the border off.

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
  - Inputs and selects are white, with an `input-border` hairline that darkens to `text-3` on hover — the same pair dark uses, because
    the stroke is the whole control (§0 R4). It was a `border-strong` hairline at 1.50:1, which is not an edge. This keeps them apart
    from the grey secondary buttons. A disabled field goes back to `surface-2` with `text-2`, so a white box always means the field can
    be edited.
  - The selected segment of a segmented control is a raised white pill with a 1 px shadow.
  - An unchecked switch has an `input-border` track and a white thumb with a shadow.
- **Account colours:** monograms mix a 14% tint (`--mux-account-fill-pct`) with text that takes the colour 36% toward black
  (`--mux-account-text-pct: 64%`). Every account colour reaches at least 5:1 at 8–12 px bold.
- **Elevation:** a light scrim (16%) with two-layer shadows: a 1 px contact shadow plus a soft warm drop.
  - Modal: `0 1px 3px /.08, 0 24px 64px -12px /.28`.
  - Popover: `0 1px 2px /.06, 0 12px 32px -10px /.2`.
  - Float (`--mux-shadow-float`, Tailwind `shadow-float`): `0 1px 2px /.06, 0 3px 10px -3px /.1` — a small control floating on content
    that is not ours (the in-app browser's agent pill, on a web page, most often a white one), where the popover's deep drop reads as a
    dark smudge. Dark: `0 1px 2px rgb(0 0 0 / .16), 0 3px 10px -2px rgb(0 0 0 / .14)`; `.mux-stage` inherits the dark value.
- **Focus ring:** `primary-text` at 90%, which is at least 3.80:1 on every light surface, `chrome-selected` included (4.69:1 on white).
  `primary` cannot carry the ring here: at 85% it measured 2.57:1 on `chrome-selected`, and even at 100% it only reaches 3.05:1 there.
- **Warning outlines:** the disconnected-account row and ring use `warning` at 45% mixed into `border`, over `warning-soft`, instead of a
  heavy brown outline.
- **The dark stage is the one exception.** Inside `.mux-stage` — the Agents tab's Office view, a night-time room (§6.1) — the light theme
  does not apply: the stage re-declares the dark token set and `color-scheme: dark`, `light:` never matches inside it and `dark:` always
  does (both at zero specificity), and code on it takes the dark shiki colours. Its canvas, HUD, close-up and the popovers it opens are
  dark in either theme; the Agents header bar above it follows the app's theme.

**Radii:** 6 (badges, chips, small controls), 8 (buttons, nav rows, account chip, palette rows), 9 (primary/secondary buttons in onboarding,
inputs), 10–12 (cards, modals, window). **Borders:** always 1 px.

## 3. Typography (Geist Sans / Geist Mono)

| Role | Size / weight | Colour |
|---|---|---|
| Onboarding and handoff title | 28–30 / 600 | text |
| Page title (Accounts, greeting) | 22–24 / 600 | text |
| Session title (header) | 13.5 / 600 | text |
| Transcript body | 13.5 / 400, line-height 1.55 | `#D2D3D4` (`transcript`) |
| UI default (rows, buttons, inputs) | 13 / 500 | text or text-2 |
| Secondary line (email, detail) | 12 / 400 | text-2 |
| Section label (CONNECTED ACCOUNTS, ACCOUNT ACTIONS) | 10.5–11 / 600, uppercase, letter-spacing 0.06em | text-3 |
| Meta (message count, context, time) | 11–11.5 / 400 | text-3 |
| Mono: paths, aliases, branch, code, diffs, terminal | 11–11.5 / 400 (500 for emphasis) | text-2 / text |
| Shortcut hints (⌘K, ⌘⇧A) | Mono 10.5–11, in a 6-radius `surface-2` pill with a border | text-3 |

Every px size above is the interface at **100%**. ⌘+ / ⌘− scale it between 90% and 150% as the window's page-zoom factor, not as a font-size
multiplier — so every size, icon, border and radius moves together (13.5 px transcript body is 16.2 px at 120%, and the 40 px title bar and
248 px sidebar grow with it), and nothing has to be restated per step. The terminal's own font size (mono 11.5) is **not** multiplied
separately: page zoom already scales the canvas xterm.js draws into, and scaling it twice would leave the dock the one pane out of step.

## 4. Components (from the design library)

- **TitleBar** (40 px, `chrome`, bottom border). *Superseded by R1: no workspace selector and no connection status.* Original design:
  - Traffic lights on the left, plus a sidebar toggle.
  - Centre: the **workspace selector** pill, with an account-coloured dot, the workspace name, `/`, the mono branch and a chevron.
  - Right: connection status (green dot, "Connected"), a divider, and a **⌘K** hint pill.
  - The whole bar is a drag region; controls are no-drag.
- **Button/Primary:** `primary` fill, dark `#1C0E07` text 13/600 (every Variant A screen in the .pen file; it also keeps contrast ≥ 4.5:1 on the light-theme primary, where white reaches 3.9:1), padding 9×16, radius 8, optional 14 px icon and trailing mono shortcut glyph (e.g. `⏎`, `⌘N`).
- **Button/Secondary (Outline):** `surface-2` fill, `border` stroke, text 13/500–600.
- **Button/Ghost:** transparent fill, text-2 13/600.
- **Split button** (MuxCode addition; `ui/SplitButton`): Button/Secondary with the default action on the left and a 12 px chevron on the
  right, one bordered `surface-2` pill (radius 6) with a `border` hairline between the two; `xs` is 24 px (a list row, beside Stop: 11/500
  label, 11 px icon), `sm` 28 px. The chevron reads pressed (`surface-3`) while its menu is open. The menu is the app's dropdown with item
  descriptions (376 px wide), its default first and focused on open, so ↵ picks it; a footer note (11 text-4, after a separator) may say
  what the main segment does on its own. Closing the menu gives focus back to the chevron, except after a choice that moved it on (Run it
  in a terminal focuses the new tab, where the ↵ it asks for must land).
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
- **Cleared divider:** the same centred pill, with an eraser glyph instead of the ⇄ arrows, reading "Context cleared · 18 min ago" —
  "Context cleared" in text-2, the time in text-4, **no alias and no account colour**. It is the seam `/clear` leaves (ARCHITECTURE
  §5.8d): everything above it stays and Claude's context below it is empty. It comes from the same `account_switch` item as the
  continuation divider, distinguished by its `cleared` flag rather than by both accounts happening to be the same — naming the account
  here would describe a switch that did not happen. On the phone it is a `DividerRow` captioned "Context cleared", with the
  accessibility label "Context cleared, the session carried on with an empty Claude context" and no timestamp, matching how the phone
  already words "Context compacted" against the Mac's "Conversation compacted".
- **Composer:**
  - `surface` card with `border`, radius 12.
  - **Notice slot (MuxCode addition):** one notice may sit 8 px above the card, inside the composer's column, so it shares the card's width
    and centring: on a session's Chat tab the background time-limit notice (§6.1). When a permission card is up the notice moves above that
    card instead, so the card that needs a decision stays next to the input. Mission Control's reply box has no notice.
  - Placeholder "Ask Claude to change something…" (13.5 text-3). On a Grok session it names Grok, the image icon is off with its reason
    and the "/" menu leaves out the commands MuxCode refuses there (§6.22).
  - Footer: attach, `@` mention and image icons; mono `repo · branch`; spacer; the **permission mode chip**; `● claude-work` AccountLabel; a 26 px `primary` send button (radius `control`, 8) with an up-arrow. **The send button never leaves its place:** while a turn runs it is **Queue** (announced unavailable until something is typed, drawn at full strength), it shows a spinner while a send is in flight, and the **stop square** (26 px `surface-3`) sits to its **left**. So a second click on Send or Queue — a double click, or a turn that has just started — lands on the same button and never on Stop. Stop's tooltip reads "Stop this turn — background agents keep running" (esc): it stops the turn, never the agents and workflows running in the background, which have their own Stop in the Agents tab (§6.1). While the process is still starting the button already reads Queue, but there is no Stop (and esc stops nothing): no turn runs yet.
  - **"/" command menu (MuxCode addition; ARCHITECTURE §6, TF 5.6):** typing "/" at the start of the input opens a popover above the card, like
    the `@` file list (same surface, radius, 420 px): a "COMMANDS" header (10.5/600 caps text-3, a spinner while loading) and 32 px rows with
    `/name` in Geist Mono 12.5/500 text, the argument hint in mono 11 text-4 (at most 160 px), and the description in 11.5 text-3 truncated;
    the highlighted row gets `surface-hover`. The list scrolls past 300 px. Empty states: "No commands match “/x”", or "Commands appear once
    the session has started". Tab or ↵ completes the name ("/compact "); ↵ on a fully typed name sends it. `/model`, `/effort` and
    `/rename` with an argument change the session through MuxCode's own controls, and so do `/clear`, `/reset` and `/new` — they clear the
    session's Claude context in place (ARCHITECTURE §5.8d), leaving the seam divider above and an empty composer, and are listed in the menu
    like any other command. `/effort` takes the levels, `default` and **`ultracode`**: a level sets only the level, as dragging does, and leaves the Ultracode
    switch as it is (`/effort low` with ultracode on runs ultracode at Low); `/effort ultracode` is the one pick that sets both, Extra high
    and then ultracode on, as the CLI's own `/effort ultracode` does (TF 5.10); `default` (or `auto`) is the model's default. Anything else is refused
    with "Unknown effort level “x”. Use low, medium, high, xhigh, max, ultracode or default."
    `/clear` is a **prefix**: anything typed after it is the next message and is sent into the fresh context, with
    any attached chips, so "/clear now fix the header" is one keystroke rather than two and the clear never costs what was already written.
    It is therefore the one command that still runs with chips attached. `/exit` is not listed and is refused with a toast. A clear is refused, with a toast, while a turn is running or
    messages are queued behind one — those were written for what is on screen now — and while background agents, workflows or commands
    run, which a clear would end ("Wait for the background work to finish, or stop it, before clearing the context."). Output of local commands (/context, /usage) appears in the transcript as info notes rendered as Markdown (small headings, bold, tables)
    in the note's muted tone. While the menu fades out it keeps its own content. What the owner's **hooks** say appears the same way, as
    notes, never as a message from Claude or the owner (ARCHITECTURE §3): a prompt a hook blocked keeps its bubble, and a warning note under it
    gives the reason ("UserPromptSubmit operation blocked by hook: …"); a Stop hook's feedback to Claude is a warning note between the two
    replies; a hook's message to the owner ("PreToolUse:Bash says: …") and a hook that stopped Claude are info notes, warning ones when it cut
    a turn short. The CLI's own warnings to the owner (a session folder deleted mid-session) are warning notes too, and so is a settings
    file Claude Code skipped: "Claude Code didn't load ~/.claude-work/settings.json: its `attribution` setting isn't valid for this version
    of Claude Code, so none of that file's settings apply to this session." (once per file while MuxCode runs).
  - **Message queue (MuxCode addition; ARCHITECTURE §5.8 · §6):** while Claude works the placeholder reads "Claude is working — ↵ queues a
    message, ⌘↵ sends now". **Send now** (⌘↵, or ⌃↵ as in the terminal) gives the message to Claude at once, in the running turn: whatever
    is running moves to the background rather than stopping, and nothing running in the background stops either. A slash command is never
    sent now: ⌘↵ queues it like ↵. Queued messages sit above the attachments as compact rows (26 px, radius 7, dashed `border-strong`,
    `surface` fill — `surface-2` in light): a 11 px clock glyph (text-3) and "Queued" 10.5/500 text-3 — or a `primary` return glyph and
    "Next" for one an older Claude Code is sending ahead of the rest — then the message in 12 text-2 truncated to one line, and 20 px ghost
    icon buttons: **Send now** (return glyph; only while a turn runs, never on a slash command), **Edit** (pencil; back into the input) and
    **Remove** (x). ↑ in an empty input
    takes them all back for editing, and Stop puts them back into the input instead of sending them. A session out in its own window
    stopped from the main window's Inbox (§6.8, §6.20), and any session stopped by computer control's Stop (§6.19: the pill, Esc twice,
    the menu-bar item, a phone), keeps its rows here instead: held, not sent when the turn ends, they go with the next message sent from
    this composer.
  - **Prompt history (MuxCode addition; ARCHITECTURE §5.18 · §6, TF 5.12):** like the Claude Code CLI, ↑ (or ⌃P) with the caret on the
    input's first row brings back the message sent before, with its attachment chips and the caret at the end; repeated ↑ walks older
    messages, this session's first, then the project's other sessions'. ↓ (or ⌃N) on the last row walks back, and past the newest the text
    that was typed before comes back. Inside a longer text the arrows move the caret as usual. Edits to a recalled message are kept while
    browsing. While a recalled message is shown unedited, the footer shows "History 3/12" after repo · branch (10.5 text-4, tabular
    figures) and the "/" and @ menus stay closed.
  - **Drag-to-upload (MuxCode addition; ARCHITECTURE §6 "The Chat tab as one surface", §5.12b):** on a session's Chat tab the **whole main
    column** is the drop zone — the header, the tab toolbar, the banners, the transcript, the permission card, the queued messages and the
    composer — so a file can be let go anywhere over the conversation, not only on the card.
    - **Overlay:** one for the column. The column dims under a translucent scrim of its own `bg` at 55% with a 3 px backdrop blur, so the
      conversation stays faintly visible behind it, and a dashed 1 px `primary` zone, radius 12, inset 8 px from the column's edges, carries
      a 7% `primary` tint. Centred in it, on an `elevated` pill (`border-strong`, popover shadow): a 16 px `primary` paperclip and
      **"Drop 3 files to attach"** (13/500 `text`) — "Drop 1 file to attach" for one, and "Drop files to attach" when the drag does not say
      how many. The composer card's own zone (a composer outside a chat column, e.g. Mission Control's reply box) keeps the opaque wash
      (`primary` 8% into `surface-2`; into `surface` in light). It never takes the pointer. Both themes, tokens only.
    - **Drop:** every file becomes an **attachment chip** under the textarea — the same chips `@`-mentions use (mono filename, an `x` to
      remove; an image gets the image glyph, as when picked), de-duped against existing attachments — and the composer takes the focus. A
      file with no path on disk (an image dragged out of a web page or Chrome) is first saved into MuxCode's own attachments folder and
      attached by that path; its chip shows the file's own name ("pixel.png"; spaces and other odd characters become "-"), never the
      content-hash prefix of the saved file, which only the tooltip's full path shows. A file over **25 MB** is refused with an error toast "Couldn't attach <name>" and the detail "“shot.png” is
      30.0 MB. Attachments can be at most 25 MB."; the other files still attach.
    - **Paste:** a copied image — a clipboard with an image and no text, such as a screenshot — pasted into the composer attaches the same
      way. A paste with text is ordinary text, even with a file alongside.
    - **Ignored:** a text selection dragged around (it still drops into a text field as text), a drag that started inside the app (a
      transcript image), the right panel (Changes, the terminal and browser docks), the sidebar, and every tab but Chat. A composer that
      cannot send (the account limited or disconnected, a switch under way) shows no overlay and takes nothing.
    - **It never sticks:** the overlay goes on a drop anywhere, Esc, the drag leaving the window or moving onto the right panel, the window
      losing focus, the composer becoming unable to send, and 1.5 s after the drag stops reporting (a cancelled drag that said nothing).
    - Mission Control's reply box has no chat column, so there the card itself is the zone, with the same look filling the card (label
      12.5/500, a 14 px paperclip).
  - **Type to focus (MuxCode addition; §7):** on a session's Chat tab, typing while nothing that takes text has the focus goes to the
    composer — no click first. The first character lands in it, after the draft (nothing is selected or replaced), and "/" and "@" open
    their menus as if typed in the box.
- **Permission mode chip** (MuxCode addition, composer footer left of the AccountLabel; ARCHITECTURE §6, TF 5.9). A Grok session offers Ask
  and Bypass only, the other four disabled with their reason, and ⇧Tab cycles the two (§6.22):
  - `surface-2` + `border` pill, radius 6, a 12 px lucide icon plus the mode's short label 11/500 (icon + label from `permissionModes.MODE_META`).
  - Colour by mode: **Ask** (default) muted text-2; **Accept edits** / **Auto** / **Don't ask** in a `warning` tint; **Plan** in `purple`;
    **Bypass** in `error` with a `shield-off` icon.
  - Click opens a menu of all six modes, each a row with its title and one-line description; an unavailable mode is disabled with the reason
    ("Enable in Settings › Permissions" for Bypass; "Not available on this plan/model" for Auto).
  - **⇧Tab** while the composer has focus cycles the available modes (Ask → Accept edits → Plan → Bypass* → Auto*, skipping the two unless
    available; Don't ask is menu-only) with a small toast naming the new mode, exactly like the Claude Code TUI.
  - **Pending state (MuxCode addition; ARCHITECTURE §5.8 `permissionModePending`):** switching to **Bypass** mid-turn — or while background
    agents, workflows or commands run, which the restart would end — on a session that was not launched with the gate flag defers the
    restart to the next idle boundary, so the chip must not read as already switched. While the change is queued the chip keeps its
    optimistic mode label and colour but is subdued (reduced opacity) with a small 12 px clock/loader glyph left of the label and the tooltip
    "Starts when the current task or background work finishes."; the transcript also gets an info note ("Bypass permissions will start when
    the current task finishes.", or "…when the background work finishes."). The pending look clears the moment the restart runs. Turning
    bypass off in Settings takes effect at once (the running process leaves bypass); it shows pending, with "Bypass permissions turns off
    when …", only when that live switch fails, until the restart without the gate flag.
- **Model & effort popover** (MuxCode addition, the session-header model pill; ARCHITECTURE §5 header right · §6.1 · §5.8). A Grok
  session's lists Grok's models and has no Ultracode switch and no "Use a specific model…" row (§6.22):
  - The header pill reads `<model> · <effort>` ("Opus · High"), or just the model name when the model has no effort setting or
    nothing is chosen; a chevron opens the popover. While ultracode is on, **Ultracode** follows the level ("Opus · High · Ultracode"),
    never replacing it: the word carries the sheen (§4) and the rest of the pill stays `text-3`; it drops off when the session's model cannot
    run ultracode. The name is the CLI's row name, which carries no version ("Sonnet"
    runs Sonnet 5.5 on CLI 2.1.284): the version is in the row's description in the popover, and the pill's tooltip names the id the session
    runs ("Running claude-sonnet-5-5"). A conversation stored with a model value the list has since renamed — `opus[1m]`, which CLI 2.1.283
    lists as `opus` — reads and checks as that row ("Opus"), never as the raw id.
  - The popover lists the account's CLI models (name + description, the running model marked) and an **Effort control** — a horizontal
    **dragger**, not a row of pills: effort is a scale, so it gets a scale. Six stops in order — **Default · Low · Medium · High ·
    Extra high · Max** — evenly spaced along a 4 px `inset` rail (a 1 px `border` hairline inside it) that fills in `primary`
    up to the thumb, inside a 20 px press area the full width of the popover body (≈310 px at the 340 px popover, so ≈62 px between stops).
    The thumb is a 14 px `primary` disc with a 2 px `elevated` halo and a soft drop shadow; the stops are 3 px dots, `border-strong` beyond
    the thumb and `on-primary` at 45% inside the fill, so the passed ones read through it. Thumb and fill glide 150 ms ease-out on a click
    or a key, and move with the finger while dragging.
    A **section row above the track** carries the label on the left (`type-section`, so the popover reads "EFFORT"; a caller may pass its own
    — the New session popover passes that field's label, §6.4) and the current choice's **full name** on the right (11.5 px semibold,
    `text-2`), and only the two **ends** are named under the track — "Default" and "Max", 10.5 px `text-4`, the Max end dimming
    with its stop on a model that lacks it.
    Nothing is abbreviated any more: **Med / X-high / Ultra are gone**, and the full name is what the value row, the tooltips, the pill, the
    palette and the note all say. Under the control sits the **Ultracode switch** (below), then the one-line note: the level's description, or
    a warning when the org caps or the model lowers it; while ultracode is on a second line follows it, "Ultracode: Workflow orchestration at
    any effort level."
    Levels the model does not accept stay **visible as dimmed ticks** the thumb skips — never removed, so the scale keeps its shape — and
    hovering any stop names it over its description or its reason, two lines ("Max" / "Max isn't available for Haiku"). A model with **no**
    effort setting dims the whole track and parks the thumb on Default; it is not a control to drag.
    It is one **slider**, not six tab stops: the thumb takes focus (the 2 px focus ring, §7), ←/↓ and →/↑ move one *reachable* stop,
    Home/End go to the ends, and a slider's ends are ends — no wrap. Pressing anywhere on the track jumps to the nearest reachable stop and
    starts a drag that keeps tracking past the popover's edge, parking on Default or Max when it runs past either end.
  - **"Use a specific model…" row** (MuxCode addition, at the bottom of the model list): a row that reveals a small text input (radius 6,
    `surface-2` fill, `input-border` hairline, mono value) with the muted helper "e.g. claude-opus-4-8". A non-empty, trimmed id runs that model
    verbatim (`--model <id>`) — for a model the CLI accepts but does not advertise. The header pill then names that model: its catalog name when
    the list has that exact id ("Opus 4.8"), else the id as typed (`claude-opus-4-8`) — never a same-family entry such as "Opus" —
    and no model row shows the check.
  - **Ultracode switch** (a switch row under the Effort dragger, in the popover body, and in the New session popover, §6.4 — on the phone
    the row under the levels of the Thinking sheet, §6.17): ultracode is workflow orchestration that runs at **whatever level is picked**
    (SDK `Settings.ultracode`, TF 5.10), so it is a switch beside the level rather than a stop on it. The row is the section label
    **ULTRACODE** (`type-section`) on the left and a 30 × 18 switch on the right (§6.3's switch). Its one-line description, "Workflow
    orchestration at any effort level", shows in the note under the control while it is on. A level never turns it off and turning it on or off
    never moves the level; the palette has "Turn ultracode on" / "Turn ultracode off" for it (§6.6).
    It is more than a level, so it says so: while it is on the switch's track and the label carry a slow animated **gradient sheen** —
    `primary` → `purple` and back (§2; the `-text` tones for the label, clipped to the glyphs, the fill tones for the track), one image width
    swept over 3.2 s, linear, looping — the way Claude Code's own CLI shimmers the word; the pill's "Ultracode" carries it too. The effort
    dragger itself never animates, and nothing else in the app uses the sweep. Under `prefers-reduced-motion` the sweep **stops** rather than
    speeding up: the gradient freezes at one position and stays a legible static primary→purple band, in both themes (§7).
    The row is **dimmed and disabled** with the tooltip "Needs an xhigh-capable model" when the session's model cannot do Extra high
    effort, and a stored ultracode preference on such a model shows off, never on. It is not drawn on a Grok session (§6.22). Switching it
    is optimistic; if the account lacks workflows or the model can't run it, a `warning` toast explains ("Ultracode needs workflows enabled
    and an xhigh-capable model on this account") and the switch falls back.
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
- **Toasts:** a 360 px stack at the top right, 136 px from the top (below the title bar, the session header with its Session account chip, and the session toolbar), newest last. They sit above dialogs but below menus, popovers and tooltips, so an open menu stays clickable while a notice shows. Never at the bottom: there they covered the composer's AccountLabel and Send / Stop (right panel hidden) or the terminal dock. A notice about one session ("this session dropped to Ask") starts with its title in curly quotes, “Fix flaky login test”: …, unless the window is showing that session: shown over another session or page, it must say which one it means.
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
  - **A command typed in** (MuxCode addition; §6.1 background time limit): a tab labelled with the command's first line, the command on
    its prompt line and not run, and a one-line info bar over the screen (`inset`, a `border-soft` rule under it, 11.5 text-2, a 13 px
    `info` glyph in text-3): "Typed in for “Start the dev server”. Press ↵ to run it; this terminal has no time limit." The bar goes once ↵
    runs it. Until the shell's line editor is ready it reads "Typing in “Start the dev server” once the shell is ready…" with a spinner
    (a ↵ pressed then waits for the command, a second at most); a shell that never says it is ready (within 30 s) gets nothing typed, and
    the bar says so — "This shell never said it was ready, so “Start the dev server” wasn't typed in. Copy the command to run it here." —
    with a ghost **Copy the command** button. A command with a line break or any other control character is never typed in (it could run
    by itself): it is copied instead.
- **Modal** (switcher, palette):
  - 620 px wide, `#24262B` (`elevated`) with a `#64676D` (`border-strong`) stroke, radius 12, a large soft shadow, over a `rgb(8 9 11 / .72)` scrim. The two fills are the .pen structure at the re-tuned dark values (§0 **R4**); the scrim is unchanged.
  - Search header row: icon, 15 px input, and a context chip on the right.
  - Footer hint bar: `↑↓ Navigate`, `↵ Select`, `esc Close` in text-3 with small key pills.

## 5. Variant A layout (1440 × 900 reference; must work down to 1100 × 700)

```text
┌ TitleBar 40 ─────────────────────────────────────────────────────────────────────────────────────┐
├ Sidebar 248 ─────┬ Main (flex) ───────────────────────────────────────┬ Right panel 360 (toggle) ─┤
│ Search ⌘F   38   │ Header 52: title / meta · model · Session account   │ Changes header 40         │
│ Workspace groups │ Toolbar 36: Chat Files Git Tasks Agents Term Browser│ File list (scroll)        │
│  sessions…       │ Conversation (scroll; padding 20×28; gap 22)        │ Commit box                │
│ + New session    │  max text width ~760                                │ Terminal dock (resizable) │
│ Footer: Accounts │ Composer ~96                                        │                           │
│         Settings │                                                     │                           │
└──────────────────┴─────────────────────────────────────────────────────┴───────────────────────────┘
```

- **Resizing:** follow R2. **Collapsing:** the sidebar collapses with the title-bar toggle. The right panel can be hidden (⌘⇧C) and hides automatically below 1180 px width. That 1180 px is **CSS px**, so it moves with the text size (§3): at 120% a 1360 px window measures 1133 CSS px and the right panel auto-hides. That is intended — it is exactly the layout the window would get if it were dragged that narrow at 100%.
- **Toolbar tabs:** 16 px icon + 13 px label; active tab gets a `surface-2` fill with text colour; counts sit in text-3 ("Git 9", "Tasks 3", "Agents 2"). The **Agents** tab (bot/workflow icon) sits between Tasks and Terminal; Terminal keeps ⌘5 and Agents is ⌘6. Its count is the running background-task count. The **Browser** tab (app-window icon, the browser chip's) is last, ⌘7, and carries no count — a tab count would read as unread work when it is only how many pages the agent has open. It does carry a **6 px dot** at its icon's top-right corner (2 px `bg` ring) while something is happening now: `primary` with the live pulse while Claude is using the browser (it lingers 600 ms after a tool ends, so back-to-back tools read as one stretch), `warning` and still while a page waits for the owner (that wins). Hidden while the Browser tab is the selected one. The tab's accessible name gains ", Claude is using the browser" / ", a page is waiting for you". A dot says "happening now", not "how many", so the no-count rule stands. **Below 860 px of toolbar** every tab but the selected one drops to its icon — the label goes `sr-only`, not away, so the tab keeps its accessible name and its tooltip: seven labelled tabs plus the browser chip and the MCP indicator do not fit a main column near its 520 px floor, and a row that still names where you are beats one that names nothing.
- **MCP indicator** (right of the toolbar): a plug icon, "3 MCP servers", "from claude-work" in text-3, and a chevron that opens a popover listing servers with status.
- **Browser chip** (MuxCode addition, left of the MCP indicator; §6.13, §6.14): an app-window icon, the label 11 (max 140, truncated), a 7 px status dot and a chevron, in the MCP indicator's 26 px outlined style. With an agent browser profile: the profile's 7 px colour dot and its name, the dot for its Chrome; otherwise "Chrome" while Claude in Chrome is on (the dot for its connection) or "Browser", dashed and muted, when both are off. **It makes it obvious the agent is using the browser** (whenever the session is on screen, not only while the browser is watched), and only while the profile's Chrome runs: a **tab badge** after the name whenever the session has a tab open — a panels icon 11 and the count in mono 10 tabular, `h-4 rounded-[4px] px-1 bg-surface-3 text-text-2` — counting the SESSION's own tabs (Claude's and the owner's), never other sessions' on the same profile; while Claude is using it, a `primary` border at 55% (light: `primary-text` at 50%) and the app-window icon in `primary` (light `primary-text`) with the live pulse — reduced motion keeps the colour and stops the pulse; while a page waits for the owner (a dialog or file chooser their own action opened), a 6 px `warning` dot at the badge's top-right. The `aria-label` says it: "Agent browser: Harbor tools, 2 tabs open, Claude is using it." (and ", a page is waiting for you").
- **Agents pill** (MuxCode addition, left of the MCP indicator): shown whenever any non-ambient background task is running — a small `primary` spinner and mono "3 agents · 1 workflow" (TUI wording), even while the session's main phase is idle. Clicking it opens the Agents tab. Hidden when nothing runs. See §6.1.
- **Header right:** a model select pill showing the resolved display name from the session account's CLI model list ("Opus ⌄"; the .pen file's "Opus 4.5" is a placeholder, never hardcoded), then the Session account chip.
- **A session window** (§6.20) is this frame without the sidebar: TitleBar 40 (traffic lights; the session's name, project and account
  in the centre; Move back, the "need you" pill, the right-panel toggle and the ⌘K pill on the right) over [Main | Right panel]. It is
  at least 560 × 480, and its right panel hides below 931 px (R2). **While a session is dragged out** of the main window, the tear-off's
  drop zone covers [Main | Right panel], never the sidebar (§6.20).

## 6. Screen specs

### 6.1 Active coding workspace (A `SrMh4`)
- **Transcript:**
  - Assistant turns start with a 20 px Claude mark (primary asterisk tile, radius 6). User turns start with a 20 px monogram of the user's initial (from git `user.name`, else "Y").
  - **A Grok turn** (MuxCode addition; ARCHITECTURE §3 ACP to ChatItem) starts with the Grok mark instead: a tile of the same size and
    radius, `surface-3`, holding a bold "G" in `text-2` at half its side — the provider pip's glyph (§2), an in-house mark, never xAI's
    logo. The mark follows the segment that wrote the turn, so a session continued from Claude on Grok shows the asterisk above the divider
    and the "G" below it; the turn's accessible name is "Grok", the typing dots read "Grok is working", and the pending turn after a send
    shows the mark of the agent the session runs on now. A Claude turn is unchanged.
  - No chat bubbles; turns are left-aligned blocks with gap 22.
  - Assistant text uses markdown: headings stay small (14/600), code spans are mono with a `surface-2` pill, and code blocks get the diff-card styling without +/−.
  - Tool calls in a turn group into one tool summary card. Edit/Write/MultiEdit also show a diff card, collapsed after 12 lines with "Show all".
  - Bash output shows in a mono block, max 12 lines with expand. A command that went to the background shows the CLI's own launch line
    ("Command running in background with ID: …"), and its header gets a link to its task, left of Copy, while one is linked to the call:
    **"In background ›"** — a 6 px `primary` dot with a 3 px halo, 10.5/500 `text-2`, a `surface-2` fill on hover — then **"Stopped ›"**
    (or "Finished ›") with a muted square dot in text-3. Its tooltip reads "Running in the background · show it in Agents ⌘6" ("Stopped at
    its background time limit · restart it in Agents"). It opens Agents › List on the row (below), with its Restart menu open after a
    time-limit stop.
  - Subagent (Task/Agent) calls appear as a tool row that expands to nested rows.
  - Thinking appears as a collapsed "Thinking…" row in text-3.
  - TodoWrite/Task tool updates render as the task checklist, showing the latest state only.
  - User attachments and @-mentions render as file chips under the message.
  - A long conversation opens with its newest messages. At the top, after "Show N earlier messages" has revealed everything loaded, a pill "Load N earlier messages" (same style) fetches the previous page; the reader stays on the message they were reading.
  - Output Claude Code retracts (a refused response retried on another model) disappears, and a small info note says it was retried.
- **Continuation divider** wherever the session changed account (ARCHITECTURE: segments).
- **Permission request:** an inline card above the composer, styled like a tool card with a warning left bar.
  - Tool + target, then buttons **Allow** (primary), **Always allow** (secondary, only when Claude Code offers a rule and does not mark the
    request as one it asks about every time) and **Deny** (ghost).
  - Hints: ↵ allow, esc deny.
  - **A request Claude Code asks to have confirmed deliberately** (`default_to_no`, ARCHITECTURE §6, TF 5.5) is laid out the way Claude Code's
    own dialog lays it out: **Deny esc** first (secondary) and the card's default, then **Allow** (secondary, no key), and under the buttons
    "Claude Code asks you to confirm this one deliberately." (11.5, text-3). ↵ does nothing; esc still denies; a click allows.
  - **A Grok request** (§6.22) asks "Allow Grok to use Write?", offers **Allow for this session** only for a session-scoped option, and,
    because Grok's deny ends its whole turn, says so under the buttons; a note typed in the composer goes as the next message.
- **Plan card (MuxCode addition; ARCHITECTURE §6, TF 5.9):** when the pending permission is an `ExitPlanMode` request, the prompt becomes a
  distinct plan card in `purple`/planMode rather than the generic tool prompt. It renders the plan markdown (from the assistant's last message,
  since the tool input carries no plan) and three actions, each with a keyboard shortcut: **Approve & auto-accept edits** (primary — switches the
  session to Accept edits), **Approve & ask before edits** (secondary — switches to Ask), and **Keep planning** (ghost — stays in Plan; a small
  field can carry feedback). The composer mode chip updates to the chosen mode once Claude acknowledges. A plan marked to confirm
  deliberately (none has been seen) puts **Keep planning** first and drops the approvals' keys and the primary fill, as the tool card does.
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
  composer chip. A Grok session's badge follows the mode it runs: a Plan stored from a Claude segment runs (and reads) as Ask there.
- **Grok sessions** (MuxCode addition): the header, toolbar, composer and cards of a session on a Grok account leave out or disable what
  Grok does not have, each with its reason — §6.22.
- **Availability banner** (B `smqda` style):
  - Pinned under the toolbar when the session account is limited or disconnected, with an hourglass icon.
  - Title: "claude-work isn't available for new requests".
  - Detail: "Session limit resets at 3:45 PM (in 1h 12m). You can wait, or continue this session with another connected account."
  - Buttons: **Switch account** (secondary; opens the switcher) and **View account**, plus a dismiss ×.
  - When the account is disconnected, the button is "Reconnect", and the title is "claude-work needs to be connected again". When a turn
    found its sign-in dead (MuxCode addition; ARCHITECTURE §5.6), the detail starts with the reason: "Sign-in was revoked. Sign in again to
    keep working here, or continue this session with another connected account." ("Sign-in expired.", "Sign-in failed.").
- **Background time limit** (MuxCode addition; ARCHITECTURE §5.2 · §6, TF 5.8): since CLI 2.1.288 an Agent SDK session's background
  `Bash` command is stopped at its timeout — 30 minutes by default, the call's own `timeout` up to 2 hours, and a command moved to the
  background mid-run 30 minutes after the move — and no frame carries the deadline. So every time shown is an **estimate** and says so
  ("about", "≈"), and an early one (the CLI's two env knobs can only raise the limit). It applies to a chat session's background shells
  only: not Monitor tasks (no deadline), not a terminal session (the TUI's pty has no limit). A background `Bash` whose description says
  "monitor" is listed as a monitor but still counts once its Bash call is loaded, and its time-limit stop always does (a Monitor task is
  never stopped there). Three places read the one estimate, so they
  cannot disagree: the Bash card's link (above), the List row's time bar and Restart (Agents tab, below), and **the notice above the
  composer**:
  - **Compact Banner** (`Banner size="compact"`): one 40 px line in the composer's notice slot (§4) — a 24 px icon tile (radius 6), the
    title 12.5/600 with its detail inline in 12 text-3 (mono parts 11 text-2, "·" separators in text-4), `sm` buttons and, where there is
    one, the ✕ `IconButton sm`. Below about 720 px of column it wraps to two lines with the actions underneath (900 px for the stopped
    notice's three actions, which leave an 800 px column no room for its title and command); the detail truncates and then drops first,
    and the title truncates only once no detail is left. Its tooltips are the app's own (no arrow, at most 280 px). It is a polite
    status, whatever its tone.
  - **Soon** (`warning` tone: `warning-soft`, `warning-border`, `timer` glyph), from about 5 minutes before the estimated stop: "The dev
    server stops in about 5 min" · `npm run dev` · started 2:02 PM · ≈ 30 min limit ⓘ. The countdown follows the minute; past the estimate
    it reads "The dev server may stop any moment", and 5 minutes after that it steps aside until the stop comes. The ⓘ tooltip: "Stops at
    about 2:32 PM. That's an estimate, not a deadline from Claude Code." over "Claude Code stops a background command 30 min after it
    starts, or at the timeout Claude asked for (2 h at most), and doesn't say when. Terminals in MuxCode have no limit." Actions: **Move it
    to a terminal** (secondary, terminal glyph) and **Let it stop** (ghost, a `warning` wash on hover); no ✕ — Let it stop is the
    dismissal, for this command's notices and its stopped notice too. Move opens the terminal tab of "Run it in a terminal" while the
    background copy keeps running: the tab's info line says "Press ↵ to stop the background copy and run it here; …", and that first ↵
    stops it (Stop's `stop_task`) and waits for the stop to land, at most 6 s, under "Stopping the background copy so its port is free…",
    before the command runs.
  - **Stopped** (neutral `info` tone: `surface`, `border`, `circle-stop` glyph): "The dev server stopped at its time limit" · `npm run dev`.
    Actions: **Run it in a terminal** (secondary), **Ask Claude to start it again** (ghost; its tooltip, end-aligned, shows "Sends Claude
    this message:" over the exact message in quotes and "It waits in the queue if a turn is running."; disabled with the reason as its
    tooltip when the account can't send), **Show in Agents** (ghost: the List row) and ✕.
  - **In a terminal** (neutral, terminal glyph) after Run / Move: "The dev server is ready in a terminal" · press ↵ there to start it · no
    time limit in a terminal ("press ↵ there: the background copy stops first" after Move), and ✕. It goes once ↵ runs it there; a tab
    closed before that brings the notice back. It is the lowest state: while another command is soon or stopped that one's notice shows
    instead (the tab's own line still says ↵ runs it), and it goes for good once Claude starts the same command again.
  - **Cleared** when Claude starts the same command again; the new command gets its own notice before its own estimate. **Several**
    commands at once: one notice, "2 background commands stop in about 5 min" ("… stopped at their time limit", "… are at or near their
    time limit"), with **Show in Agents** (the first) and ✕.
  - **The name** comes from the Bash call's description without a leading Start / Run / Launch / Serve ("Start the dev server" → "The
    dev server"); when that does not fit, the command in mono ("`npm run dev` stops in about 5 min"). **The restart message** is one
    ordinary message sent with ↵ (queued while a turn runs, never sent now): "Start the dev server again: run `npm run dev` in the
    background with a 2-hour timeout (7200000 ms), the most Claude Code allows." **Run it in a terminal** opens a new tab in the session's
    terminals (the dock when the right panel is on screen, else the Terminal tab) in the session's folder, labelled with the command,
    the command typed in and **not run** (§4 Terminal dock); a command with a line break or any other control character is never typed:
    **Copy the command** stands in, its tooltip saying why ("It has a line break or another control character, so MuxCode won't type it
    into a terminal, where it could run by itself.").
- **Agents tab (background work — MuxCode addition, not in the .pen file; ARCHITECTURE §5.8 · §5.8e · §6, TF 5.8):** the ⌘6 tab for this
  session's sub-agents, workflows and background tasks (live frames merged with the on-disk journals). Three views over one view model
  (ARCHITECTURE §6 `agentsViewModel`, now `@shared/agents/viewModel`): **Graph** (the default — the Live graph style, below), **Office** (the Night shift style) and
  **List**. Ambient tasks never show. With no other task at all the tab is the EmptyState "No background work" ("Sub-agents and workflows
  this session launches in the background show up here, with their progress and a Stop button.") and nothing else — no header bar.
  - **Which view shows.** The header toggle picks for this session for the window run (in memory; a reload forgets it); **Settings ›
    Appearance › Agents view** (Graph · Office · List: "What a session's Agents tab opens with. Graph shows phases and live monitors; Office
    is the 3D night-shift room; List is the plain list.") is the one persisted default, and unset reads Graph. First rule that applies:
    1. Nothing Graph or Office can draw (only shells, monitors or remote tasks) → **List**; Graph and Office are disabled with "Nothing to
       draw: this session's background work has no sub-agents or workflows."
    2. Office asked for on a Mac without WebGL 2 on hardware graphics → **Graph** under an info banner "Office isn't available: Office
       needs WebGL 2 with hardware graphics, which isn't available here. Showing Graph."; Office is disabled with that reason, in the toggle
       and in Settings.
    3. Office asked for but it stopped (its chunk or files failed to load, or the graphics context was lost) → **Graph** under "Office
       stopped: <reason>" with **Try again**. A second lost context in one run is final: no Try again, Office disabled until the app restarts.
    4. Otherwise what was asked for. A blank canvas is never an outcome.

    A disabled option stays focusable: `aria-disabled`, 40% opacity, `cursor-not-allowed`, a tooltip with the reason and sr-only
    ", unavailable: <reason>"; picking it does nothing.
  - **Scope.** Graph and Office draw one scope: one workflow, or **Sub-agents** (every standalone agent, nested ones included). First rule
    that applies: the scope picked in the header, while the session has it; else **the scope already on screen**, while the session has it
    (a finished workflow still counts, so the view never jumps away when a workflow ends); else the live workflow with the most live agents
    (ties: the newest); else Sub-agents when a standalone agent is live; else the newest workflow (by end, else start); else Sub-agents.
    So live work picks the scope only until one is on screen, and the default returns only when the shown scope disappears. The scope on
    screen is remembered **per session** for the window run: leaving the Agents tab, or the session, and coming back shows the same scope
    while the session still has it (a reload forgets it). An explicit pick always wins, lasts for the window run, and closes any open
    monitor.
  - **One polite live region** (Graph and Office only) says what changed in the scope on screen — "Schedule writer finished.", "Type
    checker failed.", "2 agents started." — at most one sentence every 2 s. A scope switch is not announced: the header says it.
- **Agents header bar (40 px; the Git tab's bar: `border-b`, 16 px sides, 10 px gaps).** Breakpoints are the bar's own content width.
  - **Left:** the scope icon (13 px text-3: the workflow glyph, or a bot for Sub-agents), then the scope — a pill `Select` "Show agents of"
    (mono, 132–240 px, keeping its width while the subtitle gives way; each option its name over "5 agents · 2 running" or "4 agents ·
    finished") when the session has more than one scope, else the name in mono 12/500 — then the subtitle in 11 text-3 ("Workflow · 3
    phases · started 6 min ago", "5 agents · started 2 min ago") only at ≥ 1080 px and first to shrink, then the **state counts** in mono
    10.5 text-3 tabular, zero counts left out: ● working (`primary-text`) · ◌ queued · ✓ done (`success-text`) · ✗ failed (`error-text`) ·
    ⏸ no activity (`warning-text`; "paused" when every one of them is paused). All of them at ≥ 880 px, only working and done from 740 to
    880, none under 740 (the canvas and its legend still show every state); the counts clip before they push an action off the bar.
  - **Right:** "N other tasks" (11.5/500 text-3, underlined on hover; shells, monitors and remote tasks) switches to List, shown outside
    List when there are any; the **Graph | Office | List** `SegmentedControl` (sm, "Agents view"; lucide Network / Armchair / List, labels
    sr-only under 600 px); and one **Stop workflow** (danger sm) for a stoppable workflow, confirming "Stop workflow?" — "Stopping <name>
    ends its running agents. Finished work is kept, and the workflow can be resumed later." A live run of a terminal or external session
    shows "/tasks" (10.5 text-4, tooltip "Stop it from the terminal with /tasks") instead. There is no per-agent Stop in a workflow.
    Rightmost, while two or more backgrounded tasks of this chat session can be stopped (any view; the running turn's own foreground
    command or sub-agent never counts), **Stop all** (danger sm), confirming "Stop all
    background work?" — "Stopping ends the N agents, workflows and commands running in this session. Finished work is kept. A turn Claude
    is in goes on." It is the terminal's Ctrl+X Ctrl+K: the composer's Stop stops the turn only. A task ending while it is open leaves it
    open; it never opens by itself. With it the state counts give way 70 px sooner (≥ 950 all, ≥ 810 working and done).
  - **In List** the left reads "Background work · 2 running · 5 finished" and only the toggle (and Stop all) sits on the right.
- **Live graph (the Graph view; "Agents view styles" below).** DOM + SVG on a dot grid (`text` at 7%, a 20 px pitch that scales with the
  zoom). No hex anywhere: every tint is a token or the agent's colour.
  - **Lead** (left; a focusable group, nothing to open): the Claude mark and "Lead session", the session's account alias and model on two
    mono lines (10.5 text-4) — the model named as the header pill names it ("Sonnet", never the `claude-sonnet-5-5` it runs; the phone's
    lead tile and page do the same, `leadModelName`), a state pill (Orchestrating · Paused · Finished · Failed · Stopped · Ended), rows Agents ("5 so far" while
    live), Tokens (the workflow's own; "Agents' tokens" when it is the agents' sum) and Elapsed, and at full density the run's description
    (11 text-3, three lines). Full 176 × 212, standard 164 × 168, compact 148 × 144 (no Tokens row).
  - **Columns**, one per phase in index order (a phase an agent names that the list lacks is added; agents with no phase go in a trailing
    "Agents" column; Sub-agents is one "Agents" column without a number). Header (46 / 42 / 40 px): a mono chip "01", the title 13/600 (its
    detail as the tooltip), the progress — "1 of 3 done so far" while the run is live, "1 of 3 done" after it, "No agents yet" when empty —
    inline at full density and on its own line otherwise, a "✓ N ⌃ / ⌄" chip (tooltip and name "Hide N done" / "Show N done") once
    anything is done, and a 2 px bar split done `success` · live `primary` · failed `error` · queued and stopped `surface-3`.
  - **Column body:** the "✓ N done" stack first — folded by default when two or more are done and the column still has other work or the
    scope has 8 or more agents — then the other agents in slot order (start order for Sub-agents), then "+N queued" past the first three
    queued ghosts. A failed agent never folds. An empty column shows a dashed "No agents yet".
  - **Density**, from the canvas's measured size (the tab minus the timeline): under 640 px wide the **rail**; otherwise **full** when the
    whole graph fits at 85% or more, else **standard** at 80% or more, else **compact**, which holds at least 75% and pans sideways rather
    than shrink. Fit = min(1, (w − 32) / world width, (h − 32) / world height), so tall columns push toward the smaller densities.

    | Density | Cards | Column / gap | Lead |
    |---|---|---|---|
    | Full | every agent a 280 × 236 card with a 7-row monitor | 304 / 40 | 176 × 212 |
    | Standard | agents at work and failed ones a 248 × 168 **monitor card** (4-row monitor); queued, starting, done, cached, stopped, ended and unfinished a 52 px row | 268 / 32 | 164 × 168 |
    | Compact | every agent a 220 × 64 row | 244 / 32 | 148 × 144 |
    | Rail | one scrolling column: 52 px rows, 30 px phase rows, a connector line down a 22 px gutter; no zoom | — | a 52 px row |

    A standard graph whose Fit is set by its height widens its cards into the spare width (to 300 px) at the same scale, so names are not
    cut beside their pills. A scope with a single column (Sub-agents, a one-phase workflow) wraps it into up to four **lanes** — runs in
    order, split so the tallest is as short as possible, a lane more only when that shows the graph more than 2% bigger; each lane is a
    keyboard column and gets its spawn edge at the header. A multi-phase workflow never wraps.
  - **Full card:** a 30 px header (a 28 px circle monogram in the agent's colour, with a 14 px success check once done; the name 13/600;
    mono meta 10.5 text-4 "Explore · sonnet · high effort · worktree · retry 2", the generic `workflow-subagent` type left out and the effort
    only when the Agent call asked for one; the 20 px state pill), the
    128 px mini monitor (a 20 px bar: kind icon, path or command, and on the right **LIVE** with a pulsing `primary` dot while the agent
    is in a call or thinking, or "updated 8s ago" for CLI prose), an 18 px activity line (icon in the agent's colour, verb 12/500, mono
    target, and on the right +a −d in `success-text` / `error-text`, test counts, or a short text), and a 14 px mono footer ("12 tool calls"
    · "2m 14s · 18.4k tok"). The monitor is decorative; the card's name says "<name>, <state>, <activity line>".
  - **Monitor card** (standard): the full card tightened — a 28 px header with a 24 px monogram, a four-row monitor (82 px; a status
    screen is a 15 px mark over two one-line rows, and prose drops its age row because the bar says it), a 16 px activity line and a 12 px
    footer. **Row** (standard and compact): 24 px monogram, name 12.5/600, the activity line 11 text-3, a state dot (pulsing while
    active) and — only while the agent is at work (live, not starting) — a 34 × 24 thumb of three bars hinting its screen (a diff, or a
    command and its test result); a waiting, finished or failed row gives that room to the name.
  - **States on a card.** Queued and starting agents are **ghosts**: a dashed border in the agent's colour at 55%, the content at 55%,
    the monitor breathing (`mux-ghost-breathe`, §7) — "Queued · waiting to start", "for 0:42", or "Starting…". A failed card has an
    `error`-tinted border and the error on its monitor; stopped, ended and "Didn't finish" cards sit at 70%; a working card's border is
    tinted `primary`; the agent whose monitor is open has a `primary` ring. Pills: working states in `primary-soft` / `primary-text` with the
    pulsing dot, named by what the agent does ("Writing", "Running", "Reading", "Searching", "Browsing", "Delegating", "Working",
    "Thinking", "Starting", "Wrapping up"); "No activity" and "Paused" in `warning`; "Queued" dashed; "Done" `success`; "Cached"
    `surface-3` with `success-text`; "Failed" `error`; "Stopped", "Ended (process exited)" and "Didn't finish" muted. **Running is
    `primary` in every Agents view**, List included.
  - **Identity colours:** six — the browser-profile swatches without `primary` (#6A9BCC, #7FB069, #C58AF9, #E3B341, #4FB3BF, #E07A9E), since
    an agent coloured `primary` would read as the running or selected one. A workflow agent takes its slot's (slot mod 6, so a retry keeps
    its colour, card, lane and desk), a standalone agent its rank by start time. Agent monograms are **circles** in the outline style, so an
    agent never reads as an account (square).
  - **Edges** (SVG under the cards, decorative): the lead spawns the first phase with agents (and any agent without a phase), or each
    sub-agent — one edge per card while the column shows four cards or fewer and does not wrap, else one to its header. Phase → phase edges
    run header to header with a badge at the middle: a check once the earlier phase is done, a dot while the later one runs, dashed while
    waiting. Active `primary` 1.5 px, done `success`, waiting `text-4` dashed 3/3, failed `error`. Nothing moves along them.
  - **Timeline** (under the canvas): "TIMELINE", its key (◆ spawned · ● done · ▎ failed · ▎ test failure in `error-text`) and "6m 2s
    elapsed · 5 agents so far"; one 16 px lane per agent (a 160 px name column: circle monogram, name, "retry 2"), the queued wait dotted
    and the run a 4 px bar in the agent's colour at 70%, marks at spawn, finish and failure, a test-failure mark only from the agent's own
    test summary, and a `primary` "now" line while the scope runs. Five ticks in m:ss from the scope's start (the last "now" while live;
    the end labels sit inside the axis). Height 46 + 16 × lanes, whole lanes only — at most four on a tab 1100 px or wider, three below; the
    rest scroll, the axis outside the scroll. It collapses to a 28 px "Timeline ▸" row in the rail and on a tab under 560 px tall; the row
    and the heading toggle it.
  - **Zoom** (bottom right, a 32 px `elevated` bar): Zoom out (tooltip shortcut "−") · the real percentage (a compact graph held at 75%
    reads "75%"), which is a button: it goes back to **100% about the centre**, and its tooltip names the gestures — "Reset to 100% · ⌘ +
    scroll or pinch to zoom · drag to pan" · Zoom in ("+") · **Fit** ("0"). The user's range is **25–200%**: 25% shows a crowded
    workflow whole, 200% makes a mini monitor readable. It is kept apart from the density thresholds above, so Fit still picks full,
    standard, compact or rail exactly as before. One step is × 1.15, and a step back is ÷ 1.15. Fit applies itself on first layout, on a
    resize, a density or scope change and whenever the graph grows or shrinks, until the user pans or zooms by any of the gestures below;
    Fit (or 0) turns it back on. Below 50% the dot grid doubles its pitch, so it stays a grid rather than a grey wash. **Legend** (bottom
    left): only the states the scope has.
  - **Gestures** (`graph/wheelZoom.ts`; the owner asked for mouse zoom):
    - **⌘ + scroll or Ctrl + scroll** zooms about the pointer, with a mouse or a trackpad. A **pinch** is the same gesture and follows the
      fingers at any UI scale (× e^(−deltaY / 100), at most × 1.35 per event). A mouse-wheel notch is exactly one step, however far macOS accelerated it.
    - **A plain mouse wheel** zooms about the pointer, one step per notch. Settings › Appearance › **Mouse wheel** decides this:
      **Zooms** (the default) or **Scrolls** (the wheel pans, and only ⌘ / Ctrl + scroll zooms). **A trackpad's two-finger scroll
      always pans.** The browser does not say which device sent a wheel event, so the graph infers it, conservatively. A notch is
      a whole number of Chromium wheel ticks (wheelDeltaY 120 each, divided by the UI scale) on one axis, not a trackpad's
      wheelDeltaY = 3 × deltaY, and never within 250 ms of trackpad input. Whole ticks that are also 3 × deltaY (a notch macOS
      accelerated to exactly whole lines, or a trackpad flick on a whole tick) count as the wheel within 250 ms of a notch, so a spin
      keeps zooming, and as the trackpad on their own. Only clear trackpad input holds the next 250 ms, so one doubtful event never
      turns the rest of a spin into a pan. A wheel it misses pans, as the graph always did, rather than a trackpad jumping the zoom
      mid-scroll.
    - **Shift + scroll** pans sideways, in either setting.
    - **Drag** to pan: empty canvas with the left button, or anywhere (cards included) with the middle button. A drag never selects text.
    - **Double-click** empty canvas to zoom in one step about the point; **⌥ + double-click** zooms out one step. On a card a
      double-click does whatever the card does.
    - **Keys** (§7): **+** or **=** zoom in, **−** zooms out and **0** fits, while focus is inside the graph. A press on the canvas (a
      click or the start of a drag) puts it there, unless it already is, so the keys work straight after a click and never land in a
      text field focused elsewhere. The new level is announced in the tab's polite live region ("Zoom 98%", "Zoom to fit, 85%").
    - Wheel events are applied once per animation frame. The buttons, the keys, a double-click and Fit ease over 160 ms (nothing eases
      under reduced motion, §7); the wheel, a pinch and a drag follow the hand.
  - **Expanded monitor panel** (a card clicked, or ↵): the canvas becomes the rail — a 256 px list of every agent beside the panel, hidden
    under 900 px — and the panel (radius 12, `bg`). Header 62 px: a 32 px monogram, the name 15/600, the state pill, LIVE, a mono meta line
    (type · model · effort · worktree · retry · "started 2m ago" · tokens); a **Live monitor | Transcript** segmented control (sm, "Monitor");
    previous / next agent; **Stop** (danger; standalone live chat agents only, "Stop agent?" — "Stopping <name> ends it now. Work it has
    already finished is kept."); Close ×. **Live monitor:** the call at full size on the left — an edit as a real diff (`DiffView`, "hunk n
    of n", "writing…" while it runs), a command as `$ command`, its output tail, its test line and a footer "running 0:12", a read as its
    path, "Lines 40–70 of 212", a range meter in the agent's colour and "Reading. The file's contents are not shown here.", a search as its
    pattern and matches, anything else as its screen — beside a 290 px column (stacked under the monitor, all of it scrolling, when the
    panel is under 1100 px): NOW (the call on screen and its status, or the CLI's prose and its age, or the state), ACTIVITY (recent calls
    newest first — status, tool, target, age — headed "12 tool calls" from the task; the tool name 11.5/500 in a 76 px column, wide
    enough for the longest built-in name (NotebookEdit, ExitPlanMode), so every target starts after the same 8 px gap; a longer name,
    an MCP tool's, ends in "…" and is whole on hover), TESTS (only with a test summary: framework, counts,
    a passed / failed / skipped bar, its age) and DETAILS (type, model, effort, **Started by** — the name of the agent that started this one,
    when that agent is in the view — phase, attempt, worktree branch chip, started clock, elapsed, tokens). **Transcript:** the agent's
    read-only transcript (the drawer's body), fetched on open, on Refresh, and once when the agent stops being live — never polled.
    Footer 40 px: "Read-only · watching live" (or "Read-only"), the elapsed time, and "esc Back to graph".
  - **Keys and ARIA:** the canvas is one `group` ("Agents graph: <scope>") with one Tab stop; the arrows rove over the lead, the cards and
    the stack rows, and + / = / − / 0 zoom and fit (§7). Each column is a `list` ("Phase 1 Implement, 1 of 3 done so far"); each card one `button` named "<name>, <state>,
    <activity line>" and described by its meta; monitors and edges are `aria-hidden`. Beside the panel the rail is a listbox whose
    selection follows focus. Esc closes the panel and focus returns to the card that opened it.
- **Night shift (the Office view; "Agents view styles" below).** A real-time three.js room, loaded only when opened (ARCHITECTURE §6): a dark
  office lit almost only by its monitors, one desk per agent with a faceless mannequin in the agent's colour, a blurred city beyond the
  glass, and a DOM HUD over it. The whole body is **`.mux-stage`** — dark in either theme (§2) — while the header bar keeps the app's
  theme. Loading shows the dark stage with a spinner and "Loading the office…", then "Loading the office… 3 of 8" as its files land; a
  failed load is rule 3 above. Never a blank canvas.
  - **Desks.** As many as the stage shows readably: clamp(⌊(width − 48) / 150⌋, 3, 8) — 8 in a 1352 px main column, 6 at 990, 5 at 852,
    3 below about 650 (8 before the first measurement). Past that, agents go behind "+N more agents"; never a fake, empty or unreadably
    small desk. 1–3 desks stand on one bench facing the window at the manifest's 1.42 m pitch; 4–8 in two pods of ⌈n/2⌉ and the rest,
    each run turned 52° toward the middle and growing toward the camera. Seats run left to right as the overview sees them.
  - **Seating.** The agent open in the close-up always has a desk, and keeps it when it finishes. Otherwise agents at work come first, then
    queued and starting ones, then failed, then finished, then stopped; among equals one already seated keeps its desk, then display order
    decides — so a finished agent loses its desk only to a waiting, working or failed one, and equals never swap on an update. A kept agent
    keeps its seat; freed seats fill in display order; seating starts over with the scope.
  - **Poses**, from the state: in an edit, command, delegation or other tool → typing; reading, searching, browsing or thinking → reading;
    wrapping up → leaning back; no activity or paused → reading, held; done or cached → leaning back, held, a dimmer collar; failed →
    reading, held; stopped, ended, didn't finish → leaning back, held, collar and screen nearly dark. A held clip is paused at frame 0.
    Clips cross-fade over 0.35 s while motion is allowed.
  - **Queued and starting agents** stand beside their pushed-in chair as pale see-through holograms (the agent's colour 45% toward white,
    42% opacity, horizontal scan bands) in a **spawn beam**: a narrow cone from a ceiling spot (0.07 m in radius at the top, 0.34 m at
    the floor) that fades out before the ceiling, in the agent's colour 35% toward white, over a soft floor pool and a thin ring. The ring
    breathes only under the animate budget (§7).
  - **Screens.** Every monitor is a live 1024 × 640 canvas painted with the same rows as the Graph's monitors (Monitor screens, below): a
    64 px title bar (monogram, name, state dot and label, the path or command), 18 mono rows of 28 px, a 44 px footer ("Edit schedule.ts · +6 −3
    · hunk 2 of 2", "$ npm test · running 0:12") with the elapsed clock while live, in the stage's dark tokens and Geist Mono. The screen,
    its glow on the desk and its light on the agent dim with the state; each collar and desk glow takes the agent's colour (the glow mixed
    35% toward white). A screen repaints only when what it shows changes.
  - **Camera.** Overview: the manifest's heading from the room's middle toward the window, looking down 10° at 4–6 desks and 12° at 7–8 (a
    bench keeps the manifest's ~6°, since pods seen that flat collapse into a thin band), aimed at the desks' centre and pulled back, 4–14 m,
    until every desk, the tags' head room (64 px) and the phase strip's band (96 px) fit; the image centre is lifted clear of the strip.
    Close-up: the manifest's over-the-shoulder pose in that desk's space (a 14.6° lens, widened only when a narrow stage would crop the
    screen) with a slightly darker grade and thinner fog and haze; the screens' light drops to 30% and the agent's own collar to 35%, so the
    agent is a silhouette with a lit collar, and another desk's figure or beam within 0.6 m of the line of sight is hidden. Overview ↔
    close-up is a 480 ms ease-in-out glide, a cut under reduced motion.
  - **Tags** — the accessible surface; the canvas is `aria-hidden`. A `list` "Agents at their desks" of glass buttons in seat order, each
    hanging from its monitor's top edge on a stem ending in a dot in the agent's colour: a 20 px monogram, the name (22 characters), a state
    dot and label in the tone's colour, and a meta — the elapsed clock while live, "8✓ 1✗" only from the agent's own test summary (failing
    in `error-text`), the duration once done, how long a queued one has waited. Each is named in full ("Add the repeat helper, Writing,
    2m 14s so far. Open its monitor."). The nearest tag sits lowest; each farther one climbs 4 px at a time (a 14 px stem, at most 200 px)
    until it clears those placed, 8 px apart sideways and 6 px vertically, and 8 px inside the stage. Hover or focus lights the tag's
    border and rings its screen in the agent's colour, and floats "Click to watch ↵" above it — the hint overlays its neighbours and
    reserves no space, so no tag moves under the pointer. Under 640 px of stage every tag is its monogram and the hovered or focused one
    draws its label as a card over it (decorative, transparent to the pointer), growing toward the middle. Tags hide while the camera moves.
    Clicking a monitor in the room opens its close-up too.
  - **"+N more agents"** (a glass chip, top right) when agents outnumber desks: a popover — "The office has 6 desks. These agents are shown
    in the Graph and the List." — listing each (monogram, name, state) with **Open in Graph**, which opens the Graph's panel on it. With no
    agent seated yet: "No agents have started in <scope> yet."
  - **Phase strip** (glass, bottom centre, scrolling sideways): per phase a 244 px segment — "PHASE 1  IMPLEMENT" and "1 of 3 done so far",
    up to eight monogram badges (queued at 55%, then "+N") and a done / known bar in `success` — with arrows between phases. Sub-agents is
    one segment, widened to fit, headed "Agents" and the same state counts the header bar shows — "● 2 working ✓ 3 done ✗ 1 failed", glyphs
    in their tones — drawn by the same function, so the two cannot disagree. A badge focuses its agent's tag, or opens "+N more" when it
    has no desk.
  - **Close-up.** Once the camera settles, a crisp DOM monitor fades in (140 ms) exactly over the screen with a CSS `matrix3d` — the same
    18 rows as the texture at the texture's geometry, so the hand-over does not shift and no row appears or disappears. Glass chrome, top: "← Office", a breadcrumb (scope /
    phase / monogram + name; the scope gives way first, then the phase, and the name keeps 4 rem), the state pill, the elapsed clock (live
    agents only), LIVE, previous / next desk, **Open transcript** (the read-only transcript drawer) and, for a standalone live chat agent,
    **Stop agent** behind "Stop agent?", then the esc key cap. Under 820 px of stage it is compact: the breadcrumb shows only the agent,
    Open transcript and Stop are icon buttons, and the esc hint goes. The bar is a `group` named "Close-up: <name>", not a toolbar: its
    controls are separate Tab stops and ← → step desks, which is not the ARIA toolbar pattern. Bottom right, ACTIVITY (380 px): the last
    five calls (status, tool, target, age: the panel's rows and tool column), "N tool calls" from the task, a tests line only from the test summary, and the tokens.
  - **Keys and focus** (§7): arrows, Home and End move between tags, ↵ / Space open the close-up; in the close-up ← → step desks (a glide
    or a cut), but only for keys from the stage itself — never from a layer over it such as "Stop agent?", whose confirmation belongs to the
    agent it was opened for and closes if the desk changes. Opening from the room puts focus on "← Office"; stepping keeps it where it was,
    unless that control is gone or disabled; a close-up carried over from the Graph opens without moving focus. Esc or "← Office" returns
    to the room, and focus to that agent's tag (the first tag if its desk is gone). A tag not yet placed stays in the focus order, unseen.
  - **For screen readers** one sr-only line stands in for the picture — "Office view of Verify the release: 3 working, 1 queued, 1 done.
    Use the agent tags to open a monitor." (and how many agents have no desk) — and the tab's live region says what changed.
- **List view** — the original tab, kept for accessibility, narrow widths and the tasks Graph and Office do not draw (shells, monitors,
  remote agents). It never watches live activity. Two groups: **Running** and **Finished** (collapsed, newest activity first); it reuses
  the transcript/tool-card vocabulary from this section.
  - **Agent row:** a kind icon (bot for an agent, workflow glyph, terminal for a shell, radar for a monitor, cloud for a remote/cloud agent),
    the title, then a mono meta line in text-3 (`agentType · model · <level> effort · from <agent> · elapsed · tokens · tool uses`: the
    effort only when the Agent call asked for one, "from" the title of the agent that started the task when that agent is in the list), a
    last-activity line in text-2, a **reason line** in 11 px text-3 under a stopped task the CLI said why of — "Stopped at its background
    time limit" (a command Claude ran in the background, stopped after 30 minutes by default, TF 5.8) or "Stopped when its process
    restarted" — and a branch **Chip** when the agent runs in a worktree (opens Git/Files at that path). A running row shows the `primary`
    spinner (running is `primary` in every Agents view, as in the Graph); a finished row a success check, a failed row an `error` mark, a
    stopped/`ended` row a muted dot. A shell's meta leads with its command ("npm run dev · 25m"; "npm run dev · timeout 2h · <1m" when
    Claude gave the call a timeout of its own).
  - **Time bar** (a chat session's background command, while it runs; not a Monitor task, not a terminal session's: background time limit
    below): under the meta, aligned with the title, a 260 × 4 track (`surface-3`, pill) filled with the time since the start over the
    timeout — `primary`, `warning` in the last 5 minutes — then mono 10.5/500 "≈ 5 min left" (text-3; `warning-text` in the last 5
    minutes; "may stop any moment" once the estimate has passed) and a 12 px `info` glyph in text-4. Hovering or focusing it explains
    the estimate in a two-line tooltip: "An estimate: it started at 2:02 PM, and Claude Code stops a background command after 30 minutes
    unless Claude set a longer timeout." over "Claude Code doesn't report the deadline. MuxCode's terminals have no limit." (with a
    timeout of its own: "…with a timeout of 2 hours, and Claude Code stops a background command at its timeout."; moved to the background
    mid-run: "…it moved to the background at 2:02 PM, and Claude Code stops a command moved there 30 minutes later.").
  - **Restart ▾** (a shell the CLI stopped at its background time limit): where a live row has Stop, an `xs` Split button with a
    `rotate-ccw` icon. Its menu: **Run it in a terminal** (↵, the default) — "Opens a terminal tab in ~/harbor with npm run dev typed in.
    Terminals have no time limit." — and **Ask Claude to start it again** — "Sends Claude a message to run it again in the background with
    a longer timeout. It stops again after 2 hours at most."; footer "Restart on its own runs it in a terminal. Claude Code stops a
    background command after 30 minutes unless Claude sets a timeout, 2 hours at most." A command MuxCode won't type in has **Copy the
    command** instead, saying why; with no command known (it is in messages not loaded) Run it in a terminal is disabled with that reason
    and Restart on its own asks Claude; Ask Claude is disabled, naming the reason ("claude-work isn't available — switch account to
    continue"), when the session's account can't send.
  - **Reached by a link** (the Bash card's, the notice's Show in Agents): the tab opens on List, Finished opens for an ended task, the
    row scrolls into view, takes the keyboard focus (its Output toggle: the link that had it went with the Chat tab) and is ringed (2 px
    `primary` at 70%) for about 1.6 s, and after a time-limit stop the card's link opens its Restart menu with the first item focused
    instead.
  - **Output** (a chat session's background command: a shell, or a Monitor-tool monitor): the row is a toggle with a chevron, like a
    workflow row, and expands **in place** to an Output block in the transcript's Bash output style — `bg-terminal`, a 32 px `inset` header
    (terminal glyph, "Output" 11/500, "Last 8 KB" in mono text-4 when Claude Code sent only the end of a longer output, Copy), mono 11.5 on
    19 px, the **newest** 12 lines collapsed with "Show all N lines", up to 480 px expanded and kept scrolled to the newest line unless the
    reader scrolled up. Escape codes are stripped; the CLI's closing "[exited with code 0]" or "[killed]" line stays. "Reading the
    output…", "No output yet." (live) and "It printed nothing." (ended) in 11 px text-4. When there is no output to read, one 11 px text-3
    line says why instead of the block: "This version of Claude Code can't show a background command's output." (2.1.284), "The output can be
    read only while the session is running.", "Claude Code has no output for this command." or "This session's connection doesn't give out
    command output." Output already shown stays when a later read finds none (the session stopped under it). It reads once a second only
    while expanded, the window is visible and the command runs; once more when it ends. A finished command whose read fails is tried twice
    more, a second apart, and then the line reads "Couldn't read the output. Close the row and open it again to try again."
  - **Stop** (secondary, live chat sessions only) sits on a running row and confirms before sending `stopBackgroundTask`. Terminal/external
    (disk-only) rows have no Stop and read "stop from the terminal with /tasks" in text-3; an `ended` row reads "Ended (process exited)".
  - **Workflow row:** the `name`, its description, and mono "12/20 agents · 3 running" (a running workflow's icon tile shows the `primary`
    spinner). It expands to the phase list (each a small header with its title/detail), then the workflow's agent rows with **state marks**
    in one 11 px slot, so the names stay aligned: queued a hollow 7 px ring (1.5 px `text-3` stroke, no fill), running the `primary` spinner,
    done a filled 7 px `success` dot, error a filled `error` dot, and cached **no dot** but a `text-3` "cached" tag (9.5 px) right after the
    name. A workflow may show compact phase progress inline in the transcript too.
- **Monitor screens** (Graph, panel and Office alike): one set of rows, drawn from one state, so no two monitors can disagree. Sizes: the
  Graph card's **mini** (7 rows, mono 10.5 on 13 px; 4 rows on a monitor card), the panel's **large** (up to 40 rows, mono 12 on 19 px),
  and the close-up's **stage** (a 1024 × 640 box, a 64 px bar, **18 rows** of mono 20 on 28 px starting 12 px under the bar, a 44 px
  footer, a 52 px diff gutter, 24 px insets, prose as a 30/42 paragraph of at most six lines, a 96 px status mark over a 32 px title) —
  the desk texture's geometry, from one set of numbers (ARCHITECTURE §6 `screenGeometry`), so the texture and the crisp overlay show the
  same rows: a long command output ends on the same line, its test result, on both. Kinds: **edit** (the last hunk's rows from just
  before its first change, with line numbers and the diff washes; footer "Edit schedule.ts · +6 −3 · hunk 2 of 2"), **command** (`$
  command`, the output tail, stderr in `error-text`, a ✓ / ✗ test line; "running 0:12", "done" or "error"), **read**, **search**, **web**
  and **web search** (below), **tool** (any other call: its text and status), **prose** (the
  CLI's progress report and "updated 8s ago", while no transcript has been seen), **thinking**, **no activity** ("No activity for 4m"),
  **wrapping up**, **paused**, **queued** ("Queued · waiting to start", "for 0:42"), **starting**, **done** ("Finished in 1m 52s" or
  "Reused a cached result", calls and tokens, the test line, the agent's summary), **failed** (the error) and **stopped / ended / didn't
  finish**. States without a call are a centred mark over a line or two; "last: <call>" names the most recent finished call.
  - **Read** is an **editor** over the file's own lines, which MuxCode reads from disk (ARCHITECTURE §5.8f): a tab with the file name (the
    panel and the desk; not a card), numbered code rows (the diff's gutter and text columns), the range the Read asked for washed in the
    agent's colour (14 %) with a left bar (2 px; 5 px on the desk), starting two lines above it (higher near the end of the file, so the
    editor is full: a read of a short file's last lines shows the whole file); a read of the whole file highlights nothing. Footer "Read berths.ts · Lines 6–8 of 8" (or "212 lines"). **Contents hidden** is a **placard**, not a line: on the desk and
    in the panel an icon on a disc (a lock for a secrets file, a crossed folder for outside the project, binary, a file with a warning for
    too large, a crossed file for unreadable), the reason — "Contents hidden: this looks like a secrets file", "Contents hidden: outside
    this session's project", "Binary file: contents not shown", "Too large to show here", "Couldn't read this file" — the rule behind it
    in one line ("Files that look like keys, tokens or .env files are never shown.", "Only files inside this session's project are
    shown.", "Only text files are shown.", "Files over 4 MB are not read.", "It may have moved, or it cannot be opened."), the range and
    its meter; the desk keeps the editor tab above it; a card shows the icon over the reason. Footer "Read .env · contents hidden".
    Without lines yet: the path and range (the panel: "Reading…").
  - **Search** (Grep / Glob) is a **search panel** under a bar titled by its tool ("Grep", "Glob"): the pattern in a box with a search
    icon and, on its right, the glob and "in <path>";
    the count ("3 matches", "Searching…", "No matches"; under the box from five rows up); then each file once (a file icon, the path in
    `text` 500) with its numbered matching lines under it; "More in the full result" when cut. Footer `Grep "freeBerths" · 1 match`.
  - **Web search** is a **results page** under a "Web search" bar: the query in the box (with "only a.com" or "not b.com" when the call limited its domains), the
    count ("3 results", "Searching the web…", "No results", "The search failed" in `error-text`), then each result's title in
    `primary-text` (sans) with its address under it ("docs.example.com › berths"; on a card: one row, the domain on the right). Footer
    `search "harbor berth pricing" · 3 results`.
  - **Web** (a WebFetch) is a **mini browser**: traffic-light dots (error / warning / success at 70 %), an address pill (a padlock for
    https, else a globe; the host in `text-2`, the path in `text-4`), then the page — **MuxCode's own picture of it** (loaded by MuxCode
    without scripts or cookies, public sites only; scaled to the page's width, anchored at the top), a thin sliding `primary` loading bar
    while it loads (still under reduced motion, and on the desk texture) — and a sheet over the page's lower part: "Asked of the page"
    (muted) with the prompt while the call runs, then "What Claude found" with the result's text (markdown marks removed); "Redirected to
    <host>, not followed" (muted), "The server answered 404" (`error-text`), "The fetch failed" (`error-text`) with the error, "Denied"
    (muted), or "Nothing came back.". **Without a picture the page is a placard**, never one line on a blank page: an icon on a disc
    (`surface-3`; the error wash for a failure), the host as its title, the notice under it, and the rule or failure in one line, over a
    taller sheet. Notices (exact texts): "Loading the page…" (a pulsing globe; "MuxCode loads it itself, without scripts or cookies."),
    "Snapshots are off" ("Turned off in Settings › Appearance."), "Local address: not loaded" ("MuxCode never loads pages on this Mac or
    its network."), "Not a web address: not loaded", "Waiting until the fetch is allowed" (an hourglass; MuxCode never loads a page an
    approval could still refuse), "Couldn't load: timeout", "Not a web page: nothing to show", "Blank without scripts: nothing to show",
    "Couldn't load: the page crashed", "Not loaded: too many pages at once", "Couldn't load the page", and "Couldn't show the picture" when
    the picture itself fails to load; timeout, crashed and error are `error-text`, the rest muted. With no picture asked for (a phone, the
    fold alone) the placard shows the host alone. Sizes: the **card** (the bar with a globe or padlock and the domain; the picture, else
    the notice under its icon, else the prompt; a one-line strip once the call ended — "✓ " and the result's first line, "✗ The fetch
    failed", "✗ HTTP 404", "↪ Redirected to <host>"); the **panel** (a 32 px chrome, the page, the sheet at most 45 % of it, 55 % over a
    placard); the **desk** (48 px chrome, a 484 px page, a 176 px sheet of four lines over a picture, a 200 px sheet of five without one).
    The close-up's crisp overlay lays out the placard at the texture's boxes (ARCHITECTURE §6 `placardLayout`).
  - **Linger:** a thinking agent keeps its last web, web search, read or search call on screen (ok or error), so what came back is seen at
    all; its activity line still says Thinking. After an edit, a command or a denied call the screen is Thinking as before.
- **Honest data, in every Agents view.** Only what MuxCode has a source for is drawn — the task frames and journals (ARCHITECTURE §5.8) and
  the agents' own transcripts (§5.8e). Never shown, because nothing reports them: step counts, open slots, handoff arrows or marks,
  reviewer notes, a per-agent context meter, an edit cursor line, "Follow live" / "Follow edits", "next: hand off", "seat free" or "N
  notes" tags, a "You" prompt card, a per-agent Stop inside a workflow, and syntax colours on a monitor. A file's lines are shown only from
  disk, inside the session's project, never for a secret-looking file or lines that look like a credential; a page's picture is only
  MuxCode's own, loaded without scripts or cookies, never of a host on the Mac or its network (ARCHITECTURE §5.8f). Test counts
  come only from an agent's own test summary, and only for the call on screen. Counts of a live run read "so far". Waiting agents are
  ghosts or holograms, never empty desks or placeholder cards. An effort shows only when the Agent call asked for one (never the
  session's, never a guess), a parent only when that agent is in the view, and a stop reason only when the CLI gave one.
- **Transcript drawer:** clicking an agent (standalone or workflow) row in List, or **Open transcript** in the Office close-up, opens a
  **read-only** drawer over the main column that renders that agent's transcript with the existing ChatItem components (`agentTranscript`,
  paged/capped, no composer). It never opens a notification `output_file`. The Graph panel's Transcript tab shows the same body.
- **Agent / Workflow tool card:** the chat tool card for an `Agent`/`Workflow` call whose result is `async_launched` reads "Running in
  background" with the spinner (instead of a done check) until its task completes — and again while a resumed run of that agent works (a
  SendMessage, or a shell it launched finishing, starts a new run of the same task; TF 5.8).
- **Moved to background (tool card):** a Bash or Agent call that a person's message moved to the background mid-run (send now, TF 5.4)
  reads "Moved to background" (10.5 text-3, in the meta's place) instead of done or interrupted, with the spinner while its linked task
  runs and none once it has ended or when no task is linked. A WebFetch or WebSearch that stepped aside for the message reads the same,
  with no spinner (no task carries it): its result goes to Claude later and only the transcript read back from disk shows it.
- **Running-agents indicator (Mission Control card + sidebar Session row):** when `SessionSummary.backgroundTasks.running > 0`, a small
  bot/workflow icon + count (e.g. "◐ 3") next to the status, and the activity line may read "3 agents running" / "workflow Verify 12/20". A
  session with running background work reads as **running** even when its main turn is idle (ARCHITECTURE §3 mission rule).
- **Agents view styles (MuxCode addition; `designs/agents-view/`):** six drawn directions for showing the Agents tab's agents at work, each
  as an overview and the close-up you get by clicking an agent's monitor. **Built:** **Live graph** as the Graph view (the default) and
  **Night shift** as the Office view — with the List, which is no drawn style, they are the tab's three views and the three choices of
  Settings › Appearance › Agents view. Under it, **Mouse wheel** (Zooms | Scrolls) is what a plain mouse wheel does on the Graph
  (Gestures, above), and under that the switch **Show fetched pages on agent monitors** ("MuxCode loads the page itself, without scripts
  or cookies, public sites only.", on by default): off, a web monitor says "Snapshots are off" and MuxCode loads nothing. **Recorded only**, not built, kept for a later style picker in Settings: the other four.
  - **Live graph** (`graph-2d`, built — the Graph view above): DOM + SVG, no new dependencies. The workflow's phases as columns of agent
    cards wired lead → agent and phase → phase, each card showing its live diff, command output or test results, over a timeline of
    spawns, finishes and failures. The sample also drew step counts, open slots, handoff arrows and reviewer notes; MuxCode has no data for
    any of them, so the built view shows phase progress, queued agents as ghost cards and one Stop per workflow instead. It departs from
    the sample on purpose in one more way: at ordinary window sizes (the standard density) waiting and finished agents are rows, so the
    agents at work keep their monitors on screen.
  - **Night shift** (`night-shift`, built — the Office view above): a dark 3D office lit almost only by the agents' monitors, faceless
    mannequins in their identity colours, a blurred city behind the glass; the close-up looks over the agent's shoulder at its screen, under
    a DESIGN-token HUD. The offline still is rebuilt as real-time assets by `designs/agents-view/night-shift-realtime/` (BUILD-NOTES §11).
    Accepted departures from the plan it was built to: the desk count follows the stage width; pods are seen from 10–12° above instead of
    the manifest's shallower angle; a tag's hover hint floats instead of reserving space; the watched agent's desk is pinned; the close-up
    bar is compact under 820 px; and the Graph gained its standard density (monitor cards and lanes) at the same time.
  - **Isometric studio** (`iso-studio`): round robots at desks on two floor pods, one per workflow phase.
  - **Floating diorama** (`diorama`): toy bots in a cut-away office block floating in the dark, tilt-shift, with a roster panel.
  - **Command deck** (`control-room`): a circular mission-control room, consoles around a holographic table whose phase rings are the
    workflow graph.
  - **Pixel office** (`pixel-office`): a 2D pixel-art office with status chips and emote bubbles.
  Each folder holds that style's generator (a Blender `scene.py` and/or HTML pages, plus `render.mjs`). `node designs/agents-view/<key>/render.mjs`
  redraws it into `designs/exports/agents-view/<key>/` (gitignored); `designs/agents-view/README.md` has the details.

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
  - **A sign-in that ends soon** (MuxCode addition; §6.7, ARCHITECTURE §5.6): from 10 days before the date Claude Code gives a Claude
    account's sign-in, the row says it after the email in `warning` at 10.5 px, as "No Fable" is said: "Sign-in ends Dec 6–9", "Sign-in
    ends by Dec 9" or "Sign-in probably ended", its tooltip the same as on Accounts. The row stays a choice. The info footer opens with
    it, in warning: "claude-ops's sign-in ends Dec 6–9: reconnect it in Accounts before then." ("… probably ended: reconnect it in
    Accounts first."), before what stays and what changes; the defaults add it at the end. An account whose sign-in ends within a day,
    or has ended, is suggested (**Recommended**) only when no other account of the session's provider can take the session.
  - Limited or disconnected rows are dimmed and not selectable for "This session" (still selectable for defaults).
  - A Grok account's row (MuxCode addition, §6.22): while the Mac runs no Grok sessions it is dimmed and not selectable for "This
    session", its reason "Grok sessions need the grok CLI, which wasn't found on this Mac", and never the suggested account; nor is
    any row of a session that runs on Grok. In the two default scopes it is never selectable, its reason "A Grok account can't be the
    default account yet".
    With Grok sessions, a row "This session" can reach only with a summary or a clean start — a Grok account for a Claude session, any
    account for a Grok session — is selectable and carries a **Summary only** tag after the alias (10 px, `surface-3` fill, text-3, radius
    5; the tooltip: "This session continues here from a summary or a clean start: the whole conversation can't move to this
    account"). Its info line reads "Continue this session on grok-team with a summary" / "grok-team runs Grok and can't take the whole
    conversation: it continues from a summary or a clean start. Repository, branch, files and local transcript stay here." It is
    suggested (**Recommended**) only when no account of the session's own provider can take the session. The defaults never offer one
    (no Grok default in v1).
- **ACCOUNT ACTIONS:** Connect another account…, Rename alias for <current>, Set default account for this workspace. With a grok found
  (MuxCode addition, §6.22), **Connect a Grok account…** after the first, which opens the Grok sign-in (its info line: "Connect a Grok
  account" / "Confirm a device code at xAI; MuxCode runs grok login in a Grok home of its own. …").
- **A row that can't be picked says why in the info footer**, in `warning`: its own reason as the title, and a way on that fits it — a
  Grok row in a default scope "A Grok account can't be the default account yet" / "Pick a Claude account for new sessions." (or "… as the
  default for Harbor."), one while the Mac runs no Grok sessions "Grok sessions need the grok CLI, which wasn't found on this Mac" /
  "Install it with npm i -g @xai-official/grok, or pick a grok in Settings › Grok Build."; never the project's allowed-accounts advice for
  either. The row's accessible name ends with its reason too.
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
- **A Grok side** (MuxCode addition, §6.22; ARCHITECTURE §5.16 Across providers). While the Mac runs no Grok sessions, Continue and
  Regenerate are disabled, and the blocker line reads "Grok sessions need the grok CLI, which wasn't found on this Mac". With them, a move to or from Grok:
  - **Continue with full history** stays listed, disabled (50 % opacity), its detail replaced by the reason in 11.5 px text-3 (also its
    tooltip): "grok-team is a Grok account and can't read a Claude conversation. Continue with a summary or start clean." / "claude is
    a Claude account and can't read a Grok conversation. …" / "Grok can't carry a whole conversation to another Grok account yet. …".
    The screen opens on **Continue with summary** (Recommended), whatever the context size; a palette request or an earlier pick of full
    history lands there too.
  - The summary card's description names the target's engine: "Start a fresh Grok session using a compact summary of the current work."
    Start clean's compact line ends "Grok starts without the previous conversation."
  - **Regenerate** is disabled on a Grok target, its note: "Regenerate is unavailable. grok-team is a Grok account, and only a Claude
    account can rewrite the summary." (A Grok session's summary may be regenerated by a Claude target.)
  - The model row (in place of "<model> isn't available on …"): "grok-team is a Grok account: the session runs Grok's default model
    there." (or the Grok model the session picked; for a Claude target, the session's Claude model, or "Claude's default model" when
    that account doesn't list it). No "What changes" diff and no MCP
    lists: a Grok home is no Claude profile.
  - The notice becomes the **provider notice** and is always required, whatever "Confirm before crossing organisations" says: the label
    names the company first — "I understand the handoff summary is sent to xAI (Acme Ltd)", "I understand this session continues under
    xAI", "… to Anthropic (claude, personal account)" — and its second line says who runs what: "claude runs Claude and grok-team runs
    Grok, at xAI. Required before continuing." The blocker reads "Confirm the provider notice to continue".
- **Footer bar:** 🛡 "Accounts stay separate. Credentials are never shared or displayed." on the left; **Cancel** and **Continue as claude ↵** (primary) on the right.
- **Session windows (§6.20):** a handoff in progress goes with its session to a window of its own and back — the mode, the checklist,
  the edited or regenerated summary, the acknowledgement — and the window it lands in asks for no new preview (a regenerate costs a
  request on the target account). While the handoff submits or regenerates, the session cannot move ("Wait for the handoff to finish").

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
    An account whose sign-in a turn found dead says which in its status line, in warning, instead of "Disconnected": "Sign-in was revoked ·
    2 projects" (MuxCode addition; ARCHITECTURE §5.6). With a grok resolved, the header's **+** opens Accounts' Add account menu (Claude
    account, Grok account, Import an existing Grok home…, §6.7; MuxCode addition).
  - **Recent activity:** icon + text + time, e.g. "Switched Harbor to claude-work", "Summarised session for handoff", "Committed 4 files on feat/routines", "Connected claude-client", "Created workspace Lumen Studio".
- **New session popover** (anchored to "New session"):
  - Title "New session in Harbor · ~/Projects/harbor" and a Session name input.
  - **Worktree:** checkbox "Create git worktree", then a mono branch input `session/<slug>` with "from main" on the right.
  - **Account for this session:** a select showing monogram, alias and "2 MCP servers · linear, github". A disconnected account is listed
    but not selectable, with "Disconnected" (or "Disconnected · Sign-in was revoked") in place of the servers. A Grok account is a choice
    only while the Mac runs Grok sessions (a grok was resolved: `AppInfo.grokBinary`; MuxCode addition, §6.22); otherwise it is listed the
    same way, with "Grok sessions need the grok CLI, which wasn't found on this Mac", and never preselected. The Settings and project default-account selects always
    list it disabled, with "A Grok account can't be the default account yet" (a default is never a Grok account in v1).
  - **Model**, then **Effort** — the same six-stop dragger the session picker uses (Default · Low · Medium · High · Extra high · Max, §4),
    the field's own label row naming the current choice in full on the right ("Effort" · "Extra high") and only the two ends named under the
    track, with the **Ultracode switch** under it (§6.1; off at each open, drawn only for a Claude account). The whole control is dimmed and
    inert until an account is picked. Under it, the same one-line note: what the model lacks, or nothing, and with the switch on a line
    "Ultracode: Workflow orchestration at any effort level." — so the field is a line taller with ultracode on. Switching it on (with the same
    sheen) starts the session with ultracode on, at the level picked; without a pick the session takes `settings.defaultEffort`, which has
    no ultracode counterpart.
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
- **Grok** (MuxCode addition; ARCHITECTURE §2e, §5.6; whenever main resolved a grok, found or not: `ScanResult.grokBinary`).
  - **Discovery** adds rows after the Claude accounts: **Grok Build CLI** (the mono path and `v1.0.77`, Found; "Not found. Install it
    with npm i -g @xai-official/grok to add Grok accounts." and a Missing badge when there is none, and then no Grok account rows; Check
    details when it warns, e.g. another version) and a **Grok account** row per signed-in home: the default one ("Default Grok home · ~/.grok ·
    checked when imported") and the `GROK_HOME` the login shell exports ("~/grok-work · Grok home · checked when imported"), the session
    count as meta, Found; or "No signed-in Grok home found." A home is only looked at during the scan; nothing in it runs until Import.
  - **Import** shows each as a card like the others ("Grok" until its identity is read, alias `grok` or `grok-work`, Import on) with the
    warning line "Checked when imported: importing runs grok in this folder, and every run refreshes its sign-in file", and on the home the
    owner's own grok uses (the exported one, else the default) "Your own grok uses this home too: MuxCode would share its sign-in and its
    sessions". With one the heading names no provider ("We found existing accounts").
  - **Connect more accounts** adds a "Connect a Grok account" row under "Connect another account" (and **Add Grok account** beside **Add
    account** when nothing is connected yet), which opens the sign-in dialog's Grok variant.
- **The sign-in dialog's Grok variant** (`provider: 'grok'`, or ↻ Reconnect on a Grok account; grok design D16). Grok's own
  `grok login --device-auth` runs in the account's home; nothing opens browser OAuth.
  - **Explain:** "Connect a Grok account" (or "Reconnect <alias>"), "MuxCode creates a separate Grok home for this account and runs grok’s own
    device-code sign-in in it." No Email field and no SSO switch; a shield note says the code is confirmed on xAI's sign-in page in a browser
    of the owner's choosing and that MuxCode never sees the password or tokens (grok keeps them in the home's auth.json). **Continue ↵**.
  - **Waiting:** a `surface-2` card with the uppercase "Device code" label and the code at 26/600 Geist Mono with 0.12 em tracking (a
    spinner until it arrives) and a ghost **Copy code**; the status card ("Starting grok login…" → "Waiting for you to confirm the code at
    xAI" → "Checking the new sign-in…") with the verification URL and the home in mono 11 under it; a **warning** note, stronger than
    Claude's private-window hint: "grok may also open this page in your default browser by itself. If that browser is signed in to a
    different xAI account, don't approve there: copy the link into a private window or another browser profile, so this home signs in to
    the right account."; then "grok login output", grok's own text read-only in a 112 px `inset` mono 10.5 box that follows its end (the
    sign-in is visible, TF 10.3). No "Paste code instead". Footer: Cancel · **Copy link** · **Open verification page** (primary, opens the
    page in the system browser; focused when the link arrives).
  - **Error:** grok's reason, then "No account was added. Try again, or go back." (a re-login drops the first sentence).
  - **Name this account:** the email and tier ("grok@example.com · SuperGrok"), the example chips `grok`, `grok-work`, `grok-personal`,
    `grok-client`, and no shell-alias checkbox (a Grok home gets no `claude` alias).
- **Resume.** A reload keeps the current step, the scan and the edited aliases. If the app reloads, crashes or restarts after a sign-in but before Name this account was answered, onboarding reopens that step for the account (after onboarding: a banner on Accounts, see §6.7).

### 6.6 Command palette (A `hDHZ0`, ⌘K)
- **Search input.** A context chip on the right shows the session title and account.
- **Sections:**
  - **ACCOUNTS:** Switch account for this session ⌘⇧A (meta `claude-work → claude`); Continue session with another account (meta "carries local context"); Add Claude account ("OAuth"); with a grok found, Add Grok account ("device code"; MuxCode addition, §6.22); Rename account alias.
  - **SESSION:** New session in <workspace> ⌘⇧N; Summarise this session for handoff (`14 messages`); Open terminal ⌘J; Show the browser ⌘⇧J; Show git changes (`6 files`); Commit changes; Permission mode: <label> (one per available mode, meta the current mode); Cycle permission mode ⇧⇥; Stop / Interrupt (meta "stops this turn"; listed disabled, "Claude is not working", when no turn runs — it never stops the process or the background agents); **Open in new window** ⌘⇧O (meta "everything goes with it", or why it cannot go: "Wait for the handoff to finish"; §6.20).
  - **WORKSPACES:** Open workspace — <name> (mono path); New workspace ⌘N; Mission Control ⌘O.
  - **APP:** Accounts, Settings ⌘,, Toggle theme; Increase text size ⌘+, Decrease text size ⌘−, Actual size ⌘0 (meta: the current
    percentage, reading "90% — smallest" / "150% — largest" at the ends of the ladder, where running the command is a no-op).
- **Footer:** "✱ 10 commands" on the left; on the right "↵ Run", "⌘↵ Run in new session" and "esc Close".
- **In a session window (§6.20)** the palette is its session's: ACCOUNTS keeps the session's two (Switch account for this session,
  Continue session with another account); SESSION keeps every command above but Open in new window, and adds **Move back to main
  window** ⌘⇧O (meta "closing this window does the same") and **Show main window**; APP keeps the theme and the three text-size
  commands; and a **GO TO** group lists Settings ⌘,, **MuxCode Mission Control** ⌘O (never "Mission Control" alone there: the window's
  tip is about macOS Mission Control), Accounts and Routines, each with the meta "main window": they open in the main window, which
  comes forward. No WORKSPACES section: projects are the main window's.

### 6.7 Accounts (C `GGacX` + B `SPkXQ`)
- **Header:** "Accounts" with "4 connected · 1 needs attention" and **+ Add account**.
- **Table columns:**
  - **Account:** monogram, mono alias, star when it's the default for new sessions, email.
  - **Status** badge: Connected / Limited · resets 3:45 PM / Disconnected.
    - **A lost sign-in** (MuxCode addition; ARCHITECTURE §5.6): a session turn failed with `authentication_failed`, which `claude auth
      status` cannot see (it only checks locally, TF 1.6). The badge stays "Disconnected"; under it, one line in warning at 11 px says
      which, in the CLI's terms: "Sign-in was revoked", "Sign-in expired" or "Sign-in failed". It stays through a refresh and a restart
      until the account signs in again — ↻ Reconnect, in warning, opens the sign-in for it — or a later turn on it gets a reply. A
      login that reached the end of its refresh chain ("this login reached its time limit", CLI 2.1.318+) reads "Sign-in expired".
    - **The sign-in's end** (MuxCode addition; ARCHITECTURE §5.6, TF 1.6): when Claude Code dates the end of a Claude account's
      claude.ai sign-in (about 30 days after it signs in), one line under the badge at 11 px says it. The date can come up to 3 days
      early, so the line gives those days as a range: "Sign-in ends Dec 6–9" ("Nov 29–Dec 2"; with the year when it is not this
      year's, "Dec 30–Jan 2, 2027"); inside those days "Sign-in ends by Dec 9"; past the date "Sign-in probably ended". It is `text-3`
      until 10 days before the date, then `warning` (amber), the same tone as ↻ Reconnect, which signs it in again. Its tooltip names
      Claude Code's own instant: "Claude Code dates this sign-in to end by Dec 9 3:45 PM; it can end up to 3 days sooner. Reconnect
      before then to sign in again." No line with no date known, on a Disconnected row (its own line says why) or under "API key
      override". It never changes the badge.
  - **Usage:** mono `5h 12% · wk 40%` with tiny bars (MuxCode addition).
  - **MCP servers:** mono chips, "+N" overflow.
  - **Sessions** count and **Projects** count.
  - **Actions:** rename ✎, reconnect ↻ (warning colour when disconnected), set default ☆, disconnect ⎋.
- **Row menu:** Rename alias, Add shell alias… (only for a profile without a shell alias that is not the default profile: a confirmation with the mono line that is appended and the rc file; disabled when the alias is already defined), Reconnect, Set as default for workspace, Disconnect (error colour).
- **Unnamed account banner** (MuxCode addition): an account connected by a sign-in whose Name this account step was interrupted shows an info banner above the table, "claude-2 hasn't been named yet", with **Name `claude-2`**, which opens the sign-in dialog directly at Name this account.
  - Disconnect on an **imported** profile only removes it from MuxCode, never logs it out.
  - On an app-created account it logs out and deletes the config dir after a typed confirmation.
- **Footer:** 🔒 "Credentials are stored in the macOS Keychain by Claude Code. MuxCode never reads or displays tokens." With a Grok account
  it adds "Grok keeps each account's sign-in in its home's auth.json, which MuxCode never opens."
- **Grok accounts** (MuxCode addition; ARCHITECTURE §2e) sit in the same list, after the Claude ones:
  - **Account:** the monogram with the Grok pip (§2), the mono alias, and "email · tier" ("grok@example.com · SuperGrok"); the alias's
    tooltip is the home, or "Default Grok home (GROK_HOME unset)" for `~/.grok` (whose second line reads "Default Grok home" before its
    email is known).
  - **Status** as for Claude; never "Plaintext credentials".
  - **Usage:** the weekly credits alone, `wk 23%` with its tiny bar (no `5h`: Grok has one weekly credit period), and "resets Thu 9:00 PM"
    under it in mono 10 `text-4`; the tooltip reads "Weekly credits 23% · resets in …".
  - **MCP servers:** "—" (a Grok home's servers are not listed yet).
  - **Actions:** the default star is dimmed and not pressable, its tooltip "A Grok account can't be the default account yet" (so is the row menu's Set as
    default, and there is no Set as default for project); no Add shell alias. Disconnect reads "MuxCode stops using grok. The Grok home stays
    signed in for grok in your terminal." for an imported home, and for an app-created one also **Log out and delete**: "Runs grok logout for
    grok-work and deletes the Grok home MuxCode created for it, including its local sessions."
- **Add account** (MuxCode addition): with a grok resolved (`AppInfo.grokBinary`, found or not) the header's **+ Add account** gains a chevron and
  opens a menu: **Claude account** ("Sign in on claude.ai in your browser") and **Grok account** ("Confirm a device code at xAI;
  MuxCode runs grok login"), each opening its variant of the sign-in dialog (§6.5), and **Import an existing Grok home…** ("Check this Mac
  for a Grok home grok already signed in to"), which opens setup's scan (§6.5; the same as Settings › About › Re-run setup) for an owner
  who set MuxCode up before Grok or signed in to grok in a terminal. With no grok found the Grok item is disabled, the binary's warning as
  its description, and Import is not offered (importing runs grok). Without `AppInfo.grokBinary` (main's resolve failed) it is the plain
  button that signs in to Claude. The Home rail's account **+** (§6.4) opens the same menu.
- **The row menu's Set as default** on a Grok account is disabled with its reason as a visible description under the label, "A Grok account
  can't be the default account yet" (a disabled menu item gets no hover, so a tooltip would never show).

### 6.8 Mission Control (C `HnVxs`, ⌘O)
Two views behind an **Inbox | Board** toggle in the toolbar (the `SegmentedControl`; the Inbox segment reads "Inbox, N need you" to a
screen reader; it sits right after Back in both toolbars). **Inbox** is the default and is remembered; **Board** is the board below,
unchanged apart from that toggle.

**Inbox (MuxCode addition; ARCHITECTURE §6 "Mission Control inbox").** Act on sessions without opening them.
- **Toolbar (48):** Back · Inbox | Board · "5h usage" meters per account (a Grok account's is its weekly credits, "wk" before the %, read
  out "grok-work, weekly credits 23%": it has no five-hour window; MuxCode addition) (alias, a thin bar in the account colour, %, and a warning chip
  "limited · resets 6:13 PM" when limited; aliases drop below 1180 px of toolbar, the caption below 1040, the meters below 860) ·
  **+ New session ⌘⇧N**.
- **Queue (left; resizable from 300 px to 42% of the body, default 520):** "N need you" with a "✓ M cleared today" line and a progress strip (one segment per
  item up to 24, then proportional); then sections NEEDS YOU ("blocking first"), READY TO REVIEW ("c commit"), RUNNING ("r queues a
  reply"), IDLE (8, then "Show N more") and CLEARED TODAY (2, then "newest first · N earlier"). NEEDS YOU orders permissions, plans and
  questions before limits before errors, each **oldest first** by when it started waiting (a request by when it arrived, a limit by when
  it was seen, an error by when it happened); an unknown age sorts last and is never guessed. A session is under RUNNING while its
  live phase is starting, running, switching account or requires-action (a request it shows is under NEEDS YOU first), or while its
  background agents run; when the
  window has its live state, that decides, so a session whose turn has ended leaves RUNNING at once instead of waiting for its summary
  to catch up. Only a session the window has no live state for goes by its summary's status. A row is an icon tile, title + project, a
  line for its kind, in mono for a tool call or an error ("Bash npm run migrate:berths", "Edit src/forms/pontoon.tsx +12 −3", "Question
  …", "Limited Session limit · continue on claude, or resume at 6:13 PM", "Error …"), how long it has waited, the
  account monogram and the keys that act on it. Errors stay 24 h unless dismissed; dismissing is local, and a new error resurfaces.
- **Detail (right):** a kicker ("NEEDS YOU · PERMISSION"), a "1 of 5" pager with k / j, the title, **Open session o** and a "…" menu (copy
  the resume command, dismiss an error); a meta row of project · branch · account + mode · "waiting 6m" (each item carries its own dot,
  so a wrapped line never starts or ends on one); the last thing Claude said (a Grok session's under the Grok mark, read out "Grok said:",
  its running card "Grok is working" and its Reply hint "Grok is working: ↵ queues your message, ⌘↵ sends it now"; §6.22); then the
  **action card** for the item's kind — the
  session's own permission / plan / question cards in their inbox variant (a request Claude Code asks to have confirmed deliberately keeps
  its Deny-first layout, §6.1, and its row's keys read `d`), or a limit card (continue on the best account / resume at the
  reset), an error card (reply, reconnect, dismiss), a review card (changed files and the real commit box), a scheduled-resume card or a
  running / idle activity card; a **Reply** area (for a permission it denies and sends the note — "Deny with this note"; for a plan it is
  feedback; a question has none, its card's Other field is the reply, and neither has a limit; otherwise the real composer, embedded);
  "In this session" (the latest tool calls and the task list, "waiting on you" in
  warning); **Up next**; and a session bar (Interrupt, Stop, Continue on another account…, Archive, model · context %). Interrupt is greyed
  unless a turn runs or waits on a card (not while the process is still starting); Stop, while the session has a process.
- **A session in its own window (§6.20; direction B, sample png/b-5).** Its queue row carries an **Own window** badge after the project
  (the window glyph, primary on primary-soft with a primary ring); the detail's meta row ends with **In its own window**, and **Open
  session o** is **Show window o** (the window glyph), which raises that window — an act of yours, so macOS may switch desktop. Its reply
  box is in that window, so the Inbox never shows a second composer for it: in place of the Reply area (after the deny note or plan
  feedback, which still answer here) a primary-tinted row says **Reply in its window** · "Its reply box is in its own window. Allow and
  Deny above still work here." (for a plan "Approve and Keep planning above…", for a question "The answers above…", otherwise the first
  sentence alone) with **[Show window]**. Allow, Deny, Always allow, the plan's buttons, a question's answers and a deny with a note
  answer from here as ever (the first answer wins). `r` for a reply, `1` to continue on another account, and the session bar's Continue
  on another account… raise its window instead (`1` at the handoff to the best account, so the handoff runs there); the legend reads
  "show window" and "reply in its window". The session bar's **Interrupt** stops its turn from here, and leaves the messages queued in
  its window where they are: they are held, not sent as the next turn, and go with the next message sent there (or are edited or removed
  there as ever; only that window's own Stop takes them back into its draft). The main window never moves.
- **After a decision** the item moves to CLEARED TODAY, a polite live region says what happened, and the selection advances to the next
  thing that needs the owner — unless they moved first. A note typed for a request that has since been replaced is marked as written for
  the previous request: it can be sent as a message, or edited to use it on the request now on screen; it never answers the new one as it
  stands. When something else resolves the selected item, the detail says so instead of moving on — "This request is no longer
  waiting." ("The previous request is no longer waiting." when the session has asked again), or "This session is no longer waiting on
  you." for a limit or an error.
- **One pane below 820 px:** the queue, then the item with a way back. **Inbox zero:** "Nothing needs you" with the cleared count and
  **Show the board**.
- **Status bar:** the key legend for the selected item (always "j k move" and "? all keys"; ⇧ variants drop first as it narrows) and
  the account alerts, which truncate before the legend does.
- Tokens only, both themes; light-theme fills step darker, cards are white with a shadow.

**Board:**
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
  The row's state reads "Disconnected", or the lost sign-in's line ("Sign-in was revoked") when a turn found it (§6.7).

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
- **Sidebar:** a **Routines** row (calendar-clock icon) after Accounts. It is selected on the Routines page and on a routine run's session,
  since that session is in no project group. Its trailing slot is the amber "awaiting" dot while a routine's session waits on you, else the
  green pulsing dot while one runs (R1's session marks; the count is the label and tooltip: "1 routine run awaiting you", "2 routine runs
  running"), else the number of active routines (none when 0). A limited run doesn't mark the row. The command palette has a "Routines"
  command. The page has the Back button and Esc / ⌘[ like Accounts.
- **Where runs are listed:** each run starts a new session, and that session is listed on the **Runs** tab only. It is not in its
  project's sidebar group or the sidebar search, not in Home's project rows or their session counts, and not in the project overview, and
  it never makes its project the default for New session. Mission Control still shows it: a run waiting on a permission must be seen there.
  Archiving or deleting the run's session while it is on screen returns to the Runs tab.
- **Header:** "Routines" (page title) with "2 active of 3 · MuxCode runs them while it's open, each run in a new session" and a primary
  **+ New routine**, on both tabs.
- **Tabs** under the header, over a bottom hairline, in the session toolbar's tab look (26 px pills, radius 7, a 13 px icon and a 12 px
  label; the active one `surface-3` at 600): **Routines** (calendar-clock) and **Runs** (history), each with its count in mono 10 `text-4`
  (Runs counts its rows; none at 0, and none until the session summaries have loaded). Runs also shows the sidebar row's awaiting or running
  dot. ←/→, Home and End move between them. `#/routines` is the Routines tab and `#/routines/runs` the Runs tab; switching tabs is not a
  Back step, so Back from a session opened on Runs returns to Runs.
- **Empty state** (Routines tab): calendar-clock tile, "No routines yet", "Save a prompt and when to run it — every weekday at 9:00 AM, every hour, or on a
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
    `primary` **Open session** link. **All runs (N) ›** on the right (11.5/500 `text-3`, `text` on hover) opens the Runs tab filtered to
    this routine.
- **Runs tab:** every run of every routine in one list, whatever the project.
  - A pill-size select: "All routines" plus each routine that has runs (a deleted routine's runs appear only under "All routines"). The
    filter is kept when you open a run and come back.
  - Sections **Running now** (only when a run awaits you, is limited or runs: awaiting first, then limited, then running) and **Earlier**
    (newest first). Each is a section label with its count over a bordered `surface` list with `border-soft` dividers.
  - Row (at least 54 px, padding 8×14): the leading mark — R1's session marks for running, awaiting, limited and idle, a `text-4` ⃠ for
    skipped, an `error` ⚠ for didn't start, a hollow `text-4` ring for a session that was archived or removed. Then the title 13/500,
    truncated (the session's title, else the routine's name), and a second line in 11.5 `text-3`: "Morning PR summary · Harbor · claude-work
    · Scheduled · Sep 17 9:00 AM" (routine · project · account · Scheduled / Caught up / Run now · time; "Deleted routine", "Removed
    project" and "Removed account" stand in for what is gone). A skipped or failed run adds its reason on a third line in 11.5 `text-2`,
    truncated with a tooltip. Trailing, the status in 11.5/500: "Running" (success), "Awaiting you" and "Limited" (warning), "Idle" and
    "Skipped" (`text-3`), "Didn't start" (`error-text`), "Archived or removed" (`text-4`). A row with a session opens its chat (`surface-2`
    on hover, a trailing chevron). It also has the sidebar session row's menu (§0 R1: Rename, Switch account…, Open in terminal, Copy resume
    command, Archive, Remove worktree… for a worktree MuxCode created, Delete session and transcripts…), because the Runs tab is the only
    list that session is in. The menu opens from a 24 px ⋯ after the chevron ("More actions for <title>"; shown on hover, on keyboard focus
    in the row, while its menu is open and while the row is being renamed; the row stays `surface-2` while the menu is open) and from
    right-click or Shift+F10 on the row. Rename edits the title in place, as in the sidebar (F2 too; Enter saves, Esc cancels, blur saves);
    a row that moves between Running now and Earlier while it is renamed keeps what was typed. Archive and Delete use the sidebar's
    notices and dialogs. Afterwards the row reads "Archived or removed", or disappears for a deleted routine's run, and the page stays on
    Runs. A run without a session has no menu.
  - **Empty:** calendar-clock tile, "No runs yet", "Each run starts a new session. Runs are listed here, not under their project.", and
    a primary **New routine** only when there are no routines.
  - **Loading:** the rows join run records with the session summaries. Until those have loaded, the tab shows a skeleton (a section-label
    bar over a 162 px block), and neither the Runs tab nor a card's "All runs (N)" shows a count. No started run is called "Archived or
    removed" before its session could be looked for. If they failed with nothing loaded: the error empty state (error tile) "Couldn't load
    sessions", the error text, and a secondary **Try again**.
- **Delete:** a danger confirmation "Delete “Morning PR summary”?", "It won't run again. Sessions from earlier runs stay.", **Delete routine**.
  Those sessions stay on the Runs tab, named "Deleted routine". So do the older sessions of a routine deleted or renamed before runs were
  tagged, when only the activity log still names them.
- **Run now** that is skipped or fails shows a warn notice with the reason ("The routine was skipped" · "claude-work needs to be connected
  again").
- **New / Edit routine dialog** (560 px, centred; "MuxCode runs it on schedule while the app is open. Each run starts a new session."):
  - **Name** (placeholder "Morning PR summary") and **Instructions** (5 rows; hint "Sent as the first message of each run. Runs can start late
    (a catch-up), so say what period to look at.").
  - A 2 × 2 grid: **Project**, **Account** (defaults: the project's default account, else the app default, else the first account that
    isn't a Grok one; a Grok account is listed dimmed and not selectable, its reason "Routines don't run on Grok accounts yet"), **Model** ("Account default" plus
    the account's models; changing the account resets it. A stored model is shown as the row it is, the way the session pill names it
    (`@shared/modelNames`): a routine saved as `opus[1m]` before CLI 2.1.283 renamed that row reads "Opus", and saving keeps `opus[1m]`
    unless another row is picked; a model the list lacks is one more option, as typed) and **Permission mode** (Bypass only when allowed in Settings or already set). Under
    it in 11.5 `text-3`: "A run stops at a permission prompt until you answer it, so pick a mode that lets the routine do its work unattended."
  - **Project** can be a project MuxCode doesn't have yet. The select lists MuxCode's projects under "Projects"; then "On this Mac": up to 8
    recent repositories that are not projects yet (the folder name, its `~` path as the description); then, after a separator, the actions
    **Choose a folder…** (folder icon) and **Clone a repository…** (branch icon). A folder is added to MuxCode only on Create / Save. Until
    then the trigger shows its name, and a line under the grid, above the permission-mode hint (11.5 `text-3`, the full path as its
    tooltip), reads "“tempo” will be added to MuxCode when you create the routine." ("…when you save the routine." when editing). A chosen
    folder that already is a project selects that project; cancelling the folder picker changes nothing. **Clone a repository…** opens New
    project stacked over the dialog, locked to cloning: it has no Add a folder / Clone from Git URL switch, and its description reads "Clone
    a repository to this Mac." (the title stays "New project"). The clone becomes the routine's project and you stay in the dialog (the
    clone is already in MuxCode, so Cancel doesn't undo it). Closing New project (Cancel, Esc, or after the clone) puts focus back on the
    Project select. Typing on the closed Project select never runs Choose a folder… or Clone a repository…. A failed add is an error notice
    ("Couldn't add the project"): the dialog stays open and nothing is created. Cancel adds no folder. With no projects at all the dialog
    still works: choose a folder.
  - **Schedule:** a segmented control Manual / Hourly / Daily / Weekdays / Weekly / Cron (default Weekdays at 09:00). Daily, Weekdays and
    Weekly show a time input (Weekly also a day select, default Monday); Hourly an "At minute" number (0–59); Cron a mono input with the hint
    "5 fields in local time: minute hour day-of-month month day-of-week (e.g. */30 * * * * for every 30 minutes)".
  - A live preview line in 12 `text-2`: "Weekdays at 9:00 AM · next run 9:00 AM", "Runs only when you press Run now." for Manual, or the
    validation error in `error-text` (`role="alert"`, e.g. "“MON” isn't valid in the day of week field").
  - Actions: **Cancel** and primary **Create routine** / **Save**, disabled until the name, instructions, project (or a folder to add),
    account and schedule are valid. A failed save keeps the dialog open with an error notice. While it saves, Cancel and the Project select
    are disabled and Esc or a click outside doesn't close the dialog. If the page closes it after a folder was added but before the routine
    was saved, a warn notice says so ("Added tempo, but the routine wasn't created").

### 6.12 Files tab editor (MuxCode addition; ARCHITECTURE §6, §5.12)
The Files tab is the session folder's tree beside a code editor (Monaco, VS Code's editor), so a file can be changed without another app.
- **Layout:** the tree | editor split of the list | preview recipe (tree 220–520, default 300).
- **Tree header (40):** the "Filter files" field, then 24 px icon buttons **New file**, **New folder**, **Collapse folders**.
- **Tree rows (26):** as before, plus git colours: a modified file's name in `warning-text` with a mono "M" on the right, an added or untracked
  one in `success-text` with "A" / "U" (renamed "R"), a conflicted one in `error-text` with "!"; a folder holding changes takes the colour and a
  6 px dot. **Everything on disk is listed** — `node_modules`, build output, `.env`, nested clones — and what git ignores is shown at 70%
  opacity rather than hidden, as VS Code does: a tree that leaves ignored files out hides whole folders people work in. Only `.git` and
  `.DS_Store` never appear. New File / New Folder / Rename show a 22 px field in place of the row (`primary` border; `error` border and an `error-soft` note under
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
  this session" instead of "Always allow"). Not on a request Claude Code asks about every time: then only **Allow** and **Deny**.
- **Settings › Browser:** a switch "Claude in Chrome for new sessions" with its description and a **Get the extension** text link.

### 6.14 Agent browser (MuxCode addition; ARCHITECTURE §5.19 · §6, TF 5.14)
Chrome profiles only agents use. The user signs in to their tools once in a profile ("Harbor tools", "Client portal"); a session given the
profile opens pages already signed in, in its own tabs, and asks once per site. No cookies are imported.
- **Browser chip (toolbar):** see §5. With a profile, the dot is the profile's Chrome: `text-4` waiting for the session to start or restart
  (or not open), a 10 px spinner while opening, `success` open, `warning` open for signing in, `error` couldn't start. While the Chrome
  runs, the session's tab badge, the "Claude is using it" accent and the waiting dot (§5).
- **Popover, first section (340 wide, `border-b`):** "Agent browser" 13/500 and "A Chrome profile only agents use, signed in to your tools."
  12 text-2. A Select (full width) "None" + each profile with its 7 px colour dot. For a profile, 12 text-2:
  - the status row with the dot: "Connects when the session starts." / "Connects when the session restarts." / "Chrome is open · 2 tabs
    in this session" (the session's own tabs, Claude's and the owner's; other sessions on the profile are not counted) / "Chrome is open" /
    "Opening Chrome…" / "Open for signing in. Click Done signing in when you've finished." / the error in `error-text` (selectable) /
    "Chrome opens when Claude needs a page.";
  - while Claude is using the browser, a row with a pulsing 7 px `primary` dot: "Claude is using it: <open pages | read pages | click |
    …>" and the page's host in mono 11.5 text-3 (truncating); while a page waits for the owner, a 7 px `warning` dot and "A page is
    waiting for you.";
  - "Allowed this session: `calendar.example.com, staging.harbor.example.com`" 11.5 text-3 (sites mono) when any;
  - **Show browser** (secondary sm, app-window icon, the ⌘7 hint; first in the row, whenever the session has a profile, whatever its
    Chrome is doing — the Browser tab's own empty state says the rest): opens the session's Browser tab and closes the popover;
    **Sign in to sites…** (secondary sm, log-in icon; while signing in it brings the window back); **Hide window** / **Show window**
    (secondary sm, eye-off / eye icon) whenever the profile's Chrome is open **and** has a window — a headless profile ("Show window" off in
    Settings) has none, and the button is absent rather than disabled; and, while open, **Close Chrome** (ghost sm), or while signing in
    **Done signing in** (primary sm: quits that Chrome, which keeps running on macOS after its window closes).
  Hiding minimises the window to the Dock; the agent goes on working, unaffected. Showing restores it **without** bringing Chrome to the
  front: the owner asked to see the window, not to be taken out of what they were doing. Neither is stored — a Chrome that starts again
  starts showing. Hiding is not a promise of quiet: a page that opens a tab raises a visible Chrome even from the Dock, and so does a page's
  dialog (ARCHITECTURE §5.19 **Focus**, TF 5.14), which is why new profiles are headless and Settings and the Browser tab say so.
- **Popover, Claude in Chrome section, with an agent profile selected:** the switch shows off and disabled, and the status reads "Paused
  while this session has an agent browser. Claude in Chrome acts in your own Chrome, which comes to the front; the agent browser works out
  of sight." — plus " Choose None above and it comes back on." when the session's own choice is on. Shown rather than hidden, so the choice
  doesn't seem to have been lost.
- **Settings › Browser**, under the section's lead, the description of every row's **Show window** switch (each switch's
  `aria-describedby`), one sentence: "With **Show window** on, Chrome runs in a real window whose dialogs and new tabs can bring it to the
  front, and only its front tab shows in MuxCode; with it off (the default), Chrome runs out of sight, never takes the focus, and the
  session's Browser tab (⌘7) or panel (⌘⇧J) shows everything." 11.5 text-3, with "Show window" in text-2. New profiles stay headless
  (Show window off); the switch is kept as a fallback for sites that refuse a headless browser.
- **The in-app browser — the Browser tab (⌘7) and the dock (⌘⇧J); ARCHITECTURE §5.19a:** the session's agent Chrome, inside MuxCode and
  usable like a normal browser: tabs, Back / Forward / Reload, an address bar, and a page that takes clicks, keys, scrolling and the
  clipboard. It is the real Chrome profile (its sign-ins are the point), painted from CDP frames — not an embedded web view, which would be
  signed in to nothing. **The owner and Claude share it, as in Claude in Chrome:** Claude keeps working through its tools, the owner can
  use any tab at any time, and the owner's own input is never asked about and never approves a site for Claude. Both act on one page, so
  their actions can interleave, and on a site Claude was approved for it can read what the owner typed there. Both variants are one
  component, the dock the compact one. All the chrome's styling lives in one file (`BrowserChrome.tsx`), so the strip's direction — pill
  tabs (built) or Chrome-style attached tabs (samples, owner's pick) — is a one-file change. Tokens only, dark and light.
  - **Tab strip (Browser tab; shown once the session has a tab):** 36 tall, `chrome` background, a `border` bottom line, `pl-2 pr-1.5`, gap
    4; it scrolls sideways with no scrollbar, fading at an edge that has more, and keeps the viewed tab in sight. A tab is a 28-tall chip,
    radius 6, 200 wide by default (96–240): selected `surface` with `text` and an inset `border-soft` ring; others `text-2`,
    `chrome-hover` on hover. Inside, gap 6: the icon 14 (a 12 px spinner while loading; the site's favicon, radius 3; else a `text-3`
    globe), the title 12/500 truncating (else the host, else "New tab"), **Claude's marker** on the tab Claude works in (an asterisk 11,
    `primary`, light `primary-text`, pulsing while a browser tool runs; its label "Claude's tab" or "Claude: <click | type | read pages …>"),
    a 6 px `warning` dot when the tab has a dialog, file chooser or select waiting, and a 16 px close × (X 11 `text-3`, `surface-3` +
    `text` on hover) shown on hover, on the selected tab and on keyboard focus. Tooltip: the title, the URL in mono 11 `text-3`, and
    "Opened by Claude" / "Opened by you" (plus the marker's words). Middle-click closes. ← / → and Home / End move between chips. After
    the chips a 24 px **+** (plus 14, `text-3`; "New tab ⌘T").
  - **Toolbar (Browser tab):** 40 tall, `surface`, a `border` bottom line, `px-2`, gap 4: **Back** (⌘[), **Forward** (⌘]) and **Reload**
    (⌘R) — a **Stop** × while the page loads — as 28 px icon buttons, disabled with nothing to go to; the address bar filling the rest;
    **Follow Claude**. While the profile is open for signing in the toolbar is disabled.
  - **Address bar:** 28 tall, radius 8, `px-2.5`, gap 6; dark `surface-2` with a transparent hairline, light `surface` with `input-border`
    darkening to `text-3` on hover; a `primary` border while focused. The lead is **Chrome's own verdict** on the page (`BrowserTab.security`,
    never guessed from the URL: a certificate error keeps its https address): a lock 12 `text-3` for an https page; for a page Chrome calls
    `broken` (a certificate error, its interstitial included), or `insecure` on https, a **"Not secure" chip** instead — TriangleAlert 12 in
    `warning`, "Not secure" 11.5/500 `warning-text`, then a 1 × 14 `border` divider, gap 6 (the dock shows the icon alone; the words stay
    for a screen reader and as its tooltip). Plain http keeps its `http://` scheme and the globe (the scheme says it; Chrome would say
    "Not secure" there, an open question for the owner). While Chrome has not said yet, an https page shows the lock. While typed text
    will search, a magnifier; else a globe. Mono 12. Unfocused it shows the URL without `https://` (an `http://` scheme stays, in `text-3`),
    the host in `text` and the rest in `text-3`; focused, the whole URL, all selected (a click that focuses it selects all, as in any
    browser). Placeholder "Search Google or type a URL" (sans, `text-4`). ↵ opens it — a URL, or a Google search for anything that is not
    one — in the viewed tab, or in a new tab when there is none, then gives the keyboard back to the page (a 12 px spinner while it is sent).
    **What was submitted stays in the bar while it loads** (plain mono; the magnifier for a search, else the globe), as a browser keeps the
    pending URL, until the tab's URL changes or another tab is viewed, its load ends or fails after it started, or 5 s pass without the load
    starting (`ADDRESS_PENDING_START_MS`: a "Leave site?" answered Stay, a download); from the empty state it goes over to the tab it opens.
    Esc puts the tab's URL back (a pending address too) and returns to the page. What was typed stays until the viewed tab or its URL
    changes. Only web pages open:
    `javascript:`, `file:`, `chrome:` and the like are refused, and the refusal shows as a **one-line error** under the toolbar (28 tall,
    `px-3`, 11.5 `error-text`, `surface`, a `border-soft` line, selectable) until the address is edited.
  - **Follow Claude** (Browser tab; 28 tall, `rounded-control`, 12/600): following — `primary-soft` with `primary-text`, an asterisk 12,
    "Following Claude", pressed; not following — `text-2` (hover `surface-2`), "Follow Claude", plus a 6 px pulsing `primary` dot while
    Claude works in a tab the owner isn't looking at; disabled (50 %) with the tooltip "Claude hasn't opened a tab yet" before Claude has
    a tab. Tooltip: "The view jumps to the tab Claude works in. Using the page stops following." Following is **on by default**. Any use of
    the page — a click, a key, scrolling, a paste, the address bar, Back / Forward / Reload, opening, closing or picking a tab — turns it
    off; merely moving the pointer does not, but a jump waits until 1.5 s after the pointer last moved over the page, so it never moves
    under an aimed click. It comes back **only** through Follow Claude (the button, the dock's asterisk, the pill): there is deliberately no
    idle auto-resume — reading a page produces no input, and a timer would pull the page away mid-read. The owner's own new tab, and a
    page's popup from their click, are shown at once.
  - **Show window notice** (the Browser tab and the dock, whenever the session's profile has **Show window** on, Chrome open or not;
    ARCHITECTURE §5.19a **A visible window**): the in-app browser is designed for a headless Chrome, and a visible one breaks two of its
    promises (TF 5.14, measured on Chrome 153). A slim row under the toolbar (and the address error), above the page: `warning-soft` with a
    `warning-border` bottom line, `py-1 pl-3 pr-1`, gap 8; an app-window icon 13 in `warning`; 11.5/17 `text-2` "This profile runs Chrome in
    a visible window: its dialogs can bring Chrome to the front, and only the tab in front shows here."; at the right **Run hidden** — a
    22-tall text button, radius 5, 11.5/600 `warning-text`, a 14 % `warning` tint on hover — and a 20 px × ("Dismiss for this session",
    the same tint on hover). In the dock the action runs on inline at the end of the sentence (19 tall, `px-1`) and × sits at the top
    right, so the sentence keeps the row's whole width (three lines in a 480-wide dock, not four). Run hidden's tooltip
    says what will happen: "Show window goes off. Chrome restarts without a window, and its open tabs close." (Chrome open), "Show window
    goes off. A browser tool is running, so Chrome keeps its window until it next starts." (a tool running on the profile), "Show window
    goes off. This Chrome already runs without a window, so it stays open." (Show window went on while a tool ran, so the Chrome open now
    is still headless: nothing closes), or "Show window goes off: Chrome starts without a window from now on." (Chrome not open). It spins until main has answered, then:
    - no browser tool was running: that Chrome closed, the notice goes, and the stage says "No page open"; the next page opens headless;
    - a browser tool was running on the profile (any session's): that Chrome keeps its window until it next starts, and the notice says
      "Hidden from the next start: a browser tool is running, so this Chrome keeps its window until it next starts." — no button: closing
      Chrome would cut the tool off; once no tool runs, "Hidden from the next start: this Chrome keeps its window until it restarts." with
      **Restart Chrome now** (tooltip "Closes this Chrome and its tabs now. It starts again without a window when a page is next opened.").
    × hides it for that session, the tab and the dock alike, until MuxCode quits. Tokens only, dark and light; nothing in it ever brings a
    window forward.
  - **Agent pill** (Browser tab only; not following while Claude works in another tab): at the stage's bottom centre, 16 up, clear of a
    site's own header and account menu and of a page dialog (top centre); 28 tall, at most `min(420, stage − 48)` wide, fully rounded,
    `surface` with a `border-strong` line and the **float shadow** (`shadow-float`: it sits on the page itself, most often a white one), 11.5
    `text-2`: a pulsing asterisk 12, "Claude is working in “Tides”" (truncating) and a **Follow** text button (600, `primary-text`,
    `primary-soft` on hover).
  - **The page:** fills the stage edge to edge under the toolbar, as in any browser — no padding, no inset card, no radius or shadow (an
    inset card read as a screenshot). The page sits in a 1 px border, transparent at rest, at the page's own aspect, contained, never
    stretched and centred; the stage's own colour (`surface-2` on the Browser tab, `surface` in the dock) shows only around a page drawn
    at another size (a narrow stage scaled down, or a resize not yet applied). The page lays out at the stage's own size at 100 %
    (MuxCode's text size does not enlarge it: ⌘+ / ⌘− / ⌘0 stay MuxCode's), at least 800 wide — a narrower stage shows the page scaled
    down — so on a Retina display it is pixel for pixel, never an upscaled picture. The pointer takes the page's cursor (a hand over links,
    a text beam over text). While the page has the keyboard, that 1 px border takes the focus colour (`--mux-focus`) — on any focus, not
    only keyboard focus: it says keys go to the page. The first frame shows a shimmer skeleton; switching tabs keeps the old page, dimmed
    to 60 % with a 12 px spinner in its corner, until the new tab's first frame, so following Claude never flashes. When the **owner**
    moved the view (a tab picked, + / ⌘T, a tab closed, their own popup; not following), the dimmed page is only a picture of the tab
    they left: clicks, scrolling and hover on it do nothing until the picked tab draws, and keys, paste and copy go to the picked tab
    (ARCHITECTURE §5.19a). While following, the page on screen is the one that takes input. Coming back to the Browser tab, opening the
    dock, or moving between them draws the page at the new stage's own size at once — the first frame after a return is already at it,
    never a picture of the page at Chrome's own size scaled down with bands; a handover shows the page at the other surface's size only
    for the moment it takes to lay it out again (under 150 ms measured). E2E journey 20 asserts both, within 500 ms, while Claude works
    in the page. While MuxCode's window is hidden or
    minimised for 2 s the page stops streaming; its return shows it again where it was, following or not.
  - **A crashed page** (Chrome's "Aw, Snap!"; `BrowserTab.crashed`): its last frame must not pass for the page, so the stage (`surface`)
    shows an empty state instead — `md` in the Browser tab, `sm` in the dock: a frown tile, "This page crashed", "Something went wrong
    while showing <host in mono>. Reload to try again." and **Reload** (primary sm, rotate-cw icon), which reloads the tab (⌘R works too).
    Reload takes the keyboard only if the page had it when it crashed. The tab keeps its chip; a reload or any page loading there brings
    the page back.
  - **A background tab of a visible window** (`BrowserTab.background`; Show window on): Chrome draws nothing of a tab that is not in front
    in its window (TF 5.14: 0 frames in 1.5 s), so neither the previous tab's dimmed page nor an empty canvas may pass for it. Over the
    page, the stage (`surface`) shows an empty state — `md` in the Browser tab, `sm` in the dock: an eye-off tile, "Chrome doesn't draw
    background tabs of a visible window." and "Bring this tab to the front in Chrome's window to see it here. With Show window off, every tab
    shows." The state is opaque: a screenshot of the tab (Chrome answers one even for a tab it does not paint) is a frozen picture and
    must not pass for it either. The tab keeps its chip, and its first cast frame (the owner brought it to the front in Chrome's own
    window) replaces the state at once. MuxCode never brings the tab or the window forward itself; a headless profile never shows this,
    and neither does a minimised window (a screenshot of it is the page as it is).
  - **What the page asks, drawn by MuxCode** (a screencast cannot show them):
    - **Dialog card** (alert, confirm, prompt, "Leave site?"): non-modal, 24 from the stage's top, centred, `min(360, stage − 24)` wide,
      `surface`, a `border-strong` line, radius 12, 16 padding, the popover shadow; the page behind it scrimmed at 50 %, and nothing reaches
      the page while it shows. "<host> says" 12/500 `text-2`, then the message 13 `text` (line breaks kept, selectable, scrolling past
      40 % of the window's height); a prompt adds an input (33 tall, default selected). Buttons at the right: OK (primary sm); Cancel
      (secondary sm) + OK; "Leave site?" 13/600 with "Changes you made may not be saved." 12.5 `text-2` and **Stay** + **Leave**. ↵ is OK,
      Esc Cancel (for an alert, OK). One Claude's action opened adds "Claude's action opened this; Claude can answer it too." 11
      `text-3` (the owner can answer any dialog; Claude cannot answer one the owner's action opened). The card takes the keyboard only when
      the owner was already in the page — one that Claude's action opens never pulls the keys out of the composer.
    - **File chooser** (the owner's; Claude uploads with its own tool): the same card, a 28 px `surface-2` tile with a file-up icon 14,
      "<host> wants a file" (or "files") 13/600, "Choose a file from your Mac to give this page." 12 `text-2`, **Cancel** (secondary sm) and
      **Choose file…** (primary sm, spinning while the panel is open): macOS's open panel, as a sheet on the window showing the session. Any file on the
      Mac may be chosen (the project-folder rule is Claude's, not the owner's).
    - **Select menu:** a click on a page's single `<select>` (or Space, ↵, ↑ / ↓, ⌥↓ on a focused one) opens MuxCode's own menu under it,
      at least as wide as it (min 120), up to 360 tall then scrolling: 28-tall rows 12.5, group headers 11 `text-3` with their options
      indented, disabled options dimmed, the current one checked, type-to-find. Choosing sets it on the page; Esc or a click outside leaves
      it; the keyboard goes back to the page.
    - A prompt on a tab the owner isn't viewing shows only as that tab's warning dot (and the chip's and toolbar tab's, §5).
  - **The dock (right panel, compact):** row 1, 32 tall, the terminal header's background, a `border-soft` line, `pl-2.5 pr-1.5`, gap 6:
    the app-window icon 13; the **tabs menu** filling the row (22 tall, radius 5, `surface-3` on hover or open) showing the viewed tab's
    icon 12, its title 11.5/600, Claude's marker 10 when it is Claude's tab, the tab count in mono 10.5 `text-4` when there is more than
    one, and a chevron 11 — its menu (280 wide) lists every tab (icon, title, marker, prompt dot, a close × on hover), the viewed one checked,
    then **New tab ⌘T**; then **Follow** as a panel icon button (the asterisk, lit while following, with the same 6 px pulsing dot), **+**
    (New tab ⌘T) and chevron-down (Hide browser ⌘⇧J). Row 2, the toolbar, 30 tall, `surface`, a `border-soft` line, `px-1.5`, gap 2: Back,
    Forward and Reload / Stop as panel icon buttons and the address bar at 22 tall, radius 5, mono 11; below 300 px of width Forward is
    dropped. No agent pill: the Follow icon's dot does that job. Collapsed, the dock's header row names the page Claude is on.
  - **Empty states** (the Browser tab's at panel size, the dock's small):
    - no profile: no toolbar or tabs at all (the dock keeps its header with "Browser" and Hide) — app-window-off, "No agent browser", "Give
      this session a browser profile from the browser chip in the toolbar, and its pages show up here.";
    - a profile but no page: app-window, "No page open", "Type an address above to open a page in “Harbor tools”. Claude's pages show up
      here too; you share this browser." The toolbar is live: typing an address (or ⌘T) starts the profile's Chrome — out of sight unless
      **Show window** is on — and opens the page as the session's tab;
    - starting: a 16 px spinner and "Opening Chrome…" 12.5 `text-2`;
    - Chrome couldn't start: the error tone, "Chrome couldn't start", the reason in mono 11.5 `text-3` (selectable), and "Type an address
      above to try again.";
    - open for signing in: app-window, "“Harbor tools” is open for signing in", "Finish signing in, then click Done signing in." and
      **Done signing in** (primary sm).
  - Keys: §7 **Browser keys**.
  No profiles: "No profiles yet." with **Create one in Settings** (secondary sm).
- **Transcript:** connecting or disconnecting restarts the session with a system note ("Restarting session to connect the agent browser";
  during a task "The agent browser changes when the current task finishes."). Steps are tool rows with the app-window icon, verb "Browser"
  and a mono target ("calendar.example.com/team/harbor", "read the page", "Save button", "type “Berths” into Search field", "press Enter",
  "screenshot"); screenshots as in §6.13.
- **Permission card:** "Allow Claude to use the browser?", the target row, "Allow Claude to <open pages | read pages | click | type | take
  screenshots | run JavaScript | …> on calendar.example.com?" as detail, and **Allow on calendar.example.com for this session** (the site is
  then allowed for every browser action in the session) beside **Allow** and **Deny**. A call Claude Code asks about every time has no site
  button, and asks even on a site the session already allowed. Listing, switching and closing the session's tabs never ask. An upload
  always asks and names the files: "Allow Claude to upload invoice-0412.pdf on billing.example.com?", "2 files" on the target row and each
  full path on its own line under the detail (mono 11, `terminal` background, at most 96 tall then scrolls), with only **Allow** and
  **Deny**.
- **Settings › Browser › Agent browser** (rows of the Browser card, under Claude in Chrome):
  - Header: "Agent browser" 13/500, "Chrome profiles only agents use. Sign in to your tools once in a profile, and sessions that use it open
    pages already signed in. Claude asks before acting on each site." 12 text-2, "Google Chrome 152.0.7977.83" 11.5 text-3.
  - Chrome missing: a `warning` Banner "Google Chrome isn't installed" / "The agent browser runs in Google Chrome. Install it, then check
    again." with **Get Chrome** (external link) and **Check again**; too old: "Google Chrome <version> is too old for the agent browser" /
    "Update Chrome to version 136 or later, then check again."
  - Profiles list (`rounded-control` border, `border-soft` dividers, rows ≥ 46): 8 px colour dot; name 13/500 over the state 11.5 text-3
    ("Not open" / "Opening…" / "Open · 1 tab" / "Open for signing in" / the error in `error`; "Open · 2 tabs · hidden from the next start"
    or "… · shows a window from the next start" while the running Chrome was started the other way — Show window changed while a browser
    tool ran); right: "Show window" 11.5 text-3 with a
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
    network.", or with Tailscale on "Your phone can control MuxCode over this Wi-Fi network, or over Tailscale from anywhere." It follows `remote.state` and never the click: disabled while the call is in flight, and a refusal is an error notice that leaves it
    where it was. Off unbinds the socket, so the row below it goes quiet rather than saying "refusing".
  - **State line** (`remote-address`), one of four: a `text-3` dot and "Off. Nothing is listening, so no phone can reach this Mac."; a 13 px spinner
    and "Starting…"; a `success` dot, "Listening on" and the mono `192.168.1.24:7845`; or the reason in `error` ("The remote listener could not
    start.") over "Nothing is listening, so no phone can reach this Mac. Another app may already be using port `7845`; turning remote control off
    and on again tries once more." A multi-homed Mac adds 11.5 `text-3`: "Also reachable at `10.0.0.8:7845`. Give this Mac a fixed address on your
    router and it stops moving."
  - **What it is and is not**, 11.5 `text-3`, directly under the state and shown once: "Only devices on this Wi-Fi network can reach this Mac, and
    alerts reach your phone only while its app is open and connected — there is no push notification, so a session waiting for you simply waits."
  - **Reach over Tailscale** row (`remote-tailscale-switch`, REMOTE.md §5.6): 13/500 over "Your phone can reach this Mac from anywhere, while both are on
    your Tailscale network and this Mac is awake. A lost phone can then reach it from anywhere too, so revoke it here if that happens." Off by default.
    While it is on and the listener up, 11.5 `text-3` "Pair a new device while it's on Tailscale. On a paired one, type `100.101.102.103:7845` or pair
    again.", or in `warning` "Tailscale isn't running on this Mac." With it on, the line above reads "Devices on this Wi-Fi network and on your Tailscale
    network can reach this Mac, and alerts…".
  - **Pair a device** row: a secondary **Pair a device** (`remote-pair`, QR icon) with "Show a code for 90 seconds, scan it with MuxCode on your
    phone, then type the six digits it shows. A new device can read your sessions and send prompts, and nothing more until you allow it below."
    Disabled unless the listener is listening, where the line reads "Turn remote control on first: there is nothing for a phone to connect to yet."
  - **Paired devices** (`remote-devices`): "Paired devices" with "N of 8" in 11.5 `text-3` beside it, then "Each device reads your sessions and sends
    prompts. Everything below that is off until you allow it, and turns itself off again after 8 hours." Empty: "No devices yet."
- **Pair a device dialog** (`remote-pair-dialog`; form Dialog, 480, centred, "Pair a device"). It opens first and asks for a code second, so a refusal
  lands where the owner is looking. Four states, because all four happen:
  - **Waiting:** the QR (`remote-qr`) at 240 px with the 4-module quiet zone, **always dark-on-white in both themes** (a QR inverted for dark mode is
    one a camera struggles with), drawn in the renderer from `RemotePairingInvite.url` — no image crosses IPC. Under it "Scan it with MuxCode on your
    phone. This code works for **1:24**."
    Then the fallback for a camera that cannot read the code, in a `surface-2` box (`remote-pair-link`): "If the camera can't read it" 12/500 with a
    ghost sm **Copy link** (`remote-copy-link`, copy icon) on the right, "Paste this link into MuxCode on your phone, under **Pair a device › Enter
    the code's link**. It is the same code the camera reads, written out. An address on its own cannot pair — that field is in the phone's Settings,
    for moving a phone you have already paired to a new address." in 11.5 `text-3`, and the link itself (`remote-pair-url`) selectable, wrapping, mono
    11/17 on `inset`. **It is the link and never a bare `host:port`**: pairing needs this Mac's static key and the one-time psk, both of which exist
    only in the link, and the phone's manual entry refuses an address for that reason — an address line here would send the owner down a path the
    phone closes. The address for an *already paired* phone is the listener's state line behind this dialog, and the phone changes it in its own
    Settings. The button reads **Copied** for 1.8 s, and **Couldn't copy** if the clipboard write was refused, because a button that claims a copy
    that did not happen is worse than no button.
    Then a `surface-2` note: "Don't show this code on a screen share, and don't pair on a network you don't control. It only works on this network,
    and only for the next minute and a half. The link carries this Mac's key and a one-time secret, so copying it hands both to the clipboard, where
    every app on this Mac can read them — copy it when the phone is ready to paste, and it is spent either way when the code runs out." The clipboard
    sentence is not decoration: the QR is only on screen, the clipboard is a place the secret is left behind, and the owner is told which risk they
    are taking. The QR and the link are one string (`pairingUrlFor`), so they cannot drift; both re-render on the live address if the Mac's address
    changes mid-window (§2.2), and the key and the psk in them never change.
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
- **What stays quiet**, 11.5 `text-3`, directly under the three switches and said once: "Apart from a session needing you, MuxCode stays quiet about a
  session while you are in the window that holds it — the main window, or the session's own window — because you are already looking. Background tasks
  never notify: a sub-agent finishing is not something to come back for." With no session window open, the main window holds every session, so this is
  "while MuxCode is focused"; working in a session window on another desktop still tells you about the sessions in the main window (§6.20).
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
A Grok account's badge carries the provider pip (§2) on the phone too, at its four tiles: 7 pt on the 18 pt badge (no glyph), 10 on 24,
13 on 32 and 14 on 36, each with the "G".
The phone's ten screens come from their own canvas — "MuxCode Companion App", flat frames at 393×852 — rather than from the .pen file, which has no
mobile artboards. It is the same system in a smaller room: the §2 tokens value for value, Geist Sans and Geist Mono, hairlines instead of shadows, one
accent. Its ramp is a step down from the desktop's, because a phone is held closer: **page title 22/600** at 27.5 (Sessions, Inbox), **screen-header
title 17/600** beside a back chevron (Enter address, Continue with <alias>), **row title 13.5/600** at 17.55 in a 64 pt row, body 13.5, secondary 12,
mono 11.5, meta 11, and the uppercase section label 10.5/600 at 0.63 tracking. Screen gutter 20, list gutter 16, card gutter 14; buttons 50 pt for a
full-width call to action and 44 pt in a row of them.
- **On a tablet** (`apps/mobile/src/layout`). An iPad is a first-class layout, not the phone scaled up: the app declares iPad support
  (`supportsTablet`), turns every way on an iPad (an iPhone stays portrait) and never asks for the whole screen, so it can sit in Split View,
  Slide Over and a Stage Manager window. The layout follows the **window**, never the device: a window **700 pt or wider** is *regular* and
  gets the tablet layout — every iPad full screen in either orientation, the narrowest being iPad mini in portrait at 744 — and anything
  narrower, a Slide Over window or a Split View third or half, is *compact* and is the phone's layout exactly, re-decided on every resize. The
  same type ramp, tokens and copy; only the frame changes, and never what a paired device may do. In the regular class:
  - **The tab bar becomes a rail** down the left edge, 72 pt on `chrome` under a `border-soft` hairline: the same three tabs top to bottom,
    each a 56 × 56 item (the 18 pt glyph over its 10.5/500 word, 5 apart), the chosen one on `chrome-selected` in `text` and the rest in
    `text-3` — colour carries the selection, as on the bar — with the Inbox's terracotta pill on its glyph. Solid, not glass: nothing scrolls
    under it.
  - **Sessions is a split**: the list on the left at a third of the room (held between 300 and 380), a `border-soft` hairline, and the chosen
    session filling the rest, the way the desktop keeps its sidebar beside the open session (§5). A tap chooses rather than pushes; the
    chosen row sits on `surface-3`; the session pane has no back chevron. Before anything is chosen the pane says "No session open" over
    "Choose one from the list to read it here, answer what it asks and send it a prompt." The choice outlives a tab switch, and an
    archive from the pane empties it. Anything else that opens a session — the Inbox's Open session — opens it here.
  - **Inbox is a split too**: "Everything in the deck" stands as a column on the left (the queue sheet's heading and rows, the heading on the
    deck title's 44 pt line), and the deck — header, strip and card — keeps a 640 pt column in the room beside it. The header has no list
    button: the list is on screen. Picking a row brings its card up.
  - **A readable measure.** A session's transcript, banners, permission card, chips and composer field are held to the desktop's 760 pt
    measure (§5), centred, as padding: the header and the composer's footer still run edge to edge. Settings, Archived sessions and the
    handoff screen keep a 640 pt column, centred; the pairing pages 520 (the viewfinder stays full bleed).
  - **Sheets are centred cards**: at most 520 wide, `surface-2`, radius 16 on every corner under a `border` hairline, 20 pt above the heading
    and below the last row, a margin of scrim all round, fading in rather than sliding, lifted clear of the keyboard. No grabber.
  - **The Agents wall** fits as many tiles across as stay at least 220 pt wide, up to four (two on every phone, as drawn).
- **Sessions.** The sessions waiting on the owner are lifted out of their project groups into one block at the top: a 2 px `warning` rail down the left,
  a 6 % `warning` wash, rounded on the right only, under an uppercase amber "Awaiting you". It is the reason the app exists, so it is the first thing
  under the title. Then the project groups, their rows separated by `border-soft` hairlines.
- **Approvals card.** A **dangerous** request inverts the card: `error` at 6 % under a 40 % hairline, the payload's mono in `error`, and the
  affirmative becomes a **hold** rather than a tap. A request Claude Code asks to have confirmed deliberately (`default_to_no`) is held too
  — "Hold to allow", with "Claude Code asks you to confirm this one deliberately." in meta under the payload — but keeps its ordinary card:
  it is not dangerous, only deliberate. A request Claude Code asks about every time has no "Always allow", not even a locked one.
- **Inbox — the deck** (the tab that was Approvals; the owner's "One by one" direction, REMOTE.md §7.1). The title carries the same count pill
  (`primary` at 18 % under a 45 % hairline, the number in `primary-text`) and a 44 pt list button for the queue sheet. Under it the **strip**: one
  4 pt segment per decision this phone cleared today (`success`) and per session that needs the owner (a 40 % `warning` outline, the one on
  screen filled `warning`), 3 apart, proportional past 24; then "1 of 4 · oldest first" and "✓ 3 cleared today" in meta. **One card** fills the
  rest: `surface`, radius 14, a `border-soft` hairline in dark and `border` plus a whisper of shadow in light, padding 14/16, gaps of 10. Top to
  bottom: the kicker (a 6 pt dot and the uppercase section label in the kind's tone — `warning`, `error` for a failed turn, `purple` for a
  review — and "Waiting 6m" with a clock at the right), the session title at 17/600, a meta line (project · mono branch · 18 pt account badge
  and mono alias · mode) whose dots never start or end a line, Claude's words beside a 20 pt clay asterisk tile in `transcript` 13.5, the
  action, then "In this session" pinned above the footer (26 pt rows: a check, the verb at 12, the mono target, `+18 −4`, the age). The
  footer is a 48 pt bar under a hairline: "5 agents · Watch" (or "Open session") in `text-2` on the left, "Next: <title> ›" in `primary-text`
  on the right. Two cards peek under it (inset 22 and 30, at 75 % and 45 %). After a decision a **confirmation** takes the title row for
  2.4 s — `success-soft` under a 30 % `success` hairline, radius 12, "✓ **Allowed** · Carer home layout pass" and "Your Mac has it" — while
  the next card arrives from a quarter of the width in 160 ms (a cut under Reduce motion). The permission card sits in the deck as it is,
  with "Or deny with a note for Claude…" under it: a 50 pt field with a 36 pt send square. A question sits on the card unframed. The limit,
  error and review cards are a heading (a 15 pt icon in the kind's tone and a 13/500 line), a sentence, and 44 pt buttons; a disabled
  button keeps its place and the Mac's sentence sits under it.
- **Everything in the deck** (the queue sheet). A sheet with an × at 44 pt: 60 pt rows with a 28 pt kind tile (the tone at 14 % under 30 %), the
  title at 13.5/600 with the project in meta, the desktop's row line (the verb in its tone, then mono or plain), the time or "ON SCREEN", the
  account badge; the row on screen on `surface-3`. Then a 44 pt `surface` row "2 running and 2 idle sessions are on Sessions ›", and
  "Cleared on this phone today" with 44 pt rows and "newest first · 1 earlier".
- **Background time limit** (the owner's two picks, combined: P1, the session notice, and P3, a card in the deck; the Mac's notice of
  §6.1 on a phone, in its words — `@shared/agents/backgroundLimit` — so the two never disagree). Every time shown before the stop is an
  estimate ("about", "≈"), in the phone's clock format; after it no time is shown but the deck's wait. A terminal is never drawn as a
  control on the phone: "Move it to a terminal" and "Run it in a terminal" are named as the Mac's buttons, in text.
  - **The session notice** sits at the top of the session screen's bottom stack, inside the 14 pt card gutter and 8 pt above the chips —
    above a permission card when one is up, so the card that needs a decision stays next to the input — not with the banners under the
    header. A radius 10 card with 10 pt of padding, a 24 pt icon tile (radius 6), the title at 13/600, the rest under it; a polite
    status, announced once per state — an announcement when the state changes, not a live region, so the countdown's minutes are not
    read out again. **Soon**: `warning-soft` under a `warning-border` hairline, a `timer` in a `warning` tile at 14 %
    under 30 %; "The dev server stops in about 5 min" (the minutes follow the screen's clock; "may stop any moment" past the estimate, and
    5 minutes later it steps aside until the stop); under it the mono command (11 in `text-2`, dropped when the title already is the
    command, which is then mono in the title) · "≈ 30 min limit" · an ⓘ, and **Let it stop**, a 28 pt chip (12/600 in `text-2` under a
    `warning-border` hairline, a 44 pt target): no ✕, Let it stop is the dismissal. **Stopped**: neutral — `surface` under `border`, a
    `circle-stop` in a `surface-2` tile in `text-3` — "The dev server stopped at its time limit" with a ✕ (24 pt glyph box, 44 pt target),
    the mono command, **Ask Claude to start it again** (a secondary, 32 pt drawn and 44 pt to the finger, `rotate-ccw` glyph; dimmed with
    the composer's own sentence under it when the session cannot send), then "Run it in a terminal on your Mac: no time limit there." in
    meta beside a laptop glyph. **Several**: one line, "2 background commands stop in about 5 min", with ✕ only (the wall draws no shells,
    so the Mac's Show in Agents has no phone twin). Cleared when Claude starts the same command again, and gone while it is in a terminal
    at the Mac. It speaks of what the deck's card speaks of (both follow the session summary, docs/REMOTE.md §7.1), and draws
    nothing until the transcript's first page has landed.
  - **The ⓘ is a sheet** (a phone has no hover; the standard Sheet with its ×): "Stops at about 2:32 PM" over the command's name; "That's
    an estimate, not a deadline from Claude Code."; four 30 pt fact rows on `surface` under a `border-soft` hairline, radius 10 (Command
    in mono · Started · Limit "≈ 30 min" with "Claude set no timeout" · Stops "≈ 2:32 PM" with "about 5 min from now"), the Mac's tooltip
    detail, and "To keep it running with no limit, use **Move it to a terminal** on your Mac. This phone doesn't open terminals."
  - **Ask is a sheet too**, so nothing is sent unseen: "Ask Claude to start it again", "Sends one message in this session.", the uppercase
    "Sends Claude this message" over the exact message drawn literally, backticks included (as the user bubble will show it), on `surface`
    under `border-soft`, radius 8, in `transcript` 13.5; a clock glyph and where it goes ("Claude is working, so it waits in the queue and
    goes when this turn ends…", or that it goes now); and the app's sheet footer, **Cancel** (ghost, its own width) and **Queue it** — or
    **Send** with no turn running — (primary, `block`, 44 pt). The queued message is an ordinary one in the composer's queue row.
  - **The deck's card**, "NEEDS YOU · TIME LIMIT", after every request, limit and error. The heads-up: the kicker's right slot counts down
    — a timer and "≈ 5 min left" in `warning-text` where other cards say "Waiting 6m" —; a 15 pt `timer` heading in `warning-text`; the
    mono command · "≈ 30 min limit"; a 4 pt bar (a `surface-3` track, a `warning` fill) over "started 2:02 PM" and, in `warning-text` at
    500, "stops ≈ 2:32 PM", both mono 10.5; the List bar's tooltip as a sentence ("An estimate: … Claude Code doesn't report the
    deadline."); a secondary **Let it stop** and, in meta, "To keep it running, move it to a terminal on your Mac." The stop takes the same
    slot ("Waiting just now"): a `circle-stop` heading in `text-2`; a "Sends Claude" box (`terminal` under a `border-soft` hairline,
    radius 8, its code span in mono 500 in `text`, "It waits in the queue if Claude is mid-turn." in meta); a primary **Ask Claude to
    start it again** over a secondary **Leave it stopped** (Ask shows the button's spinner and Leave dims while the Mac answers; a refusal
    stays in the card's problem box); "Terminals have no limit: run it in one on your Mac." The footer says "Open session": a shell is not
    an agent. The confirmation reads "✓ **Asked Claude** · … · Your Mac has it" or "✓ **Left stopped** · … · On this phone only".
  - **The queue sheet's row**: a 28 pt `warning` tile with `timer` (`timer-off` once something stopped), and the row line "**Time limit**
    The dev server stops in about 5 min" / "The dev server stopped". The tab's badge and the title's pill count it like any need.
  - **Put away on this phone only**, the card and the notice alike; the Mac's notice is the Mac's.
- **Agents — the wall** (a pushed screen, from the deck's footer and a 44 pt agents button in the session header). A 52 pt header (chevron,
  "Harbor · Carer home layout pass" over the workflow's name at 17/600, a 44 pt "…" for scopes, the workflow's Stop and Stop all), a LIVE line (a clay dot in an 18 %
  halo, "4m 10s so far", then the state counts), the **phase strip** (cells on `surface`, radius 9: the mono number and the uppercase title,
  18 pt agent marks, a 2 pt bar per agent in its tone, "1 of 1 done"), then **tiles** two across with 8 between: radius 11, the agent's circle
  mark (its identity colour at 16 % under 60 %, a success tick once done) and its state pill, the name at 12/600 on two lines, a 68 pt
  `terminal` inset holding the mini monitor in 9.5 mono (diff rows on the add and delete washes with their gutter, a command's tail and
  "running 0:12" in `primary-text`, a read's path, range and a bar in the agent's colour; a stopped agent the CLI said why of reads the
  reason, "Stopped at its background time limit" or "Stopped when its process restarted", as the Mac's List does), then one mono line of
  activity and one of counts. A live tile is ringed in `primary` at 45 %; the lead's request in `warning-border`; a queued agent is a ghost — 62 % opacity and a
  dashed ring in its colour. A tile that can be stopped (a standalone live agent; the lead's, for its workflow) draws no control — a wall
  of red would be read instead of the monitors — and a long press, or VoiceOver's Stop action, opens the confirmation. **The monitor full
  screen**: the header with a 32 pt mark, the pill, LIVE, a mono meta line and, at the row's end, the **Stop** chip (26 pt, `surface-2`
  under a `border` hairline, radius 6, a 12 pt stop glyph and "Stop" at 12/600 in `error-text`, its target 44 pt; "Stop workflow" on the
  lead's page; dimmed while the phone may not stop it, and still opening the sheet that says why; "Stopping…" until the stream says
  Stopped), a two-segment control (Live monitor | Transcript) on `surface-2`, the monitor in a `terminal` frame (a 34 pt path bar with
  LIVE, the hunk at 11.5/18 with 30 pt gutters, a 32 pt foot "Edit · +5 −1" and "writing…"; a stopped agent's reason, as on its tile),
  Activity rows of 32 (the tool name in an 80 pt column, an MCP name ending in "…") and Details rows of 30; page dots and "3 of 6 · swipe
  for Update the booking copy" at the foot. Agent marks are circles so an agent never reads as an account, which is a square.
  **The confirmation** is a sheet with the Mac's words — "Stop agent?" and "Stopping … ends it now. Work it has already finished is kept.",
  or "Stop workflow?" — over "Keep it running" (ghost) and a hold, "Hold to stop it" (the approvals' red-ringed hold; "Stopping…" while
  the call is out, and the sheet stays until it answers); the Mac's sentence sits under a disabled hold, a refusal in `warning-text`. A
  workflow's agents have no Stop of their own: the run stops as a whole. **Stop all** is in the "…" sheet under the workflow's hold: the
  uppercase "All background work", what it stops ("Stopping ends the 2 agents, 1 workflow and 1 command running in the background in this
  session. Finished work is kept. A turn Claude is in goes on.") and "Hold to stop all 4" — offered for two or more tasks, as on the Mac,
  or for a background command, which the wall does not draw. The workflow's hold reads "Keep holding to stop Verify the release…" while
  held. A call out from the sheet holds it open, its scope rows say "After your Mac answers the stop.", and a refusal sits in
  `warning-text` under the hold that was asked; a partial Stop all keeps its section and its sentence ("Stopped 1 of 2; one was not
  confirmed. …") after the stream drops the stopped tasks, its hold then for what still runs, or "Nothing left to stop", off. A
  terminal's live work has no Stop: its page (under the details), and for a workflow the sheet too, read "This session runs in a
  terminal: stop its background work there, with /tasks."
- **Transcript.** A user turn is a `surface-2` bubble; an assistant turn is bare `transcript` text on the background, and that contrast is the column's
  whole rhythm. Rows sit a uniform 18 apart. An account handoff is a centred caption between two hairlines — a seam, not a message.
- **The Thinking sheet is a list of levels and an Ultracode switch under it** — the Mac's two controls (§4), in the same order, but a **list and
  not a dragger**: a bottom sheet is thumb-sized rows, and a 4 px rail dragged with a fingertip is not. The rows are the model's default, then the
  levels that session's model accepts; under them one **Ultracode** switch row (label, the one-line description "Workflow orchestration at any
  effort level", a native switch on the right). The switch is independent of the level: a level never changes it, and it runs at whatever
  level is picked. It is drawn only where the agent has ultracode (never on a Grok session). On a model that cannot do extra-high effort the row
  stays, dimmed and off, with the lock line "This session's model cannot do extra-high effort, so ultracode is not available for it.", because a
  control that disappears leaves the owner guessing (REMOTE.md §9). The level rows are greyed with the effort channel's reason and the switch with
  the ultracode channel's own when that capability is not armed, so the reason sits on the row rather than in a note underneath. The composer's
  thinking chip reads the level ("Default thinking" when none, a chip is read on its own without the sheet's title beside it) and appends
  " · Ultracode" while it is on and the model can run it ("Low · Ultracode"). "On" and "the level" are what the Mac reports the CLI applied, else
  what is stored — for the chip, the checked row, the switch and the calls alike, as on the Mac. Flipping the switch leaves the sheet open;
  tapping a level closes it. A typed `/effort ultracode` is the one pick that sets both: extra high, then ultracode on.
- **The model chip and the Model sheet name a model the way the Mac's pill does** (`@shared/modelNames`): the chip is the chosen model's
  row name ("Sonnet"), "Default" when nothing is chosen, the id as typed for a model the list lacks — never the raw id a running session
  reports (`claude-sonnet-5-5`). The sheet's rows are the account's models, each with its description and, as a mono meta line, the id the
  row runs today (`claude-sonnet-5-5` under "Sonnet"), because neither the name nor the value says which version or context window that is.
  The checked row is the chosen one (a stored `opus[1m]` checks "Opus"), else "Default (recommended)". Tapping the checked row only closes
  the sheet, as the Mac's picker ignores a click on its checked row: the stored model is kept as it is.
- **Where the Inbox and the wall depart from their samples.** The agents' monograms are the view model's own (`UT` for "Update the booking
  copy", not the sample's `UB`), because the desktop's cards use the same letters; a workflow agent's worktree branch is not drawn, because
  the task frames do not carry one; the phase progress reads the view model's "1 of 1 done so far"; and a digest lists up to three calls
  where the sample drew two. The card's session line shows the summary's activity until the card's one round trip lands.
- **Three deliberate departures from the canvas**, each because the canvas is a still and the app is not. The plan card shows the real
  `ExitPlanMode` answer set (`matchingExitPlanModeSuggestions`) rather than the canvas's simplified Deny/Allow. The danger button is worded per tool
  kind ("Hold to run it") rather than a flat "Hold to allow". And a diff's counts are computed from the patch, so the canvas's `+3 −1` renders as the
  `+2 −1` its four lines actually describe.
- **The canvas draws only happy paths.** Every state it does not — not connected, Mac asleep, Local Network denied, a capability not armed, an empty
  list, a send that failed, the age of the last sync — stays, in the same language. They are what separates an honest client from a spinner, and
  `REMOTE.md` §5.3 is why each one has to name itself rather than spin.
- **A lost sign-in reads as the Mac reads it** (ARCHITECTURE §5.6). An account whose sign-in a turn found dead is "Disconnected ·
  Sign-in was revoked" on the New session sheet ("Sign-in expired", "Sign-in failed"); the switch sheet keeps "Disconnected" on the right
  and puts the Mac's ranking reason, "sign-in was revoked", under the address in `warning`; and a failed turn's card says "claude-ops's sign-in
  was revoked. Reconnect it on your Mac, then reply." Signing in again happens on the Mac.
- **A Grok account on the switch sheet** (ARCHITECTURE §2e, §5.16 Across providers). While the Mac runs no Grok sessions it is listed,
  not offered: its row says "Grok sessions need the grok CLI, which wasn't found on this Mac" under the address in `warning` and does nothing when tapped — and so
  does every other row of a session that runs on Grok. While it does (`app.getInfo` carries `grokBinary`), a move to or from Grok is a
  choice and its row says "Summary only: the whole conversation can't move to this account" under the address. The handoff screen
  (s09) then lists **Continue with full history** as an unavailable option (the lock line, in `warningText`: "grok-team is a Grok
  account and can't read a Claude conversation. Continue with a summary or start clean."), opens on the summary (or, from a plain
  preview with no summary to show, on Start clean, whose line reads "Keep the project open; Grok starts without this conversation."),
  and always shows the tick box — the provider notice, whatever the Mac's "confirm before crossing organisations" says: "I understand
  the handoff summary is sent to xAI", with "claude runs Claude and grok-team runs Grok, at xAI. Required before continuing." under it;
  until it is ticked Continue says "Confirm the provider notice to continue." A stale full history the phone still sends is refused by
  the Mac before anything stops. On the New session sheet a Grok account is a choice like any other while the Mac runs Grok sessions;
  otherwise an unavailable row with the same reason, and the sheet never opens on it.

### 6.18 Settings › Storage (MuxCode addition; ARCHITECTURE §5.8c · §6)
A section in Settings, in the design language (no .pen artboard), between Remote control and Appearance. It exists because the app used to keep two
things and show neither: a session you archived, and the Claude transcripts on disk that nothing in MuxCode leads you to. Both are answered here, and
both rows are written to the same rule — **say what is on disk, in bytes, before saying it is safe.**
- **Section** (`storage-section`, label "Storage", the count and total on the right: "2 sessions · 1.4 MB"). Two rows in the bordered card.
- **"Sessions nothing in MuxCode claims"** / "Transcripts and the files beside them, in the Claude profiles MuxCode manages, that no session in MuxCode
  lists and that nothing is writing to. Deleting them is permanent: they do not go to the Trash." → **Review…**.
- **"Archived sessions"** / "Archiving takes a session out of the sidebar and stops it. Nothing on disk is touched, so this is the only list it appears
  in — restore it, or delete it and its transcripts for good." Then one row per archived session, newest `archivedAt` first: the title, a mono meta line
  (project · account · "Archived Sep 11" · size, or **"Transcript gone"** when no transcript is left, never "0 B"), a secondary **Restore** and an `…`
  menu with Reveal folder and a destructive **Delete session and transcripts…** that opens the same preview-gated dialog the sidebar does.
  Restore's notice is "Restored “<title>”" / "It's back in the sidebar. Nothing was started." ("It's back on Routines › Runs. Nothing was started."
  for a routine's run, which the sidebar doesn't list; §6.11). A session reappearing could otherwise read as one that had started working again.
- **The review dialog** (`stale-sessions`, wide 720, centred). Four things are load-bearing:
  - **The counts, out loud**, under the lead paragraph: "312 sessions on disk across 3 profiles. MuxCode lists 271, 3 are open in another Claude Code
    right now, and 38 are unclaimed." Without that sentence a scan that could not read a directory looks exactly like a clean disk. A truncated scan and
    an unreadable directory each get their own Banner.
  - **Nothing is ever preselected** — not by age, not by size, not "all". A select-all checkbox goes `indeterminate` as rows are ticked; the footer reads
    "38 sessions selected · 1.2 GB" and the danger action names the count: **Delete 38 sessions…**.
  - **"Older than 30 days" | "All"** is a `SegmentedControl`, and the copy never suggests otherwise: it filters the view, and age is never a reason a row
    may be deleted.
  - **A row that cannot be deleted says why**, in warning colour, with its checkbox disabled and its reason from `blocked` on the label — never absent,
    never silently unticked. Rows carry a reason chip: "Nothing claims it" (neutral) or "Leftover files" (warning).
- **The confirmation** (`remove-stale`) is RemoveSessionDialog's voice and its `RemovalList` boxes, plus the one difference: "MuxCode has no record of any
  of them, so nothing in the app changes. They can't be resumed afterwards — not here, and not from a terminal. This can't be undone, and the files do
  not go to the Trash." Its notice reports what really happened — deleted, deleted-but-not-all, or nothing left to delete — never one fixed sentence.

### 6.19 Computer control (MuxCode addition; ARCHITECTURE §5.21 · §6)
Claude looking at and clicking in other apps on this Mac, app by app, through MuxCode Computer Helper. No .pen artboard: the plan's Direction B
("Unmistakable") samples in the design language, tokens only, dark and light. **This version sees and clicks** (Phase C): Full control (typing)
is drawn wherever levels are, disabled, with the reason, so the owner sees exactly what is and is not being given. Clicking needs the helper
to hold **Accessibility**, which setup never asks for: wherever a click is being given and the helper lacks it, the one button **Grant
Accessibility to the helper** asks macOS for it — for "MuxCode Computer Helper", never MuxCode (`AccessibilityAction.tsx`; main's
`ComputerState.click`). One rule binds every string: **nothing says "controlling" while Claude can only see** — viewing has its own words everywhere. The words and small decisions (level names, titles, the chip's
phase, the never and warning sentences) live in `lib/computer.ts`, so the surfaces cannot drift (`dev:web`: `?computer=<state>`, `overlay.html`).
- **Toolbar chip** (`computer-chip`, `data-phase`; before the Browser chip; absent in a build without the helper): 26 tall, radius 7, 11 px.
  **off** — dashed `border`, `text-3`, a monitor, "Computer"; **idle** — solid, "Computer" and up to three 13 px tiles of the granted apps;
  **waiting** (a computer card is pending) — a 40 % `warning` border and a 7 px `warning` dot; **viewing** — an eye, "Viewing" 600 `primary-text`
  in a 55 % `primary` border; **controlling** — a pulsing `primary` dot, "Controlling", `primary-soft`; **paused** — a pause icon, "Paused" in the
  `warning` soft / border / text. The last three are a **split chip**: its right half a 26 × 26 `error` square with a filled 9 px square ("Stop
  Claude using your Mac"). The label hides under 700 px of tab bar; the `aria-label` names both: "Computer control: viewing, Preview see".
- **Popover** (`computer-popover`, 380, 12 px, sections split by `border`). Active: a 7 px dot (pulsing `primary`, `warning` paused) and 13/600
  "Claude can see Preview" ("Preview and Calendar", "3 apps") / "Claude is controlling your Mac" / "Paused while you use the Mac", then the action
  and "Screenshots only: Claude can't click or type. Your screen has a dashed border while it looks." / "Your screen has a clay border until this
  stops." / "Claude waits until you've stopped using your Mac for 2 seconds." Otherwise "Computer control" (off: "Claude can see and click in
  the apps you allow, after asking you each time. It can't type yet."), "Computer control is on",
  or "Claude asked to use an app" ("Answer the card under the conversation…"), and `text-3` "Connects when the session starts." / "Turns on (off)
  when the current task finishes." **This session may** (See · Click · Type): 34-tall rows — an 18 px tile, the name over "by your rule" /
  "bypass mode" / "from your phone", `success-soft` check circles (Type's `warning`) or `text-4` minuses, and ✕ ("Take back Preview"); an app
  refused this turn is dimmed, with an `error-soft` chip "Never: password managers" / "Not offered: default limit". When the session may click an
  app and something stands in the way, the **click note** under the rows (below, the card's). Active: a full-width 44-tall
  `error` **Stop Claude** and "Ends this turn and takes back every app above." (+ " One session controls your Mac at a time, across all your
  accounts." unless viewing, which holds no lock). Every Stop (this one, the banner's, the overlay's pill, Esc twice, the menu-bar item, a
  phone's) leaves what you queued in the composer, held: it never starts as the next turn (§4 the queue rows). Unlike the composer's Stop,
  every one also stops this session's background agents and workflows, which could otherwise ask for the Mac again (ARCHITECTURE §5.21);
  background commands keep running. The card's line still reads "Ends this turn…" (whether it should name the agents is the owner's call). Footer: the switch "Let Claude use apps on this Mac in this session", disabled with
  exactly what is left of setup (`lib/computer.ts` `setupLeft`, never "… first" to someone nearly done): nothing installed — "Set up computer
  control first." + **Set up computer control…**; the helper installed or running but Screen Recording not on — "Finish setup: one step
  left — Screen Recording for the helper." + **Finish setup…**; Screen Recording on and main not yet recording it (a moment) — "Finish
  setup: Screen Recording is on — one click left."; set up, master off — "Computer control is off in Settings." + **Open Settings**.
- **Banner** (`computer-banner`, `role="status"`, under the toolbar while viewing, controlling or paused): 40 tall, a 12 % `primary` wash over `bg`
  and a 30 % `primary` line (paused `warning-soft` / `warning-border`), the dot, 12.5/600 "Claude can see Preview in this session" / "This session
  is controlling your Mac" / "This session is paused while you use the Mac", the action in `text-2` ("· taking a screenshot of Preview") and
  **Stop** (26 tall, `rounded-control`, `error`). The labelled Stops (popover, banner, the overlay's pill) add an `esc esc` cap **only when Esc twice can stop**
  (the helper holds Accessibility).
- **The card** (`computer-card`; `PermissionCard` picks it for `request.computer`, above the composer and in Mission Control): radius 12,
  `border-strong`, `tool-card` (light `surface`). **Head** on `warning-soft` over a `warning-border` line: a 34 px tile, the 14.5/600 title **by the
  level Claude asked for** — "Let Claude see Preview?" / "Let Claude click in Figma?" / "Let Claude control Figma?" — then **which app that
  is**, whatever it calls itself: a mono 11 `text-3` line, the bundle id and who signed it ("com.apple.Preview · Apple", "com.figma.Desktop ·
  team ABCDE12345", "org.example.tool · not signed"; `computer-card-identity`) — over the session, the account and "for this session only", "1 of 3" when several wait, and a `warning-text` chip, ShieldAlert + "Computer control". Then:
  - **In Claude's words** (section label, Claude mark): the reason, 13 `transcript`, selectable.
  - **The matrix** "Choose what Claude may do in Preview", heads **See · Click · Type & keys**: 40-tall radio rows (radius 9) **View only** /
    **Click** / **Full control** with their checks (Type's `warning`) and a `text-3` note: "Screenshots of Preview only" / "Click and scroll, no
    typing" / "Can type into Preview". Chosen: a `primary` border and inset ring on a 9 % `primary` tint. The asked level carries **CLAUDE ASKED**
    (9.5/700 `primary-text`, a 45 % `primary` outline) and is preselected (else the most that can be given below it). A row is live only if main
    offered it **and** this build can do it — View only and Click; Full control sits at 60 % with the note in italics: "Not in this version of
    MuxCode", and a level above a default ceiling says "Browsers stop at See" / "Terminals and IDEs stop at Click", then "A standing rule in
    Settings › Computer control, or bypass mode, can allow more." Arrows choose; ↵ allows the level shown.
  - **The click note** (`computer-card-click-blocked`, `data-blocker`), only while Click is the level shown and something stands in the way
    of a click (`lib/computer` `clickBlocker`, main's `ComputerState.click`): a `warning-soft` box, 12 px, a triangle and "Clicking needs
    Accessibility, which MuxCode Computer Helper doesn't have yet. Grant it to the helper — never to MuxCode." with a small secondary
    **Grant Accessibility to the helper ↗** (a pointer-click icon; it answers nothing — the card still waits for Allow or Deny); an older
    helper "This computer helper can't click: it is older than MuxCode. Rebuild the dev helper, or run setup again."; open fuses "This MuxCode
    can't click: its Electron fuses aren't closed. A packaged MuxCode closes them." (no button for those two). View only shows none.
  - **Warnings**, one `warning-soft` box each, in main's words: "This is a finance/trading app: Claude could place trades or move money",
    "Clicking in a terminal can run commands", "Can read, write or open any file, apps included" (Finder), and "This app isn't signed by a developer: MuxCode can't tell it
    from an impostor." On `inset`, a lock and "**Blocked whatever you choose:** other apps · password fields · ⌘Q ⌘Tab ⌘Space · MuxCode itself".
  - **Allow viewing ↵** (primary; the label follows the level: Allow clicking / Allow full control) and **Deny esc** (inbox `a` / `d`); no ⇧A
    "always": an allow is exactly one of the request's grant suggestions. Right, `text-3`: "Screenshots of Preview go to Claude. While Claude
    looks, your screen gets a dashed border and a Stop button." (click and type: "While Claude acts … a clay border").
- **Transcript:** a switch restarts the session ("Restarting session to connect computer control"). Tool rows read **Computer** with the monitor
  icon and a mono target ("apps", "access Preview · see", "Preview · windows", "Preview · screenshot", "open Preview", "4 s", "type 24 characters",
  never the text), meta "screenshot" / "3 screenshots", thumbnails as §6.13. **A click row says what was done**, in the answer's own words:
  "Clicked “Continue” in Preview" (the element's label, never a field's value), "Right-clicked in Figma with cmd held", "Double-clicked in
  Finder", "Scrolled in Preview", "Dragged in Finder", with where it acted in the meta — the screenshot's pixel "(686, 491)", "(300, 600) →
  (900, 600)", or the scroll's "down 3 lines"; while it runs, what is tried ("click (686, 491)"). **One that was not done** keeps what was tried,
  the meta "not done", and a line under it in `warning-text` with why, **in the owner's words** (`@shared/computer` `computerNotice`, the same
  on the phone): "Not done: Notes was on top of Preview", "Not done: MuxCode was on top of Preview", "Not done: a window of Preview moved
  after Claude’s screenshot", "Not done: that point is under the Stop button", "Not done: you were using the Mac, and the screen changed while
  the click waited" (its new screenshot as a thumbnail), "Not done: you were using the Mac for 30 seconds". **A stale screenshot names the
  app and how** (never a title), always "a window of <app>" — never "a <app> window", which reads "a Obsidian window": "a window of Preview
  closed / moved / changed size after Claude’s screenshot", "a window of Preview that Claude’s screenshot didn’t show was on top there", "the
  window of Notes that Claude’s screenshot showed there was gone", "another window of Preview came in front after Claude’s screenshot", "a
  window of Notes came in front of Preview after Claude’s screenshot", "what was there in Safari changed while MuxCode checked it",
  "MuxCode couldn’t check that point in Safari in time"; only an older helper's refusal, which says no more, reads "Not done: a window moved
  or closed after Claude’s screenshot" ("another window came in front after Claude’s screenshot" is only in a transcript an older MuxCode
  recorded: its own check's words before 2026-09-29, never a helper's). A refusal or a stop is a failed row with
  the same kind of line in `error-text`: "Not done: clicking needs Accessibility for MuxCode Computer Helper", "Stopped by you (Esc)".
  **An app's own menus** (the `menu` tool; the owner's decision of 2026-09-28) read the same way: a choice's target is the answer's own words,
  "Chose File › Export as PDF… in Preview" (the app's titles, joined by " › "), with no meta; a list's "Preview · File menu" (or "Preview ·
  menus") with the meta "4 items"; while it runs "Preview · File › Export as PDF…". Not done, in `warning-text`: "Not done: the File menu of
  Preview has no “Exportt”", "Not done: “Print…” in the File menu of Preview was greyed out", "Not done: “Share” in the File menu of Preview
  only opens a submenu", "Not done: Preview didn't answer in time", "Not done: you were using the Mac, and another app came to the front while
  the menu choice waited"; failed, in `error-text`: "Not done: the Apple menu is never available to Claude", "Not done: Services and Quick
  Actions are never available to Claude". A pointer click on the menu bar: "Not done: that point is on the menu bar"; inside an open menu on an
  item nobody can read: "Not done: MuxCode couldn't read that menu item". A menu choice held for the owner shows the paused tab and pill with no
  target marker (a menu has no point).
- **Settings › Computer control** (`computer-settings`, after Browser; `#/settings/computer-control`): "… This version of MuxCode lets Claude
  take screenshots of and click in the apps you allow; typing comes later." (Without the helper: "Computer control isn't included in this build".)
  - **Lock row**, only while a clicking session holds the lock (viewing never does): a 7 % `primary` wash, "Harbor report is controlling your
    Mac", the account, "since 10:42", "12 actions", "the only session that can, across all 3 accounts", and an `error` **Stop**.
  - **Let Claude use apps on this Mac** ("Sessions with computer control on can ask to see an app. Claude asks every time, unless a rule below
    says otherwise."; before setup, disabled, saying what is left — "Set it up first: install the helper and give it Screen Recording. A
    test screenshot is optional." with **Set up…**, or the popover's "Finish setup: one step left — Screen Recording for the helper." with
    **Finish setup…**) with **Run setup again** once set up, and **Turn on for new sessions**. Set up is main's word (`state.setupDone`):
    main records it itself, and the window's copy of the settings can lag.
  - **Five status cells** (12.5/600 over 11 `text-3`, a `success` / `warning` / `error` / dashed `text-3` icon): **Helper running** ("MuxCode
    Computer Helper 1.0, signed", "Test helper"); **Screen Recording** "Granted to the helper"; **Accessibility** — the helper's — `success`
    "Granted to the helper: Claude can click in the apps you allow", `warning` "Not granted: Claude can look but not click" (or "Granted, but
    macOS doesn't let the helper click yet"), `warning` for an older helper ("This computer helper can't click…") or a packaged MuxCode
    whose own fuses don't read closed ("This MuxCode can't click: its Electron fuses aren't closed…") — their sentence and no grant row,
    whatever Accessibility reads —, neutral "Needed to click; known once the helper runs"; when it can be granted, a full-width row under the first three cells (`computer-accessibility-action`, a
    `warning-soft` wash): "Grant it to **MuxCode Computer Helper** — never to MuxCode. macOS asks, then opens Privacy & Security ›
    Accessibility: switch the helper on there." and a small secondary **Grant Accessibility to the helper ↗**; **MuxCode holds neither** "So
    no command Claude runs inherits them" — `error` "MuxCode holds Screen Recording" if it
    does; and, two wide, the fuses of the MuxCode that is running (main reads them itself, so the cell is right before the helper
    runs): **Electron fuses closed** "Another program can't start MuxCode as Node or open its debugger to pose as it." — what every
    packaged build shows —, `warning` **Electron fuses open** "MuxCode's fuses are open: another program could pose as MuxCode. A
    packaged build closes them." (the dev and E2E Electron), or a neutral **Electron fuses** "MuxCode couldn't read them from its own
    app." (also when only the helper read them closed while they stop MuxCode clicking: main clicks on its own reading); with "The helper turned away 2 connections from something other than MuxCode." when any.
  - **Where the helper lives** (`computer-helper-location`, `data-install`; absent for the test helper): a folder icon (`error` when
    something else is there), 12.5/600 "Where the helper lives", the mono path `~/Applications/MuxCode Computer Helper.app` (selectable),
    and 11 `text-3` by install state — installed "Installed. An app of its own, outside MuxCode, so macOS names it — not MuxCode — in its
    permission prompts."; stale "An older version. MuxCode replaces it the next time it starts the helper; the permission you gave it
    stays."; missing "Not installed. Setup installs it here."; something else there (`error-text`, main's sentence when it has one)
    "Something that isn't MuxCode's helper is here. MuxCode won't replace, open or remove it: check where it came from, and move it to the
    Trash yourself."; the dev helper "The dev helper runs where `npm run helper:dev` built it: its own permissions, separate from the
    release helper." Right: a small `danger` **Remove the helper…** (installed or stale only). It asks first (a 480 centred dialog,
    "Remove MuxCode Computer Helper?" / "Computer control stays off until you set it up again.", four bullets — stops any session using
    your Mac; quits the helper and moves it to the Trash; "Clears the permissions you gave it — Screen Recording, and Accessibility or
    Input Monitoring if you gave them. The helper's only; MuxCode's own are never touched."; turns computer control off, setup installs
    it again — Cancel · `danger` **Remove the helper**). After: an `inset` note "The helper is in the Trash, and MuxCode asked macOS to
    forget the permissions it had. If System Settings still lists it under Privacy & Security › Screen & System Audio Recording,
    Accessibility or Input Monitoring: select **MuxCode Computer Helper**, then click −." (it never claims they are gone: when tccutil
    fails, main's warning notice says so), and the master switch is off with **Set up…**.
  - **Stop note**: "Stop Claude any time with the Stop button in the corner of your screen, the ✱ Claude item in the menu bar, or the session's chip. Pressing
    Esc twice to stop needs Accessibility, which the helper doesn't have yet." With it: "Pressing Esc twice anywhere stops it too; a single Esc
    still reaches your app."
  - **App by app** ("An app not listed asks each session"): **App · See · Click · Type & keys · Rule**, 46-tall rows with a note ("Stops at Click
    by default · a rule or bypass can allow more", "Can read, write or open any file, apps included", or the finance sentence in `warning-text`); cells a check where a
    rule allows without asking, a `text-4` lock above a default ceiling, else "asks"; a pill Select **Asks each session · View only · without
    asking · Click · without asking · Full · without asking · Never** (Click takes effect now; Full: "Clicks only, until this version can
    type"; an unsigned app may only ask or be never). Rows are the allow rules plus information rows for the apps a card treats differently (a browser,
    a terminal or IDE, Finder, a finance app). **Add an app…** (never-listed apps disabled, "Never: <reason>"); "“Without asking” still shows
    the border and the Stop button while Claude acts."
  - **Claude can never touch these** (the label `error-text`, a 30 % `error` border on a 5 % wash): "Refused at every setting, by rules and bypass
    mode too, and nothing is asked. 🔒 Built in: these can't be removed." Two columns of locked rows: MuxCode and its helper · Claude and
    Anthropic's other apps · Password managers and Keychain Access, in a browser too (its extensions' pages and pop-ups, its saved-password pages,
    a password manager's button or menu item: never clicked, ARCHITECTURE §5.21) · Security, Touch ID and sign-in prompts · System Settings · The Dock, Control
    Center, Notification Center, Spotlight, the screenshot tools · Installers and the App Store · Script Editor, Automator, Shortcuts · Menu bar
    and background apps (no Dock icon) · Password fields, in any app · System shortcuts: ⌘Q ⌘Tab ⌘Space ⌥⌘Esc; then the owner's "Notes · added
    by you" with **Remove**.
  - **Activity log** ("On this Mac only · the file is readable by you only"; newest 50): mono time, an outline monogram, the app, the action in
    its tone (**allowed** `success-text`, **denied** / **held** / **stopped** `warning-text`, **refused** `error-text`), the detail — typed text
    as "24 characters", hashes as a mono chip "#3f9a…c21e", a "Finance app" chip; "Typed text and screenshots are logged as a hash, never as
    the text or the picture." + **Reveal log**.
- **Setup** (`computer-setup`, `#/computer/setup`): a 300 rail on `chrome` (Back; "Install the helper" "A small signed app of its own" ·
  "Allow it in System Settings" · "Test a screenshot" ("Optional: see exactly what Claude would see") as 24 px circles, `success` + check when done, a `primary` ring when current; a step
  opens once the one before holds; "Nothing is granted to MuxCode itself.") beside the step ("Step 1 of 3", a 26/600 title).
  1. **"MuxCode holds no screen permissions. A helper does."** MuxCode → Computer Helper → Apps you allow; `error-soft` "If MuxCode held them"
     beside `success-soft` "With the helper"; then **where it goes** (`computer-setup-location`, a folder icon in a `surface` box, 12.5
     `text-2`): "Installs to `~/Applications/MuxCode Computer Helper.app`. An app of its own, never inside MuxCode: macOS names an app
     inside another app after that app, and these permissions must name the helper. MuxCode checks the helper's signature before every
     launch." ("Installed at …" once it is; the dev build: "Runs from <its path>. The dev helper runs where it was built."); main's
     sentence in the `error-soft` alert when it refuses (something else at the path, a symbolic link, the helper turning MuxCode away);
     **Install the helper** (**Start the helper** when installed but not running; **Try again** under main's sentence; **Helper running ·
     Continue**), **Not now**, and "<size> · Developer ID signed · hardened runtime · an app of its own".
  2. **"Switch on the helper in System Settings"** ("Each button opens the right page…"): two cards with a state chip (Off / "Waiting for
     you" / `success` On / Optional) and the row to find, **drawn in macOS's own neutrals, not our tokens** ("System Settings › Privacy &
     Security › Screen & System Audio Recording" · "MuxCode Computer Helper" and its switch). Screen Recording: **Open Screen Recording
     settings ↗**, then **Reopen the helper**. Accessibility (`data-state` optional / waiting / granted): chip **Optional**, "Lets Claude
     **click** in the apps you allow it to. Optional: setup is done without it, and Settings offers it later." and **Grant Accessibility to the
     helper ↗** ("Waiting for you" once clicked; an older helper's sentence instead of the button). A `warning-soft` note: "**If a prompt names MuxCode, choose Don't Allow.** These
     permissions belong to the helper only. MuxCode will never ask for them: a prompt that names MuxCode means something is wrong, and
     allowing it would pass the permission to every command Claude runs." **Setup is done once the helper holds Screen Recording** (the
     owner, 2026-09-27; main records it the moment it reads the grant): a `success` check and "**Set up.** The helper holds Screen
     Recording, so computer control is ready. Finish turns it on; a test screenshot is optional." (+ " Clicking also needs Accessibility,
     whenever you like." without it) **Back** / ghost **Test a screenshot** /
     primary **Finish set-up** (turns the master switch on, opens Settings), both waiting for Screen Recording.
  3. **"This is exactly what Claude would see"** ("Step 3 of 3 · optional"): the capture in a 2 px `primary` box on diagonal stripes, tagged "Captured: Notes" and
     "Everything striped was left out"; three checks — "Only Notes' window", "Scaled to 1232 × 1032", ⓘ "Real screenshots do leave your Mac";
     "Test with: Notes"; **Finish set-up** turns the master switch on and opens Settings — it waits for Screen Recording, not for the
     picture (a failed test still says why and offers Try again). The picture is never stored.
- **The overlay** (`overlay.html`, a transparent window per display, about one session): `primary`, or `warning` paused or reconnecting. It
  never takes focus, and **everything is click-through except the Stop pill**. The owner, after seeing the first version live (2026-09-27):
  "so much smaller … the border around already gives me a notice" — so **the border is the signal** and the rest is small and quiet.
  **Border** (unchanged): viewing a 3 px **dashed** line; else 6 px solid with an inset glow. **Tab** under the menu bar: one line, 22 tall,
  11/600 sentence case, radius 8 at the bottom, `elevated` with a 1 px ring of the frame colour (45 % viewing, 70 % otherwise; acting on a
  14 % frame-colour tint), its icon in `primary-text` / `warning-text`: viewing is **neutral**, an eye and "Claude can see Preview and
  Calendar — screenshots only" (the app list truncates, "screenshots only" never does); else "Claude is controlling your Mac" / a pause and
  "Paused — you're using the Mac" / "Reconnecting to the helper…". No key chip: how to stop is the pill's. **Outlines** 3 px outside each window
  Claude may use, lighter: See a 1.5 px dashed line (80 % viewing, 55 % otherwise) and a 20-tall 10.5/600 `elevated` tag "Claude can see
  this" ("… · screenshots only" while viewing); Click / Type 2 px solid at 85 %, "Claude can click here" / "Claude can type here".
  **Paused** (an action held while the owner uses the Mac: the border, tab, outlines and pill mark turn `warning`): **the held target** is
  small and never in the way — a **20 px** dashed `warning` ring (a 14 % wash, a 4 px dot at the exact point; the owner's limit is 24) and,
  6 px beside it, a one-line label 20 tall, 11/600 on `elevated` with a `warning-border` ring, a clock and "Held: click" → "Held: click
  “Continue”" once the helper reads the element (≤ 240 wide, truncating; to the left of the ring near the display's right edge); all of it
  `pointer-events-none`, like everything but the pill. **Stop pill** (one display; `stopPillRect`): in the **bottom-right corner of the work area**, 16
  in from its right and bottom edges — never over the Dock or the menu bar — 32 tall, radius full, `elevated` 94 % with a backdrop blur,
  the popover shadow, a 1 px border of 55 % frame colour: a 15 px ✱ in the frame's text colour (a pause sign while paused), then a 24-tall `error` segment "■ Stop"
  12/700 (`on-primary`, light white) and the `esc esc` cap **only when double Esc works**. About 100 × 32 without the cap, 150 with it (main's
  rect bounds it: 112 / 176). All of it is one button, "Stop Claude" / "Stop Claude (Esc twice)", with the pointer cursor. **On hover** it
  opens up and to the left only into a small card (≤ 360 × 64, radius 16): the ✱ and what Claude is doing now 12/600 ("Clicking
  “Continue” in Figma" / "Viewing Preview and Calendar" / "Paused: you're using Notes" (else "… the Mac") / "Reconnecting to the helper…"; never
  "controlling" for a look) over the session's title 11 `text-3`, the Stop segment exactly where it was — its bottom-right corner never
  moves, so it stays under the pointer; it closes when the pointer leaves. While the pointer is on it, Claude waits (its next action is
  held, as while the owner uses the Mac, and the pill reads "Paused: …"), and the open card is never Claude's to click.
  (`dev:web`: `overlay.html?state=…&theme=light&esc=0&hover=1`.)
  **The menu-bar item** says the same in its title: "✱ Claude" while Claude clicks, "⏸ Paused" while an action waits for the owner, "👁 Claude"
  while it looks; its menu is "Stop Claude" and "Show session…".
- **Where the code departs from the plan (§6):** the card's title follows the asked level (the plan always said "control"); "esc stops" is "esc
  twice stops" / "stop with the button" (owner decision 4) and paused reads "you're using the Mac", not "you're typing"; the banner shows while
  viewing too; Terminal is an information row, "Stops at Click by default", not "Never" (decision 1), and finance apps carry a warning, not a
  never row (decision 2); the rule chip "Never · added by you" is the rule "Never", listed in the never card; setup's footnote shows the helper's
  size only when main reads one (`helper.bytes`; never for the test helper), and setup is done at step 2, once the helper holds Screen
  Recording (the owner, 2026-09-27: the test screenshot is optional, still offered); tool rows have no "allowed · click" or "refused" meta —
  a click row's meta is where it acted, and a refusal says why in a line under it. The held target is a 20 px ring with its label beside it,
  not the plan's 44 px ring with a label under it (the compact overlay).
  The plan's 820 × 84 Stop bar (a tile, headline, scope column and a 56-tall Stop) and its 30-tall uppercase tab with a key chip became the
  corner pill and the one-line tab above, at the owner's request after seeing it live (2026-09-27).
  The plan put the helper inside MuxCode ("removed with MuxCode"); a nested helper's prompt named MuxCode (TF 5.17, 2026-09-27), so it
  lives in ~/Applications: setup says where, its footnote ends "an app of its own", and Settings has "Where the helper lives" with
  Remove the helper.

### 6.20 Session windows (MuxCode addition; ARCHITECTURE §4 `windows` · §5.10)
A session can leave the main window for a macOS window of its own and come back, so different pieces of work can live on different
desktops. The owner chose direction **B · Explicit** from three drawn directions (`designs/exports/popout/samples/png/b-*`, gitignored like
every export): the row says "In its own window" with its status, the main window shows a card with the session's live status and
[Show window] / [Move back here], the session window has a labelled **Move back** button and a "2 need you" pill, and each menu item
carries a line of explanation. Everything below is built (ARCHITECTURE §9.58, which also lists what the owner checks at the Mac).

- **Opening a session in its own window**, from the main window, all the same act: the row's menu **Open in New Window ⌘⇧O**
  ("Chat, files, terminals and browser go with it"); **⌘-click** on the row; **⌘⇧O** or Session › Open in New Window for the session
  on screen; the palette's **Open in new window** (§6.6); and the title bar's **pop-out button** (R1). Each asks first about unsaved
  edits (Save first, below), and while the session cannot move says why instead of trying: "Wait for the handoff to finish" (its handoff
  is submitting or regenerating, §6.3), "Not available in the preview" (the Electron preview on mock data). A session already in its own
  window never gets a second one: its row's menu offers **Show Window** ("Switches to the desktop it's on") and **Move Back to Main
  Window** ("Closes its window. Nothing is lost."), and its row says where it is ("In its own window" and its status, R1).
- **Dragging it out** (samples png/b-2, b-2b). Press on a session row, or the title-bar pop-out button, and move: the drag starts after
  macOS's own threshold, so a click, a double-click rename and the arrow keys are unchanged. The pointer carries a **ghost card**, 240 ×
  150: a mini title bar with three window dots, the session's mark, its title and its account's monogram; quiet lines and a narrow right
  panel; when the session waits on you, its status on an amber chip ("Awaiting you"). While it is dragged the row dims, the sidebar keeps
  its order and its rows (nothing moves or goes under the drag), a chip at the bottom of the sidebar (at least 28 px, primary-soft, a
  primary hairline, 11 px; its words wrap in a narrow sidebar rather than being cut, balanced over the two lines so no word stands
  alone) says "Drop outside the window to open it on its own", and the content area — everything right of the sidebar — shows the
  **drop zone**: a dashed primary outline inset 8 px (solid tint while the drag is over it) around a centred card (surface, radius 14,
  600 px wide) with the window glyph on a 40 px primary-soft tile, **Drop here to open in a new window**, "“Fix flaky login test” moves
  with its chat, files, terminals and browser" and "esc cancels". **Let go on the zone, or outside the window** (the desktop, another
  app, another display): the window opens with its title bar centred under the pointer, on that display. The zone is how it works when
  the main window fills the screen (maximised or full screen, where there is no outside to reach). **Let go over the sidebar, a text
  field or another MuxCode window, or press Esc:** nothing happens (Esc with the pointer already outside the window opens it: macOS
  reports it like a drop there). The drag carries nothing but the session, so Finder, the Desktop and text apps refuse it: no clipping,
  no .webloc. A session that cannot move is not dragged, and says why. With unsaved Files edits in its folder, letting it go on the zone
  or outside asks Save first; answered, the window opens beside the main window (the pointer is on the question by then). Reduced
  motion: the zone appears without a fade. Only the window the drag started in shows the zone.

- **The window's title bar.** Traffic lights on the left (there is no sidebar, so no sidebar toggle). In the centre, in text-3: a
  window glyph, "Fix flaky login test · Harbor", a hairline divider and the session's account (its monogram and alias, which follow a
  switch). On the right: a labelled **Move back** button (the window-with-an-arrow-coming-in glyph; tooltip "Move back to main window
  ⌘⇧O", "Closing this window does the same"), the **"2 need you"** pill, the right-panel toggle and the ⌘K pill. Below 760 px wide the
  title bar is compact: the name only in the centre, the Move back glyph alone, and the pill shows just the number.
- **"2 need you".** An amber pill (warning-soft, a warning-border ring; a warning ring while open) counting the other sessions the
  Inbox would put under Needs you — a permission, a plan, a question, a usage limit, an error ("1 needs you" for one). It opens a list headed "2 sessions need
  you": each row has the amber mark, the title and project, what it waits for ("Wants to run npm run migrate", "Asked a question ·
  11m"), the account's monogram and where it is ("Main window", "Own window"); the footer says "Choosing one brings its window forward".
  Choosing one raises the window that holds it — an act of yours, so macOS may switch desktop. No pill when nothing needs you. An error
  dismissed in the main window's Inbox leaves every pill at once.
- **Only its session.** The window shows its session's tabs and its handoff route and nothing else: Settings, Mission Control,
  Accounts, Routines, another session or an app link open in the main window, which comes forward. Its palette is the session's (§6.6):
  its commands, Move back to main window, Show main window, the theme and text size, and a Go to group of the main window's pages. Back and ⌘[ never leave the session;
  with nothing to go back to they land on its Chat tab. ⌘F does nothing (there is no sidebar to search), and ⌘N (New project, from the palette
  too) opens in the main window.
- **⌘⇧O** in a session window moves it back (the Move back button and Session › Move Back to Main Window do the same); in the main
  window it opens the session on screen in a new window, and on the card of a session already out it does nothing (no key in the main
  window raises or closes another window). Inside the Files editor ⌘⇧O stays Go to Symbol, and the buttons and the menu items still
  work there.
- **The main window while it is out.** The main window never shows that session a second time. Whatever opens it there — its row
  (the owner's decision: a click shows this card, it does not raise the other window), a Mission Control card, the palette, a link,
  Back — shows a card centred in the content area (610 px wide, surface, radius 14, the floating shadow; the sidebar stays usable; the
  title bar's centre stays empty, sample b-4):
  a 40 px primary-soft tile with the window glyph, **“Fix flaky login test” is in its own window**, "Its chat, files, terminals and
  browser are there. Closing that window brings it back here."; then a box with its **live status** (the Inbox's reading of it): an
  uppercase label with its dot — "Awaiting you · permission" (amber, with how long it has waited, "2m"), "· plan", "· question", "Hit a
  usage limit", "Stopped with an error" (red), "Working" (green), "Ready to review" (purple), "Idle" — then, with the Claude mark, what it
  waits for ("Allow Claude to use Bash?" and the command in mono), and a meta line: project · branch · the account's monogram and alias
  · running agents. Under it **[Show window]** (primary, the window glyph) raises the window that holds it — the one thing on the card
  that may switch your desktop — and **[Move back here]** (secondary) closes that window the guarded way, putting the session back here
  (when that window has unsaved Files edits it asks there first, and this window says so in an info toast: "“Fix flaky login test” has
  unsaved edits in its window" · "Save or discard them there, and it comes back here." · **Show window**; it goes once the session is
  back, and the row's Move Back to Main Window does the same; clicked again while that window asks, it shows the same toast afresh,
  never a second one; answered there with Save All or Don't Save, the main window comes forward at the session, as Move back does,
  and Cancel moves nothing);
  when it waits on you the footer ends with where to act: "Answer it in its window" (a permission, a plan, a question), "Continue it in
  its window" (a usage limit), "Reply in its window" (an error). ⌘1–7 do nothing on the card, Back and ⌘[ skip the session, and
  the palette's session commands, Interrupt, Rename and the account switcher's default never act on it. A session **archived or deleted
  while out** (from a phone, say) whose window stays open for its unsaved edits keeps its card, which then says **“Fix flaky login
  test” is no longer open in MuxCode** (or "This session…" when the main window never knew its name), "It was archived or deleted while
  it was out. Its window stays open for its unsaved edits, and nothing of it comes back here. Archived sessions are in Settings ›
  Storage.", with no status box and only **[Show window]**: no [Move back here], and no toast promising it comes back.
- **Terminals go with it.** Its shells and its Claude TUI keep running as it moves, in either direction: the window it lands in shows
  each one's screen as it was (a full-screen program such as vim or less included, with its keys and paste mode), then carries on from
  there. A moved terminal keeps its last 1500 lines of scrollback (a terminal that stays in one window keeps 5000). Exited and failed tabs
  come back as they were, with their output and "Process exited with code 1", and a Claude TUI's usage-limit banner comes back unless you
  had dismissed it; the tab order, the split and the active tab stay. Closing an exited tab lets it go for good (it does not return on
  the next move).
- **What goes with it, both ways.** The composer's draft and its attachment chips, the Git tab's commit message, a handoff in progress
  (§6.3), the terminal tabs (above), whether the terminal and browser docks are open, the Files tab's open files without unsaved edits,
  and the tab or route it was on. Nothing is overwritten where it lands: a draft already there (typed in the Inbox, say) is joined to
  the one that came with it by a blank line, chips are merged, a commit message already written is kept and the carried one added after
  it. The commit message is the folder's: when another session in the main window works in the same folder, the main window keeps its
  copy too. **Not kept:** the transcript's scroll position (it opens at the bottom), the Files filter, the Agents view and scope. A
  session window keeps what goes with it up to date in the app as you type (at once, then at most five times a second), so closing it
  with the red button, ⌘W or ⌘⇧W, or its page crashing, loses at most the last fifth of a second of typing.
- **Its own sizes.** The session windows share their pane sizes and right panel state, apart from the main window's (R2); the right
  panel hides below 931 px. Near its 560 px minimum the session header keeps the title readable: the running-agents pill steps aside
  (the Agents tab counts them) and the meta line clips instead of running under the chips.
- **Save first.** Moving a session while the Files editor has unsaved edits in its folder asks first (the edits live in this window's
  editor and cannot go with it): **Save 2 files in Harbor before moving “Fix flaky login test”?** · "The Files editor has unsaved
  changes in this project. They’re saved first, then the session opens in its own window." · the files in mono, bulleted · **[Cancel]**
  **[Save and open in new window]** (primary, the window-with-an-arrow glyph). A save that fails (the file changed on disk, or could
  not be written) keeps the question open and the session where it is; Cancel or Esc moves nothing. The files, saved, go with it.
- **The edited dot.** The red close button of any MuxCode window shows the edited dot while its Files editor has unsaved edits. Each
  window's dot is its own: edits in a session window mark that window only, and the main window's mark the main window. A window whose
  page reloads (or crashes and reloads) has lost those edits, and loses the dot with them.
- **One answer per request.** With a session in its own window, its permission, plan and question cards can be answered there, in the
  main window's Inbox or from a phone; the first answer wins, and the card goes from every window. A window whose answer lost the race
  never shows the card again (only an answer that failed while the request is still waiting brings its card back, to be answered again).
- **Gone.** A session archived or deleted while it is out, when its window stays open (it had unsaved edits), shows an empty state in
  place of the session: an archive glyph, "This session was archived", "“Fix flaky login test” was archived while it was out here. It’s
  in Settings › Storage › Archived, where you can restore it.", **[Close window]** (primary) and **[Open Archived]** (ghost, opens
  Settings at Storage in the main window); for a deleted session "This session was deleted" and [Close window] only. Its title bar
  keeps the session's name and the "2 need you" pill but offers no **Move back** (nothing of it goes back), and neither does its palette:
  ⌘⇧O does nothing there, and the Session and Window menus' **Move Back to Main Window** are greyed. Nothing else of the session acts
  there either: Session › **Switch Account…** (⌘⇧A), **Interrupt** and **Rename…** are greyed, and ⌘W closes the window (asking about
  its unsaved edits) rather than a file of the Files tab the card hides. Close Window (the button, ⌘W, ⌘⇧W or the red button) is the way
  out. The main window's card for it offers [Show window] only (above).
- **The window.** Its own macOS window, titled "<session> · <project>" (the Window menu, the Dock's window list and macOS Mission Control
  all name it so), at least **560 × 480** (the main column and its margins: two tile side by side on a 13-inch display). It opens where
  that session's window last was; a session that never had one opens 28 px right of and below the main window (a new session started
  in a session window: beside that window instead), at the size of the session window used last, else 1100 × 760. A window dragged out
  opens with its title bar centred under the pointer, on that display. It is an ordinary top-level window: never a child of the main
  window, never on every desktop, never merged into tabs by macOS "Prefer tabs", so it can go to any desktop, any display, or full screen.
- **The desktop tip** (sample png/b-7). MuxCode cannot choose a desktop for a window (macOS lets no app place a window on one), so a
  session window says once how the owner does it: a card under the traffic lights, over the session's header — 400 px wide (at most the
  window less 32 px), 16 px from the left and 36 px from the top, elevated, a strong border, radius 12, the popover shadow, fade + 4 px
  rise. The `layers-2` glyph in primary-text and **Give this window a desktop of its own**; "To put this window on another desktop, open
  macOS Mission Control (⌃↑) and drag it there, or make it full screen for a desktop of its own."; then two lines in text-2, the ⌃↑ key
  cap with "macOS Mission Control: drag this window onto a desktop, or onto **+**", and the green traffic light with "Green button › Enter
  Full Screen: a desktop of its own"; a footer (elevated-footer, a hairline above) with, in text-3, "Leave the Dock icon’s Options ›
  Assign To at None: “This Desktop” keeps every MuxCode window on one desktop." and **[Got it]** (secondary, small). It takes neither the
  focus nor the keyboard: the owner can type into the session at once. It shows in every session window until **Got it** (or Esc
  inside it), in any of them, and then never again, a relaunch included; Got it in one window takes it from the others at once, and a
  window closed without it says it again in the next one. The main window and the gone state never show it. It always says "macOS
  Mission Control", never MuxCode's own Mission Control (⌘O).
- **One window per session.** Asking again for a session that is already out raises its window instead of opening a second.
- **A new session started in a session window** (⌘⇧N, File › New Session, the palette's New session in <project>) is this window's
  project's: the New session popover floats under the title bar, and Create opens the new session in a window of its own **beside this
  one**, 28 px right and down, on this desktop, never in the main window (you stay on the piece of work you are on). If that window cannot
  open (MuxCode is quitting), the main window shows the new session instead.
- **Closing it gives the session back, quietly.** The red button, ⌘W with no open file and ⌘⇧W close the window; its session is back in
  the main window with its terminals, and the main window does **not** come forward: you stay on the desktop you are on. If the main
  window had been closed, it opens again here, on this desktop, showing the session.
- **Move back to main window** closes it the same way, then brings the main window forward at the session (an explicit act: if the main
  window is on another desktop, macOS goes there). A window with unsaved Files edits asks first ("Save your changes before closing?");
  Save All or Don't Save closes it and the move back goes on, the main window coming forward at the session; Cancel keeps it open and
  moves nothing (closing it later is an ordinary close, which stays quiet).
- **When it cannot open.** A window whose page has not loaded after 15 seconds, or fails its first load, is closed, the session stays in
  the main window, and the main window says so in an error toast: "Couldn’t open “Fix flaky login test” in its own window."
- **When it stops.** A session window whose page crashes closes, and the main window says so in a warning toast: "The window for “Fix
  flaky login test” stopped. The session is back in the main window." It does not come forward; if it was closed, it opens again without
  taking the focus. **The main window stopping** reloads it, with "The main window stopped and was reloaded."; one that stops three times
  in a minute closes instead, and a click on the Dock icon opens a new one.
- **Archived or deleted while out** (from any window, or from the phone): its window closes and nothing comes back to the main window. A
  window with unsaved edits stays open instead, and still gives nothing back when it is closed — not its draft, its commit message or
  the files it saved on the way out either. Restored from Settings › Storage ›
  Archived while that window is still open, the session is back in it, and the window is an ordinary session window again.
- **Quitting.** A quit closes every session window with the rest, and **nothing reopens at the next launch**: every session is in the
  main window then (the owner's decision). Each session's window opens next time where it last was. The session windows are asked
  first, and the main window only once they have all closed, so a session window that asks to save unsaved edits never finds the main
  window gone: **a quit you call off** there (Cancel) leaves the main window as it was — its drafts, its commit messages, its open files,
  where it was and on its own desktop — and puts back what the quit had closed: the sessions whose windows closed are in the main window
  with their terminals. The quit itself never closes the main window before a Cancel (it asks the main window last, when nothing else
  is left to say no), so it opens again only when **you closed it** while a session window was still asking, or when it was already
  closed before you quit and sessions came back: then it opens without taking the focus, showing the last of them. The window that
  asked stays open. When you quit from somewhere else (⌘Q in the main window, the Dock's Quit) and the window that asks is not the one
  you are in — it may be on another desktop or minimised, so the quit would seem to do nothing — the main window says so in an info
  toast: **“Fix flaky login test” has unsaved edits in its window** · "Save or discard them there, then quit again." · **Show window**
  (the same toast as [Move back here]'s, one per session). Nothing comes forward by itself.
- **Nothing switches your desktop for nothing.** Only an act of yours raises a window on another desktop: a notification you click (it
  raises the window that holds that session — its own, or the main window — and never opens the session a second time in the main
  window; the Settings "Test" sample brings the main window forward, where you pressed Test), the menu-bar item's "Show session…", "Show
  window", Move back. **A click on the Dock icon** opens the main window only when
  there is none, or when no MuxCode window is on screen at all; otherwise it leaves every window where it is. **Opening MuxCode again**
  (a second launch) raises the window you used last. **Notifications** stay quiet about a session only while you are in the window that
  holds it (§6.16).
- **The menus know which window you are in.** In a session window the Session menu's first item reads **Move Back to Main Window ⌘⇧O**
  (in the main window, **Open in New Window ⌘⇧O**), View › Toggle Sidebar is greyed (there is no sidebar), and Settings…, New Project,
  Add Project… and Mission Control open in the main window, which comes forward (⌘O there shows Mission Control even when the main
  window is on it already: it never toggles it off, as ⌘O in the main window does). Everything else (New Session, Close Tab, the panels,
  the palette, the theme, zoom, Switch Account…, Interrupt, Rename…) acts in the window you are in. **Window** lists Minimize, Zoom,
  **Main Window**, in a session window **Move Back to Main Window ⌘⇧O**, and Bring All to Front, then every MuxCode window by its title.
  In the window of a session that is gone (archived or deleted while it was out) both Move Back items are greyed, and so are Switch
  Account…, Interrupt and Rename…. **Session › Interrupt** is greyed in any window whose session runs no turn: it stops a turn, only a
  turn (background agents keep running), and with none there is nothing for it to stop.
  **Right-click the Dock icon** for every window by its title, then **Main Window**.

### 6.21 Project windows (MuxCode addition; ARCHITECTURE §4 `windows` · §5.10 · §6.2)
A whole project can leave the main window for a macOS window of its own, its sessions with it — their chats, files, terminals and
browsers — and come back, so each piece of work can have its project on a desktop of its own and the app looks like several MuxCodes,
one per project. It is §6.20's direction B for a project: everything there holds unless said here. The owner's decisions (2026-10-12):
the main window keeps the project as a collapsible group with its sessions; a project window is MuxCode scoped to the project, its app
pages opening in the main window; nothing reopens at launch.

- **Opening a project in its own window**, from the main window: its group's menu (right-click or `…` on the header), first item
  **Open in New Window** with the line "Its sessions go with it: chats, files, terminals and browsers" (greyed, the line saying why,
  while one of its sessions cannot move — "Wait for the handoff to finish"; "Not available in the preview"); the palette's **Open Harbor
  in new window**; or **dragging the group's header out** of the window, exactly as a session row (§6.20): a ghost card of the same size
  with the project's name in its mini title bar and a mini sidebar of its first sessions with their marks; its group dims; the
  sidebar's hint; the drop zone with **Drop here to open in a new window** and "“Harbor” moves with its sessions: their chats, files,
  terminals and browsers"; let go on the zone or outside the window, the window opens under the pointer. Save first asks about unsaved
  Files edits in any folder the project's sessions use: **Save 2 files before moving Harbor to its own window?** · "The Files editor has
  unsaved changes in this project. They’re saved first, then the project opens in its own window." A session already in a window of its
  own stays there.
- **The project window** is MuxCode itself, scoped to the project: the title bar (traffic lights, the sidebar toggle; in the centre the
  session's "Fix flaky login test · Harbor", or on the project's page the folder glyph and "Harbor"; on the right a labelled **Move back**
  — tooltip "Move project back to main window", "Closing this window does the same", the glyph alone below 760 px — the **"N need you"**
  pill for the sessions outside the project, the session's pop-out button on its routes, the right-panel toggle and the ⌘K pill); the
  sidebar with New session, Search and the project's group alone (no other project, no "Add project…", no folder drop), its footer
  unchanged; the project's page; every tab of its sessions, the docks, the composer, the handoff. Its sessions can be dragged out, ⌘-clicked
  or opened from their row's menu into windows of their own, from here. Settings, Accounts, Routines, Mission Control, another project, a
  session of another project, New project and Add project… open in the main window, which comes forward; Back and ⌘[ never leave the
  project. It is titled with the project's name (the Window menu, the Dock, macOS Mission Control), at least 760 × 520, opens where that
  project's window last was (else 28 px right of and below the main window, at the size of the project window used last, else 1280 ×
  820), and has its own pane sizes and right panel, shared by the project windows. The desktop tip (§6.20) shows there too.
- **The main window while it is out.** The project's group stays, collapsible, with its session rows and their marks; its header says
  **Own window** (the badge, primary-soft) and its `+` becomes **Show window** (tooltip "Show Harbor’s window"). A row's click shows a card in the content area, as a popped
  session's does (§6.20, sample b-4): the folder tile, **“Tide tables” is in Harbor’s window**, "Harbor is in a window of its own, with its
  sessions. Closing that window brings them back here.", the session's live status box, **[Show window]** (raises the project window at
  that session) and **[Move back here]** (closes it the guarded way; when it asks there about unsaved edits, this window says so in an info
  toast, "“Harbor” has unsaved edits in its window" · "Save or discard them there, and it comes back here." · Show window). The project's
  page shows the same card for the project: **Harbor is in its own window**, "Its sessions — their chats, files, terminals and browsers —
  are there. Closing that window brings them back here.", "3 sessions · 1 needs you" with up to three of them (a click raises the window
  at that session), [Show window] and [Move back here]. Its rows are not dragged or ⌘-clicked out from here; their menu offers **Show in
  Project Window** ("Its project is in a window of its own") in place of Open in New Window, and Open in terminal raises it there. Its
  group's menu offers **Show Window** ("Switches to the desktop it’s on") and **Move Back to Main Window** ("Closes its window. Nothing is
  lost."). The palette offers **Show Harbor window**. A new session made here for it opens in its window, brought forward.
- **A session out of a project window** goes back to the project window when its window closes, never to the main window: its Move back
  reads **Move back to project window** (the button, the palette, the Session and Window menus), and the main window's card for it says
  "Closing that window brings it back to Harbor’s window." with [Show window] only.
- **Closing it gives the project back, quietly**: the red button, ⌘W with no open file, ⌘⇧W; every session is back in the main window with
  its terminals, drafts, chips, commit messages, handoff and open files, and the main window does not come forward. **Move back** (the
  button, its group's menu there, the palette's **Move Harbor back to main window**, Window › **Move Back to Main Window**) closes it the
  same way, then brings the main window forward at what it showed. Unsaved Files edits ask first, as in a session window.
- **When it cannot open or stops:** "Couldn’t open “Harbor” in its own window." (error); "The window for “Harbor” stopped. Its sessions are
  back in the main window." (warning). **Removed from MuxCode while out** (from any window or a phone): its window closes and nothing comes
  back; one kept open for its unsaved edits shows **This project was removed from MuxCode** · "It was removed while it was out here. Its
  folder, its git history and the Claude transcripts stay on disk." · **[Close window]**, with no Move back, and the main window's card
  for it (its page's, or one of its sessions') says **This project is no longer in MuxCode**, with [Show window] only, which raises that
  window.
- **Quitting** asks project windows with the session windows, before the main window; nothing reopens at the next launch; each project's
  window opens next time where it last was. A project window that refuses a quit asked elsewhere has the main window say so ("“Harbor” has
  unsaved edits in its window" · "Save or discard them there, then quit again." · Show window).
- **The menus**: a project window has the main window's menu (its sidebar toggle, Session › Open in New Window for the session on its
  screen, ⌘⇧O likewise); the app's pages go to the main window; the Window menu adds **Move Back to Main Window** (no shortcut), greyed
  once the project was removed. The Inbox and the "N need you" pill say "Project window" for a session one holds.

### 6.22 Grok sessions (MuxCode addition; ARCHITECTURE §2e, TF §10)

A session on a Grok account — its latest segment's `provider`, else its account's — is drawn by the same screens as a Claude one. What
Grok over ACP does not have is left out, or drawn disabled with its reason; nothing is silently missing. Every client reads one rule,
`sessionProvider` and `PROVIDER_CAPS` (ARCHITECTURE §2e), and main refuses whatever a stale client still offers, in the same words.

| Where | On a Grok session |
|---|---|
| Transcript | Grok's turns carry the Grok mark (§6.1). |
| Composer | "Ask Grok to change something…", "Grok is working — ↵ queues a message, ⌘↵ sends now", accessible name "Message Grok". **Attach image** works as on Claude: a dropped, picked, pasted or "@"-picked image — judged by its extension too, as main judges a mention — becomes a chip and sends. Main reads each image @mention and sends an ACP `{type:"image", mimeType, data}` block beside the original text, so the transcript chips stay. grok still advertises `promptCapabilities.image: false` (TF 10.5); the blocks are accepted anyway. A file that is missing, empty, not a file, unreadable or over 25 MB fails the send: "Couldn't attach shot.png: the file is not there." and the draft stays. |
| "/" menu | Grok's own commands less those MuxCode refuses there: `/always-approve`, `/yolo`, `/auto` and `/auto-review` (the TUI's Auto-review; not in 1.0.62's ACP list), `/login`, `/logout`, `/import-claude`, `/settings` with its aliases `/config`, `/preferences` and `/prefs`, and any whose name says approve, auth, login, logout or permission. Typed anyway, a `warn` toast "MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask." and the draft stays. `/effort ultracode` is refused the same way ("Ultracode is Claude Code's workflow orchestration; Grok doesn't have it"): the draft stays and nothing is added to the prompt history. A command queued while a turn runs goes alone when the turn ends, never merged into one prompt with other queued messages. |
| Permission mode chip | The menu lists the six; only **Ask** and **Bypass** can be picked (Bypass still behind Settings › Permissions), their descriptions ending "Switching restarts Grok." The other four are disabled with "Grok over ACP has no Accept edits mode", "Grok's plan mode is not supported yet", "Grok's auto mode is not supported yet" and "Grok over ACP has no Don't ask mode". ⇧Tab cycles Ask ↔ Bypass (nothing without the opt-in). A mode Grok lacks, stored from a Claude segment, shows as Ask. The bypass confirmation reads "Grok will run tools and edit files without asking." |
| Model & effort | The pill names the Grok model ("Grok 4.7 · High"); the list is the session's own (Grok's models, the running one checked); with nothing chosen the home's default model is the one checked. No "Use a specific model…" row. The effort control has no Ultracode switch: its scale ends at Max, dimmed when the model does not advertise it, and the right-hand end label reads "Max". |
| Toolbar | No Computer chip, no browser or Chrome indicator, no Browser tab, and no browser dock in the right panel, open or collapsed (⌘⇧J does nothing there). The **Agents** tab stays in its place, dimmed (60%, `text-4`), not openable and skipped by the arrow keys, its tooltip "MuxCode can't show Grok's background work yet"; ⌘6 lands on an empty state saying the same ("No Agents view on Grok sessions"). |
| Header | No "Saved locally" (what Grok uploads is not known, TF 10.11 q11) and no running-agents pill; the inherited-mode chip (below). |
| Terminal and menus | No "Open in Claude TUI"; "Copy resume command" (the sidebar row menu, the Inbox's "…") greyed with "A Grok session doesn't run in a terminal: a second Grok process on it could not be detected". |
| Palette | No "Turn ultracode on" / "Turn ultracode off" and no "Show the browser"; the four modes Grok lacks listed disabled with their reason; Stop / Interrupt, with no turn running, is listed disabled with "Grok is not working". "Continue session with another account" may suggest an account on the other provider only when none of the session's own can take it, its meta then "<alias> · summary only". |
| Handoff and `/clear` | Continuing on another account — a Claude one, or another Grok one — takes a summary or a clean start, never the whole history (§6.2 Summary only, §6.3 A Grok side); so does a Claude session continuing on a Grok account. `/clear` works as on Claude: the seam "Context cleared" and a fresh Grok session on the same account; the old one's history stays above the seam. |
| New session popover (§6.4) | A Grok account is offered while the Mac runs Grok sessions. With it picked, the model list is the account's Grok models (its default checked), the effort control has no Ultracode switch, and the Permission mode select disables Accept edits, Plan, Auto and Don't ask with the reasons above; a default mode Grok lacks shows, and starts, as Ask. |
| Transcript notes | Switching to Bypass restarts the session with "Restarting session to enable bypass permissions", and back with "Restarting session to turn off bypass permissions" (while a turn runs, "Bypass permissions will start / turns off when the current task finishes."; entering also waits for background work, "… when the background work finishes.", but leaving never does: a `warn` note "Grok's background work ends with this restart: leaving bypass permissions doesn't wait for it." comes first). A turn that failed with no limit leaves an `error` note "Grok's turn failed: <what Grok said>" — a turn Grok answered normally whose completion named a failure too ("Grok's turn failed: the model sent an empty reply (empty_response)"); an overload a `warn` note with what Grok said, "(this account's weekly credits: 40% used)" and "Send it again in a moment, or continue this session on another account." |
| Errors | A crash mid-turn rings "Grok stopped unexpectedly" and the session's error reads "Grok exited unexpectedly (code 1)" with Grok's last lines. A session whose folder left its Grok home: "This Grok session is no longer in grok-work's Grok home. Use /clear to start a fresh Grok session here, or continue it on another account." (the same way on for one started under another spelling of its path); one whose folder moved: "The folder this Grok session ran in moved or was renamed (…). Move the folder back to resume it, or continue it on another account." A signed-out home: "grok-work needs to sign in again", as for Claude. An inherited bypass (below) names the way on too: remove the setting, "or run this session in Bypass (turn on Allow bypass permissions in Settings › Permissions first)". |
| Inbox (§6.8) | The last thing Grok said carries the Grok mark and reads "Grok said:" to a screen reader; the running card is "Grok is working" and the Reply hint "Grok is working: ↵ queues your message, ⌘↵ sends it now"; the main window's card for a Grok session out in a window of its own (§6.20) or in its project's window (§6.21) carries the Grok mark and names Grok: "Allow Grok to use Write?" (whatever title Grok gave the tool call, as on the permission card), "Grok has a plan ready", "Grok asked a question"; the toolbar meter of a Grok account is its weekly credits ("wk 23%"). On the phone the deck card's mark beside Grok's words is the Grok tile, its meta line reads the mode the session runs (a stored Accept edits reads "Ask"), and a session waiting on a reply says "Grok is waiting for an answer". |

**Permission card.** The title asks "Allow Grok to use Write?", or "Allow Grok's subagent to use Write?" when one of the session's
subagents asked. The buttons are **Allow** ↵, **Allow for this session** only when Grok offers a session-scoped option
(`allow-edits-session`; its tooltip is Grok's own wording, "Yes, allow all edits during this session" — an option that would write a
lasting grant into the Grok home is never offered), and **Deny** esc. Grok's deny ends its whole turn and its answer has no room for a
note (TF 10.5), so a line under the buttons (11.5, text-3) says what Deny will do: "Deny ends Grok's turn. Type a note below first to tell
Grok what to do instead; it is sent as your next message." Once the composer holds text the line reads **"Ends this turn — your note is
sent next"** in `warning-text`, and Deny — the button or esc — sends that text as the next message: it waits in the queue until the
stopped turn has ended, and the composer empties. A note that is a command MuxCode refuses there ("/always-approve on") is refused as a
send of it is, with the same `warn` toast: nothing is answered, and the card and the text stay. In the Inbox the card's line is "Deny
ends Grok's turn.", and its reply box says "Denies the command, which ends Grok's turn — your note is sent next", placeholder "Tell Grok
what to do instead; sent as your next message" (a refused command is refused the same way there). Plan and question cards never appear
on a Grok session.

**Inherited mode.** Grok also obeys a `permissions.defaultMode` from `~/.claude/settings.json` or `settings.local.json` (or a trusted
project's `.claude/settings{,.local}.json`), whatever MuxCode sends (TF 10.12). When main reports one
(`LiveSessionState.inheritedPermissionMode`), the header shows a chip just right of the mode badge: 18 px, radius 6, `warning-soft` fill,
`warning`/30 border, a 10 px triangle-alert in `warning` and "Also follows ~/.claude: Accept edits" 10.5/600 `warning-text` (".claude"
for the project's), at most 220 px; icon-only on a narrow header. Its tooltip and accessible name say it whole: "Grok also follows
~/.claude's default mode: Accept edits. MuxCode can't turn it off over ACP: change permissions.defaultMode ("acceptEdits") in
~/.claude/settings.json or settings.local.json." The mode menu repeats that whole sentence under its list, in `warning-text` with the same glyph.
An inherited Bypass never shows: the session refuses to start instead.

**Phone (§6.17).** The same gates and the same words: the mode sheet greys the four modes with their reasons and its subtitle reads "What
Grok may do before it asks you."; the Thinking sheet has no Ultracode row and lists the levels the model advertises; the composer reads
"Ask Grok to change something…" and refuses the same commands with the same toast; the approval card's Deny carries the composer's text
and its last line is the same sentence as the Mac's (a note that is a refused command is refused on the card, "That note was not sent"
with the Mac's sentence, and the card and the note stay), and a subagent's card says "Asked by a subagent of this session."; the
inherited mode is a `warning` banner under the header (the warning as its title, "MuxCode can't turn it off over ACP: …" under it), and
the mode sheet repeats the whole sentence; there is no Agents button.

**Settings › Grok Build.** A section right after **Claude Code** (§6.25), drawn the same way. **Binary**: "Which grok runs Grok sessions, sign-in
and credit checks. MuxCode doesn't include one." with a segmented control **System | Custom** (no Bundled). With Custom, a **Custom path**
row ("Absolute path to a grok executable, outside any Grok home."): the same 300 px mono input as Claude's, placeholder
`/opt/homebrew/bin/grok`, saved on blur (↵ blurs), a relative path refused under it in `error` ("Enter an absolute path, e.g.
/opt/homebrew/bin/grok"). Then the two-line grid: **In use** — the mono path, its version in `text-2`, and "MUXCODE_GROK_BIN override" in
`warning` when the env names it; "None" when no grok was found, "—" when main resolved none at all — and **System** — the PATH's
grok-native and its version in `text-3`, or "Not found". Main's warning sits under them in a `warning` Banner titled "Check the grok
binary": the warn-and-run notice for a version other than the tested one ("MuxCode was tested with Grok 1.0.77; this grok is 1.0.70.
Sessions still run, but what it sends may differ."), or why there is none ("No grok-native was found on the login-shell PATH. Install it
with `npm i -g @xai-official/grok`."). Nothing here is settable from a phone.

### 6.23 Copilot sessions (MuxCode addition; ARCHITECTURE §2f, TF §12)

A session on a Copilot account is drawn by the same screens. The mark is a neutral tile of the Grok mark's size and radius with a small square and no letter, never a GitHub mark. The account pip is the same square in the corner badge. "Saved locally" stays Claude-only. There is no inherited-mode chip: that warning is Grok's reading of `~/.claude`.

| Where | On a Copilot session |
|---|---|
| Composer | Names Copilot. Images attach as on Claude. A refused command (`/login`, `/logout`, `/permissions`, `/allow-all`, `/yolo`, `/settings`, and any name that says approve, yolo, auth, login, logout, permission or allow-all) stays in the draft with "MuxCode doesn't run /… on Copilot sessions: …". `/effort ultracode` is "Not available on Copilot sessions". |
| Permission mode | Ask and Bypass only. Bypass still needs Settings › Permissions. The other four are disabled with "Copilot has no … mode". Ask ↔ Bypass restarts the process. |
| Model & effort | The session's own list when the account has one. With an empty catalog, "Use a specific model…" stays, because the id is a launch flag. Nothing chosen checks the home's default model. Effort includes Max when the model lists it, or when the catalog is empty. No Ultracode switch. |
| Permission card | "Allow Copilot to use …?". Allow once, reject once, and Allow for this session only for an option id that ends in `-session`. Deny does not end the turn, and the card does not say that it does. |
| Handoff | Summary or a clean start. The tick names GitHub. While the Mac has no `copilot`, the row and Continue say "Copilot sessions need the copilot CLI, which wasn't found on this Mac". |
| New session | A Copilot account is offered only while `AppInfo.copilotBinary` is present, including an empty path. |
| Accounts | "Connect a Copilot account…" opens the device-code dialog (GitHub, no paste field, no shell alias). The row for the default home reads "Default Copilot home". No usage mini and no credits reset. |
| Phone | The same gates. The catalogue stores `copilotSessions` from `app.getInfo().copilotBinary` and keeps it when that call fails. The deck card's mark is the Copilot tile. |

## 7. Motion & interaction
- Transitions are 120–160 ms ease-out, applied to hover fills, popovers (fade + 4 px rise) and modals (fade + scale 0.98 → 1). No bouncy motion.
- Streaming text appears without layout jumps. Tool rows show a small spinner while running.
- **The named loops** are `animate-shimmer` (`mux-shimmer`, an opacity pulse for placeholder and pending states) and **`mux-sheen`**
  (3.2 s linear infinite): a gradient twice the element's width swept by one image width, so it loops seamlessly. It is offered as two
  utilities, `sheen-fill` for a surface and `sheen-text` for a label (`background-clip: text`), and has exactly one caller: the Ultracode
  switch and the pill's "Ultracode" (§4, §6.1). Nothing else in the app sweeps. The Agents views add two (§6.1): **`mux-live-pulse`** (`mux-shimmer`
  at 1.4 s) on a working agent's pill dot and LIVE badge, and **`mux-ghost-breathe`** (2.4 s, opacity 0.72 ↔ 1) on a queued or starting
  agent's ghost monitor.
- **`prefers-reduced-motion`** turns transitions off entirely and clamps every animation to 1 ms. A 1 ms *infinite* loop would flicker
  rather than stop, so these are the exceptions: an unlayered media rule sets `animation-name: none` on `sheen-fill` / `sheen-text` and pins
  `background-position`, leaving a still primary→purple gradient that still reads (a `background-clip: text` label may never go blank),
  and sets `animation-name: none` on `mux-live-pulse` and `mux-ghost-breathe`, and on **`mux-return-pulse`**, the one-shot 1.6 s
  primary-40 % fill of a session row back from its own window (§6.20), which under the clamp would flash for 1 ms instead of not showing.
- **The Agents views' motion budget** (§6.1; one hook, three levels). **animate** — the Office renders on demand, at most **30 frames a
  second** and only while something moves (a clip that is not held, a spawn ring's breath, a camera glide, a clip cross-fade), never at
  the display's rate and never on an idle timer; overview ↔ close-up is a 480 ms ease-in-out glide; the Graph eases the zoom buttons, the
  zoom keys, a double-click zoom, the readout's reset, Fit and the pan to a focused card over 160 ms (drags, the wheel and pinches follow
  the hand). **still** (`prefers-reduced-motion`) — the camera
  cuts (the close-up is there in one frame, not after 480 ms), every clip is held at frame 0, the rings hold still, nothing eases, and the
  Office renders only for data: a changed agent, the once-a-second clock of a live or queued one, a resize — about 3 frames a second in a
  busy room. **hidden** (the window is not visible) — the frame ticker stops, and the desk screens are not repainted (their clocks do not
  advance) until the window shows again. At every level, a room of finished work renders nothing between updates: no agent shows a clock, every clip is held, and
  nothing moves. Measured on a 60 Hz display: 30.0 fps animating, 2.7–3.0 under reduced motion, 0 for a finished room.
- **Global shortcuts:**

  | Shortcut | Action |
  |---|---|
  | ⌘K | Palette |
  | ⌘⇧A | Account switcher |
  | ⌘⇧N | New session (in a session window: opened in a window of its own beside it, §6.20) |
  | ⌘N | New workspace |
  | ⌘F | Search sessions |
  | ⌘J | Toggle terminal |
  | ⌘⇧J | Toggle the browser panel (§6.14) |
  | ⌘⇧C | Toggle right panel |
  | ⌘O | Mission Control |
  | ⌘, | Settings |
  | ⌘+ / ⌘− | Increase / decrease text size — the whole UI, 90%–150% in 7 steps (held down, it keeps stepping; the ladder clamps) |
  | ⌘0 | Actual size (100%) |
  | ⌘⇧O | Open in new window: the session on screen (§6.20); in a session window, Move back to main window; on the main window's card for a session in its own window, nothing; in the Files editor, Go to Symbol |
  | ⌘-click | On a session row: open it in a new window (§6.20); on the row of a session already in its own window, its card, like a click |
  | ⌘1…7 | Chat / Files / Git / Tasks / Terminal / Agents / Browser (nothing on the main window's card for a session in its own window, §6.20) |
  | ↵ | Send (⇧↵ adds a newline); while a turn runs it queues the message |
  | ⌘↵ / ⌃↵ | While a turn runs: send the message now (into the running turn; background agents keep running; a slash command queues) |
  | ⌘S | Files tab editor: save the file |
  | ⌘W | Close the Files tab's open file (the window when no file is open); in a focused browser, its viewed tab (below); ⌘⇧W closes the window |
  | ↑ | In an empty composer: take queued messages back for editing; otherwise, on the first row: the previous message sent (⌃P too) |
  | ↓ | While browsing sent messages, on the last row: the next one, then the draft again (⌃N too) |
  | esc | Stop this turn when focused in a running session (queued messages return to the composer; background agents keep running) |
  | any character | On a session's Chat tab with the composer unfocused: type it into the composer (Type to focus, below) |

- **Focus ring:** 2 px with a 1 px offset — `primary` at 78% in dark (3.12:1 at its worst), `primary-text` at 90% in light (3.80:1 at its
  worst). 60% of `primary` measured under 3:1 on every dark surface, and in light `primary` at 85% measured 2.57:1 on `chrome-selected` (§2).

**Agents graph keys (§6.1; the Graph view, while focus is inside it — the lead, a card, a stack, the zoom bar, or the canvas once pressed).** Unmodified only, so
⌘+ / ⌘− / ⌘0 stay the text size above; Shift is allowed, because that is how + is typed. Never taken from a text field, or from a key
something else already handled.

| Key | In the Agents graph |
|---|---|
| ← → ↑ ↓ | Move between the lead, the cards and the stacks (↑ ↓ within a column, ← → to the nearest item in the next one) |
| Home / End | The first / the last item |
| ↵ / Space | Open the focused card's monitor; open or close a stack |
| + or = / − | Zoom in / out one step (× 1.15) about the centre; the level is announced |
| 0 | Fit (and auto-Fit is back on) |
| esc | With the monitor panel open: close it, and focus returns to the card that opened it |

**Browser keys (§6.14; the Browser tab and the dock).** Scoped to a browser that has the keyboard — its page, its address bar or one of its
buttons — and nowhere else; outside it every key keeps its app meaning.

| Shortcut | In a focused browser |
|---|---|
| ⌘L, F6 / ⇧F6 | The address bar (F6 in the address bar goes back to the page) |
| ⌘R / ⌘⇧R | Reload / reload without the cache (Stop is the button while a page loads) |
| ⌘T | New tab, with the address bar focused |
| ⌘W | Close the viewed tab — never the window; nothing with no tab |
| ⌘[ / ⌘] | Back / Forward in the page's history (not MuxCode's Back) |
| ⌘C / ⌘X / ⌘V | The page's selection to the Mac's clipboard / the Mac's clipboard into the page (⌥⇧⌘V too) |

- **The page keeps** every other key while it has the keyboard: letters, ↵, Tab, Esc, the arrows, F-keys, ⌘A, ⌘Z / ⇧⌘Z, ⌘B, and also ⌘K
  and ⌘F (a web app's own palette and find, as the code editor keeps ⌘F). Held keys repeat in the page; a held ⌘W, ⌘T or ⌘L acts once.
  IME, the emoji picker and dictation type into the page.
- **MuxCode keeps** ⌘1–⌘7, ⌘J, ⌘⇧J, ⌘⇧C, ⌘O, ⌘,, ⌘⇧A, ⌘N, ⌘⇧N, ⌘⇧O (§6.20), ⌘+ / ⌘− / ⌘0 (they zoom MuxCode, never the page), and the system's ⌘Q,
  ⌘H, ⌥⌘H, ⌘M, ⇧⌘W, ⌃⌘F, ⌘` and ⌃⌘Space.
- **The way out:** Tab and Esc belong to the page, so the keyboard leaves it with ⌘L or F6 (the page's hidden hint says so to a screen
  reader: "Keys go to the page. ⌘L goes to the address bar, F6 leaves the page."). Esc anywhere in the browser — the page, the address bar
  (where it puts the URL back), a tab or a button — stays in it: it never interrupts a turn, goes Back, or answers a waiting permission
  card. A dialog card owns ↵ and Esc while it has the focus.
- The Edit menu (Copy, Cut, Paste, Undo, Redo) acts on the page when it has the keyboard, and the File menu's Close Tab closes the viewed
  browser tab; a key and its menu item never both act.

**Type to focus (§4 Composer; a session's Chat tab only).** A key typed while the composer does not have the focus goes into the
composer: the key focuses it, and the character itself lands there — after the draft, with nothing selected or replaced — so IME input,
undo, and the "/" command menu and "@" file list work exactly as if the box had been clicked first. It happens only when **all** of these
hold:
- the key is **one printable character other than space** (letters, digits, punctuation, "/", "@", "?"; ⇧ is fine), not a named key
  (↵, Tab, arrows, Esc, F-keys), a dead key, a control or format character, or any other kind of space;
- no **⌘, ⌃ or ⌥** is held (those are shortcuts, or ⌥'s special characters);
- it is not part of an **IME composition**, not a **key held down** (an auto-repeat: a key still held from a shortcut or from a layer
  that just closed never starts typing), and nothing earlier has already handled the key (a view's own key, a shortcut);
- neither the key's target nor the focused element is a **text field** — an input, a textarea, a select, anything contenteditable or
  with the textbox / searchbox role, the terminal, the code editor, or anywhere in an **in-app browser** (its page, address bar or
  buttons: the browser dock sits on the Chat tab, beside the composer) — or **inside a widget that uses letters itself**: a listbox, tree,
  menu, menubar, grid, combobox or radio group (a question card's options);
- **no layer is open**: a dialog or alert dialog, a menu, an open list or select, a popover (a tooltip does not count; an inline list
  such as Mission Control's queue does not either), the command palette, the account switcher, sign-in, or New session / New project.
  The permission or question card waiting above the composer is part of the chat column, not a layer: typing still goes to the
  composer while it waits (feedback on a plan, "no, do X instead"), and its letters answer nothing. A page's dialog card inside the
  browser dock is not a layer either;
- the composer can send: not while the account is limited or disconnected or a switch is under way.
Nowhere else: not on the session's other tabs, not in Mission Control (its inbox keys are single letters, and its reply box is not a
chat column), not on Home. No existing binding on the Chat tab uses an unmodified character (ARCHITECTURE §6 lists them), so none is
taken over.

**Mission Control inbox keys (§6.8).** Single keys, on the Inbox only:
- **j** next, **k** previous; in the queue also **↓ / ↑** and **Home / End** (first / last). **↵ / →** on a row goes to its card (one
  pane: opens it), and ↵ sends a question's answer when one is already picked.
- **a** allow (a plan: approve with auto-accept edits) · **⇧A** the request's own suggestion, labelled as the session card labels it (a
  plan: approve and keep asking before edits) · **d** deny (a plan: keep planning, with the typed feedback if any). A request Claude Code
  asks to have confirmed deliberately has no **a** and no **⇧A**: its row's caps read **d**, ↵ on its row goes to Deny, and Allow is a
  click. One it asks about every time has no **⇧A**.
- **1–9** pick an option of the active question · **s** skip the question. For a limit, **1** continue on the best account and **2** resume
  at the reset; for a scheduled resume, **1** continue now and **2** cancel; for an error, **1** reconnects a disconnected account or
  continues on another account when the session's is limited (either replaces **r**).
- **r** reply (the note, the feedback, the Other field or the composer) · **c** the commit message · **x** dismiss an error · **o** open
  the session · **?** all keys.
- **Esc** keeps its R3 meaning (back); at one pane it first returns from the item to the queue, and in a reply field it returns to the
  queue without interrupting anything. **⌘[** does the same at one pane (back to the queue first), otherwise Back. **⌘↵** in the composer
  sends now, as in a session.
- Single keys never fire while typing or composing, or under a dialog, menu or popup. At one pane with the queue showing only moving,
  **↵**, **o** and **?** work: no decision from a row whose card you cannot see. Decision and pick keys ignore key-repeat, and a decision
  key is armed only 350 ms after its card appears, so a held key cannot approve three things. The queue is an inline listbox and does not
  count as an open layer for Esc.

**Agents view keys (§6.1).** Plain keys, and only inside the view; no ⌘[ / ⌘] (⌘[ is Back) and no ⌘↵ (send now):
- **Graph:** one Tab stop for the whole canvas, then the arrows over the lead, cards and stack rows — **↑ / ↓** within a column, **← / →**
  to the item nearest in height in the next column that has items (the lead first; each lane of a wrapped column is a column), **Home /
  End** to the first and last; **↵ / Space** open a card's monitor panel or unfold a stack. A focused card is panned into view.
- **Monitor panel:** the rail beside it is a listbox whose selection follows focus — **↑ / ↓ / Home / End** open the next agent; **← / →**
  step agents only on the panel's previous / next buttons.
- **Office:** **← → ↑ ↓ / Home / End** move between the desk tags, **↵ / Space** open the close-up; in the close-up **← / →** step to the
  previous / next desk, but only for keys from the stage itself, never from a dialog over it ("Stop agent?").
- **Esc** closes the panel or the close-up and nothing else: it is caught on the window before the session sees it, so it never interrupts
  a turn or goes Back, and it stands aside for an open dialog, alert dialog, menu or select (the scope picker), a key repeat and an IME
  composition. Focus returns to the card or tag that opened the monitor.

### 6.24 Codex sessions (MuxCode addition; ARCHITECTURE §2f, TF §13)

A session on a Codex account is drawn by the same screens as a Copilot one (§6.23), with a neutral tile of the same size and radius. What differs:

| Where | On a Codex session |
|---|---|
| Accounts | "Connect a Codex account…" opens the sign-in dialog on the browser flow: an "Open sign-in page" button, and "Use a code instead" as the secondary action. In code mode the dialog shows the page and the code, and under it `CODEX_DEVICE_CODE_HINT`. No paste field, no shell alias. The row shows the usage meters. |
| Model and effort | Changes apply on the next message: no restart note. Only the levels the model offers that MuxCode has are listed. |
| Permission mode | Ask and Bypass only. Bypass still needs Settings › Permissions, and switching restarts Codex. |
| Permission card | "Allow Codex to use …?". Allow once, reject once, and Allow for this session when Codex offers it. Never a lasting rule. |
| Handoff | Summary or a clean start. The tick names OpenAI. A Codex account ranks on its limit windows. |
| Busy | A resume another Codex client holds shows `CODEX_THREAD_BUSY`. |
| Phone | The same gates, through `codexSessions`. |

### 6.25 Settings › Claude Code (MuxCode addition; ARCHITECTURE §5.3 · §6)

**Binary**: "Which claude executable runs sessions, sign-in and usage checks." with a segmented control
**Bundled | System | Custom**; with Custom, a **Custom path** field (mono, saved on blur, absolute only). Under it a two-column block:
**In use** (the path in mono with its version; "None" in text-3 when nothing runs) and **System** (the install MuxCode found, or "Not
found"). A warning, if any, is a `warning` banner: "Check the Claude Code binary", or "Install Claude Code" when there is none to run, its
text saying where MuxCode looked, the setup page, and Custom as the other way. A build that carries no claude (a release build) drops
**Bundled** (the default then shows as **System**) and adds "This build of MuxCode doesn't include one." to the description.
