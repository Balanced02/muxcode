# MuxCode: Technical Reference

> **Project note (MuxCode):** The project owner chose **Electron + React + TypeScript** over the SwiftUI recommendation in section 9 and in summary item 10. The Electron app follows the section 9.2 guidance for option (a): build the child `env` fully, speak the stream-json protocol directly instead of the SDK's `query()`, never send `systemPrompt`, always pass `--permission-mode`, pin the binary, and never use the SDK session helpers or `sessionStore`. Any Swift snippets below are for reference only; port them to TS. See `docs/ARCHITECTURE.md`.

This is the implementation reference for a macOS app that manages several Claude subscription accounts for Claude Code and can continue a coding session on another account when one account hits its 5-hour or weekly limit.

- **Date:** 2026-09-16, with a re-verification pass against CLI 2.1.280 on 2026-09-22, an offline one against CLI 2.1.284 on 2026-09-29,
  the real-account checks on 2.1.284 on 2026-09-30, an offline pass against CLI 2.1.292 on 2026-10-07, and an offline pass against CLI 2.1.312 on 2026-10-28, and a short offline one against CLI 2.1.314 on 2026-10-30,
  and offline ones against CLI 2.1.316 on 2026-10-31, 2.1.319 on 2026-11-06 and 2.1.321 on 2026-11-10, with the real-account checks on
  2.1.321 the same day, and an offline one against CLI 2.1.322 on 2026-11-12 (see "Which CLI a fact was verified against" below).
- **Targets:**
  - claude CLI **2.1.322**: the pinned binary `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, sha256
    `a9d237949db816a0b7afd88a9a8e1df36b3a597a30f5a41d1c0539eb180a3450`, 323,702,464 bytes. The SDK's `manifest.json` agrees (`version`
    2.1.322, `platforms["darwin-arm64"].checksum` and `.size` identical, `buildDate` 2026-11-10T00:53:25Z, `commit`
    660928a5946898d0c8d3488f20dd9b0b2da4ec09, `manifestSignatureEnforcement` `"flag"`), `--version` prints `2.1.322 (Claude Code)` under a
    scratch `HOME` and `CLAUDE_CONFIG_DIR` (it wrote nothing and made no keychain call), `get_binary_version` answers 2.1.322 (buildTime
    2026-11-10T00:15:08Z: the binary's embedded build time, not the manifest's `buildDate`; the embedded commit is the manifest's [E][B]),
    and `codesign --verify --strict` passes (identifier `com.anthropic.claude-code`, team Q6L2SF6YDW, signed 2026-11-10). [E] The binary
    grew by 16,416 bytes over 2.1.321's, and the npm copy is byte-identical to `node_modules`. `@anthropic-ai/claude-agent-sdk` **0.3.322**
    ships that same binary; its `engines.node` (`>=18.14.0`) and peers are unchanged, and its type diff from 0.3.321 is one doc-comment line
    (§5.19). The changelog's whole 2.1.322 entry is "Added fast mode on Vertex in the global, us and eu regions, falling back to standard
    speed if Vertex refuses it" [D] (§5.6). In `package-lock.json` only the SDK and its eight platform packages moved.
  - **The step before it, 2.1.321** (the pin from 2026-11-10 to 2026-11-12): the binary `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, sha256
    `abc9feeeca8091d51b623291e044cf0528c2f6b74e0c1d6ef671d52c73f7cd3c`, 323,686,048 bytes. The SDK's `manifest.json` agrees (`version`
    2.1.321, `platforms["darwin-arm64"].checksum` and `.size` identical, `buildDate` 2026-11-09T17:01:59Z, `commit`
    76bc735070b3499364675700dea5f5a133152e2e), `--version` prints `2.1.321 (Claude Code)` under a scratch `HOME` and `CLAUDE_CONFIG_DIR` (it
    wrote nothing and made no keychain call), `get_binary_version` answers 2.1.321 (buildTime 2026-11-09T15:53:28Z), and
    `codesign --verify --strict` passes (identifier `com.anthropic.claude-code`, team Q6L2SF6YDW, signed 2026-11-09). [E] The binary grew by
    1.7 MB over 2.1.319's. `@anthropic-ai/claude-agent-sdk` **0.3.321** ships that same binary; its `engines.node` (`>=18.14.0`) and peers are
    unchanged, and its type diff from 0.3.319 is wording only (§5.19). The changelog has no 2.1.320 entry. In `package-lock.json` only the SDK
    and its eight platform packages moved.
  - **And before that, 2.1.319** (the pin from 2026-11-06 to 2026-11-10): the binary `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, sha256
    `1f53587e92dee8e089fa349188a4cda64fa34ace6e7b0ca2ee278ddaa3cc2ebd`, 321,995,200 bytes. The SDK's `manifest.json` agrees (`version`
    2.1.319, `platforms["darwin-arm64"].checksum` and `.size` identical, `buildDate` 2026-11-05T19:38:09Z, `commit`
    fbdd7e02e8530e4c2ade8cc67d30104e53d2c8f2), `--version` prints `2.1.319 (Claude Code)` under a scratch `HOME` and `CLAUDE_CONFIG_DIR`, and
    `codesign --verify --strict` passes (identifier `com.anthropic.claude-code`, team Q6L2SF6YDW, signed 2026-11-05). [E] The binary grew by
    11.9 MB over 2.1.316's. `@anthropic-ai/claude-agent-sdk` **0.3.319** ships that same binary (§5.19); its `engines.node` (`>=18.14.0`) and
    peers are unchanged. 2.1.317 and 2.1.318 were published with changelog entries and never pinned. In `package-lock.json` only the SDK and its
    eight platform packages moved.
  - **Earlier, 2.1.316** (the pin from 2026-10-31 to 2026-11-06): the binary
    sha256 `64c327e92b2c5e0f78c0a980c5a518121e1f0d140ca771ca5dd4488d1a2dcb3f`, 310,114,176 bytes. The SDK's `manifest.json` agrees (`version`
    2.1.316, `platforms["darwin-arm64"].checksum` and `.size` identical, `buildDate` 2026-10-30T23:47:48Z, `commit`
    cd7ceb459c6864567b16a11f60101b24421475c1), `--version` prints `2.1.316 (Claude Code)` under a scratch `HOME` and `CLAUDE_CONFIG_DIR`,
    and `codesign --verify --strict` passes. [E] `@anthropic-ai/claude-agent-sdk` **0.3.316** ships that same binary (§5.19). 2.1.315 was
    published with no changelog entry and was never pinned. In `package-lock.json` only the SDK and its eight platform packages moved.
  - **Before that, 2.1.314** (never merged as the pin): the binary `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, sha256
    `21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed`, 278,848,096 bytes. The SDK's `manifest.json` agrees (`version`
    2.1.314, `platforms["darwin-arm64"].checksum` and `.size` identical, `buildDate` 2026-10-29T23:00:10Z, `commit`
    5c99a5b6399766569a32979c715862fdb61c7efa, `manifestSignatureEnforcement` `"flag"`), `--version` prints `2.1.314 (Claude Code)` under a
    scratch `HOME` and `CLAUDE_CONFIG_DIR` (it wrote nothing into either), and `codesign --verify --strict` passes (identifier
    `com.anthropic.claude-code`, team Q6L2SF6YDW, signed 2026-10-29). [E] The binary grew by 2.9 MB over 2.1.312's. `get_binary_version`
    was not re-run. No 2.1.313 was published on npm.
  - `@anthropic-ai/claude-agent-sdk` 0.3.314: ships that same binary byte for byte. Its `package.json` changes only the eight optional
    platform packages' versions, `claudeCodeVersion` and the `core-*.mjs` chunk names in the file list; `engines.node` (`>=18.14.0`) and the
    peers (`@anthropic-ai/sdk >=0.93.0`, `@modelcontextprotocol/sdk ^1.29.0`, `zod ^4.0.0`) are unchanged (§5.19). In `package-lock.json`
    only the SDK and its eight platform packages moved. [S][E]
  - **The pin before 2.1.316:** claude CLI **2.1.312** (sha256 `6b5ec691195e551b02c41df9f7d723f4ea61eaa03c2df90acefe3736f1aeb620`, 275,988,512
    bytes, `buildDate` 2026-10-27T17:16:03Z, `commit` f375cd85d4f70920de17ce3a4ad646e18834e833, the same `codesign` result, signed
    2026-10-27) with `@anthropic-ai/claude-agent-sdk` **0.3.312**. It grew 41 MB over 2.1.292's (235 to 276 MB); `engines.node` went from
    `>=18.0.0` to `>=18.14.0` there. [E]
  - **The pin before that:** claude CLI **2.1.292** (sha256 `97a01e5bc74a199e67189435d0331ea3a24eac2e07db4b76d9148c5b0386138f`, 235,017,328
    bytes, `buildDate` 2026-10-06T05:43:35Z, `commit` 37832d0b7cad7b40bac7c82dff58629313913edf, `get_binary_version` buildTime
    2026-10-06T05:25:12Z, the same `codesign` result, timestamp 2026-10-06) with `@anthropic-ai/claude-agent-sdk` **0.3.292**. [E]
  - **Never pin 2.1.288 to 2.1.290.** 2.1.291's changelog fixes "a regression in 2.1.288 where the last messages of a session could be lost
    when quitting" [D]. MuxCode ends every process it stops (stdin closed, then SIGTERM; §5.4), so on those three a session could lose its
    last messages at every Stop, account switch or quit [I]. 2.1.291 and everything after it, 2.1.314 included, carry the fix.
  - **The pin before that one:** claude CLI **2.1.284** (sha256 `50a14c2f50f56668380fdda490167f1d3630d5cc18fb8aed3073c2c7ea7314fe`, 226,563,088
    bytes, `buildDate` 2026-09-28T02:36:51Z, `commit` 2b8ce618c24de26410e4bdfc4e1d592accd61f61, `get_binary_version` buildTime
    2026-09-28T02:26:10Z, the same `codesign` result) with `@anthropic-ai/claude-agent-sdk` **0.3.284**, the first release whose CLI knows
    Sonnet 5.5 (`claude-sonnet-5-5`, which the `sonnet` alias resolves to; §5.6). [E]
  - **Earlier still:** claude CLI **2.1.280** (sha256 `387a5c5dcdbb815085edf0baf79591f9d8894efe922bceaf3d75b1b08055229d`, 217,254,576
    bytes, `buildDate` 2026-09-21T20:55:27Z, `commit` 80abbfe7d7232280011ff01a21ae3338f4c6e372, `get_binary_version` buildTime
    2026-09-21T20:40:17Z) with `@anthropic-ai/claude-agent-sdk` **0.3.280**. [R]
  - **The pin most of this document was written against:** claude CLI **2.1.273** (native binary
    `~/.local/share/claude/versions/2.1.273`, sha256 `953e9880dbcb0b70f31c1f508de6a3fd389753d131688557fd992da9184693fb`, 212,228,880 bytes)
    with `@anthropic-ai/claude-agent-sdk` **0.3.273**.
- **Grok Build CLI:** §10 covers Grok Build CLI **1.0.77** (`@xai-official/grok`), verified 2026-10-21 on 1.0.62 and re-verified offline on 2026-11-06 on 1.0.77 (§10.14).
- **Which CLI a fact was verified against.** Unless a section says otherwise, a fact here was verified on **2.1.273** and carried forward.
  Re-verified against the pinned **2.1.280** on 2026-09-22, with real accounts: §1.3 and §1.5 (the keychain rule and the child-env recipe,
  end to end through `buildChildEnv()` on two profiles rather than at the argv level — the fake-`security` matrix of §8.4 item 1 was not
  repeated), §1.6 (`claude auth status`), §3.2–§3.5 (slug rule, resume, cross-profile fork, the continuation procedure), §4.3 (`get_usage`,
  one shape change), §5.6 (the control requests MuxCode sends, with the 2.1.280 changes marked inline) and §5.10 (ultracode, now [R] and
  with the effort coupling). **Not re-verified on 2.1.280:** §4.2's limited terminal `result` (`is_error:true, api_error_status:429`) — no
  account hit a limit during the run — the fake-`security` keychain argv matrix and the `auth login` surface (§8.4 items 1–2), and
  `can_use_tool.mcp_server`, which is read from the type declaration rather than from a live MCP tool call.
- **Re-verified against 2.1.284 (then the pin) on 2026-09-29, offline** [E][S]: reads of the binary and the SDK's type declarations, and lab
  probes that ran 2.1.280 and 2.1.284 side by side with a scratch `HOME` and `CLAUDE_CONFIG_DIR`, `USER` set, a fake `security` (and `open`,
  `osascript`) first on `PATH` — every keychain call hit the fake — no credentials (made-up ones only for local `auth status` runs, deleted
  afterwards) and no model call. **Real-account behaviour was not run in this pass.** `npm run test:live` covers part of it — the lineup a
  subscriber sees (each row's value and `resolvedModel` go to its diagnostics, and a `sonnet` row must resolve to `claude-sonnet-5-5`),
  `get_usage` on real profiles, and a real cross-account fork, all with haiku. A real Sonnet 5.5 turn and what a switch to another
  organisation does to its thinking (§3.4) run only with `MUXCODE_LIVE_SONNET=1` too, which records the outcome in the diagnostics rather
  than asserting one. No part of it reaches the limited path (§4.2). Section by section:

  | Section | On 2.1.284 |
  |---|---|
  | §1.1 state, §1.3 keychain rule | **Held**, the rule now at the argv level too: §8.4 item 1 ran on both binaries with identical results. Logout clears two more caches (§1.1) |
  | §1.4 plaintext fallback | Read side **held**. Write side **changed**: a locked keychain (exit 36) is transient — no plaintext write, no item deletion |
  | §1.5 credential precedence, env recipe | Recipe **held** (every new `CLAUDE_*` name 2.1.284 reads is dropped by it). **Changed**: `authMethod` is `api_key` under `ANTHROPIC_API_KEY` |
  | §1.6 `auth status`, §1.8 login surface, §1.9 logout | **Held** [E]. §8.4 item 2 ran against the local listener only; the revoke POST and a successful login were not exercised |
  | §1.7 refresh locks | **Held**, plus a new `.oauth_refresh.lock.owner` file beside the lock |
  | §3.1–§3.3, §3.9 storage, slug, resume | **Held** [E] |
  | §3.4–§3.5 cross-profile fork | Mechanics **held** [E], across versions both ways. **Changed**: no API-error tail appended; copies also rewrite `version`. **Changed, unverified for Sonnet 5.5** [S]: its catalog entry is `org_locked_thinking`, and a subscriber's turn records the credential's organisation (`credential_org`) when the transcript has none yet and again whenever it changes, so its thinking may not follow a switch to another organisation (§3.4) — the one [R] "not org-bound" result predates it |
  | §4.2 reactive signals | Schema, label map and prefix constants **held** [S]. **Corrected**: error frames carry snake_case `is_api_error_message`. Limited path not exercised |
  | §4.3 proactive signals | Signed-out `get_usage` shape **held** [E]; `rateLimitGraceActive` no longer latched and `-grace-status` no longer read [S] |
  | §5.1 binary | Pin updated (header); `testedWrapperVersions` re-read |
  | §5.3 frames | **Changed**: `system/init` adds `per_turn_effort_active`, `view_mode`. **Corrected** on both: `session_state_changed` needs an env opt-in. **Added** [E]: how hooks reach the wire (`system/informational`, Stop feedback, `terminal_reason`) on 2.1.280, 2.1.283 and 2.1.284 |
  | §5.4 streaming input, §5.5 permissions, §5.8 background work | **Held** [E][S]. **Corrected** on both: `stop_task` of an unknown non-agent id succeeds |
  | §5.6 wire protocol | **Changed**: `initialize.feedback_mode`, the `focus` command, `error_code` on control errors, the Sonnet 5.5 lineup, and an unknown command goes to the model only while a server kill switch is off [S]. **Corrected** on both: local-command output frames and unknown commands. **Added** [E]: a session reports the resolved id; `get_settings.errors` names a skipped settings file |
  | §5.9 permission modes | Texts **held** [E]; errors now carry `error_code` |
  | §5.10 ultracode | **Changed substantially**: the effort coupling, availability reporting, and no stdio rejection (never was one). **Added** [E] 2026-09-30: `set_model` keeps the level and the flag, and the model alone turns `applied.ultracode` on or off |
  | §5.11–§5.13, §5.16 | **Held** [S] (literal survey of the cited strings) |
  | §5.14 SDK MCP servers | **Held** [E], the 2,048-character cap included; the SDK (not the CLI) now sends manifests itself |
  | §5.15 SDK 0.3.280 diff | Startup-failure enum **held** [S]; the gate is stricter than it reads (§5.15). 0.3.284's own diff: **§5.18** |
  | §5.17 computer control | The CLI-dependent paragraph (the MCP image limits) **re-read** [S] and **held**; the rest is CLI-independent and was not re-run |
- **Real accounts on 2.1.284 (then the pin), 2026-09-30** [R]: `tests/live/realSetup.test.ts`, the real-account file of `npm run test:live`
  (run on its own under `MUXCODE_LIVE=1`, since the headful browser test then ran under that switch too), passed its 6 haiku cases on
  two accounts in two organisations, a personal Max account and a Team seat: the scan, both probes and `get_usage`, a new session, a
  full-history fork across the organisations, a summary handoff back and the cleanup. Its seventh, case f — the Sonnet 5.5 case that
  `MUXCODE_LIVE_SONNET=1` turns on — was skipped. Both accounts list the same **12 model rows**, `sonnet` resolving to
  **`claude-sonnet-5-5`**, and **no `[1m]` row** (§5.6 has the lineup). One Sonnet 5.5 turn ran apart from the suite, on the Team seat,
  through a throwaway spec on the same harness (`createServices`, the pinned binary, a scratch cwd, the same cleanup; removed after the
  run, never committed): model `claude-sonnet-5-5`, the prompt "Reply with the word ok"; the turn was not an error, its reply matched
  `ok`, and its `result` frame's `modelUsage` named `claude-sonnet-5-5` (its `system/init` model and the full `modelUsage` key list were
  not kept). Still not exercised: the limited path (§4.2); and case f — a Sonnet 5.5 turn, then its full-history fork onto the other
  organisation, recording what that switch does to Sonnet 5.5's thinking (summary item 5, §3.4) — has not run.
- **Moved past 2.1.321 to the pin 2.1.322 on 2026-11-12, offline** [E][B][S]: §8.4's 2.1.321 → 2.1.322 pass ran items 1 to 7 on both
  binaries side by side (both unpacked from their npm tarballs; item 8 read in the binary only) under a lab kit's rules — the 2.1.321
  pass's `env -i`, scratch dirs and fakes, and a sandbox with no network beyond the Mac itself and no name lookups — so every server feature
  flag sat at its built-in default but for one allowlist that four `get_usage` cases put on disk (§8.4). With a made-up claude.ai login it
  took the subscriber path, the limited path included, on answers a mock made up. It also compared the two binaries' embedded JavaScript as
  data, module by module with the minifier's renames taken out. **Changed** — only fast mode on Vertex, the release's one changelog line,
  which a MuxCode session meets only if a profile's own settings `env` sets `CLAUDE_CODE_USE_VERTEX` (§5.6): on the first party the two
  binaries answered alike in every case compared, and their code differs only in fast mode's own code, but for two naming accidents in
  code that never runs [B]. **Held** — the
  keychain argv matrix with the rows the last pass skipped (§1.3), `auth status` and the login surface (§1.6, §1.8), resume, fork and the
  writer/reader pairs (§3.2–§3.4), `initialize`, `system/init`, 41 answers of 14 other control requests and the whole Messages request
  (§5.6), MuxCode's own `initialize` with both in-process servers (§5.14), the start-up failures produced offline (§5.15), item 7 and the
  coupling table (§5.10), and the limit and usage code and answers (§4.2, §4.3). **Recorded** — the limited path as run offline (§4.2),
  how `get_usage` resolves (§4.3), Haiku 5.5's 1M window and fast mode in an SDK session (§5.6). **Corrected**, the same on both binaries —
  a seeded `get_usage` answer has no `limits` key, so MuxCode's early-reset rule never told one apart and now lifts only on a `limits`
  array (§4.3, §4.5); and, in place, §1.6, §1.8, §3.2, §3.3, §4.1, §4.2, §5.1, §5.4, §5.5, §5.6, §5.8, §5.10, §5.14 and §5.15;
  and §5.17's gate name, which differs between the two builds. **Not run:** anything on a real account (`npm run test:live`), a real
  Vertex endpoint, any other server flag off its default, a sign-in's end date and a successful login, the terminal's own texts and
  `npm run dist`; §8.4 has the full list.
- **Moved past 2.1.319 to the pin 2.1.321 on 2026-11-10, offline, then on real accounts** [E][B][S][R]: §8.4's 2.1.319 → 2.1.321 pass ran
  items 1, 4 (signed out), 6 and 7 on both binaries side by side (2.1.319 unpacked from its npm tarball), under the 2.1.319 pass's rules
  and with no outbound network at all, so every server feature flag sat at its built-in default. **Changed** — `fable` runs Fable 5.2, and
  a session on a stored Fable 5.1 id lists a row of its own (§5.6); so §5.10's coupling table on `fable` reads medium where
  `{effortLevel:null}` read high, its other 12 rows equal. `initialize` gains `other_hook_ask_outranks_host: true` (`@internal`; it
  matters only to a host that registers hooks, and MuxCode registers none). The context estimates count tool definitions lower (21,303 to
  15,332 tokens signed out). An AskUserQuestion answer that adds `afkTimeoutMs` is refused (the card's input never carried it, and MuxCode
  echoes that input; §5.5). A background command's summary over 1,000 characters is trimmed in the transcript, its time-limit suffix kept
  (§5.8). Mods Claude writes turn on without the question in `auto` and `bypassPermissions` and never load in `dontAsk` (read from the
  binary, §5.9). **Held** — the keychain argv matrix (§1.3), `system/init` (31 keys, 15 capabilities, `interrupt_send_now_v1` and
  `ask_user_question_unanswered_v1` among them), `get_settings`, `get_usage`, `list_models`, item 7's 18 `set_model` steps, the limit
  prefixes, a stopped background command's time-limit suffix, the proxy and kill-switch texts `startupFailure.ts` reads, and MuxCode's own
  `initialize` with both in-process servers (both `parked`, no `mcp_message`; §5.14). **Recorded** — 2.1.318's sign-in end
  (`loginExpiresAt`, `credential_expires_at`) and its "login reached its time limit" texts (§1.6), the same on both. **Corrected** — the
  MCP description cap is 4,096 characters (from 2.1.312 on), not 2,048 (§5.14), and `permissions.denyInsteadOfPrompting` reaches SDK hosts
  too (§5.19). **On real accounts** [R], the same day: `npm run test:live` passed 6 of `realSetup`'s 7 cases on two real profiles (case f,
  Sonnet 5.5, skipped); both list the same 14 model rows, a Fable 5.1 row among them, and `get_usage` answered on both (§5.6). **Not
  run:** items 2 and 3 (and item 5 as a lab step; its type diff is §5.19's), a successful login and the date of a live login, the
  terminal's time-limit text, the kill switch raised for real, case f and the limited path; §8.4 has the full list.
- **Moved past 2.1.316 to the pin 2.1.319 on 2026-11-06, offline** [E][S]: the same checks, §8.4's 2.1.316 → 2.1.319 pass. All held; the protocol gained `hook_on_failure_supported`, the capability `mcp_call_check_permissions_v1` and `ultrathink_typed_raises`; the start-up failure enum grew to 22.
- **Moved past 2.1.314 to the pin 2.1.316 on 2026-10-31, offline** [E][S]: the same checks, §8.4's 2.1.314 → 2.1.316 pass. 2.1.314, on 2026-10-30: A small release (no 2.1.313 on npm). Checked, signed out under `env -i` with a
  scratch `HOME` and `CLAUDE_CONFIG_DIR`: the binary against the manifest (the header), and `initialize` and `system/init` (keys,
  capabilities, model lineup), which are **identical** to 2.1.312's; the SDK's type diff (§5.19, §5.15). **Changed** — one start-up failure
  reason, `sandbox_required_unavailable` (20, §5.15). **Held** — everything else this section lists for 2.1.312. **Not run:** the lab suite of
  §8.4 on 2.1.314 (not part of this move), real-account behaviour, and the text of the new start-up failure, which is read from the type
  declaration only.
- **Moved to the pin 2.1.312 on 2026-10-28, offline** [E][S]. Checked so far, signed out under `env -i` with a scratch `HOME` and
  `CLAUDE_CONFIG_DIR` and a fake `security`: the binary against the manifest (the header), `initialize` and `system/init` (§5.3, §5.6), the
  model lineup (§5.6), ultracode's 13-row coupling and `set_model` (§5.10, identical to 2.1.292), and the SDK's type diff (§5.19, §5.15).
  What the lab re-verification of §8.4 found is recorded there, not here. **Not run:** real-account behaviour (`npm run test:live`; a
  subscriber's lineup), and the texts of the two new start-up failures, which are read from the type declaration only.
  In short: **Changed** — Haiku 5.5 on the `haiku` alias with all five effort levels (§5.6), `initialize.claude_code_version` and a second
  capability, `system/init` capabilities from nine to fourteen with `original_cwd` and `additional_directories`, and two start-up failure
  reasons (19, §5.15). **Held** — the ultracode coupling and everything §5.19 lists as unchanged.
- **Re-verified against the pinned 2.1.292 on 2026-10-07, offline** [E][S]: reads of the binary, the SDK's type declarations (§5.19) and
  its changelog [D], and lab probes that ran 2.1.284 and 2.1.292 side by side under `env -i` with a scratch `HOME`, `CLAUDE_CONFIG_DIR` and
  `TMPDIR`, `USER` set, a fake `security` (and `open`, `osascript`) first on `PATH` — every keychain call hit the fake, which exits 44 —
  no credentials, and for model turns only a dummy `ANTHROPIC_API_KEY` against a mock Messages API on 127.0.0.1. §8.4 items 1–7 ran
  (§8.4 says how). **Real-account behaviour was not run in this pass**: `npm run test:live` is for the owner — the lineup a subscriber
  sees (does it list Fable as `fable`, as 2.1.292 does signed out?), `get_usage` on real profiles and a real cross-account fork. No part
  of it reaches the limited path (§4.2). Section by section:

  | Section | On 2.1.292 |
  |---|---|
  | §1.1 state, §1.3 keychain rule | **Held** [E]: §8.4 item 1 identical on both binaries (the suffixes, the legacy item, `USER` unset and invalid). Logout clears the same caches [S] |
  | §1.4 plaintext fallback | Not re-run |
  | §1.5 credential precedence, env recipe | Recipe **held**: the new `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` is dropped by it like every `CLAUDE*` name, and so is `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, which since 2.1.290 also skips the start-up warm-up request [E] |
  | §1.6 `auth status`, §1.8 login surface | **Held** [E]. **Changed** [D]: a Console sign-in's stored key is `authMethod: api_key` (2.1.286); `/login` no longer reports success when the credentials could not be saved (2.1.288, 2.1.290). A provider or organisation refusal prints its message without `Login failed:` [S] |
  | §1.7 refresh locks | Not re-read. 2.1.285 fixes two sessions recovering a crashed process's lock at once [D] |
  | §3.1–§3.3, §3.9 storage, slug, resume | **Held** [E], the slug of a path with spaces and non-ASCII characters included |
  | §3.4–§3.5 cross-profile fork | **Held** [E], now with model turns from a mock API, across versions both ways (2.1.292 resumed a 2.1.284 transcript and the reverse) |
  | §4.2 reactive signals | Schema, label map and prefix constants **held** [S]. **Changed**: the links in limit texts are `https://`, and a credits-only rejection names its model; a failing model call sends at most 14 requests. Limited path not exercised |
  | §4.3 proactive signals | Signed-out `get_usage` shape **held** [E] |
  | §5.1 binary | Pin updated (header); `testedWrapperVersions` re-read |
  | §5.2 options | **Changed**: with no `--permission-mode` the CLI picks the starting mode itself; MuxCode always passes one |
  | §5.3 frames | **Changed** [E]: `system/init` capabilities (nine), `result.first_request_input_tokens` and `safety_stops`, a cut stream closed by `message_stop {abandoned_blocks}` and `ping` events during the fallback |
  | §5.4 streaming input, §5.5 permissions, §5.8 background work | **Changed**; those sections say how: priority `now` and closing stdin while a background shell runs (§5.4), `suppress_always_allow_rule` for connector tools an organisation gates (§5.5), the order of a task's last frames, `run_id`, `parent_task_id` and the background time limit (§5.8) |
  | §5.6 wire protocol | **Changed** [E]: `initialize.capabilities`, `sdk_mcp_manifests_parked`, the `get_task_output` request, the `plugin-authoring` built-in, and Fable listed as `fable` signed out |
  | §5.9 permission modes | Texts **held** [E]. **Added** [E][S]: plan mode restored on resume, and why an explicit `--permission-mode` wins |
  | §5.10 ultracode | **Held** [E]: §8.4 item 7's 18 steps identical on both binaries |
  | §5.11–§5.13 | Not re-read |
  | §5.14 SDK MCP servers | **Held** [E]: both servers connect from their manifests, now reported `parked`. **Corrected** on both: a second `initialize` or an identical `mcp_set_servers` re-handshakes nothing. **Added**: the negotiation is legacy-only for sdk servers; stdio servers get `server/discover` |
  | §5.15, §5.18 SDK diffs | Startup-failure enum: **17** values (`provider_not_allowed`). 0.3.292's own diff: **§5.19** (0.3.312's, with the enum at 19, and 0.3.314's, with the enum at 20, at its end) |
  | §5.16 transcripts | **Changed** [D]: WebFetch takes an `offset` and says how much was unread (2.1.290) |
  | §5.17 computer control | Not re-run (CLI-independent but for the MCP image limits, unchanged in §5.14) |
- **Inputs:** six investigations (auth isolation, session portability, limit detection, SDK protocol, prior art, reuse of an earlier menu-bar app). An adversarial verifier re-checked each one. Where a verifier refuted or narrowed a claim, this document uses the corrected version and marks it **Corrected**.
- **Safety record of the research:**
  - No secrets were read or printed.
  - Nothing in `~/.claude`, `~/.claude-work`, `~/.claude.json` or the keychain was modified. The only exceptions were scratch-derived `projects/<slug>` dirs, which were created and then removed.
  - Experiments ran against throwaway config dirs, a fake `security` binary on PATH, a local mock API, or a dummy API key.
  - Real model calls: 11 small haiku calls, total under $0.25.

## How to read this

| Tag | Meaning |
|---|---|
| **[R]** | Verified against real accounts and/or with real model calls |
| **[E]** | Verified empirically with the real CLI, but with a fake `security` shim, mock API, dummy key, or throwaway dir |
| **[S]** | Read from the CLI's embedded JS, `sdk.d.ts`/`sdk.mjs`, or app bundles (Conductor, Claude.app, a menu-bar usage app) |
| **[B]** | Read in the CLI binary's embedded JS, as data and never run: [S] for the binary alone, the tag the lab passes use (§5.14's browser notes also use it for the SDK's source) |
| **[D]** | Official docs (code.claude.com) or cited web sources |
| **[I]** | Inference. Not verified. |
| **LB** | Load-bearing: the app design depends on this |

Everything tagged [S] and most [E] items describe **undocumented internals of the pinned CLI** (2.1.273, or 2.1.280 / 2.1.284 / 2.1.292 where a
section says so).
A CLI update can change them. Section 8.4 lists the re-verification recipe.

---

## Summary: the facts the design rests on

1. **An account is a config-dir identity string.** Run the default profile with `CLAUDE_CONFIG_DIR` **unset**. Run every other profile with the *exact* absolute path string, byte for byte. The keychain item name hashes that raw string: no `~` expansion, no trailing-slash trimming, no realpath. [R][E] LB
2. **Keychain service** = `Claude Code-credentials`, plus `-<first 8 hex of sha256(NFC(dir))>` when `CLAUDE_CONFIG_DIR` is non-empty. `CLAUDE_SECURESTORAGE_CONFIG_DIR` overrides this whenever it is defined. The keychain account attribute is `$USER`, so the child environment must carry `USER` and `HOME`. [E] LB
3. **Build every child environment explicitly.** Drop all inherited `CLAUDE*`/`ANTHROPIC_*` variables. Several of them silently override the account or break limit handling (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_RETRY_WATCHDOG`, `CLAUDE_CODE_PROJECT_DIR_NAME`, and others). [E][S] LB
4. **Adding an account needs no TTY.** Run `CLAUDE_CONFIG_DIR=<new dir> claude auth login --claudeai`. The automatic URL can be intercepted through `BROWSER`, the manual URL is on stdout, and completion shows as exit 0 plus `Login successful.`. [E] LB
5. **Cross-account continuation works [R] in both directions** (Max to Team and Team to Max). The recommended procedure: stop the old process, then from the original cwd run the target profile with `--resume <absolute transcript path> --fork-session --session-id <uuid>`. [R][E] LB
   **Unverified for Sonnet 5.5** (2.1.284) [S], **and for Fable 5.2 and Haiku 5.5** (2.1.321) [B]: their catalog entries carry
   `org_locked_thinking` (on 2.1.321 those three and Mythos 5.2 do, Haiku 5.5 since it arrived in 2.1.312; Opus 5.5 and Fable 5.1 do not),
   and the CLI records the credential's organisation (`credential_org`) on the first subscriber turn and again whenever it changes. When it
   changes on a transcript with thinking, it warns "Claude can't use thinking from another organization" — but only while the server gate
   `tengu_lexical_glade` is on (off by default), so a missing warning proves nothing. The thinking of such a session may therefore not
   survive a switch to another organisation's account; the turn still runs (§3.4).
6. **Prompt cache is a per-org prefix cache with a 1h TTL.** The first turn on a new account re-writes the conversation part of the cache, not necessarily the whole prompt. **Corrected.** [R] LB
7. **Limit detection:** on the stream, only `rate_limit_event` carries structured limit data in the SDK's types (2.1.321 and 2.1.322 also put an internal `api_error_params.rate_limit_info` on the error frame, §4.2). The terminal `result` is `{subtype:"success", is_error:true, api_error_status:429}`. Transcripts carry `quotaLimits`. Never decide from text alone. [R][S] LB
8. **Per-account usage costs no model call.** Spawn that account's CLI in stream-json mode, send `initialize`, then `get_usage {skip_behaviors:true}`. `cachedUsageUtilization` in `.claude.json` is refreshed **only** by `get_usage` and `/usage`, never by normal turns. **Corrected.** [R][S] LB
9. **The Agent SDK is a thin wrapper around an NDJSON control protocol, and its defaults are traps:**
   - The system prompt is empty.
   - `env` replaces the environment instead of merging.
   - `--permission-mode default` is always passed.
   - Session helpers read a process-global `CLAUDE_CONFIG_DIR`.

   [R][S] LB
10. **Architecture:** a native SwiftUI app that speaks stream-json directly to a pinned CLI binary, with a WKWebView transcript renderer (section 9).

---

## 1. Accounts and auth

### 1.1 What state makes up an account

Claude Code derives every piece of per-account state from one string: the value of `CLAUDE_CONFIG_DIR`, or its absence. [S][E] LB

Internal names used below:
- `we()` = `(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")).normalize("NFC")`, memoized.
- `RS()` = the credential-store dir. It is `CLAUDE_SECURESTORAGE_CONFIG_DIR` if that variable is defined (an empty value means `~/.claude`), otherwise `we()`.

| State | Default profile (`CLAUDE_CONFIG_DIR` unset) | Custom profile (`CLAUDE_CONFIG_DIR=D`) | Tag |
|---|---|---|---|
| Config dir | `~/.claude` | `D` (raw string, NFC) | [S][E] |
| Global config | `~/.claude.json` | `D/.claude.json` | [S][E] |
| Legacy global config (wins if present) | `~/.claude/.config.json` | `D/.config.json` | [S] |
| OAuth credential blob | keychain `Claude Code-credentials` | keychain `Claude Code-credentials-<sha8(D)>` | [E] |
| Console API key (`--console` logins only) | keychain `Claude Code` | keychain `Claude Code-<sha8(D)>` | [E] |
| Plaintext credential fallback | `~/.claude/.credentials.json` | `D/.credentials.json` | [E] |
| Transcripts | `~/.claude/projects/` | `D/projects/` | [S][R] |
| Live-session registry | `~/.claude/sessions/<pid>.json` | `D/sessions/<pid>.json` | [S] |
| Refresh locks | `~/.claude/.oauth_refresh.lock` + legacy `~/.claude.lock` (+ `.oauth_refresh.lock.owner`, 2.1.284, §1.7) | `D/.oauth_refresh.lock` + legacy `<realpath(D)>.lock` (e.g. `~/.claude-work.lock`) (+ `D/.oauth_refresh.lock.owner`) | [S] |
| Secure-storage write lock | `~/.claude/.storage-write` | `D/.storage-write` | [S] |
| Other per-profile files | `settings.json`, `CLAUDE.md`, `plugins/`, `policy-limits.json` (+`.stamp.json`), `remote-settings.json`, `history.jsonl`, `file-history/`, `tasks/`, `plans/`, `session-env/`, `shell-snapshots/`, `backups/`, `debug/` | same, under `D` | [E][S] |

The file name is really `.claude${OAUTH_FILE_SUFFIX}.json`. The suffix is `""` in prod, `-custom-oauth` when `CLAUDE_CODE_CUSTOM_OAUTH_URL` is set, and `-local-oauth` for local builds. Never set `CLAUDE_CODE_CUSTOM_OAUTH_URL`. [S]

**Credential blob** stored in keychain `Claude Code-credentials[-h8]`. [S]
- `claudeAiOauth`: `{accessToken, refreshToken, expiresAt (epoch ms), refreshTokenExpiresAt, scopes[], subscriptionType, rateLimitTier, clientId}`
- Other top-level keys: `mcpOAuth`, `mcpOAuthClientConfig`, `mcpXaaIdp`, `mcpXaaIdpConfig`, `pluginSecrets`, `designOauth`, `coworkRemoteDevice`, `trustedDeviceToken`, `organizationUuid`, `enterpriseGateway`, `gatewayTrust`, `slackTag`.
- So MCP-server OAuth and plugin secrets are also per account.
- After an `invalid_grant` refresh failure, the CLI writes `accessToken:""`, `refreshToken:""`, `expiresAt:0`. Treat empty tokens as logged out.

**`oauthAccount` in the global config.** These are the 20 keys present on both profiles. [E]
`accountUuid, emailAddress, organizationUuid, hasExtraUsageEnabled, billingType, accountCreatedAt, subscriptionCreatedAt, ccOnboardingFlags, claudeCodeTrialEndsAt, claudeCodeTrialDurationDays, seatTier, displayName, fullName, profileFetchedAt, organizationRole, workspaceRole, organizationName, organizationType, organizationRateLimitTier, userRateLimitTier`
- Login writes the first 13 keys (`wmt()`).
- The role and org fields come from a separate ROLES_URL fetch.
- A token refresh also re-fetches `/api/oauth/profile` and updates these fields. So a refresh writes both the credential store and `.claude.json`. [S]

**Account caches cleared on logout** (`Sq()`). [S]
`oauthAccount, additionalModelOptionsCache, additionalModelOptionsAnsweredAt, additionalModelCostsCache, modelAccessCache, orgModelDefaultCache, cachedArtifactRoster, lastSeenOrgDefaultUpdatedAt, clientDataCache, clientDataCacheSlots, autoCompactWindowsCache, cachedUsageUtilization, githubWebConnectionStatusCache, startupPrefetchedAt`
- `artifactRosterDenied` is cleared too (2.1.280 already did; this list missed it), and **2.1.284** adds `metricsStatusCache` and
  `metricsStatusCacheByPrincipal`. [S]

**A worked example** (two profiles, placeholder values, non-secret fields only). [E]

| | Default profile | Second profile |
|---|---|---|
| Launch | `CLAUDE_CONFIG_DIR` unset | `CLAUDE_CONFIG_DIR=/Users/alex/.claude-work` |
| Shell alias | none | `alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'` in an rc file |
| Global config | `~/.claude.json` | `~/.claude-work/.claude.json` |
| Keychain item (acct `alex`) | `Claude Code-credentials` | `Claude Code-credentials-c381b4cb` |
| emailAddress | alex@example.com | alex@acme.example |
| organizationName | `alex@example.com's Organization` | `Acme Ltd` |
| organizationType / tier | `claude_max` / `default_claude_max_20x` | `claude_team` / org `default_team`, user `default_claude_max_5x`, seat `team_tier_1` |
| organizationRole | admin | user |
| Extra usage | disabled (`cachedExtraUsageDisabledReason: org_level_disabled`) | disabled (`org_level_disabled`) |
| settings.json | per profile: model, hooks, `permissions.allow`, … | per profile: `theme`, `tui`, … |
| CLAUDE.md and other instruction files | present | absent |
| User MCP servers (`.claude.json`) | per profile | per profile |
| policy-limits.json | none | present (org policy keys) |
| `.credentials.json` | absent | absent |
| `projects/` sessions | several hundred | a few dozen |

The two columns are the two kinds the app has to handle: a personal subscription on the default profile, and an
organisation seat in a config dir of its own. Every per-profile row can differ between them, which is what the
pre-switch diff in 8.1 is for.

An attribute-only dump of the keychain shows one `Claude Code-credentials` item for the default profile plus one
`Claude Code-credentials-<sha8>` per config dir that has been logged into (here `-c381b4cb`). Items belonging to other
Claude tools sit next to them — Claude.app's `Claude Safe Storage`, and any menu-bar usage utility's own OAuth items — so
match the service name exactly instead of scanning for a `Claude Code-credentials*` prefix. Two absences are worth
checking for: there is no `Claude Code` API-key item, and the default profile has no `-dbec7fc2` item, the hash of the
explicit `$HOME/.claude` spelling, because that spelling is a different identity (1.3). [E]

### 1.2 The app's account model

```text
Account {
  id: UUID                      // app-local
  alias: String                 // editable
  configDir: String?            // nil => default profile (CLAUDE_CONFIG_DIR unset). Otherwise the exact absolute path
                                //   string, stored and passed byte for byte. Never "", never "~", no trailing "/",
                                //   no symlinked components, never renamed after login.
  identity: { accountUuid, organizationUuid, email, organizationName, organizationType,
              organizationRateLimitTier, userRateLimitTier, seatTier }   // cached from .claude.json
  origin: .defaultProfile | .shellAlias(name) | .discoveredDir | .createdByApp
  appOwned: Bool                // only app-created dirs may be logged out or deleted by the app
}
```

- Use `accountUuid + organizationUuid` as the stable identity. Two dirs can hold the same account. That works, but warn about it.
- New dirs: create them as `/Users/<user>/.claude-<slug>`, with the slug picked once at creation, mode 0700. This matches the docs' `claude-work` convention and makes a matching shell alias trivial. Renaming the alias later never moves the dir. [I]

### 1.3 Keychain rule (exact)

Source (`chunk-4hvxqv7y.js`) [S], confirmed with a fake `security` binary on PATH that logs its argv. [E] LB

**Re-verified on 2.1.280** [R]: both real profiles (the default `configDir: null` and a `CLAUDE_CONFIG_DIR` shell-alias profile) were driven through `buildChildEnv()` and each returned its own account identity and usage, so the per-config-dir keychain naming still holds. That is an end-to-end re-verification, not the argv-level one: the fake-`security` matrix (§8.4 item 1) was not repeated.

**Re-verified on 2.1.284 at the argv level** [E] (2026-09-29): the fake-`security` matrix of §8.4 item 1 ran against 2.1.280 and 2.1.284
with identical results. `CLAUDE_CONFIG_DIR=D` asks for `Claude Code-credentials-<sha8(D)>` and the legacy `Claude Code-<sha8(D)>`; `D/`
hashes differently; `CLAUDE_SECURESTORAGE_CONFIG_DIR=""` gives no suffix, and SECURESTORAGE `D` beside a config dir `E` gives `D`'s hash;
the variable unset gives the bare `Claude Code-credentials` under the scratch HOME; an explicit `$HOME/.claude` is a different identity; an
NFD path is hashed as NFC; `USER` unset gives the account `unknown`, `USER=""` or `bad!user` gives `claude-code-user`. In the 2.1.284 binary
the three functions below are byte-equivalent to 2.1.280's (renamed `wN`/`rE`/`NA`), every call still runs a bare `security` found on
PATH, the CLI does not use `Bun.secrets`, and the constants hold: 2 s read timeout, the 4032-character `security -i` limit before the argv
fallback, exit 44 = not found, the 30 s cache, a 1 s retry after a failure, and the 10 s startup prefetch of both items. [E][S]

**Re-verified on 2.1.292 at the argv level** [E] (2026-10-07): the same matrix, `auth status` against a fake `security` that logs its argv and
exits 44, run on 2.1.284 and 2.1.292 side by side with identical results: `CLAUDE_CONFIG_DIR=D` asks for `Claude Code-credentials-<sha8(D)>`
and the legacy `Claude Code-<sha8(D)>`, `D/` hashes differently, `CLAUDE_SECURESTORAGE_CONFIG_DIR=""` and the variable unset give no
suffix, `USER` unset gives the account `unknown` and `bad!user` gives `claude-code-user`; two `security` calls per run, each
`find-generic-password -a <acct> -w -s <svc>`, all to the fake.

```js
var ZQ = "-credentials";
function RS(){ let n=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR; if(n!==void 0) return (n||join(homedir(),".claude")).normalize("NFC"); return we() }
function xP(n=""){ let e=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
  t = e!==void 0 ? !e : !process.env.CLAUDE_CONFIG_DIR,
  r = e!==void 0 ? e.normalize("NFC") : we(),
  c = t ? "" : `-${sha256(r).hex.substring(0,8)}`;
  return `Claude Code${OAUTH_FILE_SUFFIX}${n}${c}` }        // OAuth blob: xP(ZQ); legacy API key: xP()
function XE(){ let n; try{ n=process.env.USER||os.userInfo().username }catch{ n="claude-code-user" }
  if(!/^[a-zA-Z0-9._-]+$/.test(n)) return "claude-code-user"; return n }
```

Swift port:

```swift
import CryptoKit
func claudeCredentialsService(env: [String: String], home: String) -> String {
    let sec = env["CLAUDE_SECURESTORAGE_CONFIG_DIR"], cfg = env["CLAUDE_CONFIG_DIR"]
    let noSuffix = sec != nil ? sec!.isEmpty : (cfg ?? "").isEmpty
    guard !noSuffix else { return "Claude Code-credentials" }
    let basis = (sec ?? cfg ?? home + "/.claude").precomposedStringWithCanonicalMapping   // NFC
    let hex = SHA256.hash(data: Data(basis.utf8)).map { String(format: "%02x", $0) }.joined()
    return "Claude Code-credentials-" + hex.prefix(8)
}
// Bun's os.userInfo().username echoes $USER. USER unset => "unknown"; USER "" or invalid => "claude-code-user".
func claudeKeychainAccount(env: [String: String]) -> String {
    guard let u = env["USER"] else { return "unknown" }
    return u.range(of: "^[a-zA-Z0-9._-]+$", options: .regularExpression) != nil ? u : "claude-code-user"
}
```

**Hash examples**:

| `CLAUDE_CONFIG_DIR` string | Service suffix | Result |
|---|---|---|
| unset (or `""`) | none | `Claude Code-credentials` [E] |
| `/Users/alex/.claude-work` | `-c381b4cb` | matches the existing item [E] |
| `/Users/alex/.claude-work/` | `-6dad957d` | different identity, looks logged out [E] |
| `~/.claude-work` (literal) | `-250d1b22` | different identity. The CLI also creates a literal `./~/` dir in the cwd [E] |
| `/Users/alex/.claude` | `-dbec7fc2` | does not exist, so the **default account looks logged out** [E] |
| a symlink to a dir, or `/tmp/...` vs `/private/tmp/...` | different | no realpath is applied [E] |
| NFD-decomposed path | NFC hash | normalized [E] |

**Account attribute.** **Corrected.**
- The effective account is `$USER` when it matches `^[a-zA-Z0-9._-]+$`.
- It is the literal `unknown` when `USER` is unset.
- It is `claude-code-user` when `USER` is empty or invalid.
- The real items use acct `alex`. A child spawned without `USER` will not find them. [E] LB
- `HOME` matters too: `os.homedir()` follows `$HOME`. [E]

**How the CLI touches the keychain.** [S][E]
- It runs **`security` resolved through PATH**, not a hardcoded `/usr/bin/security`. A PATH shim caught every call. The harness controls PATH, so make sure `/usr/bin` comes before anything else that provides `security`.
- **Read:** `security find-generic-password -a <acct> -w -s <svc>`, 2 s timeout. Exit 44 means not found.
- **Startup prefetch:** reads both the `-credentials` item and the legacy `Claude Code<sfx>` item, 10 s timeout.
- **Caching:** successful reads are cached per process for 30 s. Failed reads are retried after 1 s.
- **Write:** `security -i` with stdin `add-generic-password -U -a "<acct>" -s "<svc>" -X "<hex(JSON)>"\n`. If the command line exceeds 4032 chars, it falls back to argv, which puts the hex-encoded secret in the process arguments.
  - Items are updated in place: on a real install `cdat` is months older than `mdat`. [E]
- **Delete:** `security delete-generic-password -a <acct> -s <svc>`. This happens on logout, and when a plaintext fallback write succeeds after a failed keychain write.
- The binary also references `Claude Code-device-keys` and `Claude Code-doctor-probe`. The doctor probe item is created and then deleted by `claude doctor`. [S]

**App-side existence check.** It reads no secret and triggers no prompt: `/usr/bin/security find-generic-password -a "$USER" -s "<service>"`. Exit 0 prints attributes; exit 44 means the item is missing. **Never pass `-w` or `-g`.** [E]

### 1.4 Plaintext fallback (macOS)

Storage is `keychain` with a fallback to `<RS()>/.credentials.json`. [S][E] LB

- **Read.** The keychain is tried first. The plaintext file is read when the keychain item is missing **or when the keychain read errors**. Fake exit codes 36, 51 and 1 all still fell through to the plaintext file. **Corrected.**
- **Write.** The keychain is tried first.
  - If the keychain write succeeds and there was no keychain item before, the plaintext file is deleted.
  - If the keychain write fails non-transiently, the CLI writes plaintext (mode 0600, stderr `Warning: Storing credentials in plaintext.`) and **deletes the keychain item** if one existed.
  - A timeout (2 s) counts as transient: no fallback.
- If both exist, the keychain wins and a stale plaintext file is left behind.
- A fake plaintext blob with a made-up token gave `loggedIn:true`, `authMethod:"claude.ai"` and `subscriptionType` taken from the blob. [E]
- **2.1.284: the read side held** [E] (a made-up blob, fake `security` exits 44, 36, 51 and 1: `loggedIn:true`, claude.ai, max on both
  versions). **The write side changed** [S]: when the keychain is locked (exit 36) and the item is known to exist, the update is now
  *transient* (`{success:false, transient:true, keychainLocked:true}`, telemetry `keychain_locked_skip_fallback`) — no plaintext write and
  no deletion of the item, where 2.1.280 treated every non-timeout failure as final, wrote plaintext and deleted the item. A strict read
  before a write that fails transiently now skips the write (`read_failed_skip_write`). So a locked login keychain no longer moves an
  account's secret to disk.
- **App rule:** if `<dir>/.credentials.json` exists, show "credentials stored in plaintext" and offer re-login once the keychain is healthy.

### 1.5 Which credential wins, and the child environment recipe

**Re-verified on 2.1.280** [R] end to end, in the same run as §1.3: the recipe below still isolates two real profiles from each other.

**Bearer token precedence** (`wc()`). [S][E]
1. `--bare` or `CLAUDE_CODE_SIMPLE`: only `apiKeyHelper` is allowed. With stored credentials this gave `loggedIn:false`. [E]
2. `ANTHROPIC_AUTH_TOKEN`
3. `CLAUDE_CODE_OAUTH_TOKEN`
4. `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR` or the CCR token file
5. `apiKeyHelper`
6. An Anthropic profile in `~/.config/anthropic` (an implicit profile is skipped when a claude.ai login exists)
7. Stored claude.ai OAuth from keychain or plaintext. This needs the `user:inference` scope and a non-empty `accessToken`.

**API-key precedence** (`qh()`):
1. `ANTHROPIC_API_KEY`. Used in non-interactive mode, or when approved in `customApiKeyResponses.approved`.
2. `CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR`
3. `apiKeyHelper`
4. Keychain `Claude Code[-h8]`, or `primaryApiKey`

**Subscription billing is disabled** (`tc()` false) in any of these cases. **Corrected (expanded).** [S]
- `ANTHROPIC_AUTH_TOKEN` is set.
- The API key source is `ANTHROPIC_API_KEY` or `apiKeyHelper`.
- An `apiKeyHelper` setting merely exists.
- `CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR` is set.
- An Anthropic profile is active.
- The provider is not firstParty.
- Bare mode is on.

Two empirical checks [E]:
- `ANTHROPIC_API_KEY=FAKE` on a dir with stored creds gives `apiKeySource:"ANTHROPIC_API_KEY"` and `subscriptionType:null`. On 2.1.280
  `authMethod` still read `claude.ai`; **2.1.284 reports `authMethod:"api_key"`** [E] (2026-09-29, lab). MuxCode's scan already reads
  `api_key` as "Subscription overridden" (`scanner.ts`).
- `CLAUDE_CODE_OAUTH_TOKEN` beats stored creds (`--text`: `Auth token: CLAUDE_CODE_OAUTH_TOKEN`). On 2.1.280 and 2.1.284 it and
  `ANTHROPIC_AUTH_TOKEN` both report `oauth_token`, and `CLAUDE_CODE_SIMPLE=1` gives `loggedIn:false` [E].

The docs list Bedrock, Vertex and Foundry provider switches ahead of all of these. [D]

**Child environment recipe.** Use it for every `claude` process the app spawns: sessions, probes, login, status. LB

```text
START  from a captured login-shell env (a GUI app launched by launchd has a minimal PATH; capture once, e.g. /bin/zsh -lic, with delimiters) [I]
DROP   every key matching ^CLAUDE  and ^ANTHROPIC_          (covers all of the below and future variants)
         auth overrides:  ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL, CLAUDE_CODE_OAUTH_TOKEN,
                          CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR, CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR,
                          CLAUDE_CODE_OAUTH_REFRESH_TOKEN, CLAUDE_CODE_OAUTH_SCOPES, CLAUDE_CODE_OAUTH_CLIENT_ID,
                          CLAUDE_CODE_CUSTOM_OAUTH_URL, CLAUDE_SECURESTORAGE_CONFIG_DIR, CLAUDE_CODE_SIMPLE,
                          CLAUDE_CODE_SUBSCRIPTION_TYPE, CLAUDE_CODE_RATE_LIMIT_TIER, CLAUDE_CODE_ACCOUNT_UUID,
                          CLAUDE_CODE_USER_EMAIL, CLAUDE_CODE_ORGANIZATION_UUID,
                          CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH, CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH
         parent-session leakage: CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION,
                          CLAUDE_CODE_MESSAGING_SOCKET, CLAUDE_CODE_MESSAGING_TOKEN, CLAUDE_PID, CLAUDE_EFFORT,
                          CLAUDE_CODE_SESSION_KIND, CLAUDE_BG_BACKEND, CLAUDE_BG_AUTH_SNAPSHOT_PATH
         behaviour breakers: CLAUDE_CODE_RETRY_WATCHDOG (turns limit 429s into up-to-6h sleeps),
                          CLAUDE_CODE_PROJECT_DIR_NAME (renames the transcript slug dir),
                          CLAUDE_CODE_REMOTE_MEMORY_DIR, CLAUDE_CODE_OAUTH_401_WAIT_MS, CLAUDE_CONFIG_DIR (re-set below)
DROP   also: AI_AGENT, NODE_OPTIONS, DEBUG
DROP   for `auth login` only (OSC-8 hyperlink triggers): TERM_PROGRAM, LC_TERMINAL, WT_SESSION, TERMINAL_EMULATOR, FORCE_HYPERLINK
KEEP   HOME, USER, LOGNAME, SHELL, TMPDIR, LANG/LC_*, SSH_AUTH_SOCK, PATH (ensure /usr/bin precedes any other `security`)
SET    CLAUDE_CONFIG_DIR=<exact string>     only for non-default accounts; never "" (unset it instead)
SET    CLAUDE_CODE_ENTRYPOINT=sdk-ts        mirrors the SDK; avoids desktop-host special cases [I]
SET    (optional) CLAUDE_AGENT_SDK_CLIENT_APP=claude-harness/<ver>   appears in User-Agent as client-app/… [S]
SET    CLAUDE_CODE_STARTUP_FAILURE_RESULTS=1   a stream-json start that fails writes a result naming why before exiting (§5.15) [E]
ADD    per-account user-configured extras (whitelisted) last
```

Also scan each profile's `settings.json`. An `apiKeyHelper` key, or an `env` block setting `ANTHROPIC_*`, overrides the subscription from inside the profile. [S][I]

**On 2.1.284 the recipe holds** [S]: every environment name the CLI newly reads carries the `CLAUDE` prefix and so falls to the DROP rule
(among them `CLAUDE_CODE_SDK_READS_SESSION_STATE`, `CLAUDE_AGENT_SDK_DISABLE_MCP_MANIFESTS`, `CLAUDE_CODE_CLIENT_DATA_URL`,
`CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT`); the only new unprefixed reads are Windows-only ones and `AWS_USE_FIPS_ENDPOINT`.

`CLAUDE_CONFIG_DIR=""` does not mean "default". It selects the default account's credentials and `$HOME/.claude.json`, but `projects/`, `backups/` and settings resolve **relative to the cwd**. [E] **Corrected.**

`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (v2.1.251+) removes `CLAUDE_CONFIG_DIR` from the environment of Bash, hook and MCP subprocesses. A nested `claude` launched from such a session then falls back to the default profile. [D]

### 1.6 `claude auth status`

**Re-verified on 2.1.280** [R]: the scan reads both real profiles' status unchanged. **Re-verified on 2.1.284** [E] (2026-09-29, lab dirs):
the fresh-dir JSON, exit 1 and empty stderr, the `--text` line, the side-effect files and the trailing slash kept in `configDirectory` are
identical on both binaries, and a made-up token still gives `loggedIn:true`. **Re-verified on 2.1.292** [E] (2026-10-07, a scratch
`HOME` and `CLAUDE_CONFIG_DIR`, a fake `security` exiting 44): the fresh-dir JSON below, exit 1 and empty stderr, the `--text` line and the
side-effect files (`.claude.json`, `.claude.json.lock`, `backups/`) are unchanged. **Changed in 2.1.286** [D]: a Console sign-in's stored API
key now reports `authMethod: "api_key"`, where it said `claude.ai`. MuxCode's own sign-ins use `--claudeai`; a discovered profile signed in
with `--console` now reads `api_key` here (not exercised). **Re-verified on 2.1.319 and 2.1.321** [E] (2026-11-10, §8.4 item 1's lab, the
same rules): exit 1, empty stderr, the side-effect files and the JSON are identical on both binaries, and the fresh-dir JSON now ends with
`"loginExpiresAt": null` (2.1.318+; the sample below). **Re-verified on 2.1.321 and 2.1.322** [E] (2026-11-12, §8.4 item 1's lab, 10
fresh dirs per binary beside the 68 matrix runs): the fresh-dir JSON, exit 1, empty stderr, the `--text` line and the side-effect files
are identical on both, and a second run rewrites nothing; three things below are corrected on both (the network, the `--text` line of an
unusable login, the lock folder). The sign-in's end and a login whose refresh chain ended are below the list.
A revoked token still reads `loggedIn:true` here, since nothing is sent to the server; only a turn finds out (`error:"authentication_failed"`,
§4.2, whose 2.1.292 texts tell "OAuth token revoked" from "OAuth session expired and could not be refreshed" [S]).
**Which text, on 2.1.292** [S][E] (2026-10-08, read in the binary, then run with `-p` stream-json in a scratch `HOME` and
`CLAUDE_CONFIG_DIR`, a fake `security` exiting 44, a dummy `ANTHROPIC_API_KEY` (none for the no-credential case) and a 127.0.0.1 mock
Messages API answering 401; every case is `error:"authentication_failed"` with the text as the synthetic `assistant` frame's one text block
and as the `is_error` result's `result`): a 403 "OAuth token has been revoked" or a 401 "OAuth access token has been revoked" gives "Failed
to authenticate: OAuth token revoked. Please log in again or contact your administrator." in a session that is not interactive (the
terminal: "OAuth token revoked · Please run /login"); a refresh token that is no longer valid (`OAuthRefreshDeadError`) gives "Failed to
authenticate: OAuth session expired and could not be refreshed" ("Login expired · Please run /login"; read only on 2.1.292, run on 2.1.319
and 2.1.321 below); any other
first-party 401/403 gives "Failed to authenticate. API Error: <status> <the API's message>" (the mock's "Invalid bearer token": "Failed to
authenticate. API Error: 401 Invalid bearer token"; the terminal: "Please run /login · API Error: …"). "Not logged in · Please run /login"
(in some hosts "Authentication required · Sign in again to continue") comes only when no usable credential was sent: the API's error names
`x-api-key`, a claude.ai credential header was invalid, or there is no credential at all — then the CLI says it without calling the API,
the result's `api_error_status` is null and the JSONL record has no `apiErrorStatus` or `requestId`. An `ANTHROPIC_API_KEY` or
`apiKeyHelper` source gets "Invalid API key · Fix external API key" for the `x-api-key` error instead. The others carry the API's status as
`api_error_status` (401 in every run). Before the fix the binary's changelog names ("a revoked claude.ai login showing a generic `API
Error: 401`"), a revoked login was not told apart at all. MuxCode reads only the reason from these texts, never whether a sign-in failed
(ARCHITECTURE §5.6 `signInLost`).

- **Output format.** Stdout is JSON by default; `--text` gives human-readable output. Exit code is 0 when logged in, 1 when not. It takes about 0.15 s. [E]
- **Locality.** It is a **local presence check only**: its answer needs no server. A made-up token gives `loggedIn:true`, and so does merely having `ANTHROPIC_API_KEY` in the environment. [E][S] LB
  **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: it said it "never contacts the server", but the process is not network-silent:
  every run asked the system resolver for a name (34 of 34 matrix runs per binary; refused by the lab's sandbox, whose log does not name
  the host), also with `DISABLE_TELEMETRY=1`, and not with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, a `CLAUDE*` name `buildChildEnv`
  drops. So a scan that runs it on every profile makes that attempt each time [I].
- **Fresh dir output** (stderr empty, exit 1; `loginExpiresAt` since 2.1.318, re-checked on 2.1.319, 2.1.321 and 2.1.322). [E]
  ```json
  {"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty", "analyticsDisabled": false,
   "projectsDirectory": "<dir>/projects", "configDirectory": "<dir>", "loginExpiresAt": null}
  ```
  `--text` prints `Not logged in. Run claude auth login to authenticate.` **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: with a
  stored login that holds no usable token (a blanked or ended one, below) it prints `Login: Expired — log in again` first, then that
  line.
- **Logged-in output** adds `email`, `orgId`, `orgName` and `subscriptionType`, plus `apiKeySource` and `forcedLoginMethod` when relevant. [S]
  - `subscriptionType` comes from the **credential blob**.
  - `email`, `orgId` and `orgName` come from **`.claude.json` `oauthAccount`**. The two sources can disagree.
- **`authMethod` values:** `none | claude.ai | api_key_helper | oauth_token | api_key | third_party`. `oauth_token` covers `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, FD/CCR and profile sources. [S]
- **`configDirectory`** is printed raw, with any trailing slash kept. `projectsDirectory` is path-joined, and can be `null` when settings env sets a different `CLAUDE_CONFIG_DIR`. [E][S]
- **Side effects.**
  - In a dir without `.claude.json`, it creates `.claude.json` (0600), a leftover `.claude.json.lock/` dir, and `backups/.claude.json.backup.<ms>`.
    **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: the lock folder is left by most runs, not by every run, on both alike (8 of 10
    fresh dirs on 2.1.321 and 6 of 10 on 2.1.322; it was missing only in some of the slower runs). A fresh one holds back a session's
    config writes: a session started seconds after such a run saved only `userID` into `.claude.json` and left the folder; with the
    folder 60 s old, or none, it also saved `pluginUsage` and no folder remained. Which other writes it holds back, and when the CLI takes
    such a lock over, were not measured.
  - A second run did not rewrite `.claude.json`.
  - **Only run it on dirs that already exist as profiles.** [E]

**The sign-in's end, 2.1.318+** [D][S][B][E]. `auth status` always carries `loginExpiresAt` (an ISO 8601 instant, or null), and every `result`
the process numbers carries `credential_expires_at` (absent, never null, when no date is known; 2.1.318's changelog [D], the SDK 0.3.319+
type [S]). For a stored claude.ai login it is the end of the login's **refresh chain** as stored at sign-in, which renewing the access token
does not move: the server's date when it sent one, otherwise a **30-day estimate**, and the real end can be **up to 3 days earlier**. The
server is not asked, so a login revoked early still shows its date, and a past date means the login has probably ended, not that it has (the
SDK's `credential_expires_at` text [S]). `credential_expires_at` is absent for every other credential: an API key, a token from the
environment, another provider [S]; it was absent from every lab result [E]. `auth status` writes the same date as `loginExpiresAt`, and
null when there is none [B], as on a fresh dir [E]. The CLI works it out from the stored login itself, so a host reads a date, never a token.
`claude -p` **text** output adds a one-line stderr warning from **10 days** before the date [D]; the changelog names no such warning for
stream-json. Not measured on a live login: every lab run was signed out, on a dummy key or on a made-up login (none had a date), and the
2026-11-10 `npm run test:live` on 2.1.321, whose scan runs `auth status` on every real profile it finds, keeps no date in its
diagnostics, so a live login's date is still unrecorded (§8.4). **Read again on 2.1.321 and 2.1.322** [B][E] (2026-11-12): the date is the
stored record's `refreshTokenExpiresAt` (epoch ms), given only for a first-party stored login in use whose access and refresh tokens are
both non-empty, whose `refreshTokenExpiresAt` lies between 2025-01-01 and ten years ahead, and whose `expiresAt` is at most 3 days past it
[B]; so a blanked login shows none even when its record still carries one (`loginExpiresAt: null` for a made-up record with
`refreshTokenExpiresAt` set and empty-string tokens [E]). No lab run printed a date. MuxCode stores it as the account's `signInEndsAt`
(ARCHITECTURE §5.6).

**A login whose refresh chain ended, 2.1.318+** [B][E] (2026-11-10, identical on 2.1.319 and 2.1.321, and again on 2.1.321 and 2.1.322 on
2026-11-12, the desktop host's text included; a made-up plaintext
`<config>/.credentials.json` holding the state, the fake `security` exiting 44, deleted after each run). When the chain ends the CLI
**blanks the stored login** — `{…, refreshToken: "", accessToken: "", expiresAt: 0, loginEnded: "time_limit"}` [B] — so the state is
local and every later start sees it. A turn on it is refused before any request: an `assistant` frame with `error:"authentication_failed"`,
then an `is_error` result with the same text, `api_error_status: null`, no `request_id` and no `credential_expires_at`; the process exits
1 when stdin closes [E]. The text (an `OAuthRefreshDeadError` with `reachedTimeLimit`) depends on the host:
- not interactive, entrypoint `sdk-ts` (MuxCode's): "Failed to authenticate: this login reached its time limit and cannot be renewed. Run
  \`claude auth login\` to sign in again, or use \`claude setup-token\` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs" [E];
- not interactive, entrypoint `claude-desktop`, `claude-desktop-3p` or `local-agent`: "Failed to authenticate: this login reached its time
  limit · Sign in again to continue" [E];
- the terminal: "Login reached its time limit · Please run /login" [B] (it needs a pty; not run).

The same blanked login without `loginEnded` gives "Failed to authenticate: OAuth session expired and could not be refreshed" [E]. `auth
status` on either reads `loggedIn: false`, `authMethod: "none"`, `loginExpiresAt: null`, exit 1, and `initialize.account` is
`{tokenSource: "none", apiProvider: "firstParty"}` [E]. Neither part of the SDK host's advice reaches a MuxCode session: a terminal's `claude auth login` signs in whichever profile
its shell names, and `buildChildEnv` drops `CLAUDE_CODE_OAUTH_TOKEN` (§1.5). `signInLossFromText` reads the three texts as `expired`; its
`\blogin reached its time limit\b` does not match a background command's "… was stopped after reaching its background time limit" [E].

### 1.7 Token refresh and concurrency

All of this is [S].
- **When a refresh triggers.** When `Date.now() + 300000 >= expiresAt`, or on a 401 (a forced refresh).
- **Locks, all under `RS()`, so they follow `CLAUDE_SECURESTORAGE_CONFIG_DIR`:**
  - `<RS()>/.oauth_refresh.lock` (proper-lockfile, stale 60 s, update 5 s).
  - The legacy `${realpath(RS())}.lock`. For the default profile that is `~/.claude.lock`, **outside** the config dir.
  - Retry policy: 5 retries with 1–2 s jitter, then `lock_busy` or `lock_timeout`.
- **Inside the lock:**
  1. Re-read storage strictly. A read failure means `lock_error`.
  2. If another process already refreshed, adopt its token.
  3. POST `https://platform.claude.com/v1/oauth/token` with `grant_type=refresh_token`, the stored scopes, a 30 s timeout, and `refresh_token_expires_in`.
  4. Save with a compare-and-swap: write only if the stored `refreshToken` still equals the posted one, or is `""`. Otherwise `adopted_sibling`. Up to 3 attempts.
- **On `invalid_grant`** (HTTP 400/401): mark the refresh token dead and blank the stored `claudeAiOauth`. Account-on-hold responses are tracked separately and are not blanked.
- **Secure-storage mutations** also take `<RS()>/.storage-write` (stale 15 s, 10 retries).
- **2.1.284** [S] keeps the lock options (stale 60 s, update 5 s, the legacy lock, `OAuthRefreshLockContendedError`,
  `.design_oauth_refresh.lock`) and adds **`<RS()>/.oauth_refresh.lock.owner`**: a JSON file `{pid, procStart, pidDomain, pidSpace,
  lockBirthtimeMs, legacyLockBirthtimeMs?}` written when the refresh lock is taken, so a lock whose owner died can be broken (flag
  `tengu_quiet_marten`). It holds no secret. MuxCode's removal of an app-created profile deletes the whole directory, so the file goes with it
  (§1.9).
- **Many CLI processes on one profile** is a designed-for case. What breaks it is anything **outside** the CLI that refreshes or copies tokens. LB
- **Separate `auth login` per dir.** It is likely, but **uncertain [I]**, that this gives each dir an independent grant with its own rotating refresh token. Each login does a fresh PKCE authorization-code exchange, but nothing in the binary shows the server's reuse-detection policy. To settle it: log one real account into two lab dirs, force a refresh in dir A, and confirm dir B still refreshes.
- **Copying a credential blob between dirs is unsafe.** When one copy refreshes, the other copy's refresh token dies. [I, strongly supported]

### 1.8 Adding an account from the GUI (step by step)

Everything here is [E] unless marked; success is [S]. LB **Re-verified on 2.1.284** [E] (2026-09-29, §8.4 item 2, against the local
listener only, both binaries): the three stdout lines and the manual URL, `BROWSER` receiving the automatic URL with the
`http://localhost:<port>/callback` redirect, `/callback` without a code (400, `Login failed: No authorization code received`, exit 1), a
wrong state (400, exit 1), 404 on other paths, a paste without `#` (`Invalid code. …`, still running after stdin EOF; SIGTERM → 143), the
OSC-8 wrap under `TERM_PROGRAM=iTerm.app` on a pipe, and the opener order `settings.browser` → `$BROWSER` → `open` on PATH. A successful
login was not exercised. **Re-verified on 2.1.292** [E] (2026-10-07, §8.4 item 2, the local listener only, outbound HTTPS pointed at a dead
local proxy, no code pasted): the automatic URL (`claude.com/cai/oauth/authorize` with `state`, redirect `http://localhost:<port>/callback`),
the three stdout lines, no OSC-8 on a plain pipe, and a wrong-state `GET /callback` (HTTP 400; stderr `Login failed: Invalid state
parameter`; exit 1) match both binaries and `LoginRunner`'s patterns. Two storage fixes landed meanwhile [D]: since 2.1.288 `/login` no
longer reports "Login successful" when the credentials could not be saved to secure storage, and since 2.1.290 the macOS `/login` no longer
does when the keychain refused the new login and kept an old one. `auth login` keeps `Login successful.` after the save [S]. A refusal by
a managed `allowedProviders` or organisation pin prints its own message on stderr without the `Login failed:` prefix, then exits 1 [S];
MuxCode then reports "Sign-in exited with code 1" with that last stderr line (ARCHITECTURE §5.6). **Re-verified on 2.1.321 and 2.1.322**
[E] (2026-11-12, §8.4 item 2, the local listener only, every outbound connection refused by the lab's sandbox; not run since 2.1.316): 23
scenarios on both binaries, 20 of them twice, identical, and `LoginRunner`'s patterns read all 46 outputs as they should. What the pass
found beside its scope, the same on both, is marked "2.1.321 and 2.1.322" below.

1. **Create the dir.** `mkdir -m 0700 /Users/<user>/.claude-<slug>`. Store the string verbatim.
2. **Prepare the browser hook.** `BROWSER` is run as **one executable path, with no shell and no arguments**. A value with arguments fails silently: no browser opens, no error, and the URL is still printed. A per-attempt helper script (0700) could look like this:
   ```sh
   #!/bin/sh
   printf '%s\n' "$1" > '/path/to/app-support/login/<attempt-id>.url'   # path baked in at generation time
   ```
   The app then opens the URL itself: default browser, a chosen browser profile, or a "Copy link" button. This matters because the browser may already be signed in to claude.ai as a *different* account. A host `browser` setting (`zl()?.browser`) overrides `$BROWSER`, but a fresh dir has no settings. [S]
3. **Spawn** with stdin, stdout and stderr all as pipes. No TTY is needed; the process does not use Ink.
   ```text
   cwd: app support dir
   env: childEnv(account) + CLAUDE_CONFIG_DIR=<dir> + BROWSER=<helper>   (OSC-8 triggers removed)
   argv: claude auth login --claudeai [--email <hint>] [--sso]
   ```
   `--email` appends `login_hint`. `--sso` adds `login_method=sso`. `--console` uses `https://platform.claude.com/oauth/authorize` and creates an API key instead.
4. **What the CLI does.**
   - It starts a listener on `127.0.0.1:<random>` at `/callback`. Other paths return 404.
   - It runs `BROWSER <automatic URL>`. The automatic URL's `redirect_uri` is `http://localhost:<port>/callback`.
   - It prints this to stdout (the final line has no trailing newline; secrets redacted):
     ```text
     Opening browser to sign in…
     If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference+user%3Asessions%3Aclaude_code+user%3Amcp_servers+user%3Afile_upload+user%3Aplugins&code_challenge=<REDACTED>&code_challenge_method=S256&state=<REDACTED>
     Paste code here if prompted > 
     ```
     The automatic URL and the manual URL share the same `state` and `code_challenge`.
5. **Parse stdout.** First strip OSC-8 sequences: `s/\x1b\]8;;[^\x07]*\x07//g`. **Corrected.** The URL is wrapped as `ESC]8;;URL BEL URL ESC]8;; BEL` even when stdout is piped if the inherited env has `TERM_PROGRAM` set to iTerm.app, iTerm2, ghostty, kitty, alacritty or Hyper, or `LC_TERMINAL` is one of those, or `TERM` contains `kitty`, or `WT_SESSION` is set, or `TERMINAL_EMULATOR=JetBrains-JediTerm`, or `FORCE_HYPERLINK` is truthy, or tmux ≥ 3.4. Then match `If the browser didn't open, visit: (\S+)`.
   **2.1.321 and 2.1.322** [E]: `TERM_PROGRAM=iTerm.app`, `FORCE_HYPERLINK=1` and `TERM=xterm-kitty` wrap it on a pipe, `TERM=xterm-256color` does not. `TERM` is not among the triggers MuxCode drops for a login, so the strip is what handles it.
6. **Manual-paste fallback.** Write `<code>#<state>\n` to stdin.
   - The part after `#` is **not checked**; the CLI uses its own state. **Corrected.**
   - A line without `#` prints stderr `Invalid code. Please make sure the full code was copied.` and the CLI keeps waiting (2.1.321 and 2.1.322 [E]: so does a line whose code or state is empty, `#state` or `code#`, and an empty line).
   - A bad code prints stderr `Login failed: Request failed with status code 400` and exits 1. **2.1.321 and 2.1.322** [B] (not run: it
     needs the token endpoint, so this step's [E] text stands as measured on 2.1.273): a pasted code the endpoint refuses with 400 or 401
     and `invalid_grant` reads `Login failed: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier
     sign-in attempt. Sign in again to get a new code.`; the HTTP client's text remains for other failed exchanges and for a code that
     came through the callback.
   - Stdin EOF does **not** end the process.
7. **Detect completion.**

   | Outcome | Signal |
   |---|---|
   | Success | stdout `Login successful.\n`, exit 0 [S] |
   | Wrong state on callback | HTTP 400 `Invalid state parameter`; stderr `Login failed: Invalid state parameter`; exit 1 |
   | **Any** `GET /callback` without `code` | HTTP 400 `Authorization code not found`; stderr `Login failed: No authorization code received`; exit 1. **Never probe the port.** **Corrected**. **2.1.321 and 2.1.322** [E]: the code is checked before the state, so this holds whatever the state says; a redirect carrying `error=` and no code (the user refusing in the browser) ends the same way, where a gate that was off in the lab answers it 200 `Sign-in was canceled or failed. You can close this window.` [B]. `/callback/`, `/Callback` and `/oauth/callback` are 404 with an empty body |
   | Exchange fails after an automatic callback (2.1.321 and 2.1.322 [E][B]) | the browser is still redirected (302) to `https://platform.claude.com/oauth/code/success?app=claude-code`, while stderr says `Login failed: …` and the process exits 1 (in the lab the exchange failed on a refused name lookup). The browser's page is no evidence of a login; only `Login successful.` and exit 0 are |
   | Managed-policy org mismatch after token storage | policy message on stderr, exit 1 [S] |
   | No built-in timeout | enforce ~10 min in the app, then SIGTERM, which exits 143 |

   A failed exchange leaves any existing stored credentials untouched; the wipe only happens after a successful exchange. [S] On 2.1.321
   and 2.1.322 no failure path that ran wrote a `.credentials.json` or a keychain item, and `auth login` on a fresh dir left `.claude.json`
   (the fresh-dir keys plus `userID`), `backups/.claude.json.backup.<ms>` and, with telemetry unable to leave, a
   `telemetry/1p_failed_events.<uuid>.<uuid>.json` [E].
8. **What a successful login does.** [S]
   1. Wipes this dir's `claudeAiOauth`, `organizationUuid`, `trustedDeviceToken`, `enterpriseGateway` and `designOauth`. The old claudeAiOauth token is **not** revoked, but an old `designOauth` token **is**.
   2. Fetches the profile and writes `oauthAccount`.
   3. Calls ROLES_URL.
   4. Writes the keychain item via `security -i`.
   - **Logging into a dir that already holds a different account silently replaces it**, recorded as `account_switch`.
9. **Post-login checks.**
   - `claude auth status` should exit 0 with `loggedIn:true` and show `email`, `orgName`, `subscriptionType`.
   - Optionally run an `initialize` probe (section 5.6), which returns `account {email, organization, subscriptionType, apiProvider}`.
   - Read `oauthAccount.accountUuid` and `organizationUuid`.
   - Warn if the email differs from the hint, or if the same `accountUuid+organizationUuid` already belongs to another alias.
10. **Optional seeding.** Copy, don't symlink, `settings.json`, `CLAUDE.md`, `skills/`, `commands/` and `agents/` from a chosen profile. Never copy `.claude.json`, `.credentials.json`, `sessions/` or `projects/`.

A non-interactive import path exists: `CLAUDE_CODE_OAUTH_REFRESH_TOKEN=<rt> CLAUDE_CODE_OAUTH_SCOPES="…" claude auth login`. It exchanges and rotates the supplied token and prints `Login successful.`. Without the scopes variable it exits 1 with `CLAUDE_CODE_OAUTH_SCOPES is required when using CLAUDE_CODE_OAUTH_REFRESH_TOKEN.` [E][S]. **Do not use it**; it spends a refresh token some other holder may own.

### 1.9 Re-login, removal, orphans

- **Re-login** (after `invalid_grant` blanks the tokens, or a 401): run the 1.8 flow in the **same** dir with `--email <known email>`, then confirm `accountUuid` did not change.
- **Remove an app-created account:**
  1. Confirm with the user.
  2. Run `CLAUDE_CONFIG_DIR=<dir> claude auth logout`. [S][E] This:
     - POSTs `https://platform.claude.com/v1/oauth/token/revoke` for the claudeAiOauth and designOauth refresh tokens;
     - deletes **both** `Claude Code-credentials-<h>` and `Claude Code-<h>`;
     - removes `.credentials.json`;
     - clears `oauthAccount` and the caches.
  3. Delete the dir and any `<realpath(dir)>.lock` sibling.
  - **2.1.284** [E] (lab dir, fake `security`): both items deleted through `delete-generic-password`, `.credentials.json` removed,
    `Successfully logged out from your Anthropic account.`, exit 0 — as on 2.1.280. The revoke POST was not exercised (no token). The
    directory now may also hold `.oauth_refresh.lock.owner` (§1.7), which step 3 removes with it.
- **Imported profiles** (the default profile, `~/.claude-work`): offer "Forget in app" only. Logout revokes the grant for the terminal alias too.
- **Orphans:** deleting a dir without logging out leaves `Claude Code-credentials-<h8>` in the keychain and a live server-side grant. [D]

### 1.10 Alternatives considered and rejected

| Approach | Why not | Tag |
|---|---|---|
| Swap tokens in the single default slot (CCSwitcher, claude-swap, ccswitch, …) | Stale backups after refresh-token rotation. Running sessions pick up the swap after their 30 s cache expires. App holds tokens. | [D][S] |
| `claude setup-token` + `CLAUDE_CODE_OAUTH_TOKEN` | Ink TUI (output needs a PTY [I]). 1-year token, scope `user:inference` only, no refresh, no identity metadata (`auth status` never prints email for `oauth_token`), usage fetch skipped (needs `user:profile`), no claude.ai connectors. Deleted from background spare-host envs on macOS. | [E][S][D] |
| Copying keychain blobs between dirs | Refresh-token rotation kills the other copy. | [I] |
| `CLAUDE_SECURESTORAGE_CONFIG_DIR` (one config dir, per-account credential dirs) | Works for auth selection [E]. But `oauthAccount`, `cachedUsageUtilization` and `policy-limits.json` in the shared `.claude.json`/dir mix across accounts. `auth status` identity can disagree with the credential. See 3.7. | [E][S] |
| SDK `getOAuthToken` / `CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH` bridge | Only honoured when `CLAUDE_CODE_ENTRYPOINT` ∈ {claude-desktop, local-agent, claude-vscode}. Internal. | [S] |
| `update_environment_variables` hot swap into a live process | Allow-listed to `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_SESSION_ACCESS_TOKEN`. Claude.app refuses ("fences") pushes when `accountUuid` differs. Not in the public SDK. | [S] |
| Control requests `claude_authenticate` / `claude_oauth_callback` / `claude_oauth_wait_for_completion` | Exist in `sdk.mjs` (`Query.claudeAuthenticate` etc.). Untested; `auth login` already works headlessly. | [S] |
| SDK 0.3.284 `prewarm()` / `SpareProcess.claim()` (§5.18) | Its claim env takes only `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_SESSION_ACCESS_TOKEN` and `CLAUDE_CODE_HOST_SESSION_ID`: a token the host would have to hold. The entrypoint set and control names above are unchanged in 2.1.284. | [S] |
| SDK `sessionStore` resume | Builds a temp config dir. On macOS it reads the keychain **only** when `CLAUDE_CONFIG_DIR` is unset, and writes the OAuth secret (minus the refresh token) to `<tmp>/.credentials.json`. For custom dirs it finds no credentials. | [S] |

### 1.11 Alias auto-naming inputs

| Input | Source | Example |
|---|---|---|
| Shell alias name | rc files (section 2) | `claude-work` → "Work" |
| `organizationType` | `.claude.json` `oauthAccount` | `claude_max`/`claude_pro` = personal; `claude_team`/`claude_enterprise` = org |
| `organizationName` | same | `Acme Ltd`; personal orgs look like `"<email>'s Organization"` (seen on one account only, so prefer `organizationType`) |
| `emailAddress` domain | same | `example.dev` → "Example"; public mailbox domains (gmail, outlook, icloud, proton, …) → "Personal" |
| `displayName` / `fullName` | same | `alexdev`, `Alex` |
| Tiers | `organizationRateLimitTier`, `userRateLimitTier`, `seatTier` | `default_claude_max_20x` → "Max 20x"; Team + `default_claude_max_5x` → "Team · 5x seat" |
| Dir name | config dir | `.claude-work` → "Work" |

Algorithm [I]:
1. Use the shell alias suffix if present, stripping the prefixes `claude-`, `claude_`, `cc-`, `cc_`.
2. Otherwise, for org types (team or enterprise): `organizationName` with legal suffixes removed (`Limited|Ltd|Inc|LLC|GmbH|PBC`).
3. Otherwise, for personal types: the second-level label of the email domain, unless the domain is a public mailbox; then "Personal".
4. Otherwise the dir suffix.

On a name collision, append the plan, then the email local part. Colour comes from a hash of `accountUuid`. Plan badges:
- `claude_max` + `*_max_20x` → "Max 20x"; `*_max_5x` → "Max 5x"
- `claude_pro` → "Pro"
- `claude_team` → "Team", plus a seat hint from `userRateLimitTier`
- `claude_enterprise` → "Enterprise"

---

## 2. Setup scan algorithm (first run)

All steps are read-only, apart from `auth status` on existing profiles, which did not rewrite `.claude.json` on a second run. The only exception anywhere is the optional `get_usage`, which may write `cachedUsageUtilization`.

```text
1. CANDIDATES (collect raw strings + provenance)
   a. default: present if ~/.claude/ or ~/.claude.json exists  -> configDir = nil
   b. rc files, in order: ~/.zshrc ~/.zprofile ~/.zshenv ~/.bashrc ~/.bash_profile ~/.profile ~/.config/fish/config.fish
      for each line containing CLAUDE_CONFIG_DIR whose first non-space char is not '#':
        forms: `alias n='CLAUDE_CONFIG_DIR=X ...'`, `export CLAUDE_CONFIG_DIR=X`, `CLAUDE_CONFIG_DIR=X cmd`,
               fish `set -gx CLAUDE_CONFIG_DIR X`, fish `alias n 'env CLAUDE_CONFIG_DIR=X claude'`, function bodies
        token X: if quoted, up to the matching quote; else up to whitespace or ; & | )
        name: `alias (\S+?)[= ]` (fish uses a space, not '=')
        expand ~, $HOME, ${HOME} the way the shell will at run time (unquoted/double-quoted positions)
   c. `launchctl getenv CLAUDE_CONFIG_DIR`; the app's own inherited CLAUDE_CONFIG_DIR (if launched from a terminal)
   d. globs: ~/.claude-*/  and  ~/.config/claude*/  that contain .claude.json
   e. (optional) Conductor: Settings > Environment `claudeEnvVars`, repo `.conductor/settings*.toml [environment_variables]`
2. KEYCHAIN INVENTORY (attributes only)
   `security dump-keychain` (no -d) -> collect "svce" values matching ^Claude Code(-credentials)?(-[0-9a-f]{8})?$ and their acct
3. RECONCILE STRINGS
   for each candidate string s (and, if expanded, its literal form): h = sha8(NFC(s)); mark "keychain match" if
   "Claude Code-credentials-h" exists. Prefer the variant that matches an existing item: that is the byte string the
   alias really passes. Keychain items whose hash matches no candidate -> "orphaned credential (unknown dir)".
   Flag spelling variants (trailing slash, symlink, /tmp vs /private/tmp). Flag an alias whose dir equals $HOME/.claude:
   it is NOT the default profile (item -dbec7fc2, config ~/.claude/.claude.json).
4. PER CANDIDATE (existing dirs only)
   a. read global config (default: ~/.claude.json; custom: <dir>/.config.json if present else <dir>/.claude.json):
      oauthAccount, cachedUsageUtilization{fetchedAtMs, accountUuid}, cachedExtraUsageDisabledReason
   b. flags: <RS>/.credentials.json exists (plaintext); settings.json has apiKeyHelper or env.ANTHROPIC_*;
      policy-limits.json present; leftover lock dirs
   c. `claude auth status` with childEnv(candidate) -> loggedIn, authMethod, apiKeySource, email, orgName, subscriptionType
      (treat as "credentials present", not "valid")
   d. optional, network: initialize + get_usage probe (5.6) -> account + live meters
   e. sessions: count projects/*/*.jsonl and newest mtime (do not parse)
5. DEDUPE by accountUuid+organizationUuid; group duplicates ("copy of Work").
6. STATUS per row: Ready | Needs sign-in | Plaintext credentials | Subscription overridden (API key/helper) |
   Duplicate account | Orphaned keychain item | Meters stale (fetchedAtMs age) | Org policy present
7. CONFIRMATION SHEET: proposed alias (1.11), plan badge, email, meters with age, session count, Import/Skip.
   Never modify an imported dir. Offer "Add account…" (1.8).
```

Worked example of the output, for the two profiles in 1.1:
- **Personal** (default profile, Max 20x): 5h and weekly meters, several hundred sessions.
- **Work** (`/Users/alex/.claude-work`, Team · 5x seat): found from the `claude-work` alias. One alias can appear in
  several rc files (for example the same line in `.zshrc` and `.bashrc`); those are one candidate, deduped by the literal
  value. The keychain item `c381b4cb` confirms the spelling.
- No orphans.
- Cross-reference: a menu-bar usage utility may hold its own OAuth items, keyed by accountUuid under its own service
  name. They are not Claude Code's and must not be counted as profiles. [E]

Known bugs in the profile discovery of an earlier menu-bar app (section 7), which step 1b fixes:
- The default profile ignores the `home:` parameter.
- Fish aliases produce junk names.
- `set -gx` is not detected.
- A trailing `;`, `&&` or `)` ends up in the path token.
- A single-quoted `~` gets expanded, which a real shell would not do.
- Only a leading `#` counts as a comment.

---

## 3. Sessions and continuation

### 3.1 Storage inventory (per config dir)

| Path | Keyed by | Contents | Tag |
|---|---|---|---|
| `projects/<slug>/<sid>.jsonl` | session | Main transcript, append-only JSONL | [R] |
| `projects/<slug>/<sid>/subagents/agent-<id>.jsonl` + `.meta.json` (`agentType, description, toolUseId, spawnDepth`); `subagents/workflows/wf_<id>/` (`journal.jsonl` + per-agent transcripts/metas) | session | Sidechain transcripts. A majority of sessions have a `<sid>/` dir, but not all: in a scanned profile it was roughly three in five. Full background-work layout, meta fields and journal events: **TF 5.8**. | [E] |
| `projects/<slug>/<sid>/tool-results/*` | session | Large tool outputs, referenced by **absolute** `persistedOutputPath` into this profile | [E] |
| `projects/<slug>/<sid>/{workflows/, custom-title.json, remote-agents/, mcp-tasks/}` | session | `workflows/<runId>.json` run snapshot (written only when a run ends) + `workflows/scripts/<name>-<runId>.js` persisted script; remote/MCP task metas. See **TF 5.8**. | [E][S] |
| `projects/<slug>/<sid>.{desktop-released.json, ccr-tip.json, precompact.json, dir-sync.json, cast}`, `.jsonl.compact.tmp.*`, `.jsonl.superseded-*` | session | Sidecars | [E][S] |
| `projects/<slug>/memory/` (MEMORY.md) | project (git-root slug) | Auto memory. Every run creates this dir, even empty. `autoMemoryDirectory` or `CLAUDE_CODE_REMOTE_MEMORY_DIR` relocate it. | [E][S] |
| `file-history/<sid>/<16hex>@v<n>` | session | Pre-edit backups for rewind, referenced by `file-history-snapshot`/`-delta` records | [E] |
| `tasks/<sid>/{1.json…, .lock}` | session | Task items | [E] |
| `session-env/<sid>/` | session | Env files from SessionStart hooks (all empty here) | [E] |
| `sessions/<pid>.json` (+ secret `<pid>.<sha>.key`) | process | Live registry: `pid, sessionId, cwd, startedAt, procStart, version, peerProtocol, peerFeatures, kind, entrypoint, pidDomain, messagingSocketPath, name, nameSince, nameSource, status, statusUpdatedAt, updatedAt, bridgeSessionId`. Same keys on 2.1.284, removed on exit; a stream-json `sdk-ts` process registers as `kind:"interactive"` [E] | [E] |
| `history.jsonl` | global | Up-arrow prompt history. **`-p`/stream-json runs do not add to it.** | [E] |
| `.claude.json` → `projects["<abs cwd>"]` | project | `allowedTools, mcpServers, hasTrustDialogAccepted, lastSessionId, lastCost, …` | [E] |
| `plans/`, `shell-snapshots/`, `debug/<sid>.txt`, `backups/`, `todos/` (legacy) | various | | [E][S] |

Important transcript record types:
- **Chain records** (`user`, `assistant`, `attachment`, `system`) carry `parentUuid, isSidechain, uuid, timestamp, userType, entrypoint, cwd, sessionId, version, gitBranch`.
- **Metadata records** (no uuid): `last-prompt{lastPrompt, leafUuid}`, `custom-title`, `ai-title`, `mode`, `atis-latch`, `queue-operation`, `pr-link`, `bridge-session`, `history-suppression`, `file-history-*`, `cost-state`, …
- **Compaction:** `system` subtype `compact_boundary` has `parentUuid:null, logicalParentUuid`.
- **Leaf selection:** the loader takes the leaf from `leafUuids`, otherwise the newest non-sidechain record, and walks `parentUuid` back from there. [E][S]

### 3.2 Slug rule

[S] confirmed by tests on long paths, case, `/tmp`, and unicode. [E] LB **Re-verified on 2.1.280** [R]: transcripts still land at `<profile>/projects/<slug>/<sid>.jsonl` at the same paths. **Re-verified on 2.1.284** [E]: the function is unchanged, a cwd over 210 characters holding `Été🚀` got the expected slug, and `/tmp` is still resolved to `/private/tmp`.

```js
function k(e){ return e.replace(/[^a-zA-Z0-9]/g, "-") }                       // per UTF-16 code unit; case kept
function bk(e){ let n=k(e); if(n.length<=200) return n; return `${n.slice(0,200)}-${Math.abs(P8(e)).toString(36)}` }
function P8(e){ let r=0; for(let n=0;n<e.length;n++) r=(r<<5)-r+e.charCodeAt(n)|0; return r }   // hash of ORIGINAL path
function i_(e){ return J6r() ?? bk(e) }   // J6r = CLAUDE_CODE_PROJECT_DIR_NAME, only if CLAUDE_CONFIG_DIR is set and it
                                          // matches ^[A-Za-z0-9_-]{1,64}$ and is not con|prn|aux|nul|com\d|lpt\d
function vu(){ return join(we(), "projects") }                              // root cannot be relocated
```

- **Input:** the **realpath of cwd**. Symlinks are resolved (`/tmp` → `/private/tmp`) and on-disk case is restored (`cd casedir` gave `…-CaseDir`).
  **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: the realpath is **normalized to NFC** first. For a folder whose name is stored
  decomposed (NFD) the CLI names the transcript folder, the memory folder and the shared temp folder after the NFC form, and
  `system/init.cwd` and the records' `cwd` are the NFC form; over 200 characters the prefix and the hash are the NFC form's too. Seven
  folders of 61 to 261 characters (a space, accented letters, an emoji, NFD, a `/tmp` spelling) gave the same slug on both. Not a 2.1.322
  change. MuxCode's `projectSlug` (`sessions/jsonl.ts`) slugs the realpath as it is, so for an NFD-stored name it looks in a folder the
  CLI never writes; that is open (ARCHITECTURE §9.81), and a fix needs care for transcripts an older CLI may have written under the other
  form.
- **Unicode:** `é` becomes `-`; `🚀` becomes `--`, because it is two UTF-16 code units.

Swift port:
```swift
func claudeProjectSlug(realPath p: String) -> String {
    let s = String(p.utf16.map { u -> Character in
        (48...57).contains(u) || (65...90).contains(u) || (97...122).contains(u) ? Character(UnicodeScalar(u)!) : "-" })
    guard s.utf16.count > 200 else { return s }
    var h: Int32 = 0
    for u in p.utf16 { h = (h &<< 5) &- h &+ Int32(u) }
    return String(s.prefix(200)) + "-" + String(abs(Int64(h)), radix: 36)
}
```

Prefer not to depend on the slug at all [I]:
- Find existing transcripts by scanning `projects/*/<sid>.jsonl`.
- After a spawn, read the slug from `system/init.memory_paths.auto` (`<cfg>/projects/<slug>/memory/`).

### 3.3 How resume finds a transcript

- **`--resume <id>`** searches only inside the active config dir. [E][S] LB
  1. `projects/<slug(realpath cwd)>/<id>.jsonl`, plus the `CLAUDE_CODE_PROJECT_DIR_NAME` alternate slug, plus sibling dirs that share the 200-char prefix of a long slug.
  2. The same file name under each git worktree slug of the current repo, current worktree first (event `tengu_resume_worktree_fallback`).
  3. A scan of all `projects/*/<id>.jsonl`, used **only if exactly one match** exists. A copy in the current project always wins; duplicates in two or more *other* projects give not-found.
- The cross-project scan (step 3) **did not detect** a transcript written with spaced JSON separators. Step 1 accepted it. So anything the harness writes must be byte-faithful compact JSONL. [E]
- **`--resume <absolute path>.jsonl`** works across config dirs. The session id is taken from the last message's `sessionId`. [R] LB
- **`-p` mode** also accepts an exact session title for `--resume`. If several sessions match, it errors and lists their ids. [S]
- **Not found:** exit 1, stderr `No conversation found with session ID: <id>`, and no API call. With `--output-format stream-json`, stdout **also** gets a result line. **Corrected.** [E]
  ```json
  {"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"session_id":"<id>","errors":["No conversation found with session ID: <id>"], …}
  ```
- **Re-verified on 2.1.284** [E] (2026-09-29): the not-found stderr, exit 1 and result line (it now also carries
  `startup_failure_reason: null`, and is written without `CLAUDE_CODE_STARTUP_FAILURE_RESULTS`, §5.15); resume by id from another cwd finds
  the single match and appends in place; `--session-id` with `--resume` and no `--fork-session` exits 1.
- **Re-verified on 2.1.292** [E] (2026-10-07, with model turns from a mock API, both binaries): not-found is exit 1, the same stderr line
  and the result `{subtype:"error_during_execution", is_error:true, num_turns:0, startup_failure_reason:null}`; the slug of a cwd with a
  space and non-ASCII letters is the same on both. **Re-verified on 2.1.312** [E] (2026-10-28, mock API, both binaries): not-found, the
  slug, a cross-profile fork with `--session-id` and a resume across versions both ways held; in `-p` mode the not-found result carries
  no `startup_failure_reason` key at all, on 2.1.292 and 2.1.312 alike. **Changed in 2.1.285** [D]: `--resume` of a session another process is running in the
  background now opens that session instead of refusing (a prompt given with it becomes its next turn). Not exercised; MuxCode's one-writer
  lock (§3.9) keeps it from resuming a session one of its own processes holds.
- **2.1.321 and 2.1.322** [E] (2026-11-12, §8.4 item 3 with the mock API, both binaries; identical): resume by id and by absolute path (the
  same profile, the other profile, another cwd, a renamed copy) and MuxCode's continuation held. **Corrected**: the not-found result has
  **no** `startup_failure_reason` key at all, with stream-json input and with `-p`, with and without
  `CLAUDE_CODE_STARTUP_FAILURE_RESULTS`, so the `null` above is what 2.1.284 and 2.1.292 wrote; exit 1 and the stderr line as above. With
  `--fork-session --session-id` its `session_id` is the new id and the text names the `--resume` value; for a transcript path that does
  not exist both are random ids, never the path. `startupFailureOf` reads an absent key as it read `null`, so MuxCode is unaffected. In
  the same pass a `--resume` of a session that a live stream-json (`sdk-ts`) process held was not refused: it started and ran a turn on
  both binaries, so the CLI does not stop a second writer there either, and MuxCode's lock is the only guard.

### 3.4 What happens on a cross-account resume or fork (verified behaviours)

**Re-verified on 2.1.280** [R]: the resume-by-absolute-path and `--fork-session --session-id` rows were exercised again cross-profile, with the same outcome (§3.5).
**Re-verified on 2.1.284** [E] (2026-09-29, lab profiles, transcripts of local commands only — no model call): a cross-profile
`--resume <abs path> --fork-session --session-id <uuid>` works, across versions in both directions (2.1.284 forked a 2.1.280 transcript and
2.1.280 a 2.1.284 one). `system/init.session_id` is the new uuid, `memory_paths.auto` lies under the target profile, all 20 source chain
uuids are kept and the source is byte-identical afterwards. Two rows changed, marked below. 2.1.284's user records add a `turnPosition`
field, which 2.1.280 reads without trouble; transcripts with real model turns written by 2.1.284 and read by an older CLI are untested.
**Re-verified on 2.1.292** [E] (2026-10-07, lab profiles, model turns served by a mock Messages API on 127.0.0.1 with a dummy key): the
cross-profile `--resume <abs path> --fork-session --session-id <uuid>` gives the new id in `system/init`, keeps every source uuid, puts
`memory_paths.auto` under the target profile and leaves the source byte-identical; and a transcript with model turns written by 2.1.284
resumes on 2.1.292 and the reverse (same session id, a successful turn). Changelog fixes since 2.1.284 [D], none exercised: a resume that
lost every turn after a batch of parallel tool calls when the earlier process crashed (2.1.286), and a resume that dropped files a
compaction had just restored, or did not save a turn's last response (2.1.288).

| Behaviour | Detail | Tag |
|---|---|---|
| Resume by id after copying the file into the target profile | Same `session_id`. Appends to the target copy only; the source sha is unchanged. The model recalled the earlier codeword in both directions. | [R] |
| Resume by absolute path (no copy) | Appends **in place** to that file, keeps `session_id`, writes no transcript under the current profile. **Only when the basename is `<sessionId>.jsonl`.** Otherwise it creates `dirname/<sessionId>.jsonl` holding the whole re-serialized chain with `cwd` rewritten, and leaves the named file untouched. **Corrected** | [R] |
| `--fork-session` | New id, new file in the **current** profile's `projects/<cwd-slug>/`. Chain records copied with `sessionId` **and `cwd`** rewritten (`promptId` differs on some; on 2.1.280 and 2.1.284 `version` is rewritten too [E]; on 2.1.292 and 2.1.312 the copies keep the source records' `version` [E], 2026-10-28). Uuids kept, no `forkedFrom`. Metadata records (`queue-operation`, `last-prompt`, `atis-latch`, custom titles) are not copied; fresh `ai-title`/`mode`/`atis-latch` are written. Source untouched. Works with a foreign path. | [R] by id; [E] mock API for foreign path |
| `--fork-session --session-id <uuid>` | Caller chooses the fork's id. `--session-id` with `--resume` but without `--fork-session` fails: `Error: --session-id can only be used with --continue or --resume if --fork-session is also specified.` | [E] |
| Thinking signatures | Not tied to an org. Team accepted Max-signed thinking blocks and vice versa, with exactly one API request. Control: a tampered signature got `400 … Invalid \`signature\` in \`thinking\` block`, then the CLI logged `[thinking] server rejected a thinking block; stripping all thinking blocks and retrying.` and added a `thinking_stripped` attachment. The strip-retry does **not** show in the result JSON. Mid-tool-loop switching is untested. **2.1.284, Sonnet 5.5** [S]: the `claude-sonnet-5-5` catalog entry is the only one whose `capabilities` list `org_locked_thinking` (the server can add a capability to a model too, `servedCapabilityLookup`). On a main-thread turn whose transcript has `thinking` or `redacted_thinking` blocks, when the credential's organisation differs from the last `credential_org` record, the model is org-locked and the gate `tengu_lexical_glade` is on (default off), the CLI adds a `warning` informational whose content is two lines, a title and a body joined by a newline (`\n`, not a dash): "Claude can't use thinking from another organization" and "Claude's earlier thinking was written while you were signed in to another organization, so Claude can't use it now. It isn't deleted: resume this session signed in to that organization to use it again. Claude's next responses may be slower and use more tokens because it has to reread this session and generate new thinking. See docs for more: https://platform.claude.com/docs/en/build-with-claude/preserved-thinking" (telemetry `context_credential_org_change {warned}`; re-read 2026-09-30, both copies in the binary). Match it on the title line, as `tests/live/realSetup.test.ts` does. So the result above may not hold for Sonnet 5.5. Only that file's case f records it (a Sonnet 5.5 turn forked onto the other profile), and case f runs only under `MUXCODE_LIVE_SONNET=1` as well: a plain `npm run test:live` skips it, and it has not run (the header; ARCHITECTURE §9.55). The 2026-09-30 real-account fork across organisations on 2.1.284 ran on haiku, which has no thinking (§3.5). **2.1.321** [B] (read 2026-11-10 in the 2.1.319 and 2.1.321 binaries, and the 2.1.312 one for Haiku): Fable 5.2's entry (`claude-fable-5-2`, what `fable` runs) carries `org_locked_thinking` too, and so do Haiku 5.5's (since 2.1.312) and Mythos 5.2's; Opus 5.5's and Fable 5.1's do not. The warning's title, its gate and the `credential_org` logic are unchanged. So since 2.1.312 the live suite's fork across organisations (case d, on `haiku`, which is Haiku 5.5 with adaptive thinking) runs on an org-locked model too; whether its tiny turns wrote any thinking is not recorded. | [R]; [S] for 2.1.284; [B] for 2.1.321 |
| Prompt cache | **Corrected**: a per-org prefix cache, `ephemeral_1h`. First turn on Team read 13,607 (shared system/tools prefix) and wrote 9,485. Switching back to Max within the TTL read 22,239 (its earlier conversation prefix) and wrote 4,405. `diagnostics.cache_miss_reason:{type:"previous_message_not_found"}` appears even with 60–96% cache reads, so it is **not** a full-miss indicator. Estimate switch cost from `usage.cache_creation_input_tokens`. | [R] |
| Environment re-read | On resume the CLI appends delta attachments: `session_context {context:{userEmail}, changed:true, reason:"session_start"}`, `instructions` (CLAUDE.md added or removed), `mcp_instructions_delta`, `deferred_tools_delta`, and `environment` when cwd differs. The same account with the same config writes **no** `session_context` delta. The result JSON has no account field. | [R] |
| API-error tail | If the last assistant record is an API error, the CLI appends synthetic `user: "Continue from where you left off."` and `assistant: "No response requested."` before the new prompt (2.1.280: resume and fork [E]). **2.1.284 no longer does** [E][S]: the pair is only added when `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` is set (`if(w\|\|!D)…`), which MuxCode never passes; its own "Continue from where you left off." (§3.5 step 4) is unaffected, and the reducer still reads the pair in older transcripts. New in 2.1.284 [S]: a `tool_use` with no recorded result gets the placeholder `[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown…]`, in a fork `[Tool call result not in this copy: …]`. | [E] |
| System prompt | The `prompt_snapshot` attachment records `systemPrompt`/`tools`/`cliPrefix`, and **it is reused on resume**. A session started with the SDK's empty default prompt keeps it, including on another account. On 2.1.292 its `tools` also decide which tools a resume or a fork defers: one the record lacks stays behind `ToolSearch` whatever its `alwaysLoad` (§5.14). | [S][E] |
| Account-bound records | `bridge-session{ownerAccountUuid, ownerOrganizationUuid}`, `artifact-autoreact-ledger{accountUuid}`, `history-suppression{cause:"migration"\|"restored_owner_mismatch", vetoedAgainstAccountUuid}`, `session_context.userEmail`, `atis-latch{atis}` (sent as `x-cc-atis`), and on 2.1.284 the attachment `credential_org{organizationUuid}` [S] — written on a subscriber's (OAuth) turn when no `credential_org` is in the transcript yet, and again whenever the credential's organisation differs from the last one (the Sonnet 5.5 warning above reads it). "The last one" is the last `credential_org` of the loaded chain (`e.findLast(…credential_org)`, then `if(s===void 0\|\|s===b)return[]`; re-read 2026-09-30 on the pinned 2.1.284), so a `--fork-session` copy, which carries the source's record with its uuid, writes a new one only when the target's organisation differs. The copy was seen [E] on 2026-09-30: an offline `--resume <abs> --fork-session --session-id` of a made-up transcript holding a `credential_org` (scratch `HOME` and `CLAUDE_CONFIG_DIR`, a fake `security`, `open` and `osascript` first on `PATH`, no credentials, `/cost` as the prompt, no model call) wrote the record into the fork under the same uuid, `sessionId` rewritten. None of them block a local resume. An owner mismatch only vetoes Remote Control bridge reattach and cloud history backfill. Resumes of real transcripts with these records succeeded under API-key auth [E]; the OAuth mismatch branch is source-only. | [R][E][S] |
| Request metadata | `metadata.user_id` = JSON `{device_id, account_uuid, session_id}`, built from the current profile per request. | [E] |
| Config switch | The target profile's hooks, permissions, CLAUDE.md, MCP servers, plugins, claude.ai connectors (a Team org can connect its own) and model default apply. Launch flags `--mcp-config`, `--settings`, `--add-dir`, `--plugin-dir` are **not** restored on resume. | [R][D] |

### 3.5 Recommended continuation procedure

**Re-verified on 2.1.280** [R]: a cross-profile `--resume <absolute transcript path> --fork-session --session-id <uuid>` still copies the source chain with its uuids into the target profile, leaves the source file append-only with no record of the fork's session id, and the cross-org guard still rejects before anything starts. First-turn cache-creation tokens on the fork: 8,917 — the same order as the figure below. **On 2.1.284** the fork mechanics were re-verified offline (§3.4) [E], and on real accounts on 2026-09-30 [R]: `tests/live/realSetup.test.ts`'s case d (haiku, which has no thinking; the file run on its own under `MUXCODE_LIVE=1`, the header) forked a session begun on a Team seat onto a personal Max account in another organisation, with full history, through `continueOn` (the procedure below) — the cross-org guard rejected it until acknowledged, the source stayed append-only with no record of the fork's session id, the fork carried the source's codeword prompt under its uuid, and its first turn recalled the codeword. First-turn cache-creation tokens on the fork: 14,791 (the run's diagnostics, `turn2.cacheCreationTokens`), the same order as 2.1.280's. Sonnet 5.5's thinking across organisations waits for case f, which runs only under `MUXCODE_LIVE_SONNET=1` as well and has not run (the header; ARCHITECTURE §9.55). Case f records the thinking blocks the forked turn itself wrote — the fork's assistant records whose uuid is not in the source, since the copied chain carries the source's thinking — the `credential_org` and `thinking_stripped` records the forked turn itself wrote, counted the same way beside the source's, and whether the organisation warning appeared. The copied chain carries the source's `credential_org` too, and a fork writes its own only when its organisation differs from that one (§3.4), so a fork in the same organisation writes none: counting the whole fork file read 1 there. Each turn's thinking is recorded beside the level and ultracode its process ran at by the end of the turn (`sourceRun`, `forkRun`: `live.effort`, `live.ultracode`, and whether the ultracode was the conversation's or a settings file's). A profile whose `settings.json` has `"ultracode": true` starts the session with ultracode at its own level and MuxCode pairs it with xhigh after the spawn, while the first message is already on its way (§5.10; ARCHITECTURE §5.8), so on such a profile the turn runs with workflow orchestration, from the file's level to xhigh, and its thinking count is read as that.

Default: **fork into the target profile.** Reasons:
- Each file has a single writer, and the target owns its segment.
- The CLI serializes the copy itself, so there is no hand-copied JSONL.
- The source stays untouched for rollback.
- The app controls the id.

Inputs: source segment `S {accountS, sid, transcriptPath (absolute, basename <sid>.jsonl), cwd, model}` and target account `T`.

1. **Choose T** (section 4.6). Then:
   - `claude auth status` for T: `loggedIn:true`, `authMethod:"claude.ai"`, no `apiKeySource`.
   - Run the T probe `initialize` + `get_usage` (5.6).
   - Check that `account.email` matches the alias.
   - Check that `initialize.models` offers the session's model.
   - Check that T's relevant windows have headroom.
2. **Gather facts from S before stopping it**, if the process is alive:
   - `get_context_usage` for the token count;
   - `system/init.model`;
   - the session's `cwd` (from `system/init.cwd` or the transcript's `cwd` field, realpath'd).
3. **Stop S cleanly.** [S][E]
   1. If a turn is running, send `interrupt` and wait for `result` or `session_state_changed{state:"idle"}`.
   2. Close stdin. An idle CLI exits 0, or 1 when its last turn was an error result (§5.4), such as the limit that prompted the move [I].
   3. Wait for the pid to be gone.
   4. Check every managed profile's `sessions/*.json` for `sessionId == sid` with a live pid (`kill(pid,0)`; compare `procStart` to rule out pid reuse [I]). The CLI's own guard does not protect across profiles (3.9).
4. **Spawn on T** with cwd = S's cwd and env = `childEnv(T)`:
   ```text
   <claude> --output-format stream-json --verbose --input-format stream-json \
     --resume /abs/path/to/<S cfg>/projects/<slug>/<sid>.jsonl --fork-session --session-id <new uuid v4> \
     --model <explicit model> --permission-prompt-tool stdio --permission-mode <mode> --include-partial-messages
   ```
   - Send `initialize` **without** `systemPrompt`, which selects Claude Code's default prompt (5.6).
   - Then send the user's next message, or `"Continue from where you left off."`, as a `user` frame.
5. **Confirm:**
   - `system/init.session_id` equals the new uuid;
   - `system/init.memory_paths.auto` lies under T's config dir;
   - `<T>/projects/<slug>/<new>.jsonl` exists;
   - the first assistant frame is not `error:"rate_limit"` or `"authentication_failed"`.
6. **Record lineage.** Draw a divider ("Continued on Personal · 14:02"). Show `usage.cache_creation_input_tokens` of the first turn as the switch cost. Re-apply the title with the `rename_session` control request. [S]
7. **Keep the source transcript and its `<sid>/` dir.** The absolute tool-result and subagent paths still point there, and the source profile's 30-day sweep can delete them (3.7). Consider asking the user to set a larger `cleanupPeriodDays` in managed profiles.

Optional [S, untested with fork]: `--resume-session-at <uuid>` resumes from a specific chain entry. It could fork from the last non-error message so the synthetic limit record is not carried forward.

Large sessions:
- Warn when context exceeds 100k tokens.
- If T may lack 1M context for the model (e.g. `opus[1m]` on Team is untested), offer "compact first". Compaction must run on T, because S is limited: send `/compact` as the first user frame. [I]

### 3.6 Alternative continuation routes

| Route | Command | Pros | Cons | Tag |
|---|---|---|---|---|
| **Fork into target** (recommended) | T env: `--resume <abs S path> --fork-session --session-id <uuid>` | Single writer per file; target owns its segment; source untouched; app picks id | New id per hop (A→B→A copies the full chain each hop); non-chain metadata dropped; `<sid>/` dir and `file-history` not copied (rewind of pre-switch edits unavailable [I]) | [R]/[E] |
| **Resume by path, same id** | T env: `--resume <abs S path>` | One id, one file, zero copies | Writes from account T into S's profile. The file stays under S's retention sweep and S's `/resume` picker, invisible to T's picker. Where new subagent/tool-results files land is untested. Basename must be `<sid>.jsonl`. | [R] |
| **Copy, then resume by id** | Copy `<sid>.jsonl` (byte-faithful), `<sid>/`, optionally `file-history/<sid>/` and `tasks/<sid>/` into T at the same relative paths, then T env: `--resume <sid>` | T owns the session under the same id; terminal `CLAUDE_CONFIG_DIR=T claude --resume <sid>` works | Two diverging files with one id; must copy compact JSON exactly; must avoid ≥2-project duplicates; copied absolute paths still point into S | [R] |

### 3.7 Sharing one transcript store across profiles, and the risks

**Option A: symlink `projects/` of several profiles to one app-owned dir.**
- **What works.** Writes, resume by id from another profile, and scans all follow the symlink. A dir symlinked at `projects/` itself is followed. [E] LB
- **Retention.**
  - Each profile's sweep does `readdir(<cfg>/projects)` and deletes transcripts older than its `cleanupPeriodDays` (default 30), along with `<id>/`, the sidecars, `.cast`, `.dir-sync.json`, `.jsonl.superseded-*` and the tmp mirror `<tmpdir>/claude-<uid>/<slug>/<id>`.
  - The smallest period wins.
  - Exceptions: transcripts from desktop-host entrypoints are exempt unless `desktopSessionCleanupPeriodDays` is set; the sweep pauses on settings validation errors or when a policy sets the period; entries under `projects/` that are themselves symlinks are skipped; some sweeps (`tiny_memory`) `lstat` and skip a symlinked root.
  - Net effect: cleanup is uneven. [S]
- **Concurrent writers.** There is no transcript lock (3.9).
- **Shared auto memory.** `projects/<slug>/memory/` is shared too.
- **Updates.** Updates have been reported to replace symlinks with real dirs (Maestro, conductor-hats). [D]
- **Default profile.** It cannot be applied to `~/.claude` without modifying it, which the app must not do silently.
- **Do not use `CLAUDE_CODE_PROJECT_DIR_NAME` for sharing.** It needs `CLAUDE_CONFIG_DIR`, only renames the slug dir, and would merge all cwds.

**Option B: one config dir, per-account credentials via `CLAUDE_SECURESTORAGE_CONFIG_DIR`.**
- For example, `CLAUDE_CONFIG_DIR=<shared>` with `CLAUDE_SECURESTORAGE_CONFIG_DIR=/Users/alex/.claude-work` hits keychain item `c381b4cb`. [E]
- Refresh locks follow the credential dir, so token safety is preserved. [S]
- Risks:
  - `oauthAccount` and the account caches (`cachedUsageUtilization`, model access, policy files) in the shared `.claude.json`/dir mix across accounts;
  - a refresh merges profile fields into the shared `oauthAccount`;
  - `auth status` shows identity from the shared config but credentials from the other store;
  - per-account settings, MCP and CLAUDE.md are lost.
- Experimental only.

**Verdict:** share nothing. Use fork (or resume by path) per switch, and let the app's index unify the view across profiles.

### 3.8 Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| exit 1 + `No conversation found with session ID: <id>` (+ stream-json `error_during_execution` result) | Id not visible in this config dir / cwd; duplicates in ≥2 other projects; non-compact JSON in a foreign project | Resume by absolute path; never hand-write JSONL |
| New file `<sid>.jsonl` appears next to a renamed transcript | Path resume of a file whose basename ≠ sessionId | Keep transcripts named `<id>.jsonl` |
| Interleaved or forked chain, lost branch | Two processes writing one session (CLI guard is per config dir; `-p` path resumes check a random id; interactive holders don't block `-p`) | App-level lock (3.9) |
| Immediate `result{is_error:true, api_error_status:429}` | Target also limited | Pre-check with `get_usage`; re-rank |
| `assistant.error:"authentication_failed"` / 401 despite `auth status` loggedIn | Dead or revoked refresh token (`auth status` is local only) | Mark account "Needs sign-in"; re-login flow 1.8 |
| `model_not_found`, `API Error: Usage credits required for 1M context …` | Model or context not available on target plan | Check `initialize.models`; pass `--model`; offer compact |
| Startup exit on org policy | Managed `forceLoginOrgUUID`/`forceLoginMethod` mismatch | Surface stderr; exclude account |
| Behaviour changes (tools, hooks, CLAUDE.md, MCP) | Target profile config applies; launch flags not restored | Show "what changes" list before switching |
| Slower, costly first turn | Conversation portion re-cached on new org | Show `cache_creation_input_tokens`; compact for big sessions |
| `thinking_stripped` attachment | Server rejected a thinking signature; CLI stripped and retried (invisible in result) | Informational |
| Older tool outputs unreadable later | Source profile's retention sweep deleted `<sid>/tool-results` referenced by absolute path | Keep source; larger `cleanupPeriodDays` |
| `/rewind` to pre-switch state fails | `file-history/<sid>` not migrated | Warn; optionally copy (untested) |
| Session continues with empty system prompt | Session originally created with SDK default `systemPrompt:[""]`, persisted in `prompt_snapshot` | Always start sessions with the Claude Code prompt |
| Remote Control / claude.ai history missing earlier turns | `restored_owner_mismatch` veto + `history-suppression` | Informational |
| Personal content sent to work org (or reverse) | Continuation sends full history to the new org | Explicit confirmation when crossing personal↔org boundary |
| Hangs for hours on a limit | `CLAUDE_CODE_RETRY_WATCHDOG` inherited, or Enterprise subscription (retries 429s) | Env scrub; treat enterprise specially |

### 3.9 App-level lock and lineage model

The CLI's live-session registry is `<configDir>/sessions/<pid>.json`, so it cannot see other profiles. Within one profile its guard is also weak. **Corrected.**
- In `-p` mode the guard `yY()` only reports a holder whose `kind !== "interactive"`.
- Path resumes check a freshly generated random id, so they never block.
- No transcript lock file exists. [S]

```text
Conversation { id, title, repoRoot, cwd, createdAt, defaultAccountId? }
Segment { id, conversationId, index, accountId, configDir (nil=default), claudeSessionId, transcriptPath,
          startedAt, endedAt?, endReason: "limit_5h"|"limit_week"|"limit_model"|"manual"|"auth"|"closed",
          forkedFromSegmentId?, firstTurnCacheCreationTokens? }
ActiveLock { conversationId, pid, procStart, configDir, claudeSessionId }   // exactly one writer at a time
```

Use SQLite (GRDB) in the app's Application Support dir. Also index sessions the app did not start, by scanning every profile's `projects/`, and badge them "from terminal".

---

## 4. Limit detection

### 4.1 Signal inventory

| Signal | Where | Units | Freshness | Model call? | Tag |
|---|---|---|---|---|---|
| `rate_limit_event` (stream) | stdout of a session the app drives | `utilization` & `unifiedWindows.*.utilization`: fraction (usually 0–1, **can exceed 1**); `resetsAt`: epoch s | Every response that changes status or rounded % | Rides on real turns | [R][S] |
| `result` with `is_error:true, api_error_status:429` | stdout | text | Turn end | yes | [R] (Conductor DB) |
| `assistant` frame `error:"rate_limit"` | stdout | text only, **no `quotaLimits` on the wire** (2.1.321 and 2.1.322 add the internal `api_error_params.rate_limit_info`, in none of the SDK's types; 4.2) | Turn end | yes | [R][E] |
| JSONL `quotaLimits` record | `projects/**/<sid>.jsonl` incl. `subagents/` | `resetsAt` epoch s | On hit | yes | [E] |
| `get_usage` control request | stream-json control | 0–100, ISO `resets_at` | The endpoint's reply, or the CLI's own copy of it up to 60 s old; on any failure a seed without `limits` (headers, or the ≤1 h cache; 4.3, **corrected** 2026-11-12) | **no** | [R][S][B][E] |
| `cachedUsageUtilization` in `.claude.json` | file | 0–100, ISO | Written only by `get_usage`/`/usage`, ≥60 s apart (not 5 min: **corrected** 2026-11-12, 4.3) | no | [E][S][B] |
| `GET /api/oauth/usage` | network, own token | 0–100, ISO | Live | no | [S] (not for the app, see 4.3) |
| StopFailure hook | `--settings` injection (TUI sessions) | error kind | Turn end | yes | [S] |
| statusLine stdin `rate_limits` | `--settings` injection | `used_percentage` 0–100, `resets_at` epoch s | After first response; docs name Pro/Max only (Team may lack it) | yes | [D][S] |
| Response headers `anthropic-ratelimit-unified-*` | only if proxying | fraction, epoch s | Per response | yes | [S] |

### 4.2 Reactive signals: exact shapes

**On 2.1.280, partially re-verified** [R]: `rate_limit_event` still arrives on an ordinary successful turn with the shape below, and
`SDKRateLimitEvent`, `SDKRateLimitInfo` and `SDKControlGetUsageResponse` are byte-identical between SDK 0.3.273 and 0.3.280, as is the
SDK's `USAGE_LIMIT_ERROR_PREFIXES` against the copy in `packages/shared/src/usage/classify.ts`. The **limited** path — a `rate_limit_event`
with a real block and the terminal `result {subtype:"success", is_error:true, api_error_status:429}` — could not be exercised (no account
hit a limit during the run) and stands as verified on 2.1.273.

**On 2.1.284** [S] (2026-09-29): the `rate_limit_event` schema is unchanged (`rateLimitType` six values, `overageDisabledReason` 13, the
assistant `error` enum 13), and so are the label map, the usage-limit texts, `tengu_gravel_chorus`, `CLAUDE_CODE_RETRY_WATCHDOG` and
`autoContinueAtUsageLimit`. SDK 0.3.284's `USAGE_LIMIT_ERROR_PREFIXES`, `USAGE_WARNING_PREFIXES`, `USAGE_TRANSITION_PREFIXES` and
`ORG_POLICY_LIMIT_PREFIXES` are identical to 0.3.280's in `sdk.d.ts` and byte-identical at runtime in `sdk.mjs`. One internal change:
`rateLimitGraceActive` (below). The limited path is still unexercised.

**On 2.1.292** [S] (2026-10-07): the `rate_limit_event` schema, the label map and SDK 0.3.292's `USAGE_LIMIT_ERROR_PREFIXES` are
unchanged, and so is every limit text's opening (`You've hit your ${label}…`, the builder 2.1.284 calls `Wh` and 2.1.292 `Ck`). Two text
changes, both in a text's tail or for a model other than Fable:
- **The links are `https://`** ("so terminals and apps can make them clickable", the changelog [D]):
  `https://claude.ai/settings/usage?from=cc_cli_limit_message`, and for a team or enterprise seat `https://claude.ai/admin-settings/usage`
  (2.1.284 wrote both without a scheme). In a session that is not interactive the credits sentences end "…, or manage usage credits at
  <link>, to continue." MuxCode never parses, strips or links them: the CLI's text is a limit card's tooltip and a phone row's plain text,
  and classification goes by the prefix and the label (`classify.ts`, whose tests hold the https forms).
- **A credits-only rejection names its model.** 2.1.284 wrote "You've reached your Fable limit." for every credits-only model; 2.1.292
  writes it only for the Fable family and `${model} requires usage credits.` for any other — "Opus 5.5 requires usage credits. Switch to
  another model, or manage usage credits at <link>, to continue." — which matches no SDK prefix, so MuxCode shows it as a plain error
  unless a rejected `rate_limit_event` came before it in the turn (§4.5). The SDK's docs now cite `getUsageCreditsOnlyModelRejectionContent`
  where they cited `getFableCreditsRequiredContent`. **2.1.321 and 2.1.322** [E][B] (offline, below): with the flags at their defaults
  only the Fable family is credits-only (`tengu_calm_seal`, which can list another family, is null), so the credits branch is Fable's
  alone. A credits refusal (`error.details.error_code: "credits_required"` in the 429 body) on Fable reads "Fable 5.2 requires usage
  credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue."
  (Fable 5.1 and Fable 5 likewise, by display name), and "You've reached your Fable limit. …" is the text of the Fable-window claim
  (`seven_day_overage_included`) on a Fable model. Opus 5.5, Sonnet 5.5 and Haiku 5.5 got "You've hit your limit" for the same answer;
  "Opus 5.5 requires usage credits." needs the server flag to list Opus [B]. Whether 2.1.292 already worded Fable's credits refusal by
  display name was not checked.

On 2.1.292 the limited path was still unexercised, and the subscriber no-retry rule below was not re-read; both were exercised offline
on 2.1.321 and 2.1.322 (below).

**On 2.1.321 and 2.1.322, the limited path offline** [E][B][S] (2026-11-12, §8.4's 2.1.321 → 2.1.322 pass, the first to reach it: a
made-up plaintext claude.ai login on Max, Pro, Team and Enterprise seats, a mock Messages API scripted with the unified headers the
binary parses, every server flag at its default). Every result was the same on the two binaries, and the limit code is the same but for
names [B]. It shows what the CLI does with answers the mock made up, not what the server sends. A 429 with
`anthropic-ratelimit-unified-status: rejected` and a representative claim is sent once and not retried (also with `x-should-retry:
true`), and gives one `rate_limit_event {status: "rejected", rateLimitType, resetsAt, overageStatus, overageDisabledReason,
isUsingOverage, unifiedWindows}`, then an `assistant` frame `{message: {model: "<synthetic>", …}, error: "rate_limit",
is_api_error_message: true, api_error_status: 429, api_error: "usage_limit_reached", api_error_params: {rate_limit_info}}`, then `result
{subtype: "success", is_error: true, api_error_status: 429, api_error: "usage_limit_reached", terminal_reason: "api_error"}`; `api_error`,
`api_error_params` and the record's `apiError` / `apiErrorCode` / `apiErrorParams` are internal, in none of the SDK's types [S]. The
transcript record carries `quotaLimits`, the process takes the next turn, and closing stdin after a limited last turn exits 1 (§5.4).
The same rejection again within 30 s has no event, 31 s later it has one again, and another claim gets its own: the throttle below,
seen. When a subagent meets the limit, the turn ends with a second, empty `result` (`is_error: false`, `num_turns: 0`) about 30 ms after
the limited one, and the subagent's error frame carries `agent_id` but no `api_error_status`. A served subscriber turn's event also
carries `overageEnabled` and a `status` inside each `unifiedWindows` entry whose `-status` header was sent. Two rejection texts start with
no usage-limit prefix (none of the SDK's twelve, nor the binary's own test) and come from headers only: "Usage is paused for your
organization. For help, please contact support." (in no list at all, the SDK's or the binary's; any 429 the parser reads as unified that
carries `anthropic-ratelimit-unified-overage-daily-cap-paused: true`, which wins over a credits body; the event carries `dailyCapPaused:
true`; that header alone makes a bare 429, which the CLI retries) and "This service is disabled for your org" (the one entry of the SDK's
`ORG_POLICY_LIMIT_PREFIXES`, which the binary holds too and `classify.ts` does not read; overage `rejected` with
`org_service_level_disabled` and no plan-window claim; its result has no `api_error`). What else the pass found is marked "2.1.321 and
2.1.322" below; what it means for MuxCode's classification is §4.5.

**Stream `rate_limit_event`.** Real example, work profile, `allowed`. [R]
```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1789566000,"rateLimitType":"five_hour",
 "overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,
 "unifiedWindows":{"five_hour":{"utilization":0,"resetsAt":1789566000},"seven_day":{"utilization":0.46,"resetsAt":1789754400}}},
 "uuid":"<uuid>","session_id":"<uuid>"}
```

Typed fields (`sdk.d.ts` 5255–5291) [S]:
- `status: 'allowed'|'allowed_warning'|'rejected'`
- `resetsAt?`
- `rateLimitType?: 'five_hour'|'seven_day'|'seven_day_opus'|'seven_day_sonnet'|'seven_day_overage_included'|'overage'`
- `utilization?`
- `overageStatus?`
- `overageResetsAt?`
- `overageDisabledReason?`, 13 values: `overage_not_provisioned|org_level_disabled|org_level_disabled_until|out_of_credits|seat_tier_level_disabled|member_level_disabled|seat_tier_zero_credit_limit|group_zero_credit_limit|member_zero_credit_limit|org_service_level_disabled|no_limits_configured|fetch_error|unknown`
- `isUsingOverage?`, `overageInUse?`, `surpassedThreshold?`
- `limitScope?: 'service'|'channel'|'group_pool'`
- `errorCode?: 'credits_required'`
- `canUserPurchaseCredits?`, `hasChargeableSavedPaymentMethod?`

Untyped extras [S]:
- `unifiedWindows {five_hour?, seven_day?, seven_day_overage_included?: {utilization, resetsAt}}`, containing only windows whose reset is in the future and less than 1 year away.
- `rateLimitGraceActive: true`, present only while a grace latch is active. **2.1.284** [S] no longer latches it: it follows the latest
  served main-loop or subagent response whose limiter ran, derived from the `-grace-5h-utilization` / `-grace-7d-utilization` headers, and
  a refused request's 429 is not read (`anthropic-ratelimit-unified-grace-status` is no longer parsed).
- `overagePeriodMonthly` / `overagePeriodChannel`: Slack spend telemetry, ignore.

Renames compared with JSONL: `overageScope` becomes `limitScope`, and `org_spend_cap_reached` becomes `org_level_disabled_until`. `unifiedRateLimitFallbackAvailable`, `upgradePaths` and `lowPriority*` are dropped.

When it is emitted [S]:
- When the derived limits object changes (deep equality).
- When `round(util*100)@reset` changes for the 5h, 7d or 7d_oi windows.
- For **repeat** rejections, throttled to once per 30 s per `resetsAt`, gated on flag `tengu_gravel_chorus` (default true). The first rejection goes out via the status-change path.
- **Only for claude.ai subscribers** (or a gateway).
- Its position in the stream varies: it has arrived before `system/init` and after assistant frames. [R]

A rejected event is source-derived and was not observed live: `status:"rejected"` with `rateLimitType` and `resetsAt` (seen offline on
2.1.321 and 2.1.322 [E], on a mock's answers: above). `rejected` together with `isUsingOverage:true` means the plan window is exhausted but paid extra usage is serving requests. That is **not a stop**; `isUsingOverage = status==="rejected" && overageStatus ∈ {allowed, allowed_warning}`. Both real accounts have extra usage disabled. [S][E]

**Stream `assistant` frame on a limit hit.** Real, from Conductor's DB. [R]
```json
{"type":"assistant","message":{"model":"<synthetic>","stop_reason":"stop_sequence",
 "content":[{"type":"text","text":"You've hit your session limit · resets 2:10pm (UTC)"}],"usage":{"input_tokens":0,"output_tokens":0}},
 "error":"rate_limit","request_id":"<id>","parent_tool_use_id":null,"session_id":"<uuid>","uuid":"<uuid>"}
```
There is no `quotaLimits`, camelCase `isApiErrorMessage` or `apiErrorStatus` on the wire. **Corrected.** LB **Corrected again (2.1.280 and
2.1.284)** [E]: an error `assistant` frame does carry snake_case **`is_api_error_message: true`** (seen with `error:"authentication_failed"`
in the lab). MuxCode keys on `error`, which every such frame has (`classify.ts`, the reducer), so nothing depended on its absence.

**Stream `result`.** Real: 7 such records in Conductor's DB. [R] LB
```json
{"type":"result","subtype":"success","is_error":true,"api_error_status":429,
 "result":"You've hit your session limit · resets 2:10pm (UTC)","stop_reason":"stop_sequence","terminal_reason":"api_error", …}
```
- It is **not** an `error_*` subtype.
- `terminal_reason:"blocking_limit"` means context or prompt too long, not usage.
- If the error text is in an internal set (e.g. `No response requested.`), `result` is `""`. [S]

**JSONL record.** Real, redacted. [E] LB
```json
{"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","apiErrorStatus":429,"requestId":"req_…",
 "message":{"model":"<synthetic>","stop_reason":"stop_sequence","usage":{"input_tokens":0,"output_tokens":0},
   "content":[{"type":"text","text":"You've hit your monthly spend limit · raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your session limit resets 2pm (UTC)"}]},
 "quotaLimits":{"status":"rejected","resetsAt":1789477200,"unifiedRateLimitFallbackAvailable":false,"rateLimitType":"five_hour",
   "overageStatus":"rejected","overageDisabledReason":"org_level_disabled_until","isUsingOverage":false},
 "entrypoint":"claude-desktop","sessionId":"…","version":"2.1.270","cwd":"<REDACTED>"}
```
- Optional `quotaLimits` keys: `upgradePaths:["upgrade_plan"]`, `lowPriorityOffer:"control"`, `lowPriorityRetryAfterSeconds:20`, `lowPriorityMaxWaitSeconds:1200`. The source can also add `overageResetsAt`, `overageScope`, `overageInUse`, `errorCode` and more.
- `quotaLimits` is present from about 2.1.247 onward. It is absent in 2.1.219–2.1.233.
- It is also absent in the **"Fable limit"** variant (`rateLimitType seven_day_overage_included`, not credits_required). That variant has `errorDetails: "429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",…}}"` instead.
- Counts:
  - Top-level transcripts: 830 unique rate_limit records, 709 with `quotaLimits`, all `status:"rejected"`.
  - 666 of 839 raw records sit in `subagents/**/agent-*.jsonl`. Watch those files too.
  - 9 records are duplicated across files. **Dedupe by uuid**, and by `(accountUuid, rateLimitType, resetsAt)`.
- `unifiedRateLimitFallbackAvailable` was true on 89 of 709 records, all `seven_day`. Its meaning is unknown.

**Limit texts are not reliable for classification.** [E]
- "You've hit your monthly spend limit …" appears with both `five_hour` (139) and `seven_day` (135).
- "weekly limit" texts also appear with `out_of_credits`.
- Seen variants: `You've hit your session limit · resets 3pm (UTC)`, `… your weekly limit resets Sep 14 at 9pm (…)`, `You've hit your weekly limit · resets Aug 10 at 9pm (…)`, `You've reached your Fable limit. Switch to another model, or manage usage credits at …`. On 2.1.292 the links in them read `https://claude.ai/…` [S].
- The legacy formats `Claude AI usage limit reached|<epoch>` and `5-hour limit reached` exist nowhere.
- **Since 2.1.312** the `five_hour` label is "5-hour limit" (`You've hit your 5-hour limit · resets …`; the changelog, and the 2.1.316 and 2.1.319 binaries' map [S]); `classify.ts` matches both, as older CLIs and transcripts keep the old one. The other labels are unchanged.
- Label map `o$` until then: `five_hour` → "session limit", `seven_day` → "weekly limit", `seven_day_opus` → "Opus limit", `seven_day_sonnet` → "Sonnet limit", `seven_day_overage_included` → "Fable limit", `overage` → "usage credit limit".
- **2.1.321 and 2.1.322** [E][B] (offline, above): the `seven_day_sonnet` label depends on the plan — "You've hit your Sonnet limit" on
  Max, "You've hit your weekly limit" on Pro — so with no event (a repeat) MuxCode reads a Pro seat's Sonnet block as `seven_day` /
  account. A plan-window rejection with overage `rejected` and no reason reads "You've hit your limit · resets …", naming no window,
  for which the text alone gives kind `unknown`.

**SDK prefix constants.** [S]
- `USAGE_LIMIT_ERROR_PREFIXES`: `"You've hit your"`, `"You've reached your"`, `"You're out of usage credits"`, `"Your org is out of usage · add funds to continue"`, `"Your org is out of usage · contact your admin"`, `"Your seat type doesn't include usage credits"`, `"Your seat type doesn't include usage"`, `"Your usage allocation has been disabled by your admin"`, `"Your group's usage limit is set to $0"`, `"Fable 5 requires usage credits"`, `"You're out of extra usage"`, `"Your seat type doesn't include extra usage"`.
  - Caveat: "You've hit your" also matches team shared-budget denials.
  - Caveat: the CLI builds `${model} requires usage credits.`, so other model names won't match. On 2.1.292 every credits-only model but
    the Fable family gets that sentence (above), so it is no longer rare. On 2.1.321 and 2.1.322 at the default flags it is the Fable
    family's own sentence ("Fable 5.2 requires usage credits.", "Fable 5.1 …"), which of the twelve only `"Fable 5 requires usage
    credits"` matches, and only for Fable 5; the binary's own test is the twelve or `/^(?:Fable|Haiku|Mythos|Opus|Sonnet)(?: [^·\n]{1,40})?
    requires usage credits\./` [B][E] (§4.5).
- `USAGE_WARNING_PREFIXES`: `"You've used"`, `"You're close to"`.
- `USAGE_TRANSITION_PREFIXES` has **7** entries (0.3.321 and 0.3.322 [S]; **corrected** 2026-11-12, this said 6): `"You're now using
  usage credits"`, `"You're now using your usage allocation"`, `"Now using your usage allocation"`, `"Now using usage credits"`, `"Now
  using credits"`, `"You're now using extra usage"`, `"Now using extra usage"`.
- `ORG_POLICY_LIMIT_PREFIXES`: `"This service is disabled for your org"`.

**False positives.** `error:"rate_limit"` does **not** always mean a usage limit. [S] LB
- `API Error: Server is temporarily limiting requests (not your usage limit) · …` (transient). On 2.1.321 and 2.1.322 [E] it is also what
  a `credits_required` body with no unified header gets on Opus, Sonnet and Haiku, behind a rejected `errorCode: credits_required`
  event from which MuxCode takes a billing block (§4.5).
- `API Error: Request rejected (429) · …`
- `Opus is experiencing high load, please use /model to switch to Sonnet`, and the Fable variant
- `API Error: Usage credits required for 1M context · …`
- Per-model block overrides
- `No response requested.`
- A raw server message when only an overage-disabled-reason header is present. On 2.1.321 and 2.1.322 [E] it still comes with a rejected
  `rate_limit_event` (only that reason in it), so MuxCode blocks the account from the event (unknown / account) and reads a repeat as
  transient.

**Retries.** [S] LB
- A subscriber usage-limit 429 is not retried: no `system/api_retry` frame, immediate error (seen offline on 2.1.321 and 2.1.322 [E]: 240
  such turns on Max, Pro and Team, each sent once; only a "bare" 429, with no claim, overage status or reason header, is retried as
  transient [B][E]). **Exceptions:**
  - `subscriptionType === "enterprise"` retries. **2.1.321 and 2.1.322** [E]: only when `retry-after` is absent (backoff, about 0.6 s
    and 1.2 s) or at most 60 s (one `api_retry` of exactly that delay); at 61 s, or the time to the reset, it is not retried and ends as on
    Max. A retry delay over 60 s is given up [B].
  - `CLAUDE_CODE_RETRY_WATCHDOG` sleeps until `anthropic-ratelimit-unified-reset`, capped at 6 h.
  - An `x-should-retry:false` header forces no retry.
  - Fast mode turns itself off and loops.
- credits_required and spend-cap reasons never retry.
- **One retry budget per model call** [D]. 2.1.285 stopped a request whose streaming kept failing from being retried up to 21 times: the
  non-streaming fallback shares the request's budget. 2.1.286 made one limit cover a whole model call, so with the default settings a
  failing call sends at most 14 requests. This shortens only the transient 429/529/5xx retries (`system/api_retry`), which MuxCode already
  treats as transient (`classifyResultFrame`); the usage-limit 429 above is not retried at all [S, 2.1.284; not re-read on 2.1.292].
  2.1.292's `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` (a longer backoff base for 529) is a `CLAUDE*` variable `buildChildEnv` drops.
- Approaching-limit warnings are **not** written to JSONL. Flag-gated wrap-up hints (`usageLimitNote:"wrap_up"|"release"`) exist but are off by default.
- **Behaviour of the process after a hit:**
  - `-p` single-prompt mode exits after the error result. Its exit code is 1 (2.1.321 and 2.1.322 [E], offline: 1 after a usage-limited
    turn, 0 after an answered one).
  - stream-json input mode stays alive; the app must stop sending turns.
  - Interactive sessions with `autoContinueAtUsageLimit` wait for the reset.

**StopFailure hook** (for embedded TUI sessions). [S]
- Input: `{hook_event_name:"StopFailure", error:"rate_limit", error_details?, last_assistant_message?}`.
- The matcher is the error kind.
- Inject it with `--settings '{"hooks":{"StopFailure":[{"matcher":"rate_limit","hooks":[{"type":"command","command":"<helper>"}]}]},"autoContinueAtUsageLimit":false}'`. [I on merge semantics]

### 4.3 Proactive signals

**`get_usage` over the control protocol.** This is the primary proactive source. [R][S] LB **2.1.284, signed out** [E]: `get_usage
{skip_behaviors:true}` answers `{session:{…}, subscription_type:null, rate_limits_available:false, rate_limits:null, behaviors:null}`, as on
2.1.280. **2.1.284, real accounts** [R] (2026-09-30, `tests/live/realSetup.test.ts` run on its own under `MUXCODE_LIVE=1`, the header;
a Max account and a Team seat): MuxCode read three windows from each — the 5-hour session, the week and a per-model "Fable weekly" — and
neither probe failed; the shape below was not diffed field by field again.

Request: `{"type":"control_request","request_id":"u1","request":{"subtype":"get_usage","skip_behaviors":true}}`. It works right after `initialize`, before any user message.

Response (real, default profile, trimmed):
```json
{"subscription_type":"max","rate_limits_available":true,
 "rate_limits":{
   "five_hour":{"utilization":3,"resets_at":"2026-09-16T13:30:00.355841+00:00","limit_dollars":null,"used_dollars":null,"remaining_dollars":null,"locked_reason":null},
   "seven_day":{"utilization":70,"resets_at":"2026-09-17T09:00:00.355860+00:00", …},
   "seven_day_oauth_apps":null,"seven_day_opus":null,"seven_day_sonnet":null,
   "model_scoped":[{"display_name":"Fable","utilization":23,"resets_at":"…"}],
   "limits":[{"kind":"session","group":"session","percent":3,"severity":"normal","resets_at":"…","scope":null,"is_active":false},
             {"kind":"weekly_all","group":"weekly","percent":70,"severity":"normal","resets_at":"…","scope":null,"is_active":true},
             {"kind":"weekly_scoped","group":"weekly","percent":23,"severity":"normal","resets_at":"…","scope":{"model":{"id":null,"display_name":"Fable"},"surface":null},"is_active":false}],
   "extra_usage":{"is_enabled":false,"monthly_limit":null,"used_credits":null,"utilization":null,"currency":null, …},
   "spend":{…},"seven_day_breakdown":{"as_of":"…","window_started_at":"…","rows":[{"key":"claude_code","display_name":"…","percent":…}]},
   "member_dashboard_available":false, "…codename keys…":null},
 "session":{"total_cost_usd":0,"model_usage":{}, …},"behaviors":null}
```

- Work profile at the same time: `subscription_type:"team"`, `five_hour {utilization:0, resets_at:null}` (later a timestamp), `seven_day 46`.
- `rate_limits_available` is false for API-key, Bedrock or Vertex auth, or when the token lacks the profile scope.
- **Server resolution** [S]:
  - It tries a live `GET /api/oauth/usage` (refresh-if-needed first; on 401, force refresh and retry once).
  - On failure (HTTP 429 or an in-band `{error:{type:"rate_limit_error"}}`), it returns "seeded" data from that process's response headers, else from the persisted cache if it is under 1 h old. **An answer can be stale.**
  - **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [B][E] (a made-up claude.ai `max` login; the usage endpoint played by a loopback
    stand-in that ends TLS for `api.anthropic.com`, reached through the CLI's own `HTTPS_PROXY`, since `ANTHROPIC_BASE_URL` does not move
    it; 69 answer pairs, equal on both, and the code equal but for names). A subscriber's `get_usage` answers from one of four places.
    (1) Its **saved copy** of the endpoint's last reply (`cachedUsageUtilization`, which any process of the profile may have written), when
    that copy is under 60 s old, is of this account and no rate-limit header of this process is newer: the endpoint is not asked (debug
    line `Usage read answered from a snapshot Ns old; endpoint not asked`). (2) The endpoint, with a 5 s limit; a 2xx usage body is passed
    on whole. (3) When that fails — **any** failure: no route, a refused or cut connection, no answer in 5 s, HTTP 500, 429, 403 or 401, or
    a 200 whose body is an error — a **seed**: this process's rate-limit headers if it has had a served turn (only `five_hour` and
    `seven_day`, no Fable window), else the persisted copy up to 1 h old. (4) `rate_limits: null` with no seed (a copy over 1 h old, of
    another account or dated ahead), and for an empty 200 body. `rate_limits_available` stays true through every failure. A failure is
    remembered in the process **per bearer** (flag `tengu_federated_robin`, default on): a 401, or a 403 with an API-shaped error body,
    for 3,600 s; a 429 or any other 403 for its `retry-after`, else 300 s, at most 3,600 s; meanwhile the endpoint is not asked and the
    answer is the failure's. A 500 is not remembered, and a new process asks again. On a 401 the CLI tried one token refresh, which the lab
    refused, then did not ask the endpoint again and left the credentials unchanged [E]; a refresh that succeeds was not run.
  - **A seeded answer has no `limits` key** [B][E] (46 seeded answers, and the binary's builder: `if(m!==null&&o?.status==="seeded")
    {let{limits:l,...R}=m;f=R}`): the persisted body with that one key removed, or, from headers, `five_hour` and `seven_day` alone. It is
    never `limits: null`, which `get_usage` answers only when the endpoint's own body says so. So `Array.isArray(rate_limits.limits)` is the
    sign of the endpoint's reply or its saved copy, which nothing in the answer tells apart. The SDK's "null too while the usage fetch is
    failing" is `SDKUsageReport.rate_limits.limits`'s, the `/usage` twin's (below), not `SDKControlGetUsageResponse`'s [S].
- **Side effects:**
  - It writes `cachedUsageUtilization` when the last write was ≥5 min ago and `accountUuid` matches. **Corrected (2026-11-12, 2.1.321
    and 2.1.322)** [B][E]: when the last write for this account is **60 s** old or more, not 5 minutes (not rewritten 3 s and 59.5 s after
    a write, rewritten 62.6 to 65.4 s after one). Only an endpoint reply writes it; a seeded or failed answer writes nothing. A copy of
    another `accountUuid`, or of none, is deleted when `get_usage` reads it, and one dated ahead is ignored. `fetchedAtMs` is stamped in
    the locked write of `.claude.json`, after the reply and after the answer: 2 to 401 ms later in the lab's runs [E], and by the code up
    to the 5 s request limit plus the wait for the lock, about 1.5 s in a process's first 30 s and about 20 s at most after that [B]. So a
    saved copy's figures can be older than its stamp, and an answer from it more than 60 s older than the probe that got it (MuxCode
    allows 90 s, §4.5).
  - It refreshes the OAuth token through the CLI's own locks, which is safe.
- `skip_behaviors:true` skips a 7-day local transcript scan. Conductor omits it and pays for that scan.
- The SDK exposes this as `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors:true})`.

**`cachedUsageUtilization`.** Zero-network fallback. [E][S] LB
- Shape: `{fetchedAtMs, accountUuid, utilization:<full /api/oauth/usage body>}`.
- The only writer is `HEr()`, reached from `get_usage` or `/usage`. **Normal turns never refresh it. Corrected.** An idle profile's cache can be arbitrarily stale.
  On 2.1.321 and 2.1.322 one function writes it, from one place: the resolver that `get_usage`, `/usage`, the terminal's usage screen
  and a feature-gated promo-credit timer all use [B; the last two not run]; a served model turn did not write it [E].
- The CLI trusts it for up to 1 h as a fallback seed, and wipes it on an `accountUuid` mismatch. Under 60 s old it is also answered
  as is, without asking the endpoint (2.1.321 and 2.1.322 [B][E], above).
- App rule: use it only if `accountUuid == oauthAccount.accountUuid`, and label it with its age.

**Body quirks.** [E][S]
- `utilization` may be null.
- `resets_at` sometimes lacks microseconds, e.g. `2026-09-18T18:00:00+00:00`.
- A 0% window may or may not have a reset time.
- `is_active` does not mean "window started".
- **2.1.280 shape change** [R]: every `limits[]` row now carries `severity` (string) and `is_active` (boolean) — the SDK type went from
  `severity?: string | null` / `is_active?: boolean | null` to required, and the live rows match. Row kinds seen: `session`, `weekly_all`,
  `weekly_scoped` (the scoped row carrying `scope.{model,surface}`). `extra_usage` gained `credits_ever_enabled`, `daily`, `weekly`,
  `decimal_places`, `disabled_reason`, `spend_limit_reached` and `user_disabled`. Everything else is unchanged: the top-level keys are still
  `subscription_type, rate_limits_available, rate_limits, session, behaviors`, the windows still carry `five_hour`, `seven_day`,
  `seven_day_opus`, `seven_day_sonnet`, `seven_day_oauth_apps`, `seven_day_breakdown`, `model_scoped`, `limits[]`, `extra_usage` and
  `spend`, and the rotating codename keys still come and go. `packages/shared/src/protocol.ts` already decodes all of this leniently, so
  no app change was needed. The SDK also now documents `usage_report.rate_limits.limits` as **null while the usage fetch is failing**,
  instead of holding a row the CLI synthesized from rate-limit response headers — an empty list and a null are different answers. [S]
  That is `usage_report`'s, the twin of `/usage` (`limits: answer.limits ?? null` [B]; seen on 2.1.321 and 2.1.322 with HTTP 500 and a
  10-minute copy, and when the reply has no rows [E]), not `get_usage`'s: in the same session `get_usage` answered without the key
  (above). MuxCode's early-reset rule read it as `get_usage`'s until the 2.1.322 pin (§4.5).
- Window objects carry `limit_dollars, used_dollars, remaining_dollars, locked_reason`.
- Codename top-level keys come and go: `nimbus_quill`, `tangelo`, `cinder_cove`, … Decode leniently.

**`GET https://api.anthropic.com/api/oauth/usage`.** [S]
- Headers: `Authorization: Bearer`, `anthropic-beta: oauth-2025-04-20`, `Content-Type: application/json`.
- The CLI sends UA `claude-cli/2.1.273 (external, <entrypoint>[, agent-sdk/x][, client-app/x])` with a 5 s timeout.
- The CLI requires the `user:profile` scope.
- Variants: `?at_wall=1&skip_spend=1` and `?cedar_ember=1&skip_spend=1`.
- A third-party menu-bar client uses UA `claude-code/<ver>` and reports that a wrong UA returns persistent 429s.
- **The app should not call this with CLI tokens.** That means reading secrets, and it risks refresh races. Use `get_usage` instead (policy, 8.2).

**Client-side warning logic.** [S] Useful to mirror.
- A header status of `allowed_warning` is normalized to `allowed`, then re-derived from `*-surpassed-threshold` headers or time-weighted thresholds:
  - 5h: util ≥ 0.9 while ≤ 72% of the window has elapsed.
  - 7d: 0.75 at 60%, 0.5 at 35%, 0.25 at 15%.
- Warnings are hidden below 0.7.
- A wrap-up hint fires at 5h ≥ 0.95. For `default_claude_max_5x` it is 0.99; for `default_claude_max_20x`, 0.9975.

**Headers the CLI parses** (only relevant if proxying). [S]
- `anthropic-ratelimit-unified-{status,reset,fallback,representative-claim,overage-status,overage-reset,overage-disabled-reason,overage-scope,overage-in-use,upgrade-paths,overage-period-monthly-utilization,overage-period-channel-utilization}`
- `-{5h,7d,7d_oi,overage}-{utilization,reset,surpassed-threshold}`
- `-grace-{status,5h-utilization,7d-utilization}` (2.1.284 no longer reads `-grace-status`)
- `-slow-{retry-after,max-wait,budget-utilization,budget-reset,offer,status}`

The CLI can also probe quota with a `max_tokens:1` request (`content:"quota"`). That is a real model call; **don't use it.** [S]

### 4.4 Normalization on ingest

| Source | utilization | reset |
|---|---|---|
| `rate_limit_event.rate_limit_info.utilization`, `unifiedWindows.*.utilization`, headers | ×100 (may exceed 100) | epoch s |
| `get_usage`, `cachedUsageUtilization`, `/api/oauth/usage` windows, `limits[].percent` | as-is (0–100, nullable) | ISO-8601, with or without 6-digit fractions, `+00:00` → epoch s |
| statusLine `used_percentage` | as-is | epoch s |
| JSONL `quotaLimits.resetsAt` | n/a | epoch s |

Swift: `ISO8601DateFormatter` with `.withFractionalSeconds` may reject microseconds. Use a tolerant parser that truncates the fraction (7.2).

### 4.5 Classification

```text
state per account (key accountUuid):
  windows[five_hour|seven_day|seven_day_opus|seven_day_sonnet|seven_day_overage_included|model_scoped:<name>] =
      {usedPct, resetsAt?, observedAt, source: live|get_usage|cache|jsonl}
  blocked? = {kind, resetsAt, scope: account|model|billing, observedAt}

on rate_limit_event(i):
  for (k,w) in i.unifiedWindows ?? {}: upsert(k, w.utilization*100, w.resetsAt, live)
  if i.status=="rejected" && !i.isUsingOverage: block(i.rateLimitType ?? "unknown", i.resetsAt)
  elif i.status=="rejected" && i.isUsingOverage: flag "billing via extra usage"
  elif i.status=="allowed_warning" || i.rateLimitGraceActive: warn(i.rateLimitType, i.utilization, i.resetsAt)

on result(r):
  if r.is_error && r.api_error_status==429:
     if last rate_limit_event rejected within this turn -> already blocked (use its type/reset)
     elif startsWithAny(r.result, USAGE_LIMIT_ERROR_PREFIXES) && !r.result.hasPrefix("API Error:"):
          block(parseTypeFromText(r.result) ?? "unknown", resetsAt: nil)  -> immediately run get_usage on this account
     else: transient/throttle -> do not switch

on jsonl assistant record (tailing, incl. subagents/, dedupe by uuid):
  if isApiErrorMessage && error=="rate_limit":
     if quotaLimits?.status=="rejected" && !quotaLimits.isUsingOverage: block(quotaLimits.rateLimitType, quotaLimits.resetsAt)
     elif text startsWith "You've reached your Fable" -> block("seven_day_overage_included", nil)   // no quotaLimits
     elif text startsWith "API Error:" -> ignore
     elif startsWithAny(text, USAGE_LIMIT_ERROR_PREFIXES) -> block(parseTypeFromText(text), nil)

scope(kind):  five_hour, seven_day                                   -> account-blocking
              seven_day_opus, seven_day_sonnet, seven_day_overage_included, model_scoped -> model-blocking
                  (offer "switch model on this account" alongside "switch account")
              overage / credits errors / ORG_POLICY prefixes          -> billing/policy block (no auto-switch)
clear block when now >= resetsAt; re-poll get_usage at resetsAt + 60 s
clear block early when a fresh, trusted reading shows its window < 100 %   // 2026-11-11, below
```

**Early reset (2026-11-11).** [I] An early reset — the owner spending a usage-limit reset credit on an exhausted window — is picked up by a
fresh reading: no event reaches an account that runs nothing (or whose session is limited), so a stored block would otherwise stand until
its old `resetsAt`, days away for `seven_day`. MuxCode lifts an account- or model-scoped block when a fresh, trusted reading shows the
block's own window (same key; `unknown` = every five_hour / seven_day window present) with utilization below 100; a missing window keeps it,
and billing/policy blocks are never lifted this way. Because `get_usage` may answer with seeded data (4.3: response headers, or the
persisted cache up to 1 h old) or from its saved copy of a reply up to 60 s old, a reading counts only when the probe did not fail, is
not the stale identical case (4.7) and carries a `rate_limits.limits` array (only the endpoint's reply, or the CLI's copy of one, has
it); it dates from 90 s (`USAGE_SNAPSHOT_MAX_AGE_MS`) before its probe started, or from the start of the first probe that read the same
numbers when that is earlier (live data in between notwithstanding), and lifts only a block observed no later than that. **Corrected
(2026-11-12, 2.1.321 and 2.1.322)** [E][B]: until the 2.1.322 pin the rule took `rate_limits.limits: null` as the fetch-failed sign and
dated a reading from its probe's start. No seeded answer has that value (the key is absent, 4.3), so fed through MuxCode's
`UsageMonitor` every one of the lab's 46 seeded answers lifted a `seven_day` and a `five_hour` block. 90 s covers the copy's 60 s, the
5 s request limit and one write's wait for the config lock, about 20 s at most (4.3); 60 s, which the lab first proposed, is too short. A
write that also queued behind earlier writes of its process can be stamped later still [B], which no margin covers: that case is left to
the 30-minute guard below. Whether the
real endpoint always sends `limits` as an array, which the rule needs in order to lift at all, rests on 2.1.280's [R] shape (4.3) and was
not measured again (§8.4). A block a reading lifted that the server sets again within 30 min is no longer lifted by readings until its reset or
a live `allowed` event. Nothing requires the window's `resets_at` to change: a reset credit keeps it (below).

[E] 2026-11-11, owner's accounts: a spent reset credit keeps `resets_at` and zeroes utilization. Right after spending reset credits, the
CLI's `cachedUsageUtilization` (4.3) read `seven_day` utilization 0 with `resets_at` `2026-11-16T20:00:00+00:00`, and utilization 5 with
`resets_at` `2026-11-16T13:00:00.111541+00:00`: exactly the reset times of the stored `seven_day` blocks. So the lift goes by utilization
alone; a reading equal to one made before the block (same numbers, same reset) is what keeps it.

**Texts the classification misses, 2.1.321 and 2.1.322** [E][B][S] (2026-11-12, offline on the mock's answers, 4.2; `classify.ts` fed
every frame and record in the order SessionManager reads them; the same on both binaries). Open for the owner (ARCHITECTURE §9.81):
- **A credits-only refusal.** "Fable 5.2 requires usage credits. …" (and the 5.1 form) matches no SDK prefix. With the turn's event
  (`rejected`, `errorCode: "credits_required"`, no `rateLimitType` or `resetsAt`) it is a block of kind `unknown`, scope `billing`, no
  reset, which MuxCode applies to every model for 24 h (`UsageMonitor`'s expiry and `rank.ts`, read in the code), though at the default
  flags only the Fable family needs the credits and the text says "Switch to another model". A repeat within 30 s has no event and reads
  `transient`, and the transcript record (no `quotaLimits`) gives nothing, so the Claude terminal's tail, which reads only the transcript
  (`TerminalManager`, read in the code, not run), never blocks it, the first refusal included. "Fable 5 requires usage credits" alone
  matches a prefix (`seven_day_overage_included` / billing). Reading the text as a limit text alone would carry the every-model block to
  the terminal path, so the fix needs a decision on how a credits-only refusal is scoped: the refused model's family, not the account.
  The frames and records carry `api_error_code` / `apiErrorCode: "credits_required"` on every refusal, the repeat included, but those
  fields are internal (4.2).
- **The paused and org-service texts** ("Usage is paused for your organization. …", "This service is disabled for your org") are in no
  list `classify.ts` holds. They are blocked through their event and through their transcript record's `quotaLimits` — the paused text
  as `five_hour` / account until the 5-hour reset, a policy stop read as a plan window that lifts at its reset; the org-service text as
  billing with the claim `overage`, account without — and a repeat's `result` reads `transient`.

### 4.6 Ranking accounts by headroom

```text
inputs: candidate accounts (logged in, not auth-failed, != current), session model family, now, H = 60 min

relevant(a) = [five_hour, seven_day] + model-scoped weekly window for the session's model (if present)
for each window w in relevant(a):
    used = (w.resetsAt != nil && w.resetsAt <= now) ? 0 : (w.usedPct ?? unknown)   // expired window = fresh
    if w.resetsAt == nil && used == 0 -> used = 0   // "window not started"
headroomNow(a) = min over relevant windows of (100 - used)           // unknown -> treat as stale, see below
blockedUntil(a) = max resetsAt over relevant windows with used >= 98 or an active block

eligible  = headroomNow >= 5 && data age <= 15 min (else refresh via get_usage first, then re-rank)
score(a)  = headroomNow(a) * tierWeight(a)                            // tierWeight default 1.0, user-configurable
            (percentages are not comparable across tiers: Max 20x vs Team "default_team" with a 5x seat)
order     = score desc; ties (|Δ| < 3 points) broken by:
            1. sooner seven_day reset first (use capacity that would otherwise expire)
            2. per-project default account
            3. fresher data
            4. extra usage disabled (no surprise billing)
ineligible accounts are listed as "available at <blockedUntil>" (if blockedUntil <= now + H, show "soon")
```

UI text:
- "resets in 2h 13m · 3:00 PM" within 24 h; "Thu 9:00 PM" beyond that.
- "window not started" when the reset is null and usage is 0.
- Always show the source and age ("live", "checked 4m ago").

### 4.7 Polling policy

- **Active account:** rely on `rate_limit_event`. No polling.
- **Idle accounts:** `get_usage` probe every 10 min, never less than 3 min apart per account. When the active account hits `allowed_warning`, or ≥80% on 5h, or ≥90% on 7d, poll the top two candidates every 3 min.
- **On a limit card:** refresh all candidates whose data is more than 60 s old, in parallel. Each probe takes about 0.2 s to initialize, plus a network round trip.
- **On a probe failure or rate limit:** double the interval up to 30 min and serve the last-known value with its age. `get_usage` may return seeded data silently, but without its `limits` key (4.3, 2.1.321 and 2.1.322): an answer with no `limits` array cannot be taken for a fresh reading (an endpoint reply that sent none would lack one too, 4.3). If `resets_at` and values are identical across many polls, treat the data as possibly stale. [I]
- **After a reset:** re-poll at `resetsAt + 60 s`.
- **While limited** (2026-11-11): a Claude account holding an account or model block is polled on the idle interval even while a
  session holds it (a limited session gets no `rate_limit_event`), so an early reset (4.5) shows within one interval; the account's
  Refresh in the app also re-reads usage at once.
- **Probe process hygiene:**
  - Use a fixed probe cwd, e.g. `~/Library/Application Support/ClaudeHarness/probe`.
  - An initialize-only probe created no transcript or slug dir. [R]
  - Consider `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` so probes don't start MCP servers. Untested whether that affects `get_usage`. [I]

### 4.8 Settings and env traps for limit handling

- **Scrub `CLAUDE_CODE_RETRY_WATCHDOG`.** It turns limit hits into sleeps of up to 6 h. [S]
- **Enterprise subscriptions retry usage 429s.** Detect `subscriptionType:"enterprise"` and apply a timeout. [S] (2.1.321 and 2.1.322 [E]:
  only with `retry-after` absent or at most 60 s, §4.2.)
- **Set `autoContinueAtUsageLimit:false`** in injected settings for any TUI session the app hosts, so the session stops instead of waiting. [S][D]
- **Low-priority continuation:** an experimental `/low-priority` ("Continue now at lower priority · uses your weekly limit"), flag `tengu_toasty_breeze`, may make some 5h rejections non-terminal. Treat `quotaLimits.lowPriorityOffer` as informational. [S][E]

---

## 5. Driving sessions from a GUI

### 5.1 Integration surface and binary

- **The integration surface is the stream-json control protocol.** `@anthropic-ai/claude-agent-sdk` (0.3.273, 0.3.280, 0.3.284, 0.3.292, and 0.3.322 as pinned now) is a wrapper around it (`ProcessTransport` + `Query`). [S][R]
- **The SDK ships the CLI as a native binary** in platform optionalDependencies (`@anthropic-ai/claude-agent-sdk-{darwin-arm64,darwin-x64,linux-*,win32-*}`). There is no `cli.js`.
  - `manifest.json` carries sha256 and size for all 8 binaries.
  - `sdkCompat.testedWrapperVersions` lists 0.3.233–0.3.272; 0.3.273 itself is not listed (read on 0.3.273; not re-read on 0.3.280). [E]
    On 0.3.284 it runs 0.3.245–0.3.282 with gaps; 0.3.283 and 0.3.284 are not listed. [E]
    On 0.3.292 it is 26 entries, 0.3.251–0.3.285 with gaps, beside `harnessSchema: 1`; 0.3.286 to 0.3.292 are not listed. MuxCode's
    wrapper is its own (`ClaudeProcess`), so the list says nothing about it. [E]
    On 0.3.321 it runs 0.3.287–0.3.319 without 0.3.297, 0.3.298, 0.3.313 or 0.3.321 itself; on 0.3.322 it is 30 entries, 0.3.288–0.3.321,
    without 0.3.297, 0.3.298, 0.3.313, 0.3.320 and 0.3.322 itself (`manifest.zst.json` holds the same `sdkCompat`). The words
    `testedWrapperVersions`, `sdkCompat` and `harnessSchema` are in no SDK file but the manifests and in neither binary, so nothing that
    ships reads the list. [S][B]
  - The manifest also carries `manifestSignatureEnforcement: "flag"` and a `modsCommit` beside `commit` (0.3.284 and 0.3.292 alike).
    MuxCode checks the binary's sha256 and size against it by hand at each pin move (§8.4 item 6), not at run time. [E]
    **Corrected (2026-11-12)** [S]: 0.3.321's and 0.3.322's `manifest.json` and `manifest.zst.json` have six top-level keys (`version`,
    `manifestSignatureEnforcement`, `commit`, `buildDate`, `platforms`, `sdkCompat`) and **no `modsCommit`**. The binary embeds the
    manifest's `commit` but not its `buildDate` [B].
- **Resolution without `pathToClaudeCodeExecutable`:** `createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude")`, which must also exist on disk. On failure it throws `Native CLI binary for <platform>-<arch> not found. Reinstall … without --omit=optional, or set options.pathToClaudeCodeExecutable.` [S][E]
- **How the SDK launches a path:** a path not ending in `.js/.mjs/.ts/.tsx/.jsx` is spawned directly. `executableArgs` are still put in front of the CLI args. [E]
- **The SDK spawns without `-p`.** Captured argv [R]:
  - Chat with approvals: `--output-format stream-json --verbose --input-format stream-json --model haiku --permission-prompt-tool stdio --permission-mode default --include-partial-messages`
  - Resume without approvals: `--output-format stream-json --verbose --input-format stream-json --model haiku --resume=<sid> --permission-mode default`

### 5.2 SDK options that matter, and the traps

| Option | Wire effect | Guidance | Tag |
|---|---|---|---|
| `env` | **Replaces** the child env (no `PATH`/`HOME` unless you include them). Then adds `CLAUDE_CODE_ENTRYPOINT=sdk-ts` only if absent (an inherited `cli` stays), `CLAUDE_AGENT_SDK_VERSION`; deletes `NODE_OPTIONS`, `DEBUG` (`DEBUG="1"` if `DEBUG_CLAUDE_AGENT_SDK` truthy). With no `env` option it strips `CLAUDE_CODE_QUESTION_EXTENDED`/`_OPTIONAL_DESCRIPTIONS`. `query()` also sets `process.env.CLAUDE_AGENT_SDK_VERSION` **in the host**. 0.3.284 also adds `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` when absent (§5.3) [S]. | Build the full env (1.5) | [E] |
| `systemPrompt` | Sent in `initialize`. **Unset → `systemPrompt:[""]` (empty; replaces Claude Code's prompt).** Preset → no `systemPrompt` key (+`appendSystemPrompt`, `excludeDynamicSections`, `systemPromptSnapshot`). String → `[string]`, and sets `omitGitStatus`. Persisted in `prompt_snapshot` and reused on resume. | Always `{type:'preset', preset:'claude_code'}` | [R][E] |
| `permissionMode` | `--permission-mode` **always passed, default `default`** (except undocumented `resolvePermissionModeInCli`). A profile's `permissions.defaultMode` is likely ignored [I]. **0.3.292's docs**: when omitted, Claude Code picks the starting mode as it does for `claude -p` — the loaded settings' `permissions.defaultMode`, else `auto` where that is the default (`default` where auto mode is unavailable); since 2.1.285 `claude -p` on a third-party provider or with telemetry off starts in auto mode with no mode configured [D], and a 2.1.292 lab start without the flag went through `auto` [E]. An explicit flag always wins (§5.9) | Pass explicitly (MuxCode does on every session and terminal spawn) | [E][S] |
| `canUseTool` | `--permission-prompt-tool stdio`; throws if `permissionPromptToolName` also set. Without it, "ask" decisions are denied (`system/permission_denied`, best-effort; `result.permission_denials`, authoritative). | Required for approval UI | [R] |
| `settingSources` | Omitted → flag not passed → all sources load. `[]` isolates; `'project'` needed for CLAUDE.md. | Leave default so the account's profile config applies | [S] |
| `resume` / `continue` / `forkSession` / `sessionId` / `resumeSessionAt` / `resumeDropsTurn` | `--resume=`, `--continue`, `--fork-session`, `--session-id=`, `--resume-session-at=`, `--resume-drops-turn=` | `sessionId` with resume requires `forkSession` | [E][S] |
| `persistSession:false` | `--no-session-persistence` | Probes (not needed for initialize-only) | [S] |
| `model` / `fallbackModel` | `--model` / `--fallback-model` (throws if equal) | Always explicit on resume | [S] |
| `includePartialMessages` / `includeHookEvents` | `--include-partial-messages` / `--include-hook-events` | Streaming UI | [R] |
| `thinking` | adaptive or enabled-without-budget → `--thinking adaptive`; `budgetTokens` → `--max-thinking-tokens N`; disabled → `--thinking disabled`; `display` → `--thinking-display` | Thinking text was empty by default. Try `display:'summarized'` [I] | [S] |
| `effort`, `maxTurns`, `maxBudgetUsd`, `taskBudget` | `--effort`, `--max-turns`, `--max-budget-usd`, `--task-budget` | | [S] |
| `allowedTools` / `disallowedTools` / `tools` | `--allowedTools a,b` / `--disallowedTools` / `--tools` | | [S] |
| `mcpServers` / `strictMcpConfig` | `--mcp-config '{"mcpServers":…}'`; in-process servers → `initialize.sdkMcpServers` + `mcp_message` | | [S] |
| `hooks` | `initialize.hooks = {Event:[{matcher, hookCallbackIds, timeout}]}` → CLI sends `hook_callback` | Not needed; `canUseTool` covers approvals | [S] |
| `settings` / `managedSettings` | `--settings <json\|path>` / `--managed-settings <json>` | Inject `autoContinueAtUsageLimit:false`, hooks | [S] |
| `additionalDirectories` | `--add-dir` repeated | Not restored on resume: re-pass | [S][D] |
| `enableFileCheckpointing` | `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=true` | Needed for `rewind_files` | [S] |
| `pathToClaudeCodeExecutable`, `spawnClaudeCodeProcess`, `abortController`, `stderr`, `debug(File)` | custom spawn; abort = stdin EOF, ~2 s grace, then signal | Pin binary | [S][E] |
| `sessionStore` | temp config dir + credential copy | **Avoid** (1.10) | [S] |

### 5.3 Message union and UI mapping

`SDKMessage` (the same member set in 0.3.280, 0.3.284 and 0.3.292; 0.3.284 and 0.3.292 only add optional fields, §5.18, §5.19) = `assistant | user | user(replay) | result | system(init) | stream_event | system/compact_boundary | system/status | system/api_retry | control progress | model_refusal_fallback | model_refusal_no_fallback | system/local_command_output | system/hook_started | hook_progress | hook_response | plugin_install | tool_progress | auth_status | system/task_notification | task_started | task_updated | task_progress | system/background_tasks_changed | system/thinking_tokens | system/session_state_changed | worker_shutting_down | system/commands_changed | system/notification | files_persisted | tool_use_summary | memory_recall | rate_limit_event | elicitation_complete | system/permission_denied | prompt_suggestion | mirror_error | system/informational | conversation_reset`. [S]

The CLI's stdout can also carry `active_goal`, `control_request`, `control_response`, `control_cancel_request`, `keep_alive`, `transcript_mirror`, `system/post_turn_summary`, `system/task_summary` and `autocompact_state`. 2.1.284's wire schema adds `system/per_turn_effort_changed` and `system/session_metadata` (and the control subtype `claim_session`, §5.18); nothing was removed, nor in 2.1.292's. [S] **Ignore unknown types.**

| Frame | Key fields | UI use | Tag |
|---|---|---|---|
| `system/init` | `session_id, cwd` (realpath), `model, permissionMode, tools[], mcp_servers[{name,status}], slash_commands, skills, plugins, agents, apiKeySource ("none" for OAuth), claude_code_version, output_style, capabilities` (2.1.280: exactly `interrupt_receipt_v1, interrupt_cancel_queued_v1, msg_lifecycle_v1, mcp_read_resource_v1, mcp_tool_ui_meta_v1` — the last two new, for MCP Apps / SEP-1865; 2.1.273 had the first three; unchanged on 2.1.284 [E]), untyped `memory_paths.auto, messaging_socket_path, fast_mode_state`. **2.1.284 adds** `per_turn_effort_active` (boolean) and `view_mode` (`'default'`, or `'focus'` after `/focus`, §5.6), and 0.3.284 types `plugin_errors?: {plugin, type, message, path?}[]`; the tool list (26 signed out) is unchanged and `terminal_slash_commands` gains `focus` [E]. **2.1.292** [E] keeps the key set and lists nine `capabilities`: `interrupt_receipt_v1, interrupt_cancel_queued_v1, interrupt_send_now_v1, msg_lifecycle_v1, sdk_mcp_tools_list_changed, sdk_mcp_manifests, mcp_read_resource_v1, mcp_tool_ui_meta_v1, ui_surface_v1` (§5.4 send-now, §5.14 manifests); `mcp_servers` entries of in-process servers carry `source:"sdk"` on both. **2.1.312** [E] lists fourteen `capabilities`: `interrupt_receipt_v1, interrupt_cancel_queued_v1, interrupt_send_now_v1, interrupt_requeue_taken_v1, msg_lifecycle_v1, request_marker_lists_v1, ask_user_question_unanswered_v1, lifecycle_wakeup_source_v1, sdk_mcp_tools_list_changed, sdk_mcp_manifests, mcp_read_resource_v1, mcp_tool_ui_meta_v1, ui_surface_v1, mcp_call_result_not_for_model_v1` (five new; `mcp_call_result_not_for_model_v1` is the SDK's `result_not_for_model` on `mcp_call`, §5.19), and new keys `original_cwd` and `additional_directories` (not in `SDKSystemMessage`); MuxCode reads none of them | Session header, version gate, slug discovery | [R] |
| `stream_event` | `event`: `message_start`, `content_block_start` (thinking/text/tool_use), `content_block_delta` (`text_delta`, `thinking_delta{thinking, estimated_tokens}`, `signature_delta`, `input_json_delta`), `content_block_stop`, `message_delta{stop_reason, usage}`, `message_stop`; `ttft_ms?`. **2.1.292** [E]: `message_start` carries `thinking_display:'updates'`; a stream the API stops sending (lab: `CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS=10000`) is closed at the idle timeout with `content_block_stop` and a `message_stop` carrying `abandoned_blocks {api_message_id, from_block_index}`, then a bare `{event:{type:'ping'}}` every 30 s while the non-streaming fallback runs, then the committed `assistant` frame — where 2.1.284 sent nothing between the last delta and that frame. MuxCode's reducer ignores the pings (no `index`) and the committed frame replaces the partial text in place | Live typing | [R][E] |
| `assistant` | One frame **per completed content block**, sharing `message.id`; `stop_reason:null` and non-final usage on those frames; `error?` (`authentication_failed, oauth_org_not_allowed, account_on_hold, verification_required, billing_error, rate_limit, overloaded, invalid_request, model_not_found, server_error, unknown, max_output_tokens, cloud_credential_error`); `parent_tool_use_id` (subagent), `request_id` | Committed blocks; error cards | [R][S] |
| `user` | `tool_result` blocks, `tool_use_result` (structured), `isSynthetic` | Tool result cards | [S] |
| `result` | `subtype` (`success` or `error_during_execution/error_max_turns/error_max_budget_usd/error_max_structured_output_retries` + `errors[]`), `is_error, api_error_status, result, num_turns, stop_reason, terminal_reason, duration_ms, total_cost_usd` (cumulative per process), `usage` (incl. `cache_creation_input_tokens`, `cache_read_input_tokens`), `modelUsage{…contextWindow…}, permission_denials[]`. **2.1.292 adds** `first_request_input_tokens` and `safety_stops` [E], and 0.3.292 types `first_text_post_queue_wait_ms?` / `first_text_post_queued_behind?` (§5.19); MuxCode reads none of them | Turn end, cost, limit detection | [R] |
| `system/session_state_changed` | `state: idle\|running\|requires_action` (the SDK calls `idle` the turn-over signal; on 2.1.292, with background work running, `idle` comes only after the last agent and its wake turn, §5.8, so it is no turn-over signal there). **Corrected (2.1.280 and 2.1.284)** [E]: it is **not emitted** unless the child env sets `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` (both) or `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` (2.1.284; its frames carry `sdk_host_only:true`). SDK 0.3.284 sets the latter in its own spawn env; `buildChildEnv` sets neither, so MuxCode sees none and ends a turn on the `result` whose `user_message_uuids` clear its outstanding prompts (§5.4, ARCHITECTURE §5.8) | Busy indicator | [S][E] |
| `system/status` | `status: requesting\|compacting\|null` | Spinner | [R] |
| `system/thinking_tokens` | `estimated_tokens, estimated_tokens_delta` | Thinking meter | [R] |
| `system/api_retry` | `attempt, max_retries, retry_delay_ms, error_status, error` | "Retrying…" | [S] |
| `system/compact_boundary` | `compact_metadata{trigger, pre_tokens, post_tokens?}` | Divider | [S] |
| `system/permission_denied` | `tool_name, tool_use_id, message` | Denied chip | [R] |
| `rate_limit_event` | 4.2 | Meters, limit card | [R] |
| `tool_progress`, `system/task_*`, `system/background_tasks_changed` (replace semantics) | | Long-running tool UI | [S] |
| `system/informational` | `content, level: info\|notice\|suggestion\|warning, tool_use_id?, prevent_continuation?, uuid` — the same type in 0.3.280, 0.3.283 and 0.3.284; the transcript's `system` record shares the uuid (`preventContinuation`) when there is one. Hook blocks and messages (below) and the CLI's own warnings: on 2.1.284 a working directory deleted between turns gives `warning` "The session's working directory <path> no longer exists; …" (tool calls then fail, the process lives; not in the JSONL), where 2.1.280 ended the next turn `error_during_execution` and exited 1 [E] | Notes (ARCHITECTURE §3) | [S][E] |

**Hooks on the wire** (2.1.280, 2.1.283 and 2.1.284 in a lab against a mock Messages API, scratch profile, 2026-09-29) [E]. Identical on all
three unless noted; `hook_started` / `hook_response` appear only with `--include-hook-events`, which MuxCode does not pass.
- A **UserPromptSubmit block** (exit 2, or `{decision:'block'}`) sends `system/informational` `{level:'warning', prevent_continuation:true,
  content:'UserPromptSubmit operation blocked by hook:\n<reason>\n\nOriginal prompt: <prompt>'}` and then a result `{subtype:'success',
  is_error:false, num_turns:0, result:<the same text>}`. The JSONL gets that `system/informational` record and **no user record** for the
  prompt.
- A hook's **`systemMessage`** (UserPromptSubmit, PreToolUse, PostToolUse, Stop) sends `informational` level `notice`, content `<Event>[:<Tool>]
  says: <message>`; the JSONL has only an `attachment` `hook_system_message {content, hookName, hookEvent}` with the frame's uuid.
- A **Stop block** is no informational frame: a live synthetic user frame (`isSynthetic:true`) `Stop hook feedback:\n<reason>\n` goes to
  Claude, which goes on, plus `system/notification {key:'stop-hook-error', text:'Stop hook error occurred · ctrl+o to see'}`. The JSONL has
  the feedback as an `isMeta` user record with the frame's uuid, a `hook_blocking_error` attachment and a `system/stop_hook_summary`.
- A hook's **`continue: false`** puts no text on the wire: only `result.terminal_reason` — `stop_hook_prevented` (Stop) or `hook_stopped`
  (PostToolUse, which also cuts the turn after the tool). Its stopReason is in the JSONL alone (`hook_stopped_continuation.message`,
  `stop_hook_summary.stopReason`).
- A **PostToolUse `{decision:'block'}`** shows nothing live; the JSONL has a `hook_blocking_error` attachment.
- A **PreToolUse JSON deny**'s tool_result text changed between 2.1.281 and 2.1.283: 2.1.280 sends the reason alone, 2.1.283 and 2.1.284
  `PreToolUse:<Tool> hook error: <reason>` (`is_error`). MuxCode's live item then reads `error` where a reload (by `toolDenialKind`) reads
  `denied`, as before.

MuxCode shows the first four (ARCHITECTURE §3, since 2026-09-29): before, a blocked prompt showed only as the num_turns 0 result's neutral
note and vanished on reload, and the rest never showed.

### 5.4 Streaming input and lifecycle

- **Multi-turn.** Keep stdin open and write one `user` frame per turn. With the SDK, use `query({prompt: AsyncIterable<SDKUserMessage>})`.
  - `SDKUserMessage` = `{type:'user', message: MessageParam, parent_tool_use_id:null, session_id?, uuid?, priority?: 'now'|'next'|'later', shouldQuery?: boolean (false = append without a turn), origin?: {kind:'human'}, isSynthetic?, timestamp?}`
  - String `content` is accepted on the wire. [R]
- **Messages written while a turn runs** [B] (2.1.273, read from the binary; not exercised live). The stdin loop never waits for the turn:
  every `user` frame is queued at once (`priority` defaults to `next`; queue order now < next < later, first-in-first-out within one).
  - **`next`** (the default) is folded INTO the running turn: after each round of tool calls the turn takes every queued `now`/`next`
    prompt and hands it to the model as a `queued_command` attachment. With no further tool call it runs as the next turn right after the
    `result`, merged with other matching queued prompts (same priority, no slash command, no inlined images) into one turn.
  - **`now`** ends the running turn and then runs first. **Corrected** [E] (2.1.284 and 2.1.292, 2026-10-07): not "at once". The abort
    has reason `interrupt`, which a running shell command ignores (`#b()` returns for it; the `interrupt` control request aborts with
    `remote-cancel`, which kills it), so a foreground Bash runs to its end first; a foreground subagent finishes its current tool and is
    then stopped. The turn ends with a **success** result, `terminal_reason: 'aborted_tools'`, and the `now` message runs next. On
    2.1.292 a person's message goes further (below).
  - **`later`** is never folded into a running turn: it waits for the turn (and any `now`/`next`) to finish, and merges only with other
    `later` prompts. With no turn running it starts one at once.
  - Slash-command prompts (string content starting with `/`) are never folded in or merged.
  - `session_state_changed: idle` comes once, when the queue is empty, not between queued turns. A plain `interrupt` leaves the queue
    (`still_queued[]` runs right after the aborted `result`); `interrupt {cancel_queued:true}` clears it (`cancelled[]` = their uuids).
    `cancel_async_message {message_uuid}` → `{cancelled: boolean}` removes one still-queued message. Hosts also get
    `command_lifecycle {command_uuid, state: queued|started|completed|cancelled|discarded|refused}` frames (not in the public types).
  - **MuxCode** writes ↵'s frames with `priority: "later"` and keeps its own queue while a turn runs (ARCHITECTURE §5.8), so a message
    typed mid-turn never redirects the turn it arrives in. Send now (⌘↵) writes `priority: "now"` with origin human where the CLI has
    `interrupt_send_now_v1` (below), and otherwise queues first and interrupts. Every frame of the owner's own words carries `origin:
    {kind:'human'}`. It reads `command_lifecycle` only to stop waiting for a prompt the CLI dropped, and never sends `cancel_async_message`.
  - **2.1.284** [E][S] (2026-09-29): `interrupt` while idle answers `{still_queued:[]}`, with `cancel_queued` also `cancelled:[]`;
    `cancel_async_message` for an unknown uuid answers `{cancelled:false}`; the priority enum, the `{now:0,next:1,later:2}` order, the
    `priority ?? "next"` default and the `later` sites are unchanged. The `next` fold gained gating (`behind_earlier`, `not_ready`,
    `screeningPending`, `isMidTurnFoldSuspended`), read statically only; MuxCode sends `later`, which it does not touch.
- **2.1.292: send now, the origin gate and turn binding** [E][S] (2026-10-07; a mock Messages API lab, scratch profiles, both versions):
  - **`origin`.** A stdin frame without `origin` is unattributed: the CLI keeps a queued command's origin only when the frame says
    `{kind:'human'}` (the SDK's own words: "A host wrapping keyboard input must stamp {kind:'human'} explicitly — absent origin is treated
    as unattributed and fails closed at strict isHuman() trust gates"). Results echo it (`origin`), and a turn the CLI starts for a finished
    background task carries `{kind:'task-notification', producer:'session-task'}`.
  - **`now` from a person** (2.1.292 only; capability `interrupt_send_now_v1` in system/init, absent on 2.1.284). A `now` frame with origin
    human that is no slash command (string content starting with `/`) and no `wait`, while a turn runs with a tool unresolved, is
    demoted to `next` and the turn's "holders" move to the background: a foreground Bash (`task_updated {is_backgrounded:true}`, its tool
    result "Command was moved to the background (ID: b…) so that a message that arrived while it was running can reach you; it was not
    interrupted …" with `tool_use_result {backgroundTaskId, backgroundedToDeliverMessage:true}`), a foreground subagent (its tool result
    becomes `async_launched`; the message joins the same turn, whose one result lists both uuids) and MCP calls; a WebFetch/WebSearch
    steps aside with `tool_use_result {detachedToolCall:true}` and its result comes later as a `<task-notification>` whose `<task-type>`
    is `tool_call`, naming its `<tool-use-id>`, with the tool's text in `<result>`. That notification is a queued command
    (`mode: "task-notification"`, priority `next`) [S]: stream-json echoes no queued command without `--replay-user-messages`, which
    MuxCode never passes, and the detach path emits no `system/task_notification` (only a registered task's end does). So the live stream
    carries **no frame that settles a detached call**; only the transcript records the notification. None of the 2.1.292 recordings
    has a user frame with `<task-notification>` text; no real detached WebFetch has been recorded yet. The message reaches the model within about
    1.5 s and nothing is killed. With no tool running a streaming reply is cut instead (result `aborted_streaming`). The engine is gated
    on two GrowthBook flags (`tengu_velvet_panda`, `tengu_bubbly_meteor`, both default on); `interrupt_send_now_v1` is a static list and
    says nothing about them. Off, or for a message that does not qualify, `now` behaves as above. **No `now` path sweeps background
    work** (TF 5.8).
  - **Turn binding.** Every `result` names the stdin uuids it ran, `user_message_uuids` — also for a local command (`/context`), an unknown
    one, and a prompt a UserPromptSubmit hook blocked (probed) — and `queued_turn_count`, the person's messages (origin human only; 0 for
    the same send without origin) still queued behind it. A preempted turn's result names only the earlier prompt with
    `queued_turn_count` ≥ 1 (`aborted_tools` / `aborted_streaming`), and the next result names the `now` one. The CLI's own wake turn has
    **no** `user_message_uuids` (absent, not `[]`), origin task-notification and `queued_turn_count: 0`. The SDK documents the field as
    absent also on delivery-failure and zeroed results.
  - **`command_lifecycle`** {command_uuid, state} comes for every uuid-stamped stdin frame on 2.1.284 and 2.1.292 (probed, both):
    `queued`, `started`, `completed` after the result, `cancelled` when an interrupt or a `now` ended its turn (after that turn's
    result). A command folded into a running turn reports `completed` when it is delivered, before the turn's result.
  - **`interrupt {send_now, message_uuid}`** (and `for_user_message_uuids`) exist on 2.1.292 but are `@internal`: not in the public 0.3.292
    `SDKControlInterruptRequest` (only `cancel_queued`) and not in `sdk.mjs`. MuxCode never sends them, nor `rapidFollowupPreempt`
    (initialize; it would preempt a turn that has shown nothing yet for a `next` message).
  - **MuxCode** (ARCHITECTURE §5.8): ⌘↵ / Send now writes `{priority:'now', origin:{kind:'human'}}` and no interrupt when the live process
    advertises `interrupt_send_now_v1`, else queues and interrupts (turn-only, TF 5.8). A turn ends when the results have named every uuid
    it wrote; a result without the list ends it, as before.
- **A background agent's ask comes after the turn** [E] (2.1.292, 2026-10-07): a `can_use_tool` from a background subagent carries
  `agent_id` (the agent's task id) and can arrive after the main turn's `result`, with no turn running (the probe's came 3 s after it).
  MuxCode shows its card but runs no turn for it (ARCHITECTURE §5.8 phases).
- **String prompt.** The SDK writes one frame and closes stdin after the first `result`.
- **Iterable prompt.** Stdin stays open until the iterable ends.
  - If the host has bidirectional needs, stdin stays open until at least the first `result`. Bidirectional needs = `canUseTool`, `hooks`, SDK MCP servers, `onElicitation`, `onUserDialog`, `getOAuthToken`, `getHostAuthToken`, or `workSecretAnswerer`.
  - Otherwise stdin closes as soon as the iterable ends, possibly before the CLI has answered anything. **Corrected.** [E]
- **Pipelining.** `initialize` and the first `user` frame can be sent together. The CLI accepts the user frame before answering initialize. [R]
- **Frame order.**
  - No `system/init` is emitted until the first user message.
  - `rate_limit_event` and `system/*` frames have no fixed position. [R]
  - A `result` ends a turn, but informational frames can follow it.
- **Exit.** Closing stdin while idle exits 0. [R] More exactly (2.1.280 and 2.1.284 [E]): the exit code follows the last `result` — 1 after an
  error turn, 0 otherwise. Seen again on 2.1.319 and 2.1.321 [E] (2026-11-10): a session whose last turn was the signed-out "Not logged in"
  or a login whose time limit ended (§1.6) exits 1 on the close, one whose last turn succeeded exits 0. And on 2.1.321 and 2.1.322 [E]
  (2026-11-12, without exception: 96 signed-out and dummy-key sessions with a turn, the error and interrupt cases named here, and the
  205 subscriber sessions of §4.2): 1 after a turn that ended in a 429 (`x-should-retry: false`), a usage
  limit (§4.2), a 400 that kept coming (6 requests, no `api_retry` frame), a 401 that kept coming (with an API key, 10 `api_retry` frames
  and about 3 minutes) or an interrupt; 0 after a 400 the next request got past, and otherwise.
  - **2.1.292 waits for a background shell** [E][S] (2026-10-07; mock API, scratch profile, fake `security`). After stdin closes, the CLI
    does not exit while a main-agent background shell runs and that shell's background time limit is ahead (flag `tengu_tidy_sloth`,
    default on): it holds until the limit (30 min by default for a stream-json session), and with no limit up to the 10-minute ceiling it
    had before. 2.1.284 killed the shell after a 5 s grace and exited 0 (5.2 s after the close); 2.1.292 was still running 18 s after it.
    MuxCode keeps stdin open and closes it only to stop a session, so that stop now ends in the SIGTERM after `STOP_WAIT_MS` (exit 143,
    clean because the session is stopping). Held on 2.1.321 and 2.1.322 [E] (2026-11-12): still running 25 s after the close with the
    shell alive, no frame meanwhile, `sessions/<pid>.json` kept with `status: "idle"`.
  - **A host that dies leaves the CLI running** [E] (2.1.292 only). A crash or a force-quit of the host closes the pipes the same way, and
    the CLI holds as above. It keeps `<profile>/sessions/<pid>.json` (`entrypoint: "sdk-ts"`, `status: "idle"`), so §0 rule 6 sees the
    session held ("open in another Claude Code process"). At the deadline it stops the shell, makes one more model call on that account and
    exits 0. Nothing watches the parent pid of the main CLI. 2.1.284 exited about 7 s after its host died. MuxCode's answer is its crash
    registry (ARCHITECTURE §5.4): the next start sends SIGTERM to each CLI it recorded that is still the same process.
  - **Tool commands lead their own process groups** [E] (2.1.284 and 2.1.292). Every Bash tool command, foreground and background, runs in
    a process group of its own (its wrapper `zsh -c …` leads it), not in the CLI's. A SIGKILL to the CLI's group never reaches them: they
    are orphaned to launchd. Only the CLI's SIGTERM handling stops them. On SIGTERM it emits `task_notification` (status `stopped`,
    `summary` the bare description, `output_file` ""), then `task_updated` (killed) and `background_tasks_changed` ([]), stops the shell and
    exits 143: about 35 ms after the signal with its pipes open, about 2 s for a CLI whose host had died. **Corrected (2026-11-12, 2.1.321
    and 2.1.322)** [E]: after a stdin close the last two frames are not certain. In 18 of 47 close-then-SIGTERM runs (10 of 24 on
    2.1.321, 8 of 23 on 2.1.322) the process exited 143 after the `task_notification` alone; with stdin open all three came (4 of 4).
    Every run exited 143, 114 to 2,855 ms after the signal (mostly 0.1 to 0.5 s; medians 214 and 161 ms), 150 to 292 ms with stdin open,
    and 21 to 113 ms with no frame when idle with no shell. The shell, the socket and `sessions/<pid>.json` were gone in every run.
  - **A SIGTERM stop leaves no task-notification in the transcript** [E] (also on 2.1.284). A resumed or forked session's history never says
    that its background shell was stopped. **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: no `user` record, but in 32 of 45 runs a
    `queue-operation` `enqueue` record holding a `<task-notification>` with `<status>killed</status>` and `<summary>Background command
    "<d>" was stopped</summary>`, written 6 to 1,655 ms after the signal. And a later resume or fork, with or without that record, opens with
    a `task_notification` (`stopped`, "Background shell command didn't finish before the previous session ended"), written before the
    `initialize` answer, then a zero-turn `result` of origin `task-notification` (no producer, no `user_message_uuids`) before the person's
    turn, and no model request for it; it writes a `user` record with that summary and a `<note>` ("No completion record was found for it
    in the previous session…"), which reaches the model with the next turn. MuxCode's `resultEndsTurn` lets such a result end only a turn
    MuxCode did not start (read in the source, not run). What the reducer then shows is §5.8.
- **Warm processes.** `startup({options, initializeTimeoutMs})` returns a pre-initialized `WarmQuery`. The raw-protocol equivalent is to spawn and send `initialize` ahead of time. SDK 0.3.284 adds an @alpha spare process bound later (`prewarm()`, `--await-claim`, `claim_session`; §5.18).
- **Query methods and the control subtypes they send:**
  - `interrupt({cancelQueued})` → `interrupt`. Response: `{still_queued[], cancelled?}`.
  - `setPermissionMode` → `set_permission_mode`
  - `setModel` → `set_model`
  - `setMaxThinkingTokens` → `set_max_thinking_tokens`
  - `applyFlagSettings` → `apply_flag_settings`
  - `accountInfo()`: read from the initialize response
  - `supportedModels`, `supportedCommands`, `supportedAgents`
  - `mcpServerStatus` → `mcp_status`; `reconnectMcpServer` → `mcp_reconnect`; `toggleMcpServer` → `mcp_toggle`; `setMcpServers` → `mcp_set_servers`
  - `getContextUsage` → `get_context_usage`
  - `usage_EXPERIMENTAL…` → `get_usage`
  - `readFile` → `read_file`
  - `rewindFiles` → `rewind_files`
  - `stopTask` → `stop_task`
  - `backgroundTasks` → `background_tasks`
  - `reloadPlugins`, `reloadSkills`, `reloadOutputStyles`
  - Undocumented, JS only: `getSettings`, `getHooksListing`, `listPermissionRules`, `cancelAsyncMessage`, `setCwd`, `askSideQuestion`, `generateSessionTitle`, `mcpAuthenticate`, `claudeAuthenticate`, …

### 5.5 Permission callback

```ts
type CanUseTool = (toolName: string, input: Record<string, unknown>, options: {
  signal: AbortSignal; suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: string; title?: string;
  displayName?: string; description?: string; defaultToNo?: boolean; suppressAlwaysAllowRule?: boolean;
  toolUseID: string; agentID?: string; requestId: string; matchedAskRule?: {source; toolName; ruleContent?} })
  => Promise<PermissionResult | null>
type PermissionResult =
  | { behavior:'allow'; updatedInput?: Record<string,unknown>; updatedPermissions?: PermissionUpdate[]; toolUseID?: string;
      decisionClassification?: 'user_temporary'|'user_permanent'|'user_reject' }
  | { behavior:'deny'; message: string; interrupt?: boolean; toolUseID?: string; decisionClassification?: … }
// PermissionUpdate: addRules|replaceRules|removeRules {rules:[{toolName, ruleContent?}], behavior, destination}
//                 | setMode {mode, destination} | addDirectories|removeDirectories {directories, destination}
// destination: userSettings|projectSettings|localSettings|session|cliArg
```

- If `updatedInput` is missing or empty, the original input is used. [S][R]
- If the callback returns `null`, the SDK sends no reply. Only do that when answering out of band.
- If the callback throws, the SDK sends a control response with subtype `error`.
- In "strict" answer mode (headless and cloud paths), an `updatedInput` that changes the call is refused with a deny. [S]
- A real `can_use_tool` request looked like this. [R]
  ```json
  {"type":"control_request","request_id":"<id>","request":{"subtype":"can_use_tool","tool_name":"Write","display_name":"…",
   "input":{…},"description":"…","permission_suggestions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}],"tool_use_id":"toolu_…"}}
  ```
  Other possible fields: `blocked_path, decision_reason, decision_reason_type, classifier_approvable, suppress_always_allow_rule, default_to_no, matched_ask_rule, title, agent_id, requires_user_interaction`.
  On 2.1.321 and 2.1.322 a `can_use_tool` for an sdk MCP tool also carries `server_policy_ask_only: true` [E], a key in neither SDK's
  `sdk.d.ts` [S]; MuxCode ignores unknown keys.
- **AskUserQuestion** [S][B] (2.1.273, the binary read statically; the answer path exercised against the fake CLI only). With
  `--permission-prompt-tool stdio` the question arrives as an ordinary `can_use_tool` request: `tool_name`/`display_name`
  `"AskUserQuestion"`, `input: {questions, metadata?}` (any `answers` the model wrote are dropped), `requires_user_interaction: true`, no
  `title` or suggestions. `request_user_dialog` (`permission_ask_user_question`) is only used by the terminal UI, never on stdio.
  - **Input:** 1–4 questions with unique texts, each `{question, header (≤ 12 chars, not enforced), options: 2–4 {label, description,
    preview?}, multiSelect (default false)}`. There is no "Other" option: the host provides its own free-text field.
  - **Answering:** `{behavior: "allow", updatedInput: {...input, answers: {[question text]: answer}, annotations?: {[question text]: {notes?,
    preview?}}}, toolUseID}`. A multi-select answer is the labels joined with `", "` (a label holding `", "` or `"` JSON-quoted); free
    text is the answer string. The updated input is schema-checked (unknown keys ignored). Missing or empty `answers` is not an error:
    Claude is told "The user did not answer the questions.".
  - **What Claude receives** (never an error): only option labels → `Your questions have been answered: "Q"="A", "Q2"="B, C". You can now
    continue with these answers in mind.`; any free text → `The user answered: … Read the answers carefully — …`; unanswered questions are
    left out. A deny passes its `message` through as an error tool result (`interrupt: true` also ends the turn).
  - **Modes:** it needs user interaction, so it asks even in bypassPermissions, acceptEdits and plan and with allow rules; `dontAsk` denies it
    ("…running in don't ask mode"); `auto` may deny it through the classifier, otherwise asks. No CLI-side timeout on `can_use_tool`.
  - **MuxCode** renders a question card and answers with `answers` (ARCHITECTURE §5.8 · §6); a Skip is an allow with no answers.
  - **2.1.284** [S]: the three answer texts and the `CLAUDE_CODE_QUESTION_EXTENDED` gate (dropped by `buildChildEnv`) are unchanged.
  - **`afkTimeoutMs`, 2.1.319 and 2.1.321** [E][B] (2026-11-10, §8.4's lab: a mock played the model, and each card was answered as
    MuxCode's `respondPermission` does, `{...request.input, answers}`). The card's `input` is `{questions}` only, even when the model's own
    call carries `afkTimeoutMs: 60000`: that call still gets its card, then fails after the answer with `InputValidationError … An unexpected
    parameter afkTimeoutMs was provided`, an `is_error` result the turn survives (the model-facing schema allows only `questions`,
    `answers`, `annotations` and `metadata`) [E][B]. An answer that **adds** `afkTimeoutMs` is a "nobody answered" report: 2.1.319 takes it
    ("No response after 60s — the user may be away from keyboard…"), and **2.1.321 refuses it** — `is_error` "The app reported that nobody
    answered this question, but Claude Code did not accept the report, so the question has no answer. Ask again if you still need the
    answer.", the call in `permission_denials`, the owner's answers lost [E] — unless the CLI offered it itself
    (`input.metadata.afkTimeoutOfferedAt` within 2 h, stamped only under the flag `tengu_mellow_kestrel`, default off), the mode is
    `default`, `acceptEdits`, `plan` or `auto`, the value is an integer of at least 1,000 ms (capped at 3,600,000), `answers` is empty, no
    key but `title`, `questions` and `metadata` is set and no lasting permission update rides along [B]. MuxCode never sets the key and
    echoes `request.input`, which never held it, so its answers take the normal path; with the offer flag on, the echoed `metadata` alone
    still would [B].
  - **2.1.321 and 2.1.322** [E] (2026-11-12, the 2.1.322 pass's lab, MuxCode's answer path bundled): the `can_use_tool` keys are
    `subtype, tool_name, display_name, input, tool_use_id, requires_user_interaction`, `input` holds `questions` only, and MuxCode's three
    kinds of answer (labels only; typed text, the questions left out annotated `unanswered: "skipped"`; Skip) get the three texts above;
    an answer that adds `afkTimeoutMs` is refused on both, with or without answers. **Seen otherwise**: a model call that itself carries
    `afkTimeoutMs` got **no card** on either binary (twice per binary): it failed at once with "InputValidationError: AskUserQuestion
    failed due to the following issue: An unexpected parameter `afkTimeoutMs` was provided". The 2026-11-10 lab recorded a card first on
    the same 2.1.321 binary; what the two labs did differently was not found, so either may happen. The call fails and the turn goes on
    both ways, and MuxCode's answer path is the same.
- **`suppress_always_allow_rule` and `default_to_no`** [S][E] (2.1.284 and 2.1.292 read side by side, and lab probes, on 2026-10-07).
  Both have been on the wire since 2.1.268 (SDK 0.3.268); `SDKControlPermissionRequest` is byte-identical in 0.3.284 and 0.3.292, and the
  SDK hands them to `canUseTool` unchanged as `suppressAlwaysAllowRule` and `defaultToNo`.
  - **Emission.** 2.1.284 sets `suppress_always_allow_rule` and `default_to_no` from the ask decision alone (`|| undefined`: the key is
    absent, never `false`), and `requires_user_interaction` from the tool or the ask's `localDisplayOnly`. 2.1.292 also sets suppress when
    the tool itself declares `suppressesAlwaysAllowRule(input)`, unless one of the suggestions is a content-scoped allow rule. On both,
    `permission_suggestions` is emitted **unfiltered**, whatever the flag says. The rest of the key list is the same in both: `mcp_server`,
    `display_name`, `description`, `tool_kind`, `blocked_path`, `decision_reason`, `decision_reason_type`, `decision_reason_code`,
    `matched_ask_rule`, `classifier_approvable`, `tool_use_id`, `agent_id`. There is **no `title`** on the stdio path (the fake's `permission`
    scenario still sends one).
  - **Who sets suppress.** Any ask whose decision reason holds a safety check the classifier may not approve (both versions), so
    `classifier_approvable: false` on the wire implies `suppress_always_allow_rule: true`; classifier-only tools; skill names reserved for
    account-synced skills; plugin publishing; run-on-host asks without a suggestion; the connector `needs_approval` retry card ("The X
    connector requires approval for this call."); Claude in Chrome host-tool asks; the CLI's own desktop computer-use server (new in
    2.1.292); and about 25 Artifact tool asks — one of them, an upload, sends suppress **together with** suggestions. New in 2.1.292: an
    MCP tool of a `claudeai-proxy`, `http` or `sse` server whose organisation ceiling (`toolPermissions`) is "ask", besides any MCP tool
    whose `_meta["anthropic/requiresUserInteraction"]` is true.
  - **Who sets `default_to_no`.** Only the Artifact tool's asks — on 2.1.284 its delete-class rulings, `delete_asset` and `delete`; 2.1.292
    adds `access_change` and `share` — which are all `localDisplayOnly`, so they also carry `requires_user_interaction` and suppress; and
    the repository-trust question on the headless-cloud transport path, which sets all three.
  - **The CLI's own dialog.** With `defaultToNo` its options are [No, Yes], the focus starts on No, and the digit shortcuts are hidden. Its
    always-allow row is hidden when the ask is suppressed or the tool declares it.
  - **The CLI's own check of a host's answer is narrow** [S][E]. On a suppressed ask it strips only whole-tool allow rules (no
    `ruleContent`) for the asked tool and its aliases; a content-scoped rule, another tool's rule, `addDirectories` and `setMode` in
    `updatedPermissions` are still applied and written. A host must refuse them itself.
  - **Lab** [E] (scratch `HOME` and `CLAUDE_CONFIG_DIR`, a fake `security`, a dummy key, a mock Messages API and MCP server on
    127.0.0.1): an `http` server with `toolPermissions {create_issue: 'ask'}` asks on 2.1.284 with no flag and no suggestions, and on
    2.1.292 the same ask adds `suppress_always_allow_rule: true`. An MCP tool marked `anthropic/requiresUserInteraction` gets suppress,
    `requires_user_interaction` and `permission_suggestions: []` on both. `rm -rf ~/` on its own or inside a compound command (`npm run
    build && rm -rf ~/`, `git status; rm -rf /`) gets `decision_reason_type: "safetyCheck"`, `decision_reason: "Dangerous rm operation on
    critical path: …"`, `classifier_approvable: false`, suppress and `[]` on 2.1.292. Writes to `.claude/settings.json`, `~/.zshrc` and
    `.git/config` are `classifier_approvable: true` with no suppress, offering `setMode acceptEdits` (plus `addDirectories` for
    `~/.zshrc`): "Always allow" is legitimate there. Answering a suppressed ask with [the asked tool's whole-tool rule, `Bash(echo
    probe:*)`, `addDirectories`] left `settings.local.json` holding `Bash(echo probe:*)` (and `additionalDirectories` on 2.1.292), and
    the tool asked again; a non-suppressed tool's whole-tool `localSettings` suggestion echoed back was written and the tool stopped asking.
    Every suppressed ask observed came with empty or absent suggestions, but the emission does not guarantee it. Not run: the Artifact
    asks (they need a claude.ai account and server gates); the fake CLI's `.fake-permission-flags` stands in for them (ARCHITECTURE §7).
  - **MuxCode** (ARCHITECTURE §5.8 · §6): main keeps both flags on the `PermissionRequest`, drops a suppressed request's suggestions and
    refuses any `updatedPermissions` for it but an ExitPlanMode approval's two session-scoped answers; the clients draw a `default_to_no`
    request Deny first with no key that approves it, and the phone holds its Allow (DESIGN §6.1, REMOTE.md §3.3–§3.4).

### 5.6 Wire protocol for a non-JS (Swift) client

Verified against 2.1.273 unless marked. **Re-verified on 2.1.280** [R] for the requests MuxCode actually sends — `initialize`,
`list_models`, `get_settings`, `apply_flag_settings`, `get_usage`, `get_context_usage`, `get_binary_version`, the unknown-subtype error and
the zero-cost probe sequence — and what 2.1.280 changed is marked inline below. The slash-command and command-folder findings further down
were not re-run and still stand on 2.1.273. **Re-verified on 2.1.284 offline** [E] (2026-09-29, signed-out lab, both binaries): the
`initialize` keys, `list_models`, `get_settings`, `apply_flag_settings`, `get_usage` (signed-out shape), `get_context_usage`,
`get_binary_version`, the unknown-subtype error, the control requests' results below and the local slash commands — where the local-command
output was found to differ from what this section said on **both** versions (corrected below). Changes are marked "2.1.284".
**Re-verified on 2.1.292 offline** [E] (2026-10-07, signed-out lab, both binaries side by side, model turns from a mock API where needed):
the `initialize` keys, `list_models`, `get_settings` (the same `applied` keys), `get_usage` (signed-out shape), the unknown-subtype error
(`Unsupported control request subtype: …` on both), §5.10's `set_model` rows and the in-process MCP servers (§5.14). Changes are marked
"2.1.292". **Re-verified on 2.1.322 offline** [E] (2026-11-12, both binaries side by side, signed out and with a dummy key against a mock
API): the `initialize` keys (23; 24 with `sdk_mcp_manifests_parked`), `system/init`, `list_models`, `get_settings`, `get_usage`
(signed-out shape), `get_context_usage` (13,684 tokens before a turn signed out on both), `get_binary_version`, `mcp_status`, the
unknown-subtype error, 41 answers of 14 other control requests (`set_permission_mode`, `set_model`, `apply_flag_settings`,
`rename_session`, `interrupt`, `stop_task`, `get_task_output`, `mcp_call`, `get_session_cost`, `get_hooks_listing`,
`list_permission_rules`, `background_tasks`, `set_max_thinking_tokens`, `reload_skills`, their `error_code`s included) and the whole
Messages request: no change but the version (and, in the billing header line, the 3-hex value after it). `system/init` has 30 keys on
both, with MuxCode's two servers or none (29 where `fast_mode_disabled_reason` is absent), where the 2.1.319 → 2.1.321 pass counted 31 on
2.1.321 (§8.4; not reconciled). What the pass found on both binaries is marked "2.1.321 and 2.1.322"; fast mode follows the lineup.

**Spawn** (no `-p`):
```text
<claude> --output-format stream-json --verbose --input-format stream-json
         [--model <m>] [--permission-prompt-tool stdio] [--permission-mode <mode>] [--include-partial-messages]
         [--resume=<sid>|<abs path>] [--fork-session] [--session-id=<uuid>] [--setting-sources=user,project,local]
         [--add-dir <d>]... [--mcp-config <json>] [--settings <json>] [--no-session-persistence]
cwd = project dir (CLI uses its realpath); env = childEnv(account) (1.5)
```

**Framing.** UTF-8 NDJSON, one JSON object per line, in both directions. Read stdout line by line with a growable buffer; lines can be large. Drain stderr separately.

**Host → CLI:**
```json
{"type":"control_request","request_id":"init-1","request":{"subtype":"initialize"}}
{"type":"user","message":{"role":"user","content":"Reply with the word PONG"},"parent_tool_use_id":null,"session_id":""}
{"type":"control_request","request_id":"r2","request":{"subtype":"interrupt"}}
{"type":"control_request","request_id":"r3","request":{"subtype":"set_permission_mode","mode":"acceptEdits"}}
{"type":"control_request","request_id":"r4","request":{"subtype":"set_model","model":"sonnet"}}
{"type":"control_request","request_id":"r5","request":{"subtype":"get_usage","skip_behaviors":true}}
{"type":"control_request","request_id":"r6","request":{"subtype":"get_context_usage"}}
{"type":"control_cancel_request","request_id":"r5"}
```
- `initialize` without a `systemPrompt` key uses Claude Code's default prompt. **Never send `[""]`.**
- Optional `initialize` fields: `appendSystemPrompt`, `hooks`, `sdkMcpServers` (+ `sdkMcpServerConfigs`, `sdkMcpServerManifests`, 5.14), `agents`, `jsonSchema`, `supportedDialogKinds`, `title`, …

**CLI → host control frames:**
```json
{"type":"control_response","response":{"subtype":"success","request_id":"init-1","response":{
   "account":{"email":"…","organization":"Acme Ltd","subscriptionType":"Claude Team","apiProvider":"firstParty"},
   "models":[…],"commands":[…],"agents":[…],"output_style":"default","available_output_styles":[…],"current_permission_mode":"default",
   "session_state":"idle","pid":71001,"fast_mode_state":"off","analytics_disabled":false, "remote_control_…":…},
 "pending_permission_requests":[],"pending_user_dialog_requests":[]}}
{"type":"control_response","response":{"subtype":"error","request_id":"bogus","error":"Unsupported control request subtype: no_such_subtype"}}
{"type":"keep_alive"}
```
- `hooks_applied` appears only when hooks were sent.
- An unknown subtype gets an error response, and the process keeps running. [R]
- **On 2.1.280 the `initialize` response's full key set** is `account, agents, analytics_disabled, available_output_styles, commands,
  current_permission_mode, fast_mode_disabled_reason, fast_mode_state, ide_rc_auto_enable_gate, models, output_style, pid,
  remote_control_auto_connect_default, remote_control_auto_enable, remote_control_auto_on_by_default, remote_control_available,
  session_state, user_output_styles_dir` (61 commands on a neutral cwd). [R] Decode leniently: the `remote_control_*` and `fast_mode_*`
  families have grown between releases.
- **2.1.284 adds `feedback_mode`** to that set [E] — `{kind:"bundle"}` signed out, `{kind:"disabled"}` with a dummy API key; it is not in
  `sdk.d.ts`, and MuxCode does not read it. On 2.1.321 and 2.1.322 [E] it read `{kind:"bundle"}` signed out and with a dummy key whose
  `ANTHROPIC_BASE_URL` is a mock, and was absent with a dummy key and no base URL (22 keys then, and no `heapdump` command);
  `{kind:"disabled"}` was not seen. Signed out the command list grows from 46 (2.1.280) to 47: the new built-in is `focus` (§ Slash
  commands below). Each `commands[]` entry also carries `builtin` (both versions).
- **2.1.292 adds `capabilities: ['ui_surface_v1']`** to the response [E], and **`sdk_mcp_manifests_parked`** when the request carried
  `sdkMcpServerManifests` and named `sdkMcpServers` (§5.14; SDK 0.3.292 types it, MuxCode reads it for a log line). The command list gains
  one built-in, `plugin-authoring` (43 → 44 in the lab's cwd); `code-review`'s description now mentions `--max-findings`. MuxCode's
  "/" menu takes the list as it comes. `current_permission_mode` is the mode the session starts in, which with no `--permission-mode` the
  CLI picks itself and can restore from the transcript (§5.2, §5.9); MuxCode always passes the flag, so it reads the flag's mode.
- **2.1.312 adds a top-level `claude_code_version`** (the CLI's version string; `SDKControlInitializeResponse` types it, §5.19) and a second
  capability: `capabilities` is `["ui_surface_v1","mcp_call_result_not_for_model_v1"]` [E][S]. MuxCode reads neither; the version it
  trusts is `--version` (§5.1). Every `models[]` row also gains **`supportsThinkingOff: false`** [E] — not in `sdk.d.ts`, so [E] only,
  and unread.
- **A second `initialize` answers success** [E] (2.1.284 and 2.1.292): the same key set again, an in-process server it already has
  reported `already_connected` (§5.14). MuxCode sends one per process.
- **`apply_flag_settings` answers with no `response` member at all** — `{"type":"control_response","response":{"subtype":"success",
  "request_id":"…"}}`, not `response: {}`. [R] `ClaudeProcess.request()` therefore resolves to `undefined` for it; read the result back
  with `get_settings` (§5.10), never off the reply. Still so on 2.1.284, and `rename_session` and `set_max_thinking_tokens` answer the same
  way [E].
- **`get_settings` says which settings files were skipped** [E] (2.1.280 and 2.1.284, lab with a scratch profile, 2026-09-29): the
  response is `{effective, sources, applied}`, plus `errors: [{file, path, message}]` (SDK `SDKSettingsParseError`) when a file was
  skipped. **Corrected** (2026-09-30, the same lab on both binaries: no settings file, one that loads, one with `cleanupPeriodDays:
  "soon"`): when every file loaded there is **no `errors` key**, not `errors: null` as this said — the SDK types it `errors?:
  SDKSettingsParseError[]`. Each entry names the absolute file, the key path that failed validation (`''` for the file itself: invalid JSON, JSON with
  comments, not an object) and a message that is often misleading ("Expected number, but received undefined" for `cleanupPeriodDays:
  "soon"`). **A file with such an error is skipped whole**: it is missing from `sources`, and none of its keys apply. Nothing reaches stderr
  or any stream frame, even across a turn. An unknown key loads on both; an invalid value of some keys (`effortLevel: 123`) is dropped
  alone, silently, with no error. `attribution: false` skips the file on 2.1.280 (path `attribution`) and loads on 2.1.284 (the type
  widened, §5.18). MuxCode reads `errors` from every get_settings it sends and notes each skipped file once in the transcript
  (ARCHITECTURE §5.8, since 2026-09-29). On 2.1.321 and 2.1.322 the message names the fault [E] ("Invalid or malformed JSON", "Expected
  number, but received string", "Expected object, but received array"), for a user or a project `settings.json` alike, with nothing on
  stderr; MuxCode still leaves it out (`settingsErrors.ts`).
- **2.1.284: control errors carry an `error_code`** beside the unchanged `error` text [E]. `set_permission_mode`: `invalid_mode`,
  `bypass_restricted`, `bypass_disabled`, `bypass_not_launched`, `auto_mode_{settings,circuit_breaker,fast_mode,model,unavailable}`.
  `set_model`: `invalid_request`, `catalog_unknown`, `restricted_by_org`, `unavailable_for_account`, `not_offered`, `alias_1m_disabled`,
  `alias_1m_unsupported`, `blocked_by_hook`, `check_failed`, `auth_failed`. A code is a sturdier match than the text; MuxCode still matches
  the texts, which did not change (§5.9).
- **Other results, the same on 2.1.280 and 2.1.284** [E]: `update_settings {source:"userSettings", settings:{effortLevel}}` writes
  `modelSettings.<model>.effortLevel`, and a `theme` key answers `update_settings keys not allowed: theme`; `stop_task` with an unknown
  non-agent id answers success `{}` (§5.8 said it errors — it does not); `get_context_usage` reports 1,000,000 / 967,000 for a 1M model and
  200,000 / 167,000 for Haiku. `set_model` with a full model id is validated against the API even for a known id (offline: "Unable to
  validate model…", code `check_failed` on 2.1.284); an alias switches without that call. **`set_model`'s answers on 2.1.321 and 2.1.322**
  [E]: success carries `{model: <the id the session now runs>}`, not an empty object; an error carries `error_code` and `model` (the model
  kept), the level and the flag untouched. Signed out every full id but `claude-opus-5-5` gets `check_failed` (`sonnet-5-5`, no alias,
  included); with a dummy key each makes one `max_tokens: 1` validation request, and `claude-opus-5-5`, the id the default resolves to,
  makes none and is accepted signed out too. MuxCode reads nothing from the answer.

**Requests the host must answer.** Each reply is `{"type":"control_response","response":{"subtype":"success","request_id":"<same>","response":{…}}}`, or `subtype:"error"`.

| Request | When | Reply `response` |
|---|---|---|
| `can_use_tool {tool_name, input, tool_use_id, permission_suggestions?, mcp_server?, …}` | `--permission-prompt-tool stdio` | `{"behavior":"allow","updatedInput"?:{…},"updatedPermissions"?:[…],"toolUseID":"…"}` or `{"behavior":"deny","message":"…","interrupt":false,"toolUseID":"…"}` |
| `hook_callback {callback_id, input, tool_use_id?}` | `initialize.hooks` sent | HookJSONOutput, e.g. `{"continue":true}` |
| `mcp_message {server_name, message}` | `sdkMcpServers` (5.14) | `{"mcp_response": <JSON-RPC>}`; a notification `{}` |
| `elicitation {mcp_server_name, message, mode?, url?, requested_schema?}` | MCP elicitation | `{"action":"accept"\|"decline"\|"cancel","content"?}` |
| `request_user_dialog {dialog_kind, payload, tool_use_id?}` | kinds in `initialize.supportedDialogKinds` | `{"behavior":"completed","result":…}` or `{"behavior":"cancelled"}` |

The CLI may send `control_cancel_request {request_id}` to withdraw a pending ask. Dismiss the approval UI when that happens.

**Host → CLI request subtypes** (`SDKControlRequestInner`) [S]:
- Session and turn control: `interrupt {cancel_queued?}`, `initialize`, `set_permission_mode`, `set_model`, `set_max_thinking_tokens {max_thinking_tokens?, thinking_display?}` (2.1.280: `thinking_display` also takes `'highlights'`, one short title per stretch of thinking), `rename_session {title, source?, session_id?}`, `set_color`, `cancel_async_message`, `stop_task`, `background_tasks`
- Queries: `get_context_usage {detail?}`, `get_session_cost`, `list_models`, `get_usage {skip_behaviors?}`, `get_binary_version`, `file_suggestions {query}`, `read_file`, `get_settings`, `get_hooks_listing`, `list_permission_rules`, and (2.1.292) `get_task_output {task_id}` → `{output, total_bytes, truncated}`: the last 8 KiB a background shell or Monitor task wrote, escape sequences included, running or ended, with no model turn [E] (2.1.284 answers `Unsupported control request subtype: get_task_output`)
- MCP: `mcp_status`, `mcp_call`, `mcp_message`, `mcp_set_servers`, `mcp_reconnect`, `mcp_toggle`, and (2.1.280, gated on the
  `mcp_read_resource_v1` capability) `mcp_read_resource {serverName, uri}` — one MCP Apps (SEP-1865) `ui://` resource, read-only, no model
  turn; the reply is untrusted third-party HTML and sdk-type servers are refused. MuxCode does not send it. [S]
- Files and settings: `rewind_files {user_message_id, dry_run?}`, `seed_read_state`, `register_repo_root`, `apply_flag_settings`, `update_settings`
- Reloads: `reload_plugins`, `reload_skills`, `reload_output_styles`

**`list_models` and `get_context_usage` responses** [S]:
- `list_models` (`{"subtype":"list_models"}`) replies `{"models":[…]}`, each entry the SAME shape as `initialize.models[]`: `value`,
  `resolvedModel`, `displayName`, `description`, `supportsEffort`, `supportedEffortLevels`, `supportsAdaptiveThinking`, `supportsFastMode`,
  `supportsAutoMode` (the `ModelInfo` type carried all of these in 0.3.273 too; this list was short). It is the session's *selectable model
  catalog*. For a LOCAL session it can equal `initialize.models`; a remote/managed session may advertise more (the org roster), so the account
  probe sends both and merges them (dedupe by `value`, the `initialize` entry winning for display metadata; ARCHITECTURE §5.5). Mapped by
  `modelsFromInitialize`.
- `get_context_usage {detail?}` replies with the current context: the `totalTokens` used (what MuxCode reads for `contextTokens`), the
  used / free / buffer rows, and the window those are measured against. [B] (2.1.273 `contextData`) `maxTokens` and `rawMaxTokens` are the
  SAME number: the resolved **autocompact window** — `min(model window, configured window)` where the configured window comes, in order, from
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, settings, client data, an experiment or a per-model default (`autocompactSource` names which; `auto` =
  the model's own window). It is the denominator the CLI's own `/context` prints (`Tokens: used / window (pct%)`), so MuxCode shows it as
  `LiveSessionState.contextWindow`. `autoCompactThreshold` (tokens, present only while auto-compact is enabled) = window − min(model max
  output, 20 000) − 13 000, e.g. 167 000 on a 200k window, and `autoCompactPct = round(threshold / window × 100)` (84 there, 97 at 1M).
  `detail` defaults to `'full'`, which counts every category with the token-count API; `'summary'` answers from the last response's usage
  and local estimates with no token-count calls (the CLI uses it for its own cheap reads), and the window fields are identical in both.
  MuxCode reads the window with `'summary'` after every turn and on a model change (ARCHITECTURE §5.8); the switch preview keeps `'full'`
  for an exact count (TF 3.5 step 2). The terminal `result` frame's `modelUsage[…].contextWindow` is the model's OWN window, which is
  larger than the autocompact window whenever a smaller one is configured, so it is not a substitute.

**The model lineup on 2.1.280** [R]. `initialize` and `list_models` return the **same five selectable `value`s** as 2.1.273 — `default`,
`opus[1m]`, `claude-fable-5-1[1m]`, `sonnet`, `haiku` — so **Opus 5.5 is not a new model id in a host's world**. It arrives as content on the
existing rows: `default` and `opus[1m]` now carry `resolvedModel: "claude-opus-5-5[1m]"`, and their description moved from "Opus 5 with 1M
context …" to "Opus 5.5 with 1M context · Best for everyday, complex tasks". Effort on `default`, `opus[1m]`, `claude-fable-5-1[1m]` and
`sonnet` is `low, medium, high, xhigh, max` with `supportsAdaptiveThinking: true` and `supportsAutoMode: true`; the two Opus rows alone add
`supportsFastMode: true`; Haiku (`claude-haiku-4-5-20251001`) still carries no effort fields. The model's **default effort for
`claude-opus-5-5[1m]` is `medium`** (measured with `--setting-sources=project,local`, so the user's settings file was excluded). A host that
takes its model list from the probe — as MuxCode does — needs no change for a lineup refresh; one that hardcodes ids does.

**The model lineup on 2.1.284** [E] (signed out; a subscriber's, which the list builder's subscriber branch extends, follows below [R]).
`initialize` and `list_models` return `default` (resolvedModel `claude-opus-5-5`), **`opus`** ("Opus", resolvedModel
`claude-opus-5-5` — it replaces the signed-out `opus[1m]` row, though `--model opus[1m]` still resolves to `claude-opus-5-5[1m]` with a 1M
window), `claude-fable-5-1`, **`sonnet`** — resolvedModel **`claude-sonnet-5-5`**, description "Sonnet 5.5 · Efficient for routine tasks ·
$2/$10 per Mtok", effort `low`…`max`, adaptive thinking and auto mode, no fast mode — and `haiku` (`claude-haiku-4-5-20251001`, no effort
fields). The `ModelInfo` keys are the same as on 2.1.280. So **Sonnet 5.5 arrives as content on the existing `sonnet` row**, as Opus 5.5 did.
Measured through `get_settings.applied` and `get_context_usage` [E]:
- `sonnet`, `sonnet[1m]`, `claude-sonnet-5-5` and `claude-sonnet-5-5[1m]` run Sonnet 5.5 with a 1,000,000 window (autocompact 967,000)
  and a **default effort of `medium`** (Sonnet 5's was `high`); `claude-sonnet-5` stays reachable as an explicit id (default `high`, 1M).
  `opusplan` runs Sonnet 5.5 outside plan mode.
- **`sonnet-5-5` is not an alias** on either version: it is sent as the literal model string, with the unknown-model defaults (200,000
  window, autocompact 167,000, effort `high`). The binary's only `sonnet-5-5` is a short-name table entry, not model resolution.
- On 2.1.280 `claude-sonnet-5-5` itself is an unknown model (200,000 window, effort `high`); `sonnet` there is Sonnet 5. The `--model`
  alias list (`sonnet, opus, haiku, fable, best, sonnet[1m], opus[1m], fable[1m], opusplan`) is identical on both.
- A conversation stored as `sonnet` therefore moves from Sonnet 5 at `high` to Sonnet 5.5 at `medium` when the pin moves, unless it stores
  an explicit level.
- **A session runs, and reports, the resolved id** [E] (2.1.284; the same rule 2.1.280 followed for Opus 5.5): `system/init.model` and
  `get_settings.applied.model` name `claude-sonnet-5-5` for `--model sonnet`, `claude-sonnet-5-5[1m]` for `sonnet[1m]`,
  `claude-opus-5-5[1m]` for `opus[1m]` and `claude-opus-5-5` with no `--model`, and the Messages request carries that id (a local mock
  API logged `model=claude-haiku-4-5-20251001` for `--model haiku`). No row's
  `value` equals such an id, so a host that marks the running row by value marks none; the row's `resolvedModel` is what equals it. A
  row's name carries no version either (`displayName` "Sonnet"): the version is in `resolvedModel` and `description`. MuxCode names and
  checks a row through `resolvedModel`, and a stored `opus[1m]` as the `opus` row (ARCHITECTURE §6 `lib/models`).
  **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E]: the reported id no longer keeps `[1m]`. `--model opus[1m]`, `sonnet[1m]` and
  `claude-fable-5-1[1m]`, and `set_model` with them, read `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-fable-5-1` in
  `get_settings.applied.model` and `system/init.model`, and the Messages request carries that id, as does the validation request of a
  `set_model claude-fable-5-1[1m]`.

**A subscriber's lineup on 2.1.284** [R] (2026-09-30, `tests/live/realSetup.test.ts` run on its own under `MUXCODE_LIVE=1`, the
header, on a personal Max account and a Team seat in another organisation; its diagnostics record each row's `value` and
`resolvedModel`, not names or descriptions). Both list the same **12 rows**: the five signed-out ones with the same `resolvedModel` —
`default` and `opus` (`claude-opus-5-5`), `claude-fable-5-1`, `sonnet` (`claude-sonnet-5-5`) and `haiku` (`claude-haiku-4-5-20251001`)
— then seven whose `value` is the id it runs: `claude-sonnet-5`, `claude-opus-5`, `claude-fable-5`, `claude-opus-4-8`, `claude-opus-4-7`,
`claude-opus-4-6` and `claude-sonnet-4-6`. **No `[1m]` row** on either (2.1.280's `opus[1m]` and `claude-fable-5-1[1m]` rows are gone;
`opus[1m]` is still a `--model` value), and the Team seat has Fable as the Max account does: both also report a "Fable weekly" usage
window.

**The model lineup on 2.1.292** [E] (signed out, 2026-10-07). The same five rows with the same `resolvedModel` and keys, except Fable:
its row's `value` is now the alias **`fable`** (resolvedModel `claude-fable-5-1`, displayName "Fable"), where 2.1.284 listed
`claude-fable-5-1` itself. Default, Opus, Sonnet and Haiku resolve as on 2.1.284 (`claude-opus-5-5`, `claude-sonnet-5-5`,
`claude-haiku-4-5-20251001`). A conversation stored on 2.1.284's `claude-fable-5-1` or 2.1.280's `claude-fable-5-1[1m]` finds the `fable`
row by the id it runs or by family (`findModelInfo`; `lib/models` tests), and `--model` still gets the stored string byte for byte; the
session header and the picker still name such a stored value by the id itself, since only an `X[1m]` value is renamed to a listed `X`
(`listedModelValue`). Whether a subscriber's list changes the same way needs `npm run test:live` (the header). A related change since
2.1.284 [D]: picking Fable in `/model` on a claude.ai login now saves the alias, so a saved default follows the newest Fable (2.1.287).

**The model lineup on 2.1.312** [E] (signed out, 2026-10-28; rows are value, `resolvedModel`, displayName, description):

| value | resolvedModel | displayName | description |
|---|---|---|---|
| `default` | `claude-opus-5-5` | Default (recommended) | Use the default model (currently Opus 5.5) · $4/$20 per Mtok |
| `opus` | `claude-opus-5-5` | Opus | Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok |
| `fable` | `claude-fable-5-1` | Fable | Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok |
| `sonnet` | `claude-sonnet-5-5` | Sonnet | Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok |
| `haiku` | **`claude-haiku-5-5`** | Haiku | Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k) |

**The `haiku` alias now runs Haiku 5.5, which takes effort.** On 2.1.292 it was Haiku 4.5 with no effort fields, which the app used as "the
model without effort" (and without ultracode). Haiku 5.5 lists all five levels (low to max), defaults to medium, and can run ultracode (the
ultracode/effort coupling of §5.10 is unchanged; a settings-file `{"ultracode":true}` start on it runs medium with ultracode on). Naming
**`claude-haiku-4-5-20251001`** explicitly still works: a row for it is appended to the list with no effort levels, and ultracode is
unavailable there. Whether a subscriber's list differs is unmeasured, as before; Haiku 5.5's context window was not measured (the fake CLI
assumes 200k). **Measured on 2.1.321 and 2.1.322** [E] (2026-11-12, signed out, `get_context_usage` after `set_model haiku`): Haiku 5.5's
window is **1,000,000** (autocompact 967,000), so Haiku 4.5 named by id is the only 200k model of the lineup; the fake CLI assumed 200k
until the 2.1.322 pin. A stored `haiku` conversation is run as `--model haiku`, so it moves to Haiku 5.5 silently; one stored as the id of 4.5 stays
on 4.5. The fake CLI follows all of this (`tests/fixtures/fake-claude.mjs`); it kept Fable's 2.1.280 `[1m]` value until the 2.1.321 pin.

**The model lineup on 2.1.321** [E] (signed out, 2026-11-10, beside 2.1.319; one process per `--model`, then `initialize`, `get_settings`
and `get_context_usage {detail:'summary'}`). Still five rows; only Fable's changed:

| value | resolvedModel | displayName | description |
|---|---|---|---|
| `fable` | **`claude-fable-5-2`** | Fable | Fable 5.2 · Most capable for your hardest and longest-running tasks · $8/$40 per Mtok |

It lists low to max with adaptive thinking and auto mode, `supportsThinkingOff: false`, and **`supportsFastMode: true`**, which 2.1.319's
Fable 5.1 row did not carry. `default`, `opus` (Opus 5.5, $4/$20), `sonnet` (Sonnet 5.5, $2/$10) and `haiku` (Haiku 5.5, $0.10/$0.50) are
2.1.312's rows unchanged. What each value runs:

| `--model` | Runs | Default effort | Window (autocompact) |
|---|---|---|---|
| `fable`, `fable[1m]`, `claude-fable-5-2` | `claude-fable-5-2` | **medium** | 1,000,000 (967,000) |
| `claude-fable-5-1` (a stored 5.1 pick) | still `claude-fable-5-1` | high | 1,000,000 (967,000) |

`ultracodeAvailable` is true on all of them. On 2.1.319, `fable` ran Fable 5.1 (high, 1M) and `claude-fable-5-2` was an unknown id (200,000,
high). So a conversation stored as `fable` moves from Fable 5.1 at high to Fable 5.2 at medium with the pin, unless it stores a level; one
stored on a Fable 5.1 id stays on 5.1, and `--model` still gets the stored string byte for byte.

**What a session's own model adds to its list** [E][B]. A session on a value that a row matches renames that row: `--model fable[1m]` lists
the Fable row as `fable[1m]`, and `--model claude-fable-5-2` as `claude-fable-5-2` (on 2.1.319, `--model claude-fable-5-1` renamed its
`fable` row the same way). A session on a Fable id no row matches gets a row of its own, inserted right after the Fable row: on 2.1.321
`--model claude-fable-5-1` lists `{value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1", description:
"Fable 5.1 · Most capable for your hardest and longest-running tasks"}` (no price, no fast mode, low to max) [E]; the binary builds it from
any `claude-fable-…` id, the same way for an `[1m]` form [B]. A signed-out probe, which names no model, lists none of this, so
there an account's catalog gains the Fable 5.1 row only from a session's `initialize` on that id (ARCHITECTURE §5.5
`modelsForInitialize`); a subscriber's probe lists one anyway (below). **2.1.321 and 2.1.322** [E] (2026-11-12): other unlisted ids get a
row too — `claude-sonnet-5` ("Sonnet 5", "Newer version available · select Sonnet for Sonnet 5.5"), a string that is no alias ("Custom
model"), and `claude-haiku-4-5-20251001` ("Haiku 4.5", "Newer version available · select Haiku for Haiku 5.5", with `supportsThinkingOff:
true` where every listed row's is `false`) — and for `claude-fable-5-1[1m]` the row's `resolvedModel` is `claude-fable-5-1`.

**A subscriber's lineup on 2.1.321** [R] (2026-11-10, `tests/live/realSetup.test.ts` on the owner's two real profiles, a personal
account and a Team seat, the bundled binary; the diagnostics of a run of its cases a and b right after the passing `npm run test:live`
(§8.4) record each row's `value` and `resolvedModel`, not names, descriptions or effort levels). Both list the same **14 rows**: the five signed-out ones with the same `resolvedModel` — `default`
and `opus` (`claude-opus-5-5`), `fable` (`claude-fable-5-2`), `sonnet` (`claude-sonnet-5-5`) and `haiku` (`claude-haiku-5-5`) — then nine
whose `value` is the id it runs: **`claude-fable-5-1`** and `claude-haiku-4-5-20251001`, then 2.1.284's seven (`claude-sonnet-5`,
`claude-opus-5`, `claude-fable-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6`). So **a Fable 5.1 row
stays offered** beside Fable 5.2 on `fable`, and a conversation stored on `claude-fable-5-1` keeps running Fable 5.1, at its default high
and its $10/$50 per Mtok (the binary's price table [B]): MuxCode passes the stored string to `--model` byte for byte, and `--model
claude-fable-5-1` runs 5.1 (the lab's run of that id, above [E]). 2.1.321's move of "saved Fable 5.1 model picks" to `fable` (at once on
Pro and Max, on Team and Enterprise once the organisation allows it; `/model claude-fable-5-1` switches back) is about the CLI's own saved
setting [D], which a MuxCode session follows only when it passes no `--model`. On such a catalog MuxCode's `findModelInfo` matches the
stored id to that row by value, no longer to `fable` by family. Both accounts still report
a Fable weekly usage window. The personal account's `initialize.account.subscriptionType` read **`Claude Ultra`** [R]: the CLI's
`Claude <planDisplayName>`, the server's name for the plan, which it prefers to the stored type's name (`Claude Max`) on 2.1.319 and
2.1.321 alike [B]. MuxCode's plan label and kind read the profile's stored organisation type first (`naming.ts`), so that account still
shows "Max 20x", personal.

**The model lineup on 2.1.322** [E] (signed out and with a dummy key, 2026-11-12): 2.1.321's five rows unchanged, row for row and key for
key (`default` and `opus` → `claude-opus-5-5`, `fable` → `claude-fable-5-2`, `sonnet` → `claude-sonnet-5-5`, `haiku` →
`claude-haiku-5-5`; `supportsFastMode` on `default`, `opus` and `fable`), and `list_models` equals `initialize.models`. The baked catalog
is the same 24 models and 12 price tiers but for one new capability on Fable 5.2 and Mythos 5.2, `vertex_fast_mode` [B] (below). **In
plan mode the alias `haiku` plans on Sonnet** [B][E] (2.1.321 and 2.1.322 alike): by a built-in rule, the CLI's "haiku plan upgrade" (like
`opusplan` on Opus), a session whose model is the alias `haiku` plans on the default Sonnet, and a full Haiku id is not upgraded [B];
MuxCode's one-shot argv (`--permission-mode plan`) with `--model haiku` sent its loop request to `claude-sonnet-5-5`, and with Haiku
4.5's id stayed on it [E]. MuxCode's one-shot (`oneShotArgs`, the handoff summary's regenerate) defaults to `sonnet`, so it meets this
only when a caller names `haiku`.

**Fast mode in a stream-json session, 2.1.321 and 2.1.322** [E][B] (2026-11-12, signed out and with a dummy key against a mock; 21
first-party cases, identical on both). `fast_mode_state` (`on`, `cooldown`, `off`) and `fast_mode_disabled_reason` ride on `initialize`,
`system/init` and every `result`. A session started as MuxCode starts one reads `off` / `sdk_opt_in_required`; the reason key is absent
when fast mode is `on` or in `cooldown`, and with the opt-in on a model without fast mode (`--model sonnet`: `off`, no reason). A
`fastMode: true` in the user's `settings.json` does not turn it on (`get_settings.effective` shows it; the request carries no `speed` key
and no fast-mode beta), with or without `CLAUDE_CODE_ENTRYPOINT`. Only the flag layer opts in — `--settings '{"fastMode":true}'`,
`apply_flag_settings {settings:{fastMode:true}}`, or the launch flag `--fast-mode on` [B] — and then each loop request carries `speed:
"fast"` and the beta `fast-mode-2026-02-01` (`{fastMode:false}` drops `speed` from the next request; the beta stays), and a reply whose
usage says `speed: "fast"` is priced in `total_cost_usd` at twice the list price. Both builds return `sdk_opt_in_required` from one
expression, which comes before the organisation's fast-mode status is looked at [B], so a subscriber should read the same [I]; the
made-up claude.ai login of §4.3 did, in `initialize`, on both binaries (offline, so no organisation status came from a server) [E]. `/fast`
and `/fast on` as user text answer "Fast mode unavailable: Fast mode is not available in the Agent SDK" with no model call. MuxCode's "/"
menu offers `/fast` as the CLI lists it, and MuxCode reads none of these fields.

**2.1.322: fast mode on Vertex** [D][E][B], the release's one change, outside MuxCode's use: `CLAUDE_CODE_USE_VERTEX` is a `CLAUDE*`
name `buildChildEnv` drops (only a profile's own settings `env` could still set it), and what 2.1.322 newly does with `CLOUD_ML_REGION`
and `VERTEX_REGION_CLAUDE_*` sits behind it [B]. In a Vertex-shaped session against the mock, 2.1.321 reads `off / not_first_party`
and 2.1.322 `off / sdk_opt_in_required`. With the flag-layer opt-in on Fable 5.2 in the regions `global`, `us` or `eu`, 2.1.322 reads
`on` and sends `speed: "fast"` in the body with no fast-mode beta, another region reads `disabled_by_env`, and the Fable row gains
`supportsFastMode: true`. A 403 or 404 to that request is retried at once without `speed` and puts fast mode into `cooldown` [E], for
30 minutes [B]; a 400 naming `speed` ("Extra inputs are not permitted") is retried the same way and turns it off for that model
(`off / model_not_allowed`) [E]; neither fallback has a frame of its own. The refusals were the mock's, in an Anthropic-shaped body; a
real Vertex endpoint was not asked. Every other provider still reads `not_first_party`, now worded "Fast mode is not available on this
provider" [B]. On the first party nothing moved [E][B].

**MCP provenance on a permission request** (2.1.280; §5.14) [S]. `can_use_tool` now carries `mcp_server?: {name, source}`
(`McpServerProvenance`), and `mcp_status` entries gained the same `source`. `source: 'sdk'` means an in-process server **the SDK host itself
registered**; the SDK states only the host can register one, so a configured server of the same name can never read `sdk`. Every other value
(`plugin`, `user`, `project`, `local`, `dynamic`, `managed`, `enterprise`, `claudeai`, `agent`) is a configured server whose `name` is
untrusted, escape-before-display text. It is an open set: treat an unknown value as configured, never as `sdk`. This is the proof of origin
the `mcp__<server>__` tool-name prefix is not — a project-supplied server may be named `muxcode-browser` too — so a host that fast-paths its
own in-process tools should key that on `source === 'sdk'` and fall back to the name check only for a CLI that omits the field. Read from the
type declaration, not from a live MCP tool call.

**`update_settings` can persist an effort preference** (2.1.280) [S]. `update_settings {source, settings}` takes
`source: 'localSettings' | 'userSettings'` with a per-file key allowlist: `localSettings` accepts `outputStyle`; `userSettings` accepts
`effortLevel` **only**, and saves it as the default for the session's current model under `modelSettings`, exactly as `/effort` saves it —
without changing the running session's level, and never writing `'max'`, which is session-only. That is the CLI-sanctioned way to persist a
per-model effort preference; `apply_flag_settings` stays session-scoped (§5.10). It is refused on remote transports and in sessions whose
`--setting-sources` exclude the target source. MuxCode does not send it: it keeps its own per-session preference.

**Slash commands** [S][B] (2.1.273; the binary read statically, the local-command output not exercised live; the output and unknown-command
bullets **corrected on 2.1.280 and 2.1.284** [E], 2026-09-29):
- `initialize.commands` is `SlashCommand[]` = `{name, description, argumentHint, aliases?}`; `name` has no leading slash, an empty hint is
  `""`, and prompt commands carry their source in the description ("(user)", "(project)", "(plugin)"). It is already filtered to what a
  stream-json session can run (`prompt` commands unless `disableNonInteractive`, `local` ones with `supportsNonInteractive`): built-ins,
  `.claude/commands`, skills and plugin commands, plus MCP prompts once the session runs. Aliases: `/cost` and `/stats` → `usage`,
  `/review` → `code-review`. `system/init` repeats the names only (`slash_commands: string[]`); `system/commands_changed {commands}`
  replaces the whole list (stream-json output only). No control request just lists commands: `reload_plugins` answers with the whole list
  but also reloads plugins, `reload_skills` covers skills only. [S]
- **Where custom commands come from** (verified with the real 2.1.273 binary in scratch folders and a scratch config dir, plus the binary
  read statically for what was not run):
  - `<configDir>/commands` and `<configDir>/skills` are "(user)" (the config dir, or `~/.claude` without `CLAUDE_CONFIG_DIR`). A project's
    `.claude/commands` and `.claude/skills` are read from the cwd (its real path) and each parent up to the nearest folder holding `.git`,
    inclusive (a nested repository stops at its own root). Outside a repository the walk goes up to the folder below `$HOME`; `$HOME` itself
    never counts, and a cwd outside `$HOME` walks up to `/`. Each `--add-dir` folder's `.claude/commands` and `.claude/skills` are read too.
    All of these are "(project)". [E] Managed folders (`/Library/Application Support/ClaudeCode/.claude/{commands,skills}`) are "(managed)";
    plugin commands and skills are named `plugin:name`. [S]
  - A command is named by its path under `commands/` with `:` for `/` (`fe/build.md` → `fe:build`; frontmatter `name` is ignored). A skill is
    `<folder>/SKILL.md`, named by its frontmatter `name`, else the folder. The description is frontmatter `description`, else the first
    non-empty body line without a leading `# `, cut to 100 characters, else "Custom command" / "Skill"; the source suffix follows.
    `argument-hint` becomes `argumentHint`. `user-invocable` set to anything but true hides the entry. [E][S]
  - Order: skills (managed, user, project nearest first, add-dir), then commands sorted by name, then plugin entries and built-ins. The first
    entry of a name wins, so a custom entry hides a same-named built-in. [E][S]
  - A linked git worktree with no `.claude/commands` in any walked folder reads the main checkout's `.claude/commands`, but never its skills.
    An empty `.claude/commands` in the worktree prevents the fallback. `--add-dir` has no such fallback. [E]
  - Startup waits for the whole list before stream-json starts, so `initialize.commands` is complete. The watcher behind `commands_changed`
    only covers folders that existed at startup (`<cwd>/.claude/{commands,skills}`, `<configDir>/{commands,skills}`); a folder made later,
    or one at the git root while the cwd is a subfolder, needs `reload_skills` or a new process. [S]
  - A CLI started in the project runs the project's SessionStart hooks (stream-json treats the folder as trusted) and loads its plugins and,
    without `--strict-mcp-config`, its `.mcp.json` servers. The same CLI started in a neutral folder with an `--add-dir` per project folder
    lists the same project commands and skills (names, descriptions, hints, order) in about 0.2 s, and the project's hooks do not run.
    `--settings '{"disableAllHooks":true}'` also stops the profile's own hooks and leaves the list unchanged. A symlinked `.claude/commands`
    lists like the real folder. None of these runs wrote a transcript or a `projects` entry into `.claude.json`. [E] The add-dir form misses
    commands of plugins that only the project's settings enable, and MCP prompts. [S]
- Sent as plain string user text, a command runs. **Local** commands (compact, clear/reset/new, context, usage, model, effort, fast,
  config, output-style, mcp, rename, reload-plugins, reload-skills, exit, …) make no model call. **Corrected** [E] (2.1.280 and 2.1.284,
  `/context`, `/effort low`, `/rename`, `/model`, `/cost`): the output arrives as an **`assistant` frame** whose `message.model` is
  `<synthetic>` (`stop_reason: end_turn`, zero usage) and whose text is the output, with top-level `local_command_source:
  "<local-command-stdout>…</local-command-stdout>"`, `local_command_run: {command, args}` (the canonical name: `/cost` runs `usage`),
  `context_usage` for `/context`, and the **same uuid** as the transcript's `system/local_command` output record; then a `result` with
  `num_turns: 0` and the same text in `result`. There is **no** replayed `isReplay` user message. The transcript keeps the command and
  the output (`system/local_command {content, commandRun, contextUsage?}`). **Over stream-json the command is two `user` records** [E][S]
  (seen 2026-09-30 for `/context`, `/effort low` and `/cost` on the pinned 2.1.284, offline as below): an `isMeta` `<local-command-caveat>`
  record, then the wrapper, whose three tags are joined by a newline and twelve spaces —
  `<command-name>/context</command-name>`, `<command-message>context</command-message>`, `<command-args></command-args>` — naming the
  command by its canonical name (`/cost` is `/usage`). The binary's builder (`ft`) writes that user record whenever the session is not
  interactive; an interactive session writes the line the owner typed as a `system/local_command` `<command-name>` record instead [S], so a
  transcript the terminal wrote can hold that form. A command that **did not run** (terminal-only, or the kill switch's unknown name
  below) writes **no user record** on 2.1.284 [E]: the typed line is a `system/local_command` record whose content is the plain
  `/x[ args]` (no `<command-name>` wrapper), then the output's with `commandOutcome` — the binary builds both with one function,
  `{type:"system", subtype:"local_command", content, level:"info", …}`. Seen 2026-09-30 with the pinned binary (scratch `HOME` and
  `CLAUDE_CONFIG_DIR`, a fake `security` first on `PATH`, no credentials): `/theme dark` wrote `system/local_command "/theme dark"`, then
  `system/local_command "<local-command-stdout>/theme isn't available in this environment.</local-command-stdout>"` with `commandOutcome:
  {kind:"unavailable_headless"}`. MuxCode's reducer shows that plain typed line as the owner's message, as it was drawn when sent, so a
  reload agrees with the live view. **Prompt** commands (custom commands, skills, plugin and MCP
  prompts, `/init`, `/code-review`, `/security-review`, and — seen in the lab — `/doctor`) expand into an ordinary model turn. **An unknown name is
  no command at all** [E]: `/nosuchcmd` is sent to the model as the prompt, with no `Unknown command` reply. **On 2.1.284 that depends on a
  server flag** [S]: the fallback runs only for a prompt with no `origin` in a non-interactive session while the kill switch
  `tengu_polished_quill_killswitch` is off (its default, and what every signed-out lab run saw), and the prompt then carries an
  `unknown_command_fallback` attachment (the name, a suggestion within two edits, up to 40 command names). With the switch on, the CLI answers
  itself: "Unknown command: /x" or "Unknown command: /x. Did you mean /y?", as the typed line and a `<local-command-stdout>` output, both
  `system/local_command` records (above; **corrected** — this said a user message), the second marked `commandOutcome: {kind:"unknown",
  suggestion}`, then a `result` with that text and no model call — the same `<synthetic>` output frame as a terminal-only command's, with
  `local_command_outcome` (below). The switch could not be turned on offline
  (`CLAUDE_INTERNAL_FC_OVERRIDES` did not reach it), so this shape is read from the binary, not seen. A terminal-only one (`/theme`,
  `/chrome`) answers `/x isn't available in this environment.` — as the `<synthetic>` frame (2.1.284 marks it `local_command_outcome:
  {kind:"unavailable_headless"}`) and the result. Slash-command prompts are never folded into a running turn or merged with other queued
  prompts (TF 5.4).
- **`/focus`** (2.1.284) [E][S]: a new built-in, `{name:"focus", argumentHint:"[on|off]", description:"Toggle focus view: just your prompt,
  summary, and response"}`, whose `local` variant runs in stream-json (`supportsNonInteractive`, `advertisedOnHostedSessions`). It writes
  `viewMode` into the session's flag layer (not a settings file) and sets the brief-transcript mode, so the model is told the user sees only
  the final message of each turn; `system/init.view_mode` then reads `focus`. For an SDK session only the flag layer counts — a
  `viewMode` in the user's `settings.json` does not reach it.
- MuxCode: the composer's "/" menu lists the running session process's `initialize.commands` (kept current by `commands_changed`). Without a
  running process it runs a commands probe: the neutral probe folder, an `--add-dir` per project folder of the walk above (the worktree
  fallback through a symlinked folder), hooks off, cached until those folders or the profile's commands change (ARCHITECTURE §5.5). It
  falls back to the account probe's list. `/model`, `/effort` and `/rename` with an argument go through MuxCode's own
  controls, `/clear` is MuxCode's own respawn (§5.8d) and `/exit` is refused, because the CLI would change state MuxCode tracks
  (ARCHITECTURE §5.8 · §6). **`/focus` is never offered and is refused** (`@shared/slashCommands`): MuxCode's transcript shows the whole
  turn, so the model must not be told otherwise. The reducer turns the `<synthetic>` output frame into one note (its
  `local_command_source`, keyed by the record's uuid), so the result that follows does not add a second.

**Zero-cost account probe** (verified with both real profiles; answers in ~0.22 s; no transcript created). [R]
```text
spawn <claude> --output-format stream-json --verbose --input-format stream-json   (cwd = probe dir, env = childEnv(account))
-> {"type":"control_request","request_id":"i1","request":{"subtype":"initialize"}}
<- control_response i1 -> response.account {email, organization, subscriptionType, apiProvider}
-> {"type":"control_request","request_id":"u1","request":{"subtype":"get_usage","skip_behaviors":true}}
<- control_response u1 -> rate_limits …
close stdin -> exit 0
```

**Recommended Swift decoding:**
- Decode `type`/`subtype` first.
- Use typed `Codable` structs for the frames the app renders.
- Keep everything else as raw `JSONValue`.
- Record golden frames from the pinned binary into test fixtures.

### 5.7 SDK session helpers

`listSessions`, `getSessionInfo`, `getSessionMessages`, `getSubagentMessages`, `listSubagents`, `renameSession`, `tagSession`, `deleteSession`, `forkSession` and `importSessionToStore` take **no config-dir option**. [E] LB
- They read the host's `process.env.CLAUDE_CONFIG_DIR` at call time. Switching the variable between calls switched profiles: the same call returned the other profile's session list.
- Concurrent calls for different profiles in one process race on that global.
- They `realpath` the `dir` argument.
- Session info fields: `sessionId, summary, lastModified, fileSize, customTitle, firstPrompt, gitBranch, cwd, tag, createdAt`.
- `forkSession(id, {upToMessageId?, title?})` assigns new UUIDs and copies no file-history.
- The unstable V2 API (`unstable_v2_*`) does **not** exist in 0.3.273.
- **Recommendation:** read the JSONL files directly.

### 5.8 Background work: sub-agents, workflows and tasks

Sub-agents (the `Agent`/`Task` tool), dynamic workflows (the `Workflow` tool), background `Bash`, Monitors, remote/cloud agents and MCP
tasks all surface as **background tasks**. A live chat session learns of them from `system/task_*` and `system/background_tasks_changed`
frames; a terminal or external session never sees those frames (they are **not** persisted to JSONL — 0 `system` `task_*` records in 400
transcripts [DISK]) and must rebuild the set from transcript records plus the on-disk journals. `src/shared/transcript/background.ts` is
the pure reducer and `src/main/sessions/backgroundDisk.ts` the disk reader. **Cite this subsection as TF 5.8.** Verified against CLI
2.1.273 / SDK 0.3.273 (see `scratchpad/reports/research-agents.md`); **re-read on 2.1.284** [S] (2026-09-29): the task-type prefix map,
the `workflow_log` filter, the run-id pattern, the 180,000 ms stall and 172,800,000 ms orphan timeouts are unchanged, and the `stop_task`
bullet below is corrected. Decode every frame, record and journal line **leniently** (ignore unknown types and fields). Cap `prompt`/`promptPreview`/`description` text; never keep a workflow script in memory or state.

**Task types and IDs** [CLI: `var h={local_bash:"b",local_agent:"a",remote_agent:"r",in_process_teammate:"t",local_workflow:"w",monitor_mcp:"m",monitor_ws:"s",mcp_task:"k",dream:"d",auto_mode_scan:"e"}`].
- Wire `task_type` → app `BgKind`: `local_agent`→agent, `local_workflow`→workflow, `local_bash`→shell (but **monitor** when the started
  frame carries `kind:"monitor"` / a monitor description), `remote_agent`→remote, `monitor_mcp`/`monitor_ws`→monitor, else other.
- IDs: prefix letter + 8 base36 chars (`w<8>` workflow, `b<8>` shell/monitor, `s<8>` a backgrounded main turn). A `local_agent` id **is the
  agentId** (`^a(?:[\w-]{1,63}-)?[0-9a-f]{16}$`). On disk: `a<16hex>` ×109, `w<8>` ×560, `b<8>` ×336 [DISK].
- Friendly labels [CLI `aPe`]: subagent, workflow, shell, monitor, "MCP task", teammate, dream, "auto-mode scan", "cloud session" (remote_agent).

**Frames** (all `type:"system"`; `end_time` and every timestamp here are epoch **ms**):
- `task_started` [SDK L5616]: `task_id, tool_use_id?, description, subagent_type?, is_backgrounded?, spawn_depth?, task_type?,
  workflow_name?, prompt?, skip_transcript?, ambient?, uuid, session_id` (CLI also sends `owned_by_subagent`, undeclared by the SDK). Upsert
  by `task_id`. `is_backgrounded` is set only for `local_agent`/`local_bash` (a later move to the background arrives as `task_updated`);
  foreground agents and long foreground Bash also get a started frame with `is_backgrounded:false`. `spawn_depth` is 1 for a top-level agent.
  `workflow_name` is `meta.name`, set only for `local_workflow`. **Warning:** for a workflow `prompt` is the whole script text and for an
  agent the full prompt — cap it or drop it after deriving a title.
- `task_updated` [SDK L5652]: `task_id, patch{status?: 'pending'|'running'|'completed'|'failed'|'killed'|'paused', description?, end_time?,
  total_paused_ms?, error?, is_backgrounded?}`. Merge the patch incrementally. `paused` is workflow-only; pausing sets `notified:true`, so no
  `task_notification` follows.
- `task_progress` [SDK L5591]: `task_id, tool_use_id?, description, subagent_type?, usage{total_tokens, tool_uses, duration_ms},
  last_tool_name?, summary?`. `description` is the last activity (a workflow reads `"<phaseTitle>: <label>"`). `summary` is a model line for
  agents, sent only under the `agentProgressSummaries` initialize flag (a fork every ~30 s).
  - Undeclared by the SDK: **`workflow_progress`** [CLI: `...summary:e.summary,workflow_progress:e.workflowProgress`]. It is the **full**
    progress array minus `workflow_log` entries (`Do(e){return e.type!=="workflow_log"}`), and is **left out** on progress-only batches
    throttled to 10 s (`Gr=1e4`). **Merge rule (the CLI's own `THn` and the desktop's): keep the previous array when the field is absent;
    otherwise upsert each entry by `` `${type}:${index}` ``.**
  - `workflow_progress` entries: `{type:'workflow_phase', index, title, kind?}`; `{type:'workflow_agent', index, label, state:
    'start'|'progress'|'done'|'error', phaseIndex?, phaseTitle?, agentId?, agentType?, isolation?: 'worktree'|'remote', model?,
    fallbackModel?, queuedAt?, startedAt?, lastProgressAt, durationMs?, attempt?, lastAttemptReason? (seen: `stalled`), lastToolName?,
    lastToolSummary?, tokens?, toolCalls?, promptPreview, promptFramed?, resultPreview?, error?, blocked?, cached?, remoteSessionId?}`.
    `state:'start'` with `queuedAt` and no `startedAt` means **queued**. `{type:'workflow_log', message}` never goes over the wire. The
    desktop marks a leftover `progress` agent as `error` when the run ends ("Stopped before completion").
- `task_notification` [SDK L5561]: `task_id, tool_use_id?, status: 'completed'|'failed'|'stopped', reason?: 'worker_restart', output_file,
  summary, usage?{total_tokens, tool_uses, duration_ms}, resource_links?, skip_transcript?, ambient?`. Registry `killed` → `stopped` [CLI
  `N_s`]. `output_file` is `/private/tmp/claude-<uid>/<slug>/<sid>/tasks/<taskId>.output`; for a `local_agent` it is a **symlink to the agent
  JSONL**, so never load it into the renderer (the desktop only accepts a path ending in `/tasks/<id>.output`). A Monitor **event**
  notification has `<task-id>`, `<summary>`, `<event>` and **no `<status>`** — it is not a completion; ignore it for status.
- `background_tasks_changed` [SDK L3436]: `tasks[{task_id, task_type, description, ambient?}]` (2.1.292 adds `run_id` and `parent_task_id`
  to each entry, below) with **replace** semantics — a level signal, IDs only. Membership is running or pending and not
  `isBackgrounded===false` [CLI `jc(h)`], so foreground tasks are excluded. Use it to drop tasks from the *running* set (mark
  ended/settled), not to delete finished ones. Nothing is emitted at startup: reset to empty on every spawn. A starting task joins it
  before its `task_started`; a finishing one leaves it before its `task_updated`/`task_notification` on 2.1.284 and after them on 2.1.292
  (below), so never pair it with the edge frames.
- `tool_progress` [SDK L5687]: `tool_use_id, tool_name, parent_tool_use_id, elapsed_time_seconds, task_id?, heartbeat?, subagent_type?,
  subagent_retry?` — a heartbeat for a running Agent/Workflow tool call.
- `system/init` is **not** a process epoch — **corrected** [E], 2.1.284 and 2.1.292 (2026-10-07): the CLI sends one at the start of
  **every turn** (TF 5.9 reads the mode from "the next per-turn `system/init`"), including a turn a finishing task wakes, with the same
  process and session id (8 in one probe process). A reducer that treated it as a restart showed every background task still running at
  the next turn as "ended" until its own notification. Reset the reducer's state on every **spawn**, and never let `init` end a task.
- Subagent message frames: by default only subagent `tool_use`/`tool_result` blocks are forwarded (with `parent_tool_use_id`); text/thinking
  only under `forwardSubagentText` [SDK L1743]. Workflow agents surface **only** through `workflow_progress`.
- **Status map:** pending→queued, running→running, completed→completed, failed→failed, **killed→stopped**, paused→paused; `ended` = a
  live/transcript task that was still running/queued when its parent process vanished (never a live wire status).

**How Agent/Workflow tool calls surface** (transcript `toolUseResult` [sdk-tools.d.ts]) — agents run in the background by default (107
`async_launched` vs 22 `completed` on disk [DISK]):
- Agent output: `{status:'async_launched', agentId, description, prompt, outputFile, canReadOutputFile?, isAsync?, resolvedModel?}`,
  `{status:'completed', agentId, agentType?, content[], totalToolUseCount, totalDurationMs, totalTokens, usage, prompt, worktreePath?,
  worktreeBranch?}`, or `{status:'remote_launched', taskId, sessionUrl, description, prompt, outputFile}`.
- Workflow output [L4111]: `{status:'async_launched'|'remote_launched', taskId, taskType?, workflowName?, runId?, summary?, transcriptDir?,
  scriptPath?, sessionUrl?, warning?, error?}`.
- A settle is a `user` record with `origin.kind:'task-notification'` (1,239 on disk; 14 older use `isMeta:true`) whose string content holds
  `<task-notification>` then, each only when present, `<task-id>`, `<tool-use-id>`, `<task-type>`, `<output-file>`, `<status>`, `<summary>`,
  and an optional `<result>`/`<note>`/`<recovery>`/`<diagnostics>`/`<failures>`/`<usage>` body [CLI `Zi()`]. `<status>` on disk: completed,
  failed, stopped, killed. A record with a `<task-notification>` and a `<status>` settles that `<task-id>`.

**Control requests** (on the live process only):
- `get_task_output` (2.1.292+; 2.1.284 answers "Unsupported control request subtype: get_task_output") — the tail of a background
  shell's output; the 2.1.292 block below has the shape, the errors and the probe.
- `stop_task` — request `{subtype:'stop_task', task_id}` [SDK L4745], response `{}`. Errors on a non-string id; stopping an
  already-finished task returns success, and so — **corrected** [E], 2.1.280 and 2.1.284 — does an unknown non-agent id (`{}`, nothing
  follows). MuxCode passes the reply through and does not rely on either. For a valid agentId not in the registry the CLI writes `stoppedByUser:true` into
  `agent-<id>.meta.json` [CLI `zue`]. A `task_notification` with status `stopped` follows.
- `background_tasks` — request `{subtype:'background_tasks', tool_use_id?}` [SDK L3596]; response `{}` without `tool_use_id` (Ctrl+B
  semantics) or `{backgrounded:boolean}` with it. Errors when background tasks are disabled (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`).
- Initialize flags: `perTaskStopAffordance:true` makes an interrupt spare running background agents and workflows; the first client to
  attach decides. **Verified** [E] (2.1.284 and 2.1.292, 2026-10-07): without it a plain `interrupt` sweeps them — every running
  background `local_agent` (observers aside) and `local_workflow` gets `task_updated {status:'killed'}` and a `stopped` task_notification
  within about 3 s, the agent's shell with it — **and it does so at idle too**, with no turn running (the response is `{still_queued:[]}`).
  A background Bash (`run_in_background`) is spared either way. With the flag the same interrupt stops only the turn (its foreground Bash
  and foreground subagent still die) and the agents finish normally, then wake the CLI (TF 5.4). The sweep (`to()` on 2.1.292, `Xe()` on
  2.1.284) also stops detached tool calls. A `priority: "now"` message never sweeps, and the 2.1.292 `interrupt {send_now}` branch returns
  before it — but that variant is `@internal` (TF 5.4). **MuxCode declares the flag in every session initialize** (ARCHITECTURE §5.8;
  the probes and the tool-less handoff one-shot send none): Stop, Esc, the palette, the Session menu and the Inbox's Interrupt stop the
  turn alone, and a task is stopped by `stop_task` (the Agents view's Stop and Stop all). Closing stdin still ends everything: with a
  background agent or workflow running the CLI holds after stdin closes (both versions, at least 5 s) until the host's SIGTERM (exit 143,
  the agent's shell stopped), or exits at once after an earlier flagged interrupt, taking the agent with it; a background shell holds it
  on 2.1.292 only (TF 5.4 Exit: 2.1.284 kills the shell after a 5 s grace and exits 0) — so stop, a respawn, `/clear`, continueOn and
  releaseForTerminal end background work either way. Also
  `agentProgressSummaries`, `forwardSubagentText`. MuxCode never sends `systemPrompt`.
- **session_state while background work runs** [E] (2.1.292, `CLAUDE_CODE_SDK_READS_SESSION_STATE=1`): the CLI reports `running` for the
  whole background lifetime — no `idle` at the main turn's result, only after the last background agent and its wake turn
  (`CLAUDE_CODE_BG_TASKS_REPORT_RUNNING`, a tri-bool defaulting on). MuxCode's env opts into neither variable (TF 5.3), so it sees no
  state frames and keeps background work out of its turn: ↵ never queues behind an agent.

**On-disk layout** (per config dir, under `projects/<slug>/<sid>/`; corrections/additions to TF 3.1):
- `subagents/agent-<agentId>.jsonl` + `.meta.json` — one Agent-tool sub-agent. The transcript uses the main chain-record shape
  (`parentUuid, uuid, timestamp, sessionId, cwd, gitBranch, version, entrypoint`) with `isSidechain:true` always and `agentId` on every
  record; there is **no** parent tool id in the records — it is in the meta.
- `subagents/agent-<id>.meta.json` fields [CLI `Z_s`]: `agentType, isFork?, isBuiltIn?, name?, description?, toolUseId?, parentAgentId?,
  spawnDepth?, workflowPhase?, worktreePath?, worktreeBranch?, inheritedWorktreePath?, spawnedWithWorktree?, worktreeCleanlyRemoved?,
  requestShape: 'foreground'|'background', requestNonInteractive, model?, cwd?, spawnMode?, pluginSteered?, stoppedByUser?, isObserver?,
  observerStopped?, observerTaskId?, armingPermissionMode?`. Top-level metas always carry `agentType, description, toolUseId, spawnDepth`.
  A meta has **no status and no end time**.
- `subagents/workflows/<runId>/` — the workflow `transcriptDir` [CLI `Ex`]; `runId` matches `^wf_[0-9a-f]{8}-[0-9a-f]{3}$`. It holds
  `journal.jsonl` and one `agent-<agentId>.jsonl` + `.meta.json` pair per workflow agent (8,834 pairs on disk; `agentType` is
  `workflow-subagent` in 8,805 of them) [DISK].
- `journal.jsonl` events [DISK]: `launched` (newer runs), `started{key, agentId, label?, phase?}` (label/phase on newer runs),
  `result{key, agentId, result}`, `failed{key, agentId}`; the CLI also brackets a resume with `restoring`/`restored` [CLI `writeRestored`].
  A retry/respawn appends a new `started` with the **same** `key`. **An agent is running when the latest `started` for its key has no later
  `result`/`failed`** — and only while the parent process is alive. Ignore unknown event types.
- `workflows/<runId>.json` — the run snapshot, written **only when the run ends** [CLI `Zmr`]; its presence means the run finished. Fields:
  `runId, timestamp (ISO), taskId, script, scriptPath, args?, result, agentCount, logs: string[], durationMs, error?, summary
  (meta.description), workflowName, title?, status: completed|failed|killed (642/2/20), startTime, phases[{title, detail?, model?}],
  defaultModel, workflowProgress[] (no logs), totalTokens, totalToolCalls`.
- `workflows/scripts/<slug(meta.name)>-<runId>.js` — the persisted script [CLI `TLe`/`Om`]; resolve it from the tool result's `scriptPath`
  (a resumed run keeps its old path). **While a run is live, phases come only from the script's `export const meta = {name, description,
  phases}` literal** (the desktop just regex-matches `name`). Never keep the script body in memory or state.
- Also present: `remote-agents/remote-agent-<id>.meta.json`, `mcp-tasks/mcp-task-<id>.meta.json`.
- **Worktree isolation** [CLI `ME`/`$Se`]: path `<repoRoot>/.claude/worktrees/<name>`, branch `worktree-<name>`; `<name>` is
  `agent-<agentId>` for Agent-tool agents and `<runId>-<index>`/`wf-<index>` for workflow agents. The path/branch are also in the meta and
  in the Agent `completed` result.

**Telling from disk whether work is still running** (terminal/external sessions) [CLI resume-time `_o`/`Co`]:
- **Launches** come from `toolUseResult` (`async_launched` with `agentId` = an agent; `async_launched` with `taskType:'local_workflow'` and
  no `error` = a workflow with `runId`/`workflowName`; `backgroundTaskId`+`stdout` = a shell; `taskId`+`timeoutMs` = a monitor).
- **Settled ids** come from every `<task-id>` in a task-notification record that also has `<status>`; a TaskStop result `{task_id, task_type}`
  means stopped.
- A launch with no settled id is unfinished — and running **only if its parent process is alive**. The CLI keeps no task state across a
  process exit; on `--resume` it injects "…didn't finish before the previous session ended" and emits `task_notification` stopped/failed.
- **Parent liveness:** `sessions/<pid>.json` (`status: busy|idle|waiting`, `procStart`), probed with `kill(pid,0)`; the CLI also compares
  `procStart` against PID reuse [CLI `d0e`], which `TranscriptIndex.findLiveHolders` does not (TF 3.5). For a MuxCode terminal the pty's
  child pid is the parent. The stall watchdog default is 180 s (`jr=180000`); an orphaned agent transcript is treated as fresh for 48 h
  (`ko=172800000`). Verified: 11 run dirs had no snapshot — 7 with a live busy parent and agent transcripts touched within 4 min were really
  running; 4 with no pid file and days stale had ended [DISK].
- **Sub-agent transcript records (for live activity, ARCHITECTURE §5.8e).** A read-only count over 400, then 1,500, then 2,000 recent
  sub-agent JSONL files across local profiles (CLI 2.1.2xx; counts and sizes only, no content kept) [DISK]:
  - `isSidechain:true` is present, byte-exact, on every line, so it is a safe cheap pre-filter.
  - `stop_reason` is `tool_use` on tool_use blocks, `null` on thinking/text blocks mid-message, and `end_turn` on the final text block;
    `stop_sequence` appears only on the synthetic API-error record (`isApiErrorMessage`, TF 4.2) — 19 of 19.
  - The `structured_output` attachment always comes immediately before StructuredOutput's `tool_result` (1,257 of 1,257).
  - About 2.6% of tool results carry `toolUseResult`, mostly Bash; denials carry `toolDenialKind` (`permission-rule`, `user-rejected`).
    A `queued_command` attachment can arrive mid-run, and `total_tokens_reminder` follows nearly every call.
  - Every agent file was over 64 KB, and about 1% of lines were over 64 KB (up to about 1.5 MB). A seed read that starts a fixed number of
    bytes before the file's end therefore regularly lands mid-history; start it relative to where a tail begins instead.
- **Launch results.** An Agent call's `tool_use_result` is `{status:'async_launched', agentId, resolvedModel}`; a Workflow call's is
  `{status:'async_launched', taskId, taskType?, runId?, transcriptDir?, scriptPath?}`, where `taskId` is the registered `w…` task id and a
  resumed run keeps its `runId`. A launch result can arrive before the matching `task_started` [CLI].
- **Workflow agent slots.** The CLI builds each `workflow_agent` entry afresh with a new `agentId` per **attempt** and upserts by
  `${type}:${index}`; any batch holding a non-`progress` entry carries `workflow_progress`, so a normally completed run delivers its
  agents' `done` states before the run finishes. `background_tasks_changed` lists only tasks whose status is running or pending (and not
  `isBackgrounded:false`), so a paused workflow always drops out of it [CLI].

**CLI 2.1.292 / SDK 0.3.292** (2026-10-07; [E] probes of the 2.1.292 and 2.1.284 binaries against a local mock Messages API, scratch config
dirs, a refusing fake `security`; [S] the binaries and `sdk.d.ts`):
- **Runs** [E][S]. `run_id` is on every `task_started`, `task_updated`, `task_progress` and `task_notification` and on every
  `background_tasks_changed` entry; 2.1.284 has none. It names one **run** of a task: a resumed sub-agent keeps its `task_id` and gets a
  new run id. Format: 9 base36 chars of `max(Date.now(), previous + 1)`, a dash, 8 hex chars (`0muxw1mef-5364cd99`), so a task's run ids
  sort by plain string comparison in the order the runs opened, which is all the SDK promises; a frame naming a run that sorts before the
  one shown is late. It is **not** the workflow `runId` (`wf_…`). The saved notification record carries it as `origin.runId`, and so does
  the `result` of a turn a notification woke.
- **Resumed runs** [E]. The CLI sends `task_started` again, same `task_id`, for a re-registration after a terminal notification and for
  nothing else (2.1.292 `dn()`; 2.1.284 the same test without run ids), so "`task_started` for an ended task = a new run" is a correct
  fallback for 2.1.284. Two causes, both common: a `SendMessage` to a finished agent (its `task_started.tool_use_id` is the SendMessage
  call's), and a background shell the agent launched finishing (its notification wakes the agent; the `tool_use_id` stays the registry's
  last one). The resumed agent's own frames keep `parent_tool_use_id` = the **original** Agent call (= its meta's `toolUseId`), so live
  and on-disk nesting agree. A run's `usage.duration_ms` counts from the task's **first** start (2,176 ms and 3,071 ms in the probe, the
  time since the first `task_started`), and `total_tokens` does not add up across runs.
- **Parents** [E][S]. `parent_task_id` (on `task_started` and on level entries, which keep it after the parent ends) names the
  `local_agent` task whose agent launched this sub-agent, shell, monitor or workflow: a nested agent (`spawn_depth` 2) or a shell a
  sub-agent ran (whose `task_started` also has `owned_by_subagent:true`). Absent for the main thread, a teammate or an agent inside a
  workflow; a resumed agent keeps its original parent; the parent may be foreground or ended, so an unknown id is no parent. The CLI
  derives it from `parentAgentId` (agents), `spawnerAgentId` (workflows) or `agentId` (bash and monitors). The meta's `parentAgentId` says
  the same on disk.
- **`agent_id` on sub-agent frames** [E]. Forwarded sub-agent `assistant`/`user` frames carry `agent_id` (= its task id),
  `subagent_type` and `task_description`. Nesting by `parent_tool_use_id` was already right (a nested agent's frames name the inner Agent
  call), so `agent_id` is not needed for it.
- **Effort** [E][S]. The Agent tool's new `effort` input (`low|medium|high|xhigh|max`; the model is told to set it only when asked; ignored
  for a fork) reaches the agent and its `agent-<id>.meta.json` as `effort` (absent when none was asked). 2.1.284 writes no effort; the
  `async_launched` result and `workflow_progress` entries carry none.
- **Completion order** [E]. When a task ends, 2.1.292 sends `task_updated {status, end_time}` → `task_notification` →
  `background_tasks_changed` without it, all within a millisecond; 2.1.284 sent the level first. Both orders settle the same; only
  2.1.284's showed a same-millisecond "ended" before the notification. `stop_task` ends a task the same way.
- **`get_task_output`** [E][S]. Request `{subtype:'get_task_output', task_id}` → `{output, total_bytes, truncated}`: at most the **last
  8,192 bytes** of what the command wrote, decoded as UTF-8, escape codes raw (a 20,038-byte output came back as 8,192 bytes starting
  mid-line, `truncated:true`); `''` before the command writes anything. After the command ends the tail closes with `\n[exited with code N]\n`
  (or `\n[killed]\n` after a time-limit stop) and stays readable (checked 7 s after the end). Errors: `get_task_output: task_id must be a
  string`; `get_task_output: no shell or Monitor task with that task_id in this session` (an agent's id, or any id that is not a
  `local_bash` task — so `monitor_mcp`/`monitor_ws` monitors are refused); an unknown id shaped like a shell's (`b` + 8 base36) reads as
  empty; `get_task_output is not available on this connection` on a lane that redacts what it persists. Never read the `output_file`
  itself (above). MuxCode reads it only for a live chat process (ARCHITECTURE §5.8 `taskOutput`).
- **Background time limit** [E][S]. 2.1.292 stops a background `Bash` command of an **unattended** session at a deadline; 2.1.284 has no
  limit. The gate: `J6()` = the process is non-interactive (`-p`, `--print`, `--init-only`, `--sdk-url`, or **stdout not a TTY** — every
  MuxCode chat session) and its entrypoint is not `claude-desktop`, `claude-desktop-3p`, `local-agent` or `claude-vscode`; not disabled by
  the host (only `claude mcp serve` disables it); and the remote flag `tengu_cosmic_shore` (default on). MuxCode's terminals run the TUI on a
  pty, so they have none. Values: background default `max(1,800,000 ms, BASH_DEFAULT_TIMEOUT_MS)` (30 min; 10 min for a single-shot `-p`
  string prompt), background max `min(max(7,200,000 ms, foreground max), 2^31−1)` (2 h); a `run_in_background` call's `timeout` gives
  `min(timeout, max)`; a command moved to the background later gets the default from the move (its result says "If it is still running
  after 30m in the background, it will be stopped"); Monitor tasks have no deadline. No settings key and no initialize field change it;
  the documented `BASH_MAX_TIMEOUT_MS` (raises the max, and the foreground max with it) and `BASH_DEFAULT_TIMEOUT_MS` (raises the default,
  and the 2-minute foreground default with it) can only raise it, and a profile's own settings `env` beats the process env. No frame
  carries the deadline. At the limit the host gets `task_updated {status:'killed', end_time}` → `task_notification {status:'stopped',
  summary:'Background command "<description>" was stopped after reaching its background time limit'}` (no `reason`) →
  `background_tasks_changed`, then the CLI starts a **turn of its own**: the transcript gets a `user` record of origin
  `task-notification` with `<status>killed</status>`, that `<summary>` and a `<note>` telling the model to start it again with a longer
  `timeout` or report it, and the model answers. Only the summary text tells a time-limit stop from others: `stop_task` says
  `Background command "<d>" was stopped` (on 2.1.292; one sent right after the start gave the bare description, below), the SIGTERM
  teardown sends the bare description with `output_file:""`, and `reason: 'worker_restart'` (the SDK's only reason) is a worker restart.
  To restart it the model needs a new call; nothing in the protocol restarts a task.

**CLI 2.1.319 and 2.1.321** (2026-11-10; [E] §8.4's lab, where the mock played the model and ran two background `Bash` calls with
`timeout: 2000`, a 1,132-character command with no description and a `sleep 31` with a 1,140-character one, then a `sleep 600` that
`stop_task` ended; [B] the two binaries):
- **A long summary is trimmed in the transcript, 2.1.321** [E][B]. Both commands stopped at 2 s with the frames above, and the
  `system/task_notification` summary stays whole on both binaries (1,206 and 1,214 characters, ending " was stopped after reaching its
  background time limit"). The `task-notification` record's `<summary>` over 1,000 characters becomes its first 500,
  `\n\n... [406 characters truncated] ...\n\n` and its last 300 (838 characters here), cut over the whole text, so the suffix always
  survives; 2.1.319 keeps it whole. MuxCode's reducer (`background.ts`, bundled into the lab) reads `stopReason: 'time_limit'` both ways,
  live and on reload; its `matchTag` spans the marker's newlines [E].
- **The background limits** [E][B]. The model is still told "default 1800000 ms, max 7200000 ms". On both binaries the two numbers are
  server flags' defaults — the default `max(tengu_rustling_gizmo ?? 1,800,000, BASH_DEFAULT_TIMEOUT_MS or 120,000)` within the max, the
  max `min(max(tengu_crispy_glade ?? 7,200,000, the foreground max), 2^31−1)` [B] — so 30 minutes holds for stream-json unless a server
  flag says otherwise (every flag sat at its default in the lab).
- **`stop_task`'s summary** [E]. The `stop_task` answered `{}`, and its `task_notification.summary` was the bare description ("Lab
  sleeper"), with no reason, on both: the stop came 11–12 ms after `task_started`, so a later one may read as above (not a 2.1.321
  change). MuxCode reads no reason from a stop's summary.

**CLI 2.1.321 and 2.1.322** (2026-11-12; [E] the 2.1.322 pass's lab, the mock playing the model; MuxCode's `background.ts` bundled and run
over its logs):
- **Held**: a shell's own end (`task_updated` → `task_notification` → `background_tasks_changed` within 6 ms, "completed (exit code 0)" /
  "failed with exit code 3", the wake turn), `get_task_output` as in the 2.1.292 block (the tail ends `\n[killed]\n` after a `stop_task`
  too), and the time-limit stop over 1,000 characters (the frame's summary whole, the transcript's 838 characters, the suffix kept, read as
  `time_limit` live and on reload).
- **`stop_task`'s summary, corrected**: the frame's summary is the bare description 0–1 ms and 3.1 s after the start alike, so a stop
  3.1 s in did not read as above either (no later one was run). The transcript gets a `queue-operation` `enqueue`, then `remove`,
  holding `<status>killed</status>` and `Task "<d>" was stopped by the user or by the app connected to this session`, no `user` record,
  and no turn of the CLI's own follows.
  So a stopped shell now has three wordings: the frames' bare description (`stop_task` and SIGTERM), that `Task "<d>" was stopped…`
  (`stop_task`, in the transcript) and `Background command "<d>" was stopped` (SIGTERM, a `queue-operation` record; §5.4).
- **The reload gap** (open, ARCHITECTURE §9.81): on reload MuxCode's reducer shows **no task** for a background shell that `stop_task` or
  SIGTERM stopped, with or without that `queue-operation` record, since that record is its only trace and the reducer reads no Bash
  launch; after a resume or fork the shell shows as `other`, `stopped`, from the CLI's "didn't finish" record (§5.4). Live, a SIGTERM
  stop shows as `stopped`, also when only the `task_notification` came. `backgroundDisk.ts` was not run.

### 5.9 Permission modes

Verified against CLI 2.1.273 / SDK 0.3.273 by read-only inspection of the SDK (`sdk.d.ts`/`sdk.mjs`) and the bundled binary
(`scratchpad/reports/permission-research.md`); **re-verified on 2.1.284** [E] (2026-09-29): the mode enum and the bypass-not-launched and
unknown-mode texts are identical on both binaries, and 2.1.284 adds an `error_code` to each rejection (§5.6); **re-verified on 2.1.292**
[E] (2026-10-07) for the same texts, plus plan mode on resume (below). **Cite this subsection as TF 5.9.** MuxCode surfaces every mode per session (Ask / Accept
edits / Plan / Auto / Don't ask / Bypass); the helper contract is `src/shared/permissionModes.ts` (ARCHITECTURE §2). Decode leniently.

**Enum and runtime map** [S]. `PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'` (sdk.d.ts).
The binary's canonical sorted list is `["acceptEdits","auto","bypassPermissions","default","dontAsk","plan"]`, and `"manual"` is an accepted
**alias for `default`** (it is not a distinct `PermissionMode` value — MuxCode never stores it). Runtime behaviour: `auto` → classify,
`bypassPermissions` → allow, `dontAsk` → deny, everything else → ask. **Valid `settings.defaultPermissionMode` = `acceptEdits | plan | default
| auto` only** — `bypassPermissions` and `dontAsk` are not accepted as defaults (`permissionModes.isDefaultableMode`).

**Bypass: two distinct flags** [S] LB. Do not confuse them:
- `--allow-dangerously-skip-permissions` = the **availability gate** only. The SDK's `allowDangerouslySkipPermissions` option maps to THIS.
  **This is the flag MuxCode emits** (via `args.ts` `allowBypass`), and only when the mode is `bypassPermissions` and `allowBypassPermissions`
  is on.
- `--dangerously-skip-permissions` = the interactive shorthand that *also sets* `mode=bypassPermissions`. **The host must never emit the bare
  flag.**
- `--permission-mode bypassPermissions` sets the mode only; it still needs the gate flag to be honoured.
- SDK argv mapping (sdk.mjs): always `--permission-mode <mode>`; add `--allow-dangerously-skip-permissions` when the option is set.
- Spawning with `--allow-dangerously-skip-permissions --permission-mode default` and then switching to bypass mid-session WORKS. **A session
  spawned WITHOUT the gate flag cannot enter bypass mid-session** — it must be respawned/resumed with the flag (ARCHITECTURE §5.8).
- **Unconfirmed** [I]: whether the gate flag alone satisfies bypass on a non-interactive stream-json spawn without the persisted
  `bypassPermissionsModeAccepted` consent (the binary marks bypass "unconsented" until a one-time interactive accept). The SDK treats the flag
  as the intentional opt-in, so it is likely sufficient; MuxCode handles a refusal gracefully via the revert-and-notice path below, whose
  remediation is to run `claude --dangerously-skip-permissions` once in a terminal to accept the disclaimer.

**Exact mid-session `set_permission_mode` rejection strings** [S] LB. They arrive as a `control_response` with `subtype:"error"`; match the
text to revert the mode indicator to the last-confirmed value and surface the message:
- policy-disabled: `Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration`
- not launched with flag: `Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions`
- restricted mode: `bypassPermissions not supported in restricted mode`
- unknown mode: `Cannot set permission mode: must be one of acceptEdits, auto, bypassPermissions, default, dontAsk, plan`
- auto unavailable: `Cannot set permission mode to auto` (optionally `…: <reason>`)

**Managed / org policy** [S]. Availability is not reported on the wire — derive it from your own settings plus catching the rejections above.
- Bypass off: managed `permissions.disableBypassPermissionsMode === "disable"` → the policy-disabled error mid-session, or a startup fallback to
  `default` with the notification "Bypass permissions mode was disabled by settings".
- Auto off: managed `permissions.disableAutoMode === "disable"` → warn "auto mode disabled: disableAutoMode in settings".
- **No `system/init` / initialize field lists the allowed or disabled modes.** Current mode only: `system/init.permissionMode` and the
  initialize response `current_permission_mode`. A `set_permission_mode` success echoes `{mode?}` (headless) and the next per-turn `system/init`
  re-emits `permissionMode` (newest wins); there is no dedicated `mode_changed` frame.

**Shift+Tab cycle order (binary `qXe`)** [S]. `default → acceptEdits → plan → [bypassPermissions if available & not policy-disabled] → [auto
if its gate is on] → default`.
- Base with no extras: `default → acceptEdits → plan → default`.
- `bypassPermissions` sits right after `plan`, skipped unless available; `auto` after bypass, skipped unless gated on.
- **`dontAsk` is NOT in the cycle** — it is menu-only. (MuxCode's `permissionModes.CYCLE_ORDER` mirrors this;
  `availableCycleModes`/`nextMode` filter bypass and auto by availability.)
- TUI labels/colours: `default`="Manual", `plan`="Plan"/planMode, `acceptEdits`="Accept edits"/autoAccept, `auto`="Auto"/warning,
  `bypassPermissions`="Bypass Permissions"/error, `dontAsk`="Don't Ask"/error. Privilege rank: `plan`:0, `default`/`dontAsk`:1, `acceptEdits`:2,
  `auto`:3, `bypassPermissions`:4. (MuxCode's own `MODE_META` titles are "Ask"/"Accept edits"/"Plan"/"Auto"/"Bypass"/"Don't ask".)

**Auto mode** [S]. Tier-gated (`pro|max|team`) plus model-supported plus a one-time opt-in. The classifier runs CLI-side; `can_use_tool` fires
only for escalated actions (carries `classifier_approvable`). The host just answers prompts as they arrive — the ask frequency is CLI-side. In a
cloud session: "No other permission modes are available in this cloud session".

**`dontAsk` mode** [S]. Denies anything not pre-approved, with no prompt. Denials surface via `system/permission_denied` (best-effort) and,
authoritatively, `result.permission_denials[]`. No host action — do not prompt. Launch marks `plan` and `dontAsk` `required:true` (applied via a
launch-time `set_permission_mode` convergence).

**Plan mode + ExitPlanMode** [S] LB.
- **The `ExitPlanMode` tool input does NOT carry the plan** — the CLI reads it from a plan file. `ExitPlanModeInput` has only a deprecated
  `allowedPrompts`. So the host renders the plan from the transcript (the most recent assistant text item written just before the tool call).
  The plan text can also reach the host via the user-dialog kind `permission_exit_plan_mode_v2`, payload `{requestId, toolName,
  permissionResult, plan}` (needs `supportedDialogKinds` + `onUserDialog`); the `can_use_tool` path carries `permission_suggestions
  [{type:"setMode",mode:"acceptEdits",destination:"session"}]`.
- **Host answers** (the `PermissionResult` sent to the pending `ExitPlanMode` `can_use_tool` request):
  - approve & auto-accept edits → `{behavior:'allow', updatedPermissions:[{type:'setMode',mode:'acceptEdits',destination:'session'}]}`
  - approve & ask before edits → `{behavior:'allow', updatedPermissions:[{type:'setMode',mode:'default',destination:'session'}]}`
  - keep planning → `{behavior:'deny', message:'<feedback>'}` (mode stays `plan`).
  The CLI emits `[Plan Approved] …` / `[Plan Rejected] …`. The resulting `setMode` flows through the normal permission path (it is stored on the
  conversation like `setPermissionMode`, no second control request). `setMode` validation: `mode ∈ enum(+manual)`; `destination ∈
  userSettings|projectSettings|localSettings|session|cliArg`. Optional `planModeInstructions` (sdk.d.ts) replaces the plan-mode body.

**Plan mode on resume: an explicit `--permission-mode` wins** [S][E] LB (2.1.284 and 2.1.292, 2026-10-07). A transcript keeps the mode on its
user records (`permissionMode:"plan"`); a session resumed with plan mode still open re-enters it — but only when no mode was given on the
command line and the session is not a fork.
- **stream-json / `-p`** (MuxCode's sessions): the gate is `OGn({sdkUrl, permissionModeSuppliedOnInvocation, forkSession})` in 2.1.292 —
  `if(!enabled||forkSession) return false; return !!sdkUrl || permissionModeSuppliedOnInvocation===false` — where "supplied" is
  `Boolean(dangerouslySkipPermissions || cli.permissionMode || agent frontmatter mode)`; 2.1.284 has the identical function (`gc`). [S]
- **The interactive terminal** (2.1.290's `--continue` / `--resume <id>`, 2.1.292's picker and `/resume`, per the changelog [D]): 2.1.292's
  `planModeOnInteractiveResume` is pinned by `startupModePinned` (the flag, or an agent's mode) and skips a fork (`xRs`), and the stored-mode
  restore (`Ae(…, permissionModeCliSet || …)`) returns early when the flag was set. Only a `/resume` typed inside a running session ignores the
  flag (lane `interactive_slash`). None of these names exist in 2.1.284. [S]; not run in a PTY.
- **Probe** [E] (a fresh plan-mode session per variant, a mock API turn, then a resume; identical on both binaries): an explicit
  `--permission-mode default` resumes in `default` and `acceptEdits` in `acceptEdits` (`system/init` and `initialize.current_permission_mode`
  agree); no flag restores `plan` (debug: "[planModeResume] re-entering plan mode from the transcript's open plan segment (was default)"); a
  `--fork-session --session-id` never does, flag or not. An explicit-`default` resume writes a `default` user record, which closes the segment.
- **MuxCode** passes `--permission-mode` on every session and terminal spawn (`args.ts`, `TerminalManager`), so a resume runs in the mode
  MuxCode stored, and SessionManager still reconciles a `system/init` mode that differs from the one it launched (ARCHITECTURE §5.8).

**Mods Claude writes: the mode decides, 2.1.321** [B][D] (read 2026-11-10 in the 2.1.319 and 2.1.321 binaries and the changelog; not run).
A mod is a plugin with a hooks module, code that runs with the session's access. One Claude writes during a session (under `<config
dir>/dev-mods/`) loads only once mod hot-reloading is on for that session. 2.1.319 always asked first — "Turn on the mods Claude writes in
this session?", header "Mods", choices "Turn them on" and "Not now", and "How does this work?", which explains and asks again — as an
AskUserQuestion `can_use_tool` that only a person may answer, so it reaches MuxCode as a question card (§5.5); since 2.1.318 the CLI adds
a record of the answer [D]. **2.1.321 turns it on without the question in `bypassPermissions`, and in `auto` while auto mode is in
force** (the model is told "The permission mode turned on mod hot-reloading for this session…"), and **never loads such mods in
`dontAsk`**, a new refusal ("the session is in dontAsk mode") beside the older ones (`disableAllHooks`, an organisation's hook or plugin
policy, hooks modules switched off, safe and bare mode, an untrusted workspace, a cloud session with no disk); `default`, `acceptEdits`
and `plan` still ask [B]. The changelog adds that this holds even under a managed `allowUnsandboxedCommands: false` or
`allowManagedDomainsOnly`, and that a mod's own `$.tool.call` and `$.mcp.call` now raise no permission prompt in any mode, deny rules and
organisation policy still applying [D]. MuxCode keeps the hot reload: it does not set `CLAUDE_CODE_PLUGIN_DIR_WATCH` (and `buildChildEnv`
drops an inherited one), so since 2.1.321 a chat session, which is headless, reloads a `.claude/skills` mod when its files change, as an
interactive session already did [D]. It adds no notice of its own when mods load.

### 5.10 Ultracode (session flag)

Written from SDK 0.3.273 (`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`) by read-only inspection, re-verified against CLI 2.1.280
with a real account [R], then **re-verified against the pinned 2.1.284 on 2026-09-29 — where the coupling with effort changed** [E][S]
(binary reads, and offline probes of both binaries with a scratch profile, no credentials and no model call), and its `set_model` rows
on 2026-09-30 [E][S]. **Held on 2.1.292** [E] (2026-10-07, §8.4 item 7, signed out, a `settings.json` of `{"ultracode": true}`): all 18
steps of the `set_model` rows (groups A–D) give the same `get_settings.applied` on 2.1.284 and 2.1.292. **Held on 2.1.312** [E]
(2026-10-28, signed out, both binaries side by side): the coupling table below gives the same `effort`, `ultracode`, `ultracodeRequested`
and `ultracodeAvailable` at every step on Fable; 2.1.312's `haiku` is Haiku 5.5, which takes every level and can run ultracode
(`ultracodeAvailable: true`; it runs the same column as Fable, from its own default, medium), so the model that cannot run it is Haiku 4.5
named by id (`claude-haiku-4-5-20251001`: no effort, `ultracodeAvailable: false`, the 2.1.292 Haiku column below), and a settings file's
ultracode starts a Haiku 5.5 session at medium / on, which `{effortLevel:'high'}` then turns off. **Held on 2.1.319 and 2.1.321** [E]
(2026-11-10, signed out, both binaries side by side): item 7's 18 steps with Haiku 4.5 named by id are identical and equal the
`set_model` table below, and the coupling table's rule holds at every step on `--model fable`; but 2.1.321's `fable` is Fable 5.2, which starts at
**medium**, so its `{effortLevel:null}` row reads medium / off there, the other 12 rows as below (2.1.319, on Fable 5.1, matches the
table exactly). **Held on 2.1.322** [E] (2026-11-12, both binaries side by side, signed out and with a dummy key against a mock): with
the key, item 7's 18 steps with Haiku 4.5 named by id are identical and equal the `set_model` table below; signed out they are identical
too, but there each `set_model` to the id answers `check_failed` and the session keeps its model (§5.6). The coupling table reads the same
at every step on `--model fable`, both ways, its `{effortLevel:null}` row at medium / off as on 2.1.321, and Haiku 5.5, Opus 5.5 and
Sonnet 5.5 read the Fable column. **Cite this subsection as TF 5.10.** Ultracode is a session-scoped boolean that MuxCode drives over the control protocol; there is no launch argument for it.

- **What it is** [S]. `Settings.ultracode?: boolean` (sdk.d.ts). 0.3.280 described it as "**xhigh effort plus standing dynamic-workflow
  orchestration**"; 0.3.284 as "standing dynamic-workflow orchestration **at any effort level** … Requires workflows to be enabled and a
  model that supports ultracode." It is **session-scoped**: typically provided via `--settings` or the `apply_flag_settings` control
  request, and interactive toggles never persist it. Since 2026-10-28 MuxCode presents it that way too: a switch beside the effort level,
  running at whatever level is picked (ARCHITECTURE §5.8). Until then it showed ultracode as xhigh + orchestration (the top stop of the
  effort control), a pairing that since 2.1.284 had been MuxCode's own, not the CLI's (below).
- **A model can run it** iff it is xhigh-capable: its effort levels include `'xhigh'` (initialize `models[].supportedEffortLevels`;
  `shared/effort.ts supportsUltracode`). On 2.1.284 "a model that supports ultracode" is still that predicate [S] (`ZT(model)` = workflows
  on and `n9e(model)`, the xhigh test), and `get_settings` says so directly (`ultracodeAvailable`, below): Opus 5.5, Sonnet 5.5, Sonnet 5
  and Fable true, Haiku false [E].
- **Turning it on / off** [S][R]. Streaming input only (MuxCode is). Via the query method `applyFlagSettings` → the `apply_flag_settings`
  control request, wire shape `{ settings: { ultracode: <value> } }`:
  - `ultracode: true` requests it; `ultracode: null` (and `false`) turns it **off keeping the current effort** (sdk.d.ts: "`ultracode` to off
    with the current effort kept"). `undefined` is dropped by JSON serialization and has no effect, so send `null`, not `undefined`.
  - `{ effortLevel: 'ultracode' }` (what `/effort ultracode` sends) turns it on **at xhigh**, on both versions [E].
- **No rejection over stream-json** [E][S] (**corrected** — this section said the CLI refuses an unavailable ultracode with "ultracode is
  not available"). On 2.1.280 and 2.1.284 alike, `{ ultracode: true }` on a session that cannot run it (Haiku; workflows off) answers
  **success**. 2.1.280 then simply stayed off; 2.1.284 records the request and reports it as not in effect. The text `apply_flag_settings:
  ultracode is not available for this session (<model> does not support it | dynamic workflows are off)` and the code
  `ultracode_unavailable` exist in both binaries only in the **Remote Control bridge's** handler (telemetry `bridge_flag_settings`), never on
  stdio. So a host learns availability from `get_settings`, and may keep a text match only as a lenient fallback.
- **Readback** [R][E]. There is no dedicated `ultracode` frame; read it back through `get_settings` (`applied`, TF 5.6). `applied.ultracode`
  can be `true` at session start, from the user's own settings, before the host has sent anything — read it rather than assume off.
  **On 2.1.284 that start keeps the session's own level** [E] (2026-09-30, a scratch profile whose `settings.json` is `{"ultracode":
  true}`, `--model sonnet`, no credentials, a fake `security` first on `PATH`): `get_settings` reports `effort: "medium"` (Sonnet 5.5's
  default), `ultracode: true`, `ultracodeRequested: true`; with `--effort high`, `high` / on. 2.1.280 raised such a start to xhigh. From
  there the coupling below holds: `{ultracode:true, effortLevel:'xhigh'}` gives xhigh / on, a level that moves it (`high`) turns it off,
  `{ultracode:null}` turns it off keeping the level. The CLI's `A3n()` reads it: `settings.ultracode === true || effort === 'ultracode'` [S].
  MuxCode shows such a start as it runs (ARCHITECTURE §5.8; until 2026-10-28 it paired it with xhigh), stores nothing, sends any level
  with `ultracode: true` beside it while it is on (a bare level that moves the session's level would turn it off, the coupling below), and
  reads `applied.ultracode` back after any level it sends while ultracode may be on, and after every model change, which can turn it on or
  off with no level sent (the `set_model` rows below).
  **2.1.284 adds two keys** (not in sdk.d.ts): `applied.ultracodeRequested` — the flag, or `/effort ultracode`, whether or not it can take
  effect — and `applied.ultracodeAvailable` — workflows on and a model that supports it ("Hosts should offer an Ultracode control only while
  this is true", the CLI's own schema text). `applied.ultracode` is now `requested && available` (`Dx(ultracode, model)`), independent of
  effort; on 2.1.280 it was `requested && workflows && effort === 'xhigh'`.
  **`effective` is not `applied`** [E] (2.1.321 and 2.1.322, 2026-11-12): after a level move has turned ultracode off,
  `get_settings.effective.ultracode` still reads `true` (the flag layer keeps the key) while `applied.ultracode` and
  `applied.ultracodeRequested` read false. MuxCode reads `applied`. With `{"disableWorkflows": true}` in the user settings, or
  `CLAUDE_CODE_DISABLE_WORKFLOWS=1`, the table's 13 requests all answer success, with `ultracode` and `ultracodeAvailable` false throughout.
- **The coupling with effort** [E] — the same sequence of `apply_flag_settings` requests, each followed by `get_settings`, on Fable (default
  effort `high`) with both binaries (`effort` / `ultracode` applied):

  | Request | 2.1.280 | 2.1.284 |
  |---|---|---|
  | `{effortLevel:'high'}` | high / off | high / off |
  | `{ultracode:true}` | **xhigh** / on | **high** / on |
  | `{effortLevel:'xhigh'}` (moves the level) | xhigh / on | xhigh / **off** |
  | `{ultracode:true}` | xhigh / on | xhigh / on |
  | `{effortLevel:'xhigh'}` again (same level) | xhigh / on | xhigh / on |
  | `{effortLevel:'medium'}` | medium / off | medium / off |
  | `{ultracode:true, effortLevel:'xhigh'}` | xhigh / on | xhigh / on |
  | `{ultracode:null}` | xhigh / off | xhigh / off |
  | `{ultracode:true, effortLevel:'low'}` | **xhigh** / on (ultracode wins) | **low** / on |
  | `{effortLevel:null}` | high / off | high / off |
  | `{effortLevel:'ultracode'}` | xhigh / on | xhigh / on |
  | `{effortLevel:'bogus'}` | xhigh / on (neither changes) | xhigh / on |
  | `{ultracode:false}` | xhigh / off | xhigh / off |

  So on **2.1.280** ultracode *was* xhigh: `{ultracode:true}` forced `applied.effort` to `'xhigh'`; any valid level other than `'xhigh'` —
  `null`, the model's default, included — turned it off; `'xhigh'` kept it; and ultracode won over a level in the same request. On
  **2.1.284** the two are independent flags with one rule tying them [S] (the stream-json applier; `Wun`): `{ultracode}` never touches the
  effort, a request carrying both keys applies both, and an `effortLevel` sent **without** an `ultracode` key turns ultracode off when it
  **moves the session's level** — compared with the session's own level (also as the model would clamp the one asked for), or, with none
  set, by what each resolves to — and leaves it on when it names the level the session already has. On Haiku the same sequence keeps
  `applied.ultracode` false throughout while `ultracodeRequested` follows the same rule [E].
- **A model change keeps the session's level and the ultracode flag** [E][S] (2026-09-30, the pinned 2.1.284 offline: a scratch `HOME`
  and `CLAUDE_CONFIG_DIR` whose `settings.json` is `{"ultracode": true}`, `USER` set, a fake `security`, `open` and `osascript` first on
  `PATH`, no credentials, no model call). `set_model`'s handler (`fYr`) applies the model and touches neither the effort nor ultracode,
  and `applied.ultracode` is then the flag AND the new model's availability — so the model alone turns ultracode on or off, with no level
  sent (`effort` / `ultracode` applied, and `ultracodeRequested`):

  | Start, then each request in turn | Applied |
  |---|---|
  | `--model haiku` | Haiku: null / off, requested (unavailable) |
  | `set_model sonnet` | Sonnet 5.5: **medium / on**, requested |
  | `set_model haiku` | Haiku: null / off, requested |
  | `set_model opus` | Opus 5.5: medium / on, requested |
  | `--model opus`, then `{ultracode:true, effortLevel:'xhigh'}` | Opus 5.5: xhigh / on, requested |
  | `set_model sonnet` | Sonnet 5.5: xhigh / on, requested |
  | `set_model haiku` | Haiku: null / off, requested |
  | `{effortLevel:'high'}` (moves Haiku's level) | Haiku: null / off, **not** requested |
  | `set_model sonnet` | Sonnet 5.5: high / off, not requested |
  | `--model opus`, paired, then `{ultracode:null}` | Opus 5.5: xhigh / off, not requested |
  | `set_model haiku`, then `set_model sonnet` | Haiku: null / off; Sonnet 5.5: xhigh / off; not requested |
  | `--model haiku`, then `{effortLevel:null}` (does not move it) | Haiku: null / off, requested |
  | `set_model sonnet` | Sonnet 5.5: medium / on, requested |

  A per-model effort in the settings (`modelSettings.<model>.effortLevel`, what `/effort` and `update_settings` with source
  `userSettings` save) does not replace a session level: a paired session read xhigh / on after `set_model sonnet` with
  `modelSettings.claude-sonnet-5-5.effortLevel: "low"` in the file, and after `set_model opus` with `"low"` saved for Opus through
  `update_settings`. So a model change needs nothing sent to keep the session's level and flag, and a host that shows ultracode reads
  `applied.ultracode` back after every model change (ARCHITECTURE §5.8 `syncEffort`). **But it is the level a session starts at**
  [E] (2.1.321 and 2.1.322, 2026-11-12, signed out, the settings-file half; the `update_settings` half was not run): with
  `modelSettings.claude-sonnet-5-5.effortLevel: "low"` in the file, `--model sonnet` with no `--effort` starts at low; `{effortLevel:null}`
  then reads medium (the model's own default, not the saved level) and counts as a move (ultracode off), and the saved level does not
  come back after `set_model` to another model and back. A paired session keeps xhigh / on across `set_model sonnet`, as above.
- **What a host that keeps the two independent sends** [E] (MuxCode since 2026-10-28, ARCHITECTURE §5.8): ON as `{ ultracode: true }`
  and OFF as `{ ultracode: null }`, neither touching the level; a level as `{ effortLevel, ultracode: true }` while ultracode is on — a
  bare level that moves the session's level would turn it off (the rule above) — and alone otherwise. On a session that cannot run it the
  flag rides along harmlessly: it stays requested, not in effect, and a later model that can run it turns it on with nothing sent
  (`set_model` keeps the flag, the rows below). A host that means "ultracode = xhigh" (MuxCode until 2026-10-28) sends ON as one request
  with both keys, `{ ultracode: true, effortLevel: 'xhigh' }`, the only form that yields xhigh + ultracode on both 2.1.280 and 2.1.284.
- **Separate from the prompt keyword** [S]. `Options.ultracodeKeyword` (sdk.d.ts) — "the 'ultracode' keyword trigger: including the keyword in
  a prompt opts that turn into the Workflow tool" — is a different, per-prompt mechanism and is NOT the session flag; MuxCode drives only the
  `Settings.ultracode` session flag above.
- **The fake CLI** (`tests/fixtures/fake-claude.mjs`) follows the 2.1.284 column: the whole table above, run against it and the real
  binary on Fable and Haiku, gives the same `effort`, `ultracode`, `ultracodeRequested` and `ultracodeAvailable` at every step [E]. It also
  starts a session with ultracode on from the profile's `settings.json` `"ultracode": true`, at the session's own level, as above, and its
  `set_model` keeps the level and the flag: `fake-claude.smoke.mjs` runs the `set_model` rows above against it and gets the same answers.
  Re-run beside 2.1.321 and 2.1.322 on 2026-11-12 [E], with the same answers: the coupling table gives the same `effort`, `ultracode`,
  `ultracodeRequested` and `ultracodeAvailable` at every step on Fable 5.2, Haiku 5.5, Haiku 4.5 by id, Opus 5.5 and Sonnet 5.5, and so
  do the `set_model` rows, with Haiku 4.5 named by id and a dummy key and with the alias `haiku` both ways. Signed out, its `set_model` to
  a full id switches the model where the binary answers `check_failed` and keeps its own, and it reads neither `disableWorkflows`,
  `CLAUDE_CODE_DISABLE_WORKFLOWS` nor `modelSettings` (ARCHITECTURE §7).

### 5.11 Scheduled prompts: routines, `/loop` and Desktop scheduled tasks

Claude Code has three scheduling models. MuxCode's routines mirror the third, using the CLI's cron dialect. (Re-read on 2.1.284 [S]: the
cron words and the scheduler strings cited below are unchanged.)

- **Cloud routines** [S][D] (`/schedule`, alias `/routines`; https://code.claude.com/docs/en/routines). A saved prompt with repositories and
  connectors that runs in Anthropic's cloud, each run in a new isolated session. The schedule is a 5-field cron in **UTC** with a minimum
  interval of one hour (`*/30 * * * *` is rejected), or a one-off `run_once_at`. API and GitHub-event triggers exist too. Start times are
  staggered by a few minutes and daily runs are capped per plan (Pro 5, Max 15, Team/Enterprise 25 [D]). MuxCode can't use them: they run on
  Anthropic's machines in a cloud environment, not on the local accounts.
- **In-session scheduling** [S] (CLI 2.1.273). The CronCreate / CronList / CronDelete tools (`cron`, `prompt`, `recurring` default true,
  `durable` default false) and ScheduleWakeup (60–3600 s), which `/loop` uses. Jobs belong to one running session:
  - The scheduler checks every second but not during a turn. A due job is queued into the **same** conversation as a `priority: "later"`
    prompt; a job that came due during a turn fires once when it ends.
  - Durable jobs are kept in `<project>/.claude/scheduled_tasks.json`, with `.claude/scheduled_tasks.lock` so one session per project runs them.
  - Recurring jobs expire 7 days after creation, and fire with a jitter of up to 30 minutes.

  They don't fit MuxCode: every job needs a live process, and every run lands in one ever-growing conversation.
- **Desktop local scheduled tasks** [D] (https://code.claude.com/docs/en/desktop-scheduled-tasks). The Desktop app checks every minute while
  it is open; each run starts a fresh session and sends a notification.
  - Presets: Manual, Hourly, Daily (default 9:00 AM), Weekdays, Weekly.
  - Missed runs: a run due while the computer sleeps is skipped. On app start or wake exactly one catch-up runs for the most recent missed
    time within 7 days; older ones are dropped.
  - Run history includes skipped runs with a reason, e.g. "previous run was still in progress".
  - Each task has its own permission mode, and a run stops at a permission prompt until someone answers it.
  - Controls: Run now, Active/Paused, Edit, Delete.
- **The CLI's cron dialect** [S] (2.1.273 parser, used by CronCreate):
  - Exactly 5 fields. Each is a comma list of `*`, `*/N`, `N`, `A-B` or `A-B/N`; there is no `N/S` and no names, `L`, `W`, `?` or `#`.
  - Ranges: minute 0–59, hour 0–23, day of month 1–31, month 1–12, day of week 0–6 with 7 also Sunday.
  - When both day fields are restricted, a date matches either one (vixie cron). A field that expands to every value counts as unrestricted.
  - Times are local. The next run is searched minute by minute up to 366 days ahead, and an expression with no match in that time is
    rejected. Daylight-saving changes get no special handling.
  - Schedules in words (the CLI's `humanSchedule`, local time): with hour, day of month, month and day of week all `*`, a minute of `*` or
    `*/1` is "Every minute", `*/N` "Every N minutes", `0` "Every hour", `M` "Every hour at :MM". A number of minutes with an hour of `*/N`
    (every day) is "Every N hours" (N = 1: "Every hour"), plus " at :MM" when the minute isn't 0. Numbers for both, every day: "Every day at
    9:00 AM"; a single-digit day of week "Every Monday at 9:00 AM" (7 = Sunday); `1-5` "Weekdays at 9:00 AM". Anything else shows as the
    raw cron. [S]
- **MuxCode** (ARCHITECTURE §2c, §5.17) follows the Desktop model with the CLI's dialect. Its main process checks every 30 s and on wake
  (`powerMonitor 'resume'`).
  - Each run creates a new MuxCode session with `conversations.create` + `send`, on the routine's account, model, effort and permission mode.
  - One catch-up runs for the latest missed slot within 7 days; older slots are recorded as skipped.
  - A scheduled run is skipped while the previous run's session is still busy, or when the account is limited or disconnected (checked
    before spawning).
  - There is no jitter (the runs are one user's, not a fleet's) and no expiry.
  - Routines live in `<userData>/routines.json`, never in a Claude profile or a project's `.claude` folder. The single-instance lock, which is
    scoped to userData, stops a second app instance from running the same routines.

### 5.12 Prompt history (↑ / ↓)

CLI 2.1.273's prompt input, read statically from the binary [S], plus https://code.claude.com/docs/en/keybindings [D]. On 2.1.284 a
stream-json run still writes no `history.jsonl` [E].

- **Storage.** `<configDir>/history.jsonl`, appended under a lock with mode 0600, one line per prompt:
  `{"display","pastedContents":{…},"timestamp","project","sessionId"}`.
  - `display` is the text as typed, placeholders included. `project` is the launch directory, compared as an exact string. `timestamp` is
    epoch ms, forced to increase.
  - Pasted text of at most 1 KB is stored inline; longer pastes go to `<configDir>/paste-cache/<hash>.txt`. Images are never stored: a
    recalled `[Image #N]` has no image. The file has no size cap.
  - Dedupe on write: only an exact repeat of the previous entry, in the same project and session, with no pastes.
- **What is recorded.** Only the interactive terminal UI records: typed prompts, slash commands and `!` commands; a queued message once it
  is sent; the input cleared with Esc Esc. **SDK, `-p` and stream-json sessions record nothing**, so the CLI has no history of what MuxCode
  sends. Not recorded: empty submits, keybinding-triggered submits, pastes or `!` commands that look like secrets, anything when
  `CLAUDE_CODE_SKIP_PROMPT_HISTORY` is set.
- **Order.** Newest to oldest, only entries whose `project` matches; stops after 100. This session's entries come first, then the other
  sessions'. No dedupe on read.
- **Keys.**
  - ↑ recalls history only with the cursor on the input's first wrapped row (any column); ↓ only on the last. The input need not be empty.
    ⌃P / ⌃N do the same. Otherwise the arrows move the cursor.
  - Going ↑ saves the draft (if not blank) and puts the cursor at the end of the recalled entry. Going ↓ puts it at the start; past the
    newest the saved draft (or an empty input) comes back. ↑ past the oldest does nothing.
  - Editing a recalled entry does not end browsing: edits are remembered per entry until submit or a clear.
  - While an unedited recalled entry is shown, the slash and file menus stay closed; while a menu shows, the arrows belong to it.
  - Queued messages come first: ↑ (and Esc) pull every queued message back into the input before history is used.
  - The input border shows "History k/N" (the newest is N/N), hidden once the entry is edited. After the second ↑ a hint reads "ctrl+r to
    search history".
- **Ctrl+R** opens a search: inline "search prompts:" (case-insensitive substring over all projects, newest first; Esc / Tab accept, Enter
  submits, Ctrl+C cancels) or, in the fullscreen renderer, a "Search prompts" dialog.
- **MuxCode** (ARCHITECTURE §5.18, §6) keeps its own history in `<userData>/prompt-history.json`, never in a profile: the composer records each
  message it sends (text and attachment chips), per project, newest 100 kept, the same dedupe and order. ↑ / ↓ and ⌃P / ⌃N follow the key
  rules above, including soft-wrapped rows, the queue first, remembered edits and the "History k/N" label. Attachments come back as chips.
  There is no Ctrl+R search.

### 5.13 Claude in Chrome (`--chrome`)

CLI 2.1.273's browser integration, read statically from the binary's embedded modules [S] (the only command run was `--help`, with a fresh
HOME and CLAUDE_CONFIG_DIR). Nothing here was run against a real extension; the open questions at the end need a live check. **Re-read on
2.1.284** [S]: the cited strings (bridge URL, the not-connected text, the scopes `user:office` / `user:ccr_inference`) are all present, and
`/chrome` in stream-json still answers "isn't available in this environment." [E]. New: the managed-only setting
`allowClaudeInChromeWithManagedMcp`, which matters only when a `managed-mcp.json` exists.

- **Turning it on.** `shouldEnableClaudeInChrome(flag)`: the organisation policy `allow_claude_browser_extension` (cached, allowed on a cache
  miss) and a claude.ai OAuth login whose scopes include `user:profile`, `user:office` or `user:ccr_inference` come first; then `--chrome` /
  `--no-chrome`; then `CLAUDE_CODE_ENABLE_CFC`. A **non-interactive** process (`-p`, `--sdk-url`, or stdout not a TTY: every MuxCode chat
  process) ignores the profile's `claudeInChromeDefaultEnabled` and never shows the onboarding, auto-enable or install dialogs, so MuxCode
  must pass `--chrome` itself on every spawn; off needs no `--no-chrome`. `/chrome` answers "/chrome isn't available in this environment."
  in stream-json. An API-key, third-party-provider or `CLAUDE_CODE_OAUTH_TOKEN` login (only `user:inference`) is silently not wired.
- **What wiring adds.** A dynamic server `claude-in-chrome` (`{type:"stdio", command: <binary>, args:["--claude-in-chrome-mcp"]}`) that the
  CLI actually runs in-process, the "# Claude in Chrome browser automation" system prompt guidance (not with
  `CLAUDE_CODE_DISABLE_CFC_PROMPT`) and a `claude-in-chrome` skill. `system/init` lists `{name:"claude-in-chrome", status}` in `mcp_servers` and
  `mcp__claude-in-chrome__*` in `tools`; "connected" only means that in-process server is up, not that a browser is.
- **Side effects of every wired spawn.** A wrapper script `(CLAUDE_CONFIG_DIR ?? ~/.claude)/chrome/chrome-native-host` (mode 755,
  `exec <binary> --chrome-native-host`, rewritten only when it differs) and the native messaging manifest
  `com.anthropic.claude_code_browser_extension.json` under HOME in the NativeMessagingHosts folders of Chrome, Brave, Arc, Edge, Chromium,
  Vivaldi and Opera (created even when the browser is absent; the last writer wins). A first install with the extension present opens
  `https://clau.de/chrome/reconnect` in the first installed browser. In SDK sessions the only global-config write is
  `chromeExtension:{pairedDeviceId,pairedDeviceName}` when a browser is picked.
- **Connection.** Lazily, on the first tool call: a WebSocket to `wss://bridge.claudeusercontent.com/chrome/<accountUuid>` authenticated with
  the session's OAuth token. Pairing is **per claude.ai account**: a session only reaches extensions signed in to its own account, so two
  accounts need two extension instances (separate Chrome profiles or browsers). The local native host sockets
  (`/tmp/claude-mcp-browser-bridge-<user>/<pid>.sock`) are not used by Claude Code. With several connected browsers the saved
  `pairedDeviceId` (or `CLAUDE_CHROME_PAIRED_DEVICE_ID`) picks one; otherwise the tool call tells the model to ask the user and call
  `select_browser`. With none it waits 10 s, then tools answer (not as an error) "Browser extension is not connected. Please ensure the Claude
  browser extension is installed and running (https://claude.ai/chrome), and that you are logged into claude.ai with the same account as
  Claude Code…".
- **Tools** (`mcp__claude-in-chrome__`): `navigate` (url or "back"/"forward"), `computer` (left/right/double/triple click, type, key, scroll,
  scroll_to, left_click_drag, hover, wait, screenshot, zoom; coordinate or ref), `find`, `read_page`, `get_page_text`, `form_input`,
  `javascript_tool`, `browser_batch`, `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp`, `resize_window`, `read_console_messages`,
  `read_network_requests`, `gif_creator`, `upload_image`, `file_upload`, `shortcuts_list`, `shortcuts_execute`, `switch_browser`,
  `list_connected_browsers`, `select_browser`. Screenshots come back as normal API image blocks (resized, at most about 512 KB); the user
  frame's `tool_use_result` repeats the blocks, base64 included.
- **Permissions.** Chrome tools replace the generic MCP check. Tab listing, closing, resizing, back/forward, browser listing and switching
  are allowed without asking; non-web URLs, unresolvable tabs and `ClaudeInChromeDomain(host)` deny rules are denied; hosts with an allow
  rule run. Everything else is a `can_use_tool` with `tool_kind:"browser"`, the description "Allow Claude in Chrome to <click | navigate |
  take a screenshot…> on <host>?" and `permission_suggestions: [{type:"addRules", rules:[{toolName:"ClaudeInChromeDomain",
  ruleContent:<host>}], behavior:"allow", destination:"session"}]`. In `bypassPermissions` the asks are allowed and the extension skips its
  own checks; `dontAsk` denies.
- **Status without a model turn.** `control_request {subtype:"mcp_call", tool:"mcp__claude-in-chrome__list_connected_browsers",
  arguments:{}}` answers `{content:[{type:"text", text:<JSON [{deviceId,name,osPlatform,connectedAt,isLocal}] or the not-connected text>}]}`
  (no permission check); `select_browser {deviceId}` through `mcp_call` saves the pairing. A server that is not wired answers a control
  error "MCP server not connected: claude-in-chrome".
- **MuxCode** (ARCHITECTURE §5.8 Claude in Chrome): `Conversation.chrome` (set at creation from `settings.claudeInChrome`) adds `--chrome` to
  every chat and Claude-terminal spawn; turning it on or off restarts a running process at the idle boundary; after `system/init` a started
  process is checked once with `list_connected_browsers` (no `claude-in-chrome` in init means not wired), and the toolbar chip checks again
  on demand and picks a browser with `select_browser`; the permission card names the site ("Allow on example.com for this session");
  screenshots are stored as files and shown in the tool rows (§5.8 Tool images).
- **Open questions (live only).** Whether the extension accepts bridge calls when the native host manifest points at another binary; whether
  tab groups really are per session; what `gif_creator` export returns; whether one extension instance can serve two accounts.

### 5.14 SDK MCP servers and the agent browser (Chrome profiles MuxCode launches)

Two experiments: the pinned CLI with an in-process server over stdio (10 scenarios, temp HOME and `CLAUDE_CONFIG_DIR`, no user frames, no
sign-in needed), and the installed Google Chrome 152 with throwaway profile folders; the in-app browser's facts (last block) were measured
on Chrome 153. Tags: [E] seen, [B] read in the binary or SDK source, [I] inferred. **Re-run on 2.1.284 and 2.1.292 on 2026-10-07** [E][B]
with MuxCode's own servers: its exact `initialize` (both servers, their timeouts, manifests at 2025-11-25, the real tool lists, bundled from
the repo) under `env -i`, a scratch `CLAUDE_CONFIG_DIR` and a fake `security`, answered over `mcp_message` by MuxCode's `McpServerSession`.
Both binaries connect both servers from the manifests with no `mcp_message` at all and `mcp_status` lists 18 and 10 tools, `scope:"dynamic"`,
`source:"sdk"`; the changes and corrections are marked "2.1.292" below. **Re-run on 2.1.319 and 2.1.321 on 2026-11-10** [E][B], the same
way (§8.4's pass, the first since 2.1.292 to run it): both servers `parked`, no `mcp_message` before or during a turn, `mcp_status` 18 and
10 tools at once, `already_connected` on a second `initialize`, and manifests re-stamped 2025-06-18 `protocol_version_mismatch`, then a
live handshake asking 2025-11-25 for both; the manifest constant is still `2025-11-25`, beside `2026-07-28` [B]. The description cap is
corrected below. **Re-run on 2.1.321 and 2.1.322 on 2026-11-12** [E], the same way, identical on both: both `parked`, no `mcp_message`
before a `tools/call` (nor during a signed-out turn), `mcp_status` 18 and 10 tools at once, `already_connected` on a second `initialize`,
and `mcp_set_servers` with the same set `{added: [], removed: [], errors: {}}` with no handshake; manifests re-stamped 2025-06-18 or
2026-07-28 read `protocol_version_mismatch`, then both handshake live, frame for frame the same; a manifest whose `initializeResult` is a
string reads `malformed` and only that server handshakes. With the dummy key, one call to a tool of each server got one `can_use_tool`
and one `tools/call` each (`_meta` `claudecode/toolUseId` and `progressToken`), and the first loop request's `tools` was byte-identical on
both: the five `alwaysLoad` tools in full (2,246 characters), the other 23 by name only. Tool search is corrected below.

**SDK MCP servers (a host-side MCP server with no process, port or flag).**
- **Declaring.** Only in `initialize`: `sdkMcpServers: [name]`, `sdkMcpServerConfigs: {[name]: {timeout}}` (ms, at least 1000: the
  `tools/call` limit; without it `MCP_TOOL_TIMEOUT`, else 1e8 ms ≈ 27.8 h, and sdk servers have no idle timeout) [B], and
  `sdkMcpServerManifests: {[name]: {initializeResult, toolsListResult?}}`: with `initializeResult.protocolVersion: "2025-11-25"` the server is
  connected with its tools and no handshake at all [E] (the SDK sent none up to 0.3.280; **0.3.284's `query()` sends them itself** unless
  `CLAUDE_AGENT_SDK_DISABLE_MCP_MANIFESTS` — MuxCode builds its own either way; the CLI accepts them [B]). `--strict-mcp-config` does
  not block sdk servers [E]. The `initialize` answer does not wait for the connection, and nothing waits before the first turn (sdk tools join
  when connected, re-read between model requests) [B], so without a manifest the first turn can miss the tools [I].
- **What became of each manifest (2.1.292).** The `initialize` answer adds `sdk_mcp_manifests_parked: {[name]: outcome}` for each name in
  `sdkMcpServers` that has a manifest entry; it is absent without manifests, and on 2.1.284 [E]. MuxCode's two servers come back `parked` [E].
  The outcomes [B][E]:
  - `parked` — kept for the connect that follows the reply, which answers the client's `initialize` and first `tools/list` from it
    (without a `toolsListResult`, or with a paginated one, only the `initialize`: `tools/list` goes over `mcp_message`) [B].
  - `protocol_version_mismatch` — exactly when `initializeResult.protocolVersion !== "2025-11-25"` (the constant `Cme`; 2.1.292 defines
    `Cme="2025-11-25", jEe="2026-07-28"`) [B]. A manifest at 2025-06-18 or at 2026-07-28 gets it for both servers, and both then handshake
    live and connect with all their tools [E]. 2.1.284 ignores such a manifest with only a debug line ("…was not captured with MCP protocol
    2025-11-25 — ignoring it; the server will handshake over the control channel", both versions) [E].
  - `malformed` — `initializeResult` is not an object, or `toolsListResult` is neither absent nor an object (a `null` one counts as
    absent); every name gets it when the field itself is not an object (a `null` field counts as no manifests: no key). Only that server
    handshakes live [E]. It is decided first, so a malformed entry stays `malformed` on a second `initialize` [B].
  - `already_connected` — the CLI already has a connected client for it, e.g. a second `initialize` naming the same servers with their
    manifests [E].
  - `not_honoured` — on the CLI's own stdio transport only when the gate `tengu_sdk_mcp_manifests` (default on) is off [B]; the SDK's docs
    list more causes, all for remote-session workers.
  **`parked` is not "replayed"** [B][E]. At connect time the transport checks the manifest again — the version against the one its client
  asks (`i.protocolVersion !== t.protocolVersion` → `dropManifest("protocol_version_mismatch")`), a non-empty client capabilities object
  (`client_capabilities_declared`), then the MCP SDK's `InitializeResult` / `ListToolsResult` schemas and the version list — and a failure
  drops the manifest with only a debug line ("Host manifest toolsListResult is not a valid ListToolsResult — handshaking over the control
  channel instead"): `initialize` already said `parked`, and the server handshakes live. A browser manifest whose `tools` was not a list
  showed exactly that on 2.1.292 (and 2.1.284 falls back the same way). Every fallback costs the first turn its head start: `mcp_status`
  right after `initialize` was `[]` for both servers until the live handshakes finished (the sdk connects are settled together), where
  replayed manifests are `connected` at once [E]; 2.1.292 also lifts the first-turn wait for streaming-input sessions with tool search on,
  so a slow fallback could leave turn 1 without the tools [B][I]. MuxCode's answers take milliseconds. **MuxCode** builds each manifest
  from its `McpServerSession` (`manifest()`: the very `initialize` result its handshake gives at `MCP_MANIFEST_PROTOCOL_VERSION`, the literal
  `'2025-11-25'`, and its `tools/list`), keeps answering every `mcp_message` as if no manifest had been sent (the SDK's contract), and logs a
  warning for an outcome other than `parked` and for a live `initialize` after a manifest — the second catches the drop the first cannot
  see (ARCHITECTURE §5.8). The fake CLI emulates the outcomes, the replay of `parked` entries only, and the connect-time check
  (`FAKE_CLAUDE_MCP_CLIENT_PROTOCOL`, ARCHITECTURE §7).
- **CLI → host.** `control_request {subtype:"mcp_message", server_name, message: <JSON-RPC>}` answered by `control_response {mcp_response:
  <JSON-RPC>}`; a notification can be answered `{}` [E]. Without a manifest the handshake is `initialize` (JSON-RPC ids start at 0 per
  connection, client capabilities `{}`: no sampling, roots or elicitation), `notifications/initialized`, `tools/list` [E]. The
  `initialize` asks protocol version 2025-11-25, `clientInfo {name:"claude-code", title, description, websiteUrl, version:<CLI version>}`
  (2.1.284 and 2.1.292) [E]. **Corrected (2.1.284 and 2.1.292)** [E]: a second `initialize` naming the same sdk servers (answered success;
  with manifests each reads `already_connected`) and an `mcp_set_servers` with the identical set (answered `{added:[], removed:[],
  errors:{}}`) send **no** new handshake; this section used to say both re-handshake every sdk server. A changed set was not re-tested.
- **Version negotiation is legacy-only for sdk servers** [B][E] (2.1.292, as on 2.1.284). The client asks one version and accepts a server
  answering any of `2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07` (`K1e`); anything else fails the connect ("Server's protocol
  version is not supported: …"). A server answering 2025-06-18 connects with all its tools; one answering 2026-07-28 ends `failed` with
  none [E]. 2.1.292's negotiation for the 2026-07-28 revision is wired to stdio only: `case "sdk-control": return {mode:"legacy"}`, the
  `auto` set is `http, claudeai-proxy, ccr-proxy, stdio`, and `MCP_PROTOCOL_NEGOTIATION=auto` leaves an sdk server on legacy too (probed: the
  `initialize` still asked 2025-11-25 and no `server/discover` went out) [B][E]. 2026-07-28 is a different protocol — a `server/discover`
  probe, a required per-request `_meta` envelope (`io.modelcontextprotocol/protocolVersion`, `…/clientCapabilities`), `resultType` /
  `input_required` results in place of server-to-client requests, `subscriptions/listen`, cache hints (`ttlMs`, `cacheScope`) [B] — which
  MuxCode's `McpServerSession` does not speak: `MCP_PROTOCOL_VERSIONS` deliberately leaves it out, and `server/discover` is an unknown
  method (-32601), which a 2026-era client reads as a legacy server.
- **Profile MCP servers over stdio (not sdk) on 2.1.292** [E][D]: a MuxCode session loads the profile's own servers (it passes no
  `--strict-mcp-config`), and 2.1.292 negotiates 2026-07-28 with them by default: it sends `server/discover` with the `_meta` envelope first.
  An answer of -32601 falls back to a legacy `initialize` within a millisecond; a server that stays silent costs about 3 s (the probe
  timeout), after which a 7-day verdict keyed by the server's command, args and env is written to `<config dir>/state/mcp-discover-verdicts.json`
  — a new CLI-written file in every account's config dir, `~/.claude/state` for the default account — and the next spawn skips the probe.
  `MCP_PROTOCOL_NEGOTIATION=legacy` opts out; `buildChildEnv` passes a login shell's value through (it is not a `CLAUDE*` name). Stdio
  clients now declare `elicitation: {form:{}, url:{}}` (2.1.287 added URL prompts, e.g. to sign in); such an `elicitation` control request
  reaches MuxCode, which answers every subtype but `mcp_message` and `can_use_tool` with an error, which the CLI turns into `cancel` [B].
- **Failures.** An unanswered MCP request: at 60 s `notifications/cancelled` (-32001) and the server is `failed`; an unanswered notification:
  `control_cancel_request` at 70 s, then `failed`; a control error to `initialize`: `failed` at once, no retry; a JSON-RPC error to
  `tools/list`: 3 retries, then `connected` with no tools [E]. `mcp_status` shows no `pending` and no failure reason (`{name, status:"failed",
  scope}`) [E]. So MuxCode answers every MCP request itself and never lets one hang.
- **Changing the set.** `mcp_set_servers {servers:{[name]:{type:"sdk", name}}}` replaces the whole set (a server left out is removed) [E].
  `mcp_call` ("does not support SDK MCP servers"), `mcp_reconnect` and `mcp_toggle enabled:true` are refused for sdk servers [E].
  `initialize` fields are not restored on resume, so every spawn declares the servers again [I].
- **Tools and permissions.** Names are `mcp__<server>__<tool>` (characters outside `[A-Za-z0-9_-]` become `_`). MCP tools pass through to
  permission rules and the mode: otherwise a `can_use_tool` with that `tool_name` and the suggestion `{type:"addRules",
  rules:[{toolName}], behavior:"allow", destination:"localSettings"}` ("Always allow" writes a lasting allow rule, after which the tool never
  asks again in that project) [B]. `_meta["anthropic/requiresUserInteraction"]` forces a prompt; server names that normalize to
  `Claude_Browser` or `Claude_Preview`, or start `ccd_session`, are special-cased [B]. **2.1.292** keeps both lists; `tools/call`,
  `can_use_tool` (`mcp_server {name, source:"sdk"}` and the `addRules`/`localSettings` suggestion) and `tool_use_result` have the same shapes
  as on 2.1.284 [E]. A tool name over 128 characters is now left out with an MCP error (2.1.292 [D]); MuxCode's longest is 37.
- **Tool search defers sdk tools** [E][B] (2.1.284 and 2.1.292, not new): a first-party session with no `ENABLE_TOOL_SEARCH` runs tool search
  in mode `tst` (debug: "[ToolSearch:optimistic] mode=tst, ENABLE_TOOL_SEARCH=undefined, result=true"; off for a non-first-party
  `ANTHROPIC_BASE_URL`, where `ENABLE_TOOL_SEARCH=true` gives the same mode), so an MCP tool goes to the API as a name in a system-reminder
  behind `ToolSearch` and `DeferredToolPlaceholder`, not as a tool definition, and the model searches before its first call of it (2.1.292:
  `if(e.alwaysLoad===!0)return!1;…` then `if(e.isMcp===!0)return!0`) [B]; until 2026-10-08 that was all 28 of MuxCode's tools.
  **Corrected (2026-11-12, 2.1.321 and 2.1.322)** [E][B]: against a loopback mock with no `ENABLE_TOOL_SEARCH`, both binaries sent the
  same first loop request as with `ENABLE_TOOL_SEARCH=true` (`ToolSearch` and `DeferredToolPlaceholder` present, 23 MuxCode tools
  deferred), so the "off for a non-first-party `ANTHROPIC_BASE_URL`" above was not seen there; the mode function ends `return "tst"` in
  both builds [B]. A mock lab therefore sees the deferral a first-party session sees. A tool
  listed with `_meta: {"anthropic/alwaysLoad": true}` in the manifest's `tools/list` is sent in full and called normally (probed on both);
  the SDK's own `createSdkMcpServer({alwaysLoad})` works the same way, by stamping that `_meta` on each tool. `sdkMcpServerConfigs` reads
  only `timeout` on 2.1.284, and `timeout` plus the @internal `disableAutoBackground` on 2.1.292 — never `alwaysLoad`, so a host cannot set
  it per server through `initialize` or `mcp_set_servers`. `_meta["anthropic/searchHint"]` and `["anthropic/maxResultSizeChars"]` are read
  from MCP tools too [B]. Unless `CLAUDE_CODE_SIMPLE` is set (below), the hint (whitespace collapsed) serves only ToolSearch's keyword
  search (`Vrr`), which scores each query word against an MCP tool's server and tool names as substrings — 12 for one of their parts
  (split on `[\s_.]+`) and 12 for a whole name, 6 and 4 for a word inside one, so `browser` already finds every `mcp__muxcode-browser__*`
  tool (`YP`) — and as a whole word (`\bword\b`): 4 in its hint, 2 in its description; a `+word` the query requires may be met by the
  hint [B]. The 2.1.285 rule (a tool's own `alwaysLoad: false` stays deferred under a server-wide `alwaysLoad`) and the 2.1.287
  one (`alwaysLoad: false` on a server defers all its tools) do not touch MuxCode, which sets neither and never sends `alwaysLoad: false`.
  **MuxCode's tools** (2026-10-08): `McpTool.alwaysLoad` and `searchHint` (`mcpServer.ts`) go out as `_meta` through `listedTool`, in
  `tools/list` and the manifest alike. The browser's `navigate` and `snapshot` and computer control's `list_apps`, `request_access` and
  `screenshot` load up front — the entry points the instructions name first —, and the other 23 carry a `searchHint` (ARCHITECTURE
  §5.19, §5.21). **Probed on 2.1.292** [E] (2026-10-08, lab: MuxCode's two `McpServerSession`s with the real tool lists and their
  `manifest()`, `env -i`, a scratch HOME and `CLAUDE_CONFIG_DIR`, a fake `security` that exits 44, a dummy key, a 127.0.0.1 mock Messages
  API and `ENABLE_TOOL_SEARCH=true`): both manifests `parked` and replayed (no `mcp_message` before the first `tools/call`; `mcp_status`
  18 and 10 tools). The first request's `tools` held the 13 built-in entries and those five as `{name, description, input_schema}`
  exactly as listed (no `defer_loading`, nothing added to the schema): 2,240 characters, about 560 tokens, 1,852 of them description and
  schema, where all 28 tools' come to 11,942. The deferred-tools system-reminder named the other 23 `mcp__muxcode-*` tools (all 28
  without the `_meta`). A `ToolSearch {query: "dropdown attach pause"}` — words only three hints hold — returned `tool_reference`s to
  `select_option`, `upload_file` and `wait` (debug: `keyword search for "dropdown attach pause", found 3 matches`), which then joined
  `tools` with `defer_loading: true`; without the hints the same query answered "No matching deferred tools found". No request body held
  a hint or the words `_meta`, `alwaysLoad` or `searchHint`: without `CLAUDE_CODE_SIMPLE` the hint never leaves the CLI. The CLI ran a
  call the mock made of a still-deferred tool all the same, so only the API keeps a model from calling a tool it was never shown. A
  manifest whose tool has `_meta: "not-an-object"` still read `parked`, then was dropped at connect time ("Host manifest toolsListResult
  is not a valid ListToolsResult — handshaking over the control channel instead") and the server handshook live: the `_meta` must stay
  an object.
  **Under `CLAUDE_CODE_SIMPLE`** (`--bare` sets it, and so does an `env` entry in the account's own settings.json, which `buildChildEnv`
  cannot drop; such an account signs in only with an API key or `apiKeyHelper`, §1.5) 2.1.292 has no `ToolSearch`, defers nothing, and
  sends a tool's searchHint as its whole description (`rro`: `if(!rMe())return e.prompt(n);if(e.searchHint)return e.searchHint`, where
  `rMe()` reads `CLAUDE_CODE_SIMPLE`) [B]. Probed [E] (2026-10-08, the same lab with `--bare`, and again with `{"env":
  {"CLAUDE_CODE_SIMPLE":"1"}}` in the scratch settings.json): the first request held 31 tools, `Bash`, `Edit` and `Read` and all 28
  `mcp__muxcode-*`; the five `alwaysLoad` tools kept their own descriptions and every hinted one went with its hint alone (`upload_file`:
  "attach a file to a web form"). MuxCode never passes `--bare`, and every hint is written to read as a correct one-line description of
  its tool (ARCHITECTURE §5.19).
  **A resume keeps the recorded tool set** [B][E] (2.1.292): on `--resume`, and on `--resume --fork-session`, the CLI rebuilds the
  conversation's declared tool set from the transcript's `prompt_snapshot` `tools` record (§3.4) — the tools its recorded request sent
  inline — and defers every tool outside it, whatever its `alwaysLoad` (`dsr`, under the gate `tengu_foamy_spring`, default on, telemetry
  `tengu_declared_tool_set_from_record`; then `Yee`, which with a declared set ends `return!t.has(e.name)` and never reaches
  `if(e.alwaysLoad===!0)return!1`). So `alwaysLoad` takes effect only for a tool the conversation's recorded request already sent
  inline. Probed (2026-10-08, the same lab): a fresh session with only `muxcode-browser` sent `ToolSearch`, `navigate` and `snapshot`, and
  its `prompt_snapshot` recorded exactly those two MCP tools. Resumed with both servers (both manifests `parked`, `mcp_status` 28 tools),
  the request still held only `navigate` and `snapshot`; all 10 `mcp__muxcode-computer__*` tools came in a new deferred-tools
  system-reminder ("calling them directly will fail with InputValidationError"), and debug read "Dynamic tool loading: 0/45 deferred tools
  included". A further resume gave the same, and so did a resume with `--fork-session`, whose copy carries the record under its uuid. A
  session recorded with the pre-change tools (no `_meta`) and resumed with the flags sent no MCP tool inline (0/47); one recorded with the
  flags kept the five inline on resume, and the three a `ToolSearch` had loaded came back with `defer_loading: true` (3/42). With no
  `tools` record `dsr` returns nothing and `alwaysLoad` holds [B]; transcripts written by older CLIs, and whether a compaction resets the
  record, were not probed. MuxCode switches Computer control or an agent-browser profile on mid-conversation by bringing the process
  back with `--resume` (ARCHITECTURE §5.8), so there their tools stay behind `ToolSearch` for the rest of the conversation, a
  `continueOn` fork included; the host has no way to change the record.
- **Moving a call to the background** [B] (2.1.286+): a stream-json session may move a running MCP call into a background task when a
  priority `now` message or a send-now arrives. An sdk server registered with the @internal `disableAutoBackground: true` is never moved
  ("meant for a server whose calls wait on a person"; a `now` message then interrupts the turn, ending the call). Non-interactive
  sessions have no 120 s auto-background timer unless `CLAUDE_AUTO_BACKGROUND_TASKS` is set, which `buildChildEnv` drops; whether a
  MuxCode send can trigger the move is §5.4's.
- **Parallel calls.** An MCP tool is concurrency-safe exactly when its `annotations.readOnlyHint` is true
  (`isConcurrencySafe(){return annotations?.readOnlyHint??false}`) [B]. The streaming executor starts a safe tool while everything running is
  safe, so the `can_use_tool` requests of a run of safe calls all go out before any `tools/call`, and a card still waiting counts as running
  (a later safe call is asked and runs first) [E]. A tool that changes what later calls act on must not carry the hint.
- **`tools/call` meta.** Every MCP `tools/call` carries `params._meta: {"claudecode/toolUseId": <tool_use id>, progressToken}` [E], which
  ties a call to the `can_use_tool` that allowed it.
- **Results.** Text stays text; a png/jpeg/gif/webp `image` content becomes an API image block (resized, at most 512 KB), other image types
  a saved file and "[Image from <server>]"; `isError`, a JSON-RPC error or a control error make an error tool result; the `user` frame repeats
  the blocks in `tool_use_result` [B]. Output beyond `MAX_MCP_OUTPUT_TOKENS` (25 000; an image counts 1 600) is cut to 100k characters with
  "[OUTPUT TRUNCATED - exceeded 25000 token limit]" [B]. 2.1.287's omission of a `structuredContent` over 1,048,576 characters spares sdk
  servers (`…||r.mcpInfo?.serverType==="sdk") return n`) [B]; MuxCode's tools return no `structuredContent` anyway. Sdk servers still get
  client capabilities `{}` (`Object.freeze({})`; a non-empty object would drop the manifest), so 2.1.287's elicitation and
  `bareElicitationCapability` changes never reach them [B][E].
- **Instructions and tool descriptions are cut at 2,048 characters** (CLI 2.1.280 to 2.1.292; **4,096 from 2.1.312 on**, corrected at
  this bullet's end; read in the binary 2026-09-29, the final review's re-check of computer control). `function yz(){return a.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH??kVe}` with `kVe=2048`, and
  `function Qo(e,n,r){let s=yz();if(e.length<=s)return e;…return re(e,s)+"… [truncated]"}` [B]. A server's `instructions` go
  through it on every connect path, the sdk-control one that replays a manifest's `initializeResult` included
  (`ue=ne.getInstructions(),ve=Zo(ue,T)`, `Zo(e,n){…return Qo(e,"Server instructions",n)}`), and so does each tool's `description` —
  the text the model reads as the tool's prompt (`Ae=Qo(Le,\`Tool "${G.name}" description\`,e)`, `async prompt(){return Ae}`) [B].
  `buildChildEnv` never passes a `CLAUDE*` variable, so MuxCode's servers get the default: `COMPUTER_INSTRUCTIONS` had grown to 2,639
  and the model read it only up to "…drop anything onto one", never the rules on untrusted content, passwords, asking first and Stop
  that followed [I: the cut's arithmetic; no model call made]. Now `MCP_TEXT_MAX` (`mcpServer.ts`) is 2048, every instruction and tool
  description of both servers is held to it by `messages.test.ts`, and the computer server's safety rules come first (ARCHITECTURE
  §5.21). A cut would show in the CLI's MCP debug log as "Server instructions truncated from N to 2048 chars" [B].
  **Seen on 2.1.280 and 2.1.284** [E] (2026-09-29, lab): an sdk server declared with a manifest (`protocolVersion` 2025-11-25) connected
  with no handshake (the CLI sent the host no control request), `mcp_status` and `system/init` report `source:"sdk"`, its tool is
  `mcp__lab__peek` with `readOnly`, `mcp_call` is refused ("mcp_call does not support SDK MCP servers…"), and a 3,022-character
  `instructions` and a 2,520-character tool description were cut: the debug log read "Server instructions truncated from 3022 to 2048
  chars" and "Tool \"peek\" description truncated from 2520 to 2048 chars" on both. 2.1.284's constant is `OEo=2048`; the
  `claudecode/toolUseId` meta, `MAX_MCP_OUTPUT_TOKENS` and the "OUTPUT TRUNCATED" text are unchanged. **2.1.292** keeps the cap
  (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH ?? m4o`, `m4o=2048`) [B]; MuxCode's instructions are 731 (browser) and 1,958 (computer) characters
  and no truncation line appeared in any 2026-10-07 probe log [E].
  **Corrected: 4,096 from 2.1.312 on** [B] (read 2026-11-10 in the 2.1.319 and 2.1.321 binaries, and in 2.1.312's to place the change; no
  text that long was run). The cap is `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH ?? (loaded ? 16384 : 4096)` on all three: a server's
  instructions and a tool's description are cut at **4,096** characters, and a deferred tool's description at **16,384** once the model
  loads it through tool search (`maxLoadedDescriptionLength`); an `http` or `sse` server whose URL passes the CLI's host check (`Zj`) is
  never cut. The debug line is unchanged ("… truncated from N to M chars"). So 2,048 was the cap of the pins up to 2.1.292, and it was
  4,096 by the next pin, 2.1.312. MuxCode's own limit, `MCP_TEXT_MAX` = 2,048, is now stricter than the CLI's, which is safe: nothing it
  sends is cut, and it stays as it is.

**Launching Chrome for agents (Chrome 152, playwright-core 1.63).**
- **Finding it.** Bundle id `com.google.Chrome` in /Applications, ~/Applications, then Spotlight; the executable is
  `<app>/Contents/MacOS/<CFBundleExecutable>`; Chrome updates in place, so the version is read again at every launch [E].
- **Chrome 136+** refuses remote debugging on the default user data folder ("DevTools remote debugging requires a non-default data
  directory") [B]. A custom `--user-data-dir` with `--remote-debugging-pipe` works, writes no `DevToolsActivePort` and opens no TCP port [E].
  `--remote-debugging-port` also works but answers any local process without authentication (even `Extensions.loadUnpacked`) [E].
- **Playwright's defaults** include `--disable-extensions` (installed extensions don't load), `--use-mock-keychain`, `--no-sandbox` (a warning
  bar), `--disable-popup-blocking`, `--disable-sync`, `--disable-component-update` and more; 1.63 no longer passes `--enable-automation` [E].
  `launchPersistentContext(dir, {executablePath, ignoreDefaultArgs: true, args: [--user-data-dir=<dir>, --remote-debugging-pipe, …],
  viewport: null})` lets the host own every flag (passing `--user-data-dir` without `ignoreDefaultArgs: true` throws) [E]. Without
  `viewport: null` pages get 1280×720; downloads go to a Playwright temp folder deleted on close until
  `Browser.setDownloadBehavior {behavior:'default'}` [E].
- **Sign-ins and the keychain.** A profile opened once with `--use-mock-keychain` and once without loses its cookies (Chrome deletes the rows
  it can't decrypt), either way round; headless vs headful doesn't matter; closing the pipe flushes cookies [E]. Cookies set in a launch
  without debugging are there over the pipe [E]. So a profile is always launched with the same keychain mode (the real one).
- **Detection.** Every debugging mode (pipe, port, headless) sets `navigator.webdriver = true`; the pipe alone shows no infobar [E]. A site
  that refuses automated browsers can be signed in to in a launch without the pipe.
- **Frames and blank pages.** `ariaSnapshot({mode:'ai'})` includes cross-origin iframes (refs like `f1e4`) and `aria-ref` clicks act inside
  them; on an `about:blank` tab a script can add an iframe of any framable site, which loads with that site's `SameSite=None` cookies, and
  `fetch(…, {credentials:'include'})` sends them too [E]. A blank page therefore needs the same care as a site.
- **Dialogs.** Without a `dialog` listener on the page or context, Playwright answers every dialog itself (beforeunload accepted, others
  dismissed), also in tabs the user opens [B][E]. A load-time `alert` blocks `goto`'s `domcontentloaded` and every later action on the page
  until answered; the page's title can't be read meanwhile; a DevTools session attached after the dialog opened can't answer it ("No dialog is
  showing") [E]. Chrome closes a dialog itself when the tab navigates, with no Playwright event [E].
- **New tabs.** Chrome's `Page.windowOpen` (on a DevTools session with `Page.enable`) arrives before the click, key press, submit or select
  that opened a tab returns (target=_blank, noopener, window.open, forms); Playwright's `popup` event waits for the new tab's first response
  [E].
- **evaluate.** `page.evaluate(string)` evaluates the text and never calls a function it evaluates to (`() => document.title` gives
  `undefined`) [B][E].
- **One profile, one Chrome.** While Chrome runs, the folder holds `SingletonLock` → `<hostname>-<pid>` (plus `SingletonSocket`,
  `SingletonCookie`); a clean exit removes them, a SIGKILL leaves them and a relaunch over the stale lock works [E]. A second headful launch
  of the same folder forwards its URL to the running Chrome ("Opening in existing browser session."), exits 0 in about 0.4 s, and the first
  instance's CDP sees the new tab; with `--remote-debugging-pipe` it gets no CDP; a second headless launch exits 21 [E].
- **Lifetime.** Chrome exits about 90 ms after the pipe closes and 250 ms after the controlling process is killed: a pipe-launched browser
  cannot outlive the host [E].
- **Caches.** For a folder under `~/Library/Application Support`, Chrome keeps page caches under the same path in `~/Library/Caches` [E].
- **Deleting a folder Chrome has open.** `rm -rf` of a running Chrome's `--user-data-dir` succeeds, and Chrome recreates the folder as it
  writes (Local State, Preferences, caches, IndexedDB of pages it loads, more on exit) [E]. Stop Chrome first.
- **Sign-in window lifetime.** On macOS Chrome keeps running after its last window closes (the app stays in the Dock) and keeps the profile's
  `SingletonLock`; SIGTERM makes it save and quit [I, standard Chrome-on-Mac behaviour; not run headful].
- **Extensions.** Web Store installs work over the pipe; `--load-extension` is ignored; a fresh profile installs Google Docs Offline by
  itself [E].
- **HOME.** With a temporary HOME (the E2E world) Chrome can't reach the login Keychain: each launch takes about 9 s, sign-ins are not kept
  across launches, and macOS can ask where to store the "Chrome Safe Storage" key ("A keychain cannot be found to store “Chrome”"; answer
  Cancel — "Reset To Defaults" rewrites the user's keychain list). `--use-mock-keychain` avoids it, so every run whose home is not the real
  account's passes it (tests, E2E worlds) and real profiles never do (ARCHITECTURE §5.19). With the real HOME launches take about 0.3 s, Chrome reuses its existing keychain item without
  prompting, and cookies persist [E].
- **MuxCode** (ARCHITECTURE §5.19): profiles in `<userData>/browser-profiles/<id>` (0700); flags `--user-data-dir`, `--remote-debugging-pipe`,
  `--no-first-run`, `--no-default-browser-check` (`--headless=new` without a window, plus `--force-device-scale-factor=2` on a Retina Mac:
  the in-app browser block below, and `--user-agent` = the windowed Chrome's: **HeadlessChrome and CloudFront** below), never `--use-mock-keychain`, `--password-store`,
  `--disable-extensions`, `--no-sandbox` or `--enable-automation`; the `SingletonLock` check before a launch; "Sign in…" opens the profile
  without the pipe and "Done signing in" quits it. Each session declares `muxcode-browser` with a manifest and a 120 s tool timeout in every
  `initialize`, answers its `mcp_message`s in main, answers every browser `can_use_tool` itself (never the CLI's "Always allow"), asks once
  per top-level site, checks the site again when the call runs (by `claudecode/toolUseId`), refuses page tools on non-web pages, asks for
  every upload (files inside the project only), and marks only non-mutating tools read-only.
- **HeadlessChrome and CloudFront** (measured 2026-10-02, Chrome 154.0.8037.92, throwaway headless profiles with MuxCode's flags, no
  sign-in) [E]. A headless Chrome's User-Agent is `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)
  HeadlessChrome/154.0.0.0 Safari/537.36` in the request, in `navigator.userAgent` and in workers; its `sec-ch-ua` names "Chromium",
  "Google Chrome" and a GREASE brand, never HeadlessChrome; `navigator.webdriver` is true. figma.com/design/… and /board/… answered
  CloudFront's own "403 ERROR · The request could not be satisfied · Request blocked" (server CloudFront) to 4 launches of 4, and Figma's
  app page to 4 of 4 launched with `--user-agent` set to the same string with `Chrome/` for `HeadlessChrome/` (/proto, /login and
  /files answered alike either way; curl with either string got Figma's page, so the rule weighs more than the header). The flag reaches
  the header, the page and workers; with it, `getHighEntropyValues(['fullVersionList'])` returns no `fullVersionList`. MuxCode passes it
  to headless launches (ARCHITECTURE §5.19, §9.67).
- **Open questions (live only).** Whether Google and other sign-ins accept a profile signed in without the pipe and then used over it; whether
  links clicked in other apps go to MuxCode's Chrome when the user's Chrome isn't running; whether a hostname change fools the lock check.

**The in-app browser: screencast, emulation and input over CDP (ARCHITECTURE §5.19a).** Google Chrome 153.0.8010.53, `--headless=new`,
playwright-core 1.63.0, throwaway profile folders with `--use-mock-keychain`, pages from a local HTTP server, an Apple M4 Max at display
scale 2 (what an override does when its session goes was measured again on Chrome 154.0.8037.58 on 2026-09-29, and the two differ:
**Overrides and their sessions** below). First measured in scratch spikes outside the repo and while building it; the facts the design
rests on (the scale flag, layout by emulation with scale 0, what an override does when its session goes, Playwright's screenshots,
drag-select, `<select>`, editing commands, IME,
the clipboard events and the focused frame, keys right after a click into a cross-site frame, a dialog holding up detach, the wheel,
latency and fps; later a screenshot in flight or overlapping the agent's, the heal race, certificate errors and crashes) are pinned again
by `apps/desktop/tests/integration/browser/interactive.test.ts`
(headless, a stubbed display scale of 2). Headful runs only as `tests/live/browserHeadful.test.ts` with the owner present (it puts a visible
Chrome on their screen, and a dialog brings it to the front), switched on by `MUXCODE_LIVE_HEADFUL=1` beside `MUXCODE_LIVE=1`, so
`npm run test:live` alone skips it; its first run is the **A visible window** block below.
- **Scale: the screencast ignores an emulated device scale factor.** With `Emulation.setDeviceMetricsOverride {width: 1000, height: 700,
  deviceScaleFactor: 2}` the page reports `devicePixelRatio` 2 and `Page.captureScreenshot` returns 2000×1400, but every screencast frame
  is 1000×700 — with or without `maxWidth` / `maxHeight`, and with `scale: 2`. Frames come at the compositor's real scale. With
  `--force-device-scale-factor=2` the same page streams 2000×1400 at a 1000×700 override (2560×1626 at the 1280-wide window without one),
  and pages see `devicePixelRatio` 2 with no emulation at all [E]. So MuxCode passes the flag (headless; a visible window renders at its
  display's scale) and never emulates a scale; the flag is read once per launch [I].
- **Screenshots.** Playwright's `page.screenshot` resets an emulated scale (DPR 2 → 1 after a plain screenshot), but leaves an override of
  width / height with `deviceScaleFactor: 0` untouched: viewport screenshots at `scale` css and device, full-page and element screenshots
  were all checked (4 of 4 each), and so was one in flight while another session sets a new size (3 of 3, and 10 of 10) [E]. With the flag, a
  screenshot without `scale: 'css'` of a 1000×700 viewport is 2000×1400; with it 1000×700 (a full page 985×2500, an element 300×100)
  [E] — so agent screenshots always pass `scale: 'css'`.
- **A screenshot in flight puts its size back** (a throwaway probe, then `interactive.test.ts`). A `Page.captureScreenshot` sent by a
  session that has a size set (828×694), with that session's set to 800×527 sent while it is in flight: the page is at 800 midway and back
  at 828×694 once the screenshot answers — 3 of 3, and in the app's own path (a second watch's prime, the dock's size a few ms later) 3 of
  3 [E]. The set sent after the screenshot answered sticks (10 of 10), and so does a set followed by a screenshot (the session runs them in
  order) [E]. A screenshot sent while the session has no size set restores nothing [E].
- **…and overlapping Playwright's is worse.** The session's screenshot overlapping one of Playwright's (the agent's, `scale: 'css'`, a
  clip) leaves the page at the size both started with even when the new size was sent only after the session's screenshot answered (P3:
  10 of 10; P2, Playwright's first: 9 of 10), and once in 4 at **half** the size (414×347 for 828×694: the CSS-pixel scale's temporary
  emulation restored wrongly) with no size change at all; a cast frame during it can carry that half size (500×350 for 1000×700) [E].
  After such a revert no cast frame followed for 1.5 s (2 of 2 failing runs), so the frames alone cannot always tell; re-sending the
  same set re-applies it (6 of 6), as does a clear then a set [E]. Even with no overlap, a cast frame painted while Playwright's
  `scale: 'css'` screenshot runs (the page relaid out to 800×533 during it) can show the page at half its size, 400×267 (2 of 4 runs of
  `interactive.test.ts` before such frames were dropped) [E]. Hence: a size change waits for the session's own screenshot, the two never overlap, and cast frames
  that show another size make the driver set it again (ARCHITECTURE §5.19a **Layout size**).
- **The heal racing a size** (`interactive.test.ts`, the heal's `[innerWidth, innerHeight]` probe held 200 ms): with a size reported
  while the probe waits, the old driver sent that size and then the heal's set-to-own-size and clear — `1000x700, 1280x813, clear` on the
  wire — and the page stayed at Chrome's own 1280×813 while MuxCode believed 1000×700 applied [E]. One size channel per driver fixes it.
- **Overrides and their sessions** (measured again on 2026-09-29 with Chrome 154.0.8037.58: a scratch script on a throwaway profile
  with the app's launch flags, then `interactive.test.ts`). **Chrome 153 and Chrome 154 differ on a detach.** On Chrome 153 a CDP session
  that set an override and detached without clearing it left the tab at that size [E]. On Chrome 154 the detach drops it: 1000×700, then
  Chrome's own 1280×813 once the session is gone [E]. It drops the page's size too, whoever set that: with session A at 1000 and B at 900
  after it (900 in force), B's detach and, in another run, A's detach each put the tab back at 1280×813 [E]. On 154, a detach changes
  nothing when its session has no size set any more: one that set a size and cleared it, one that never set any (with or without
  `Page.enable` or `Target.getTargetInfo`, five in a row), one that only took screenshots (plain, a clip at `scale` 0.5,
  `captureBeyondViewport`), and one that only turned focus emulation on all left a 1000×700 of another session in place [E]. The
  rest held on both. `Emulation.clearDeviceMetricsOverride` from a session that never set one does nothing; setting the page's current
  size from the new session and then clearing resets it; with two live sessions the last set wins and either one's clear resets the page
  [E]. Playwright's own page session sets no override with `viewport: null` (only `setViewportSize` makes it send one) [B]. The
  installed Chrome updated from 153 to 154 at 02:36 that day, and the spec, which pinned the 153 fact, failed ("expected 1280 to be
  1000", C3). Hence the rules below hold on either version, and the spec asserts what the app does, not which way Chrome went (it logs
  that):
  - clear before every detach. Chrome 153 needs it, and after the clear a 154 detach changes nothing.
  - heal on attach by set-then-clear. A leftover can come from a session still attached (either version) or from one that detached (153).
  - set a size again when the cast frames show another. On 154 another session's detach can drop the viewed tab's size
    (ARCHITECTURE §5.19a **Layout size**).
  MuxCode's other sessions on a tab set no size, so they can come and go while it is sized. They are: the target-id lookup, Show
  window's, a crashed tab's reload, the `Page.windowOpen` counter, and Playwright's own session, detached and attached again on a revive.
- **Cast frames around a drop** (Chrome 154.0.8037.58, 2026-09-29; raw CDP, one tab casting at a 1000×700 override, a still page).
  Another session set 900×600 and detached. A cast frame at Chrome's own 1280×813 came within 250 ms in 12 of 12 trials. The casting
  session then set 1000×700 again. `innerWidth` read 1000, but **no cast frame** of the page came within 1.5 s: 12 of 12 trials run back
  to back, and 2 of 4 when mixed with other trials [E]. The cast was not dead: a paint of the page then brought a frame at 1000×700 (4 of
  4), and so did a stop and start [E]. Three other ways of laying the page out again each brought a cast frame (4 of 4 each): the
  casting session's own clear and then set; its set over another live session's size; and its set after another session's clear [E].
  In one run of the spec with no paint after the drop, the page stayed at 1280×813 for the 3 s the spec waited, and the driver never set
  its size again. Both browser integration files ran at once in that run, and which frames came was not logged [I]. Hence a frame is
  primed after the driver sets its size again from the frames (ARCHITECTURE §5.19a **Layout size**), and the spec paints once after the
  drop it makes.
- **Screencast mechanics.** A still page's first frame arrived 44 ms after `Page.startScreencast`; an idle page sends 0 frames a second (a
  screencast emits only when the compositor paints, so a still page needs a screenshot to show anything) [E]. The frame metadata's
  `deviceWidth` / `deviceHeight` are CSS px: 1800×1100 for a 3600×2200 frame [E]. Right after a resize, one frame of the OLD layout can
  arrive labelled with the new size (2000×1270 labelled 1000×700) [E]; and after a re-watch (the old sessions' clear, new sessions
  attached, the surface's size set and answered, then the cast started) the first cast frame, 44 ms after the start, showed the page at
  Chrome's own 1280×813, labelled 1280×813, with 828×694 set; the next frame, after the size was set again 150 ms later, was at 828×694
  (journey 20 step 12c, 2 of 18 runs, 2026-09-25, Chrome 153) [E]. Calling `startScreencast` again with a new box does not reliably
  replace a frame already encoded at the old box; stop then start does [E]. Chrome sends the next frame only after `Page.screencastFrameAck`
  (the protocol's flow control) [I]. `captureScreenshot` takes 45–55 ms [E].
- **A cast restarted just before a commit can go silent for good** (measured 2026-09-25, Chrome 153.0.8010.53 headless: raw CDP in a
  scratch script, then `interactive.test.ts`). A tab that is not its window's front tab — every tab after the first, since all are made
  with `Target.createTarget {background: true}` (§5.19) — whose screencast was stopped and started again, and whose main frame then
  commits a cross-document navigation before that start's first frame, sends **no screencast frame after the commit**, however the page
  paints, until the next `Page.startScreencast`; the next start brings frames at once (every stalled trial), and a fresh screencast from
  another session on the same tab gets frames meanwhile (the app's own probe, journey 20) [E]. Raw CDP, 5 other tabs, a
  `captureScreenshot`, a size set and a stop + start, then `Page.navigate` 1–6 ms after the start answered (`frameNavigated` 4.5–17 ms
  after it; 4.5–11 ms in the trials that stalled): stalled 10 of 12, 3 of 12 and 9 of 24 in three runs; with the other 5 tabs on another
  site (another renderer process) 10 of 12, so sharing a renderer is not it; 1 other tab 8 of 12; **no other tab 0 of 12, and the watched
  tab made first (the front tab) 0 of 12 and 0 of 24**; no screenshot 1 of 12 and 6 of 24; no restart (the cast running through the
  screenshot, the size and the navigation) 0 of 12; the navigation 10–400 ms after the start 0 of 12 [E]. The main frame's
  `Page.frameNavigated` marks it: of 120 trials without a fix, no frame followed it in any of the 18 that stalled, and at least one did
  in all 102 others (2–10 ms after it in the 9 logged in full) [E]. There is no lifecycle `commit` event (with
  `Page.setLifecycleEventsEnabled` the new document's first one is `init`, 0.1–0.3 ms before `frameNavigated`), and a second
  `screencastVisibilityChanged {visible: true}` about 1 ms after `frameNavigated` comes either way, so neither tells [E]. Restarting the
  cast on that `frameNavigated`: 0 of 12 and 0 of 24 stalled (9 of 24 without, same run); on lifecycle `init`: 0 of 12 [E]. In the app
  (journey 20 step 14, before the fix): the Browser tab mounted again after the dock, its watch primed a screenshot, the tab's size
  restarted the cast, the owner's address went out 1 ms after `startScreencast` answered and committed 5 ms later; the first press showed
  only through the 200 ms prime, and the next eight got no changed frame in 3 s each [E]. The in-app test (5 same-site tabs, the dock's
  size then the Browser tab's, the owner's address 0–5 ms after the restart, 18 trials) had 4 to 9 silent trials in each of 6 runs
  without the fix, none in 10 runs with it [E]. Hence the restart at the commit and the cast watchdog (ARCHITECTURE §5.19a **Frames**).
- **Background tabs in headless are visible.** Tabs made with `Target.createTarget {background: true}` — the first and second tab of a
  window, and a `newWindow` one — all report `document.visibilityState` 'visible' and `hasFocus()` true, get
  `Page.screencastVisibilityChanged {visible: true}` and stream about 60 fps on an animated page [E]. A visible window's background tab
  does not (**A visible window** below); its minimised window's front tab is unmeasured, and MuxCode falls back to screenshots when a cast
  goes quiet there [I].
- **A visible window** (measured 2026-09-25, Chrome 153, macOS, `tests/live/browserHeadful.test.ts` with `MUXCODE_LIVE=1`: a VISIBLE
  Chrome on a throwaway profile, `lsappinfo front` before and after each owner action). Watching, the owner's click and typing, the
  owner's new tab, navigating it and closing it never changed the frontmost app [E]. But:
  (1) a never-activated **background tab** of a visible window (the owner's new tab, made with `Target.createTarget {background: true}`)
  produced **0 screencast frames in 1.5 s** while viewed: Chrome does not paint the background tabs of a visible window, so the in-app
  browser cannot show them [E] — it says so instead (ARCHITECTURE §5.19a **A visible window**). In that run the view still called it
  "a background tab: false": the check then counted any frame, cast or captured, and the prime's screenshot, which Chrome answers for a
  tab it does not paint, had come within the second [I]. So the tab is told by no CAST frame for 1 s, `document.visibilityState`
  'hidden' and a window that is not minimised (`Browser.getWindowForTarget`) [I], not re-measured headful yet;
  (2) an **`alert()`** raised on the page by the owner's click made the throwaway Chrome the **frontmost app**: Chrome raises its window
  for a JS dialog in a visible window, although MuxCode shows and answers the dialog itself [E]. The run stopped at that assertion, so the
  steps after it (a minimised window's front tab, an override larger than the window, a right click, injected ⌘ combos) were not
  recorded. Hence the in-app browser is designed for headless: Show window stays as a fallback for sites that refuse a headless browser,
  and the Browser tab says what it costs (DESIGN §6.14).
- **Latency and frame rate.** `mousePressed` → the next frame 21–30 ms on a 1800×1100 page at scale 2 (10 runs, raw CDP) [E]; through
  MuxCode's whole pipeline (IPC input → queue → Chrome → throttle → emitted frame, on a page whose `mousedown` repaints) p50 12.0–13.9 ms,
  p95 14.2–28 ms over six runs of ten, and p50 17.1 ms, p95 19.2 ms in a later run after the review fixes; a CSS animation at
  2000×1400 streams 60 fps, about 17 KB a frame and 1.05 MB/s [E]. About 50 KB a frame for a mostly blank 3600×2200 page [E].
- **Mouse.** `clickCount` 1 then 2 selects a word, 1–2–3 the paragraph [E]. A drag of `mouseMoved` events with `button: 'none'` and
  `buttons: 1` selects nothing; with `button: 'left'` it selects the text [E] — a move must carry the held button. A right click fires the
  page's `contextmenu` and nothing hangs (a title round trip 2 ms after it) [E]. One 100 px `mouseWheel` scrolls 100 px, applied
  asynchronously; twenty 12 px events 16 ms apart scroll exactly 240 px and nothing more after 400 ms; `--disable-smooth-scrolling`
  changes nothing [E].
- **`<select>`.** A clicked single `<select>` is focused but its popup never appears in the screencast, and neither ArrowDown + Enter nor
  a click where "Two" would be changes its value [E]. MuxCode draws the menu itself and sets the value in the page.
- **Keys on macOS.** Keys sent with `Input.dispatchKeyEvent` run no Mac editing action unless the event names its command: ⌘A without
  `commands: ['selectAll']` selects nothing, with it selects all; the `undo` command reverts typing; Backspace deletes exactly one
  character with `deleteBackward` (never two) [E]. Enter with `text: '\r'` gives keydown, keypress, `insertLineBreak` and keyup
  [E]; Tab moves the focus [E]. `Input.imeSetComposition` 'に', 'にほ' then `Input.insertText` '日本' gives the value '日本' with
  compositionstart / update / end and real `beforeinput` / `input` events [E].
- **Clipboard.** `new ClipboardEvent('copy' | 'paste', {clipboardData: dt})` dispatched in the page hands the page's handler MuxCode's
  `DataTransfer`, and what the handler `setData`s is kept [E]. Chrome dispatches copy and paste at a focused text field, else at the element
  holding the selection's start — not `document.activeElement` [E]. A headless Chrome's clipboard is its own, not the Mac's [I], so the
  in-app browser never uses Chrome's. A frame's scripts can redefine `document.hasFocus()`: a cross-site iframe that always answers true
  was picked by an ask-every-frame search, answered the owner's ⌘C with its own text and received their ⌘V [E]. Found from the top down
  instead (each document asked only whether its own `activeElement` is a frame, and which child that element is), the lying frame gets
  neither [E].
- **Keys right after a click into a cross-site iframe.** Keys dispatched while the `mousePressed` / `mouseReleased` that moves the focus
  into an out-of-process iframe is still in flight go to the old focus: typing "Kestrel" right after the click arrived as "trel" / "strel"
  [E]. Waiting for the presses before a key to be answered delivers every letter [E].
- **Probes.** An isolated-world `elementFromPoint` + `getComputedStyle` probe takes p50 0.3 ms, at most 0.6 ms [E].
- **Titles.** A page changing `document.title` fires no `Target.targetInfoChanged` (only navigations do), while `Target.getTargetInfo`
  returns the live title [E] — so the in-app browser polls titles while watched.
- **Popups from the owner.** An owner click on a `target=_blank` link opens the popup; opener and popup both stay visible (headless) [E].
  In a visible Chrome a page-opened tab raises Chrome (the Focus facts in ARCHITECTURE §5.19) [E], and so does a page's JS dialog from the
  owner's click (**A visible window** above) [E].
- **Playwright's action pointer.** `page.screencast.showActions()` works without Playwright's own `screencast.start()` (its listener is on
  the page from the start), draws inside the page, and HOLDS each input action for the `duration` it shows: an agent click took 22–35 ms
  unwatched and about 330 ms with `duration: 300` [E]. It never reaches the agent's own screenshots (byte-identical with and without) [E].
- **Certificate errors and the security state** (a throwaway self-signed https server made by openssl). `Page.navigate` answers
  `errorText: net::ERR_CERT_AUTHORITY_INVALID`; the frame commits as `chrome-error://chromewebdata/` with `unreachableUrl` the https
  address; `Target.getTargetInfo` gives the https URL and the title "Privacy error", Playwright's `page.url()` the `chrome-error` one [E].
  `Security.visibleSecurityStateChanged` says `insecure-broken`; `Security.enable` sends the current state straight away;
  `http://127.0.0.1` is `neutral` with `scheme-is-not-cryptographic` [E]. `secure` needs a trusted certificate and was checked in unit
  tests only [I].
- **Crashes** (`Page.crash` on a local page). `Page.crash` never answers; `Inspector.targetCrashed`, the browser session's
  `Target.targetCrashed` (errorCode 5) and Playwright's `crash` all fire, and frames stop [E]. Playwright's page stays unusable ("Target
  crashed") even after a reload [E]. `Page.reload` from another session brings the tab back (`Inspector.targetReloadedAfterCrash`,
  `Page.frameNavigated`) [E]. The screencast does not resume by itself: no frame came for 10 s until a screenshot was taken [E].
- **Getting Playwright's page back** (playwright-core 1.63, Chrome 153, 2026-09-25). The target is the same after the reload (same id;
  `context.pages()` unchanged, no `page` event) and Playwright's page stays dead: `_didCrash` closes its scope and marks its session
  `crashed` for good, and a `Page` is only ever made when Playwright's root session gets `Target.attachedToTarget` (its source) [I]. A
  browser-level session of one's own cannot detach Playwright's (`Target.detachFromTarget {targetId}`: "No session for given target
  id") [E]. Detaching Playwright's own page session on its root session makes it close the dead page; `Target.attachToTarget {targetId,
  flatten: true}` on that root session then makes it report a new, live page for the same target in 3–45 ms: title, `evaluate`,
  `ariaSnapshot`, `click` and `goto` work, the history is kept (2 entries, Back works), and `waitForLoadState` answers for a settled page
  at once and for one still loading when it loads [E]. A revived popup is reported to its still-open opener as a `popup` again [E]. A
  session attached after the crash can enable `Inspector` and hears `targetReloadedAfterCrash`; `Page.navigate` on a crashed tab brings
  it back as a reload does, and for a URL that fails answers `errorText` (`net::ERR_NAME_NOT_RESOLVED`) and shows Chrome's error page
  [E]. `page.close({runBeforeUnload: true})` on a crashed page resolves and closes nothing (it asks the dead page's session); without
  it the tab closes [E]. Hence `BrowserSession.revive` / `recover` (ARCHITECTURE §5.19 Per-session tabs: Crashes).
- **A size on a crashed tab kills Chrome.** `Emulation.setDeviceMetricsOverride` sent to a crashed tab — from a session attached before
  or after the crash — takes the browser process down (SIGSEGV) within about 0.5 s, every tab of the profile with it [E].
  `clearDeviceMetricsOverride`, `Security.enable`, `Inspector.enable`, `Input.setInterceptDrags`, `Page.getNavigationHistory` and
  `Target.getTargetInfo` are safe [E]. In the app (journey 20 step 15c) a crashed tab watched again — the Browser tab returned to, the
  dock opened on it — leaves the profile's Chrome running with every tab [E].
- **A session attached while the tab is crashed:** `Page.enable`, `Page.getFrameTree`, `setFocusEmulationEnabled`, `startScreencast` and
  `Runtime.evaluate` never answer; after the reload Page events do not flow and a size set has no effect until `Page.enable` is sent again
  [E]. Hence the driver enables them again when the page is back.
- **"Leave site?" and Playwright.** With the dialog dismissed, `goto` rejects with `net::ERR_ABORTED` about 0.5 s later; accepted, it
  resolves. `locator.click` waits for the answer and then resolves either way. The dialog needs earlier user input on the page [E].
- **Dialogs.** While a JS dialog is open, the page's renderer answers nothing, and `Input.*` would wait until the dialog closes [I]; the
  in-app browser drops the owner's input meanwhile. Most DevTools commands on that tab's session wait for the dialog too, and so does
  detaching the session: before bounding each step, an unwatch with an `alert()` up never returned, which also held up archiving the
  session and a re-watch [E]. Hence the in-app browser caps a driver's attach at 1 s and each detach step at 500 ms (ARCHITECTURE §5.19a).
- **Open (headful, `tests/live/browserHeadful.test.ts`, `MUXCODE_LIVE=1 MUXCODE_LIVE_HEADFUL=1` with the owner present).** Whether a minimised window's front
  tab still casts or screenshots; whether a covered window's front tab reports 'hidden' and stops casting (it would then be called a
  background tab); whether the background tab of (1) is now called one (no cast frame, 'hidden', window not minimised); whether an override larger than the window streams whole, clipped or scaled; whether injected ⌘S / ⌘P /
  ⌘W / ⌘Q reach Chrome's own accelerators; whether a right click shows a native menu that raises Chrome; whether restoring a minimised
  window (`Browser.setWindowBounds {windowState: 'normal'}`, the browser chip's Show window) activates Chrome — each checked with `lsappinfo
  front` before and after. The test now records the dialog of (2) as known Chrome behaviour instead of failing on it, dismisses it, brings
  the owner's app back (`lsappinfo setfront`, else AppleScript's `activate`), and goes on to these; it brings the owner's app back at the
  end too, and never by bundle id when that app is a Google Chrome (the throwaway one shares the id). Front apps are compared by ASN, not by name: the owner's own Google Chrome may be in front, and the throwaway one has the same
  name (on macOS 27, `lsappinfo info -only name` prints `"<name>" ASN:…` rather than `"LSDisplayName"="…"`).

### 5.15 What SDK 0.3.280 changed beyond the wire (type diff 0.3.273 → 0.3.280)

Read from `sdk.d.ts` / `sdk-tools.d.ts` of both versions, read-only. [S] None of it forced an app change; each item is here because it is the
kind of thing a host either uses or trips over later.

- **`SDKStartupFailureReason`** — 16 named startup failures (`org_pin_api_key_conflict`, `org_verify_failed`, `org_pin_mismatch`,
  `managed_settings_invalid`, `remote_settings_required_unavailable`, `gateway_signin_required`, `gateway_access_denied`, `proxy_invalid`,
  `temp_dir_unusable`, `cwd_unavailable`, `shell_tool_missing`, `session_held_by_background`, `worktree_resume_refused`,
  `worktree_unverified`, `cli_version_too_old`, `bypass_root`) set as `startup_failure_reason` on the zeroed `error_during_execution` result a
  stream-json run writes before exiting. Failures that used to end with stderr alone write that result only when the host sets
  `CLAUDE_CODE_STARTUP_FAILURE_RESULTS`. With it, a host can offer the fix ("that cwd is gone", "another process holds this session") instead
  of a retry. **Precisely (2.1.280 and 2.1.284)** [S][E]: every such result — `cli_version_too_old` and `session_held_by_background` included
  — is written only when that variable is set **and** the output is stream-json, before any `initialize` answer; without it the process
  prints stderr and exits 1 (a bad `HTTPS_PROXY` proved it both ways). The worktree refusals and "No conversation found" are written
  regardless. A cwd deleted before exec never reaches the CLI (Bun itself exits 1). **Corrected (2026-11-12, 2.1.321 and 2.1.322)**
  [E][B]: `config_file_invalid` is written without the variable too [E], and the code writes `org_config_required_unavailable` and
  `org_config_refused` regardless as well, and `sandbox_required_unavailable` straight to the stream with no check of the variable at all
  [B] (not produced offline); without it an invalid proxy is stderr only and exit 1, with no frame [E]. And a cwd removed
  after the spawn's chdir and before the CLI starts now reaches the CLI's own check: `cwd_unavailable`, `errors: ["The current directory
  no longer exists (it was deleted or moved). Start Claude Code from an existing directory."]`, exit 1 [E], so MuxCode's sentence for it
  can appear; any other `process.cwd()` error reads "Can't read the current directory (`<code>`). Start Claude Code from a different
  directory." [B]. The enum is the same 16 values on 2.1.284, and **17 on
  2.1.292**: `provider_not_allowed` (second, after `org_pin_api_key_conflict`) — managed settings list the API providers the machine may
  use (`allowedProviders`, 2.1.285) and the session is set up for one that is not listed [S]. Its text names the allowed providers, the
  cause, a blank line, "To continue: …" and an "Admins: …" line, e.g. for a claude.ai sign-in where only Amazon Bedrock is allowed:
  "Your organization's managed settings allow Claude Code to use: Amazon Bedrock." / "This session would go to the Anthropic API directly
  (a claude.ai or Console sign-in, or an Anthropic API key)." / "" / "To continue: configure an allowed provider — Amazon Bedrock: set
  CLAUDE_CODE_USE_BEDROCK=1 with AWS credentials (https://code.claude.com/docs/en/amazon-bedrock) — then run claude again, or ask your
  administrator." / "Admins: add \"anthropic\" to allowedProviders to permit it." (`KC()` in the binary) [S]. MuxCode counts it with the
  organisation's policy reasons (`startupFailure.ts`): "Your organisation's settings for this account stopped Claude Code from starting.",
  then the first line. **19 on
  2.1.312**, which adds `org_config_required_unavailable` ("the organization requires its policy limits and managed settings before a
  session starts, and they could not be loaded (network, proxy, or an Anthropic error); retrying may succeed") and `org_config_refused`
  ("Anthropic refused them for this sign-in (expired or revoked session, or the organization does not allow Claude Code for this account);
  signing in again or an admin's change is the fix, not a retry") [S]. Their `errors[]` texts were not captured. MuxCode says each in its
  own sentence (`startupFailure.ts`): the first "…couldn't be loaded just now. Check your network connection, then try again.", the second
  "Anthropic refused your organisation's settings for this account… Sign in to this account again, or ask your administrator. Trying again
  won't help.", each followed by the CLI's first line, redacted. The fake CLI emits both by name with synthetic texts. **20 on 2.1.314**,
  which adds `sandbox_required_unavailable` ("a working sandbox is required and it cannot run in this session, for example because
  bubblewrap is missing or the platform is not supported; make the sandbox available or have the requirement changed") [S]. Its `errors[]`
  text was not captured. MuxCode gives it its own sentence, not the policy group's, since what is wrong is the sandbox: "Claude Code requires
  a sandbox here and can't run one in this session. Make a sandbox available, or ask your administrator to change the requirement.", then
  the CLI's first line, redacted (`startupFailure.ts`). The fake CLI emits it by name with a synthetic text. **22 on 2.1.318**, which adds `config_file_invalid` ("a configuration file read at start-up is not valid JSON; `errors` names the file and, for the global configuration file, how to restore or repair it" [S]; MuxCode: "Claude Code can't start: one of its configuration files isn't valid JSON. Repair or remove that file, then try again." plus the CLI's first line, redacted) and `initialize_not_first` (only with `--await-initialize`, which MuxCode never passes; it shows the CLI's own line). `initialize_not_first`'s `errors[]` text was not captured then; on 2.1.321 and 2.1.322 it is "Error: --await-initialize requires the initialize control request as the first stdin line, and the first line is a different message." [E] (2026-11-12). `config_file_invalid`'s was captured on 2.1.319 and 2.1.321 [E] (2026-11-10, an invalid scratch `.claude.json`): one three-line string, the same on both — "Configuration error in <path>: JSON Parse error: …" / "No backup of this file was found." / "Fix the JSON in <path>, or move the file aside to start with default settings." (with a backup, "… A backup file exists at: <backup>" / "You can manually restore it by running: cp -f "<backup>" "<path>"") — while stderr says the file was copied to `backups/.claude.json.corrupted.<ms>`; MuxCode's sentence keeps the first line. **The same 22 on 2.1.321 and 2.1.322** [S][B][E] (2026-11-12): the enum, its description and the 35 sites that raise them identical, and `config_file_invalid`, `proxy_invalid`, `temp_dir_unusable`, `cwd_unavailable` and `initialize_not_first` produced offline with the same frames, stderr, exit 1 and MuxCode sentence on both. **`temp_dir_unusable`** (produced through `CLAUDE_CODE_TMPDIR`, which MuxCode never sets) [E][B]: `errors[]` is the raw error, "EEXIST: file already exists, mkdir '<dir>/claude-<uid>'" or "EACCES: permission denied, mkdir '…'"; the folder is the CLI's per-user one under `CLAUDE_CODE_TMPDIR`, else under the literal `/tmp`, and `$TMPDIR` is not read for it [B]. Since the 2.1.322 pin MuxCode's sentence says so — "Claude Code can't start: it can't write to its temporary folder in /tmp. Check that /tmp is writable, then try again." — and adds the CLI's first line, redacted, which names the path; it named `TMPDIR` and dropped that line before. `buildChildEnv` drops `CLAUDE_CODE_TMPDIR` with every `CLAUDE*` name, so unless a profile's own settings `env` sets it, a MuxCode session's folder is `/tmp/claude-<uid>` [I]. `sandbox_required_unavailable` was attempted and not produced: with `sandbox.enabled` and `sandbox.failIfUnavailable` in `--settings` both binaries started, nothing on stderr, so its text is still not captured [E]. 0.3.314 also words the
  `errors` field's doc as "the failure message" rather than "the same text as stderr" [S]; MuxCode reads `errors[0]` either way. Two cautions
  for a host that sets it: `errors[]` echoes the environment verbatim (a proxy URL's password with it), and the kill switch's text is five
  stderr lines. **MuxCode sets it** (since 2026-09-29, `buildChildEnv`; ARCHITECTURE §5.2, §5.8): the failed start's error is the reason in
  plain words, the proxy named by its variable only, and the result never reaches the transcript. The kill switch's words depend on which
  claude ran: "Update MuxCode" only for the bundled one; a system, custom or `MUXCODE_CLAUDE_BIN` binary is named by its path with its own
  fix, because the result replaces the CLI's `claude update` advice, which is right for those.
- **The kill switch** [S] (both versions): at start-up the CLI reads the flag `tengu_version_config {minVersion}`; below it, stderr says "It
  looks like your version of Claude Code (X) needs an update. A newer version (Y or higher) is required to continue. … claude update" and
  the process exits 1. Managed `requiredMinimumVersion` / `requiredMaximumVersion` are enforced from `policySettings` only (`--managed-settings`
  did not refuse either binary [E]). A pinned binary can therefore be refused remotely; `update`, `install` and `doctor` are exempt (§8.1).
  **2.1.319 and 2.1.321** [B][E] (2026-11-10, §8.4's lab): the same template, which a stream-json start with
  `CLAUDE_CODE_STARTUP_FAILURE_RESULTS` writes as one `errors[]` string with `startup_failure_reason: "cli_version_too_old"`; filled with
  2.1.321 and 2.1.400, MuxCode's two regexes read both versions [E]. It could not be raised offline: the flag comes from a blocking
  feature-flag call to a fixed `api.anthropic.com` host [B], and a scratch `.claude.json` caching `tengu_version_config.minVersion:
  "9.9.9"` did not trigger it [E]. In the same lab an invalid proxy gave `proxy_invalid` and exit 1 before any `initialize` answer, with a
  three-line `errors[]` text byte-identical on both and the value echoed raw; the CLI reads only the first of `https_proxy`, `HTTPS_PROXY`,
  `http_proxy` and `HTTP_PROXY` that is set, so an invalid `ALL_PROXY` starts normally [E][B]. **2.1.321 and 2.1.322** [B][E]
  (2026-11-12): the template is identical, and filled with the running version and 2.1.400 MuxCode's two regexes read both versions from
  each build; not raised for real. An unparsable `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY` or `http_proxy` each gives `proxy_invalid`, the
  value echoed raw in `errors[]` and only the variable's name in MuxCode's sentence; a valid `https_proxy` beside an invalid `HTTP_PROXY`
  starts normally [E].
- **The `TaskOutput` tool was removed**: `TaskOutputInput`, `REPLInput` and `REPLOutput` left the tool union, and `maxTaskOutputLength` /
  `TASK_MAX_OUTPUT_LENGTH` are documented no-ops (read a background task's output file with `Read` instead). MuxCode names `TaskOutput` only
  in a checklist-filter test fixture, so nothing breaks.
- **`Options.verbatimPrompts`** and per-message `client_composed: true` deliver prompt text as written — no `@path` expansion, no slash
  dispatch — plus `pasted_content` / `inline_pastes` on `SDKUserMessage` for text the user pasted rather than typed.
- **`projectConfigRoot`** names the trusted checkout a worktree's settings, `.mcp.json` and `.claude` trees come from.
- **`usage_report.rate_limits.limits` is `null` while the usage fetch is failing** (§4.3), instead of holding a row the CLI synthesized from
  rate-limit response headers. That is `usage_report`'s, the `/usage` twin's; `get_usage` leaves the key out of a seeded answer instead
  (§4.3, seen on 2.1.321 and 2.1.322).
- **A resumed *or forked* transcript's totals continue**: the result frame's `total_cost_usd` and `modelUsage` carry on from what the
  transcript saved rather than starting at zero — which matters to anyone summing them across a handoff (§3.5).

### 5.16 WebFetch, WebSearch, Read and Grep in transcripts (CLI 2.1.280)

Read from the pinned binary (`@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`) and checked against its strings. [S] Re-read on 2.1.284:
every cited string is present with the same count. Not re-read on 2.1.292, whose changes here come from its changelog and SDK 0.3.292's
tool types [D][S] (below). **Cite this subsection as TF 5.16.** MuxCode's agent monitors parse these (ARCHITECTURE §5.8e, §5.8f); decode leniently.

- **WebFetch** input `{ url, prompt }`. The tool_result's content is the `result` string: the small model's answer to the prompt about
  the page, in markdown. The structured copy (`toolUseResult` — present in the main transcript, usually absent from sub-agent records)
  is `{ bytes, code, codeText, result, durationMs, url }`.
  - It upgrades `http:` to `https:` before fetching, and refuses a host name without a dot ("WebFetch cannot fetch localhost or other
    hostnames without a dot…").
  - An HTTP error's result text is "The server returned HTTP <code> <codeText>." (a `Retry-After: n` line may follow), then "The response
    body was not retrieved. …".
  - A redirect to another host is not followed: the text starts "REDIRECT DETECTED: The URL redirects to a location that was not fetched
    automatically.", then "Original URL: …", "Redirect URL (from the server's Location header — server-supplied, not verified): <url>"
    (or "Redirect URL: (withheld …)") and "Status: <code> <text>".
  - **2.1.290** [D][S]: WebFetch no longer drops page text past 100,000 characters silently: it says how much was unread, and its input
    takes `offset?: number` ("Character position in the page text to start reading from … with the value the previous result gave",
    0.3.292's `sdk-tools.d.ts`). A monitor that reads `{ url, prompt }` keeps working; a call with an `offset` reads on through the same page.
    2.1.292 also lets WebFetch, Read and Write ignore a few stray parameters, and Grep accept `file_path` for `path` [D].
  - **2.1.292** [S]: a WebFetch or WebSearch call that stepped aside for a message the user sent carries `{ detachedToolCall: true }` in place
    of its structured copy (`tool_use_result`); the call goes on and its result reaches the model in a later turn (§5.19). Only a priority
    `now` message detaches one (§5.4); a reader that finds the marker should not show it as the call's result. The live stream never
    names the call again (§5.4), so MuxCode settles the row as moved to the background; the transcript's `tool_call` notification has the
    real result.
- **WebSearch** input `{ query, allowed_domains?, blocked_domains? }`. The tool_result's content, trimmed, is `Web search results for
  query: "<query>"` and a blank line, then per result entry either a commentary paragraph, `Links: ` + a JSON array of `{ title, url }`,
  or `No links found.` (each followed by a blank line), then "REMINDER: You MUST include the sources above in your response to the user
  using markdown hyperlinks." The structured copy is `{ query, results: (string | { tool_use_id, content: { title, url }[] })[],
  durationSeconds, searchCount? }`.
- **Read** input `{ file_path (absolute), offset? (the 1-based first line), limit? (a line count) }`; the result's lines are numbered
  `"     12\t…"` (or `12→…`).
- **Grep** in content mode answers `<abs path>:<n>:<text>` per line (`:` a match, `-` a context line with `-C`, `--` between groups); in
  files mode one absolute path per line after "Found N files". `output_mode` is `content`, `files_with_matches` or `count`.

### 5.17 Computer control: the responsible process, audit tokens, and the helper's signature (macOS 27.0)

Verified on macOS 27.0 (26A428) with Xcode 27.0 beta (Swift 6.4, SDK 27.0), Electron 44.4.1, 2026-09-26. **No permission was granted
and no permission prompt appeared** at any step. **Cite this subsection as TF 5.17.** MuxCode's computer helper (ARCHITECTURE §5.21)
rests on these facts. Placeholders: `<TEAMID>` is the signing team; `~` is the owner's home.

**The architect's probes** (throwaway code in `/tmp/cc-plan-probe`; the plan's §1, verbatim with its tags):

| # | Probe | Result |
|---|---|---|
| P1 | A Developer-ID-signed throwaway `Helper.app` (`LSUIElement`, hardened runtime) launched with `open -g -j` from a shell that MuxCode had spawned. It called `responsibility_get_pid_responsible_for_pid(getpid())` through `dlsym`. | ppid is `/sbin/launchd` and the **responsible pid is itself** [E]. |
| P2 | The same binary spawned directly from that shell. | ppid is launchd (a background `&`), but the **responsible process is `/Applications/MuxCode.app/Contents/MacOS/MuxCode`** [E]. This is the grant-inheritance trap the design avoids: LaunchServices is required. |
| P3 | Preflight only, no prompts: `CGPreflightScreenCaptureAccess`, `AXIsProcessTrusted`, `CGPreflightPostEventAccess`, `CGPreflightListenEventAccess`, `IsSecureEventInputEnabled`. | All false, and no UI appeared [E]. |
| P3b | A listen-only `CGEvent.tapCreate` for **mouse** events (moved, down) with no grant. | **Created** [E]. Keyboard taps were not tried, because they may raise the Input Monitoring prompt [I]. |
| P3c | `CGEventSource.secondsSinceLastEventType(.hidSystemState, .keyDown / .mouseMoved / any)` with no grant. | Readable [E]. |
| P3d | `CGWindowListCopyWindowInfo` with no Screen Recording. | Bounds, owner name and pid, layer, and `kCGWindowSharingState` (0 and 1 both seen) are present. Window names are mostly absent [E]. |
| P4 | A Unix socket with `getsockopt(fd, SOL_LOCAL=0, LOCAL_PEERTOKEN=6)`, then `SecCodeCopyGuestWithAttributes(kSecGuestAttributeAudit)`, then `SecCodeCheckValidity(requirement)`. | Works on **both** the accepting side (the helper sees the client's identifier and team) and the connecting side (the client sees the listener). A same-team requirement gives 0; node, which has no team, gives −67050 [E]. `audit_token_to_pid` needs `-lbsm` [E]. When the peer has already closed, the result is `ENOTCONN` [E]. |
| P5 | Node: `net.Socket._handle.fd` exists (12). `spawn(verifier, [], {stdio: ['ignore', 'pipe', 'inherit', socket]})`: the child reads `LOCAL_PEERTOKEN` on fd 3. | Works in **9 ms** and reports the listener's identity [E]. **So main needs no native addon.** |
| P6 | `KERN_PROCARGS2` from a same-user process. | It reads argv **and env** of a non-platform process (node) [E], but not the env of a platform binary (`/bin/sleep`) [E]. So the helper can screen MuxCode's exec-time env/argv, and **no secret may ever be passed to a helper through env or argv**. |
| P7 | A nested helper in `Outer.app/Contents/Helpers/`. | Today's `codesign --force --deep` on the outer app **strips the helper's hardened runtime flag** (`flags=0x10000(runtime)` becomes `0x0`) [E]. Inside-out works: re-sign the helper with `--options runtime`, then re-sign the outer without `--deep`, and it verifies `--deep --strict` [E]. The outer seal records the nested cdhash and DR, **but verify still passes after the helper is re-signed without runtime**, because the DR is still satisfied [E]. So `sign.cjs` must assert the helper's flags itself. |
| P8 | Signatures. | The dev Electron (`node_modules/electron/dist/Electron.app`) is ad hoc and linker-signed, with identifier `Electron`, no team, and a cdhash-only DR [E]. The installed MuxCode has `Identifier=app.muxcode`, a team, and `flags=0x0` [E]. |
| P9 | Toolchain. | Xcode 27.0 (27A5218g) at `/Applications/Xcode-beta.app`, Swift 6.4, SDK 27.0 [E]. |
| P10 | SDK headers. | `SCScreenshotManager.captureImage(contentFilter:configuration:)`; `SCContentFilter(display:including:exceptingWindows:)` with `includeMenuBar` (14.2, off by default for including-filters); the newer `captureScreenshot(contentFilter:configuration:)` (26.0) [E]. The `NSWindow.sharingType` header says nothing about ScreenCaptureKit [E], so **whether SCK honours content protection on macOS 27 is open**, and the design does not depend on it. |
| P11 | Never-list data. | A finance app's bundle carries the category `public.app-category.finance` [E]; the tests use MetaTrader 5's published id `net.metaquotes.wine.MetaTrader5` as their example. Other ids read: Claude `com.anthropic.claudefordesktop`, Passwords `com.apple.Passwords`, System Settings `com.apple.systempreferences`, Script Editor `com.apple.ScriptEditor2`, Shortcuts `com.apple.shortcuts`, Automator `com.apple.Automator`, Installer `com.apple.installer`, Xcode `com.apple.dt.Xcode`, VS Code `com.microsoft.VSCode`, Terminal `com.apple.Terminal` [E]. |

**Phase A, on the helpers MuxCode now builds** (`npm run helper:dev`, `npm run dist`; every run from a shell whose ancestry is
`zsh ← claude ← MuxCode`, i.e. a MuxCode child shell):

| # | Check | Result |
|---|---|---|
| A1 | The dev helper launched by main's own `HelperClient` (`open -g -j -a`), run as the dev Electron (`npm run helper:probe`). | `hello.responsibleSelf` **true**, parent pid 1 (launchd); peercheck: identifier `app.muxcode.computer.dev`, same team, hardened runtime; `status`: Screen Recording and Accessibility `denied` (preflight), fuses `open` (the stock dev Electron), no prompt [E]. |
| A2 | The same helper binary started **directly** by the probe, and the release helper started directly from the shell. | `responsibleSelf` **false**; `status` answered `not_authorized` ("started the wrong way…"); main's HelperClient quit it and ended in `error` with that sentence [E]. The P2 trap is now a runtime assertion. |
| A3 | **`open -a` hands the launched app `open`'s own environment**, not launchd's. | A variable on `open`'s command line (and `CLAUDE_CONFIG_DIR`, `ANTHROPIC_API_KEY`) appeared in the helper's `ps eww`; with `env -i HOME=… PATH=… MARKER=…` the helper had exactly those plus launchd's basics (`LOGNAME`, `SHELL`, `SSH_AUTH_SOCK`, `TMPDIR`, `USER`, `XPC_*`, `__CF*`) [E]. So main builds `open`'s env with `helperChildEnv()` (buildChildEnv minus the CLI's two keys; three since the 2.1.284 bump, `CLI_ONLY_KEYS`): launched that way from a shell holding 12 `CLAUDE*`/`ANTHROPIC_*` variables, the helper had none [E]. The plan's "LaunchServices gives the helper launchd's environment" was wrong. |
| A4 | Accepting side, dev: the dev helper's `cdhash H"<dev Electron cdhash>"` requirement. | Holds for the ad-hoc, linker-signed dev Electron (accepted) [E]; `node` and `/usr/bin/nc -U` are closed unanswered and counted in `peerRefusals` [E]. |
| A5 | Connecting side: muxcode-peercheck with the connected socket as fd 3, spawned by Electron-as-node. | Reads the listener's identifier, same team and runtime flag in 11 ms (150 ms on the first, cold run) [E]. **Node stops reading a socket it lends to a child as stdio** (`ChildProcess.spawn`: `readStop()`, `pause()`, `readableFlowing = false`), so a later `'data'` listener gets nothing until `socket.resume()` [E]. |
| A6 | Release, accepting side, with a throwaway stand-in "MuxCode" in `/tmp` (a Swift client signed `app.muxcode` by the same Developer ID, holding a copy of the signed release helper in `Contents/Helpers`; not in the repo). | Accepted: peercheck ok, `hello` `build: release`, `responsibleSelf: true` [E]. **Refused, each closed unanswered and counted** (`peerRefusals` 8): the same binary launched with `ELECTRON_RUN_AS_NODE=1`, with `NODE_OPTIONS`, with a `DYLD_*` variable, with `--inspect=9229`; an `app.muxcode` of the same team in **another bundle**; `app.muxcode.other` of the same team; an ad-hoc `app.muxcode`; `nc -U` [E]. |
| A7 | The **real** built `MuxCode.app/Contents/MacOS/MuxCode` run with `ELECTRON_RUN_AS_NODE=1 … -e <connect>` from a MuxCode child shell, against the helper inside that same app; and `MuxCode Helper.app` (`app.muxcode.helper`) run the same way. | Both closed unanswered [E]. (Electron 44 also printed "Node.js environment variables are disabled because this process is invoked by other apps" for `NODE_OPTIONS` under RunAsNode [E]; RunAsNode itself ran.) |
| A8 | Real audit tokens in `swift test`, against `/usr/bin/nc` as a child on both ends. | Identifier `com.apple.nc` read on the accepting and the connecting side; a requirement naming another identifier, a made-up team or another cdhash fails; nc's own cdhash passes; after nc exits its token no longer resolves [E]. |
| A9 | Signing, `npm run dist` with a Developer ID. | `sign.cjs` order: `--deep`, peercheck and helper with `--options runtime`, the app again without `--deep`. Helper `flags=0x10000(runtime)`, identifier `app.muxcode.computer`, DR `identifier "app.muxcode.computer" and anchor apple generic and … certificate leaf[subject.OU] = <TEAMID>`, entitlements an empty `<dict>`; peercheck `flags=0x10000(runtime)`, `app.muxcode.computer.peercheck`; `codesign --verify --deep --strict` valid; the same in the DMG's copy [E]. `spctl -a -vv` rejects the app, the helper and (`-t exec`) peercheck alike: `source=Unnotarized Developer ID`, `origin=Developer ID Application: …` — what a Developer ID build without notarisation gets [E]. |
| A10 | Lifetime. | `quit` and SIGTERM remove the socket; with no controller the helper exits after 30 s and removes it [E]. |
| A11 | Electron 44.4.1's Node flags while the NodeCliInspect fuse is open (the stock dev binary, `--user-data-dir` in `/tmp`, loopback only; 2026-09-26, security review). | `--inspect-brk-node=127.0.0.1:<port>` prints "Debugger listening on ws://…" and the **main** process listens; the inspector pauses before any of the app's JS runs, and `Runtime.evaluate` of `net.connect(<unix socket>)` connects **as that main process** [E]. `--inspect-wait=…` opened no listener (Electron's own allowlist drops it) [E]. The exec screen therefore refuses the `--inspect*`, `--debug*` and `--remote-debugging-*` families by prefix (one dash or two, `_` as `-`), not a list of names, which had let `--inspect-brk-node` through [E: PeerRulesTests]. |

**Limits, inferred [I].**
- `KERN_PROCARGS2` is the process's own memory: code already running inside MuxCode (a native addon, a debugger) could rewrite it. The
  exec-time screen stops the *launch* vectors (RunAsNode, `NODE_OPTIONS`, dyld injection — MuxCode has no hardened runtime, so dyld
  honours `DYLD_*` —, the `--inspect*` / `--debug*` / `--remote-debugging-*` families, A11). A packaged MuxCode's fuses now close
  RunAsNode, `NODE_OPTIONS` and the `--inspect` family for good, SIGUSR1 included (F1–F5 below); a packaged main refuses a launch with
  `--remote-debugging-*`, `--js-flags`, Chromium's child launchers or `DYLD_*` (F8) and ignores SIGUSR1 (F9). A `DYLD_*` library has
  run by the time main can refuse, so dyld injection waits for the hardened runtime on MuxCode (F7). SIGUSR1 opening the inspector in a
  running main whose fuses are open is watched (`inspectorWatch.ts`), after the fact.
- `responsibleSelf: null` (the private call gone in a future macOS) is reported, not refused.
- Every copy of the release helper binds the same socket path; a stale copy is stopped by pid once peercheck names it.

**Phase B (view only), 2026-09-26, same machine, still with no permission granted and no prompt** (`npm run test:helper`, `npm run
helper:dev`, `npm run helper:probe [-- --negative]`, the Node suites against the fake helper):

| # | Check | Result |
|---|---|---|
| B-a | The dev helper's view methods with every grant denied, launched by main's HelperClient (`helper:probe`). | `displays` (1), `apps` (running regular apps with team, platform, signed), `resolveApp` (Finder: platform, signed, `teamId: null`; a made-up id `not_found`), `icon` (a 64 × 64 PNG), `windows` for the frontmost app with `titles: true` (frames, no titles: no Screen Recording), `watch` (a baseline `windows` event), `setOverlays` (`overlayCheck {ok: true}`) — no prompt of any kind [E]. |
| B-b | The order of a capture: the Screen Recording **preflight** before any ScreenCaptureKit call. | A helper without the grant answers `screenshot` with `no_screen_recording` and never reaches `SCShareableContent` [I from the code path; the tests never call a real capture]. P10's note stands: `SCShareableContent` itself may raise the prompt, so nothing calls it unpermitted. |
| B-c | A keyboard event tap (the Stop key's Esc watch). | Not created without Accessibility or Input Monitoring (preflight), so it cannot raise the Input Monitoring prompt P3b warned of; `keyWatch {escape: true}` answers `available: false` in view-only [E by the code path; unverified live with a grant]. |
| B-d | Reading another app's bundle (`Info.plist` category, icon, a static signature). | Limited to /Applications, /System, /Library and ~/Applications, because an app kept in Desktop, Documents, Downloads or iCloud could raise the "access files in…" prompt for the helper [I]; running apps' signatures come from their running code (the Phase A path) [E]. |
| B-e | Who signed an app (security review, 2026-09-27; `codesign` read-only and an ad-hoc copy in `/tmp`, no prompt). | `anchor apple generic and (certificate leaf[subject.OU] = "<team>" or certificate leaf[field.1.2.840.113635.100.6.1.9] exists)` holds for a Developer ID app with its own team and for Mac App Store apps (third-party and Apple's own, whose leaf is Apple's "Apple Mac OS Application Signing" — the leaf-OU clause alone fails them), and fails with another team [E]; so a code directory's team counts only under it, and a self-signed or ad-hoc app is "not signed" whatever team it writes. An ad-hoc copy of `/usr/bin/nc` reads `.unsigned(cdhash)` on disk and running, never Apple's [E: LivePeerTests]. macOS 27's `nc` is `x86_64 arm64e arm64e.x1`: the running copy's cdhash is the x1 slice's, a static read's is plain arm64e's — **a binary's cdhash on disk need not be the one that runs** [E], so an unsigned app is granted only while it runs. |
| B-f | Where an app's own helpers live (security review CC-SEC-1, 2026-09-27; `PlistBuddy` read-only on `/System`). | Passwords' menu bar extra is `/System/Applications/Passwords.app/Contents/Library/LoginItems/PasswordsMenuBarExtra.app`, `CFBundleIdentifier` `com.apple.Passwords.MenuBarExtra`, `LSUIElement` true, inside `com.apple.Passwords` [E]; the review found it registered with LaunchServices (`lsregister -dump`), so `resolveApp` finds it [E: review], and the rebuilt dev helper's `resolveApp` reports it with one enclosing app, `com.apple.Passwords` [E: `helper:probe`, no grant, no prompt]. An app's login items and helpers carry bundle ids of their own that need not share its prefix [I], so the never list also covers every app whose bundle sits inside a never-listed app's (`Placement.enclosingAppPaths`, `Policy.enclosingReason`, `@shared/computer` `enclosingNeverReason`) [E: PlacementTests, PolicyTests, viewOnly]. |
| B-g | The dev helper's peer rule (security review CC-SEC-2, 2026-09-27; `npm run helper:dev`, then `npm run helper:probe`, no grant, no prompt). | Before: the review's `ELECTRON_RUN_AS_NODE=1 Electron -e` peer, with a made-up `appVersion`, got `hello`, `status` and `captureDisplayForTest` as far as the Screen Recording preflight [E: review] — with the grant the checklist asked for, a picture of the whole screen. Now the dev helper screens the launch too and keeps such a peer without its grants: the probe (a RunAsNode peer) is accepted, `responsibleSelf: true`, parent 1, every no-grant method answered, and `hello.peerScreen` is `"environment ELECTRON_RUN_AS_NODE"` (HelperClient logs it) [E]; the everyday dev build lists no `captureDisplayForTest` [E]; the gate refuses the peer `screenshot`, `requestPermission`, `keyWatch` and the capture test, and `windows` drops its titles [E: ViewMethodsTests, SourceRulesTests; not called live, the probe calls none of them]. Limits [I]: the stock dev Electron runs whatever app folder it is given, and the checkout's build output is the same user's to rewrite, so a dev helper holding Screen Recording lends it to this checkout's code — the checklist takes that grant away after the checks; the capture test is a build-time opt-in (`--capture-test`, one capture per launch, an hour), which anyone able to rebuild the dev helper can make. |

**A nested helper is attributed to the app around it (2026-09-27, macOS 27.0, measured with the owner at the Mac)**. This is the design
failure that moved the helper out of MuxCode.app (ARCHITECTURE §5.21, "Installing it"):

| # | Check | Result |
|---|---|---|
| N1 | The packaged release helper at `/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app`, launched by main with `open -g -j` (its parent launchd, `hello.responsibleSelf: true`), asking for Screen Recording (`CGRequestScreenCaptureAccess`, setup step 2). | **macOS showed the prompt as "MuxCode"**, not as the helper [E]. TCC attributes an app nested inside another app's bundle to the OUTER app — whatever its own bundle id, signature and responsible process. The owner chose Don't Allow and switched MuxCode's Screen Recording entry off (so the list now carries an entry for MuxCode, off). |
| N2 | A throwaway standalone app, "MuxCode Probe" (`app.muxcode.probe`, `LSUIElement`, Developer ID + hardened runtime), in `~/Applications`, launched the same way (`open -g -j`). | Attributed to **itself** [E]. |
| N3 | What P1 and A1 could not show. | Both launched helpers that were NOT nested (a throwaway in a temp folder; the dev helper in `dist/dev`), and `responsibleSelf` is true for the nested one too (N1) [E]: the responsible-process check does not detect nesting. The helper now checks its own placement (`Placement.swift`, `hello.standalone`) and refuses all work when any folder above its bundle is an `.app` [E: PlacementTests]. |
| N4 | The payload: an ad-hoc-signed bundle zipped with `ditto -c -k --norsrc --noextattr --noqtn --keepParent` and unzipped with `ditto -x -k`. | `codesign --verify --strict` passes and the cdhash is unchanged [E: /tmp probe, helperInstallCodesign.test.ts]; `codesign -v --test-requirement '=<text>'` takes requirement text after `=` as a separate argument (`-R='=…'` is a syntax error), exit 3 when unsatisfied [E]. |
| N5 | `tccutil reset <service> <bundle id>` as the user (review, 2026-09-27; throwaway ids `app.muxcode.reviewprobe.*` that no TCC entry carries, an ad-hoc copy of `/usr/bin/true`, never launched; registered with `lsregister -f`, then unregistered and deleted). | tccutil resolves the id through **LaunchServices**: an id no registered app carries is refused, `No such bundle identifier … (OSStatus error -10814)`, **exit 64** [E]; a bundle registered from `/tmp` was refused too [E]; one registered from an ordinary folder resolved (`Successfully reset ScreenCapture approval status…`, exit 0), still resolved after being moved to another folder, and was refused once deleted [E]. `tccutil reset All <id>` works as the user, no prompt, exit 0 [E]. Whether a bundle moved to the Trash still resolves was not measured, so Remove runs tccutil first, while the helper is installed (and registered: main launched it from there), then trashes it; and it resets **All** services for the helper's id, because every grant it may hold (Screen Recording, Accessibility, Input Monitoring) is held against identifier + team and would otherwise come back with the next install [I]. |

So: MuxCode.app carries the signed helper only as `Contents/Resources/computer-helper/MuxCode Computer Helper.app.zip` + `manifest.json`
(LaunchServices never registers a zip; nothing runs it there), setup installs it at `~/Applications/MuxCode Computer Helper.app`, and main
launches only that copy, verified before every launch. The dev helper was never nested (`native/computer-helper/dist/dev`, a plain
folder) [E: path]. The designated requirement stays identifier + team, so TCC should keep a grant across reinstalls and updates [I: to
confirm live, B8 in the checklist].

**MuxCode's Electron fuses, closed at package time (2026-09-27, Electron 44.4.1, electron-builder 26.15.3, @electron/fuses 1.8.0).**
No MuxCode was launched and nothing was installed: the packaged build went into a temp folder, and the behaviour rows ran on a throwaway
copy of the dev Electron (`LSUIElement`, ad hoc, a temp `--user-data-dir`, no window, cookie encryption left off so that no keychain
item was made; unregistered from LaunchServices and deleted afterwards), with the stock copy as the control. ARCHITECTURE §5.21 "The
Electron fuses", BUILD-NOTES §12.

| # | Check | Result |
|---|---|---|
| F1 | The stock wire, `@electron/fuses read` on `node_modules/electron/dist/Electron.app`. | **9 fuses**: RunAsNode **on**, EnableCookieEncryption off, EnableNodeOptionsEnvironmentVariable **on**, EnableNodeCliInspectArguments **on**, EnableEmbeddedAsarIntegrityValidation off, OnlyLoadAppFromAsar off, LoadBrowserProcessSpecificV8Snapshot off, GrantFileProtocolExtraPrivileges on, and a 9th, on, that @electron/fuses 1.8 has no name for (WasmTrapHandlers in Electron's docs [I]) [E]. |
| F2 | Where electron-builder flips fuses (`app-builder-lib/out/platformPackager.js` `doPack`). | The `afterPack` hook (sign.cjs, which signs), then `framework.afterPack`, the sanity check, **then** `doAddElectronFuses`, then its own signing (skipped: `identity: null`) [S]. Its `electronFuses` option would flip a framework sign.cjs had already signed, so sign.cjs flips them itself, first [E: sign.cjs step 0]. |
| F3 | `MUXCODE_SIGN_IDENTITY=- electron-builder --mac dir --arm64` into a temp folder. | Read back after the flip and after the last signature: `010011011` (+ the 9th on); `codesign --verify --deep --strict` valid; Info.plist's `ElectronAsarIntegrity["Resources/app.asar"]` = SHA-256 of the archive's header; 583 packed and 24 unpacked entries all carry integrity, and every unpacked file (node-pty, the CLI binary) still hashes to it after signing — codesign seals them as resources and rewrites none [E]. Main's `readOwnFuses` on the packaged binary: `closed` [E]. The dev Electron: unchanged [E]. |
| F4 | Behaviour, stock copy → closed copy (RunAsNode, NodeOptions, NodeCliInspect off; asar integrity and app.asar only on). | `ELECTRON_RUN_AS_NODE=1`: stock runs the script as **Node** (`process.type` undefined) → closed runs the **app** from app.asar, also with `-e '<code>'`, which never runs. `NODE_OPTIONS=--require=<file>`: stock loads it → closed does not. `--inspect=127.0.0.1:0`: stock "Debugger listening", `inspector.url()` set → closed: none. `--inspect-brk-node=127.0.0.1:0` (A11): closed runs straight through, no inspector. **SIGUSR1**: stock opens the inspector on 127.0.0.1:9229 → closed opens none and the **process ends**, exit 158 = 128 + SIGUSR1: nothing handles the signal any more, so its default action applies. An app folder on the command line: closed still runs app.asar [E]. |
| F5 | The closed copy with Info.plist's integrity hash changed by one digit (re-signed: `codesign --verify` valid). | `FATAL:electron/shell/common/asar/asar_util.cc:187] Integrity check failed for asar archive entry '<header>'`, exit 133, before any app code ran [E]. So a build whose Info.plist and app.asar disagree never starts — what `assertAsarIntegrity` fails the build for. The unpacked file read from it (`app.asar.unpacked`) loaded normally in F4 [E]. |
| F6 | EnableCookieEncryption. | Not probed: it would have made a keychain item. From Electron's documentation (https://www.electronjs.org/docs/latest/tutorial/fuses) [D] and Chromium's cookie store [I]: cookies are encrypted on write and a cookie stored before in plain text is still read (the transition is one-way: turning the fuse off again would lose them); the key is the one safeStorage uses, the "MuxCode Safe Storage" item. MuxCode's default session holds no cookie it reads back (the renderer is `file://`, `net.fetch` only of `file://`, the snapshot partition in memory, the agent browser Chrome's own profile) [S: MuxCode's source]. Electron 44's framework has one keychain-password implementation (`components/os_crypt/common/keychain_password_mac.mm`), used by the sync OSCrypt safeStorage calls and by the async key provider (`os_crypt/async/browser/keychain_key_provider.mm`) cookies use [E: `strings` on the framework]; Electron names the item from the app name once main's script has run, i.e. after `app.setName('MuxCode')` [I]. So no second item, and existing safeStorage blobs (the remote-control keys) keep their key; a certificate build's item ACL names identifier + team, which the flip does not change [I]. |
| F7 | What no fuse covers. | Chromium's `--remote-debugging-port` / `--remote-debugging-pipe` / `--remote-debugging-address` (DevTools for the renderers, and so `window.mux`), `--js-flags`, Chromium's child launchers (`--renderer-cmd-prefix`, `--utility-cmd-prefix`, `--gpu-launcher`, `--browser-subprocess-path`: a program of the caller's choosing run as MuxCode's child) [I: Chromium's switches], and `DYLD_*` (MuxCode has no hardened runtime). With every fuse closed (F8's copy): `--remote-debugging-port=0` and the one-dash `-remote-debugging-port=0` both start the DevTools server ("DevTools listening on ws://127.0.0.1:<port>/devtools/browser/…", `DevToolsActivePort` written); `--js-flags=--expose-gc` gives main a global `gc`; `DYLD_PRINT_LIBRARIES=1` makes dyld print 2712 lines before any JS runs [E]. The helper's exec screen refuses a peer launched with any of them but the launchers [E: PeerRulesTests]; a packaged main refuses them itself now (F8). The hardened runtime on MuxCode, which would stop dyld honouring `DYLD_*`, is still open. |

**What no fuse covers, refused by main (review, 2026-09-27, same machine).** Nothing installed, no MuxCode launched: a throwaway copy of
the dev Electron in a temp folder, its executable renamed so `app.isPackaged` is true (as in a packaged build), `LSUIElement`, ad hoc,
RunAsNode, NodeOptions and NodeCliInspect off (asar integrity and app.asar-only left off so the probe could be a folder app), cookie
encryption off so no keychain item was made, a temp userData, no window; the probe app in `Resources/app` was `launchGuard.ts` and then
the real `launchGate.ts`, bundled with esbuild. Unregistered from LaunchServices, its preferences removed and deleted afterwards.
ARCHITECTURE §5.21 "What no fuse covers: the launch guard".

| # | Check | Result |
|---|---|---|
| F8 | The launch guard: a plain launch, then each refused switch or variable. | A plain launch: not refused — none of the names is on Chromium's command line of its own —, `ready`, quit 0 [E]. `--remote-debugging-port=0`, `-remote-debugging-port=0`, `--remote-debugging-pipe`, `--remote-debugging-address=0.0.0.0` (with a port), `--js-flags=--expose-gc`, `--inspect=127.0.0.1:0`, `--inspect-brk-node=127.0.0.1:0`, `--renderer-cmd-prefix=/usr/bin/true`, `--browser-subprocess-path=/usr/bin/true`, `ELECTRON_RUN_AS_NODE=1`, `DYLD_PRINT_LIBRARIES=1`: each ended with exit **64** in 81–97 ms, the one stderr line (`MuxCode won't start: it was launched with argument --remote-debugging-port, …`, no value), no `DevToolsActivePort`, no "DevTools listening", and nothing after the gate ran [E]. **The exit must be synchronous:** `app.exit(64)` and `process.exit(64)` before `ready` both end the process on the spot; with `app.quit()` instead, the line was written, then Chromium started the DevTools server anyway ("DevTools listening on …", `DevToolsActivePort` written) and the app reached `ready`, exit 0 [E]. No crash report from any refused launch [E]. (A `DYLD_INSERT_LIBRARIES=/nonexistent` probe was killed by dyld itself, SIGABRT, before any JS, and left a crash report, deleted.) |
| F9 | SIGUSR1 to a clean launch of the same copy. | Without a handler (the control): the process ends, killed by SIGUSR1 (158), within milliseconds, `quit` never emitted — F4 again [E]. With `launchGate.ts`'s handler: one "[muxcode] SIGUSR1 ignored…" line, the process stays up, and it quits normally when the probe's timer calls `app.quit()` (`quit 0`, exit 0) [E]. |
| F10 | `NODE_OPTIONS=--no-warnings` and `NODE_EXTRA_CA_CERTS=/dev/null` at launch of the same copy (NodeOptions off). | Neither is in main's `process.env` (the guard saw a clean launch, and the probe listed no `NODE_*` key), while `ps eww` — the exec-time environment, KERN_PROCARGS2, what the helper's exec screen reads (P6) — still shows both [E]. So with the fuse off Electron removes them from the environment before main's JS runs, and no child inherits them [E: the observation; the Electron source was not read]. `ELECTRON_RUN_AS_NODE` and `DYLD_*` stay in `process.env` (F8) [E]. A packaged MuxCode started with `NODE_OPTIONS` therefore runs, and its release helper refuses it as a peer ("environment NODE_OPTIONS"). |

**Phase C (click), the helper's side, 2026-09-27, same machine, still with no permission granted and no prompt** (`npm run test:helper`,
`npm run helper:dev`, then `npm run helper:probe` and `npm run helper:probe -- --negative`; the probe runs as a RunAsNode dev peer, so the
dev helper flags it and lends it none of its grants). ARCHITECTURE §5.21 "The helper's side of click".

| # | Check | Result |
|---|---|---|
| C-a | CGWindowList's on-screen list (`optionOnScreenOnly`, `excludeDesktopElements`), read by a throwaway read-only tool, no grant. | **The pointer itself is listed**: a Window Server window at layer 2147483630 (kCGCursorWindowLevel), 28 × 40 pt, where the cursor is [E]. So are the menu bar (Window Server, layer 24, the display's width × 30 pt) and desktop widgets (Notification Centre, layer −2147483601, behind every app) [E]. A hit test that counted the pointer would find it on top of every point the helper had just moved it to, so Targeting skips that one layer, and counts every other window, the menu bar included (failing closed) [E: ClickMethodsTests]. **2026-09-29 (the review's finding 18):** only the Window Server's own window there, and only pointer-sized (≤ 256 pt a side), is skipped; any other process can open a window at kCGCursorWindowLevel [E: the review's throwaway probe], and it now covers the point [E: ClickMethodsTests]. The Window Server is read from the kernel, no grant: a read-only probe found exactly one process whose executable (`proc_pidpath`) ends in `/WindowServer` — `/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer`, uid 88, `_windowserver`'s (`sysctl KERN_PROC_PID`, `getpwnam`) —, the owner of the layer-24 menu bar window, among 1 084 pids, in 0.14 s for the whole scan [E]; the helper scans once and keeps the pid. The rebuilt, signed dev helper then answered the negative probe as before — `hitTest` off a display, on a Stop pill and at nine points of the front window, every input method `no_accessibility` [E]. |
| C-b | The negative probe against the rebuilt dev helper, which holds no Accessibility (`status.accessibility` and `status.postEvents` `denied`, preflights). | `click`, `drag`, `scroll`, `elementAt` and `focused` — each aimed at a point on no display, for an app that isn't there — all answered **`no_accessibility`** [E]; no prompt appeared, and nothing on that path can raise one [E: SourceRulesTests]. The gate answers an Accessibility method before it reads the peer's standing or the request (so the flagged probe gets `no_accessibility`, not `not_authorized`), and Input.swift checks the preflights again before it makes any event [E: ClickMethodsTests, SourceRulesTests]. The probe sends these only while `status.accessibility` is `denied`. |
| C-c | `hitTest`, `activity` and the owner watch with no grant (the probe). | `hitTest` at a point on no display: `offDisplay`; inside a Stop pill set with `setOverlays`: `stopBar` [E]. At nine points inside the frontmost window of the apps the helper may list: in one run all nine hits were a never-listed app's window lying over it (System Settings), which the read-only stack listing confirmed; in a later run, with nothing over it, all nine were that very window [E]. `activity` read the HID state (`source: 'hid'`: a flagged peer's owner watch makes no tap), and `watch {owner: true}` sent its first `owner` reading [E]. |
| C-d | Events constructed in `swift test` (never posted). | A `.privateState` source's `CGEvent(mouseEventSource:…)` and `CGEvent(scrollWheelEvent2Source: units: .line…)` read back what was set on them: `eventSourceUserData` 0x4D55584343, `mouseEventClickState` 1 and 2, button number 2 for the middle button, the modifier flags, line deltas (wheel 1 = −dy, wheel 2 = −dx) and `scrollWheelEventIsContinuous` 0 [E: ClickMethodsTests]. |
| C-e | An app's own menus (the owner's decision of 2026-09-28: "Let's allow the menu clicks please"), 2026-09-28, same machine, no grant, no prompt: AppKit's and FinderKit's own strings read with `plutil` (read-only, system frameworks), `npm run test:helper`, `npm run helper:dev`, then `npm run helper:probe -- --negative`. | AppKit's `Services.loctable` holds the key "Services" in **44 locales, 31 distinct strings** ("Services", "Dienste", "Servizi", "サービス", "服务", …) [E]; FinderKit's `LocalizableMerged.loctable` key `N270` is "Quick Actions" in **35 distinct strings** [E]. Both lists are built into the helper (HelperCore MenuRules) and main (`@shared/computer`), and the helper also reads AppKit's table at run time (`Menus.refusedKeys`) [E: MenuRulesTests reads this Mac's copy: nothing outside the built-in list]. The rebuilt dev helper lists `menuList` and `menuChoose` in `hello.features`, and — holding no Accessibility (`status.accessibility`/`postEvents` `denied`) — answers both **`no_accessibility`** for an app that isn't there [E]: the gate refuses before the request is read, so nothing is read, pressed or prompted [E: MenuRulesTests, SourceRulesTests]. The on-screen window list read again the same day by a throwaway read-only tool (no grant, no prompt) held, between layers 20 and 30, only **Window Server's menu bar at layer 24**, the display's width × 30 pt: the status items and menu extras on it (the clock, Control Center) were **not listed as windows of their own** [E] — they are drawn into that strip, so a pointer click there hits layer 24. Apps' own status items may still be windows at kCGStatusWindowLevel (25) on other set-ups [I: CGWindowLevel.h]; the hit test treats both layers as `menu_bar` [E: MenuRulesTests]. |

**Phase C, to verify live** (each needs the owner to grant Accessibility to the helper — the only grant it asks for, from MuxCode's own
button — and, for the dev helper, to take it away afterwards; plan §8.4 C1–C3, written out for the standalone helper and the compact
overlay in `designs/exports/computer-control-manual-checklist.md` C1–C3; everything below is covered against the fake helper by
`click.test.ts` and journey 27, which post nothing):
- whether the tag set on a posted event still reaches the helper's own listen-only tap, so its clicks are not counted as the owner's
  (C1) [I: `eventSourceUserData` survives within a process; across the HID tap is unmeasured];
- whether `CGPreflightPostEventAccess` reads granted once Accessibility is (the helper requires both before it posts; `status.postEvents`
  shows it) [I] — **measured 2026-09-29: it does, but only in a helper process started after the grant** (below, "A grant while the
  helper runs");
- whether events posted at the HID level reset the HID state's idle times and its button state — why the owner's mouse is timed by the
  tap, not the HID state, once the helper can post [I]; the tap's reading before it has seen an owner event is the HID state's idle
  time when it started plus the time since, and a watch asked again keeps the tap (the review's finding 22) [E: ClickMethodsTests] —
  live: two clicks of Claude's a second apart right after it takes the Mac, the second one not held "Paused — you're using the Mac"
  while the owner's hands are off (checklist C2b.9) [I];
- that the Accessibility prompt names the helper, and only the helper is listed under Accessibility (as B1 for Screen Recording) — raised
  from MuxCode's own "Grant Accessibility to the helper" (the card, Settings, setup), the one path that asks (C1);
- that the paused overlay's held target (a 20 px ring and a one-line label, click-through) sits over the exact point on a Retina display,
  and a click of the owner's on it reaches the app beneath, not the overlay (C1);
- a click, a double click, a right click, a drag and a scroll in a scratch TextEdit document land where the hit test said, the pointer
  moved there; the scroll's direction (positive `dy` down) with natural scrolling on and off [I: wheel 1 positive is up];
- refusals: a point under another app, on MuxCode's own window, on the Stop pill; `stale` after the window moved (C2);
- `elementAt`'s label for a button, none for a password field; an unresponsive app held to the 0.5 s messaging timeout;
- the listen-only tap with its gesture types (18, 29–31) created with Accessibility and no prompt; trackpad gestures counted as the owner's;
- the patch's hash stable on an unchanged screen and changed by a moved window — whether ScreenCaptureKit's pixels repeat bit for bit [I];
- `kill -9` of the helper during a held click or a drag: no button left down, main's `HELPER_RESTARTED`, nothing replayed, and the row
  reads "Not done: the computer helper restarted" (C3);
- an orderly exit during a drag (the review's finding 21): Settings' Restart of the helper, or quitting MuxCode, while Claude drags a
  scratch file — the helper's exit stops the drag and posts its tagged release before it ends (`ActionLane.cancelAndDrain`, at most
  0.6 s; 1.5 s since the re-review, which lets a drag go where it started — see below) [E: ActionLaneTests, no event posted]; that the release reaches the target (no file left following the pointer), and whether
  the relaunched helper then reads the button up [I] (checklist C3.3);
- the release helper with the packaged, fuse-closed MuxCode: `status.fuses` `closed`, input accepted (and refused with the dev Electron);
- the pointer's window (C-a) at Accessibility's largest pointer size and while "shake to locate" enlarges it: whether it stays within
  `Targeting.maxPointerSide` (256 pt a side) — a bigger one covers the point, and a click there is refused until it shrinks — and that
  its owner is the Window Server the helper finds (a click would otherwise be refused wherever the pointer already is) [I];
- that MuxCode's overlay windows are owned by main's own process (the peer the helper verified), so the helper still skips them [I:
  Electron's windows live in its browser process];
- how long the Accessibility walk of a real context menu's item takes (TextEdit, Finder, a browser): a check that reads one must end
  within `Targeting.maxCheckMs` (300 ms) of its window list, and one that doesn't is refused `stale` [I: a few reads to a responsive
  app take milliseconds];
- the looks again while an action goes (the review's finding 8): a double click in TextEdit still selects a word — the check before its
  second press must not push the two presses past the double-click interval [I: a few ms against 100 ms of pauses]; a drag of a
  window by its title bar ends where asked (its drop is the dragged window's, moved there: `draggedWindow`); a file dragged onto a Finder folder drops — **who owns
  the drag's image window and at which layer** (the drop's check looks past a window at layer 500 of the target's or the Window
  Server's; anyone else's there refuses the drop, and every such drag would be taken back) [I]; and a drop point covered on purpose
  (a window of another app raised over it mid-drag) is taken back: the file is back where it was, nothing dropped [I];
- the helper's own reading of the owner right before an action's first event (the review's finding 20): an owner who moves the mouse
  the instant a held click is released gets "Not done: you started using the Mac just before it went", and the pointer is not moved;
  and a click right after the helper's previous one is not refused by it (the tap ignores the helper's tagged events — C1 above; with
  the HID state instead, main's hold reads the same and holds first) [I] (checklist C2b).

**A grant while the helper runs (the owner's Mac, macOS 27, 2026-09-29; tccd's own log, read-only, of the release helper)** [E]. The
release helper (pid 81531) started at 11:26:00 and preflighted ListenEvent 0, ScreenCapture 2, Accessibility 0 and PostEvent 0 (tccd's
auth values: 0 denied, 2 allowed). The owner switched it on under Accessibility at 11:26:12; from then on tccd saw the running helper
read **only kTCCServiceAccessibility** (2, at 11:26:12 and at 11:26:32) and **never PostEvent or ListenEvent again**, though main read
its `status` (with `postEvents`) every second and before each click: `CGPreflightPostEventAccess` answers from the process's first
reading and is never asked of tccd again (the same, by the log, for `CGPreflightListenEventAccess`), while `AXIsProcessTrusted` follows
the grant. So `status.postEvents` stayed `denied`, main's `ComputerState.click` stayed `accessibility` and setup read "Waiting for you";
Input.swift, which checks both, would have refused every click `no_accessibility`; and an owner watch begun before the grant had made no
mouse tap. After a SIGTERM and a relaunch (pid 92385) the new process read ListenEvent 2, ScreenCapture 2, Accessibility 2 and PostEvent
2. **The fix** (ARCHITECTURE §5.21 "Clicking: main's side", §9.46): the helper takes its own Accessibility reading at launch, before the
server listens, notes every later one (the gate's on each request, the tcc poll's each second), and says `relaunch: true` in `status`
and in the `tcc` event once Accessibility is granted and it has read it denied at any look since its launch (HelperCore `GrantHistory`;
a relaunched helper, granted from its launch on, never says it, so a relaunch never loops); main then relaunches it through the start
loop — `quit`, the old process gone, verified, LaunchServices, peercheck, hello — never again within 10 s, reads its status at once,
and asks it again for its watches (the windows, the owner and its tap, the Esc key) and the overlays' layout. Nothing on that path asks
macOS for anything: preflights only, and the launch every helper has. Tested against the fake helper, whose `grantsAtLaunch` world
models the per-process reading (`click.test.ts`, `helperClient.test.ts`, journey 27) and by `GrantRulesTests` and `SourceRulesTests`;
live, the checklist's C1.2 [I until run]: right after the switch, without reopening anything, clicking is ready within a few seconds.
**The review of that fix (2026-09-30, against the fake; ARCHITECTURE §9.47)** [E: tests]: while main's relaunch runs, the permission
reading stands (setup's Screen Recording card no longer reads Off for the length of it), a restart pressed meanwhile ("Reopen the
helper") ends ready, a relaunch asked for while a stop waits for `quit` (or the helper going away then) brings nothing back, and an ask
the 10 s gap refused is asked for again once it has passed when main saw that helper read Accessibility off since its launch — the
owner switched it off and on again during the relaunch — since the `tcc` event comes only on a change. **The review of §9.47
(2026-09-30, §9.48)** [E: tests]: the Esc watch is no longer asked of the helper about to be quit for the grant — its answer, which
came after the relaunch began, put the pill's "esc esc" on while no helper watched Esc, and the old process would have made a keyboard
tap with its launch's listening reading (whether such a tap raises the Input Monitoring prompt was never tested [I]; none is made now)
—, no Esc answer of a helper that has gone since is taken, and an overlay whose helper ends off or failed no longer reads
"Reconnecting…"; a new helper that read Accessibility denied at its launch alone (switched off during the relaunch and on again before
main's first status read: its `tcc` watch starts granted and says nothing) says so in `status.deniedSinceLaunch` (HelperCore
`GrantHistory`), and its ask the gap refused is asked again once the gap has passed — a helper that asks though it read the grant from
its launch on is still left alone; and "Reopen the helper" or Remove pressed as a grant lands audits no relaunch that never ran.

**Which window made a picture stale (the owner's Mac, 2026-09-29, the audit log at 12:05:31)** [E]: a click was refused `STALE_SHOT ·
click (x, y)` with no more said, right after the owner typed into TextEdit; nothing visibly moved, and the document's title became
"Untitled — Edited" (no check reads a title: frames, ids and layers only). A transient window of TextEdit's — a completion list, a
correction bubble, a tooltip — may have come and gone [I]: the refusal named nothing, so neither which check refused (main's look at the
picture, main's hit test, the helper's look) nor which window can be told now. What the code counted [E: source]: a shot lists every
on-screen window of its apps on the display at an app content layer, 0–19 and 101 (Capture.swift, `Geometry.isAppContentLayer`), so a
completion list, a popover, a floating panel and an open menu are among the picture's windows; `shotStale` refused as soon as any of
them was not on screen where the picture had it, before any point was looked at; and at the points main's `judgePoint` and the helper's
`Targeting.judge` (`expect.windows`, `expect.front`) require the very window the picture showed in front there, with its id and frame,
so a window at none of the points has no bearing on where an event lands or which window takes it. **Decided** (ARCHITECTURE §5.21 step
3, §9.46): every STALE_SHOT names the app and how its window changed — closed or left the screen, moved, changed size, one the picture
didn't show on top at the point, one raised over the window it showed there, no longer at the point; the helper's own `stale` says the
same in `e.data.change`, and 'changing' or 'slow' for its reads — in the model's answer and the owner's audit (which adds at the point
or elsewhere, the size and the layer), never a title or anything in the window; and a **passing** window — at none of the action's
points (where the picture showed it or where it is now, within 1 pt), and small (each side at most 400 pt) or above the normal layer —
no longer makes the picture stale. The checks at the points are unchanged. **Residual:** such a window's coming or going can change
what the target shows at the point without moving any window (a popover whose close commits a value, a panel whose change re-lays out
the document) — as any change inside a window can, which no frame check sees (only a held action's patch hash does); a small document
window (a calculator, a mini player) moving away from the points no longer makes the picture old; a window between a drag's two ends,
not at either, is not looked at; and a stale refusal from an older helper, which sends no `change`, still reads as before. Next time the
audit line says which window it was (the checklist's C2.5). **The review (2026-09-30, §9.47):** the helper's 'changing' and 'slow'
name the app acted on — its menu or page is what changed —, never the app of what `e.data.hit` finds after the second look (only the
desktop, where a closed context menu had stood, gave the bare STALE_SHOT again; another app's window there was named instead); and a
passing window that comes or goes while an action is held for the owner leaves the picture standing too (the hold looks with the
action's points) — when the owner is active in another app than the target: typing into the target itself (TextEdit, the live case)
ends the hold "the user used TextEdit" whatever the windows did (hold.ts `target`), and the 12:05:31 refusal was a plain STALE_SHOT,
never held. **The review of §9.47 (2026-09-30, §9.48)** [E: tests]: a held action refused for the picture's windows names the window
in the audit too ("not done: the windows changed while it waited · a window of TextEdit closed or left the screen, at the point · 180 ×
24 pt, layer 101"); and the held action's patch is only the 96 pt square around each point with only the target's windows drawn
(Capture.capturePatch) [E: source], so a passing window of the target's own that goes away from the square leaves a held click
standing as well — the fake's patch hashed every window of the target's until then, which made that case untestable; it now hashes
only the windows reaching into its square.

**An app's own menus, to verify live** (C-e; the same grant; checklist C4; everything below is covered against the fake helper by
`menu.test.ts` and journey 27b, which press nothing):
- `menuList` of TextEdit's menu bar lists its menus without the Apple menu, and File's items as the app shows them (titles, the check
  mark, the submenus, disabled items); how many items a menu an app fills only when it opens (Open Recent, a Window menu) lists closed,
  and whether the AXPress a choice uses to open such a menu returns while the app tracks it (a press that doesn't answer in time is
  still followed by a look for the menu, so Menu.swift can AXCancel it; a menu it can't find again would stay open until Esc);
- `menuChoose ["File", "New"]` in TextEdit: AXPress on an item of a closed menu performs it — for the frontmost app, and for an app in the
  background (does it come forward? does its menu bar need to be the one shown?) [I: Cocoa performs the item's action];
- whether AXEnabled of an item in a menu that was never opened is current (NSMenu validates items when a menu opens) [I];
- an item that opens a dialog (File › Export as PDF…): whether AXPress returns at once or blocks until the 0.5 s messaging timeout
  (`confirmed: false`), and that the dialog appears;
- an unresponsive app held to the 0.5 s messaging timeout per element and the 3 s watchdog (`timeout`), the helper still answering pings;
- the localized "Services" of the running language matched in a real app menu (a second language in System Settings › Language & Region);
- a context menu from a right click: its window at the pop-up menu layer (101), owned by the app, in the next screenshot; a click on
  "Copy" lands; a click on an item of its Services submenu, or on the Apple menu the owner opened, is refused; `AXUIElementCopyElementAtPosition`
  over an open menu returns the item (not the menu) [I]; a context menu's root AXMenu has no menu item or menu bar item above it, and an
  open menu bar menu's items reach their AXMenuBarItem through AXParent (a menu bar menu whose place can't be read is refused,
  `menu_unreadable`, since it could be the Apple menu) [I]; **how a context menu's root answers AXParent** — kAXErrorNoValue or
  kAXErrorAttributeUnsupported, or the application element, are the top the walk accepts (`MenuRules.readPoint`, the review's finding
  12); any other answer (an error, another element with nothing above it) refuses every click in a context menu, `menu_unreadable`, and
  would need the rule widened [I]; and that a read which times out partway up (an app busy while its menu is open) is refused, not taken
  for a context menu's item (checklist C4.8); who owns the window of a menu bar menu the owner opened (checklist C4.7);
- inline service items at the top of a text context menu (e.g. "Search With Google") — not identifiable through Accessibility today, so
  refused by the services' own names (the review's finding 13: `ServiceNames` from pbs's services cache
  `~/Library/Caches/com.apple.nsservicescache.plist`, whose "ServicesCache" holds each provider's NSServices and `loc_to_menu_strings`
  in the owner's languages [E: read-only on this Mac, 35 providers, 2026-09-29], the workflows in the two Services folders, and Script
  Editor's and Terminal's built in): that an inline item's AXTitle is the name the cache holds (the part after the last "/") [I]; that a
  Services submenu an app titles in its own language sits in the app menu (the menu bar's second) [I]; which of the owner's apps have an
  item of their own that bears a service's name and is now refused ("Show in Finder") [I] (checklist C4.4); Finder's preview-pane Quick
  Action buttons are not refused (not a menu) [E: by construction];
- a pointer click on the menu bar and on a status item: `menu_bar`, nothing posted.

**Password managers inside a browser, to verify live** (the review's finding 15; the same grant; checklist C5; everything below is covered
against the fake helper by `click.test.ts` and `menu.test.ts`, which post nothing, and the rules by `PageRulesTests` [E]):
- that `AXUIElementCopyElementAtPosition` over a page in Chrome, Safari and Firefox answers an element whose parents reach an AXWebArea
  and the window, with the helper holding only Accessibility — Chrome builds its web content's accessibility only once an assistive
  app asks, so the first read may answer less: a click refused "MuxCode couldn't read that part of the browser" on every page means the
  walk never reaches a top (record which browser) [I];
- that a web area's AXURL is the page's address (a CFURL) in each browser, and an extension's pop-up's is `chrome-extension://…`,
  `safari-web-extension://…`, `moz-extension://…` [I: WebKit and Chromium expose AXURL on AXWebArea]; that a password manager's frame
  inside a page (an inline autofill menu) is a web area of its own with the extension's address, or only part of the page's [I];
- how long the walk takes on a deep page (a web mail, a large spreadsheet): a check that reads one must end within `Targeting.maxCheckMs`
  (300 ms) of its window list, else `stale` [I: a few hundred reads of an answering app take milliseconds]; and a drag within a page
  (a slider, a list item): its press reads both ends' pages, its drop none [E: SourceRulesTests] — that it drops [I];
- the toolbar button of an installed password manager (1Password, Bitwarden): its AXTitle or AXDescription names it, so a click on it is
  refused [I]; and which process owns a Safari app extension's pop-up (the extension's own, which the never list may name) [I];
- that the browser's own password pages (chrome://password-manager, about:logins) are refused, and that other pages and the browser's
  own settings still click.

**The model's image budget** (the review's finding 6, 2026-09-29; no grant, nothing run against a model): Claude sees an image in
28 × 28 px patches, one visual token each, ⌈w / 28⌉ · ⌈h / 28⌉; a model's budget is 1568 px on an edge and 1568 tokens on the standard
tier (every model before Claude 4.7: Haiku 4.5, Sonnet 4.6, Opus 4.6 and older) and 2576 px and 4784 tokens on the high-resolution tier
(Claude 4.7 and later); an image over it is shrunk, keeping its aspect, to the largest size within both, and **the model answers in the
shrunk image's pixels**; only an image returned to the API's own computer-use and browser-use toolsets is refused instead of shrunk,
not an MCP tool's result [E: platform.claude.com build-with-claude/vision and vision-coordinates, read 2026-09-29]. The pinned CLI
passes an MCP image on as it is up to 2000 × 2000 px (`maxWidth:2000,maxHeight:2000,maxBase64Size:5242880`, for every model it knows) and
its own computer use fits screenshots client-side to `pxPerToken:28,maxTargetPx:1568,maxTargetTokens:1568` [E: strings of
node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude, 2.1.280; **re-read on 2.1.284, 2026-09-30** [S]: both strings are
unchanged, the MCP call's limits come from the baked catalog's `image_limits` (2000 × 2000 on the ten entries that set one,
`claude-sonnet-5-5` included) else that default, and the served model-picker catalog's snake_case `runtime.image_limits` (1568 or 2576 px
per model) is parsed but read by no image path]. So a shot within 1568 px and 1568 tokens reaches every model as it
was taken, and MuxCode sizes every shot so (`SHOT_MAX_TOKENS`, the helper's `Geometry.fit`); a 1372 px edge alone fits a whole display
(1372 × 891 = 1568 tokens) but not a squarer window (1372 × 983 = 1764, shrunk to 1290 × 924 for Haiku 4.5, a click 850 pt in about 50 pt
short). To verify live: with Haiku 4.5 on a window about 900 × 650 pt, a click on a named button near the window's right edge lands
on it (checklist C6.1) [I].

**Main's rails, to verify live** (the review's findings 5, 6, 7, 11 and 16; the same grant; checklist C6; everything below is covered
against the fake helper by `click.test.ts`, `viewOnly.test.ts` and `overlay.test.ts`, which post nothing):
- the owner's pointer resting on the Stop pill while Claude works (the review's finding 7): the next action waits, the chip and the pill
  read Paused, the card stays open under the pointer, and nothing is clicked until the pointer leaves; a click Claude aims at the open
  card's area (up to 360 × 64 pt left of and above the pill's corner) is refused "under the Stop button" [E: fake]; how long the overlay
  page's pointer report takes to reach main — the helper refuses the open card only once main has told it, and an owner who moved onto
  the pill in that time is read by the helper's own look right before the first event [I] (checklist C6.2); with two displays, the pill
  moving to the other display while the pointer is on it leaves the first display's apps taking the owner's clicks (C6.3) [I: the page
  drops the pill without a mouseleave];
- the double Esc armed on the first turn that clicks after "Grant Accessibility to the helper" was pressed mid-session (the review's
  finding 16: main's status read and the helper's `tcc` event race, a second apart) — Esc Esc stops that turn (C6.4) [E: fake, either
  order];
- the image budget: a click with Haiku 4.5 on a window about 900 × 650 pt (C6.1, above) [I];
- two sessions at once (the review's findings 5 and 11): one clicking and then polling with screenshots and waits for over a minute
  keeps the Mac (the other gets "Another MuxCode session is using the computer right now"); Stop on the viewing one's chip while the
  other drags a scratch file: the drag completes (C6.5) [E: fake].

**The review's main-side findings 5, 6, 7, 11 and 16, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 166 tests;
`npm run helper:dev`; `npm run helper:probe -- --negative`): only finding 6 touched the helper — `screenshot` takes `maxTokens`
(HelperCore `Geometry.fit`) — and the rebuilt, signed dev helper answered the negative probe as before: hello with the same features,
`hitTest` (the Stop pill set with `setOverlays` still `stopBar`), `activity` from the HID state, a stranger refused, a helper started the
wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`, `menuList` and `menuChoose` all `no_accessibility` [E]. The
probe never asks for a screenshot (no grant), so a budget-fitted capture is the checklist's (C6.1).

**The review's helper-side findings 12, 13, 15, 21 and 22, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 164
tests; `npm run helper:dev`; `npm run helper:probe -- --negative`): the rebuilt, signed dev helper — its menu walk now refusing a walk a
failed read cut short, its services known by name, its browser pages read before a click, its exit draining the input, its owner tap
kept across a watch asked again — answered the negative probe as before: hello with the same features, `hitTest`, `activity` from the
HID state, a stranger refused, a helper started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`,
`menuList` and `menuChoose` all `no_accessibility` [E]. At launch it reads the services' names from pbs's cache in ~/Library/Caches and
the two Services folders (no symbolic link followed), none of them a folder a privacy prompt guards [E: SourceRulesTests]; its `quit`
answered and it exited [E].

**The owner's rail, to verify live** (the review's findings 10 and 19; the same grant; checklist C7.1–C7.2; everything below is covered
against the fake helper by `hold.test.ts`, `click.test.ts` and `menu.test.ts`, which post nothing):
- a held action is not done when the owner used the app it is for while it waited — that app in front at any reading at which they
  were active, even with the same app in front at both ends — (C7.1: in a scratch Finder window, a held "File › New Folder" while you
  select another scratch file there → "Not done: you used Finder while the menu choice waited") [E: fake]; a menu choice is not done
  either when the app's own windows changed meanwhile (ids, frames, order, titles: a window closed with its button, another folder)
  [E: fake]; a held drag between two scratch Finder windows is not done when you scroll the destination while it waits — both ends'
  pixels are hashed (C7.2) [E: fake];
- what the rail can't see, left as it is: the owner's readings are 250 ms apart, so a visit to the target app shorter than that
  between two readings is missed [I]; working in a background window of the target without bringing it to the front (⌘-click, a
  scroll) is seen only as a change of its windows (a menu choice) or of the pixels around the points (a pointer action) [I]; an action
  that was never held — the owner idle for 2 s before the call — is not checked against what the owner did earlier, by design (plan
  §5.3 step 8) [E: code].

**Finder opening what it shows, to verify live** (the review's finding 14; the same grant; checklist C7.3–C7.4; the rules are covered by
HelperCore `FinderRulesTests` on fixture element trees and addresses, the wiring by `SourceRulesTests`, main's answers by `click.test.ts`
against the fake helper — nothing posted, no file read):
- whether Finder names each item's address (AXURL) on the item or an element above the one under the point, in its icon, list, column
  and gallery views and its sidebar, as `FinderRules.readPoint` expects: a double-click on a scratch folder opens it in every view; a
  view that names none refuses its double-clicks `FINDER_UNREADABLE` (failing closed) [I];
- **what Finder's views answer for their own empty area** (the re-review): `FinderRules.readPoint` lets a drop or a double-click go on
  a view's own area with no address — the AXOutline, AXList, AXBrowser, AXTable or AXGrid itself under the point, with only scroll
  areas, split groups and other views above it — and refuses everything else with no address (a group inside a view, a toolbar's
  button, a tab, a role it doesn't know): a scratch file dropped onto an empty spot of another Finder window moves there in the icon,
  list, column and gallery views; a view whose empty area answers otherwise (a group, say) refuses it `FINDER_UNREADABLE` (failing
  closed) — record the role chain [I]; and a file dropped onto an app the owner put in Finder's toolbar is refused, whatever the
  button names [E: FinderRulesTests; I: live];
- whether a folder's address ends in "/" (NSURL's directory form): FinderRules takes a file address with no extension that doesn't
  for a possible executable and refuses it (`program`) [I];
- a double-click on a scratch `.command` file or on an app in /Applications, and a drop of a scratch file onto an app's icon, are
  refused `OPENS_ITEM` with nothing launched; a scratch PDF opens in Preview [E: FinderRulesTests, fake; I: live];
- **an internet location file is a program** (the final review): on this Mac `UTType(filenameExtension:)` types .inetloc, .afploc,
  .ftploc, .mailloc, .newsloc and .fileloc `com.apple.*-internet-location` → `com.apple.internet-location` → `public.stored-url`, .webloc
  the same (Safari its default app), .url `com.microsoft.internet-shortcut` → `public.stored-url` (Safari), .webbookmark
  `com.apple.safari.bookmark` [E: type lookups only, no file made or opened]; Finder opens such a file by handing the address inside to
  its scheme's handler, so FinderRules refuses them all as `program`, by extension and by type [E: FinderRulesTests]; a double-click on
  a scratch `.webloc` (a web address dragged from Safari's address bar into the scratch folder) is refused `OPENS_ITEM` and nothing
  opens [I: live, checklist C7.3];
- no prompt: the helper decides from the address alone — the extension, `UTType(filenameExtension:)` and its supertypes, and
  `NSWorkspace.urlForApplication(toOpen:)` for that type (Opening.swift, which `SourceRulesTests` holds to touching no file) — so items
  in ~/Desktop, ~/Documents or ~/Downloads raise no "access files" prompt for the helper [E: source scan; I: live]; the default app's
  bundle id comes from a running copy or its Info.plist in a standard place only (`Apps.bundleId`; the re-review: `Bundle(url:)` on an
  opener kept in ~/Downloads or on an external volume would have read it there), and a document whose default app sits elsewhere and
  isn't running is refused `FINDER_UNREADABLE` [E: source scan; I: live — checklist C8.5];
- **the item read again right before the press or release that opens it** (the final review; `FinderRules.lookAgain` within 300 ms,
  `AX.finderLookAgain`): a double click's first click can bring another item under the point — in column view, a folder in the
  rightmost column opens its contents in a new column and, in a narrow window, the browser scrolls left under the fixed point; a
  gallery's strip scrolls towards what was clicked — so the second press goes only on the very item the first read found [E:
  FinderRulesTests, InputRunTests, fake: `CHANGED_MIDWAY`]. Whether Finder's column view in a narrow window moves within the 100 ms
  between the two presses at all (a double-click on the rightmost column's folder: opened, or cut short "the screen changed partway
  through") [I]; the second read takes at most 300 ms, so the presses stay within the double-click interval (a very fast "Double-click
  speed" could part them: two single clicks, nothing opened) [I]. **The second read is two reads 20 ms apart, each with the item's
  place** (the final review's re-check: one read found the item only slightly moved by a scroll the first click set off, the address
  matched, and the neighbour could come under the point before the press): the frame (AXPosition, AXSize) of the element that names
  the address, and two reads that disagree — another address, or the same one moved by more than 1 pt — are `moved`, a second press
  refused and a drop taken back [E: FinderRulesTests, fake]. To verify live: that Finder's elements that name an address answer
  AXPosition and AXSize in every view (one that doesn't refuses its double-clicks and drops `FINDER_UNREADABLE` before anything
  moves) [I]; that Accessibility reports a scroll's frames as it goes rather than only its end (if only its end, a click lands where
  the view already is, and the race is moot) [I]; and that an item's frame holds still once selected — a long name in icon view shows
  in full when selected, and if the element that names the address grows with it between the two reads, the double-click is cut
  short "the screen changed partway through" (checklist C8.10) [I];
- **an alias or a symbolic link** (the final review): FinderRules decides from the address Finder names, and a link is an item with
  its own name — whether Finder's AXURL for a symlink or a Finder alias names the link itself or what it points to is not known [I:
  needs the grant]. A symlink named `Notes.pdf` in a scratch folder pointing to `/System/Applications/Calculator.app`, and a Finder
  alias of Calculator renamed `Report.pdf`: a double-click refused `OPENS_ITEM` means Finder names the target; Calculator opening
  means it names the link (checklist C8.11). Launch Services asked about such a URL (`urlForApplication(toOpen:)`) resolves the link
  and names the target's app [E: a symlink `Report.pdf` in /tmp to Calculator.app — its extension still `pdf` — got Calculator.app;
  a query only, nothing opened], but it reads the item to do so, as `lstat` or
  Spotlight would, and in Downloads, Desktop or Documents that could raise the helper's files-and-folders prompt, so the helper never
  asks; left as it is, and said to the model (an alias or a link — Finder's small arrow on its icon — opens what it points to) [E: code];
- **another file manager opens what it shows too** (the final review's re-check): ForkLift, Path Finder, Commander One, QSpace, Marta
  and Nimble Commander launch an app, run a `.command` in Terminal or open a `.webloc` on a double-click, as Finder does, and nothing
  read them: a card grant (no ceiling, no warning) was enough. Now `FinderRules.applies` covers `@shared/computer`'s `FILE_MANAGERS`
  and `FILE_MANAGER_PREFIXES` (bundle ids from the vendors' own pages and app catalogues: `com.binarynights.ForkLift` and
  `…ForkLift-3`, `com.cocoatech.PathFinder`, `com.eltima.cmd1` and `…cmd1.pro.mas`, `com.jinghaoshe.qspace` and `….pro`,
  `org.yanex.marta`, `info.filesmanager.Files` and `…files-pro`; none is installed on this Mac, so no bundle was read), their card
  warns "Can read, write or open any file, apps included", and `double_click`'s and `drag`'s descriptions name them (the instructions did, until the CLI's cut moved them there: TF 5.14) [E: FinderRulesTests, fake, click.test.ts].
  Their layout is not Finder's, so a group is an item wherever it is and only a view's own area and scroll or split layout count as no
  item [E: FinderRulesTests]. To verify live, only on a Mac that has one (not this one): whether it names its items' addresses (AXURL)
  as Finder does — if not, every double-click and drop on an item there is refused `FINDER_UNREADABLE` ("couldn't read the item at
  that point in ForkLift"), failing closed [I]; a double-click on a scratch folder opens it, on a scratch `.command` is refused [I];
- left as it is, and said to the model in the instructions ("never open an app, a script, an installer or another program from
  Finder or another file manager…"): launchers (Raycast, Alfred, Spotlight's own results) whose whole purpose is opening apps, once
  granted — the owner's decision on full control accepts any app that isn't never-listed; a single click on an app the owner put in Finder's sidebar or toolbar; File › Open and Open With, through the menu tool or
  a context menu; ⌘O and ⌘↓ once keys exist; a document whose type Launch Services would tell from its contents rather than its
  extension [I].

**The re-review of the review's fixes, to verify live** (the same grant; checklist C8; the rules are covered by HelperCore
`InputRunTests` and `ActionLaneTests` with fakes, main's answers by `click.test.ts` against the fake helper — nothing posted):
- **a drag is let go only at its checked drop or where it started** (`InputRun.letGo`): a Stop (double Esc, the pill), a take-back or the
  helper's exit mid-drag moves the pointer straight back to the drag's start in one event and releases there once that point is looked
  at again — never on the unchecked path between the two ends. Whether Finder (and a browser, a text view) takes one `leftMouseDragged`
  jump back to the start plus a release there as no drop, the file where it was [I: AppKit's drag session follows the last dragged
  event] — **only while the item under the start is still the one the drag started on** (the final review's re-check: the drag itself
  can move another item under the start — a list autoscrolling under a drop point near its edge moves every row, a folder
  spring-loading while the drag hovered opens in the window — and a release on it moves the file into that folder or opens it with
  that app, which was answered "taken back"). So in Finder the start is read before the first event (only one that can't be read is
  refused, `FINDER_UNREADABLE` "…the item the drag starts on…" — an item or a control with no address among it, a toolbar's button, a
  tab, a sidebar row Finder names no address for, an icon or a row inside a view with none, since a second read there is `unknown`
  every time and no take-back could be held to it [E: FinderRulesTests]; **changed by the fourth review**: the window's own chrome
  outside any view — the toolbar's own area, the title straight under the window, a scroll bar or its knob, a split view's divider, the
  status bar's slider, with only layout up to the window — was refused too, leaving no drag that moves a Finder window; it carries no
  file, so it now starts, held to the window alone where it lets go (`FinderRead.chrome`, `heldAtStart`) [E: FinderRulesTests,
  SourceRulesTests]; **changed by the fifth review**: its drop was still read as a file's, and the window's chrome there — the toolbar
  a window is moved along, the bar a knob runs along, a slider's track — names no address, so it was refused `unreadable` before
  anything moved, and a Finder window moved sideways by its toolbar still was; now the start is read before the drop, and a drag from
  chrome may end on chrome (`FinderRules.refusal`'s `from`), anything else at its drop judged as any drop's — an app's icon, a program,
  a toolbar's button, an item with no address, refused — since a press on the title may yet take the window's own folder (Finder
  shows the folder's proxy icon by the title when the pointer is over it, and dragging that icon drags the folder [I]) [E:
  FinderRulesTests, SourceRulesTests]; **changed by the sixth review**: that reason is the title's alone, and a drag from other
  chrome — the toolbar's empty area, a scroll bar or its knob, a divider, a slider — carries nothing while what it pressed moves with
  the pointer, so its end read before the move is not what the release is over: a window moved sideways along its toolbar was refused
  over the view switcher or the search field, a sidebar widened by its divider over an app's icon. Now from such chrome anything a
  complete read found goes before the first event, and why a drop there would be refused is held to the drop's look: the window's
  own chrome under the pointer in both second reads goes, anything else (`unmoved`) is taken back, so a divider at the end of its
  travel, a window the screen held back, or a press that took the folder after all never lets go over the refused item
  (`FinderRules.chromeHold`, `FinderRead.title`) [E: FinderRulesTests, SourceRulesTests]; to verify live (checklist C8.12): that
  Accessibility, read at the drop point right after the moves, answers the moved window's toolbar (or the divider) under the pointer
  — if it answers what lay there before the window moved, such a drag is taken back ("…taken back") [I]; whether a Finder window can still be dragged by its frame — Accessibility answering the window
  itself there —, whether its toolbar's empty area and its title answer AXToolbar and an AXStaticText straight under the window (then
  they drag it) or something else (then refused), and whether the proxy icon shows in Accessibility as its own element (then a press
  on it is no chrome) or not, is to verify live [I]), and read again, as two reads a moment apart, right before the release
  there: the very item, holding still, goes (or, where the drag started on no item, no item still); anything else is waited out like a
  window over the start and released there all the same once the wait is up, answered `dropCovered` with `droppedOnItem` ("…another
  item had come under that point, or none was there any more… may have been moved into that item or the folder shown, or opened with
  it" since the fourth review; the owner's row and log "…over another item or the folder shown there" since the fifth, which found
  them still saying "another item" where none was) [E: InputRunTests, FinderRulesTests, fake: click.test.ts, messages.test.ts]. No item
  where the drag started on one (a view's own empty area or layout) is another target too, 'other' (the re-check's review: it let
  the release go, answered "taken back", so a folder that spring-loaded while the helper waited over it — its own empty area now under
  the start — took the file), and so is what can't be told, Finder's own window or application element as the very element under the
  point included ('unreadable'; `FinderRead.windowItself`: it had counted as no item) [E: FinderRulesTests, InputRunTests — the whole
  take-back through Finder's rules: folder G, then G's empty area → `dropCovered`, 'other']. To verify live (checklist C8.12):
  **whether Accessibility at the start answers Finder's item under the drag's own image** — if it answers the image (nothing of
  Finder's, Finder's own window or application element, or an element with no address), every take-back or stop of a Finder drag waits
  half a second and says it may have dropped, failing closed [I]; and **whether half a second over a folder at the start spring-loads
  it** (the owner's spring-loading delay): the release then goes into what that folder shows, and the answer names the item read last —
  'other' for the folder's own empty area [E: InputRunTests; I: live]; and, with another app's window raised over both ends while Claude drags (C2b.4 with a window big enough to cover the start
  too), that the button stays down for at most half a second and the row reads "…what was dragged may have been dropped there" — and
  whether that window took the drop [I]. Left as it is: a window over the start that outlasts the half-second wait gets the release (the
  helper never leaves a button down; a posted Esc to cancel the drag session would be a key event, Phase D's) [E: code]. **Changed by
  the final review** (the three gaps d646e95 wrote down here): the start and the drop are held to the window the shot showed in front
  there, whatever its frame, and a drop also to the window the drag started on once the drag has moved or resized it there — another
  window of the target app raised over either mid-drag is `stale`, a drop taken back [E: InputRunTests]; whether a window dragged by
  its title bar (C2b.2), a file dragged between two Finder windows (C2b.3) and a drop onto a Finder window's empty area (C8.3) still go,
  and what a browser tab dragged out of its window does now (its new window is under the drop point: taken back) [I]; in Finder the
  item at the drop is read again right before the release, and taken back when another item is plainly there (an address other than
  the first read's) [E: FinderRulesTests, fake], and — since the re-check's review — when no item is where the first read found one
  (the view scrolled or a folder spring-loaded, and the drop would move the file into the folder shown, answered as dragged) [E:
  FinderRulesTests]; **changed by the fourth review**: not when that is the very view the drag started in — its scroll area, where it
  was before the first event, in both second reads (`FinderRead.area`, `ownView`) —, since the file is already in the folder it shows,
  and the take-back of that commonest drag (A.txt onto folder G in the same window, a gap the autoscroll brought under the drop point)
  let go where the same autoscroll had brought another icon, half a second over it (a folder spring-loads) and released onto it all the
  same [E: FinderRulesTests, InputRunTests]; to verify live (checklist C8.12): that a Finder view's AXScrollArea keeps its frame while
  the view inside it scrolls, and that each view's items (icons, rows, columns, a gallery) have one above them [I]. Left as it is: an
  autoscroll that brings another folder under the drop point, which spring-loads within the drop's short rest there, takes the file
  into it, answered "Dragged"; a view still moving under the drop point (`moved`) is taken back as before [I] — **whether Accessibility at a drop point answers Finder's item under the drag's own image** (if it does, a drop it
  can't read there could fail closed too; if it answers the image — another process's element, or Finder's own window or application
  element, which is read as what can't be told and never as a view's empty area, so it never takes a drop back — the second read tells
  nothing and the first read and the window check stand) [I]; and the wait over a covered start is bounded by the clock, 0.5 s from the first look
  and one look past it, each look only the window list (a drop's look reads no menu; in Finder, since the re-check, the item at the
  start read again too, within 300 ms) [E: InputRunTests];
- **a stop during a look stops the step it was for** (the final review's re-check): a Stop (double Esc, the pill), a switch to plan mode
  or a take-back that reaches the helper while it looks again before a drop or a double click's second press — in Finder the item read
  again, up to 300 ms, then the window list — used to let that event go, asked about only before the look; now `InputRun` asks again
  once the look has passed, so the drop is let go where the drag started and the second press never goes [E: InputRunTests]. Hard to
  time by hand: a Stop pressed as the pointer reaches the drop point in C8.1 leaves the file where it was [I]. **Changed by the fifth
  review**: in Finder, a drop's look that found an empty spot of the very view the drag started in (`ownView`, which goes since the
  fourth review) means the view under the drop point changed while the drag stayed in it — the autoscroll, or a folder spring-loaded in
  place —, and the same change has most likely brought another item under the start: a stop during that look went back there, waited
  half a second over that item and released onto it (the file moved into an unrelated folder or opened with an app). Now such a stop
  lets go at the drop point at once, the helper's own release with no modifiers, answered `stopped` `{dragReturned: false,
  letGoAtDrop: true}` [E: InputRunTests through Finder's rules, fake: click.test.ts]. **Changed by the sixth review**: a drop aimed at
  a gap of that very view (no item there before the move) was `same`, never `ownView` — `lookAgain` answered before it compared any
  scroll area —, so a stop during its look still went back to the start and let go over what the autoscroll had brought there; now no
  item at the drop in the start's own scroll area is `ownView` whatever the first read found, and such a stop lets go at the drop too
  [E: FinderRulesTests, InputRunTests]. Left as it is: a folder spring-loaded in place
  there takes the file (the start, showing its items by then, would have too), and in icon view the file may take the spot it was let
  go on [I]; a stop earlier in the drag lets go at the start as before — cancelling Finder's drag session would need a posted Esc, a
  key event [E: code];
- **a drag never starts on a control that tracks the mouse** (the re-check's review; HelperCore `ControlRules`, `AX.startControl`):
  a take-back or a Stop lets a drag go where it started, and a button, a checkbox, a pop-up… there takes the press, the move out and
  back and that release as a click — AppKit's cell tracking sends the action on a mouse-up inside the control [I: documented AppKit
  behaviour, not posted here], and a page element given both the mousedown and the mouseup gets a `click` [I] —, so a Stop meant to
  prevent an action pressed it, answered "taken back". Now the element under the start and its parents' roles and subroles, up to six
  steps short of the window or the web page, are read before the first event, and a drag starting on such a control is refused
  `control` → `DRAG_FROM_CONTROL`, nothing posted [E: ControlRulesTests, SourceRulesTests, fake: click.test.ts]. To verify live
  (checklist C8.13): a drag from a scratch Reminders item's completion circle, or from TextEdit's toolbar button, is refused and
  nothing is pressed [I]; a browser tab still drags (its role AXRadioButton, subrole AXTabButton — record them) [I]. **Changed by the
  fourth review**: a web page's drag handle that is a button was refused, and the scope was wider than a handle — dnd-kit's
  useDraggable and useSortable put `role="button"` and `aria-roledescription` "draggable" / "sortable" on the whole item they drag
  (its default role is 'button'), react-beautiful-dnd and its forks `role="button"` and lift instructions (`aria-describedby`) on the
  handle, and Chrome and WebKit read `role="button"` as AXButton, a button's children presentational — so every card or block reorder
  in such a page or Electron app was refused [I: the libraries' sources; not read live]. Now a button inside a web area that says it
  is dragged — its AXRoleDescription, AXHelp or AXDescription holds "drag" or "sortable" (`ControlRules.saysDragged`) — is no control,
  the walk going on up to 160 steps to find that web area; a page's plain button, and a native button whatever it says, still are
  [E: ControlRulesTests]. To verify live: that Chrome and Safari answer a dnd-kit card's AXRoleDescription "draggable" or "sortable"
  and a react-beautiful-dnd handle's lift instructions in AXHelp, and that such a card in a scratch page drags [I]. **Also changed by
  the fourth review**: a link (AXLink) outside a web page is a control — a text view's link (Notes, TextEdit, Mail's compose) or a
  SwiftUI Link opens in the default browser, an app the session may not be allowed, on a press and a release: a Stop in the 80 ms
  between the drag's press and its first move releases there unmoved [E: ControlRulesTests, InputRunTests — a stop before the first
  move lets go where it pressed]; to verify live: that a drag from a scratch TextEdit document's link is refused and nothing opens [I].
  **And the element under the start may be another process's** (the fourth review): the read took only the expected app's own
  element and answered "no control" for any other, but in WebKit2 a page's elements are served by the WebContent process, registered
  with the UI process for remote accessibility (`NSAccessibilityRemoteUIElement`, as an XPC Open/Save panel is), so AXUIElementGetPid
  very likely answers the WebContent pid in Safari, Mail's message view and every WKWebView app [I: WebKit's design; not read live]
  — the rule never applied there. Now another process's element is read too (`pageRefusal` already allows for it), unless it is
  MuxCode's, the helper's or a never-listed app's [E: SourceRulesTests]; **changed by the fifth review**: it was read on the word of
  step 3's window check, which Finder's reads, the move and the settle had left behind by the press, so another app's window raised
  over the start meanwhile had its element chain read and a button there answered `control` (`DRAG_FROM_CONTROL`) instead of
  `covered`; now the window at the start is looked at again right before each read, and the element is read only once it is the
  expected app's (`ControlRules.startLook`) [E: ControlRulesTests, SourceRulesTests]. To verify
  live (checklist C8.13): which pid a Safari page's element answers (Accessibility Inspector, only looking), and that a drag from a
  scratch page's button in Safari is refused [I]; Chrome, Electron and Firefox serve a page's accessibility from the app's own process
  and were never affected [I]. **Read again right before the press** (the fourth review): the first read comes before any event, the
  pointer elsewhere, and a control can appear only when the pointer comes over it — Safari's tab close button where its icon was,
  Gmail's row Archive and Delete icons where the date was, Reminders' (i) button, a card's edit pencil — then taking the press and a
  take-back's or a Stop's release after it (a click: the tab closed, the mail archived). The drag's press (`StepCheck.startsDrag`),
  first in its look, after the move and the 30 ms settle, looks at the window at the start again and then reads the control there
  (`ControlRules.startLook`: the window first, the element only once it is the expected app's; the fifth review), before Finder's
  read and the window list, and refuses the drag `control` before pressing [E: InputRunTests, ControlRulesTests, SourceRulesTests]. To verify live (checklist C8.13): that a drag from a Safari tab's icon area of a
  scratch tab is refused once the pointer shows its close button there, and nothing closes [I]; whether a page's hover control shows in
  Accessibility within the settle and the read, or later (a slow page; left as it is) [I].
  Left as it is: a web page's link (a board's card or an issue's row is often one, and a link the page lets drag starts a drag
  session, which a release on its own page drops loading nothing [I]) — one the page doesn't let drag (`draggable="false"`, a
  `<span role="link">`), or pressed and released by a Stop before the drag's first move, is still followed; a page's button that says
  it is dragged but acts on a click of its own; and a page element that is no control by its role
  but listens for clicks itself (a `<div>` with a click handler, read as AXGroup or AXStaticText) still takes a take-back's or a Stop's
  release at the start as a click, since its role says nothing of the handler and refusing every such start would refuse every drag on
  a page (the final verification of the re-check's review) [I];
- **a display's corners are never reached** (`Targeting.cornerMargin`, 8 pt along both edges; `Targeting.pathRefusal`): every action
  begins with a move to its point, and the Dock sets off a hot corner (Quick Note, Mission Control, the screen saver, the lock screen)
  on the move alone, before any press is looked at again. With a harmless hot corner set (bottom-left → Mission Control) and a zoomed
  scratch TextEdit window reaching it, a click Claude aims at that corner is refused "Not done: that point is in a corner of the
  screen…", the pointer not moved, and nothing opens; a drag between two points near it whose straight line cuts it is refused "…the
  drag's straight line … passes through a corner…" [E: ClickMethodsTests, fake]; whether the region the Dock watches lies within 8 pt
  of the corner — a click 9 pt in from both edges sets off nothing — and whether a hot corner fires on a posted move at all (the
  pointer jumps there; nothing moves along the way) [I] (checklist C8.6);
- **a display's outer edges are never reached** (the re-check's review; `Targeting.edgeMargin`, 2 pt; an edge another display
  continues past is no edge): the Dock — auto-hidden (as on this Mac), or over a full-screen space — comes up when the pointer reaches
  the edge it sits on, and a full-screen space's menu bar at the top. A drag whose start lay in a zoomed window's last point row pressed
  before the Dock came; taken back or stopped, the pointer went back to that edge, the Dock came up over the start, and the release —
  after the half-second wait over a covered start — landed on a Dock tile (a file dropped there opens in that app; on the Trash it is
  trashed) or a status item. Now a point within 2 pt of an outer edge is `edge` in the helper's hit test and `DISPLAY_EDGE` in main's
  guard, and a drag's way along one (only a line between two displays can run along one) `edge` with `e.data.path` →
  `DRAG_PATH_EDGE` [E: ClickMethodsTests, fake: click.test.ts — since the fourth review; before it no test reached main's mapping of
  the helper's `edge`, since main's guard refuses every edge point itself: now two stacked displays and a drag along display 1's bottom
  where nothing lies below it give `DRAG_PATH_EDGE`, and an end at the edge only when the helper looks (the display below unplugged
  meanwhile) `DISPLAY_EDGE`]. A picture's first row and column map onto the edge itself, and its
  last ones 1/scale pt in (half a point on a Retina display's full-scale picture, more when the picture was fitted smaller): within
  2 pt they are refused, further in they go
  [E: geometry.ts, click.test.ts]; the instructions name the screen's very edges. To
  verify live (checklist C8.14): whether the Dock's and a full-screen space's menu bar's reveal zone lies within 2 pt — with the Dock
  auto-hidden, a click 3 pt above the bottom edge of a zoomed scratch TextEdit window lands and the Dock stays hidden, and one in the
  last row is refused and the pointer does not move [I]; whether the Dock also moves to another display whose bottom edge the pointer
  reaches (then every display's bottom edge counts, as it does) [I];
- **the lock follows what a session can do** (main only; covered against the fake helper by `click.test.ts` [E]): a session holding
  the Mac never reads idle or viewing between its calls, and its "Claude used your Mac" entry comes once it lets go (checklist C8.8);
  switched to plan mode, or left with only `see` grants, it lets go at once and another session clicks (C8.9) [I: the chip and the pill
  live, and SessionManager's plan-mode switch reaching `permissionModeChanged` from the composer]; a click or a menu choice still being
  placed when the switch came is refused `PLAN_MODE` without taking the lock back, and one begun in bypass mode records no bypass
  grant once the session has left it — every judgement after an await uses the mode as last heard (`modeOf`; the final review) [E:
  `click.test.ts`, `menu.test.ts` with the fake helper's hit test or apps answering late].

**The review's finding 14, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 176 tests; `npm run helper:dev`;
`npm run helper:probe -- --negative`): the rebuilt, signed dev helper — reading, in Finder, the item a double click or a drop would open —
answered the negative probe as before: hello with the same features, `hitTest` (the Stop pill still `stopBar`), `activity` from the HID
state, a stranger refused, a helper started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`, `menuList`
and `menuChoose` all `no_accessibility` [E]: the Finder read comes after the Accessibility preflight, so without the grant it never runs.

**The re-review's corner finding, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 182 tests; `npm run
helper:dev`; `npm run helper:probe -- --negative`): the rebuilt, signed dev helper — refusing a point within 8 pt of a display's corner
and a drag whose way there or back passes one — answered the negative probe as before: hello with the same features, `hitTest` (a
point on no display still `offDisplay`, the Stop pill still `stopBar`), `activity` from the HID state, a stranger refused, a helper
started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`, `menuList` and `menuChoose` all
`no_accessibility` [E]: the path's check comes after the Accessibility preflight, so without the grant it never runs.

**The final review's helper checks, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 187 tests; `npm run
helper:dev`; `npm run helper:probe -- --negative`): the rebuilt, signed dev helper — refusing an internet location file in Finder as a
program, holding a drop and where a drag lets go to the window the shot showed there, reading Finder's item again right before the
press or release that opens it, and bounding the wait over a covered start by the clock — answered the negative probe as before:
hello with the same features, `hitTest` (a point on no display still `offDisplay`, the Stop pill still `stopBar`), `activity` from the
HID state, a stranger refused, a helper started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`,
`menuList` and `menuChoose` all `no_accessibility` [E]: every one of those checks comes after the Accessibility preflight, so without
the grant none runs.

**The final review's re-check, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 193 tests; `npm run
helper:dev`; `npm run helper:probe -- --negative`): the rebuilt, signed dev helper — asking about a stop again once a look has passed,
reading Finder's item again as two reads a moment apart with the item's place (AXPosition, AXSize), reading a drag's start and holding
the release there to that item, and reading the other file managers as Finder — answered the negative probe as before: hello with
the same features, `status` Accessibility and posting `denied`, `hitTest` (a point on no display still `offDisplay`, the Stop pill still
`stopBar`), `activity` from the HID state, a stranger refused, a helper started the wrong way not used, and `click`, `drag`, `scroll`,
`elementAt`, `focused`, `menuList` and `menuChoose` all `no_accessibility` [E]: every one of those reads comes after the Accessibility
preflight, so without the grant none runs.

**The re-check's review, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 198 tests; `npm run helper:dev`;
`npm run helper:probe -- --negative`): the rebuilt, signed dev helper — taking no item where the first read found one for another
target, Finder's own window or application under the point for what can't be told, refusing a Finder drag's start with no address,
reading the roles under a drag's start and refusing a control there, and refusing a display's outer edges — answered the negative
probe as before: hello with the same features, `status` Accessibility, Screen Recording and posting `denied`, `hitTest` (a point on no
display still `offDisplay`, the Stop pill still `stopBar`, the front app's window its own at all nine of its points), `activity` from
the HID state, a stranger refused, a helper started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`,
`menuList` and `menuChoose` all `no_accessibility` [E]: every new read and check comes after the Accessibility preflight, so without
the grant none runs. The build warned only in Windows.swift (`String(cString:)`, deprecated; untouched here).

**The fourth review, 2026-09-29, same machine, no grant, no prompt** (`npm run test:helper`: 203 tests; `npm run helper:dev`;
`npm run helper:probe -- --negative`): the rebuilt, signed dev helper — letting a web page's button that says it is dragged start a
drag and refusing a link outside a web page, reading another process's element under a drag's start, reading the control again at a
drag's press, letting a Finder window's own chrome start a drag, and letting a drop onto the start's own view go — answered the
negative probe as before: `status` Accessibility and Screen Recording `denied`, `hitTest` (a point on no display `offDisplay`, the Stop
pill `stopBar`, the front app's window its own at all nine of its points), `activity` from the HID state, a stranger refused, a helper
started the wrong way not used, and `click`, `drag`, `scroll`, `elementAt`, `focused`, `menuList` and `menuChoose` all
`no_accessibility`, posting `denied` [E]: every new read comes after the Accessibility preflight, so without the grant none runs. The
build warned only in Windows.swift, as before.

**The fifth review, 2026-09-29, same machine, no prompt** (`npm run test:helper`: 206 tests; `npm run helper:dev`; `npm run
helper:probe -- --negative`, after each of the two Swift commits): the rebuilt, signed dev helper — letting a drag from a Finder
window's chrome end on chrome, looking at the window at a drag's start before reading its control, and letting a stop during a
Finder drop's own-view look go at the drop — answered the probe as before where it asked: hello with the same features, `status`
Screen Recording `denied`, `hitTest` (a point on no display `offDisplay`, the Stop pill `stopBar`, the front app's window its own at
all nine of its points), `activity` from the HID state, a stranger refused, a helper started the wrong way not used, no TCC prompt
(`events.tcc` 0). **The dev helper now holds Accessibility** (`status` Accessibility and posting `granted`: granted since the fourth
review's run, not by this work), so the probe skipped its input half, as it is written to (`untrustedInput`: "skipped: the dev
helper holds Accessibility"): it sends `click`, `drag`, `scroll`, `elementAt`, `focused`, `menuList` and `menuChoose` only while
Accessibility is denied, and its peer, started with ELECTRON_RUN_AS_NODE, is lent none of the helper's permissions anyway [E]. No
input was sent. The build warned only in Windows.swift, as before.

**The sixth review, 2026-09-30, same machine, no prompt** (`npm run test:helper`: 207 tests; `npm run helper:dev`; `npm run
helper:probe -- --negative`, after each of its two Swift commits, and once more by the final verification after its last commit,
3b2a37d): the rebuilt, signed dev helper — letting a stop during the look at a drop aimed at a gap of the drag's own view go there,
and holding a drag from a Finder window's chrome other than its title to the chrome under the pointer at its drop — answered the
probe as before where it asked: hello with the same features, `status` Screen Recording `denied`, `hitTest` (a point on no display
`offDisplay`, the Stop pill `stopBar`, the front app's window its own at all nine of its points), `activity` from the HID state, a
stranger refused, a helper started the wrong way not used, no TCC prompt (`events.tcc` 0). The dev helper still holds Accessibility
(granted before this work), so the probe skipped its input half, as written ("skipped: the dev helper holds Accessibility"); no input
was sent. The fixers' builds warned only in Windows.swift, as before; the final verification's build, incremental, printed no warning.

**A grant while the helper runs, and which window made a picture stale, 2026-09-30, same machine, no prompt** (`npm run test:helper`:
214 tests; `npm run helper:dev` built and signed the dev helper, the only warning Windows.swift's, as before): the helper's launch
reading of Accessibility, `status.relaunch`, the `tcc` event's `relaunch`, a `stale` refusal's `e.data.change` and the shot's window
layers (above). `npm run helper:probe` was not run: the dev helper holds Accessibility, so its input half would be skipped, and nothing
here needed a live helper; nothing was posted, launched or asked of macOS.

**The final verification of those fixes and their two reviews (ARCHITECTURE §9.46–§9.48), 2026-09-30, same machine, no prompt** (`npm
run test:helper`: 215 tests; `npm run helper:dev`, incremental, no warning; `npm run helper:probe -- --negative`): the rebuilt, signed
dev helper — its launch reading of Accessibility taken before its server listens, `relaunch` and `deniedSinceLaunch` in its `status` —
answered the probe as before where it asked: hello with the same features, `status` Screen Recording `denied`, Accessibility and posting
`granted`, `relaunch` and `deniedSinceLaunch` both `false` (launched with Accessibility granted, it read it granted from its launch on
and does not ask to be relaunched: the rule's no-loop half, on a real helper), `hitTest` (a point on no display `offDisplay`, the Stop
pill `stopBar`, the front app's window its own at all nine of its points), `activity` from the HID state, a stranger refused, a helper
started the wrong way not used, no TCC prompt (`events.tcc` 0). The dev helper still holds Accessibility, so the probe skipped its input
half, as written; no input was sent. The grant given while a helper runs (checklist C1.2) is still the owner's to check live: the dev
helper was never without Accessibility here.

**After the SDK bump's merge (ARCHITECTURE §9.57), 2026-09-30, same machine, no prompt** (`npm run test:helper`: 215 tests; `npm run
helper:dev`, built and signed with the hardened runtime, the compiler warning only in Windows.swift; `npm run helper:probe --
--negative`): the same answers as the run above — hello with the same 25 features and `peerScreen` naming `ELECTRON_RUN_AS_NODE`, its
own responsible process under launchd, no `CLAUDE*`/`ANTHROPIC_*` name in its env, peercheck `ok` (same team, runtime), `status` Screen
Recording `denied`, Accessibility and posting `granted`, `relaunch` and `deniedSinceLaunch` both `false`, `hitTest` `offDisplay`,
`stopBar` and nine of nine on the front window, `activity` and the owner watch from the HID state, `overlayCheck` ok, a stranger refused,
a helper started the wrong way not used, no TCC prompt (`events.tcc` 0). The dev helper holds Accessibility, so the input half was
skipped again; no input was sent.

**The overlay's zoom** (the re-review of the review's fixes, 2026-09-29; the dev Electron 44.4.1, a throwaway script with hidden,
unfocusable windows, the accessory activation policy and its own userData in /tmp, loading only a loopback page; nothing posted, no
grant): Chromium keeps page zoom **per host within a session** (Electron's same-origin zoom policy). Two windows of the default session
on `http://localhost:<port>/` and `/overlay.html`: `setZoomFactor(1.25)` on the first gave the second 1.25 too (`innerWidth` 320 of
400), a window opened on that host afterwards as well, and `setZoomFactor(0.9)` 0.9 (444) [E]. (1.25 is a raw factor the script set:
MuxCode's own UI scale moves only in `ZOOM_STEPS`, 90 % to 150 % in tens, so in the app every step above 100 % pushed the Stop pill
towards the bottom-right and off screen, and 90 % pulled it towards the top-left; the final review.) The same page in a window with its own
partition (`webPreferences.partition: 'muxcode-overlay'`) stayed at 1 (400) through all three [E]. Two `file://` pages at different
paths did not share it (1, 400: Chromium keys a file address whole) [E]. So only dev was hit — its overlay page is on the dev server's
host, the main window's own — and the overlay windows now have a partition of their own (`OVERLAY_PARTITION`; ARCHITECTURE §5.21);
journey 26 reads the overlays at zoom 1 in their own session while the main window is at 120 % [E].

**Still open, and needs the owner at the Mac** (grants to the helper only; the checklist is
`designs/exports/computer-control-manual-checklist.md`): the plan's §1 list — whether SCK honours content protection on 27 (B3); whether
the Screen Recording prompt names the helper and only the helper is listed (B1 — **failed on 2026-09-27 with the nested helper, N1; to run
again with the helper installed in ~/Applications**); whether a reinstall or an update keeps the grant (B8); whether the grant needs the
helper relaunched (B2); how
often 27 re-prompts (B6); the overlay over full-screen Spaces, Mission Control and several displays, and the front app unchanged (B4); the
double Esc once the helper holds Accessibility (B5); a `request_access` held for minutes under the CLI's 600 s tool timeout, and an
interrupt's `notifications/cancelled` withdrawing the card (B7); whether `CGEventPostToPid` keys reach Cocoa apps and leave
`.hidSystemState` idle alone (Phase D); Phase C's list above, `eventSourceUserData` reaching our mouse tap first; the packaged app's own
main as the accepted peer;
whether reading a running app's signature in ~/Downloads is prompt-free under the release helper; the packaged app with its fuses
closed — it starts, Settings reads "Electron fuses closed", the helper accepts it, and a remote-control pairing still reads its keys
from safeStorage (B9).

**Claude Code's own computer use cannot take the helper's place (2.1.321, 2026-11-10).** The owner asked whether MuxCode could drop its
helper and use the CLI's own computer use, through a helper of its own or directly. Measured on the owner's Mac, with no permission
granted or prompted and no model call:
- **What the CLI carries** [B]. A computer-use engine built from Anthropic's desktop app sources (`ComputerUseSwift`: AX dispatch,
  window capture, an Esc hotkey, a phantom cursor, session guards; and an input module), run as a stdio MCP server named `computer-use`
  (v0.2.0) by `claude --computer-use-mcp`. A session adds it as `{type: "stdio", command: <the binary>, args: ["--computer-use-mcp"],
  scope: "dynamic"}` with its tools allowed (`setupComputerUseMCP`).
- **Its gate** [B][R]. `qar()`: not a HIPAA organisation, a claude.ai subscription of `pro` or `max`, and the `tengu_malort_pedway`
  server flag's `enabled`. Otherwise `tools/list` is empty. (`qar()` is its 2.1.321 name: in 2.1.322 the same gate is `Yar()`, and
  `qar()` is another function, the host adapter [B]. A minified name holds for one build only.) On a Max 20x account the server listed
  24 tools [R]: request_access,
  screenshot, zoom, left/double/triple/right/middle_click, type, key, scroll, left_click_drag, mouse_move, open_application,
  switch_display, list_granted_applications, read_clipboard, write_clipboard, wait, cursor_position, hold_key, left_mouse_down,
  left_mouse_up and computer_batch. On a Team seat it listed none [R].
- **Standalone, it is a stub** [R]. Every tool call through the server alone answers "This computer-use server instance is not wired to a
  session. Per-session app permissions are not available on this code path." The access dialog needs the session's own permission
  handler (`onPermissionRequest`), which only a Claude Code session binds in process. So a helper that hosts `--computer-use-mcp` cannot
  do the work.
- **A session drives it only when interactive** [B][R]. Sessions add it under `!nonInteractive && … && qar()`. A MuxCode-shaped
  stream-json session on the same Max account came up without it (`mcp_status` listed the account's own servers only). The same
  session with `computer-use` in `--mcp-config` refused that reserved name ("MCP server not connected: computer-use"), and under any
  other name `mcp_call` reached the stub above.
- **So**: the engine works only in Claude Code's interactive terminal sessions and in Anthropic's desktop app, on Pro and Max accounts. In
  MuxCode it could run only in a terminal tab, with the grants then on MuxCode.app, which is the inheritance rule 10 forbids. MuxCode keeps
  its helper. Re-check on each CLI bump (§8.4 item 8; on 2.1.322 read only [B]: the stand-alone stub, the interactive-only condition and
  the gate are unchanged). Worth porting from it into the helper: typing and keys, clipboard read and write
  behind their own grant, open application, zoom, screenshots that leave out apps not granted (at the compositor level), and a read-only
  tier for browsers.


### 5.18 What SDK 0.3.284 changed beyond the wire (type diff 0.3.280 → 0.3.284)

Read from `sdk.d.ts`, `sdk-tools.d.ts`, `bridge.d.ts`, the new `core.d.ts` and `package.json` of both versions, read-only, plus the binary
where noted. [S] `sdk.d.ts` grew from 9,551 to 9,830 lines in 42 hunks; **nothing exported was removed or narrowed**. `EffortLevel`,
`ModelInfo`, `PermissionMode`, `PermissionUpdate`, `HOOK_EVENTS`, `EXIT_REASONS`, the `SDKMessage` and `SDKControlRequest` unions and
`SDKStartupFailureReason`'s members are unchanged, and so are the four limit-prefix arrays (§4.2). The 17 types `packages/shared/src/protocol.ts`
re-exports and the contract test's two SDK assertions typecheck against both versions. `sdk-tools.d.ts` changed only doc comments. The
packaged app is unaffected: `electron-builder.yml` already leaves out the SDK's `*.mjs`, `*.d.ts` and `manifest*.json`, which covers the
new `core.mjs`, `core-*.mjs` chunks and `core.d.ts`.

- **`prewarm({options, initializeTimeoutMs}) → SpareProcess`** (@alpha), `SpareProcess.claim({prompt, options: ClaimOptions}) → Query`,
  `claimed`, `exited`, `close()`. The SDK spawns the CLI with **`--await-claim`** and binds it later with a new **`claim_session`** control
  request (both absent from 2.1.280's binary). `ClaimOptions` carries cwd, env, additionalDirectories, model, permissionMode,
  maxThinkingTokens, settings, appendSystemPrompt, title, agents; the claim env accepts only `CLAUDE_CODE_OAUTH_TOKEN`,
  `CLAUDE_CODE_SESSION_ACCESS_TOKEN` and `CLAUDE_CODE_HOST_SESSION_ID`. A parked spare holds about 230–260 MB. MuxCode does not use it: a
  spare is per account (`CLAUDE_CONFIG_DIR` is start-up env), and the claim env takes tokens MuxCode never holds.
- **A `./core` export** (`core.mjs`, `core.d.ts`): a re-export of `./sdk.js` (query, startup, tool, the prefix constants…) plus
  `export type *`. `agentSdkTypes.d.ts` is still `export * from './sdk.js'`.
- **Messages.** `SDKSystemMessage` (init) gains `plugin_errors?: {plugin, type, message, path?}[]` and `view_mode?: 'focus' | 'default'`
  (§5.3, §5.6); `SDKConversationResetMessage` gains `trigger?: 'clear' | 'plan_mode_exit' | 'fresh_session' | 'onboarding'`,
  `user_message_uuid?` and `timestamp?` (MuxCode's `/clear` is its own respawn, §5.8d, so it never consumes `conversation_reset`);
  `SDKMessageOrigin` kind `task-notification` gains the subkind `session-inbox` (MuxCode filters by `origin.kind` only); an MCP
  read-resource `_meta` now arrives without keys under the `com.anthropic/` prefix (MuxCode reads `_meta["claudecode/toolUseId"]` on
  `tools/call`, not resource `_meta`). Blank-line hunks mark new stripped `@internal` fields on `can_use_tool`, `initialize`, `result`,
  `assistant` and `stream_event` frames — harmless to a lenient decoder, and unknown.
- **Control requests.** `set_max_thinking_tokens` with no `max_thinking_tokens` now leaves the budget unchanged, and a `'highlights'`
  display fails instead of silently falling back; `bridge.d.ts`'s `onSetMaxThinkingTokens` may return a result. MuxCode sends neither.
  Untyped on the wire (§5.6): `initialize.feedback_mode`, `get_settings.applied.ultracodeRequested` / `ultracodeAvailable` (§5.10), and
  `error_code` on control errors.
- **Settings.** `attribution` widens to `boolean | {…}` (2.1.280 drops a whole user settings file that holds `attribution: false`; 2.1.284
  loads it); new `availableModelsMatch?: 'prefix' | 'exact'` (prefix matching documented: `claude-opus-5` also allows `claude-opus-5-5`),
  `deniedModels?: string[]`, `allowClaudeInChromeWithManagedMcp?: boolean` and `maxProseWidth?: number` (2.1.280 ignores these keys rather
  than dropping the file [E]); `managed_settings_invalid` now also covers a `deniedModels` or exact `availableModels` list that blocks every
  model. Doc-only: `managedSettings` / `parentSettingsBehavior`, `allowManagedPermissionRulesOnly`, `sandbox.excludedCommands`,
  `initializationResult` / `reinitialize`.
- **A doc change with a behaviour change behind it**: `Query.applyFlagSettings` now says an `ultracode` key leaves the effort alone and an
  `effortLevel` that moves the level without an `ultracode` key turns ultracode off; `Settings.ultracode` reads "at any effort level" —
  §5.10, which MuxCode had to follow (`syncUltracode` sends ultracode with xhigh in one request).
- **The SDK's own spawn** (not MuxCode's): 0.3.284 sets `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` (§5.3) and sends `sdkMcpServerManifests`
  itself (§5.14).

### 5.19 What SDK 0.3.292 changed beyond the wire (type diff 0.3.284 → 0.3.292)

Read from `sdk.d.ts`, `sdk-tools.d.ts`, `bridge.d.ts`, `core.d.ts` and `package.json` of both versions, read-only, plus the binary where
noted. [S] `sdk.d.ts` grew from 9,830 to 10,002 lines in 99 hunks, many of them blank lines that mark stripped `@internal` fields; **nothing
exported was removed or narrowed**. `EffortLevel`, `PermissionMode`, `HOOK_EVENTS`, `EXIT_REASONS`, the `SDKMessage` union,
`SDKSystemMessage`, `SDKResultMessage`, `SDKAssistantMessageError` and the four limit-prefix arrays (§4.2) are unchanged;
`SDKControlRequestInner` grows from 39 to 40 members (`get_task_output`) and `SDKStartupFailureReason` from 16 to 17 (§5.15). The types
`packages/shared/src/protocol.ts` re-exports and the contract test's SDK assertions typecheck against both versions (a scratch `tsc` with
`skipLibCheck: false`); the contract test also pins `InitializeResponse.sdk_mcp_manifests_parked` to 0.3.292's type. `core.d.ts` and
`browser-sdk.d.ts` are identical, and the renamed `core-*.mjs` chunks are already left out of the packaged app by `electron-builder.yml`.
`package.json` changes only the eight platform packages' versions (the header).

- **`get_task_output {task_id}`** → `{output, total_bytes, truncated}` (`SDKControlGetTaskOutputRequest` / `…Response`): the end of one
  background shell's or Monitor task's output, at most the last 8 KiB, read-only and with no model turn, while the task runs or once after
  it ends; refused for a task id that is neither. 2.1.292 answers it, 2.1.284 does not (§5.6, §5.8).
- **Messages.** `agent_id?` on `assistant` and `user` messages: the subagent's `task_id`, unchanged when it is resumed, absent on the main
  thread. `run_id?` on `task_started`, `task_progress`, `task_updated`, `task_notification` and each `background_tasks_changed` entry — one
  run of a task; a resumed task keeps its `task_id` and gets a new run id, and run ids sort in the order the runs opened — with
  `parent_task_id?` (the subagent task whose agent launched it) on `task_started` and the entries, whose change now also fires
  `background_tasks_changed` (§5.8). A task notification's saved origin carries `runId?`. `system/informational` gains `tag?`, an opaque
  feature tag hosts ignore when they do not know it. The `result` frame gains `first_text_post_queue_wait_ms?` and
  `first_text_post_queued_behind?` (§5.3). In the usage types `fallback_credit` may now be `null` (`NonNullable` no longer applies to it);
  MuxCode's context count reads four numeric usage keys only. `tool_use_result`'s docs add `{ detachedToolCall: true }` (§5.16). The
  worker-restart resume reason's doc widens to a turn that goes on from a permission answer or from tool calls still in flight.
- **Initialize.** The response's `sdk_mcp_manifests_parked?: Record<string, 'parked' | 'already_connected' | 'protocol_version_mismatch' |
  'malformed' | 'not_honoured'>`, and the request's `sdkMcpServerManifestsOrigin?: 'host_per_send'`, which only a host on a remote-session
  transport needs (a host on the CLI's own stdio, as MuxCode, omits it) (§5.14).
- **Managed settings and settings.** `allowedProviders?: ('anthropic' | 'customEndpoint' | 'bedrock' | 'vertex' | 'foundry' |
  'anthropicAws' | 'mantle' | 'gateway')[]`, managed settings only, behind `provider_not_allowed` (§5.15). `idleCompaction?: boolean`: false
  stops compaction while a session is idle, true does not turn it on (idle compaction itself is server-gated, off by default, and was in
  2.1.284 too [S]). `modelSettings.<model>.autoCompactWindow?: 'auto' | number` (100,000 to 1,000,000; `/autocompact` saves there).
  `disableClaudeAiConnectors` now also stops an explicitly passed `claudeai-proxy` server. Doc-only: the sandbox keys say which
  project-settings values are ignored under a managed lock, and `disableWorkflows` says what it does not stop.
- **Doc changes with a behaviour behind them.** `Options.permissionMode`: when omitted, Claude Code picks the starting mode as `claude -p`
  does (§5.2); MuxCode always passes it. `McpServerConfig.alwaysLoad`: a tool that lists `_meta['anthropic/alwaysLoad']: false` stays
  deferred under a server-wide `true`, and `false` defers all of a server's tools (§5.14). `createSdkMcpServer` leaves out a tool whose
  schema cannot be converted to JSON Schema, with the warning `CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE` (the SDK's server, not MuxCode's).
  The credits rejection's source is now `getUsageCreditsOnlyModelRejectionContent` (§4.2).
- **`sdk-tools.d.ts`** (4,153 → 4,201 lines): a new `OfferChromeSetup` tool (input `{reason?}`, output `{outcome: 'connected' | 'not_now' |
  'no_attempt_yet'}`); the Agent tool's `effort?` (`low` … `max`; set only when the user or instructions ask); WebFetch's `offset?`
  (§5.16); Bash's `timeout` doc: with `run_in_background` it limits how long the command may run in the background (default 1,800,000 ms,
  max 7,200,000; §5.8); the Artifact tool's `pin` / `unpin` actions, `pin?` on publish, `pinned?`, and a list's `total?`,
  `total_at_least?` and `pins_enabled?`; ReadNotifications' `read_at?` and per-notification `arrived_at?` (RFC 3339, this machine's clock);
  `fallback_credit?` in a usage shape; a backgrounded command's "terminated at its caller's final response" flag now also covers a headless
  session that takes no further input.
- **`bridge.d.ts`**: one doc line — a service's own message is passed on only as one line of at most 1,024 UTF-16 units with no control
  or invisible characters.

---

**SDK 0.3.312 (type diff 0.3.292 → 0.3.312)** [S], read from both `sdk.d.ts` files (534,637 to 565,350 bytes). **Nothing exported was
removed or narrowed**, no `SDKMessage` member was added or removed, and `USAGE_LIMIT_ERROR_PREFIXES` (§4.2) is unchanged (the contract test
passes). What matters to MuxCode:
- `SDKStartupFailureReason` grows from 17 to **19** values (§5.15). MuxCode handles both by name.
- `claude_code_version` is typed on `SDKControlInitializeResponse` (§5.6) and `result_not_for_model?: boolean` on `mcp_call` (the
  `mcp_call_result_not_for_model_v1` capability): the host hands an MCP result to a program, not a model. No MuxCode code sets or reads it.
- New exports `BUILTIN_TOOL_NAMES` and `LEGACY_TOOL_NAME_ALIASES` (both `@alpha`; tool names for permission rules, hook matchers and
  `tools`/`disallowedTools`, and the old names they still accept), and `USAGE_TRANSITION_PREFIXES` ("now using usage credits"-style
  overage-transition texts, toast-only; they never arrive as API errors). MuxCode matches none of them: it keeps its own tool-name handling
  and classifies limit texts by `USAGE_LIMIT_ERROR_PREFIXES` only.
- `ModelUsage` gains `cacheCreationEphemeral5mInputTokens` and `cacheCreationEphemeral1hInputTokens` (optional, already counted in
  `cacheCreationInputTokens`); MuxCode's cost and context figures use the totals.
- `McpServerToolPolicy` (`tools?` on a server config, also on `initialize` for host-registered sdk servers, where only `always_ask` and
  `always_deny` take effect) and `autoCompactWindow?` on an agent definition, `liveReply?` on a control field, `property_order?`, `add_plugins`
  and `addPlugins`/`pluginId`/`pluginDigests` plugin-claim fields: not used.
- **Ignored on purpose:** the many settings additions (`skipAutoPermissionPrompt`, `useAutoModeDuringPlan`, `autoMode` rules with `allow`,
  `soft_deny`, `hard_deny` and `environment`, `disableAutoMode`, `attributionProject`/`attributionProjectPolicy`, `sshHostCommands`,
  `allowNestedUserNamespaces`, `mcpInstructions`, `overageEnabled`) are enterprise policy or SDK-host settings: MuxCode starts the CLI with
  the profile's own settings (its `--settings` JSON, where it passes one, carries only keys of its own), so none of them is MuxCode's to set. The `@internal` capabilities the
  binary advertises (§5.3) are not in the types at all.
- The `claim()` documentation changed (the overlay is written ahead of the claim, so MCP-server and plugin denies decide what the claim
  starts); MuxCode uses neither `prewarm()` nor `claim()`.
- `package.json` (header): `engines.node` `>=18.14.0` and renamed `core-*.mjs` chunks, which `electron-builder.yml` already leaves out.

**SDK 0.3.322 (type diff 0.3.321 → 0.3.322)** [S], from every file of both packages (21 each), read as data on 2026-11-12. One
sentence: `sdk.d.ts` (586,690 to 586,750 bytes) differs in one line alone, the doc comment of `Settings.fastMode`, which gains "On Vertex a
saved value is ignored: use /fast each session." (2.1.322's fast mode on Vertex [D], §5.6). It adds or removes no exported name, field or
union member: its 333 top-level declarations keep their names and order, and their code is equal token for token. `sdk-tools.d.ts`,
`bridge.d.ts`, `browser-sdk.d.ts`, `core.d.ts` and `agentSdkTypes.d.ts` are byte-identical, and so are `SDKMessage` (40 members),
`SDKRateLimitInfo` (15 fields), `SDKControlRequestInner` (41), `EffortLevel`, `SDKStartupFailureReason` (22) and
`SDKControlInitializeResponse` (13 typed fields). `USAGE_LIMIT_ERROR_PREFIXES` is the same twelve strings, and `USAGE_WARNING_PREFIXES`
(2), `USAGE_TRANSITION_PREFIXES` (7, §4.2) and `ORG_POLICY_LIMIT_PREFIXES` (1) are unchanged too, byte-identical in `sdk.mjs`. The JS
differs only in the version literal, the names of the four `core-*.mjs` chunks (renamed again; `electron-builder.yml`'s pattern still
leaves them out) and that sentence in the settings schema; no identifier was renamed. `engines.node` (`>=18.14.0`) and the peers are
unchanged. The manifest's `testedWrapperVersions` is 0.3.288–0.3.321 without 0.3.322 itself (§5.1), which nothing that ships reads. What
2.1.322 changed on the wire is not in the types: `FastModeDisabledReason` already held `not_first_party` and `sdk_opt_in_required` on
0.3.321. MuxCode reads none of the fast-mode fields. `packages/shared/src/protocol.ts` and `contracts.test.ts` type-check against both
versions (a scratch `tsc`, exit 0 on each; an error injected into a scratch copy of the test gives exit 2). Of seven changes injected into
a scratch copy of `sdk.d.ts`, the untouched `protocol.ts` and contract test caught six (the renamed `SDKRateLimitInfo` export in
`protocol.ts`, the other five in the test) and missed one: a renamed `ModelInfo.resolvedModel`, which `probe.ts` reads from `initialize`
(not new in 0.3.322). Since the 2.1.322 pin the contract test pins the `initialize` keys `probe.ts` reads (the model rows', the
account's and the commands'), so such a rename fails the typecheck (ARCHITECTURE §9.81).

**SDK 0.3.321 (type diff 0.3.319 → 0.3.321)** [S], from `sdk.d.ts`, `sdk-tools.d.ts`, `core.d.ts` and `agentSdkTypes.d.ts` (the last two
identical). Wording only: `sdk.d.ts` adds or removes no exported name, field or union member; it changes blank lines and the texts of
`sdkMcpServerConfigs`, the `interrupt` answer's `cancelled`, `forceLoginMethod` and `allowedProviders`. `sdk-tools.d.ts` gains
`CronDeleteOutput.endedLoopWakeup?: true`, which MuxCode does not read. `USAGE_LIMIT_ERROR_PREFIXES` is the same twelve strings,
`engines.node` (`>=18.14.0`) and the peers are unchanged, and the `core-*.mjs` chunks are renamed again. What 2.1.321 changed on the wire is
in the header (`other_hook_ask_outranks_host`, the lower context estimates), §5.5 (an answer that adds `afkTimeoutMs` is refused) and §5.6
(Fable 5.2).

**SDK 0.3.319 (type diff 0.3.316 → 0.3.319)** [S], from `sdk.d.ts`, `sdk-tools.d.ts` and `core.d.ts` (the last identical) and the changelog's 2.1.317 to 2.1.319 sections.
No exported name was removed. `USAGE_LIMIT_ERROR_PREFIXES` is the same twelve strings, the `five_hour` label map still says "5-hour limit", and
`rate_limit_event`, `get_usage` and the model lineup did not change. What matters to MuxCode:
- `SDKStartupFailureReason` grows from 20 to **22** values: `config_file_invalid` (a configuration file read at start-up is not valid JSON; `errors` names it)
  and `initialize_not_first` (only with `--await-initialize`, which MuxCode never passes). MuxCode gives the first its own sentence (§5.15) and shows the CLI's own line for the second.
- New `SDKSessionWritesLostMessage` (`system/session_writes_lost`: a full disk or quota lost transcript lines or `~/.claude.json` changes, sent once as
  the CLI exits 0; `error_code` `ENOSPC` | `EDQUOT`, `lost`, `transcript_session_ids`) and a control request `set_has_subscribers`. MuxCode reads neither: it ignores unknown `system`
  subtypes (so a lost write is still silent in the chat), and the second needs `CLAUDE_CODE_STREAM_EVENT_HOLD_MS`, which it never sets.
- `initialize` gains `hook_on_failure_supported`; hook matchers gain `onFailure: 'continue' | 'block'`; `mcp_call` gains `check_permissions` (the capability
  `mcp_call_check_permissions_v1`); the file-read answer gains `lossy`; `result` gains `credential_expires_at` (also in `claude auth status` as `loginExpiresAt`);
  `interrupt`'s `still_queued` also covers a user message already taken. MuxCode reads none of them but the sign-in's end: since the 2.1.321 pin it
  keeps `credential_expires_at` and `loginExpiresAt` as the account's `signInEndsAt` (§1.6; ARCHITECTURE §5.6).
- Settings: `permissions.denyInsteadOfPrompting` (next bullet), `workingDirectoriesAsGiven` (host-sent only), `disableReplyCheck`,
  `disableWindowsBashCommandSplit`. MuxCode sets none. `setMcpServers` text: a `.mcp.json` or local server of the session's folder now stays up when omitted.
- **`permissions.denyInsteadOfPrompting`: corrected** (2026-11-10, the 0.3.319 and 0.3.321 type text [S] and the 2.1.321 binary [B]; not run).
  This section called it a terminal and subagent setting, after the changelog's "in terminal sessions, subagents and teammates" [D]. A call
  that would wait on a permission prompt is denied at once, the model is told, and the turn goes on: what `--permission-prompts none` does
  for `-p`, "in every kind of session". It reaches **SDK hosts** too — "An app or script that answers prompts through canUseTool or
  --permission-prompt-tool is not asked either: answer from a PermissionRequest hook instead" — so a MuxCode session would get no
  `can_use_tool` at all, each refusal showing only as when no host answers (`system/permission_denied`, best-effort;
  `result.permission_denials`; §5.2) [I]. Allow rules, the mode, auto mode's classifier and PermissionRequest hooks decide first, and it
  only ever denies; Claude's questions and plan mode's tools are not offered to the model, and an MCP server's request for input is
  cancelled unless an Elicitation hook answers it. It is read from **user settings, `--settings` and managed settings** (the binary's
  reader skips `projectSettings` and `localSettings`), and true in any of them wins. MuxCode sets and reads none of it; a profile whose
  `settings.json` turns it on would make every card of that account's sessions a refusal.
- Behaviours from the changelog worth knowing: the Bash tool asks before `which` with flags outside a lookup set; `/model` groups older models under "More models"
  (terminal only); a subagent on another model than the main one uses that model's saved effort level, not the session's; `claude -p` in auto mode exits 1 when
  actions were refused for lack of a safety check; auto mode with telemetry or feature flags off now asks or denies unless `CLAUDE_CODE_AUTO_MODE_SERVER=0`.
  MuxCode's env recipe (`buildChildEnv`) sets neither variable and keeps `DISABLE_TELEMETRY`, so a session started with the owner's opt-outs on can see auto mode's
  server check unavailable (asks or refusals); this was not exercised offline.
- `sdk-tools.d.ts`: Artifact `page_token`/`next_page_token`, a search result's `timedOut`, a task result's `description`; the `file_unchanged` Read result variant was removed.

**SDK 0.3.316 (type diff 0.3.314 → 0.3.316)** [S]. Additive and small: `initialize`'s `pending_elicitation_requests` (MCP elicitations not yet answered, beside `pending_permission_requests`, for a client that joins late), `permissions.blockReadsExemptPaths` (read only from `--settings` and host-sent settings: paths `blockReadsOutsideWorkingDirectories` lets through; it allows nothing by itself), and wording: the default of `bashEditDiffEnabled`, "routine" becoming "scheduled task" in two descriptions, and the removal of `CLAUDE_COWORK_MEMORY_PATH_OVERRIDE` from the write-block's memory exemption text. The startup-failure enum (20), the limit prefixes and the `rate_limit_event` and `get_usage` shapes are unchanged. MuxCode reads none of the new fields.

**Limit resets, undocumented** [S] (2026-10-31, the 2.1.312 and 2.1.316 binaries, read only; not in the changelog or `sdk.d.ts`). A hidden `/limit-reset` (`local-jsx`, argument `[fable|full|5-hour|weekly]`) spends a server-side grant from a `cedar_ember` block of the usage endpoint (`resets_left`, `clears`, `gives_back_weekly`, `usable_now`, `weekly_resets_at`, `cooldown_until`); the basic offer reads "reset your 5-hour limit now · uses weekly limit · 1/week". Hidden `/low-priority` (`local`, `supportsNonInteractive: false`) reads "Continue now at lower priority after reaching your 5-hour limit". Both sit behind per-account flags. Neither is available as a chat command to a stream-json host [I], and whether `get_usage` carries `cedar_ember` was not checked. MuxCode uses neither.

**SDK 0.3.314 (type diff 0.3.312 → 0.3.314)** [S], read from both `sdk.d.ts` files (565,350 to 567,233 bytes) and the other `.d.ts` files.
**Nothing exported was removed or narrowed**, no `SDKMessage` member was added or removed, and `USAGE_LIMIT_ERROR_PREFIXES` (§4.2) is
unchanged. What matters to MuxCode:
- `SDKStartupFailureReason` grows from 19 to **20** values: `sandbox_required_unavailable` (§5.15). MuxCode handles it by name.
- The documented set of asks that need a person (`requiresUserInteraction`) adds "the ask made before the first upload by file reference
  to a connector". MuxCode already offers no one-tap Approve on any ask whose flag is set, so nothing changes.
- **Ignored on purpose:** `permissions.blockWritesOutsideWorkingDirectories` (new; the write twin of the read setting, "no allow rule lifts
  it") is a settings key MuxCode never writes; the sandbox keys' wording changed (`excludedCommands` now says an entry takes a call out
  of the sandbox only when every command in it matches; the XPC/Mach lookup key warns of what those services can do); idle compaction
  is documented "Defaults to true"; the tool results gain `outsidersMayHaveWritten?: true` and `backgroundWakesOwner?: true`
  (`sdk-tools.d.ts`), and `core.d.ts` exports `prewarm`. MuxCode reads none of them: it starts the CLI with the profile's own settings
  and does not use `prewarm()`.
- `package.json` (header): version fields, `claudeCodeVersion` and renamed `core-*.mjs` chunks only.

## 6. Prior art and UX recommendations

### 6.1 Conductor.app 0.85.0

[S] Read-only inspection.
- **Stack.**
  - Tauri: Rust + WKWebView + sqlx/SQLite.
  - Sidecar: a Bun-compiled `conductor-runtime` that embeds Agent SDK **0.3.263** and spawns a Conductor-downloaded claude **2.1.263**.
  - The binary is sha256-verified via `agent-binaries/.meta/claude-2.1.263.json`, and can be overridden with `claudeExecutablePath` or per repo with `claude_code_executable_path`.
- **No multi-account support.**
  - The runner pins `CLAUDE_CONFIG_DIR` at boot (`bootClaudeConfigDir`) from the launch env, Settings > Environment, or repo `environment_variables`, and applies it to every spawn.
  - Auth modes are `api-key | subscription | brokered-oauth`, set via `CONDUCTOR_INTERNAL_CLAUDE_AGENT_AUTH_MODE`, for cloud and managed workspaces.
- **Plan usage.**
  - `query.usage_EXPERIMENTAL…()` is called **without** `skipBehaviors`, raced against a 10 s timeout.
  - The result is mapped to `{usedPercent, windowDurationMins: 300|10080, resetsAt: epoch s}`; null-utilization windows are dropped.
  - It is returned alongside `getContextUsage()` in one `context_usage` message.
  - With no live session, Conductor starts a throwaway query (`resume: externalSessionId`, `permissionMode: bypassPermissions`, a never-yielding prompt), calls both, and ends it. **No model call.** **Corrected (detail).**
- **UX model** (`conductor.db` schema): repos (setup/run/archive scripts) → workspaces (git worktrees, one branch, city-style names, PR fields, pinned/unread) → multiple sessions (`agent_type` claude/codex, `claude_session_id`, model, permission_mode, effort, `context_used_percent`) + a terminal + diff comments. Checkpoints are private git refs `refs/conductor-checkpoints/<id>`; saving doesn't move HEAD.
- **Community add-on conductor-hats:** a router script set as `claude_code_executable_path` sets `CLAUDE_CONFIG_DIR` per workspace or chat. It symlinks shared dirs back to `~/.claude`. A running chat cannot change account.

### 6.2 Claude.app 1.52386.6 (Electron)

[S][D]
- **Accounts.** One claude.ai login. "Switch organization" covers orgs under that login. There is **no account switcher**.
- **Code tab.** Gets the desktop login as `CLAUDE_CODE_OAUTH_TOKEN` (+ `CLAUDE_CODE_SUBSCRIPTION_TYPE`, `CLAUDE_CODE_RATE_LIMIT_TIER`). Rotated tokens are pushed with `update_environment_variables`; the push is **refused when `accountUuid` differs**.
- **UX worth mirroring:**
  - A usage ring next to the model picker.
  - A session-limit card with "Auto-continue when limits reset" (on the session card only).
  - Copy: "Approaching session usage limit", "Resets in {hours} hr {minutes} min", "You've reached your plan's usage limit. It resets at {resetTime} on {resetDay}. To keep working before then:".
  - A CLI session importer: "Found N Claude Code sessions on this computer … including sessions from other organizations".
  - A Desktop setting for `CLAUDE_CONFIG_DIR`.

### 6.3 Open-source multi-account tools

[D]

| Tool | Approach | Limits and continuation | Pitfalls reported |
|---|---|---|---|
| CCSwitcher, claude-swap, ccswitch (rios0rios0), Symbioose claude-account-switcher, clauth, cc-account-switcher (archived) | **Swap** tokens in the default slot (keychain `Claude Code-credentials` + `oauthAccount` in `~/.claude.json`) | Menu meters; claude-swap auto-switches at 90% (5-min cooldown, hysteresis); Symbioose at 100%; ccswitch polls `/api/oauth/usage`, no hot switch ("exit and relaunch, optionally `claude --continue`") | Stale backups after refresh rotation; running session sees the swap after the 30 s cache; `ANTHROPIC_API_KEY` overrides; `security -i` truncates >~4 KB for tools that don't use argv fallback |
| Maestro, conductor-hats, claude-multiprofile, official alias | **One `CLAUDE_CONFIG_DIR` per account** | Shared `projects/` via symlinks (Maestro, hats) | Symlinks replaced by real dirs after updates; concurrent writes to one project; settings, MCP and permissions not shared; orphaned keychain items; claude:// login deep link lands in the wrong Desktop instance |
| claude-rotate | Proxy on `ANTHROPIC_BASE_URL` holding setup-tokens, reads `anthropic-ratelimit-unified-*` | Per-request rotation (cache lost) | Terms gray area |

**Lesson:** approach B, one config dir per account with the unmodified binary owning credentials, is the only pattern consistent with the docs and the stated policy. It also avoids every swap-tool failure mode.

### 6.4 UX recommendations

**A. First-run setup sheet.** Section 2. One row per detected account:
- colour dot, proposed alias, plan badge, email (with a privacy blur toggle);
- status chip;
- 5h and weekly bars with their age;
- session count;
- Import/Skip.

Rows that need attention: "Sign in", "Credentials in plaintext", "Subscription overridden by API key", "Duplicate of Work". Also an "Add account…" button (1.8), with a browser choice for the sign-in page.

**B. Account list / menu bar extra.**
- **Row:** alias, plan badge, status chip, and two bars.
  - Status chips: Available, Near limit (≥80% or `allowed_warning`), Limited until 3:45 PM, Needs sign-in, N running.
  - Bars: 5h and weekly, each with "resets in 1h 12m · 3:45 PM"; "window not started" when the reset is null.
- **Expandable details:** model-scoped weekly limits (`limits[]` weekly_scoped, `model_scoped[]`) and extra-usage status.
- **Freshness:** "live", or "checked 4m ago"; grey out data older than 1 h.
- **Sort:** the project's default account first, then by `headroomNow`.

**C. Limit reached → continue on another account.**
- **Pre-warning banner** at `allowed_warning`, ≥85% on 5h, or `rateLimitGraceActive`: "Work is at 87% of its 5-hour limit · resets 3:45 PM · Plan next account".
- **Inline card** at the stop point: "Work hit its 5-hour limit · resets 3:45 PM (in 1h 12m)".
  - Primary action: **Continue on Personal** (Max 20x · 5h 3% · week 70%), with the reason ("most weekly headroom").
  - Secondary actions:
    - **Choose account…**: popover with meters; limited and signed-out accounts disabled.
    - **Wait and continue at 3:45 PM**: the app schedules the resume. The CLI's own wait works in interactive TUI only.
    - **Switch model**: only for model-scoped limits. The docs note that session and weekly limits span all models.
- **Before continuing, show what changes:**
  - "A new Claude process on Personal continues this conversation. The first reply rebuilds context, which is slower and uses Personal's allowance (~N tokens)."
  - For >100k tokens: "Compact first" or "Full history".
  - What won't carry over: the other profile's MCP servers, hooks, permissions, CLAUDE.md, and launch flags.
  - A clear notice when crossing personal ↔ organisation boundaries.
- **Mechanics:** 3.5. Only at a turn boundary, in a new process, never a token hot-swap.
- **Auto-failover:** off by default. Per-project opt-in with threshold, 5-min cooldown, hysteresis, a notification, and never mid-turn. The opt-in sheet quotes the policy sources neutrally (8.2).

**D. Per-project session list.**
- **Hierarchy:** repo → optional worktree workspaces (Conductor-style) → conversations.
- **Row:** title (customTitle / ai-title / first prompt), last activity, branch, context %, status (running / idle / limited / waiting for reset / needs sign-in), and account chips per segment ("Work → Personal").
- **Sources:** the app's lineage DB plus scans of every profile's `projects/<slug>` for the repo path and its worktrees. Terminal-started sessions get a "from terminal" badge.
- **Per-project default account**, overridable per conversation. The composer has an account picker with meters.
- **Actions:** Resume, Continue on…, Fork, Open in Terminal. Open in Terminal copies `CLAUDE_CONFIG_DIR=<dir> claude --resume <id>`; for the default profile there is no env var prefix.

---

## 7. Reusable code from an earlier macOS menu-bar app

The research included a read of an earlier macOS menu-bar app, which shows Claude usage meters. That
app is not a dependency of MuxCode; what follows is what survived the read, written as rules. [S][E]

### 7.1 How to reuse it

- **Copy the selected source, rename the identifiers, do not depend on the package.** Its identifiers are hard-coded
  throughout (keychain service, `Application Support/<app>`, a shared token-provider singleton, its own HTML, a CLI
  version fallback), so a copy has to be renamed anyway, and a package dependency drags in its release tooling.
- **Never share that app's token store.** Sharing it would share and rotate its refresh tokens. It signs in through its
  own OAuth client and keeps its own keychain items, keyed by accountUuid under its own bundle-scoped service name, so
  its items never collide with Claude Code's — and must never be mistaken for them (2, step 1).
- **Two of its stated assumptions are wrong and must not be carried over:**
  - That the keychain suffix "cannot be computed". It can: it is the first 8 hex of `sha256(NFC(dir))` (1.3), which is
    what lets the app confirm a config-dir spelling without reading a secret.
  - That Claude Code deletes and re-adds its credential item on every refresh. 2.1.273 updates in place (`-U`), and real
    items' `cdat` is months older than `mdat`. It does still delete the item on logout and on the plaintext-fallback
    path. Whether the ACL survives an update in place, and whether another process could read the item without a
    prompt, is **untested** — and the app never reads it (8.2).

### 7.2 Rules worth carrying over

Each of these was a file in that app; the rule is the part worth keeping.

- **Profile discovery.** Adapt, don't copy: it has the bug list in 2, step 1b (default profile ignores the `home:`
  parameter, fish aliases, `set -gx`, trailing `; & | )` in the token, single-quoted `~`, `#` mid-line, and a dedupe that
  merges an alias pointing at `$HOME/.claude` into the default profile). Confirm every spelling through the keychain
  hash (2).
- **Account model.** `configDir` is an optional string, nil meaning the default profile, and never a URL value. Fall back to
  the home root only when it is unset. Honour the legacy `.config.json` name. Never compare paths as URL values with
  `==`: that fails across `isDirectory:false` and `file://` forms. Keep the plan-label mapping (`claude_max` → "Max").
- **Finding the CLI.** Search `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, and parse `--version`.
  Use the pinned version as the fallback, never a hard-coded older one.
- **Usage decoding.** One window decoder serves `get_usage` and `cachedUsageUtilization` (same 0–100 / ISO fields). Add
  `limits[]`, `model_scoped`, `seven_day_oauth_apps`, `seven_day_cowork`, `seven_day_overage_included` and `spend`;
  `seven_day_haiku`/`seven_day_fable` do not exist in 2.1.273. Treat `utilization` as nullable. Parse a numeric
  `Retry-After` only (an HTTP-date form → nil).
- **ISO dates.** A tolerant parser that truncates the fraction, so microsecond timestamps parse (4.4).
- **Projection.** Burn and pace, as in 7.3 and the 4.6 UI.
- **Pricing.** USD per 1M tokens in/out/cacheWrite/cacheRead: opus 15/75/18.75/1.50; sonnet 3/15/3.75/0.30; haiku and
  fable 1/5/1.25/0.10.
- **JSONL, cost and tail readers.** Include `subagents/**` when scanning for limit records; dedupe on
  `message.id|requestId` for cost records and on `uuid` for limit records; keep the `repoName` worktree collapsing.
- **Snapshot store and usage history.** Key by `accountUuid`. If any of its stored files are ever read, note that Swift's
  default `Date` encoding is seconds since 2001 (+978307200 for Unix).
- **Fetch throttling and notifications.** At least 180 s between fetches per account; serve the last good value for up to
  30 min on errors; persist snapshots so launch is instant; alert keys `id|label|resetEpoch|90/75/pace`; the first
  evaluation is silent; an account "is back" when a ≥98% or throttled window clears.
- **Best-account heuristic.** Headroom = 100 − max used; recommend only with ≥2 accounts and a lead of ≥3 points (merged
  into 4.6).
- **Theme, meters and detail views.** Tokens in 7.4.
- **Its OAuth client, loopback listener, token store and token provider: skip.** App-held tokens conflict with the policy
  text in 8.2 and add rotation risk. `get_usage` through each account's own CLI replaces them. Keep this only as a
  documented fallback.

Known quirks if that OAuth code is ever reused [S]:
- **Constants that differ from CLI 2.1.273:**
  - Authorize: `https://claude.ai/oauth/authorize` in the older client vs `https://claude.com/cai/oauth/authorize` in the CLI.
  - Scopes: the older client requests 4 (`user:inference user:profile user:sessions:claude_code user:mcp_servers`); the CLI adds `user:file_upload`, `user:plugins`, and `org:create_api_key` in the observed URL.
  - Token-endpoint UA: `axios/1.7.9` vs the CLI's bundled axios 1.15.2.
- **Refresh request differences:** the older client's refresh omits `scope`; the CLI sends it. Timeout 60 s vs the CLI's 30 s.
- **Shared constants:** `client_id 9d1c250a-e61b-44d9-88ed-5944d1962f5e`, token URL `https://platform.claude.com/v1/oauth/token`, manual redirect `https://platform.claude.com/oauth/code/callback`, beta `oauth-2025-04-20`.
- **Error handling:**
  - A 401 shows "reconnect" only after a refresh returned `invalid_grant`. A revoked but unexpired token is never flagged.
  - Stale cached usage is shown with `lastUpdated=Date()`, so it looks fresh.
  - An unconfirmed 401 surfaces as "Endpoint unavailable".

### 7.3 Language-agnostic rules worth keeping (already verified)

- The path rule and keychain rule (1.3) replace the "enumerate all `Claude Code-credentials*`" hack.
- **Reset text:** windows ≤1440 min read "resets in 2d 4h / 3h 12m / 12m / now"; longer windows read "refills EEE HH:mm".
- **Projection:**
  ```text
  total   = minutes * 60
  left    = reset - now            // require 0 < left <= total + 60
  elapsed = total - left
  e       = min(1, elapsed / total)
  secondsToLimit = elapsed * (100 - used) / used
  willExceed     = e >= 0.10 && secondsToLimit < left     // require 0 < used < 100
  ```
  The pace tick sits at `e*100`.
- **Downshift hint:** shown when the top-spend model is sonnet or opus with ≥50% of spend, its 7D window is ≥70%, and a cheaper model's window is <50%.

### 7.4 Design tokens (carried over from that app)

- **Threshold bands:** green <50, yellow <75, orange <90, red ≥90 (SwiftUI system colours).
  - macOS 27 light: #34C759 / #FFCC00 / #FF8D28 / #FF383C.
  - macOS 27 dark: #30D158 / #FFD600 / #FF9230 / #FF4245.
- **Meter fill:** account colour below 75, orange at ≥75, red at ≥90. No data: account colour at 50% opacity.
- **Account palette, in order:** orange #E67D21, blue #3378F5, purple #8C59D9, teal #1AA68C, pink #D94C8C.
- **Model colours:** Opus #8C59D9, Sonnet #3378F5, Haiku #1AA68C, Fable #E67D21.

---

## 8. Risks, policy considerations, open questions

### 8.1 Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Undocumented internals (keychain naming, `get_usage`, `unifiedWindows`, transcript layout, slug rule, lock names) change on CLI update. `~/.local/bin/claude` auto-updates (2.1.271–273 installed). A gated "storageV5" backend exists (default off). | Silent breakage: logged-out accounts, missed limits, resume failures | Pin the binary the app drives (9.3); version-gate on `system/init.claude_code_version`; lenient decoding; re-run the 8.4 suite on each new version |
| Wrong config-dir spelling (trailing slash, `~`, symlink, `""`, explicit `~/.claude`) | Account appears logged out; stray dirs/items | Store exact strings; default = unset; validate with keychain attribute check |
| Inherited env overrides (API key, OAuth token, SECURESTORAGE, RETRY_WATCHDOG, PROJECT_DIR_NAME) or missing `USER`/`HOME` | Wrong account/billing; hangs; wrong slug; "logged out" | Explicit env recipe (1.5) |
| `auth status` is local only | Dead refresh token looks healthy | Treat 401/`authentication_failed` in sessions as truth; "Needs sign-in" state |
| App reading or refreshing CLI tokens | `invalid_grant` blanks the profile; keychain prompts; policy exposure | Never touch token values; use `get_usage` via the CLI |
| Concurrent writers to one session across profiles | Corrupted or forked chains | App-level lock (3.9); ensure old pid exited |
| Retention sweep in source profile | Loss of `tool-results` referenced by forked or copied transcripts | Keep source; raise `cleanupPeriodDays` with consent; warn |
| Cache re-creation on switch | Large share of new account's 5h window consumed immediately | Show cost; compact first for big sessions |
| Config divergence between profiles (hooks, MCP, CLAUDE.md, `opus[1m]` default vs none, Team policy) | Different tools/behaviour; model unavailable | Show the diff before switching; explicit `--model`; check `initialize.models` |
| SDK traps (empty prompt persisted into transcripts, env replace, permission-mode default, global helpers) | Sessions that behave unlike Claude Code, permanently | Speak the protocol directly or wrap carefully (5.2) |
| `auth login` process without timeout; stray callback hits kill it | Orphaned listeners; failed logins | App timeout + SIGTERM; never touch the port |
| Plaintext fallback (`.credentials.json`) | Secret on disk | Detect and warn |
| Argv fallback for keychain writes >4032 chars | Hex secret visible in process list during write | Informational (CLI behaviour) |
| Personal ↔ work data crossing orgs (an org profile can carry data-policy restrictions in `policy-limits.json`) | Company data-policy exposure | Explicit confirmation; optional per-project "never continue across these accounts" |
| Enterprise accounts retry 429s | Apparent hang | Detect subscription type; turn-level timeout |
| Future protocol capability changes (`msg_lifecycle_v1`, …) | Unhandled frames | Ignore unknown types; log |
| A remote kill switch (`tengu_version_config.minVersion`) or an org policy `requiredMinimumVersion` refuses the pinned binary (§5.15) | No session starts. Before 2026-09-29 the user saw only a stderr tail telling them to run `claude update`, which cannot update a bundled binary; now `buildChildEnv` sets `CLAUDE_CODE_STARTUP_FAILURE_RESULTS` and the error says "MuxCode's built-in Claude Code (X) is too old … Update MuxCode" — for the bundled binary; a system or custom claude (Settings › Claude Code › Binary) or `MUXCODE_CLAUDE_BIN` is named by its path, with the CLI's own fix (`claude update`) or Bundled, since updating MuxCode does not update it | Move the pin with the SDK (done: `cli_version_too_old` is mapped to plain words) |
| The fake CLI encodes CLI behaviour the real binary does not show | Green tests over a broken app | On each bump run the fake and the binary through the same probes (§5.10's matrix) and fix the fake with the TF entry. 2.1.284's pass fixed the ultracode coupling, the local-command frames and unknown commands; 2.1.292's the turn and stop semantics (§5.4, §5.8): the fake emits `session_state_changed` only under the env opt-in (§5.3), sweeps background work on an undeclared interrupt, holds after stdin closes while it runs, orders by priority and names `user_message_uuids` |
| Settings skew between the owner's terminal CLI and the pinned one | A key one version rejects drops the whole user settings file for it (2.1.280 drops a file holding `attribution:false`); new keys are ignored, not fatal (§5.18) | `get_settings.errors[]` names a skipped file (both versions, §5.6); MuxCode warns in the transcript (done 2026-09-29) |

### 8.2 Policy considerations (stated neutrally, with sources)

**Official legal & compliance page** ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance), fetched 2026-09). [D]
- Subscription OAuth is for "ordinary use of Claude Code and other native Anthropic applications".
- "Advertised usage limits for Pro and Max plans assume ordinary, individual usage of Claude Code and the Agent SDK."
- Developers "may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow".
- "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication… Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users."
- It does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".

**Consumer Terms** ([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms)). [D]
- No sharing an account or making it available to others.
- No automated or non-human access "except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it".
- No explicit clause about holding multiple accounts.

**Press, February 2026.** [D]
- [PiunikaWeb](https://piunikaweb.com/2026/02/19/anthropic-claude-max-ban-agent-sdk-clarification/) quotes an Anthropic employee:
  - "It's not against terms of service to have multiple MAX accounts".
  - Local development and experimentation with the Agent SDK and `claude -p` are encouraged, while building a business on it needs an API key.
- [The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access/) quotes the same person:
  - "Third-party harnesses using Claude subscriptions create problems for users and are prohibited by our Terms of Service."
  - It also quotes an earlier legal-page wording: "Using OAuth tokens obtained through Claude Free, Pro, or Max accounts in any other product, tool, or service — including the Agent SDK — is not permitted."
  - The multiple-Max-accounts quote appears only in PiunikaWeb.

**Community reading.** The conductor-hats README (not official) says using several subscriptions to work around rate limits is against the usage policy, while choosing between separately paid personal and work accounts is fine. That wording was not found on the official pages.

**Design implications** for staying closest to the stated allowances. This is not legal advice; the user decides.
1. The unmodified `claude` binary performs every sign-in (`claude auth login`) and owns every token. The app never reads, stores or refreshes tokens, which rules out the own-OAuth approach that earlier app takes.
2. A personal, local tool for the user's own accounts. Do not distribute it as a product that offers Claude.ai login.
3. Account switching is user-initiated by default. Automatic failover whose purpose is to extend usage beyond one plan's limits is the most exposed feature, given the "ordinary, individual usage" wording and the community reading. Ship it off, behind explicit opt-in with neutral wording, or leave it out.
4. A Team (organisation) account is also governed by the employer's org policies. Moving personal session content into that org, or work content into the personal org, is a data-governance decision separate from Anthropic's terms.

### 8.3 Open questions (with how to settle them)

| # | Question | Why it matters | How to settle |
|---|---|---|---|
| 1 | Do separate `auth login` grants for one account in two dirs refresh independently? Is there a reuse grace window? | Safety of duplicate dirs | Two lab dirs, same account; force refresh in A (expired `expiresAt` in a plaintext copy); verify B refreshes; copy A's blob to C and test `invalid_grant` |
| 2 | Cross-account continuation when the last assistant turn has thinking + `tool_use` (mid tool loop) or was interrupted | Limit hits often happen mid-loop | Two haiku calls: start a tool loop on A, stop after `tool_use`, fork on B |
| 3 | On path resume or fork, where do **new** subagent transcripts and tool-results go? | Retention and ownership | A haiku turn that spawns a subagent after a path resume |
| 4 | Does copying `file-history/<sid>` restore `/rewind` after a switch? | Rewind UX | Edit a file on A, fork to B, `rewind_files {dry_run:true}` |
| 5 | Behaviour of two processes appending to one JSONL | Validates the need and strictness of the app lock | Lab test with dummy key and mock API |
| 6 | Is Opus with 1M context available/default on the Team plan? What happens when a >200K Max session continues there? | Switch pre-checks | `initialize.models` on Team; small experiment |
| 7 | Tier capacity ratios (`default_claude_max_20x` vs Team `default_team` + seat `default_claude_max_5x`) | Absolute-headroom ranking | Not observable locally; keep `tierWeight` user-configurable |
| 8 | How often can `get_usage` be polled per account before the usage endpoint throttles? Does the response reveal "seeded" (stale) data? (The second, offline on 2.1.321 and 2.1.322: a seeded answer has no `limits` key, but the CLI's saved copy of a reply up to 60 s old cannot be told from a fresh one; §4.3.) | Meter freshness | Poll one account every 60 s for an hour; watch for repeats |
| 9 | Keychain ACL after `add-generic-password -U`: can a differently signed process read without a prompt? | Only matters if the app ever reads secrets (it should not) | Throwaway item in a throwaway keychain |
| 10 | Exit code of `claude -p` when a turn ends on a usage limit (**settled** offline on 2.1.321 and 2.1.322, on a mock's 429: 1, and 0 after an answered turn; §4.2) | Detection in `-p` mode | Mocked limit, or `/mock-limits` if usable externally |
| 11 | Is `mock-limits` / `simulate-usage` (scenarios `session-limit-reached`, `weekly-limit-reached`, …) usable in external builds? | End-to-end limit testing without exhausting quota | Try the slash command in a lab profile |
| 12 | `unifiedRateLimitFallbackAvailable` semantics (true on 89 seven_day rejections) | Possible model fallback path | Watch next occurrence |
| 13 | Does the interactive `claude --resume` picker show `entrypoint:"sdk-ts"` sessions and forks? | "Open in Terminal" UX | Create an sdk-ts session in a lab profile; open picker |
| 14 | Does `thinking {display:"summarized"}` restore visible thinking text? What is `msg_lifecycle_v1` for? | Chat UI | One haiku call each |
| 15 | Does `/compact` sent as a user frame in stream-json compact the session? Does the "Resume from summary" dialog ever appear in stream-json? | Large-session switching | One call on a lab session |
| 16 | Does a GUI-launched process always have `USER` set? | Keychain account attribute | Log env from a Finder-launched test app |
| 17 | Does the Team profile carry managed or server-managed settings (e.g. `forceLoginOrgUUID`, `availableModels`) that block continuation? | Hard startup failures | Inspect `remote-settings.json` / `policy-limits.json` keys |
| 18 | Do the `claude_authenticate` / `claude_oauth_callback` control requests offer a cleaner login than `auth login`? | Login UX | Lab dir only |
| 19 | Does statusLine `rate_limits` appear for Team accounts? | TUI-mode meters | Inject a statusLine in a lab session on Team |

Settled during verification (no longer open):
- Resume by foreign path appends in place (only when the basename matches).
- `get_usage` works right after `initialize`, before any user message.
- Only `get_usage` and `/usage` write `cachedUsageUtilization`.
- The stream `assistant` limit frame has no `quotaLimits`.
- The limit `result` shape was confirmed from real data.
- `--session-id` requires `--fork-session` when combined with `--resume`.
- Thinking signatures are validated server-side but not org-bound (on 2.1.280; reopened for Sonnet 5.5 on 2.1.284, §3.4).

### 8.4 Re-verification suite for each CLI update

All without real credentials, using the lab techniques from the research:
1. **Keychain naming.** Put a fake `security` on PATH that logs argv and exits 44. Run `auth status` with `CLAUDE_CONFIG_DIR=<lab>/D`, with `<lab>/D/`, with SECURESTORAGE `""`, and with the variable unset under a fake HOME. Compare against sha8.
2. **Login surface.** `auth login` with a capture `BROWSER`: stdout lines, OSC-8 behaviour, listener path, failure strings (wrong state, no code, bad paste).
3. **Resume and fork.** Dummy `ANTHROPIC_API_KEY` plus a mock API on 127.0.0.1: resume by id and by path, fork plus `--session-id`, not-found output, slug for long, unicode and `/tmp` paths.
4. **Protocol.** `initialize` response keys and `get_usage` shape against both real profiles (no model call); unknown-subtype error; `system/init` capabilities; MuxCode's own `initialize` with its two in-process servers, answered by its `McpServerSession` (§5.14: what `sdk_mcp_manifests_parked` says, and whether any `mcp_message` follows).
5. **Schema diff.** Diff the new SDK `sdk.d.ts` against the previous one for `SDKMessage`, `SDKRateLimitInfo`, `SDKControlRequestInner` and the prefix constants.
6. **Pin facts.** sha256 and byte size of the installed binary against the SDK's `manifest.json`, and `get_binary_version` against both.
7. **What a model change keeps.** With a scratch `settings.json` of `{"ultracode": true}`, run §5.10's `set_model` rows (a Haiku start
   switched to Sonnet 5.5 and back; a paired Opus start through Sonnet 5.5, Haiku, a level on Haiku and Sonnet 5.5 again; ultracode off by
   hand, then two model changes) and compare `get_settings.applied` with the table. From 2.1.312 `haiku` is Haiku 5.5, which can run
   ultracode: run the rows with Haiku 4.5 named by id (`claude-haiku-4-5-20251001`) as the model that cannot. MuxCode's model change
   sends nothing when the level does not move and relies on `set_model` keeping the flag, so it rests on these rows.
8. **Claude Code's own computer use** (§5.17, 2.1.321). On a Pro or Max account: whether `claude --computer-use-mcp` still answers tool
   calls with its not-wired stub, and whether a stream-json session now adds the `computer-use` server (`mcp_status`; `mcp_call` of
   `list_granted_applications`, which only checks permissions and never prompts). If a session ever drives it for a host, §5.17's
   conclusion is open again.

**What the 2.1.273 → 2.1.280 pass (2026-09-22) actually ran:** items 3–6 (3 against real profiles rather than the mock API: a cross-profile
full-history fork, a summary handoff back, and the app's own cleanup) plus §1.3/§1.5/§1.6 end to end through `buildChildEnv()`, and
`npm run test:live` 6/6. Items **1 and 2 were not repeated** — no fake-`security` argv matrix, and `auth login` / `auth logout` were never
run — so the keychain rule is re-verified end to end, not at the argv level, and the login surface stands on 2.1.273. See the header for the
per-section list.

**What the 2.1.280 → 2.1.284 pass (2026-09-29) ran**, offline and on both binaries side by side: item 1 in full (the argv matrix, now
[E] on both) and item 2 against the local listener; item 3 without a mock API — resume and fork across profiles and across versions on
transcripts of local commands, not-found, the slug; item 4 signed out (`initialize` keys, the signed-out `get_usage`, `system/init`
capabilities, the unknown-subtype error, the control requests of §5.6, the ultracode matrix of §5.10); item 5 (§5.18); item 6 (the header).
Nothing ran against a real account in that pass. `npm run test:live` was the next step, for the subscriber lineup (row values and
`resolvedModel`), `get_usage` on real profiles and a real cross-account fork, all on haiku; a real Sonnet 5.5 turn and its fork onto the
other profile need `MUXCODE_LIVE_SONNET=1` as well. Its `realSetup.test.ts` ran on 2026-09-30: the 6 haiku cases passed across two
organisations and the Sonnet 5.5 case was skipped, so that case — its turn and its fork onto the other profile — has not run; one Sonnet
5.5 turn ran apart from it, through a throwaway spec (the header). The limited path is in no live case. The fake CLI was run through
§5.10's matrix beside the binary and agrees with it. Item 7 ran on 2026-09-30, on 2.1.284 only (§5.10's `set_model` rows).

**What the 2.1.284 → 2.1.292 pass (2026-10-07) ran**, offline and on both binaries side by side, from throwaway lab scripts (not committed):
every run under `env -i` with a scratch `HOME`, `CLAUDE_CONFIG_DIR` and `TMPDIR`, `USER` set, a fake `security` (logging its argv, exit 44),
`open` and `osascript` first on `PATH`; no credentials; model turns only with a dummy `ANTHROPIC_API_KEY` against a mock Messages API on
127.0.0.1 (one variant stalls a stream). Every lab process was killed afterwards.
- Item 1 in full (§1.3), and `auth status` on a fresh scratch dir (§1.6).
- Item 2 against the local listener, outbound HTTPS pointed at a dead local proxy and no code pasted (§1.8).
- Item 3 with the mock API: not-found, a cross-profile fork with `--session-id`, a resume across versions both ways with model turns, the
  slug of a cwd with a space and non-ASCII letters (§3.3, §3.4); plan mode on resume with and without `--permission-mode`, and on a fork
  (§5.9).
- Item 4 signed out: the `initialize` keys and `capabilities`, `system/init` capabilities, the signed-out `get_usage`, `get_settings`, the
  unknown-subtype error (§5.6); MuxCode's own `initialize` with both in-process servers and their bundled tool lists, plus manifests at
  other versions, a malformed one, a second `initialize` and `mcp_set_servers` (§5.14); a background shell's last frames and
  `get_task_output` (§5.8); closing stdin, then SIGTERM, while a background shell runs (§5.4); a stalled stream (§5.3).
- Item 5: the type diff (§5.19), and a scratch `tsc` of `packages/shared/src/protocol.ts` and the contract test's SDK assertions against
  0.3.284 and 0.3.292 (both exit 0; an injected error gives exit 2).
- Item 6 (the header): sha256 and size of the installed binary against 0.3.292's `manifest.json`, `codesign --verify --strict` and `-dvv`,
  `--version` under a scratch `HOME` and `CLAUDE_CONFIG_DIR`, `get_binary_version`.
- Item 7 (§5.10): all 18 steps identical.

In the repo: the bump (`npm install -w apps/desktop --save-exact @anthropic-ai/claude-agent-sdk@0.3.292` from the root: the SDK and its
darwin-arm64 package changed, nothing else); `npm run typecheck`, `npm test`, `node apps/desktop/tests/fixtures/fake-claude.smoke.mjs` and
`npm run check:privacy`, whose counts the merge with the rest of this pin move superseded (ARCHITECTURE §9.68, the entry that records
the merge, has the merged counts and the E2E run). The fake CLI now reports 2.1.292
and emulates its manifest outcomes, its second `initialize`, its revoked, Fable and `provider_not_allowed` texts and a kill switch above
its own version (ARCHITECTURE §7). **Not run in this pass:** the E2E suite
(`npm run test:e2e`, after the merge with the other changes of this pin move), `npm run build` and `npm run dist` (so the packaged
binary's `cmp` against `node_modules`, its `--version` and its signature in the app wait for that), the plan-mode restore in a PTY (§5.9,
read from the binary only), and anything on a real account. `npm run test:live` is the owner's next step: the lineup a subscriber sees
(does 2.1.292 list Fable as `fable` for a subscriber too?), `get_usage` on real profiles and a real cross-account fork; the limited path
(§4.2) is in no case, and neither the subscriber no-retry rule nor the usage-limit texts on the subscriber path were exercised.


**What the 2.1.292 → 2.1.312 pass (2026-10-28) ran**, offline and on both binaries side by side, from throwaway lab scripts (not committed),
under the same rules as the pass above (`env -i`, scratch `HOME` / `CLAUDE_CONFIG_DIR` / `TMPDIR`, fake `security` / `open` /
`osascript`, no credentials, model turns only against a mock Messages API on 127.0.0.1; every lab process killed afterwards).
- Item 1 in full: the sorted `security` argv logs are byte-identical (28 lines) and every sha8 matches (§1.3); `auth status` on a fresh
  scratch dir unchanged (§1.6). **Held.**
- Item 2 against the local listener: stdout, the `BROWSER` argument, the wrong-state, no-code and bad-paste texts and the exit codes are
  identical (§1.8). **Held.**
- Item 3 with the mock API: not-found, the slug, a cross-profile fork with `--session-id`, a resume across versions both ways (§3.3,
  §3.4). **Held**, with two notes: a fork keeps the source records' `version` (on 2.1.292 too), and 2.1.312 writes new record types into a
  session file — `api-request-shape`, `api-request-blob` and `api-request` (the request's parameters, system prompt and message blobs, with
  hashes) and an early `deferred_tools_delta` — about 5% more bytes over three turns. 2.1.292 carries the writer's strings but wrote none in
  these runs; what gates it was not found, nor whether a real account's sessions write them. MuxCode's readers skip unknown record types.
- Item 4 signed out: additive only. `initialize` adds `claude_code_version` and the capability `mcp_call_result_not_for_model_v1`; every
  model row adds `supportsThinkingOff: false`; `system/init` adds `original_cwd`, `additional_directories`, the tool `Monitor` and the
  capabilities `interrupt_requeue_taken_v1`, `request_marker_lists_v1`, `ask_user_question_unanswered_v1` (MuxCode uses it, §5.5) and
  `lifecycle_wakeup_source_v1`; `result` adds `model_usage_since_last_result`; `get_context_usage` rows gain an `id` and the answer an
  `mcpInstructions` list. Nothing removed; the unknown-subtype error, `get_settings` and the signed-out `get_usage` unchanged. `haiku` is
  Haiku 5.5 (§5.6).
- §5.4: closing stdin, then SIGTERM, while a background shell runs: both still run 25 s later with the shell alive, then SIGTERM gives the
  same three frames and exit 143 (about 0.55 s on both, not the 35 ms measured before; not a 2.1.312 change). **Held.**
- Item 5: the type diff (§5.19). Item 6: sha256 and size against 0.3.312's `manifest.json`, `codesign --verify --strict`, `--version`.
- Item 7 (§5.10): with Haiku 4.5 named by id in place of `haiku` (which needs the dummy key and the mock: signed out, `set_model` validates
  a full id against the API and fails `check_failed`), all 18 steps identical to the table. With the alias, 2.1.312's Haiku 5.5 runs the
  capable column. The coupling table, on Fable, identical at every step.

**Not run in this pass:** MuxCode's own `initialize` with both in-process servers (§5.14), a successful login, the host-dies case, the E2E
suite, `npm run build` / `npm run dist` (so the packaged binary's check waits), and anything on a real account — `npm run test:live` is the
owner's next step, now on Haiku 5.5.

**What the 2.1.312 → 2.1.314 pass (2026-10-30) ran**, offline and on both binaries side by side, under the same rules as the pass above.
Item 1 in full (28 argv lines byte-identical, every sha8 matches) and `auth status` on a fresh dir; item 2's seven scenarios, identical; item 3
with the mock API, all four writer/reader pairs, the same set of transcript record types; item 4 signed out, no structural change (the
system prompt grew about 47 tokens; 26 tools, 14 capabilities and the lineup unchanged); §5.4's stdin close and SIGTERM (exit 143 after about
0.6 s on both); §5.10's coupling table on Fable; item 7's 18 steps with Haiku 4.5 named by id. **All held.** Item 5 is §5.19; item 6 (sha256, size,
`codesign --verify --strict`, `--version`) is the header. **Not run in this pass:** MuxCode's own `initialize` with both in-process servers
(§5.14), a successful login, item 7's alias `haiku` rows, the E2E suite, `npm run build` / `dist`, and anything on a real account.

**What the 2.1.314 → 2.1.316 pass (2026-10-31) ran**, offline and on both binaries side by side, under the same rules. Items 1 and 2, item 3 (all four
writer/reader pairs, the same record types; the counts of `atis-latch` and `last-prompt` vary run to run on both), §5.4's stdin close and
SIGTERM, §5.10's coupling table on Fable and item 7's 18 steps with Haiku 4.5 named by id: **all held.** Item 4: additive only, `ultrathinkAvailable` in
`get_settings.applied` and `ultrathink_available` in `system/init` (both false signed out on Opus 5.5; true means typing `ultrathink` runs the turn at
xhigh, the binary's schema text [S]). `pending_elicitation_requests` appeared in neither run. **Not run:** 2.1.316's fix for shell commands left
running when the CLI exits by itself (no self-exit could be produced offline), MuxCode's own `initialize` with both in-process servers (§5.14),
a successful login, the E2E suite and anything on a real account.

**What the 2.1.316 → 2.1.319 pass (2026-11-06) ran**, offline and on both binaries side by side (2.1.316 unpacked from its npm tarball into a scratch
directory), every process under `env -i` with a scratch `HOME`, `CLAUDE_CONFIG_DIR` and `TMPDIR`, `USER=alex`, a `PATH` of fake `security`, `open` and
`osascript` (log argv, exit 44) then `/usr/bin:/bin`, `ANTHROPIC_API_KEY=sk-dummy` against a mock Messages API on 127.0.0.1, no credentials.
**All held.** `initialize` and `system/init` (keys, capabilities, the five-model lineup `default`, `opus`, `fable`, `sonnet`, `haiku`, each with every effort level
and `supportsThinkingOff`; 23 tools; `get_settings` and `get_context_usage` keys; the unknown-subtype error): additive only, `initialize` gains
`hook_on_failure_supported: true` and the capability `mcp_call_check_permissions_v1` (also in `system/init`'s 15 capabilities), `system/init` gains
`ultrathink_typed_raises` (the SDK marks it `@internal`). §5.10's coupling table on Fable (13 requests): the same `effort`, `ultracode` and
`ultracodeRequested` at every step as on 2.1.316 and as the 2.1.284 column. The `set_model` rows with Haiku 4.5 named by id and the mock (sonnet, Haiku 4.5, opus,
paired, sonnet, Haiku 4.5, sonnet): identical. A `settings.json` of `{"ultracode": true}` on `--model haiku`: medium / on, as before. Item 1 in short: both
binaries ask `security find-generic-password -a alex -w -s Claude Code-<sha256(config dir)[:8]>` and the `Claude Code-credentials-<same>` twin, and nothing else (the 28-line
matrix was not rerun). **Not run:** item 3's writer/reader pairs, §5.4's stdin close and SIGTERM, a successful login, MuxCode's own `initialize` with both
in-process servers (§5.14), the E2E suite and anything on a real account.

**What the 2.1.319 → 2.1.321 pass (2026-11-10) ran**, offline and on both binaries side by side, from throwaway lab scripts (not
committed), then on real accounts. 2.1.319 was unpacked from its npm tarball into a scratch directory (sha256 and size as in the header),
since `node_modules` never held it: the tree, like the installed app, still held 2.1.312 although `package.json` and the lockfile had
named 0.3.319 since the 2.1.319 move, so the bump's real jump is 2.1.312 → 2.1.321. The lab ran 2.1.321's byte-identical npm copy, which
no `npm install` could swap mid-run. The rules were the 2.1.316 → 2.1.319 pass's (`env -i`; a scratch `HOME`, `CLAUDE_CONFIG_DIR` and `TMPDIR`; `USER=alex`; a
fake `security` that logs its argv and exits 44, and fake `open` and `osascript`, first on `PATH`; model turns only with
`ANTHROPIC_API_KEY=sk-dummy` against a mock Messages API on 127.0.0.1). Each claude also got what `buildChildEnv` sets for a claude child
(`CLAUDE_CODE_ENTRYPOINT=sdk-ts`, `CLAUDE_AGENT_SDK_CLIENT_APP` and `CLAUDE_CODE_STARTUP_FAILURE_RESULTS=1`), MuxCode's own code was bundled
from the repo's sources with its esbuild, and one rule was new: every claude ran under `sandbox-exec` with outbound network allowed to
loopback only, so nothing left the Mac and every server feature flag sat at its built-in default. The fakes logged 168 calls, every one
`security find-generic-password -a alex -w -s <svc>`, and no `open` or `osascript`. The made-up login files (below) were deleted after
each run and no lab process was left. On both binaries the CLI wrote outside the scratch dirs in two places: background output under
`/tmp/claude-<uid>/<cwd slug>/<session>/tasks/` (removed by hand) and the messaging socket `/tmp/cc-socks/<pid>.sock` (removed by the CLI
at exit).
- Item 1 (§1.3): 9 cases per binary — `D`, `D/`, SECURESTORAGE `""`, the variable unset under the scratch `HOME`, SECURESTORAGE `D` beside
  `E`, `$HOME/.claude`, an NFD path (hashed as NFC), a `/private` path (no realpath) and a literal `~/.claude-work` (which also creates
  `./~/.claude-work/` in the cwd); 2 calls per run, the sorted argv logs (18 lines) byte-identical, every suffix sha8 of the string, and
  the three naming functions byte-equivalent but for their names [B]. `auth status` on a fresh dir: exit 1, empty stderr, the same JSON
  and side-effect files on both, the JSON now ending with `"loginExpiresAt": null` (§1.6). **Held.**
- Item 4 signed out (§5.6, §5.14): additive only. `initialize` (about 240 ms) has 2.1.319's 23 keys plus `other_hook_ask_outranks_host:
  true` (`@internal`: the `can_use_tool` carries another PreToolUse hook's ask reason over the host's own, which matters only to a host
  that registers hooks; MuxCode registers none). `capabilities`, `system/init` (31 keys, 15 capabilities, 54 tools: 26 built-in and
  MuxCode's 28), the unknown-subtype error (no `error_code`), `get_settings` (the same `applied` keys), the signed-out `get_usage` and
  `list_models` (equal to `initialize.models`) are unchanged, and `get_binary_version` answers 2.1.321. `get_context_usage` keeps its keys
  and window (1,000,000, autocompact 967,000) but counts tool definitions lower, 21,303 tokens to 15,332 signed out (`system_tools` 15,305
  → 9,664, `system_tools_deferred` 23,278 → 15,516, `mcp_tools` 1,120 → 747, `mcp_tools_deferred` 5,919 → 3,947; `mcp_instructions` 910
  on both): 2.1.321's "no longer overcount tool definitions", which lowers MuxCode's context meter with nothing to change. MuxCode's own
  `initialize` with both in-process servers, answered by its bundled `McpServerSession` (not run since 2.1.292): both `parked`, no
  `mcp_message` at all, 18 and 10 tools at once, `already_connected` on a second `initialize`; manifests at 2025-06-18 give
  `protocol_version_mismatch` and a live handshake (§5.14). The signed-out turn reads "Not logged in · Please run /login" on both, and the
  close then exits 1 (§5.4). **Held.**
- Item 6 (the header): sha256, size and manifest agree, `codesign --verify --strict` passes, and `--version` (writing nothing, no keychain
  call) and `get_binary_version` read 2.1.321. The 0.3.321 manifest's `testedWrapperVersions` runs 0.3.287–0.3.319, without 0.3.297,
  0.3.298, 0.3.313 or 0.3.321 itself. **Match.**
- Item 7 (§5.10): the 18 steps with Haiku 4.5 named by id (each `set_model` to it made one validation request to the mock, an alias none)
  are identical on both and equal the table, and `--model haiku` with a settings-file ultracode starts at medium / on. The coupling table
  on `--model fable` (13 requests): the rule held at every step; 2.1.319, on Fable 5.1, matches the table, and 2.1.321's Fable 5.2 starts
  at medium, so `{effortLevel:null}` reads medium / off. **Held**, with that one row.
- This release's checks. `interrupt_send_now_v1` and `ask_user_question_unanswered_v1` are still in `system/init.capabilities` [E], from a
  static list with no flag gate (only `mcp_call_check_permissions_v1` is gated, by `tengu_quiet_turnstile`, default on) [B].
  `afkTimeoutMs` (§5.5): never in a card's input, and an answer that adds it is refused by 2.1.321. A stopped background command over
  1,000 characters (§5.8): the frame's summary whole, the transcript's trimmed on 2.1.321, the time-limit suffix kept both ways and read
  by MuxCode's reducer; the 30-minute background default unchanged. The texts `startupFailure.ts` reads (§5.15): the proxy text
  byte-identical, the kill-switch template identical [B] and read by both regexes, and `config_file_invalid`'s text captured. The "login
  reached its time limit" texts (§1.6), captured for an SDK host and a desktop host from a made-up blanked login (empty-string tokens,
  `loginEnded: "time_limit"` in a plaintext `.credentials.json`, which the CLI read once the fake `security` failed). Fable 5.2 in the
  lineup (§5.6). `credential_expires_at` appeared in no lab result (signed out, the dummy key, the blanked login). Read from the binary
  besides: the MCP description cap, 4,096 (§5.14), mods Claude writes (§5.9), `org_locked_thinking` on Fable 5.2 and Haiku 5.5 (§3.4) and
  `denyInsteadOfPrompting` (§5.19).

**On real accounts** [R] (2026-11-10, `npm run test:live`: `tests/live/realSetup.test.ts` on the owner's two real Claude profiles, a
personal account and a Team seat, haiku, the bundled 2.1.321): **6 passed, 1 skipped** — the scan, both probes and `get_usage`, a new
session, a full-history fork onto the default profile, a summary handoff back and the cleanup; case f (the Sonnet 5.5 turn and its fork,
which needs `MUXCODE_LIVE_SONNET=1`) was skipped. The first run failed at case a: a shell alias named `claude` now launches a second
profile, which the scan proposes as `claude-2` because the default account holds `claude` (`naming.ts` `proposeAlias`), and the test had
assumed a shell alias's name is never taken. It now accepts the numbered fallback only when another account holds that name (ARCHITECTURE
§9.80), and the next run passed. Its diagnostics, written by a run of cases a and b just after: both profiles list the same 14 model rows,
a Fable 5.1 row among them (§5.6); `get_usage` gave both a weekly and a Fable weekly window and the Team seat a 5-hour one as well, which
the personal account's answer did not carry; and the personal account's `initialize` named its plan `Claude Ultra` (§5.6).

In the repo: the bump (`npm install -w apps/desktop --save-exact @anthropic-ai/claude-agent-sdk@0.3.321` from the root; in
`package-lock.json` only the SDK and its eight platform packages moved), the fake CLI and the literal tests moved to 2.1.321
(ARCHITECTURE §7, §9.80), and `npm run build` and the E2E suite ran; the counts are in the change's commit. **Not run in this
pass:** items 2 (the login surface) and 3 (resume and fork, the writer/reader pairs), and item 5 as a lab step (its type diff is the review's, §5.19); §5.6's other control requests; §5.4's
stdin close and SIGTERM with a background shell running; item 1's `USER` unset, `USER=""` and invalid rows, since every lab process had `USER=alex` (the rule that reads
it, `USER` or the OS user name tested against `^[a-zA-Z0-9._-]+$`, else `claude-code-user`, is identical in both [B]), and a
`/tmp`-symlink row beyond the `/private` one; the kill switch raised for real (§5.15) and the terminal's time-limit text (it needs a pty;
§1.6), both [B] only; whatever a server feature flag decides, all of them at their defaults here (the background limits, the no-answer
offer behind `tengu_mellow_kestrel`, `mcp_call_check_permissions_v1`, the org-thinking warning behind `tengu_lexical_glade`); mods Claude
writes in `auto` and `bypassPermissions` (§5.9) and `denyInsteadOfPrompting` (§5.19), read only; a successful login, and the date of a
live login (the scan ran `auth status` on every real profile it found, but no diagnostics keep the date; §1.6); case f, so Sonnet
5.5's thinking across organisations stays unverified, as do Fable 5.2's and Haiku 5.5's (summary item 5, §3.4), and the limited path
(§4.2), which no case reaches; `npm run dist` and the packaged binary's `cmp`, `--version` and signature, so the installed app keeps
2.1.312 until `npm run install:local`.

**What the 2.1.321 → 2.1.322 pass (2026-11-12) ran**, offline and on both binaries side by side (both unpacked from their npm tarballs;
2.1.322's is byte-identical to `node_modules`), through a lab kit and throwaway probe scripts (not committed). The kit's rules: every
claude went through one launcher, which ran it under `env -i` with a scratch `HOME` and `TMPDIR` and, by default, a scratch
`CLAUDE_CONFIG_DIR`, `USER=alex` and what `buildChildEnv` sets for a claude child (`CLAUDE_CODE_ENTRYPOINT=sdk-ts`,
`CLAUDE_AGENT_SDK_CLIENT_APP`, `CLAUDE_CODE_STARTUP_FAILURE_RESULTS=1`), and a fake `security` (logs its argv, exits 44), `open` and
`osascript` first on `PATH`, inside a `sandbox-exec` profile that allows no network beyond the Mac itself and no name lookups, refuses to
exec `security`, `open`, `osascript` and `launchctl`, leaves nothing under `/Users` readable, and allows writes only in the lab folder,
the per-user temp folders under `/private/var/folders`, `/dev`, and the CLI's own names and zsh's here-document files directly in `/tmp`.
Model turns ran only against a mock Messages API on 127.0.0.1, with `ANTHROPIC_API_KEY=sk-dummy` or, in the subscriber cases below, the
made-up login's bearer token, so every server feature flag sat at its built-in default, but for the per-model allowlist
`tengu_usage_overage_included_models`, which four `get_usage` cases put into the scratch `.claude.json` as a profile that has fetched its
flags holds it. For the subscriber cases the probes used a made-up claude.ai login (made-up token strings and a placeholder
`oauthAccount` in a scratch plaintext `.credentials.json` and `.claude.json`, which the CLI read once the fake `security` failed, deleted
after each run), the mock scripted with the unified rate-limit headers the binary parses, and for the usage endpoint a loopback stand-in
that ends TLS for `api.anthropic.com`, reached through the CLI's own `HTTPS_PROXY` with a throwaway CA: so the limited path ran, for the
first time in any pass, on answers the lab made up. MuxCode's own code (`McpServerSession` and both servers' tool lists,
`startupFailure.ts`, `settingsErrors.ts`, `classify.ts`, `signInLossFromText`, `background.ts`, `UsageMonitor`) was bundled from the
repo's sources with its esbuild. Every process ended, no made-up credential file was left, and the fakes logged only `security
find-generic-password` calls but for item 2's eight `security delete-generic-password` (its `auth logout` runs, four per binary) and two
`open` with the automatic URL (its login with `BROWSER` unset, one per binary); no `add-generic-password`, `security -i` or `osascript`
anywhere. Two verifiers re-read the subscriber probes' raw logs with code of their own (§4.3, §4.5).
- Item 1 (§1.3): 17 cases × `auth status` and `auth status --json` × both binaries (68 runs), each in a fresh scratch root at the same path
  for both: the 2.1.321 pass's nine, the `/private` path's `/tmp` spelling, a path through a symlink (hashed as given; the files land in
  the target), `CLAUDE_CONFIG_DIR=""` (the default account's unsuffixed items, `configDirectory: ""`), a literal `$HOME/.claude`, and the
  rows that pass skipped: `USER` unset (account `unknown`, with `LOGNAME` set or not), `USER=""`, `bad user` and `bad!user`
  (`claude-code-user`). Two calls per run, four when a record sits in the plaintext fallback; the sorted argv logs (68 lines per
  binary) byte-identical; every suffix the sha8 of the exact NFC string, by two tools; MuxCode's `credentialsServiceName()` agreeing in
  every case that leaves SECURESTORAGE unset. The naming functions, the keychain chunk and the prefetch are equal but for names, the
  constants unchanged [B]. **Held.**
- Item 2 (§1.8), not run since 2.1.316: 23 scenarios × both binaries, 20 of them twice — the three stdout lines, the manual and automatic
  URLs, `BROWSER` and `open`, the listener, a wrong or missing state, no code, bad pastes, stdin EOF, OSC-8 under three triggers, the
  `--email`, `--sso` and `--console` URLs — and `auth logout` and `auth status` with a dummy key and in Vertex mode. All identical, and
  `LoginRunner`'s patterns read all 46 outputs as they should. **Held**; what turned up beside the scope is in §1.8.
- Item 3 (§3.2–§3.4, §5.9) with the mock: `--help` (byte-identical), a new session, resume by id and by absolute path (the same profile,
  the other, another cwd, a renamed copy), MuxCode's continuation across two scratch profiles, the not-found outputs, the slug of seven
  folders, all four writer/reader pairs with model turns (a fork keeps each copied record's `version`, a resume appends with the
  reader's), the same 20 record kinds, and plan mode on a resume and a fork. **Held**, with §3.2's NFC and §3.3's missing key corrected on
  both.
- Item 4 (§5.6, §5.14), signed out and with the dummy key: `initialize` (23 keys; 24 with a manifest), `system/init` (30 keys, 15
  capabilities, 26 built-in tools; 30 keys with MuxCode's two servers too, where the 2.1.321 pass counted 31: not reconciled),
  `get_settings`, `get_usage`, `list_models`, `get_context_usage`, `mcp_status`, the unknown-subtype error, 41 answers of 14 other control
  requests, the whole Messages request and the transcripts: identical but for the version. MuxCode's own `initialize` with both in-process
  servers, answered by its bundled `McpServerSession`: both `parked`, no `mcp_message` before a `tools/call`, 18 and 10 tools at once,
  `already_connected`, and the mismatched and malformed manifests and one tool call per server as before (§5.14). **Held.**
- Item 5 (§5.19), a lab step this time: every file of the two SDK packages read as data; one doc-comment line; the key types and the four
  prefix constants byte-identical; a scratch `tsc` of `protocol.ts` and the contract test against both versions, exit 0, and exit 2 for an
  injected error; the contract test's one gap, a renamed `resolvedModel`. **Held.**
- Item 6 (the header): sha256 and size against 0.3.322's `manifest.json`, the npm copy and `node_modules` alike; `codesign --verify
  --strict`; `--version` (writing nothing, no keychain call) and `get_binary_version`. **Match.**
- Item 7 (§5.10): with the dummy key, the 18 steps with Haiku 4.5 named by id (one validation request per `set_model` to the id, three per
  binary) identical on both and equal to the table; signed out each `set_model` to the id answers `check_failed`; the alias `haiku`
  identical both ways, and `--model haiku` with a settings-file ultracode starts at medium / on. The coupling table on `--model fable`,
  both ways, equal to the table with 2.1.321's medium row. The handlers behind them are the same code but for names [B]. **Held.**
- Item 8 (§5.17): its live half needs a Pro or Max account and was not run; read in 2.1.322 [B], the stub, the interactive-only
  condition and the gate are unchanged.
- The two binaries compared as data [B]: every Mach-O section outside `__BUN,__bun` byte-identical (the same Bun runtime); 3,166 embedded
  modules in each, and 2,908 of the 2,917 JavaScript modules the same once the minifier's names, the version comment and the version,
  build-time and commit literals are set aside (every identifier's binding checked); the other nine hold fast mode's own code (the catalog
  capability `vertex_fast_mode`, the availability rules, the request retry's refusal handling, `/fast`, the settings panel, interactive
  texts, one settings description) and two naming accidents in code that never runs. The same environment-variable names, settings schema
  (200 entries), feature flags (3,655 `tengu_*` names), control-request subtypes, limit prefixes and texts, sign-in texts and start-up
  failure sites in both. The 134 MB bytecode cache beside the sources was not decoded; its printable strings differ only where the sources
  do.
- This release's change, fast mode on Vertex, ran in a Vertex-shaped session against the mock (§5.6), which MuxCode never starts by
  itself; the 21 first-party fast-mode cases were identical on both. **Changed**, outside MuxCode's use.
- The subscriber path on the made-up login (§4.2, §4.3, §4.5): the limited path in 49 cases on Max, Pro, Team and Enterprise seats, with
  the base URL at the mock and again with the CLI told to treat it as first party (`_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`, which
  MuxCode never sets), credits refusals on six models and every credits reason, the paused and org-service texts, the one-shots and `auth
  status`; and `get_usage` in 53 scenarios per binary through the TLS stand-in (the endpoint answering, failing nine ways, a cache under and
  over 1 h old, calls within and beyond 60 s, a session after a served turn, `/usage`). All the same on both binaries (49 of 49 cases in
  each mode, 31 error texts, 72 of 72 `get_usage` answers in the limited sessions, 69 of 69 probe answer pairs), and the limit and usage
  code the same but for names [B]. **Held**; what it showed about MuxCode is in §4.3, §4.5 and ARCHITECTURE §9.81.
- **Corrected in the docs**, each the same on both binaries: §1.6 (a name lookup on every `auth status` run, the `--text` line of an
  unusable login, the lock folder left by most runs, not all), §1.8 (the refused-code, `error=` and failed-exchange texts), §3.2 (NFC),
  §3.3 (no `startup_failure_reason` key), §4.1 (the `get_usage`, `cachedUsageUtilization` and error-frame rows), §4.2 (seven transition
  prefixes, the Fable-only credits sentence at default flags, the plan-dependent Sonnet label, Enterprise retries), §4.3 (a seeded answer
  has no `limits` key, the 60 s write throttle, the saved copy answered without asking while under 60 s old, every failure seeds,
  failures remembered per bearer, `usage_report` against `get_usage`), §4.5 (the early-reset rule), §5.1 (no `modsCommit`), §5.4
  (SIGTERM's frames and timing, the `queue-operation` record, a resume or fork after a SIGTERM stop), §5.5 (`afkTimeoutMs` in a model
  call, `server_policy_ask_only`), §5.6 (Haiku 5.5's window, `[1m]` ids, rows for unlisted ids, `feedback_mode`, `set_model`'s answer,
  `haiku` in plan mode, fast mode), §5.8 (`stop_task`'s summary, the reload gap), §5.10 (`modelSettings`, `effective.ultracode`), §5.14
  (tool search against a loopback base URL), §5.15 (`cwd_unavailable`, `initialize_not_first`'s text, the reasons written without the
  variable, `temp_dir_unusable`'s folder). And §5.17, the one that differs between them: its gate is `Yar()` in 2.1.322, where 2.1.321
  named it `qar()`.

In the repo: the bump (`npm install -w apps/desktop --save-exact @anthropic-ai/claude-agent-sdk@0.3.322` from the root; in
`package-lock.json` only the SDK and its eight platform packages moved), the fake CLI and the literal tests moved to 2.1.322 (Haiku 5.5's
window is 1M in the fake now), `UsageMonitor.applyProbe` lifts a block only on a reading with a `limits` array, dated 90 s before its
probe (§4.5), the contract test pins the `initialize` keys `probe.ts` reads, `temp_dir_unusable`'s sentence names `/tmp` and keeps the
CLI's line, two code comments were corrected, and E2E journey 04's world was fixed, which is no pin change (ARCHITECTURE §7, §9.81); the
checks and their counts are in the change's commit. **Not run in this pass:** anything on a real account — `npm run test:live` is the
owner's: the lineup and `get_usage` a subscriber sees on 2.1.322, and whether the real endpoint always sends `limits` as an array, which
the early-reset rule needs in order to lift at all (§4.5) — so the limited path stands on the mock's made-up answers; a real Vertex
endpoint, fast mode for a subscriber and the cooldown's end; whatever a server feature flag decides (`tengu_calm_seal`'s credits-only
families, `tengu_mellow_kestrel`'s no-answer offer, `tengu_lexical_glade`'s org-thinking warning, `tengu_malort_pedway`'s computer use and
the rest, all at their defaults but the allowlist above); a sign-in's end date printed (no lab run produced one, §1.6), a successful
login and a code the server refuses; the terminal's own texts (they need a pty); a `security` failing with a status other than 44; the
start-up failures that need managed policy, a sign-in, a gateway or a server answer, `cli_version_too_old` raised for real,
`sandbox_required_unavailable` (attempted, not produced) and the background-holder and worktree reasons; §5.4's host-dies case; a credits
refusal repeated after more than 30 s and the Claude terminal's path for one ([B] and code only, §4.5); MuxCode's `usageReset.test.ts` in
the lab (its imports reach `/usr/bin/security`, `launchctl` and `/usr/bin/open`) and `backgroundDisk.ts`; item 8's live half; and
`npm run dist` with the packaged binary's `cmp`, `--version` and signature, so the installed app keeps its CLI until
`npm run install:local`.

**`permissions.blockWritesOutsideWorkingDirectories`, new in 2.1.314** [E] (2026-10-30, the same lab; a cwd that is a git worktree, one
`--add-dir`, a mock that scripts each tool call, about 45 calls in each of 30 sessions on 2.1.314 with the key on and off, and 15 on 2.1.312, which
ignores it: 630 comparable rows, no difference). MuxCode does not set it yet. In `acceptEdits`, `bypassPermissions`, `dontAsk` and `default`:
- `Write`, `Edit` and `NotebookEdit` outside the cwd and the `--add-dir` folders are refused after symlinks and `..` are resolved, as an
  `is_error` tool result the turn survives. The host gets no `can_use_tool` (0 of 307 refusals), so no allow rule and no host allow lifts it.
  Subagents inherit it. A deny rule that also applies words the refusal instead; both refuse. `auto` was only partly observable: every
  covered case was refused with the setting's own text before any classifier verdict, and the mock cannot play the classifier beyond that.
- **Inside the working directories** it refuses only `.claude/settings.json` and `.claude/settings.local.json`, at any depth and in an
  `--add-dir` folder, case-insensitively. `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `.claude/{skills,commands,agents,hooks}/*`
  stay writable, and so does everything else in an `--add-dir` folder.
- **Exempt:** the project's auto-memory directory (for a worktree cwd, the main checkout's slug). The plans folder is not exempt as a whole: an
  arbitrary file there was refused. The session's own plan file, the scratchpad and the job folder were not run.
- **Not limited:** a Bash write outside the cwd went through in every mode that ran Bash. MCP tools, hooks and memory tools are outside it by
  the type docs [S].
- `EnterWorktree` and `ExitWorktree` leave `system/init.tools` (26 tools to 24), even when the cwd is already a worktree.
- It is not stored in the session: a `--resume` without the key is unblocked, so it is re-passed on every spawn, as `permissions.deny` is.
  True in any source wins (`--settings`, project, local or user); a `false` anywhere never lifts it, and a `true` in any of those files sets it.
  On 2.1.316 the write block's table held (45 calls in each of `acceptEdits` and `bypassPermissions`).
- **`permissions.blockReadsOutsideWorkingDirectories`** [E] (2.1.316): a `Read` outside the cwd, or through a symlink out of it, is refused in both
  modes; Bash `cat` is not limited; Grep and Glob are not in this build's tools, so they were not run. **`permissions.blockReadsExemptPaths`** (new in
  2.1.316) lets named outside files and folders through, a folder's children and a cwd symlink to an exempt file included; it allows nothing by itself
  (`acceptEdits` still asks the host once per read), and entries that start `~`, hold `..` or are relative are ignored. That only `--settings` is
  honoured, and that writes to the paths stay refused, are the schema text's [S], not run.
---

## 9. Architecture recommendation

### 9.1 Options compared (assumed developer: strongest in Swift)

| Criterion | (a) Electron + React + TS, Agent SDK in main | (b) SwiftUI native, stream-json direct, prior-app reuse | (c) Tauri + Node/Bun sidecar |
|---|---|---|---|
| Fit with the real integration surface | Good types for free, but the SDK's defaults are traps (empty prompt persisted into transcripts, env replace, forced permission mode) and must be overridden | Direct: the protocol is small NDJSON; the app needs ~10 control subtypes plus `can_use_tool` | Same SDK traps plus an IPC hop |
| Multi-account correctness | Per-spawn env fine; SDK session helpers race on process-global `CLAUDE_CONFIG_DIR`, so JSONL reading gets reimplemented anyway | Per-`Process` env is explicit; the app reads JSONL itself by design | Same as (a) inside the sidecar |
| macOS-specific plumbing (keychain attribute checks, `security` PATH, FSEvents JSONL tailing, launchd env capture, `auth login` BROWSER helper, menu bar extra, notifications) | Possible via Node child_process/fs; menu bar and notifications via Electron | Native and natural; menu bar extra and notifications are first-class | Split across Rust and JS |
| Reuse of the earlier app (discovery, snapshots, projection, pricing, JSONL readers, theme) | Port to TS | Copy Swift source (section 7) | Port to TS or Rust |
| Chat UI richness (streaming markdown, code, diffs, terminal) | Best ecosystem (markdown-it, Monaco/diff, xterm.js) | SwiftUI alone is weak for rich markdown/diffs; fix with a WKWebView transcript renderer (bundled JS, no Node) + SwiftTerm for terminals | Web UI, same as (a) |
| Runtimes shipped | Electron (Chromium + Node) + claude binary | Swift app + claude binary | Rust + WKWebView + Bun sidecar + claude binary |
| Tracking CLI/protocol changes | Bump SDK version (but SDK and CLI move together anyway) | Hand-maintained Codable types; mitigated by pinning and schema-diffing `sdk.d.ts` | Bump SDK |
| Developer fit | New stack unless you write React daily | Strongest stack here; the prior app's source and design language carry over | Three languages |
| Memory and footprint (irrelevant on a current Mac, but noted) | Highest | Lowest | Low |

### 9.2 Decision: **(b) SwiftUI native, speaking stream-json directly**

Reasons, in order of weight:
1. **The work is macOS process, env, keychain and filesystem plumbing, not Agent-SDK features.** The hard parts found in this research are native-shaped:
   - exact env construction per account (`USER`, `HOME`, PATH resolution of `security`);
   - attribute-only keychain checks;
   - an `auth login` helper and process lifecycle;
   - tailing JSONL across profiles, including `subagents/`;
   - locks and pid checks;
   - a menu bar meter.
2. **The SDK adds little and costs correctness here.**
   - Its session helpers are unusable for concurrent multi-account reads.
   - Its defaults silently degrade sessions: the empty system prompt is even persisted into transcripts and carried across accounts.
   - The protocol it wraps is small and verified (5.6). The SDK's `sdk.d.ts` remains the schema reference.
3. **Reuse and velocity.** The earlier app's Swift code (discovery, projection, pricing, JSONL and cost readers, snapshot store, theme) drops in as copied source. There is no second language.
4. **Rich rendering is solved without Electron.** Use a WKWebView per conversation for streamed markdown, code highlighting and diffs, fed by Swift over `WKScriptMessageHandler`. Use SwiftTerm for an embedded terminal ("Open in Terminal", or running interactive `claude` for TUI fans).

**Rejected:**
- **(c)** is Conductor's architecture. It makes sense for a cross-platform product with Codex support, but for a macOS-only personal tool it means three runtimes for no gain.
- **(a)** is the right choice only if you prefer React/TS UI work over Swift, or wants the Harness to become cross-platform. If (a) is chosen anyway: construct `env` fully, always pass the `claude_code` preset, set `permissionMode` explicitly, pin `pathToClaudeCodeExecutable`, and never use the session helpers or `sessionStore`.

**Stopgap before the app exists [D][S]:** a conductor-hats-style router (`claude_code_executable_path` script that sets `CLAUDE_CONFIG_DIR` per workspace) gives per-workspace accounts inside Conductor today. It has no mid-conversation continuation and no cross-account meters.

### 9.3 Shape of the (b) build

```text
ClaudeHarness.app (SwiftUI, macOS 14+)
├─ AccountStore            accounts (1.2), SQLite via GRDB; exact configDir strings
├─ ProfileScanner          setup scan (2): rc parser, keychain attribute dump, .claude.json reader, auth status
├─ ChildEnvironment        env recipe (1.5); login-shell env capture; PATH sanity for `security`
├─ AuthLoginRunner         `claude auth login` driver (1.8): BROWSER helper, OSC-8 strip, paste, timeout, post-checks
├─ ClaudeBinary            pinned binary manager: download @anthropic-ai/claude-agent-sdk-darwin-arm64@<ver> tarball,
│                          verify sha256 from the SDK manifest.json (2.1.280: 387a5c5d…229d; 2.1.273 was 953e9880…93fb), or use the identical
│                          ~/.local/share/claude/versions/<ver>; version gate via system/init.claude_code_version
├─ ClaudeProcess           Process + pipes, NDJSON reader/writer, request-id correlation, keep_alive, stderr drain
├─ SessionController       initialize (no systemPrompt), user frames, interrupt/set_model/set_permission_mode,
│                          can_use_tool → approval UI, get_context_usage, rename_session; frame → view-model
├─ UsageMonitor            rate_limit_event ingest; get_usage probes per idle account (4.7); cachedUsageUtilization
│                          fallback; JSONL tail (FSEvents) for sessions not owned by the app; classification (4.5)
├─ ContinuationService     ranking (4.6), pre-checks, stop/lock/fork procedure (3.5), lineage (3.9)
├─ TranscriptIndex         scans every profile's projects/ (compact JSONL reader; no writes), sessions/ registry
├─ UI                      sidebar (repo → worktrees → conversations), WKWebView transcript renderer, composer with
│                          account picker + meters, limit card, setup sheet, menu bar extra, SwiftTerm terminal pane
└─ Tests                   golden NDJSON fixtures recorded from the pinned binary; lab-mode integration tests with a
                           fake `security` and a mock API (8.4)
```

Operational rules:
- **One CLI process per live conversation segment**, launched with that account's environment.
- **Probes** are short-lived processes. Optionally keep one warm process per account, but it carries that profile's MCP servers.
- **Never** set `CLAUDE_CONFIG_DIR` for the default account.
- **Never** read token values.
- **Never** write into imported profiles, except for what the CLI itself writes.
- **Keep the pinned CLI within a few releases of the user's auto-updated terminal CLI.** Both write the same transcripts. Older binaries reading newer records is expected to be tolerant (append-only JSONL, unknown types ignored), but that is unverified [I]. Surface a warning when the installed CLI is newer than the pinned one.

---

## 10. Grok Build CLI 1.0.77

Grok Build is xAI's coding CLI, `grok`. This section is what a wrapper needs to drive it next to Claude Code: one `GROK_HOME` per
Grok account, ACP over stdio, and how sign-in state, sessions and limits look from outside. Verified on 2026-10-21 against 1.0.62.

**Tags.** The tags are those of "How to read this", with these meanings for Grok:
- **[R]**: a run of 1.0.62 in a home signed in to a real subscription account, with real model calls.
- **[E]**: a run of 1.0.62 in an empty scratch `GROK_HOME` (no credentials), mostly with `HOME` pointed at an empty dir, or against a
  fake OpenAI-compatible model with its own key.
- **[D: NN-file.md]**: the user guide bundled with the CLI, `<GROK_HOME>/docs/user-guide/NN-*.md`.
- **[S]**: `--help` output, the npm package's source, or text in the native binary. A string proves the text exists, not the behaviour.
- **[I]**: inferred, not verified.

A run beats the docs. Where they disagree, the text says **Doc ≠ 1.0.62** or **Help ≠ 1.0.62** and states which is true. Everything
prefixed `_x.ai/` and every frame shape below is undocumented or wrongly documented: re-verify it on every CLI update.

### 10.1 Install, version, binary location

- **Package.** Installed with `npm i -g @xai-official/grok`.
  - The package's `bin/` holds `grok`, `grok-native`, `grok-bootstrap.js` and `postinstall.js` [S].
  - `grok` on PATH resolves to `$(npm root -g)/@xai-official/grok/bin/grok`, which links to `grok-native`, the Mach-O binary [S].
  - `grok-native` is byte-identical to `<GROK_HOME>/bin/grok-1.0.62`, the managed copy, and `<GROK_HOME>/bin/grok` also exists [S].
- **Where postinstall and bootstrap install.** Into `${GROK_HOME:-~/.grok}/bin` [S] (the npm package's source). So the managed copy
  lands in whichever home was set at install time.
- **Version strings** [E]:
  - `grok --version` prints `grok 1.0.62 (1474f9cbdd91)`.
  - `grok version --json` prints `{currentVersion, channel}`.
- **Almost every invocation writes into `<GROK_HOME>`.** Even `--help` and `version` extract `docs/`, and the first run creates
  `README.md`, `agent_id`, `config.toml` and more (§10.2) [E]. The one exception found is the `--version` flag, which wrote nothing into
  an empty or missing home (§10.12) [E].
- **Auto-update:**
  - `[cli] auto_update` defaults to `true` [D: 05-configuration.md].
  - `GROK_DISABLE_AUTOUPDATER=1` turns it off [D: 14-headless-mode.md].
  - `--no-auto-update` is accepted but hidden from `--help` [E].
  - Updates are suppressed when stderr is not a TTY [D: 14-headless-mode.md].
  - "the stdio agent skips its background update unless it runs from the managed install (`$GROK_HOME/bin/grok`)"
    [D: 14-headless-mode.md].
  - A Terminal-tab TUI has a TTY, so it can self-update [I].
  - Version bounds can be set with `cli.minimum_version`, `maximum_version` and `required_*` [D: 05-configuration.md].
- **Wrapper rule:**
  - Pin an absolute path to the npm `grok-native`, as MuxCode pins the `claude` binary (§5.1).
  - Set `GROK_DISABLE_AUTOUPDATER=1`.
  - Don't run `<GROK_HOME>/bin/grok`.

### 10.2 Homes and isolation

**`GROK_HOME` relocates a home's state.** The default is `~/.grok` [D: 26-config-reference.md].
- **What moves with it** [D: 14-headless-mode.md, 26-config-reference.md, 12-project-rules.md, 22-permissions-and-safety.md][E]:
  - `config.toml`, `auth.json` (plus `auth.json.lock`), `mcp_credentials.json`
  - `sessions/`, `logs/unified.jsonl`, `memory/`, `skills/`, `personas/`, `crash/`, `trace-exports/`, `worktrees/`, `worktrees.db`, `rules/`
  - `agent_id`, `experiments_state.json`, `managed_config.toml`, `requirements.toml`
  - `installed-plugins/`, `docs/`, `bin/`, `leader.sock`, `leader.lock`
- **Nothing is written under `$HOME`** [E]. Checked with `HOME=<empty dir>` and `GROK_HOME=<scratch>`, across:
  - ACP `initialize`, `session/new`, `session/load` and `session/list`
  - headless `-p`, `-r`, `-c` and `--fork-session`
  - `sessions list` and `sessions search`
  - `export`, `usage`, `du`, `inspect`
  - starting a leader
- **The home is reported back** [E]:
  - `grok inspect --json` lists `configSources.layers[{role:"user",path:"<GROK_HOME>/config.toml"}]`.
  - `grok du --json` returns `{schema_version:3, grok_home:"<GROK_HOME>", …}`.
- **What a fresh home contains** [E]:
  - `.config-init.lock`, `.metadata_version`, `README.md`, `agent_id`, `auth.json.lock`
  - `config.toml` (52 bytes, generated)
  - `docs/user-guide/*`, `installed-plugins/registry.lock`, `logs/unified.jsonl`, `managed_config.lock`
  - `sessions/session_search.sqlite`, `worktrees.db`
  - no `auth.json`
- **Multiple accounts.** One home per account works but is not documented [E].
  - Two homes ran side by side with separate sign-ins.
  - The only documented way to switch accounts is `grok login`, "replacing your cached session" [D: 02-authentication.md].
- **Each home gets its own `agent_id`**, which is used for experiment bucketing [D: 26-config-reference.md][E]. So two homes can get
  different default models or features (§10.5, Models).
- **A symlinked `GROK_HOME` is refused** when the sandbox starts [D: 18-sandbox.md].
- **Grok writes into `<GROK_HOME>/config.toml` itself:**
  - On first run it appended `[marketplace] default_skills_installs_purged = true` [E].
  - `/settings` and dashboard pins also write there [D: 05-configuration.md, 23-dashboard.md].
  - For settings MuxCode owns, use the JSON overlay `GROK_CONFIG` instead. It accepts only `models`, `features`, a narrowed `toolset`
    and the `shell_environment_policy` filters [D: 05-configuration.md].

**The leader is per home and off by default.**
- **Off by default:** it runs only with `--leader`, `[cli] use_leader = true`, or `grok agent leader` [D: 02-authentication.md][S]. No
  headless or ACP run created `leader.sock` [E].
- **Help ≠ 1.0.62.**
  - `--help` gives the default socket as `~/.grok/leader.sock`.
  - On 1.0.62 it is actually `<GROK_HOME>/leader.sock`, next to `<GROK_HOME>/leader.lock`, which holds the pid [E].
  - `grok leader list --json` run from the default home did not see a leader running in a scratch home [E].
  - Its output shape is `[{pid, pidFromLock, pidLive, classification:"Reachable", socketPath, lockPath, wsUrlSuffix}]` [E].
- **Socket path limit.** A 139-byte socket path, over the macOS limit of 104 bytes, made `grok agent leader` fail with "Timeout waiting
  for IPC socket to be created". Non-leader runs were unaffected [E].
- **One lock dir is shared by every home:** `/tmp/grok-file-lock-<uid>/`, which holds slot files such as `leader.lock.<hash>.slot` [E].
- **Wrapper rule:**
  - Always launch `grok agent --no-leader stdio` ("Start a new agent even when config enables leader mode") [S].
  - Strip `GROK_LEADER_SOCKET` [S].
  - Never pass `--leader-socket`.
  - Never run `grok leader kill`, which will "Stop all running leader processes" [S].

**State that stays global, outside `GROK_HOME`:**
- **Claude, Cursor and Codex compatibility sources are read from `HOME` and the project**, and every cell defaults to on
  [D: 05-configuration.md]:
  - `~/.claude/skills/`, `~/.claude/rules/`, `~/.claude/` named files (CLAUDE.md and the like), `~/.claude.json` (MCP),
    `~/.claude/settings.json` hooks
  - `~/.cursor/...`, and the project's `.claude/` and `.cursor/`
  - `.mcp.json`, unless the Claude import marker is set [D: 07-mcp-servers.md]
- **Permission rules and `defaultMode`** come from `~/.claude/settings.json`, `~/.claude/settings.local.json` and the project's
  `.claude/settings*.json`, "walking up to the repo root" from the launch folder [D: 22-permissions-and-safety.md]. No compat cell covers them: with all ten cells off, an ACP session still
  ran with `~/.claude/settings.json` `defaultMode:"acceptEdits"`, in a folder `grok inspect` reported trusted (§10.12) [R]. Whether it
  applies in an untrusted folder was not tested.
- **`grok inspect` also checks** `/Library/Application Support/ClaudeCode/managed-settings.json` [E].
- **The binary references `CLAUDE_CONFIG_DIR` and `CODEX_HOME`** next to code that parses foreign session files [S].
- **Admin layers:** `/etc/grok/managed_config.toml`, `/etc/grok/requirements.toml`, and the macOS MDM domain `ai.x.grok`
  [D: 26-config-reference.md].
- **Grove:** `~/.config/grove/config.toml`, plus the Grove daemon socket (`XDG_RUNTIME_DIR`, `GROVE_CONTROL_SOCK`) [D: 27-grok-clone.md].
- **tmux:** `~/.tmux.conf`, which only `grok doctor fix` edits [D: 21-terminal-support.md].
- **Unverified.** The docs write these paths literally as `~/.grok`, and it is not known whether they follow `GROK_HOME`:
  - `~/.grok/leader.log` [D: 02-authentication.md]
  - `~/.grok/last-copy.txt` (`GROK_COPY_FILE`) [D: 21-terminal-support.md]
  - `~/.grok/AGENTS.md` [D: 01-getting-started.md]

**Compat cells.** Resolution order is "env var > config.toml > default (on)" [D: 05-configuration.md]. The keys are
[D: 26-config-reference.md]:

| Cell | Env var |
|---|---|
| `compat.claude.agents` | `GROK_CLAUDE_AGENTS_ENABLED` |
| `compat.claude.hooks` | `GROK_CLAUDE_HOOKS_ENABLED` |
| `compat.claude.mcps` | `GROK_CLAUDE_MCPS_ENABLED` |
| `compat.claude.rules` | `GROK_CLAUDE_RULES_ENABLED` |
| `compat.claude.skills` | `GROK_CLAUDE_SKILLS_ENABLED` |
| `compat.claude.sessions` | none ("staged; no scanner consumer yet") |
| `compat.cursor.*` | `GROK_CURSOR_*_ENABLED` (same pattern) |

- Generic top-level `CLAUDE.md`, `Claude.md` and `CLAUDE.local.md` stay recognised whatever the cells say [D: 05-configuration.md].
- **Consequence:** by default, a Grok session picks up the hooks, MCP servers, skills, rules, CLAUDE.md files and permission rules of the
  default Claude account (`~/.claude`).

**Environment for a Grok child process.**
- MuxCode's `buildChildEnv()` already drops `CLAUDE*` and `ANTHROPIC_*`.
- For Grok, also drop every `GROK_*`, `XAI_*`, `GROVE_*` and `OTEL_*` variable, plus `CODEX_HOME`. Then set MuxCode's own values
  explicitly.
- Keep `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING`: their only documented effect is to turn grok's usage metrics and crash reports
  off (both "on by default") [D: 05-configuration.md, 24-monitoring-usage.md], and the pinned binary reads them [S]. Dropping them would
  undo the owner's opt-out for every grok MuxCode starts. Likewise a `GROK_TELEMETRY_ENABLED` / `GROK_TELEMETRY_TRACE_UPLOAD` the login
  shell turns off is one of MuxCode's own values to set back (`false`); any other value of them is dropped with the rest of `GROK_*`.
  An opt-out in the home's `config.toml` (`[features] telemetry`, `[diagnostics] error_reporting`) applies either way.

| Variable(s) | Why it matters | Source |
|---|---|---|
| `XAI_API_KEY`, `GROK_CODE_XAI_API_KEY`, `XAI_API_KEYS` | Fallback credential. A signed-out home would quietly bill an API key. | [D: 02-authentication.md, 11-custom-models.md][S] |
| `GROK_AUTH`, `GROK_AUTH_PATH` | Override where auth is read from. Both are logged by the AuthManager. | [D: 26-config-reference.md][E] |
| `GROK_AUTH_PROVIDER_COMMAND`, `_LABEL`, `GROK_AUTH_TOKEN_TTL`, `GROK_AUTH_EXPIRED`, `GROK_AUTH_EARLY_INVALIDATION_SECS` | External auth-provider contract | [D: 02-authentication.md] |
| `GROK_AUTH_PROVIDER_ACCESS_TOKEN`, `_REFRESH_TOKEN`, `_EXPIRES_AT` | Tokens passed through env | [S] |
| `GROK_OIDC_*`, `GROK_OAUTH2_*`, `GROK_DISABLE_API_KEY_AUTH`, `GROK_FORCE_LOGIN_TEAM_ID` | Enterprise login policy | [D: 26-config-reference.md] |
| `GROK_LOGIN_DEVICE_FLOW`, `GROK_LOGIN_ENV` | Login flow; meaning unknown | [S] |
| `GROK_DEPLOYMENT_KEY`, `GROK_ALPHA_TEST_KEY`, `GROK_AGENT_SECRET` | Keys | [D: 05-configuration.md, 15-agent-mode.md][S] |
| `GROK_HOME`, `GROK_CONFIG`, `GROK_CONFIG_PATH`, `GROK_AGENT_ID`, `GROK_AGENT`, `GROK_LOG_FILE`, `GROK_COPY_FILE` | Home, config and paths | [D: 05-configuration.md, 26-config-reference.md, 21-terminal-support.md] |
| `GROK_LEADER_SOCKET`, `GROK_LEADER_LOG`, `GROK_WORKSPACE_HOME` | Leader and workspace | [S] |
| `GROK_CLI_CHAT_PROXY_BASE_URL`, `GROK_XAI_API_BASE_URL`, `GROK_MODELS_*`, `GROK_WS_URL`, `GROK_WS_ORIGIN`, `GROK_WEB_BASE_URL`, `GROK_CODE_WEB_URL`, `GROK_MANAGED_CONFIG_URL`, `GROK_FEEDBACK_BASE_URL`, `GROK_WEB_FETCH_PROXY`, `GROK_TRACE_UPLOAD_*` | Endpoints | [D: 02-authentication.md, 26-config-reference.md] |
| `GROK_TELEMETRY_EVENTS_URL`, `GROK_TELEMETRY_EVENTS_API_KEY`, `OTEL_EXPORTER_OTLP_*` (headers can carry tokens) | Telemetry sinks | [D: 05-configuration.md][S] |
| `GROVE_AUTH_TOKEN`, `GROVE_CONTROL_SOCK` | Grove | [S] |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME` | Read by grok's foreign-session scanners | [S] |

What to set:
- **`GROK_HOME`:** an absolute path with no symlink, short enough that `<GROK_HOME>/leader.sock` stays under 104 bytes. Left unset, it
  means `~/.grok`.
- **`GROK_DISABLE_AUTOUPDATER=1`.**
- **The `GROK_CLAUDE_*_ENABLED` cells MuxCode chooses to turn off.** Env beats `config.toml`, so nothing has to be written into the home.
- **Leave `HOME` alone.** Tools need it, and isolation comes from `GROK_HOME` plus the compat cells.

### 10.3 Authentication; sign-in status, identity and plan without reading credentials

**Sign-in methods:**
- **Browser OAuth through `auth.x.ai`.** This is the default: `grok login`, or `--oauth` [D: 02-authentication.md][S].
- **Device code:** `grok login --device-auth`, alias `--device-code` [S]. It prints the URL and code, **and also opens a browser by
  itself** through LaunchServices; `BROWSER` is not consulted (§10.12) [E].
- **API key:** `XAI_API_KEY` [D: 02-authentication.md].
- **Enterprise:** OIDC, or an external auth-provider command [D: 02-authentication.md].
- **Priority order:** "Per-model `api_key`/`env_key` → Active session token (`auth.json`) → `XAI_API_KEY`" [D: 02-authentication.md].

**Where credentials are stored:**
- In `<GROK_HOME>/auth.json`, with `auth.json.lock` next to it, and MCP OAuth tokens in `<GROK_HOME>/mcp_credentials.json`. Both are mode
  `0600` [D: 02-authentication.md][E] (the path).
- **No macOS Keychain.** The binary imports only `SecTrust*`, `SecPolicy*` and `SecCertificate*` (TLS), with no `SecItem*` or
  `SecKeychain*`. Its sandbox profile also denies `com.apple.security.keychaind` to tool commands [S].
- So the keychain rule in TF 1.3 has no Grok counterpart: a Grok credential is a file inside its home.

**Refresh:**
- Tokens refresh in the background. "Credentials without a server-provided expiry fall back to a 30-day lifetime." On a 401 grok
  refreshes and retries, and it picks up changes to `auth.json` [D: 02-authentication.md].
- **Merely starting `grok agent stdio` in a signed-in home rewrote `auth.json`** (1732 → 1700 bytes) [R].
- Never copy or share `auth.json` between homes.
- Whether two processes on one home both refresh, with a lock file between them, is unverified (§10.11).

**Status without reading credentials.**
- There is no `whoami` or `auth status` command, and `grok login` and `grok logout` have no status flag [S].
- `grok inspect --json` only has `loginPolicy {disableApiKeyAuth, forceLoginTeamUuid, apiKeyAuthDisabled}` [E].

What does work:

| Probe | Signed in [R] | Signed out, empty home [E] |
|---|---|---|
| `grok models`, line 1 (exit 0 both ways) | `You are logged in with grok.com.` | `You are not authenticated.` |
| ACP `initialize` → `result.authMethods` | `[{"id":"cached_token","name":"cached_token","description":"Cached token from ~/.grok/auth.json"},{"id":"grok.com","name":"Grok","description":"Sign in with Grok"}]` | only the `grok.com` entry |
| ACP `initialize` → `result._meta.defaultAuthMethodId` | `"cached_token"` | `null` |
| `_x.ai/auth/check_subscription` with `{}` | `{authenticated:true, meta:{email, auth_mode, team_id, is_team_principal, team_name, is_zdr, team_role, coding_data_retention_opt_out, can_administer_team, show_resolved_model, gate, subscription_tier, feedback_trace_offer, backend_billed}}` | `{authenticated:false, meta:null}` |
| `_x.ai/auth/info` with `{}` | `{methodId:"cached_token", email, firstName, lastName, profileImageUrl, teamId, teamName, teamRole, organizationId, organizationName, organizationRole, principalType:"User", principalId, userBlockedReason, teamBlockedReasons:[], codingDataRetentionOptOut}` | same keys, all `null` |
| `_x.ai/billing` with `{}` | see §10.8 | error `-32000 "Authentication required"`, data `"Authentication required to fetch billing data"` |

Notes on these probes:
- **`auth_mode` was `"Oidc"`** [R].
- **`subscription_tier` is a human-readable tier name, not an enum code** [R]. The binary's upgrade cards name the tiers `SuperGrok`,
  `SuperGrok Plus` and `SuperGrok Heavy`, and also mention "free" and "X Basic" [S].
- **Without the leading underscore these methods don't exist.** `x.ai/auth/info` and `x.ai/billing` return `-32601 Method not found`
  [R][E].
- **None of these probes starts a sign-in in an empty home.** That covers `initialize`, `_x.ai/auth/*` and `_x.ai/billing`; the log had
  no `auth started` and no `auth.json` appeared [E].
- **The plan also appears in the `_x.ai/settings/update` notification.** It carries `subscription_tier_display`, `gate_message`,
  `gate_url`, `gate_label`, `allow_access`, `consent_gate` and `subscription_watch_interval_secs:60` [R].
- **The headless `streaming-messages-json` init line has `apiKeySource:"oauth"`** [R].
- **Don't use `logs/unified.jsonl` for status.** It records `auth.json load result {found, is_expired, auth_mode}`, but also the
  token-prefix fields `key_prefix` and `rt_prefix`, and `user_id` [E]. Reading it breaks the credential rule.
- **`session/new` in a signed-out home** returns `-32000 "Authentication required"` with data `"no auth method id provided"`. It still
  leaves an empty session dir holding a `summary.json` [E].
- **`authenticate` exists** [S] but was not exercised. With a cached token, `session/new` works without calling it [R].

**Hazard: Grok can start a sign-in by itself, without `grok login`.**
1. **Resuming an id the home doesn't have.** In a signed-out home, `grok -p … -r <uuid>` with a UUID the home doesn't hold, run headless
   with no TTY [E]:
   - It prints `Session "<id>" not found locally, restoring conversation from remote...`.
   - It then starts a device-code flow on stderr, printing the URL and code.
   - Within 90 s it printed `✓ Signed in as <email>` and wrote `auth.json` into that home.
   - Whether that needed a person to confirm the code is not known.
2. **The TUI given a prompt argument, with a pty, in an empty home** [E]:
   - It starts the grok.com sign-in by itself: `auth started {method:"grok.com"}`, `auth: inline auth flow`, `use_oidc:true`.
   - About 6 s later, with no input, it logged `auth update disk written`, and the home had an `auth.json`.
   - [I] It reused the default browser's existing grok.com session. If so, a home binds to whichever xAI account the default browser is
     signed in to.
3. **The docs describe two more cases** [D: 02-authentication.md]:
   - "a `grok -p` run that starts with no usable session and no `XAI_API_KEY`" can sign in
   - leader mode makes one background attempt
   - The binary also has a ``Not signed in. Run `grok login`…`` message [S]; which path prints it is unverified.
4. **The TUI without a TTY** fails with `Error: Device not configured (os error 6)` and exit 1 [E].
5. **No guard is known.** `GROK_AUTH_PROVIDER_COMMAND="exit 1"` only produced a warning [E], and the docs say a non-zero exit "falls back
   to interactive login" [D: 02-authentication.md].

**Wrapper rule:**
- Before any `-p`, TUI or `-r` launch, confirm the home is signed in with ACP (`initialize` plus `_x.ai/auth/check_subscription`).
- Run `grok login` only in a visible Terminal tab.
- Resume by UUID only when that id exists locally in the same home.

### 10.4 Sessions on disk; ids, resume, fork, cross-home

**Layout.** Sessions live at `<GROK_HOME>/sessions/<encodeURIComponent(cwd)>/<sessionId>/` [D: 17-sessions.md][R].
- **Long names.** If the encoded name is over 255 bytes, grok uses "a slug plus a hash" and records the path in a `.cwd` file
  [D: 17-sessions.md].
- **The cwd is encoded exactly as given** [R][E]:
  - ACP `session/new` keeps its `cwd` param verbatim and does not resolve symlinks (`/tmp/x` becomes `%2Ftmp%2Fx`).
  - Headless `-p` records the realpath (`%2Fprivate%2Ftmp%2Fx`).
  - So the same folder can map to two different session dirs.
- **`session/load` needs the same cwd string.** A different one fails with `-32603 "Path not found."` `FS_NOT_FOUND` [E].
- **Per cwd dir:** `prompt_history.jsonl`, one line per prompt: `{"timestamp":"<ISO>Z","session_id","prompt","is_bash":false}` [R].
- **Per home:** `sessions/session_search.sqlite` [R].
- **Doc ≠ 1.0.62.** 14-headless-mode.md says `sessions/` holds "Session transcripts (SQLite)". On 1.0.62 the JSONL files are the store, as
  17-sessions.md says, and the SQLite file is only the search index [R].

**Files in a session dir** [R][D: 17-sessions.md]:
- **The documented set:** `summary.json`, `updates.jsonl`, `chat_history.jsonl`, `system_prompt.txt` (about 5 KB), `prompt_context.json`,
  `tool_definitions.json` (about 55 KB), `plan.json`, `rewind_points.jsonl`, `signals.json`, `feedback.jsonl`, `compaction_checkpoints/`,
  `subagents/`.
- **Also seen:** `events.jsonl`, `usage.json`, `title_refresh_idx`, `*.lock`.
- **`updates.jsonl`** is the persisted ACP stream, and the thing `session/load` replays. Each line is:
  - `{"timestamp":<epoch SECONDS>,"method":"session/update"|"_x.ai/session/update","params":{"sessionId","update":{"sessionUpdate":"user_message_chunk"|"agent_message_chunk"|"turn_completed"|…},"_meta":{"eventId","agentTimestampMs",…}}}`
  - `timestamp` is in seconds and `agentTimestampMs` is in milliseconds.
- **`chat_history.jsonl`** is the model transcript. Its `type` is `system`, `user`, `reasoning`, `assistant` or `tool_result`:
  - `assistant` lines are `{content, tool_calls:[{id,name,arguments}], model_id:"grok-4.7-build", model_fingerprint, reasoning_effort}`.
  - `reasoning` lines are `{id, summary:[], encrypted_content, status}`.
  - The first `user` line carries an injected `<user_info>…Workspace Path…` block.
- **`events.jsonl`:** `{"ts":"<ISO>","type","session_id","turn_number","model_id","yolo_mode",…}`. The types seen were `turn_started`,
  `loop_started`, `phase_changed`, `first_token`, `turn_ended`, `tool_started`, `permission_requested` and `permission_resolved`.
- **`summary.json` keys** [R][E]: `info{id,cwd}`, `agent_id`, `attempt_id`, `session_summary`, `created_at`, `updated_at` (ISO),
  `num_messages`, `num_chat_messages`, `current_model_id`, `chat_format_version:1`, `git_root_dir`, `grok_home`,
  `agent_name:"grok-build-plan"`, `sandbox_profile:"off"`, `reasoning_effort`, `session_kind:"headless"`, `generated_title`,
  `title_is_manual`, `last_turn_summary`, `parent_session_id`. An ACP session's `summary.json` has no `session_kind` and adds
  `last_active_at`, `next_trace_turn` and `request_id` (§10.12).
- **`rewind_points.jsonl`:** `{"prompt_index":0,"created_at","file_snapshots":{},"after_snapshots":{}}`.
- **`usage.json`** is what `grok usage` prints (§10.8).

**Ids:**
- Grok generates UUIDv7 ids [D: 17-sessions.md][R].
- **A client can choose the id:**
  - On the CLI, `-s/--session-id <uuid>` works for a new conversation only. With `-r` or `-c` it is valid only together with
    `--fork-session` [S].
  - Reusing an id gives `Error: Session ID … is already in use.` (exit 1). A non-UUID gives `Error: --session-id must be a valid UUID`
    [E].
  - Over ACP, `session/new` `_meta.sessionId` (a UUID) is honoured [R]. It is undocumented; the binary has
    `Invalid UUID format for _meta.sessionId ''` [S].

**Titles:**
- Generated automatically, regenerated "at a couple of early turns and frozen", and `/rename` always wins [D: 17-sessions.md].
- Generation calls the model [E].
- Titles arrive as `session/update` `session_info_update {title}`, along with `_x.ai/session_notification` `session_summary_generated`
  [R].

**Resume and fork from the CLI:**
- **`-r/--resume [<ID_OR_TITLE>]`** [S][R]:
  - Title matching is scoped to the cwd, and "UUID-shaped values always mean IDs".
  - It keeps the same id and appends to the session.
  - From another cwd in the same home it works: stderr prints `Session <id> found locally (originally in <cwd>)`, and the run uses the
    original cwd.
- **`-c/--continue`** picks the most recent session for the cwd and keeps the same id [S][E].
- **`--fork-session`** creates a new UUIDv7 with `parent_session_id` set [E]. It can't be combined with `-w` [D: 14-headless-mode.md].

**Resume and fork over ACP:**
- `session/list`, `session/load`, `session/resume` and `session/close` are covered in §10.5.
- `session/list` works even when signed out [E].

**Commands** [S][E]:
- **`grok sessions list [-n LIMIT]`:** a text table only, with no `--json`.
  - The columns are `SESSION ID  CREATED  UPDATED  STATUS  SUMMARY`, with STATUS `local`, grouped by worktree label.
- **`grok sessions search`:** also queries the server. When signed out it prints `warning: remote session search failed`.
- **`grok sessions delete <ID>`** [R]:
  - It doesn't prompt; it prints `Deleted session <id>` and exits 0.
  - It leaves the cwd dir and its `prompt_history.jsonl` behind.
- **`grok export <SESSION_ID> [OUTPUT]`:**
  - It writes Markdown with `## User` and `## Assistant` sections.
  - The output file must not already exist, and `-c` copies to the clipboard instead.

**Cross-home (cross-account) handoff:**
- **By a UUID that isn't in the home: no** [E].
  - Grok prints "not found locally, restoring conversation from remote...". The server lookup needs auth, so in a signed-out home it
    starts a sign-in (§10.3).
  - The server returned 404 for a session that was never synced.
  - So each account has a server-side session registry. The only doc trace is `relay.enabled`, "Enable session relay sync"
    [D: 26-config-reference.md], whose default is undocumented.
- **By absolute session-dir path: works, undocumented** [E] (fake model only):
  - `GROK_HOME=B grok -p … -r <homeA>/sessions/<enc>/<id>` **appends in place to home A's session**. The JSON `sessionId` comes back as
    the path string.
  - Adding `--fork-session` instead creates a new UUIDv7 session **in home B** with the copied history. `parent_session_id` is set to the
    path, and home A is untouched.
  - This is the only full-history route between Grok accounts. **Use only the `--fork-session` form.** Plain path resume would make two
    homes write one session, which breaks the one-writer rule (§3.9) and writes into another account's home.
  - Not tested: real xAI routing (`x-grok-conv-id`, `x-grok-session-id`), and whether the forked conversation is accepted server-side.
- **Claude → Grok: not usable on 1.0.62.**
  - `compat.*.sessions` is "staged; no scanner consumer yet". Foreign-session I/O also needs a `resume-claude` skill
    [D: 05-configuration.md].
  - `grok inspect` lists `claude sessions on` [E], and a bundled `resume-claude` skill exists [E]; neither was tested.
  - `/import-claude` imports settings (permissions, env, MCP servers, hooks, paths), not conversations [D: 04-slash-commands.md].

### 10.5 ACP (`grok agent stdio`)

**Transport.**
- JSON-RPC 2.0, newline-delimited, over stdin and stdout [D: 15-agent-mode.md][R].
- **`grok agent` flags:** `[--reauth] [-m MODEL] [--reasoning-effort EFFORT] [--always-approve] [--agent-profile PATH] [--plugin-dir DIR] [--leader|--no-leader] [--leader-socket PATH] stdio|serve|headless|leader`
  [S].
  - `stdio` itself takes only `--debug`, `--debug-file` and `--leader-socket` [S].
  - **`grok agent` has no `--permission-mode`** [S].
  - The docs use `--yolo` as an alias of `--always-approve` (`grok --yolo` [D: 01-getting-started.md]), but `grok agent --help` doesn't
    list it. Unverified on `agent`.
- **Request ids.** Each side numbers its own requests, and **the agent's first request had `id:0`** [R]. Never test an id for
  truthiness.
- **Exit.** The process exited 0 by itself about 2.9 s after stdin EOF [R].

**Handshake** [R]:
- **Request:** `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{…}}}`, with fs and
  terminal declared off. The `clientCapabilities` shape is ACP's standard one [I].
- **Result:**
  - `protocolVersion: 1`
  - `agentCapabilities: {loadSession:true, promptCapabilities:{image:false, audio:false, embeddedContext:true}, mcpCapabilities:{http:true, sse:true}, sessionCapabilities:{list:{}, resume:{}, close:{}}, auth:{}, _meta:{"x.ai/fs_notify":true, "x.ai/hooks":{blockingEvents:["pre_tool_use","stop","subagent_stop"], decisions:["deny","block"], stopSignals:[…]}, "x.ai/capabilities":{toolOverrides:{…}}}}`
  - `authMethods` (§10.3)
  - `_meta: {currentWorkingDirectory, agentVersion:"1.0.62", agentId, agentInstanceId, hostname, grokShell:true, defaultAuthMethodId, modelState:{currentModelId, availableModels:[{modelId, name, description, _meta:{totalContextTokens, supportsReasoningEffort, reasoningEffort, reasoningEfforts, contextWindows}}]}, mcpServers:[], availableCommands:[…], cancelRewind:true, sessionRecap:true, voiceMode:true}`
  - **There is no `agentInfo` field.**
  - **Each `reasoningEfforts` entry is an object,** `{id, value, label, description, default}` (`{id:"low", value:"low", label:"Low", …}`),
    not a bare level (§10.13).
  - **`image:false` is what 1.0.62 advertises.** The capture sent only text blocks, and this was read as "ACP prompts can't carry images." An ACP client later measured that inline `{type:"image", mimeType, data}` blocks are accepted on 1.0.4 and 1.0.5 while the flag stayed false. That measurement is not MuxCode's own live probe: spawning grok rewrites `auth.json` (TF 10.3). MuxCode sends one such block per image @mention.
- **`initialize` makes no model call** and creates no session.

**Client → agent methods:**

| Method | Params | Result / behaviour | Source |
|---|---|---|---|
| `initialize` | above | above | [R] |
| `authenticate` | ? | Not exercised. With a cached token it isn't needed. | [S] |
| `session/new` | `{cwd, mcpServers:[] (required), _meta?:{sessionId, rules, systemPromptOverride, agentProfile, yoloMode, autoMode, pluginDirs}}` | `{sessionId, models:{currentModelId, availableModels}, configOptions:[{id:"model", category:"model", type:"select", currentValue, options:[{value,name}]}, {id:"reasoning_effort", category:"thought_level", …}], _meta:{isGitRepo, gitRoot, "x.ai/sessionConfig", "x.ai/sessionDetail":{kind:"build",…}, …}}`. **There is no `modes`.** | [D: 15-agent-mode.md, 09-plugins.md][R] |
| `session/load` | `{sessionId, cwd, mcpServers:[]}` | Replays history first (see below), then returns `{models, configOptions, _meta}` | [D: 17-sessions.md][R] |
| `session/resume` | `{sessionId, cwd, mcpServers:[], _meta?:{yoloMode, autoMode}}`, as for load | No replay. Returns `{models, configOptions, _meta}` and pushes `background_tasks` (§10.12). | [R] |
| `session/list` | `{cwd}` | `{sessions:[{sessionId, cwd, title?, updatedAt, _meta:{"x.ai/session":{kind, facets}}}], _meta:{"x.ai/facets":…}}` | [R][E] |
| `session/close` | `{sessionId}` | `{"_meta":{"x.ai/closeOutcome":"closed"}}` | [R] |
| `session/prompt` | `{sessionId, prompt:[{type:"text",text}]}` | `{stopReason, _meta:{sessionId, requestId, promptId, totalTokens, modelId, inputTokens, outputTokens, cachedReadTokens, reasoningTokens, usage:{…same as turn_completed.usage}, cancellationCategory?, cancellationContext?}}` | [R] |
| `session/cancel` (notification) | `{sessionId}` | `turn_completed` arrived about 1 ms later with `stop_reason:"cancelled"` and `_meta.cancellationCategory:"MidTurnAbort"`, then `prompt_complete`. The result was `{stopReason:"cancelled"}`. | [R] |
| `session/set_model` | `{sessionId, modelId}` | `{"_meta":{"model":{"Ok":"<modelId>"}}}`, plus `model_changed` and `config_option_update` | [R] |
| `session/set_config_option` | `{sessionId, configId:"model"\|"reasoning_effort", value:"<string>"}` | Returns the full `configOptions` and emits `config_option_update` (plus `model_changed`). | [R] |
| `session/set_mode` | `{sessionId, modeId}` | Not advertised. `"plan"` emits `current_mode_update {currentModeId:"plan"}`. Every other id tried (`none`, `bogus`, `agent`, `ask`, `default`, `auto`, `bypassPermissions`) returns `{}` with no update and no error. | [R] |

- **Doc ≠ 1.0.62 for `set_config_option`.** The example in 15-agent-mode.md, `"value": { "value": "high" }`, is rejected with `-32602`
  and `"data did not match any variant of untagged enum SessionConfigOptionValue"`. A bare string works, which matches the doc's own
  table text ("Value must be a string id") [R].
- **Around the `session/new` response, these arrive** [R]:
  - Up to 13 `_x.ai/session/setup {method:"session/new", phase}` notifications. The phases are `auth`, `resolve_workspace`,
    `folder_trust`, `plugin_registry`, `mcp_merge`, `persistence_init`, `spawn_session_actor`, `agent_build`, `model_switch`,
    `git_discovery`, `finalize_response`, `tool_overrides` and `response_ready`.
  - In the §10.12 capture only `auth` … `agent_build` came before the reply, the last four came just after it, and `model_switch` did
    not appear. Don't wait for `response_ready`.
  - Then `_x.ai/mcp/servers_updated`, `_x.ai/mcp_initialized`, `session/update` `available_commands_update`, and
    `_x.ai/session_notification` `model_changed`.
- **Leave `systemPromptOverride` unset.** That mirrors MuxCode's rule against sending a system prompt to the CLI (the Claude rule is
  TF 5.2 and 5.6).

**Extension methods: Doc ≠ 1.0.62.**
- The docs spell them `x.ai/…`. On the wire every extension, in both directions, carries a leading underscore: `_x.ai/…`. The
  unprefixed form returns `-32601` [R].
- **Client requests that worked:** `_x.ai/auth/check_subscription`, `_x.ai/auth/info`, `_x.ai/billing`, `_x.ai/session/usage` [R].
- **`_x.ai/limit`** returns "unknown ACP extension method" [R].
- **Documented categories:** `x.ai/fs/*`, `x.ai/git/*`, `x.ai/git/worktree/*`, `x.ai/search/*`, `x.ai/terminal/*`, `x.ai/session/*`
  (`fork`), `x.ai/*` (`prompt_history`, `rewind/*`, `compact_conversation`), and `x.ai/auth/*` (`get_url`, `submit_code`). The docs call
  the list "non-exhaustive" [D: 15-agent-mode.md].
- **More in the binary** [S]:
  - Billing and limits: `x.ai/auto-topup-rule`, `x.ai/limit_action`, `x.ai/limitevent`
  - Background work: `x.ai/task/kill`, `x.ai/subagent/cancel`, `x.ai/terminal/background`, `x.ai/scheduler/delete`
  - Queue and steering: `x.ai/interjectPrompt`, `x.ai/queue/*`
  - Modes and questions: `x.ai/toggle_plan_mode`, `x.ai/exit_plan_mode`, `x.ai/ask_user_question`

**Agent → client requests.**
- `session/request_permission` [R].
- `fs/read_text_file`, `fs/write_text_file`, and `terminal/create|output|kill|release|wait_for_exit` [S].
- With fs and terminal declared off, Grok used its own tools [R]. Whether it delegates to the client when they are declared on is
  unknown.

**Agent → client notifications seen** [R]:
- `session/update`
- `_x.ai/session_notification` (live), and `_x.ai/session/update` (replay, and in `updates.jsonl`)
- `_x.ai/session/setup`, `_x.ai/session/prompt_complete`
- `_x.ai/sessions/changed`, `_x.ai/queue/changed`
- `_x.ai/models/update`, `_x.ai/settings/update`, `_x.ai/announcements/update`
- `_x.ai/mcp/servers_updated` (params `{"mcpServers":[…]}` on every process of TF 10.12, never `servers`; every list was empty, so an
  entry's fields — MuxCode reads `name` and `status` — are unverified), `_x.ai/mcp_initialized`

**`session/update` kinds** (`params.update.sessionUpdate`):

| Kind | Shape | Status |
|---|---|---|
| `agent_message_chunk` | `{content:{type:"text",text}}`. Envelope `params._meta`: `{totalTokens, eventId, promptId, agentTimestampMs, turnStartMs, streamStartMs, updateType:"AgentMessageChunk", chunkId}` | [R] |
| `user_message_chunk` | Replay only, with `_meta.promptIndex` | [R] |
| `agent_thought_chunk` | `{content:{type:"text",text}}`. **Emitted, persisted and replayed** with `grok-4.5` at `low` (§10.12); never seen in the earlier `grok-4.7` runs, even when `reasoningTokens > 0` | [D: 15-agent-mode.md][R] |
| `tool_call` | `{toolCallId:"call-…-0", title:"write", rawInput:{file_path, content}, _meta:{"x.ai/tool":{version:1, name:"write", kind:"write", namespace:"grok_build", label:"Write", read_only:false}}}` | [R] |
| `tool_call_update` (pending) | ``{toolCallId, kind:"edit", title:"Write `<path>`", content:[{type:"diff", path, oldText:"", newText:"hi"}], locations:[{path}], rawInput:{variant:"Write", file_path, content}}`` | [R] |
| `tool_call_update` (rejected) | ``{toolCallId, status:"failed", content:[{type:"content", content:{type:"text", text:"User rejected the execution for tool `write`"}}], _meta:{toolNotRun:"rejected"}}`` | [R] |
| `available_commands_update` | `{availableCommands}` | [R] |
| `config_option_update` | `{configOptions}` | [R] |
| `current_mode_update` | `{currentModeId:"plan"}` | [R] |
| `session_info_update` | `{title}` | [R] |
| `plan` | `{entries}` | [D: 15-agent-mode.md]; not seen |
| `usage_update` | ? | [S]; not seen |

- **`tool_call` details, Doc ≠ 1.0.62.**
  - The docs say `tool_call` carries "title, kind, status, input". The live first frame has **no top-level `kind` or `status`**;
    `Pending` appears only in `_meta.updateParams` [R].
  - On replay, a call is one `tool_call` carrying its final `status` (e.g. `"failed"`) [R].
  - Grok's own tool kind (`x.ai/tool.kind:"write"`) differs from the ACP kind (`"edit"`).

**`_x.ai/session_notification` kinds.** The kind is at `params.update.sessionUpdate`, as for `session/update` (§10.12):
- **Seen** [R]:
  - `model_changed {model_id, reasoning_effort}`
  - `tool_call_delta_chunk {tool_call_id, tool_index, name | arguments_delta}`
  - `response_completed {usage:{input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, reasoning_tokens}, signature}`
  - `pending_interaction {tool_call_id, kind:"permission"}`, and `interaction_resolved`
  - `turn_completed {prompt_id, stop_reason, usage:{inputTokens, outputTokens, totalTokens, cachedReadTokens, cacheCreationTokens, reasoningTokens, modelCalls, apiDurationMs, costUsdTicks, modelUsage:{<model>:{…}}, numTurns}, elapsed_ms}`,
    plus `_meta.cancellationCategory` and `cancellationContext` when cancelled
  - `session_summary_generated {session_summary}`, `last_turn_summary {summary, prompt_id}` (§10.12)
  - `background_tasks {tasks:[]}`
- **In the binary only** [S]:
  - `retry_state`, `rate_limit`, `login_refused {remedy}`, `backend_responsive`
  - `auto_compact_started|completed|failed|cancelled`, `auto_recovery_started|exhausted`
  - `diff_review`, `memory_*`
- **The method differs between live and replay.** Live `turn_completed` uses `_x.ai/session_notification`, while replay and
  `updates.jsonl` use `_x.ai/session/update` [R]. Handle both.

**Other notifications:**
- **`_x.ai/session/prompt_complete`:** `{sessionId, promptId, stopReason, agentResult, cancellationCategory, cancellationContext}` [R].
  The payload type also defines `cancelTrigger` and `errorKind` [S]. `errorKind` takes
  `api | serialization | idle_timeout | rate_limited | empty_response | max_tokens_truncation` [S].
- **`_x.ai/sessions/changed`:** `{upserted:[{sessionId, title, cwd, isWorktree, modelId, reasoningEffort, yolo, activity:"working", resident, lastChangeUnixMs, origin}], removed:[]}`
  [R]. `session/close` sends `{upserted:[], removed:["<sessionId>"]}`. A session is upserted only when a prompt starts and ends, never
  at open time (§10.12).

**Order of a plain turn** [R]:
1. `_x.ai/sessions/changed`
2. `_x.ai/queue/changed` (twice)
3. `_x.ai/models/update`, `_x.ai/settings/update`, `_x.ai/announcements/update`
4. `agent_message_chunk`, one or more
5. `response_completed`
6. `turn_completed`
7. `_x.ai/session/prompt_complete`
8. the `session/prompt` result

**Replay (`session/load`)** [R]:
- **Per turn:** `user_message_chunk`, then `agent_message_chunk`, then `_x.ai/session/update` `turn_completed`.
  - The live chunks come back merged into one.
  - Every replayed frame has `_meta.isReplay:true`.
- **Then:** `mcp_initialized`, `available_commands_update`, `background_tasks`, `model_changed`, and the result.

**Stop reasons and cancellation:**
- `stopReason` on the wire takes `end_turn | max_tokens | max_turn_requests | refusal | cancelled` [D: 14-headless-mode.md][S]
  (`EndTurn|MaxTokens|MaxTurnRequests|Refusal|Cancelled`). Only `end_turn` and `cancelled` were seen [R].
- **`cancellationCategory` values seen:** `PermissionRejected`, `PermissionCancelled` (§10.12) and `MidTurnAbort` [R]. Live, it is in the
  `session/prompt` result's `_meta`, in `_x.ai/session/prompt_complete`, and in the envelope `params._meta` of `turn_completed`, never in
  the update itself (§10.13) [R].
- **Hook-side categories** [D: 10-hooks.md]:
  - `permission_rejected`, `permission_cancelled`, `user_interrupt`
  - `cancelTrigger` is "Omitted for a bare `session/cancel`"
  - Where a client would name a trigger is undocumented.

**Permission request and response** [R], exact:
```json
{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"…","toolCall":{"toolCallId":"call-…-0","kind":"edit","title":"Write `…/probe.txt`","rawInput":{"variant":"Write","file_path":"…/probe.txt","content":"hi"},"_meta":{"x.ai/tool":{"…":"…","input":{"path":"…"}},"x.ai/requestingSessionId":"…"}},"options":[{"optionId":"allow-edits-session","name":"Yes, allow all edits during this session","kind":"allow_always"},{"optionId":"allow-once","name":"Yes","kind":"allow_once"},{"optionId":"reject-once","name":"No, and tell Grok what to do differently","kind":"reject_once"}]}}
```
The reply was `{"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"reject-once"}}}`.

- **Rejecting ends the whole turn** [R]:
  - `interaction_resolved` arrives, then the failed `tool_call_update`.
  - Then `turn_completed` with `stop_reason:"cancelled"`, `cancellationCategory:"PermissionRejected"` and
    `cancellationContext:{tool_name:"write", reason:"User rejected the execution"}`.
  - The result is `{stopReason:"cancelled"}`.
- **Shell and web fetch options, and the `{"outcome":"cancelled"}` reply,** are in §10.12 [R].
- **Unverified:** the options for MCP prompts. The binary's decision names are `allow_always_bash`, `allow_always_bash_glob`,
  `allow_always_domain`, `allow_always_mcp_tool`, `allow_always_mcp_server`, `reject_always_bash`, `reject_always_mcp_tool` and
  `reject_always_domain`, which look like telemetry labels [S].
- **The TUI offers** "Allow once / Reject once / Enable always-approve mode / Allow all edits this session" and per-command "Always allow"
  [D: 22-permissions-and-safety.md].

**Models:**
- **Signed in:** `grok-4.7` (default), `grok-4.7-build-fast` ("Fast variant. 2x the price."), `grok-4.6`, `grok-4.5` [R].
- **Signed out:** `grok-4.6` (default) and `grok-4.5` [E].
- **Context:** every model reports `totalContextTokens:256000` and `contextWindows:[256000,500000]` [R].
- **Doc ≠ 1.0.62.** The docs say "new sessions start with `grok-4.5`" [D: 11-custom-models.md]. The live default is `grok-4.7` [R].
- **`grok agent -m X` is overridden by `session/new`** [R]:
  - It applies the account's or campaign's default (`grok-4.7-launch`).
  - A `session/set_model` or `configOptions` `model` choice then **persists across processes** [R]; where it is stored is unknown.
  - **The `GROK_CONFIG` overlay is honoured instead:** `{"models":{"default":"<id>","default_reasoning_effort":"<level>"}}` opened every
    `session/new` on that model and effort, and wrote nothing into the home (§10.12) [R].
- **Usage reports a different id** from the catalog: `grok-4.7` shows up as `grok-4.7-build` in `modelUsage` and `chat_history`, and
  `grok-4.5` as `grok-4.5-build` [R].
- **Wrapper consequence: two ways to pick a model, one of which writes the home.**
  - The model and effort a session **starts** with go in the `GROK_CONFIG` overlay of that process's env (§10.12): `session/new` opens on
    them and nothing is written into the home, so an imported home's own default (what the owner's TUI opens on) is never changed.
  - `session/set_config_option` (and `session/set_model`) **persist** the choice across processes: it becomes the home's default for every
    later session, the owner's TUI included. A wrapper sends it only for a pick the owner makes mid-session, and only when it differs from
    the session's `currentValue`.
  - Whether `session/resume` and `session/load` take the overlay or the session's stored model is untested (§10.12): a resumed session whose
    stored model differs from the owner's pick needs `set_config_option`, with the persistence that brings. A resume whose overlay named
    the session's own model and effort opened on them, not on the home's default effort (§10.13); the two are still not told apart.

**Reasoning effort:**
- **The model menus offer** `xhigh | high | medium | low`, default `high` [R].
- **The docs disagree:**
  - ACP docs say `minimal, low, medium, high, xhigh` [D: 15-agent-mode.md].
  - Headless canonical levels are `none, minimal, low, medium, high, xhigh, max` [D: 14-headless-mode.md][S] (the validator).
  - `/effort` lists `low`–`xhigh` [D: 04-slash-commands.md].
- **Send only the levels the model's `reasoningEfforts` advertises.** Effort "is dropped with a warning when the model does not
  advertise `supportsReasoningEffort`" [D: 15-agent-mode.md].
- **Ways to set it:**
  - `configOptions` `reasoning_effort` with a bare string [R]
  - `grok agent --reasoning-effort` [S]
  - `GROK_CONFIG='{"models":{"default_reasoning_effort":"high"}}'` [D: 05-configuration.md]

### 10.6 Headless output formats (`grok -p`)

- **Formats:** `--output-format plain|json|streaming-json|streaming-messages-json` [S].
- **These streams are read-only:** "Tool approvals and other bidirectional flows use the ACP interface" [D: 14-headless-mode.md].
- **`json`** [D: 14-headless-mode.md][R]:
  - `{text, stopReason, sessionId, requestId, cwd, thought?, usage:{input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens, reasoning_tokens, total_tokens}, num_turns, total_cost_usd, total_cost_usd_ticks, modelUsage:{<model>:{inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, modelCalls, costUSD}}}`
  - `cost_is_partial` and `usage_is_incomplete` can appear [D: 14-headless-mode.md].
  - `thought` was present in one run [R].
- **`total_cost_usd`, Doc ≠ 1.0.62.** The docs say it "appears only when the server reported a complete cost … pool/OAuth paths often
  omit it". Over OAuth it **was present** in `json`, in the `streaming-json` `end` event and in the `streaming-messages-json` `result`
  [R].
- **`streaming-json`, Help ≠ 1.0.62.**
  - `--help` calls it "one ACP session update per line, the agent's native format". It is not raw ACP: it is `type`-tagged events
    [R][D: 14-headless-mode.md].
  - **Documented event types** [D: 14-headless-mode.md]:
    - `text {data}`, `thought {data}`
    - `tool_call {toolCallId, title, kind, status, toolName, rawInput, content, locations}`
    - `tool_call_update {toolCallId, status, rawOutput, content, locations}`
    - `usage {messageId, stopReason, usage, signature}`, one per model response
    - `plan {entries}`, `available_commands {tools, commands}`
    - `end {stopReason, sessionId, requestId, cwd, usage, num_turns, modelUsage, total_cost_usd, total_cost_usd_ticks}`
    - `error {message, cwd?, spend?}`
    - plus `max_turns_reached` and `auto_compact_*`
  - **Seen in a plain turn** [R]: `available_commands` (3 times, with 27 tools and 29 commands), `text`, `usage`, `end`.
- **`streaming-messages-json`** is shaped like the Claude Code SDK stream [R]:
  - `{"type":"system","subtype":"init","session_id","apiKeySource":"oauth","model","cwd","permissionMode":"default","tools","slash_commands","mcp_servers","skills","uuid"}`
  - `assistant` `{message:{id:"msg_0", role, model, content, stop_reason, usage}}` and `user` (tool_result)
  - `result {subtype:"success", is_error, duration_ms, duration_api_ms, num_turns, result, stop_reason, total_cost_usd, usage:{…, server_tool_use:{web_search_requests}}, modelUsage:{<m>:{…, costUSD, contextWindow:256000}}, session_id, uuid}`
  - **`--include-partial-messages`** adds
    `stream_event {event:{type:"message_start"|"content_block_start"|"content_block_delta"|"content_block_stop"|"message_delta"|"message_stop"}, parent_tool_use_id, session_id, uuid}`
    [R]. Tool input arrives as a single `input_json_delta`, and `citations_delta` never appears [D: 14-headless-mode.md].
  - **Error subtypes:** `error_max_turns`, `error_during_execution`, `error_max_structured_output_retries`. "`error_max_budget_usd` … is
    never emitted" [D: 14-headless-mode.md].
  - **`permissionMode` maps Grok's mode** onto the Messages enum; "Grok-only modes such as `auto` collapse to `default`"
    [D: 14-headless-mode.md].
- **No thinking deltas** appeared in either streaming format [R].
- **Exit codes** [D: 14-headless-mode.md]:
  - `0`: success
  - `1`: auth, network or runtime error, an unfinished workflow, a failed follow-up turn, or stopped background work
  - `130`: SIGINT
  - `143`: SIGTERM
  - A failure to start emits `{"type":"error","message":"Couldn't start session: ..."}`.
- **A tool that needs approval in ask mode** is refused. Stderr shows
  `permission required: … was not run, as a headless run cannot ask for approval`, and **the exit code stays `0`**
  [D: 14-headless-mode.md].
- **Other behaviour** [D: 14-headless-mode.md]:
  - Piped stdin is not read into the prompt.
  - A run waits up to 10 minutes for background work it started; `--background-wait-timeout <secs>` and `--no-wait-for-background`
    change that.
- **A one-word turn costs about 16k input tokens**, about 14k of them base prompt [R]. So `-p` is never a free status probe.

### 10.7 Permission modes

| Mode | What runs without asking [D: 22-permissions-and-safety.md] |
|---|---|
| `default` (ask) | "Read-only tools and built-in read-only shell commands" |
| `acceptEdits` | "File edits without a prompt" |
| `plan` | "Accepted for compatibility; use plan mode for gated planning" |
| `auto` | "Work the safety check allows; other calls are blocked or escalated". In non-interactive sessions the call fails and is reported to the model (`Auto mode blocked this action …`). |
| `dontAsk` | "Only pre-approved tools and built-in read-only handling (including bare `mkdir` and `touch`)" |
| `bypassPermissions` (always-approve) | "Tool calls in general (`deny` rules, hooks, and some shell `ask` rules still apply)". Always-approve takes precedence over auto. |

- **Real plan mode** rejects edits other than to `plan.md` "in every permission mode, including always-approve" [D: 19-plan-mode.md].
- **Where a mode can be set:**
  - **CLI:** `grok --permission-mode default|acceptEdits|auto|dontAsk|bypassPermissions|plan` [S]. Not available on `grok agent`.
  - **Flags:** `--always-approve`, alias `--yolo` [D: 22-permissions-and-safety.md, 01-getting-started.md]. `grok agent --always-approve`
    [S].
  - **Config:**
    - `[ui] permission_mode = default|ask|auto|always-approve`, `ui.yolo`, `default_auto_mode`, `features.remember_mode`
      [D: 26-config-reference.md]
    - `GROK_DEFAULT_SELECTED_PERMISSION` [D: 05-configuration.md]
    - an admin lock, `[ui] disable_bypass_permissions_mode = true` in `requirements.toml` [D: 22-permissions-and-safety.md]
  - **Claude settings:** `defaultMode` and allow, ask and deny rules from `~/.claude/settings*.json` and the project's
    `.claude/settings*.json` are honoured, the project's read in every folder from the launch folder up to the repository root
    (`<project>/.claude/settings.json` and `settings.local.json` "(walking up to the repo root)") [D: 22-permissions-and-safety.md]. Where
    that walk stops is documented only for hooks: outside a repository only the launch folder, and likewise for a repository rooted at
    a filesystem root, at or above `/tmp`, or (for a launch inside HOME) at HOME or above [D: 10-hooks.md]; whether settings follow the
    same bounds is not captured [I]. Over ACP, `~/.claude/settings.json`
    `defaultMode:"acceptEdits"` applied even with an explicit `yoloMode:false` and every compat cell off, and `sessions/changed.yolo`
    stayed `false`; that folder was trusted (`projectTrusted:true`). A project's `.claude/settings.json` in an untrusted folder did not
    apply (§10.12) [R]. User-level settings in an untrusted folder were not tested.
  - **ACP:** only `_meta.yoloMode` (always-approve) and `_meta.autoMode` (auto, "Superseded when always-approve is already on")
    [D: 15-agent-mode.md]. `yoloMode` is honoured on `session/new`, `session/resume` and `session/load`, in both directions, and an
    explicit `yoloMode:false` beat the home's `[ui] permission_mode = "always-approve"` (§10.12) [R].
    - ACP has no knob for `acceptEdits` or `dontAsk`.
    - `session/set_mode` does not change permissions [R].
    - Per session, the `allow-edits-session` answer gives edit auto-approval for that session ([R] for the option; the effect is [I]).
    - `/always-approve` (hint `on|off`) is in `availableCommands` [R]. `x.ai/yolo_mode_changed` exists [S]. The session's `yolo` flag is
      reported in `_x.ai/sessions/changed` [R].
    - `/auto` (Auto-review, "a classifier approves safe tools", shown only when that feature is on) and the `/settings` aliases
      `/config`, `/preferences`, `/prefs` are the TUI's [D: 04-slash-commands.md]. The ACP agent's slash table has no `auto` [S], no
      capture's `availableCommands` listed one [R], and the TUI's auto mode reaches the agent only through `x.ai/yolo_mode_changed`, a
      client-to-agent message [S]; a typed `/auto` over ACP is prompt text [I]. MuxCode refuses all four anyway, and stops a session that
      reports an auto mode (D12), should a later CLI add one.
- **Rules:**
  - The syntax is `ToolPrefix(glob)` with `Bash`, `Edit`, `Write`, `Read`, `Grep`, `WebFetch(… | domain:host)` and
    `MCPTool(server__tool)`. Claude's `mcp__server__tool` form is accepted too [D: 14-headless-mode.md, 22-permissions-and-safety.md].
  - Precedence is deny > ask > allow, and an allow rule must match every chained segment [D: 22-permissions-and-safety.md].
  - Grants are stored in `<GROK_HOME>/sessions/<scope>/permission.toml` [D: 22-permissions-and-safety.md].
- **Wrapper consequence.** MuxCode's rule "always pass `--permission-mode`" has no ACP equivalent. Always send `yoloMode` and `autoMode`
  explicitly on `session/new`, `session/resume` and `session/load`. An inherited `~/.claude` `defaultMode` is invisible on the wire, so
  it has to be checked before the launch (§10.12).

### 10.8 Usage, limits, and how a limit is reported

**`_x.ai/billing` with `{}`** [R], values replaced by placeholders:
```json
{"config":{"creditUsagePercent":<number>,
  "currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","start":"<ISO-8601 +00:00>","end":"<ISO-8601 +00:00>"},
  "prepaidBalance":{"val":<number>},"isUnifiedBillingUser":true,
  "billingPeriodStart":"<ISO-8601>","billingPeriodEnd":"<ISO-8601>"},
 "subscription_tier":"<tier display name>"}
```
- **The window is a weekly credit period.**
  - `currentPeriod.end` is the reset time, and the only reset time found anywhere.
  - `creditUsagePercent` was integer-valued (`1` / `1.0`) after light use [R]. It is probably 0–100 [I].
  - **The call can fail transiently** with `-32603 "Internal error"`, data `"Billing service error: cursor billing: meter unavailable"`
    or `"… snapshot failed"`, and answer normally minutes later (§10.12) [R]. That is not the signed-out error (`-32000`).
- **More fields in the binary** [S]:
  - `BillingConfig` has `monthlyLimit`, `onDemandCap`, `onDemandUsed` and `history[{billingCycle{month}, includedUsed, totalUsed}]`.
  - The response has `on_demand_enabled`.
  - `AutoTopupRule` has `minBeforeHittingSl…`, `topupAmount` and `maxAmountPerMonth`.
  - The `/usage` modal labels include `WEEKLY`, `MONTHLY`, `Weekly limit`, `Monthly limit`, `Next reset: `, `Credits left: `,
    `Pay-as-you-go limit left: ` and `Usage limits are managed by your team.`

**Per-turn usage** [R]:
- It arrives in `turn_completed.usage`, in the `session/prompt` result's `_meta.usage`, and per model call in
  `response_completed.usage`.
- **`costUsdTicks` is in units of 1e-10 USD** [D: 17-sessions.md][R] (638960000 ticks = $0.063896). It is reported even on a
  subscription.

**Per-session usage:**
- `_x.ai/session/usage {sessionId}` returns
  `{usage:{inputTokens, outputTokens, totalTokens, cachedReadTokens, cacheCreationTokens, reasoningTokens, modelCalls, apiDurationMs, numTurns}}`.
  It only works for a session loaded in the same process: it read all zeros right after `session/load`, and returned `-32002` "session
  not found" otherwise [R].
- `grok usage <id> [turn]` prints `usage.json`:
  `{sessionId, updatedAt, session:{…, costUsdTicks, turnCount, primaryModelId, modelUsage}, turns:[{turnNumber, endedAt, …}]}`. On 1.0.62
  the `turn` argument is ignored and the whole document prints [R].

**Subscription watch:** `_x.ai/settings/update` carries `allow_access`, `gate_message`, `gate_url`, `gate_label`, `consent_gate` and
`subscription_watch_interval_secs:60` [R]. That suggests the agent re-checks the subscription every 60 s [I].

**How a limit surfaces: NOT OBSERVED.** No limit has been hit on 1.0.62, so these are only the candidates:
- **Messages from the sampling path,** which is what an ACP or headless client would see [S]:
  - `You’ve hit the rate limit for your plan. Upgrade your account or try again later.`
  - `You’ve hit your team’s API rate limit. …`
  - `You’ve reached your free Grok Build usage limit for now. …`
  - `Rate limited`
  - `Model is temporarily overloaded. Try again in a moment.`
  - `Grok is temporarily overloaded. Please try again in a moment. (HTTP …).`
  - `http client init failed: requires a Grok subscription`
  - `subscription:free-usage-exhausted`
- **TUI cards** [S]:
  - `You hit your weekly limit.`
  - `You’ve hit the credit limit for your plan.`
  - `You’ve hit your spending cap.`
  - `You hit your free usage limit.`
  - from compaction: `out of credits or over your spending limit. Add credits and retry.`
- **Classifier keywords** [S]: `spending-limit`, `out of credits`, `usage balance exhausted`, `usage limit reached`, `insufficient_quota`,
  `status 402`, `status 403`, `status 429`, `too many requests`.
- **Enums** [S]:
  - `prompt_complete.errorKind` includes `rate_limited`.
  - Tool error kinds are `rate_limited, usage_pool_exhausted, usage_limit_reached, global_rate_limit, concurrency_limit, service_unavailable, network_error`.
  - `RetryState` is sent as the `retry_state` session notification: `Retrying{attempt, max_retries, reason, error_type, is_rate_limited}`,
    `Exhausted`, `Failed`.
  - There is also a `rate_limit` session-notification kind.
  - `x.ai/auth/check_subscription` takes reasons `verify | generic | paywall_poll | credit_limit` and `timeout_secs`.
  - `x.ai/limit_action` returns `{action, account, succeeded, openUrl}`.
- **Hooks** [D: 10-hooks.md][S]:
  - `StopFailure.error` is one of `rate_limit | authentication_failed | invalid_request | server_error | max_output_tokens | unknown`.
  - "Capacity errors (503/529) classify as `rate_limit`", so a limit-shaped error can be server overload, not account exhaustion.
- **Retries** [D: 11-custom-models.md, 26-config-reference.md]:
  - `max_retries` defaults to 8, and `rate_limit_retry_threshold` is configurable.
  - Subagents have a 429 wait loop with a 150-second cumulative budget.
- **What the docs don't cover:**
  - They never describe SuperGrok quotas or windows, and "X Premium" appears in neither the docs nor the binary.
  - The status line has no rate-limit data [D: 25-status-line.md].
  - OTEL never exports the subscription tier [D: 24-monitoring-usage.md].
- **None of the limit messages carries a reset time.** Use `currentPeriod.end`.
- **Suggested detector** [I], unverified:
  1. Treat any one of these as a candidate: `retry_state.is_rate_limited`, `prompt_complete.errorKind:"rate_limited"`, or the error text
     matching the strings above.
  2. Confirm with `_x.ai/billing` (`creditUsagePercent >= 100`) before calling it account exhaustion.
  3. Take the reset time from `currentPeriod.end`.

### 10.9 Background tasks and subagents as a client sees them

- **Mechanics** [D: 20-background-tasks.md]:
  - `run_terminal_command` with `block_until_ms: 0` returns a task id.
  - `get_command_or_subagent_output` takes `task_ids` (up to 20), with `timeout_ms` clamped to 1 h.
  - `kill_command_or_subagent(task_id)` sends SIGTERM then SIGKILL to shells, and Cancel then Shutdown to subagents.
  - Also available: `/loop` (minimum 60 s, expires after 7 days, at most 50), `monitor` (`persistent: true`), and
    `scheduler_create|list|delete`.
- **Subagents** [D: 16-subagents.md]:
  - `spawn_subagent` defaults to `run_in_background: true`.
  - "Only the top-level session spawns subagents … maximum nesting depth is one."
  - `send_subagent_message` is off by default.
- **Over ACP** [R]:
  - After `session/load` or `session/resume` the agent sends `_x.ai/session_notification` `{sessionUpdate:"background_tasks", tasks:[]}`.
  - The shape of a non-empty `tasks[]` entry was never seen.
- **In the binary** [S]:
  - Notifications: `x.ai/task_backgrounded`, `x.ai/task_completed`, `x.ai/scheduled_task_created|fired|deleted`, `x.ai/monitor_event`
  - Control: `x.ai/task/kill`, `x.ai/subagent/cancel` ("Cancelling subagent via ext method"), `x.ai/terminal/background`,
    `x.ai/scheduler/delete`
  - The setting `cancel_subagents_on_turn_cancel`
- **Permission requests carry `_meta["x.ai/requestingSessionId"]`** [R]. That suggests subagent prompts arrive tagged with the child
  session's id [I].
- **Subagent transcripts** live in the `subagents/` folder of the session dir [D: 17-sessions.md].
- **The docs don't describe** how tasks or subagents appear over ACP.

### 10.10 Differences from Claude Code that matter to a wrapper

- **Protocol.** Grok speaks ACP JSON-RPC 2.0 (`grok agent --no-leader stdio`), not stream-json control frames. Both sides send requests,
  each with its own id space starting at `0`.
- **Credentials.** The token is a file, `<GROK_HOME>/auth.json`, with no Keychain item. The home variable is `GROK_HOME` (default
  `~/.grok`), not `CLAUDE_CONFIG_DIR`.
- **Sign-in status.** There is no `auth status` command. Sign-in state, identity and plan come from the ACP extensions
  `_x.ai/auth/check_subscription`, `_x.ai/auth/info` and `_x.ai/billing`.
- **Grok starts sign-ins itself.** It can begin and finish one on its own (TUI, `-p`, `-r <unknown id>`), and starting the agent in a
  signed-in home rewrites `auth.json`.
- **Grok reads `~/.claude`.** By default it loads hooks, MCP, skills, rules, CLAUDE.md and permission rules from the default Claude
  account's config, so MuxCode must decide the `GROK_CLAUDE_*_ENABLED` cells.
- **Session store.** It is keyed by `encodeURIComponent(cwd)` as given (ACP doesn't resolve symlinks; `-p` does), not by Claude's slug
  rule (TF 3.2). `session/load` needs the same cwd string.
- **Session ids.** They are UUIDv7, and a client can set one (`_meta.sessionId` on ACP, `-s` on the CLI).
- **Resume.** `session/load` replays the history as `isReplay` updates, while `session/resume` reattaches silently. A UUID unknown to the
  home goes to xAI's server instead of failing locally.
- **Cross-account full history.** It works only as `-r <absolute session dir> --fork-session`, and was tested only against a fake model.
  Claude ↔ Grok full history is not possible on 1.0.62.
- **Rejecting a permission ends the whole turn** (`stopReason:"cancelled"`, `PermissionRejected`), and so does answering `cancelled`
  (`PermissionCancelled`). In Claude the model sees the denial and carries on.
- **No `--permission-mode` over ACP.** Only `yoloMode` and `autoMode` on `session/new`, `session/resume` and `session/load`, and
  `session/set_mode` only toggles `plan`. A `~/.claude` `defaultMode` still applies and is not reported (§10.12).
- **The model is not taken from `-m`.** `session/new` overrides it with an account or campaign default, and a `set_model` choice persists
  across processes. The `GROK_CONFIG` overlay's `models.default` is honoured without writing the home (§10.12). The reported model id
  differs from the catalog id.
- **`promptCapabilities.image` is advertised false**, and inline `{type:"image", mimeType, data}` blocks are still accepted (measured by an ACP client on 1.0.4 and 1.0.5; MuxCode sends them). The 1.0.62 capture itself only sent text.
- **Thinking is model-dependent.** `agent_thought_chunk` streamed with `grok-4.5` (§10.12) but never with `grok-4.7`, and the
  reasoning in `chat_history.jsonl` is stored encrypted.
- **Limits are a weekly credit percentage**, polled through `_x.ai/billing`, not Claude's 5-hour and 7-day rate-limit frames. No limit
  frame has been observed.
- **Cost is always reported**, in `costUsdTicks` (1e-10 USD), even on a subscription.
- **A base prompt of about 14k tokens per turn** makes probes through `-p` expensive.
- **`streaming-messages-json` mimics the Claude SDK stream**, but it is read-only, with no approvals.
- **Timestamps come in three units:** epoch seconds (`updates.jsonl`), milliseconds (`agentTimestampMs`, `lastChangeUnixMs`) and ISO
  strings (`summary.json`, `events.jsonl`, billing). Normalise all of them to epoch ms on ingest.
- **There is an optional shared "leader" backend.** It is off by default; force it off.
- **Shift+Enter is Enter in an xterm.js terminal** [D: 21-terminal-support.md]. Use Alt+Enter for a newline.
- **Server-side state per account:** a session registry and relay (`relay.enabled`), per-turn workspace snapshots
  (`harness.disable_workspace_teleport`), and telemetry on by default [D: 26-config-reference.md, 05-configuration.md].

### 10.11 Open questions

1. **How a usage limit surfaces.** Does a subscription limit come back as a JSON-RPC error on `session/prompt` (which code? does it carry
   `promptUsage`?), or as a result with a `stopReason` and `prompt_complete.errorKind:"rate_limited"`?
   - Do `retry_state` or the `rate_limit` session notification fire?
   - How do you tell account exhaustion from 503/529 overload?
   - To settle it, run a free-tier account to its limit, since the free limit is the easiest to reach.
2. **Billing semantics.** Is `creditUsagePercent` on a 0–100 scale? Do other tiers or team accounts report `USAGE_PERIOD_TYPE_MONTHLY` or
   a shorter window? When are `monthlyLimit` and `onDemand*` filled in?
3. **Identity.**
   - Is `_x.ai/auth/info.principalId` stable across sign-ins and homes, and so the right key for spotting the same account twice (the
     Grok analogue of `accountUuid`)?
   - What values do `auth_mode` and `principalType` take besides `"Oidc"` and `"User"`?
4. **Plan detection.** What is the full `subscription_tier` vocabulary, given that it is a display name? What do `gate`, `backend_billed`
   and `isUnifiedBillingUser` mean? How do X Premium(+) accounts appear?
5. **Is the leader fully isolated per home?** The socket and lock follow `GROK_HOME`, but `/tmp/grok-file-lock-<uid>/` is shared: what are
   its slots hashed on, and can two homes contend? Do `~/.grok/leader.log`, `last-copy.txt` and `AGENTS.md` follow `GROK_HOME`?
6. **Which account a sign-in binds to.** Does `grok login` in a new home silently reuse the browser's current grok.com session, which
   would bind the wrong account? Can the self-started sign-ins of §10.3 finish without a person? How do you force a choice of account
   (device code in a private window)?
   - **Partly answered (§10.12):** `--device-auth` also opens the default browser by itself, with the code in the URL, unless that is
     blocked. The other questions are open.
7. **A guard against automatic sign-in** in non-interactive launches: `auth.preferred_method`, `disable_api_key_auth`,
   `GROK_LOGIN_DEVICE_FLOW`? What does `-p` in a signed-out home do without `-r`: print `Not signed in…`, or start a sign-in?
8. **Exact nesting of `_x.ai/session_notification`.** Is the payload under `params.update.sessionUpdate` or `params.sessionUpdate`?
   Capture one before coding the decoder.
   - **Answered (§10.12):** `params.update.sessionUpdate`, for `session/update`, `_x.ai/session_notification` and
     `_x.ai/session/update` alike.
9. **Several processes on one home.** Do `auth.json` refreshes race? (Two `grok agent` processes on one home, three turns between
   them: neither lost its sign-in, §10.13. A TUI beside an ACP session on one session id is still open.) What do the session `*.lock` files do when a second process (ACP plus
   a TUI) opens the same session, which matters for the one-writer rule?
10. **Cross-home fork against real xAI.** Is `-r <path> --fork-session` accepted server-side (conversation and session headers)? Is the
    fork uploaded to the new account's registry?
11. **Data leaving the Mac.** What are the defaults of `relay.enabled`, `harness.disable_workspace_teleport`, `[telemetry] trace_upload`
    and the dashboard, and what does each sync to xAI?
12. **Permissions.**
    - What are the `optionId`s for shell, MCP and web prompts?
    - What does `{"outcome":"cancelled"}` do?
    - Does `allow-edits-session` equal `acceptEdits` for the session?
    - Does ACP honour `[ui] permission_mode`, `GROK_DEFAULT_SELECTED_PERMISSION` or `~/.claude` `defaultMode`, and is there any ACP path
      to `acceptEdits` or `dontAsk`?
    - Is there a compat cell that stops Grok reading `.claude/settings*.json` permission rules?
    - **Mostly answered (§10.12):** the shell and web fetch `optionId`s; `cancelled` fails the call and ends the turn
      (`PermissionCancelled`); an explicit `yoloMode:false` beats `[ui] permission_mode`; `~/.claude` `defaultMode` is honoured over ACP
      in a trusted folder and no compat cell stops it. Still open: MCP options, the effect of `allow-edits-session`, `GROK_DEFAULT_SELECTED_PERMISSION`
      (documented as only the preselected row), and an open without `yoloMode`.
13. **Where `set_model` and `reasoning_effort` persist** (`config.toml`? `settings_cache.json`?), given that grok writes into the home.
    - **Sidestepped (§10.12):** the `GROK_CONFIG` overlay sets both for `session/new` without writing the home. Where a `set_model`
      persists is still unknown.
14. **Client fs and terminal.** Does Grok route edits and commands through `fs/*` and `terminal/*` when the client declares them?
15. **Thought chunks.** When, if ever, does ACP emit `agent_thought_chunk`? `-p` `json` did return `thought`.
    - **Partly answered (§10.12):** `grok-4.5` at `low` streamed them in most turns, and they are persisted and replayed. Why `grok-4.7`
      showed none is open.
16. **Background work.**
    - What do a `background_tasks.tasks[]` entry, `task_backgrounded` and `task_completed` look like?
    - Do subagent frames arrive under their own `sessionId`?
    - Does background work survive `session/close` or the process exiting?
17. **`session/resume`.** What are its exact params? Does it restore running tasks?
    - **Partly answered (§10.12):** the params are load's, `_meta.yoloMode` included, and yolo is honoured both ways. Running tasks were
      not tested.
18. **Claude → Grok import.** Can the bundled `resume-claude` skill, with `compat.claude.sessions`, read a Claude JSONL session (and
    through which `CLAUDE_CONFIG_DIR`)? This is the only possible full-history route from Claude to Grok.
19. **Process lifecycle.** Does stdin EOF cancel a running turn? What do SIGTERM and SIGINT do to the agent?
    - **Partly answered (§10.12):** with a permission pending, EOF and SIGTERM both fail the call at once, persist it as failed with no
      `turn_completed`, and exit about 3.2 s later (0 after EOF, 143 after SIGTERM). SIGINT, and either one mid-stream, are open.
20. **Side effects of `grok models`.** Does it make network calls or refresh `auth.json`? If it is side-effect-free it is the cheapest
    sign-in probe; otherwise use ACP.
21. **`--yolo` on `grok agent`,** and the hidden flags beyond `--no-auto-update`.

### 10.12 Phase 0 capture (2026-10-21, 1.0.62)

A scripted live run that answers most of §10.11 before any Grok code is written. Everything here is [R], a run in a signed-in home with
real model calls, unless it is tagged otherwise.

**How it ran.**
- **The script:** `apps/desktop/tests/live/grokCapture.test.ts`, run by the owner with `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1`. Redacted
  JSONL captures went to a notes folder outside the repo.
- **The home:** the owner's default `~/.grok` (`GROK_HOME` unset), signed in. Its `config.toml` had `[ui] permission_mode =
  "always-approve"` and `yolo = false`. That comes from reading the file outside the capture, which did not record it; the script now
  records those two keys, and nothing else of the file, before and after a run (`homeUi` in its summary). There was no
  `~/.claude/settings.json`.
- **The process:** always exactly `grok agent --no-leader stdio`.
- **The env:**
  - `process.env` minus `CLAUDE*`, `ANTHROPIC_*`, `GROK_*`, `XAI_*`, `GROVE_*`, `OTEL_*`, `CODEX_HOME`, `DISABLE_TELEMETRY` and
    `DISABLE_ERROR_REPORTING`;
  - then `GROK_DISABLE_AUTOUPDATER=1` and all ten `GROK_{CLAUDE,CURSOR}_{AGENTS,HOOKS,MCPS,RULES,SKILLS}_ENABLED=false`;
  - `GROK_MEMORY=0`, so the run left no memory notes in the home;
  - `GROK_CONFIG={"models":{"default":"grok-4.5","default_reasoning_effort":"low"}}`.
- **The model:** `grok-4.5` at `low`. The script skipped `grok-4.7-build-fast` ("2x the price") and took the last listed model.
  - One exception: the no-prompt `sessions/changed` check (below) ran on its own, in a run filtered to that test. It had an empty
    `GROK_CONFIG`, so its session opened on the home's default, `grok-4.7` at `high`. It sent no prompt and no `set_config_option`.
    The script now picks the model and builds the overlay before any session in a filtered run too.
- **The prompts:** nine, in fresh `mkdtemp` git repos. The seven turns that finished cost $0.20 in `costUsdTicks`.
- **Cleanup:**
  - Every session it created (five) was removed with `grok sessions delete`, then each scratch cwd's folder, which held only
    `prompt_history.jsonl`.
  - `config.toml` and `trusted_folders.toml` were not modified.
  - `auth.json`, `models_cache.json` and `settings_cache.json` were rewritten by grok itself, as every start does (§10.3).

**Ids and opening a session.**
- **Client-chosen ids:** a UUIDv7 and a UUIDv4 `_meta.sessionId` were both accepted, and `session/new` returned the same id.
- **The `GROK_CONFIG` overlay applies to `session/new`.**
  - Every session of the full run opened on `grok-4.5` at `low`, with no `set_model` or `set_config_option`, and `config.toml` was
    untouched.
  - So a wrapper can choose the model and effort per process without writing into the home. The persistence noted in §10.5 (Models)
    comes from `set_config_option`.
  - Not tested: whether `session/resume` and `session/load` take the overlay or the session's stored model. Both were `grok-4.5`/`low`
    here.
- **The `session/new` result:** `{sessionId, models, configOptions, _meta:{currentWorkingDirectory, isGitRepo, gitRoot,
  showNonGitWarning, feedbackEnabled, codebaseIndexed, "x.ai/sessionConfig", "x.ai/sessionDetail", "x.ai/memoryNotesWritable"}}`.
- **Setup phases:**
  - Only `auth` … `agent_build` (eight) arrived before the reply.
  - `git_discovery`, `finalize_response`, `tool_overrides` and `response_ready` came just after it.
  - `model_switch` did not appear (the model came from the overlay).
- **`session/resume`:**
  - It takes load's params, `{sessionId, cwd, mcpServers:[], _meta:{yoloMode, autoMode}}`.
  - It returns `{models, configOptions, _meta:{sessionId, codebaseIndexed, "x.ai/sessionConfig", "x.ai/sessionDetail",
    "x.ai/memoryNotesWritable"}}`.
  - Before the reply it sends `_x.ai/mcp_initialized`, `available_commands_update`, `background_tasks {tasks:[]}` and
    `model_changed {model_id, reasoning_effort}`.
  - `session/load` returns the same keys after its replay.
- **No open reply reports yolo.** `x.ai/sessionDetail` is `{sessionId, kind:"build", cwd, currentModelId, title?}`, and
  `x.ai/sessionConfig` lists the model and effort options with `selected`.

**q8: the nesting.**
- Every frame of `session/update`, `_x.ai/session_notification` and `_x.ai/session/update` had its payload in `params.update` and its
  kind in `params.update.sessionUpdate`, with `sessionId` and `_meta` beside `update`.
- That held for 16 kinds (18 method/kind pairs: `turn_completed` and `background_tasks` came under two methods) and 236 frames. None
  was flat:
  ```json
  {"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"sessionId":"…","update":{"sessionUpdate":"pending_interaction","tool_call_id":"call-…-0","kind":"permission"}}}
  ```

**`yoloMode` is honoured on all three opens, both ways.** Each row asked for one Write in the scratch repo:

| Open | `_meta.yoloMode` | `session/request_permission` | `sessions/changed.yolo` | `events.jsonl` `yolo_mode` |
|---|---|---|---|---|
| `session/new` (UUIDv7) | `false` | yes | `false` | `false` |
| `session/new` (UUIDv4) | `true` | no | `true` | not read |
| `session/resume` | `true` | no | `true` | `true` |
| `session/resume` (next process) | `false` | yes | `false` | `false` |
| `session/load` | `true` | no | `true` | `true` |
| `session/load` (next process) | `false` | yes | `false` | `false` |

- **The home's `[ui] permission_mode = "always-approve"` did not apply:** an explicit `yoloMode:false` asked. An open without `yoloMode`
  was not tested.
- **When yolo is reported:**
  - `_x.ai/sessions/changed` upserts a session only when a prompt starts (`activity:"working"`, 7–37 ms after `session/prompt`) and
    when it ends (`"idle"`).
  - Nothing arrived in the 3 s after a `session/new` or a `session/resume` that had no prompt (the run without the overlay, above).
  - So a client first sees `yolo` at the start of the first turn, before that turn's first `tool_call` (here at least 1.5 s later), and
    never at open time.
- **Both keys are always present:** `{upserted:[…], removed:[]}`. `session/close` sends `{upserted:[], removed:["<sessionId>"]}` within
  5 ms.
- **An auto-approved call** still emits `pending_interaction {kind:"permission"}` and `interaction_resolved`, but no
  `session/request_permission`.

**Claude permission settings reach ACP sessions.**
- **User level: honoured.**
  - The setup: `HOME` was a scratch dir whose `.claude/settings.json` held `{"permissions":{"defaultMode":"acceptEdits"}}`; `GROK_HOME`
    was the absolute default home; all ten compat cells were `false`; and the session had `yoloMode:false`.
  - The Write ran without a permission request, and `sessions/changed.yolo` stayed `false`.
  - `grok inspect --json` in the same env listed `<HOME>/.claude/settings.json (settings)` under `permissions.sources`, with `loaded:1`.
  - **The folder was trusted:** that inspect reported `projectTrusted:true` for the scratch repo, although `trusted_folders.toml` never
    named it. The project-level case below ran in a repo made the same way, but with the real `HOME`, and was untrusted. So the two
    cases differ in folder trust as well as in level, and whether user-level settings apply in an untrusted folder was not tested.
  - So the compat cells don't gate permission settings, and a yolo watch can't see an inherited `acceptEdits`.
- **Project level, in an untrusted folder: not honoured.**
  - The same file in a fresh repo's `.claude/`, with the real `HOME` (which has no `~/.claude/settings.json`), left the Write asking.
  - `grok inspect` there gave `projectTrusted:false` and no sources.
  - The ACP `folder_trust` setup phase did not trust the folder, and nothing was written to `trusted_folders.toml`.
  - A trusted folder's project settings presumably apply [I]: folder trust gates them [D: 22-permissions-and-safety.md].
- **`grok inspect --json` reports each compat cell with its source**, e.g. `claude.hooks=false(env)`. `claude.sessions`,
  `cursor.sessions` and `codex.sessions` stay `true(default)`, since no env var covers them.

**Permission requests.** Write is as in §10.5. New here:
- **Shell:**
  - ``toolCall {kind:"execute", title:"Execute `printf hi > b.txt`", rawInput:{variant:"Bash", command, description, is_background}}``,
    with `x.ai/tool.name:"run_terminal_command"`.
  - The options:
    - `always-allow` (`allow_always`), "Yes, and don't ask again for bash commands"
    - `allow-once` (`allow_once`), "Yes, proceed"
    - `reject-once` (`reject_once`), "No, and tell Grok what to do differently"
    - `reject-always` (`reject_always`), "No, and don't ask again for this command"
- **Web fetch:**
  - `toolCall {kind:"fetch", title:"Fetch: https://example.com", rawInput:{variant, url}}`, with
    `x.ai/tool {name:"web_fetch", kind:"web_fetch", read_only:true}`. It is read-only and still asks.
  - The options are `allow-always-domain` ("Yes, always allow example.com for this project"), `allow-once` ("Yes, allow once"),
    `reject-once` and `reject-always-domain` ("No, never allow example.com for this project").
- **The `allow_always` ids differ per tool:** `allow-edits-session`, `always-allow` and `allow-always-domain`. Only the edit one is
  session-scoped by its wording; the others say "for this project" or "don't ask again".
- **Parallel calls:** the two tool calls of one model response raised one request each, 8 ms apart. The client answered the first at
  once, and its `interaction_resolved` came before the second `tool_call` and its request. So whether Grok keeps two requests
  outstanding at once is untested: a rerun would have to hold the first answer back until the second request arrives or a timeout
  passes.
- **`{"outcome":"cancelled"}`:**
  - It fails that call: `status:"failed"`, text "User cancelled the execution for tool `web_fetch`", `_meta.toolNotRun:"cancelled"`.
  - It ends the turn: `stopReason:"cancelled"`, with `cancellationCategory:"PermissionCancelled"` in the prompt result's `_meta`, the
    `turn_completed` `_meta` and `prompt_complete`.
  - The sibling shell call, already allowed, still ran to `completed` before `turn_completed`.

**Tool frames, for the reducer.**
- **The first `tool_call` frame:** `{toolCallId, title:"<tool name>", rawInput:<model input>, _meta:{"x.ai/tool":{version, name, kind,
  namespace:"grok_build", label, read_only}}}`. Its envelope's `_meta.updateParams.kind` is `"Other"`.
- **Then a `tool_call_update` with no `status`.** It carries the ACP `kind`, a readable `title`, `content` (a diff for an edit, the
  description text for a shell command), `locations`, and `rawInput` with a `variant`. Its own `_meta['x.ai/tool']` names the tool again,
  with the tool's `input` (`{path}` for a write, `{command, description}` for a shell command; the web fetch's had none). The final
  update (`completed` or `failed`) has no `x.ai/tool`: a failed one's own `_meta` is only `{toolNotRun}` when the client refused it.
- **A successful Write:** `{status:"completed", content:[{type:"diff", path, oldText, newText, _meta:{details:[…]}}],
  rawOutput:{type:"SearchReplace", EditsApplied:{…}}}`.
- **A shell command:**
  - `in_progress`, then `completed`. The `in_progress` update came with no envelope `_meta` (no `eventId`, no time) and is not persisted.
  - `rawOutput:{type:"Bash", output, output_for_prompt:"exit: 0\n", exit_code, command, truncated, signal, timed_out, description,
    current_dir, output_file, total_bytes}`.
  - `output_file` is `<session dir>/terminal/<toolCallId>.log`.

**Two-block prompts work.**
- `prompt:[{type:"text",…},{type:"text",…}]` was accepted, and the model used both blocks: the file got the codeword from block 1.
- `_x.ai/queue/changed` showed the two texts joined with a blank line.
- `updates.jsonl` keeps one `user_message_chunk` per block, and `session/load` replays both.

**Thought chunks are emitted (§10.5 corrected).** With `grok-4.5` at `low`, `agent_thought_chunk {content:{type:"text", text}}` arrived
live in most turns. It is persisted in `updates.jsonl` and replayed by `session/load`. The earlier `grok-4.7` runs never showed one.

**What `updates.jsonl` persists.**
- **Persisted:**
  - `user_message_chunk`, one per prompt block: the envelope `_meta` is only `{agentTimestampMs, eventId}`, and the update's own
    `_meta` is `{modelId, promptIndex}` (e.g. `"update":{"sessionUpdate":"user_message_chunk","content":{…},"_meta":{"modelId":"grok-4.5",
    "promptIndex":0}}`); the blocks of one prompt share its `promptIndex`
  - `agent_thought_chunk`, and `agent_message_chunk` (merged)
  - `tool_call`, and every `tool_call_update`, including the final status, except a shell call's `in_progress`
  - `turn_completed` and `background_tasks`, both under `_x.ai/session/update`. A `background_tasks` line follows each resume or load.
- **Not persisted:** `response_completed`, `tool_call_delta_chunk`, `pending_interaction`, `interaction_resolved`, `model_changed`,
  `available_commands_update`, `session_info_update`, `session_summary_generated` and `last_turn_summary`.
- **The envelope `_meta` of thought, message and tool lines** is the one they streamed with: `totalTokens` (the conversation's size, the
  same on one model response's frames and higher after a tool result: 15 970 on a turn's two tool calls, 15 982 on the update after the
  shell call ran), `requestTrimmedTokens`, `eventId`, `agentTimestampMs`, `promptId`, `streamStartMs`, `turnStartMs` and `updateType`
  (`chunkId` on a text chunk, `updateParams` on a tool line). User chunks, `turn_completed` and `background_tasks` carry no `totalTokens`.
  Since `response_completed` is not persisted, the newest prompt's `totalTokens` is the only context size the file holds.
- **`promptId`** is in the envelope `_meta` of thought, message and tool lines. It is not on `user_message_chunk`, or on
  `turn_completed`, which has `prompt_id` inside its update.
- **`timestamp`** is a number, in epoch seconds (§10.4).
- **`eventId`** is `<sessionId>-<n>`, and `n` is counted per process: one file held a message chunk `…-19` from the first process and a
  user chunk `…-19` from the next, and the `background_tasks` lines after its four resumes and loads read `-17`, `-2`, `-56` and `-74`. Only
  `eventId` together with `agentTimestampMs` tells two lines apart.
- **An interrupted turn** (stdin EOF or SIGTERM while a permission request was pending) leaves:
  - its `user_message_chunk` and `tool_call`;
  - a `tool_call_update` with `status:"failed"` and the text "Failed to request permission from user: failed to request permission for
    tool `write`";
  - no `turn_completed`.

**Replay (`session/load`) of that same history.**
- Each tool call came back as one `tool_call` carrying its final status (`completed` or `failed`). No `tool_call_update` was replayed.
  - It came where the call's **last** update had been, with that update's `eventId` and time: a turn whose shell call (asked first) finished
    after its web fetch (asked second) was refused replayed the fetch first. Its `title` and `kind` are the readable ones ("Write `<path>`",
    `edit`); only `_meta['x.ai/tool'].name` still names the tool.
  - Its `_meta` is the call's frames merged: the `tool_call`'s own `x.ai/tool` (without the `input` the first update added), and
    `toolNotRun` beside it for a refused call (`{"x.ai/tool":{…"name":"web_fetch"…},"toolNotRun":"cancelled"}`).
- User chunks carry `promptIndex` in the update's own `_meta`, as persisted. Thought, message and tool frames carry `promptId`. Every
  replayed frame has `isReplay:true`.
- `turn_completed` came once per finished turn: three for the four turns, since the interrupted one had none. The persisted
  `background_tasks` lines came too. There was no `response_completed`.

**Usage and caching.**
- **Per call:** `response_completed.usage.input_tokens` excludes cache reads. A call's input is
  `input_tokens + cache_read_input_tokens` (e.g. 14 841 + 640).
- **Per turn:** `turn_completed.usage.inputTokens` includes them. It is the sum over the turn's calls of both
  (31 181 = 14 841 + 640 + 14 548 + 1 152), and `cachedReadTokens` is the sum of the cache reads.
- **The `session/prompt` result:** its top-level `_meta` `inputTokens`, `outputTokens` and `cachedReadTokens` describe the **last** call
  (15 700 = 14 548 + 1 152), and `_meta.usage` is the turn total. `_meta.totalTokens` was a few tokens above that last call's input plus
  output, so it reads as the context size.
- **The cache survives turns and processes.** The second turn read 15 616 of 15 778 input tokens from cache. A turn in a new process,
  after `session/load`, read 16 384 of 16 674. `cache_creation_input_tokens` and `cacheCreationTokens` were always 0.
- **Ids:** `modelUsage` keys the model as `grok-4.5-build` (catalog `grok-4.5`).
- **Cost on `grok-4.5`/`low`:** $0.060 for a cold first turn, and $0.006–$0.045 for later turns.

**Lifecycle.**
- **`session/close`** returns `{"_meta":{"x.ai/closeOutcome":"closed"}}` after about 650 ms, preceded by the `sessions/changed` removal.
  - Afterwards `_x.ai/session/usage` for that id gave `-32002` "session not found": the session is unloaded.
  - Its files stay, and `session/resume` in another process works.
- **Idle stdin EOF:** exit 0 after 2.2–2.9 s, across eight processes.
- **Stdin EOF while a permission request is pending:**
  - Within about 100 ms stderr logs `ERROR failed to request permission … "server shut down unexpectedly"`, and the call is persisted
    as failed (above).
  - No further frame is written to stdout, and the `session/prompt` request gets no reply.
  - The process exits 0 about 3.2 s after the EOF.
- **SIGTERM in the same state:** the same failure and persistence, then exit **code 143** (a normal exit status, not a signal), about
  3.2 s after the signal.
- **Not tested:** SIGINT, and EOF or SIGTERM while text is streaming.

**The session folder of an ACP session.**
- **Files:** `announcement_state.json`, `chat_history.jsonl`, `events.jsonl`, `prompt_context.json`, `resources_state.json`,
  `rewind_points.jsonl`, `signals.json`, `summary.json`, `system_prompt.txt`, `terminal/`, `title_refresh_idx`, `tool_definitions.json`,
  `updates.jsonl` and `usage.json`, plus `*.lock` files.
- **`summary.json` keys:** `agent_id`, `agent_name:"grok-build-plan"`, `attempt_id`, `chat_format_version`, `created_at`,
  `current_model_id`, `generated_title`, `git_root_dir`, `grok_home`, `info`, `last_active_at`, `next_trace_turn`, `num_chat_messages`,
  `num_messages`, `reasoning_effort`, `request_id`, `sandbox_profile:"off"`, `session_summary` and `updated_at`. There is no
  `session_kind`; §10.4 saw `"headless"` on `-p` sessions.
- **`events.jsonl`** records `yolo_mode` on every `turn_started`, so each turn's mode is on disk.

**`tool_definitions.json`** of a session (26 tools; parameter keys):

| Tool | Parameters |
|---|---|
| `write` | `file_path`, `content` |
| `search_replace` | `file_path`, `old_string`, `new_string`, `replace_all` |
| `read_file` | `target_file`, `offset`, `limit`, `pages`, `format` |
| `list_dir` | `target_directory` |
| `grep` | `pattern`, `path`, `glob`, `-B`, `-A`, `-C`, `-i`, `type`, `head_limit`, `multiline` |
| `run_terminal_command` | `command`, `block_until_ms`, `description` |
| `get_command_or_subagent_output` | `task_ids`, `timeout_ms` |
| `kill_command_or_subagent` | `task_id` |
| `monitor` | `command`, `description`, `timeout_ms`, `persistent` |
| `spawn_subagent` | `prompt`, `description`, `background`, `isolation`, `resume_from`, `cwd` |
| `scheduler_create` | `task_id`, `interval`, `prompt`, `durable`, `fire_immediately` |
| `scheduler_delete`, `scheduler_list` | `task_id`; none |
| `todo_write` | `merge`, `todos` |
| `web_fetch` | `url` |
| `search_tool`, `use_tool` | `query`, `limit`; `tool_name`, `tool_input`, `tool_input_file`, `file` |
| `workflow` | `source`, `agent_budget`, `args`, `validate_only` |
| `enter_plan_mode`, `exit_plan_mode` | none |
| `ask_user_question` | `questions` |
| `send_feedback` | `title`, `details`, `product_area`, `type`, `task_category`, `failure_mode`, `draft_id` |
| `image_gen`, `image_edit`, `image_to_video`, `reference_to_video` | `prompt`, `image`, `aspect_ratio` and more |

- There is no web-search tool; the catalog entry has `supports_backend_search` instead.
- **`todo_write` merges by default.** Its schema text in the 1.0.62 binary (read with `strings`; no profile file opened): `merge` "If true,
  update only the items you pass, matched by id. To change only a status, pass id and status. If false, replace the whole list. The default
  is true."; `todos` "Items to add or update. If merge is false, this is the full new list."; an item's `id` "Keep it the same across
  updates."; `content` "Required for a new item."; a new item's status defaults to `pending`. So a call without `merge` carries only the
  todos it changes, often `{id, status}` alone: MuxCode folds it into the list before it (ARCHITECTURE §3 "ACP to ChatItem"). The same
  strings list a fourth status label beside `pending`, `in_progress` and `completed`: `cancelled` (not seen on the wire).
- The shell permission's `rawInput` added `variant` and `is_background` to the tool's own parameters.

**Billing can fail for a while.**
- `_x.ai/billing` returned `-32603 "Internal error"`, with data `"Billing service error: cursor billing: meter unavailable"` and, a
  minute later, `"… snapshot failed"`.
- Three minutes later it answered normally (`creditUsagePercent:1`).
- A poller should keep the last good window and must not take this error for signed out, which is `-32000` (§10.3).

**Device-code sign-in [E].**
- **How it ran:**
  - In a brand-new scratch `GROK_HOME`, with a scratch `HOME`.
  - Inside a `sandbox-exec` profile that blocks LaunchServices, `/usr/bin/open` and the pasteboard, with `BROWSER` pointed at a no-op
    that records calls.
  - Killed as soon as the code was printed, and never approved.
- **What it printed:** within 0.5 s (0.36 s without a pty, 0.45 s with one), the same text on stderr without a pty and on the pty
  with one:
  ```
  To sign in, open this URL in your browser:

    https://accounts.x.ai/oauth2/device?user_code=<code>

  <ISO timestamp> ERROR failed to get default browser, falling back to Safari
    (Could not open browser automatically — open the URL above manually.)

  Confirm this code in your browser:

    <code>

  Only continue with a code you requested. Don't share it with anyone.

  Waiting for authorization...
  ```
- **It opens a browser by itself.**
  - It goes through LaunchServices (the default browser, else Safari), with the code already in the URL. `BROWSER` was never called;
    only the sandbox stopped it.
  - So an unsandboxed `--device-auth` puts the code in front of whichever account the default browser is signed in to on grok.com
    (§10.3, hazard 2).
- **The code** is uppercase letters and digits in hyphenated groups. The URL is the flow's `verification_uri_complete`.
- **It needed no input.** SIGTERM ended it (by signal, with no exit code).
- **The home then held only `docs/` and `logs/unified.jsonl`:** no `auth.json` and no `config.toml`.

**`grok --version` has no side effects [E].** With `GROK_HOME` pointing at an empty or a missing dir it wrote nothing, while
`grok version --json` created `docs/` (§10.1).

**Not covered:**
- MCP permission options, and the effect of `allow-edits-session` and the other `allow_always` answers
- an open without `yoloMode`, project settings in a trusted folder, and user-level settings in an untrusted folder
- two permission requests outstanding at once (every request was answered as it arrived)
- SIGINT, and EOF or SIGTERM mid-stream
- a non-empty `background_tasks`, and any usage limit

### 10.13 Live suite (2026-10-22, 1.0.62)

MuxCode's own Grok code against the real CLI: the probe, `GrokDriver`, and one SessionManager round trip on the sessions harness.
Everything here is [R] unless it is tagged otherwise.

**How it ran.**
- **The script:** `apps/desktop/tests/live/grokLive.test.ts`, with `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1`, so `npm run test:live` skips it.
  It ran twice on 2026-10-22. The first run failed two of its eight steps, most likely 3 and 4 [I]: the suite looked for
  `cancellationCategory` in the update, where grok does not put it (see "Where `cancellationCategory` is" below), a fix to the suite,
  not to MuxCode (no log of that run was kept, and its summary has only nulls there). That run's summary also showed every model with no
  effort level (mismatch 1 below); mismatch 2 was found before it ran. The second run, after the fixes, passed all eight in 34 s. Each
  summary (key sets, booleans, methods, kinds and timings, never an identity value) went to a notes folder outside the repo.
- **The home:** the owner's default `~/.grok` (`GROK_HOME` unset: a Grok account with `configDir: null`), signed in. A `grok` the owner
  had started kept running in that home through both runs.
- **The binary:** found as the app finds it. `resolveGrokBinary` ran on the captured login-shell env, and the `PATH`'s `grok` resolved
  to `grok-native` 1.0.62 (source `system`, no warning).
- **The env:** `buildChildEnv`'s Grok recipe, plus `GROK_MEMORY=0` as in §10.12.
  - No `grok agent` child (the two probes and the three sessions, all spawned through `AcpProcess`) carried a `GROK_*` key outside
    `GROK_CONFIG`, `GROK_DISABLE_AUTOUPDATER`, `GROK_MEMORY` and the ten compat cells. The first session's carried exactly those, the
    only keys the runs recorded; a probe's cannot carry `GROK_CONFIG` (`probe.ts` builds its env with no overlay). The suite now records
    every child's keys and checks them exactly.
  - None of them carried `GROK_HOME`, or any `CLAUDE*`, `ANTHROPIC_*`, `XAI_*`, `GROVE_*`, `OTEL_*` or `CODEX_HOME` key. Two other grok
    runs bypass that check: `grok --version` (`GROK_HOME` at a scratch folder, D15) and the cleanup's `grok sessions delete`, both
    built with `buildChildEnv` too.
  - The SessionManager round trip ran on the harness's base env, which includes its leak bait (`XAI_API_KEY`, `GROK_HOME`, `GROK_AUTH`,
    `GROK_CONFIG`, `GROVE_AUTH_TOKEN`, `CODEX_HOME`, …). None of it reached grok.
- **The model:** `grok-4.5` at `low` from the probe's catalog, opened through the `GROK_CONFIG` overlay. `grok-4.7-build-fast` was
  skipped as "2x the price".
- **Six prompts per run:**
  - the main session: four turns, $0.045 (`costUsdTicks`);
  - the resumed turn: $0.005;
  - the Bypass turn: $0.036.
- **An allow-list around `AcpProcess`:** no request but `initialize`, the three probe calls and
  `session/new|resume|load|prompt|close`, and no notification but `session/cancel`, was ever written. A resume was allowed only for an id
  the run created, in the exact cwd it was created in. Neither run broke the list.
- **Cleanup:**
  - Both sessions of each run were deleted with `grok sessions delete <id>`.
  - Each scratch cwd's folder then held only `prompt_history.jsonl` and was removed.
  - Afterwards no session folder of a scratch cwd and no grok of the run was left. The runs checked the driver's `/tmp` repo in both
    spellings and the other scratch cwds as given; the suite now checks every one in both.
  - `config.toml`, `trusted_folders.toml` and `active_sessions.json` kept their size and mtime: seen by a stat outside the suite after
    both runs, which did not record it [I]. The suite now records it (`homeFilesUnchanged`) and requires it of the first two.

**Two mismatches, and their fixes.**
1. **`reasoningEfforts` is a list of objects** (§10.5).
   - The shape: each model row's `_meta.reasoningEfforts` (`initialize`'s `modelState`) is `[{id, value, label, description,
     default}]`, e.g. `{id:"low", value:"low", label:"Low", description:"Fastest responses. Best for simple tasks.", default:false}`. The
     §10.12 capture holds the same shape.
   - The bug: MuxCode's `grokModelsFromState` matched bare strings only, so every Grok model listed no effort levels. An account offered
     no effort choice, and a new session's overlay named no effort. In the first run the sessions opened on the home's own default
     effort (`xhigh` in this home), not `low`.
   - The fix: the decoder takes an entry's `value` (then `id`), and still reads a bare string. `fake-grok` now sends the object shape.
     In the second run the overlay's `low` applied.
2. **A resume under another spelling of its cwd would have reached grok** (§10.4).
   - The bug: the preflight (D13) found the session by id under any `sessions/<folder>/`. So a `grokCwd` of `/private/tmp/x`, for a
     session started in `/tmp/x`, passed it, and `session/resume` would have gone out with the other string. What grok does with that
     on `session/resume` is unverified (`session/load` answers `-32603 "Path not found."`).
   - How it was found: by reading the driver against the suite's step 6 before the first run. The suite's allow-list refuses such a
     resume as a violation.
   - The fix: `grokSessionCwdElsewhere` (`grok/paths.ts`) decodes the name of the folder the session is in. When that is another
     absolute path than `grokCwd`, the start fails `path_moved` with nothing spawned: "This Grok session was started in <cwd>, and Grok
     resumes a session only from the exact path it started in (not <grokCwd>)."
   - Not compared: a `grokCwd` past 255 encoded bytes. Its folder is the slug-plus-hash form with the path in a `.cwd` file, which
     grok resolves by itself [D: 17-sessions.md]; no run has made one.

**What the suite pinned through MuxCode's code.**
- **The probe:**
  - It sent `initialize`, `check_subscription`, `auth/info` and `billing`, nothing else, and grok exited after the EOF.
  - Identity keys: `accountUuid`, `email`, `organizationUuid` and `subscriptionType` (no `displayName`); the kind was `personal`.
  - The Weekly credits window came back in the same period before and after the run, and its usage did not go down.
  - Six commands were left after MuxCode's filter, none of them a refused one.
- **`session/new`:**
  - MuxCode's UUIDv7 was honoured.
  - `yoloMode:false` asked for every Write despite the `[ui] permission_mode = "always-approve"` the home had in §10.12 (not re-read
    by this suite).
  - `sessions/changed.yolo` was `[false, false]`: at the prompt's start and at its end.
- **A plain turn:** about 2.5 s. The billing read after it gave the Weekly credits window.
- **A Write card:**
  - The agent's request id was `0` again.
  - The card read ``title:"Write `<cwd>/a.txt`"``, tool `Write`; its only lasting option was `allow-edits-session`.
  - `allow-once` wrote the file, and the tool card ended `done`.
  - `reject-once` ended the turn `cancelled` / `PermissionRejected`, the tool card `denied` and no file.
- **Where `cancellationCategory` is:** in the `session/prompt` result's `_meta`, in `_x.ai/session/prompt_complete`, and in the
  envelope `params._meta` of the live `turn_completed` (not in the update, nor in the update's own `_meta`). MuxCode reads the first
  and the third.
- **Stop while the reply streams** (§10.5's `session/cancel`, now through MuxCode's interrupt):
  - The first text arrived 1.5–1.7 s after the prompt.
  - `session/cancel` then got the prompt's answer 27–29 ms later: `cancelled`, `MidTurnAbort` in all three places above.
- **Stop (D21):** `session/close`, then EOF, then exit 0 about 3 s after the stop began; the exit was clean.
- **Resume in a new process with the exact cwd:**
  - The process received `initialize` and `session/resume` only. There was no replay.
  - `background_tasks {tasks:[]}` and `model_changed` came before the reply.
  - The session opened on `grok-4.5` / `low`, not on the home's default effort, so no `set_config_option` was needed. The overlay named
    the same pair, so which of the two a resume takes is still not separated.
  - The resumed conversation remembered the earlier Write: asked for the word in `a.txt`, it answered it.
- **The other spelling:** the home held only `sessions/%2Ftmp%2F…/<sid>/`. MuxCode refused `/private/tmp/…` with nothing spawned.
- **Bypass through SessionManager** (Settings' Bypass opt-in on, a conversation in `bypassPermissions`):
  - `session/new` carried `_meta {sessionId, yoloMode:true, autoMode:false}`.
  - No `session/request_permission` came, and no card showed. The Write ran (`done`).
  - `pending_interaction` and `interaction_resolved` still came.
  - `sessions/changed.yolo` was `[true, true]`; the yolo watch stayed quiet, and the phase ended `idle`.
  - The segment: `provider: 'grok'`, `configDir: null`, `grokCwd` the conversation's cwd, a UUIDv7, and the located `updates.jsonl` as
    `transcriptPath`.
  - The usage monitor held the Weekly credits window from the live billing read.
  - A title (`session_info_update`, with `session_summary_generated`) came during that first turn.
- **`active_sessions.json`** in the home never named a session of the run, or its cwd, while it ran or after (a boolean; nothing of the
  file was kept). It is no registry of live ACP sessions MuxCode could check for an external writer (§0 rule 6, design R5).
- **`memtrace/`:** one file changed during each run, named `<n>-<pid>.jsonl` with the pid of the owner's own grok, which ran meanwhile.
  No file of the run's processes appeared there (`GROK_MEMORY=0`).
- **Trusted folders:** the scratch cwds were not added to `trusted_folders.toml`.

**Not covered:**
- a usage limit, and a non-empty `background_tasks`;
- MCP permission options;
- `session/load` (MuxCode's fallback) against the real CLI;
- whether a resume takes the overlay or the session's stored model and effort;
- the Ask ↔ Bypass restart through SessionManager (a `session/resume` with the other `yoloMode`), design §12's "yolo respawn both
  ways": the Bypass step opens a new session already in Bypass. Its halves are verified apart: §10.12 saw `yoloMode` honoured on
  `session/resume` both ways, and `tests/integration/sessions/grok.test.ts` checks the restart's resumes on fake-grok.

**Runs after the branch's whole review (2026-10-22).** The review added step 7b: two `GrokDriver`s in the default home at once, two
scratch cwds, a turn on one, the other, then the first, with no `auth_failed`, `auth.json` still there and both exits clean. Its three
prompts took the run past the suite's cap of six, so the cap is nine.
- **Two sessions on one home at once: passed** [R]. Neither lost its sign-in. This answers §10.11's question for two concurrent
  `grok agent` processes on one home: both refreshed `auth.json` without logging the other out, over at least three turns.
- **Three runs at nine prompts:** the first stopped at the old cap of six (the test's own guard). The second passed every step except
  step 3: the permission request the model raised for "write the file" was not a `Write`, so the step's `toolName: 'Write'` check
  failed. The third passed 9 of 9. That is the model choosing a different tool for the same instruction, not a MuxCode mismatch:
  MuxCode drew the card from whatever tool it got. A failing step 3 alone is worth re-running before it is read as a regression.

Re-run the suite on every Grok CLI bump.

### 10.14 Re-verified on 1.0.77 (offline, 2026-11-06)

MuxCode's tested Grok moved from 1.0.62 to 1.0.77 (npm `latest` that day; `alpha` was 1.0.78). Everything here is [E]: both binaries
(1.0.62 and 1.0.77, side by side) ran under `env -i` with a scratch `HOME` and a scratch `GROK_HOME`, no credentials, `PATH=/usr/bin:/bin`,
`GROK_DISABLE_AUTOUPDATER=1`, and no process left running. Nothing touched a real home, and no model endpoint was called.

**How the binary ships.** `@xai-official/grok` is a launcher only (5 files: `bin/grok`, `bin/grok-bootstrap.js`, `bin/postinstall.js`,
README, package.json). The Mach-O comes from the optional platform package (`@xai-official/grok-darwin-arm64`, same version), as
`bin/grok.br`, brotli-compressed, which `postinstall.js` decompresses into `<GROK_HOME>/bin/grok-<version>` and `grok-native` [S]. The
launcher's `postinstall.js` and `grok-bootstrap.js` are byte-identical on 1.0.62 and 1.0.77, so the install layout of §10.1 is
unchanged [S] (postinstall was not run). The 1.0.77 binary is 185 MB (1.0.62: 176 MB), signed with the hardened runtime.

**Held (same bytes or same shape as 1.0.62):**
- `--version` prints `grok 1.0.77 (50ca579fa996)`, so `parseGrokVersion` reads it; the flag still writes nothing into an empty `HOME`.
  `version --json` is `{currentVersion:"1.0.77 (50ca579fa996)", channel:"unknown"}` (the version string carries the hash, as on 1.0.62).
- A fresh `GROK_HOME` after `initialize`, `session/new`, `session/list` and `session/load` holds the same entries as on 1.0.62
  (`.config-init.lock`, `.metadata_version`, `README.md`, `agent_id`, `config.toml` with the one `[marketplace]` line, `docs/`,
  `installed-plugins/`, `logs/`, `managed_config.lock`, `sessions/`; no `auth.json`). Nothing under `HOME`.
- `grok agent --no-leader stdio`: ACP `protocolVersion` 1 accepted; `authMethods` is only `grok.com`; `_meta.defaultAuthMethodId` is
  `null`; `agentCapabilities` keeps `loadSession`, `mcpCapabilities {http, sse}`, `sessionCapabilities {list, resume, close}`, `auth {}`
  and the same `_meta` (`x.ai/fs_notify`, `x.ai/hooks`, `x.ai/capabilities`); the result `_meta` still has `agentVersion`, `agentId`,
  `modelState`, `mcpServers`, `availableCommands` (`compact`, `always-approve`, `context`, `session-info`, `deep-research`, `workflow`,
  `goal`: no `auto`, `auto-review`, `login` or `logout`), `grokShell:true`, `x.ai/mcp/sdk`, `x.ai/pluginDirs`.
- Signed-out behaviour (TF 10.3), identical: `_x.ai/auth/check_subscription` is `{authenticated:false, meta:null}`; `_x.ai/auth/info` has the
  same keys, all `null` (and `teamBlockedReasons:[]`); `_x.ai/billing` is `-32000 "Authentication required"` with data
  `"Authentication required to fetch billing data"`; `x.ai/billing` without the underscore is `-32601`; `session/new` is
  `-32000 "Authentication required"` with data `"no auth method id provided"`, after the `_x.ai/session/setup` phases (`auth`,
  `resolve_workspace`, `folder_trust`, `plugin_registry`, `mcp_merge`, `persistence_init`; 1.0.77 sends `spawn_session_actor` before
  the refusal, 1.0.62 after it: notification order is not relied on). None of it started a sign-in. So a signed-out home is still told
  from a signed-in one by `check_subscription` and `authMethods`, and MuxCode's probe needs no change.
- `session/list` signed out: `{sessions:[], _meta:{x.ai/facets, x.ai/partial}}`. `session/load` of an unknown id: `-32603 "Path not
  found."` `FS_NOT_FOUND`, as on 1.0.62.
- `modelState` signed out: the same two-model list (`grok-4.6` default, `grok-4.5`) on both versions; each model's `_meta` has
  `supportsReasoningEffort`, `reasoningEffort` and `reasoningEfforts` as objects `{id, value, label, description, default}`
  (TF 10.13's shape; `xhigh` is listed for `grok-4.6`).
- `grok login` still takes `--device-auth` (alias `--device-code`) and `--oauth`.

**Changed (small):**
- **`agentCapabilities.promptCapabilities.image` is `true` on 1.0.77** (it was `false` on 1.0.62, TF 10.5). MuxCode never read it and
  sends inline image blocks either way; the fake now advertises `true`.
- `session/prompt` with an id the process has not loaded: data `"unknown session id: session x is not loaded in this process; call
  session/load or session/resume first"` (1.0.62: `"unknown session id"`), still `-32602`. MuxCode matches on the code.
- `_x.ai/mcp/servers_updated` can arrive again after the first answer (an extra empty `{mcpServers:[]}`); the same `mcpServers` key.
- `grok agent` and `grok agent stdio` may print `A new version of Grok Build is available: <current> -> <latest> [<channel>]` on stderr at
  startup (18-sandbox.md) [D]; not seen with `GROK_DISABLE_AUTOUPDATER=1`. stderr is only logged.
- `login --help` words `--oauth` as "Force browser (loopback) login instead of device-code authentication", which hints that a plain
  `grok login` may now prefer the device code [I]. MuxCode always passes `--device-auth`.
- The bundled user guide gained `28-moving-from-rhai-workflows.md` and many edits. Those that touch MuxCode [D]: `grok usage` with no
  session id prints the plan's usage limit, on the "daemon route" (a TUI-side background service, not `agent stdio`); `--permission-mode
  plan` exists for the TUI and `-p` while `grok agent stdio` ignores `plan`; a `~/` prefix in a permission pattern now names the home; a
  worktree also applies the main checkout's `deny` and `ask` rules; headless `--add-dir`. The npm package ships no release notes and the
  docs.x.ai changelog URL tried answered 404, so nothing beyond the bundled guide and these runs is known about 1.0.63 to 1.0.76.

**Not run (needs a signed-in home; the owner's `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokLive.test.ts` and
`grokCapture.test.ts`):** model calls and turn streams, permission request shapes and `yoloMode`/`autoMode` on `session/new`, the
`session/set_config_option` value shape, session files on disk and fork/resume, `_x.ai/billing` and limits (§10.8), `auth.json`
rewrites, `grok login --device-auth` (it contacts the auth server), the leader, `authenticate`, image blocks in a real turn, and the
`_x.ai/*` notifications a turn emits. Treat those §10 facts as verified on 1.0.62 only until the live suite is re-run on 1.0.77.

---

## 12. GitHub Copilot CLI (documentation-sourced)

This section is not a MuxCode capture. No signed-in `copilot` was spawned, and no Copilot `config.json`, token or session store was opened. The launch line, the initialize body, the session/new body, the home variable and the permission-mode names are GitHub's published description of `copilot --acp`. Where that description does not settle a field, MuxCode's driver and `tests/fixtures/fake-copilot.mjs` fail with a named error instead of guessing. A later live capture should replace the rows it confirms and leave this warning in place until it does.

**What the docs say, and what the code does with it.**

- The process is `copilot --acp --stdio`. MuxCode adds `--model` and `--effort` when the owner has chosen them, and `--allow-all` only for a Bypass session whose Settings opt-in is on. Whether `--allow-all` is accepted together with `--acp` was not measured. A refusal comes back as the driver's start error.
- `initialize` is sent as `{ protocolVersion: 1, clientCapabilities: {} }`. A protocol version other than 1 fails the start.
- `session/new` is `{ cwd, mcpServers: [] }` and carries no `_meta`. The server's session id is stored. MuxCode does not send a client-chosen id on a new session.
- Resume is `session/resume`, then `session/load`, with that id. If both say the method does not exist, the session stops with "Copilot could not resume this session". It does not fall through to `session/new`.
- The advertised `promptCapabilities.image: false` is ignored. Image blocks are sent beside the original text, the same way Grok's ACP client was later measured to accept them (TF 10.5). That measurement was not repeated against `copilot`.
- Slash commands are ordinary prompt text. MuxCode refuses the ones that would change approvals or the sign-in before they are sent.
- Permission mode names in the docs are manual, assisted and allow-all. MuxCode maps Ask to a launch without `--allow-all` and Bypass to a launch with it. It does not send an assisted mode.
- The home is `~/.copilot`. `COPILOT_HOME` overrides it. MuxCode never reads `config.json`, `settings.json`, `session-state/` or `session-store.db`.
- Sign-in in MuxCode is `copilot login --device-code`. The dialog keeps a URL only when it is `https://github.com/login/device` (or a path under that). Success is exit code 0. The fake prints a device line and does not write `config.json`. The real CLI's stdout shape was not captured.

**Not settled, and failed closed in the driver.** The auth JSON-RPC code, the permission-request option ids, whether deny ends the turn (MuxCode's card does not claim that it does), where the CLI persists session ids, and the model-catalog shape. An empty catalog accepts any model id and any effort MuxCode knows, including `max`. A catalog that lists models or effort levels refuses a value it does not list.

## 13. OpenAI Codex CLI 0.166.0 (live capture)

Measured on 2026-11-04 against `codex-cli 0.166.0` (Homebrew, macOS arm64), signed in with a ChatGPT Pro account in a scratch `CODEX_HOME`, with a minimal child env (`HOME`, `USER`, `PATH`, `CODEX_HOME`, `TERM`). The scratch home was signed out and deleted afterwards. Unlike §12, these are observed frames, except where a line says "schema": those come from `codex app-server generate-ts` / `generate-json-schema`, which print the protocol of the installed binary and need no sign-in.

**13.1 Transport.** `codex app-server` (marked experimental in `--help`) speaks newline-delimited JSON-RPC on stdio by default. Server frames carry no `jsonrpc` key. The handshake is `initialize` `{ clientInfo: { name, title, version }, capabilities: { experimentalApi: false } }`, answered `{ userAgent, codexHome, platformFamily, platformOs }`, then the `initialized` notification. Server request ids start at 0, so a client must not treat a falsy id as absent. This is not ACP: methods, items and approvals are all different from §10 and §12.

**13.2 The home.** `CODEX_HOME` selects the home; `initialize` echoes it, realpath'd (`/tmp/…` came back as `/private/tmp/…`). Starting app-server, signed in or not, writes its own tree there: `state_5.sqlite`, `logs_2.sqlite`, `memories_1.sqlite`, `goals_1.sqlite`, `queue_1.sqlite` (each with `-shm`/`-wal`), `installation_id`, `skills/`, `tmp/`, `.tmp/`. Sign-in writes `auth.json`. A thread's history is `sessions/<yyyy>/<mm>/<dd>/rollout-<timestamp>-<thread id>.jsonl`, which `thread/start` returns as `thread.path` before the first turn. So any process MuxCode runs in a home writes into that home, as grok does (TF 10.2). The ChatGPT desktop app ships its own Codex and uses `~/.codex`, so the default home may have another live client on it.

**13.3 Sign-in.** `account/read` `{ refreshToken: false }` is the check. Signed out it answers `{ account: null, requiresOpenaiAuth: true }`; signed in `{ account: { type: 'chatgpt', email, planType, workspaceName }, … }`. It opens nothing for the client: `auth.json` is never read by MuxCode. `account/login/start` `{ type: 'chatgptDeviceCode' }` answers `{ loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode }`, and `account/login/completed` `{ loginId, success, error }` follows the owner's approval. **Device-code sign-in only works once the owner turns on "Enable device code sign-in for Codex, Excel, PowerPoint, and Word" in their ChatGPT security settings.** An unused code gave no frame at all in 15 minutes: no failure notification, so a client needs its own timeout. `{ type: 'chatgpt' }` is the browser flow: it answers `{ loginId, authUrl }` (on `auth.openai.com`, with a redirect to `127.0.0.1:1455` that the app-server child listens on, so the child has to stay up) and ended in `account/login/completed` with `success: true`. Left unused, it does report back: `success: false`, `error: 'Login timed out'`, in under 15 minutes. Whether it needs the device-code setting was not tested, since that setting was on. `account/login/cancel` and `account/logout` exist. `codex logout` removed `auth.json`.

**13.4 Calls that touch a credential (schema).** `getAuthStatus` with `includeToken: true` returns the token. `account/login/start` also takes `apiKey`, `chatgptAuthTokens` and Bedrock variants that carry secrets. The server can send the client `account/chatgptAuthTokens/refresh` and `attestation/generate`. A client that holds no tokens answers those with an error.

**13.5 A signed-out home fails late.** `thread/start` and `turn/start` both succeed with no sign-in. The turn then emits `error` frames with `willRetry: true` and `codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } }` ("Reconnecting... 2/5" to 5/5), and ends in `turn/completed` with `status: 'failed'` and a 401 message, about 5 s later. So sign-in has to be checked before a session starts (the Grok rule, TF 10.3).

**13.6 Threads and turns.** `thread/start` `{ cwd, approvalPolicy, sandbox, model? }` returns `{ thread: { id, sessionId, path, model, modelProvider, status, … } }`; the id is a UUIDv7 the server picks. `turn/start` `{ threadId, input: [{ type: 'text', text, text_elements: [] }], effort?, model? }` returns the turn in progress. A plain turn's frames, in order: `thread/status/changed`, `turn/started`, `item/started` and `item/completed` (`userMessage`), `item/started` (`agentMessage`), `item/agentMessage/delta`, `item/completed`, `thread/tokenUsage/updated`, `account/rateLimits/updated`, `turn/completed` `{ threadId, turn: { id, items, status, error, durationMs } }`. Turn status is `completed`, `interrupted`, `failed` or `inProgress`. `turn/interrupt` `{ threadId, turnId }` answers `{}` and the turn completes `interrupted` at once. Schema: thread items also include `reasoning`, `plan`, `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch`, `imageView`, `contextCompaction`, and unknown ones must be ignored.

**13.7 Resume and one writer.** `thread/resume` `{ threadId, cwd, approvalPolicy, sandbox }` in a new process restored the conversation: the model recalled the earlier turn. **A second process resuming a thread with a running turn is refused: `-32600 thread <id> already has an active writer`.** So Codex itself enforces one writer per thread across processes, and a second writer is visible, unlike grok (TF 10.11). `thread/fork`, `thread/read`, `thread/turns/list` and `thread/items/list` exist (schema).

**13.8 Model and effort.** `model/list` needs no sign-in and returns `{ data: [{ id, displayName, description, hidden, isDefault, defaultReasoningEffort, supportedReasoningEfforts: [{ reasoningEffort, description }], inputModalities }] }`. Efforts seen: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, per model. `model` and `effort` on `turn/start` take effect on that turn and carry on: the rollout's `turn_context` showed the new model on that turn and later ones. No frame confirms it and no restart is needed, unlike Copilot (§12).

**13.9 Permissions.** `approvalPolicy` is `untrusted`, `on-request`, `never` or a granular object; `sandbox` is `read-only`, `workspace-write` or `danger-full-access`. Under `untrusted` a command arrives as server request `item/commandExecution/requestApproval` `{ kind, threadId, turnId, itemId, startedAtMs, command, cwd, commandActions, proposedExecpolicyAmendment, availableDecisions }`, and an edit as `item/fileChange/requestApproval` `{ threadId, turnId, itemId, startedAtMs, reason, grantRoot }`; the answer is `{ decision }`. `accept` ran the command and wrote the file. `decline` left the item `status: 'declined'` and **the turn went on**: the model said so and finished. `decline` is honoured although `availableDecisions` listed only `accept`, `acceptWithExecpolicyAmendment` and `cancel` that time. `serverRequest/resolved` follows each answer. `acceptWithExecpolicyAmendment` and `applyNetworkPolicyAmendment` persist a rule; `acceptForSession` is session-scoped (schema). `item/permissions/requestApproval`, `item/tool/requestUserInput` and `mcpServer/elicitation/request` also exist (schema, not captured).

**13.10 Images.** `{ type: 'localImage', path }` beside the text block worked: the model named the colour of a 1×1 PNG. Every listed model has `image` in `inputModalities`. No base64 is needed.

**13.11 Usage limits.** `account/rateLimits/read` answers `{ ordinaryUsageAllowed, rateLimits, rateLimitsByLimitId, rateLimitResetCredits, accountId, rateLimitUpsell }`; each snapshot has `limitId`, `primary` and `secondary` windows `{ usedPercent, windowDurationMins, resetsAt }`, `credits`, `planType` and `rateLimitReachedType`. It refuses a signed-out home with `-32600`. `resetsAt` is epoch **seconds**. The Pro account showed one 7-day primary window (`windowDurationMins: 10080`) and `secondary: null`, so the window count varies by plan and must not be assumed. `account/rateLimits/updated` arrives after a turn and is sparse: merge it, a null does not clear a value. `rateLimitResetCredits` lists spendable resets, consumed by `account/rateLimitResetCredit/consume`, which spends the owner's credit. Schema: `codexErrorInfo` includes `usageLimitExceeded`, `rateLimitExceeded`, `unauthorized`, `contextWindowExceeded`, `serverOverloaded`, `modelNotFound`; `rateLimitReachedType` includes `rate_limit_reached` and the workspace variants. No limit was hit, so those frames are not captured.

**13.12 System prompt (schema).** `thread/start` and `thread/resume` take `baseInstructions` and `developerInstructions`. Either changes what the model is told.

**Checked through MuxCode's own code.** `tests/live/codexLive.test.ts` runs CodexDriver, CodexLoginRunner and probeCodexAccount against the real CLI: 7 of 7 passed on 2026-11-05, covering a signed-out home, both sign-ins, a turn, a reload of the log, a model change with no restart, a resume in a new process, a declined card, an image and the one-writer refusal.

**Not captured.** A limit actually reached; `item/permissions/requestApproval` and `item/tool/requestUserInput`; compaction; a session in the default home beside the ChatGPT app; an API-key account (no limits are expected on one, unconfirmed).
