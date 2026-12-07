# MuxCode — Build Notes

This file records the toolchain decisions made while setting up the project (2026-09-16). Read `docs/ARCHITECTURE.md` for the contracts.

Machine: Apple M4 Max, macOS 27, Node 26.5.0, npm 11.17.0, Xcode 27 beta CLT, Python 3.14.

---

## 1. Versions

| Package | Installed | Range in package.json | Notes |
|---|---|---|---|
| electron | 44.4.1 | ^44.4.1 | Node 24.21.0, Chrome 152, NODE_MODULE_VERSION 149, N-API 10 |
| electron-vite | 5.0.0 | ^5.0.0 | peers on `vite ^5 \|\| ^6 \|\| ^7` |
| vite | 7.3.6 | ^7.3.6 | **not 8**: electron-vite 5 does not accept vite 8 |
| @vitejs/plugin-react | 5.2.0 | ^5.2.0 | 6.x peers on `vite ^8` only |
| react / react-dom | 19.3.0 | **19.3.0 (exact)** | was `^19.3.0`; pinned because `@react-three/fiber` 9.8 peers on `>=19 <19.4` (§2, §11) |
| typescript | 6.0.3 | ~6.0.3 | see §2 |
| tailwindcss / @tailwindcss/vite | 4.3.3 | ^4.3.3 | `@tailwindcss/vite` accepts vite 5–8 |
| zustand | 5.0.15 | ^5.0.15 | |
| react-markdown / remark-gfm | 10.1.0 / 4.0.1 | | |
| shiki | 4.4.3 | ^4.4.3 | |
| diff | 9.0.0 | ^9.0.0 | ships its own types; **no `@types/diff`** (8.0.0 is a deprecated stub) |
| lucide-react | 1.46.0 | | |
| @radix-ui/react-dialog / -popover / -dropdown-menu / -tooltip | 1.1.23 / 1.1.23 / 2.1.24 / 1.2.16 | | |
| @radix-ui/react-select / -switch / -checkbox / -scroll-area / -collapsible / -radio-group / -toggle-group | 2.3.7 / 1.3.7 / 1.3.11 / 1.2.18 / 1.1.20 / 1.4.7 / 1.1.19 | | added by renderer-foundation (devDependencies, installed with `--ignore-scripts`) |
| cmdk | 1.1.1 | ^1.1.1 | added by renderer-foundation; **currently unused** (the palette is hand-built, `components/palette`), a candidate for removal |
| clsx | 2.1.1 | | |
| node-pty | 1.1.0 | ^1.1.0 | works with Electron 44 as-is (§3) |
| @xterm/xterm / @xterm/addon-fit | 6.0.0 / 0.11.0 | | |
| @xterm/headless / @xterm/addon-serialize | 6.0.0 / 0.14.0 | ^6.0.0 / ^0.14.0 | dependencies of main (session windows): the terminal mirror a window takes a terminal over from (ARCHITECTURE §1, §5.9) |
| @anthropic-ai/claude-agent-sdk | 0.3.322 | **0.3.322 (exact)** | types + pinned CLI (was 0.3.321 / CLI 2.1.321, 0.3.319 / CLI 2.1.319, 0.3.316 / CLI 2.1.316, 0.3.312 / CLI 2.1.312, 0.3.292 / CLI 2.1.292 and, before that, 0.3.284 / CLI 2.1.284, the first with Sonnet 5.5; before that 0.3.280 / CLI 2.1.280 and 0.3.273 / CLI 2.1.273). Never 2.1.288–2.1.290: they can lose a session's last messages on quit (fixed in 2.1.291; TF header) |
| @anthropic-ai/claude-agent-sdk-darwin-arm64 | 0.3.322 | (optionalDependency of the SDK) | the CLI binary, 2.1.322 |
| vitest | 5.0.1 | ^5.0.1 | peers on vite 6.4–8, fine with 7.3.6 |
| jsdom | 30.0.1 | ^30.0.1 | |
| @testing-library/react / @testing-library/dom | 16.3.3 / 10.4.2 | | `dom` added explicitly (required peer) |
| @playwright/test / playwright | 1.63.0 | ^1.63.0 | |
| electron-builder | 26.15.3 | ^26.15.3 | |
| @electron/fuses | 1.8.0 | ^1.8.0 | `build/fuses.cjs` flips and reads back the packaged Electron's fuses (§12); the same copy electron-builder depends on. Knows 8 of Electron 44's 9 fuses |
| @electron/rebuild | 4.2.0 | ^4.2.0 | electron-builder also bundles it and prints a "consider removing" note; kept because it was asked for |
| @types/node | 24.13.5 | ^24.13.5 | matches Electron 44's Node 24 (`electron` itself depends on `@types/node ^24.9`) |
| @types/react / @types/react-dom | 19.3.0 | ^19.3.0 | |
| three | 0.186.0 | ~0.186.0 | the Agents tab's Office view (§11); bundled into its lazy chunk only |
| @react-three/fiber | 9.8.0 | ^9.8.0 | React renderer for three (§11); peers `react` / `react-dom` `>=19 <19.4`, `three >=0.156` |
| @types/three | 0.186.0 | ~0.186.0 | kept on three's minor, like three itself |

`dependencies` holds only `node-pty` and `@anthropic-ai/claude-agent-sdk`: these are the packages electron-vite externalizes for main
and electron-builder packages. Everything else, including renderer libraries (bundled by Vite), is in `devDependencies`.

## 2. Peer-dependency and version decisions

- **No `--force` and no `--legacy-peer-deps`.** A plain `npm install` resolves cleanly. `npm ls` reports only the SDK's other-platform
  optional binaries as UNMET OPTIONAL, which is expected.
- **vite 7.3.6 + @vitejs/plugin-react 5.2.0.** The latest releases are vite 8.3 and plugin-react 6.1, but electron-vite 5.0.0 (the latest
  stable; 6.0 is in beta) peers on vite ≤7, and plugin-react 6 requires vite 8. There is one vite in the tree (`npm ls vite`: all deduped).
- **TypeScript 6.0.3 rather than 7.0.2.** TS 7 (the native port) is `latest` on npm. The brief preferred 5.x/6.x, and 6.0.3 typechecks the
  whole project cleanly. TS 6 defaults to be aware of (all set explicitly in our tsconfigs): `types` defaults to `[]`, so node/vite types are listed;
  `baseUrl` is deprecated, so `paths` are relative to the tsconfig; `strict` is on.
- **Agent SDK peers.** `@anthropic-ai/claude-agent-sdk@0.3.322` (the same peers as 0.3.280, 0.3.284, 0.3.292, 0.3.312, 0.3.316, 0.3.319 and 0.3.321; `engines.node` is `>=18.14.0` now) declares non-optional peers `zod ^4`, `@anthropic-ai/sdk >=0.93`
  and `@modelcontextprotocol/sdk ^1.29`. npm auto-installs them (zod 4.6.5, @anthropic-ai/sdk 0.126.0, @modelcontextprotocol/sdk 1.30.0).
  They are needed only so that `sdk.d.ts` resolves its type imports. Nothing imports them at runtime, and they are not packaged (verified).
- **npm 11 `allowScripts`.** npm 11.17 warns about install scripts that have not been reviewed, and says a future release will block them.
  `npm approve-scripts node-pty esbuild electron-winstaller` wrote pinned `allowScripts` entries into the root package.json (npm 11.19 ignores them in a workspace's), so node-pty's
  install script (`prebuild.js || node-gyp rebuild`) keeps running after an npm upgrade.
- **Electron 44 downloads its binary lazily.** The `electron` package no longer has a postinstall step. The first `electron` CLI run or
  `require('electron')` from Node downloads it (or run `node node_modules/electron/install.js`). It was downloaded once during setup.
- **`postinstall`: `electron-builder install-app-deps`**, which runs @electron/rebuild for node-pty against Electron 44.4.1/arm64.
- **React is pinned to exactly 19.3.0 for three.js.** `@react-three/fiber` 9.8 declares `react` and `react-dom` `>=19 <19.4` as peers.
  With `^19.3.0` the first React 19.4 on npm would make a plain `npm install` fail on the peer range (or tempt a `--legacy-peer-deps`,
  which this repo does not use), so react and react-dom stay at 19.3.0 until R3F widens its range; `npm ls` resolves both to 19.3.0.
  three and `@types/three` use `~0.186.0` (three's minors carry breaking changes). **No drei:** `@react-three/drei`'s `<Text>` needs
  `eval`, which the CSP forbids, and its defaults load from CDNs; the few helpers the Office needs are written in the scene. No CSP
  change was needed for any of it (§11).

## 3. Native module: node-pty

**Outcome: node-pty 1.1.0 (stable) works under Electron 44. The beta and the homebridge fork were not needed.**

- node-pty 1.x is N-API (`node-addon-api`), so its ABI is stable across Node and Electron. The package ships `prebuilds/darwin-arm64`, and
  `electron-builder install-app-deps` also produces `node_modules/node-pty/build/Release/{pty.node,spawn-helper}`. node-pty loads
  `build/Release` before `prebuilds/`.
- Caveat: `prebuilds/darwin-arm64/spawn-helper` is mode 0644 in the tarball. It is only a problem if `build/Release` is missing, because
  a non-executable helper makes `posix_spawn` fail. `build/Release/spawn-helper` is 0755.
- `scripts/check-native.cjs` requires node-pty, spawns `/bin/echo muxcode-pty-ok` in a pty and checks the output and exit code.
  ```text
  $ ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/check-native.cjs      (npm run check:native)
  [check-native] node-pty loaded under electron 44.4.1 (node 24.21.0, modules 149)
  [check-native] pty output: "muxcode-pty-ok" exitCode=0 signal=0
  [check-native] OK
  ```
  It also passes under plain Node 26.5.
- **Packaged check.** `electron-builder --mac dir --arm64` was run once to validate `electron-builder.yml`, and the output was then deleted. The same script, run with the
  packaged Electron (`ELECTRON_RUN_AS_NODE=1 MuxCode.app/Contents/MacOS/MuxCode`) against
  `Resources/app.asar/node_modules/node-pty`, loads `pty.node` and `spawn-helper` from `app.asar.unpacked` and prints `OK`.
  node-pty rewrites `app.asar` to `app.asar.unpacked` for the helper path itself. That check cannot be repeated on a build from
  2026-09-27 on: its RunAsNode fuse is off, and its launch guard refuses `ELECTRON_RUN_AS_NODE` (exit 64, §12). Check a packaged
  terminal by opening a terminal tab in the packaged app instead; `check:native` keeps covering the ABI on the dev Electron.
- electron-vite leaves node-pty external: it is in `dependencies` and also listed in `build.externalizeDeps.include`. Import it lazily in
  `TerminalManager`, so unit tests that never open a terminal never load the native addon.

## 4. Pinned CLI binary: resolution

**Dev (unpackaged).** The platform package has no `exports` map, so the subpath resolves directly:
```js
require.resolve('@anthropic-ai/claude-agent-sdk-darwin-arm64/claude')
// -> <repo>/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude   (mode 0755, 309 MiB, Mach-O arm64)
```
Running it with a scratch HOME and CLAUDE_CONFIG_DIR (it creates no files for `--version`) prints `2.1.322 (Claude Code)` (sha256
`a9d237949db816a0b7afd88a9a8e1df36b3a597a30f5a41d1c0539eb180a3450`, 323,702,464 bytes — both match the SDK's `manifest.json`;
`codesign --verify --strict` passes; TF header).

**Packaged.** `electron-builder.yml` puts `node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**` under `asarUnpack`. Verified in a `--dir` build:
```text
require.resolve (from app.asar/out/main/index.js)
  -> …/MuxCode.app/Contents/Resources/app.asar/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude
replace /app\.asar([\/])/ with 'app.asar.unpacked$1'
  -> …/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude
<unpacked> --version -> 2.1.322 (Claude Code) with the current pin   (not re-run for 2.1.319, 2.1.321 or 2.1.322; the .app grows with the binary)
#   earlier:  2.1.292 (Claude Code)   (2.1.273 when that build was made)
```
Electron's `child_process` patch also happened to run the `app.asar` path. **Still always pass the `app.asar.unpacked` path**, because node-pty
spawns natively and gets no asar redirection, and the path is shown to users in the "copy terminal command" string.

Recommended logic for `claude/binary.ts` (`resolveClaudeBinary`):
```ts
function bundledClaudePath(): string {
  const p = require.resolve('@anthropic-ai/claude-agent-sdk-darwin-arm64/claude');
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}
// order: process.env.MUXCODE_CLAUDE_BIN (source 'env') > settings.claudeBinary ('custom' -> customBinaryPath, 'system' -> ~/.local/bin/claude
// or PATH lookup, 'bundled' -> bundledClaudePath()). Version: execFile(bin, ['--version']) with buildChildEnv(), parse /^(\d+\.\d+\.\d+)/.
```
`MUXCODE_CLAUDE_BIN=tests/fixtures/fake-claude.mjs` is a `#!/usr/bin/env node` script. Spawn it directly, since it is executable, and make sure
`node` is on the child PATH, which `sanitizePath` handles.

Only the binary is packaged. The asar excludes the SDK's JS bundles and `.d.ts` files (keeping its package.json and LICENSE), which leaves app.asar at about 1 MB.
The .app is about 500 MB, of which 203 MB was the 2.1.273 CLI binary (2.1.284's is 216 MiB, 2.1.292's 224 MiB, 2.1.312's 263 MiB, 2.1.316's 296 MiB, 2.1.319's 307 MiB, 2.1.321's and 2.1.322's 309 MiB).

## 5. SDK type names (for `import type` from `@anthropic-ai/claude-agent-sdk`)

Read from `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (0.3.273; still accurate on 0.3.280, 0.3.284, 0.3.292, 0.3.312, 0.3.314, 0.3.316, 0.3.319, 0.3.321 and 0.3.322, whose additions TF 5.15, TF 5.18 and TF 5.19 list). Useful exports:

- **Messages (stdout frames):** `SDKMessage` (union), `SDKAssistantMessage`, `SDKUserMessage`, `SDKUserMessageReplay`, `SDKResultMessage`,
  `SDKResultSuccess`, `SDKResultError`, `SDKSystemMessage` (init), `SDKPartialAssistantMessage` (stream_event), `SDKCompactBoundaryMessage`,
  `SDKStatusMessage`, `SDKAPIRetryMessage`, `SDKRateLimitEvent`, `SDKRateLimitInfo`, `SDKPermissionDeniedMessage`, `SDKPermissionDenial`,
  `SDKToolProgressMessage`, `SDKToolUseSummaryMessage`, `SDKTaskStartedMessage`, `SDKTaskProgressMessage`, `SDKTaskUpdatedMessage`,
  `SDKTaskNotificationMessage`, `SDKSessionStateChangedMessage`, `SDKNotificationMessage`, `SDKHookStartedMessage`, `SDKHookProgressMessage`,
  `SDKHookResponseMessage`, `SDKAuthStatusMessage`, `SDKLocalCommandOutputMessage`, `SDKInformationalMessage`, `SDKConversationResetMessage`,
  `SDKControlRequestProgressMessage`, `SDKAssistantMessageError`
- **Control protocol:** `SDKControlRequest` (envelope `{type:'control_request', request_id, request}`), `SDKControlResponse`,
  `SDKControlInitializeResponse`, `SDKControlGetUsageResponse`, `SDKControlGetContextUsageResponse`, `SDKControlInterruptResponse`,
  `SDKControlListPermissionRulesResponse`, `SDKControlReadFileResponse`. The inner request unions (`SDKControlRequestInner`,
  `SDKControlPermissionRequest` = can_use_tool, `SDKControlGetUsageRequest`, `ControlResponse`, `ControlErrorResponse`) are declared
  but **not exported**. `src/shared/protocol.ts` defines local equivalents.
- **Permissions:** `PermissionUpdate`, `PermissionUpdateDestination`, `PermissionRuleValue`, `PermissionBehavior`, `PermissionMode`,
  `PermissionResult`, `CanUseTool`
- **Account / models / usage:** `AccountInfo`, `ModelInfo`, `ModelUsage`, `NonNullableUsage`, `SDKSessionInfo`, `SDKContextUsage`, `FastModeState`,
  `TerminalReason`, `ExitReason`, `ApiKeySource`
- **Runtime constants** (in `sdk.mjs`; do **not** import at runtime): `USAGE_LIMIT_ERROR_PREFIXES`, `USAGE_WARNING_PREFIXES`,
  `USAGE_TRANSITION_PREFIXES`, `ORG_POLICY_LIMIT_PREFIXES`. `shared/usage/classify.ts` holds a copy of the limit prefixes (TF 4.2).

`src/shared/protocol.ts` re-exports these types: `AccountInfo, ModelInfo, PermissionUpdate, SDKAssistantMessage, SDKCompactBoundaryMessage,
SDKControlGetUsageResponse, SDKControlInitializeResponse, SDKControlRequest, SDKControlResponse, SDKMessage, SDKPartialAssistantMessage,
SDKPermissionDeniedMessage, SDKRateLimitEvent, SDKRateLimitInfo, SDKResultMessage, SDKSystemMessage, SDKUserMessage`.
They resolve to real types in both tsconfig projects: `skipLibCheck` is on, and the auto-installed peers satisfy the SDK's own imports.

## 6. Contract deviations and additions (all written back into ARCHITECTURE.md)

1. **`src/shared/ipc.ts`** (additive): `EVENT_CHANNEL`, `IPC_CHANNELS` (`as const satisfies readonly IpcChannel[]`, with a compile-time
   check that fails if a MuxApi method has no channel), `IpcChannel`, `MuxApiGroup`, `MuxHandlers`, `splitChannel()`. §4.
2. **`src/shared/protocol.ts`**: a local lenient `GetUsageResponse` instead of aliasing `SDKControlGetUsageResponse`. The live body has
   `limits[]`, `seven_day_overage_included` and codename keys, and nullable fields, which the SDK type lacks. It also defines minimal wire frame types:
   `WireFrame`, `UserInputFrame`, `ControlRequestFrame`, `ControlResponseFrame`, `ControlSuccessResponse`, `ControlErrorResponse`,
   `ControlCancelRequestFrame`, `KeepAliveFrame`, `HostControlRequest`, `InitializeResponse`, `CanUseToolRequest`, `CanUseToolResponse`,
   `RateLimitInfoWire`, `RateLimitEventFrame`.
3. **`store/jsonStore.ts`**: its API was unspecified. It is now §5.1b (`readJsonFile`, `writeJsonAtomic`, `JsonStore<T>`) and fully implemented.
4. **`AccountService`**: the class API is now explicit in §5.6 and covers `setup.scan`, `setup.importCandidates` and all `accounts.*` methods.
   `app.*` and `setup.completeOnboarding` are served in main from a settings `JsonStore` plus Electron APIs.
5. **`ConversationStore`**: the class API is now explicit in §5.8 (projects, conversations, segments, `currentAccountId`).
6. **`SessionManager`**: the `setModel` / `setPermissionMode` / `respondPermission` signatures are spelled out, with
   `PermissionDecision = Parameters<MuxApi['conversations']['respondPermission']>[2]`.
7. **`TerminalManager`**: it emits `'event'` (MuxEvent), the same event name SessionManager uses. The doc previously said only "emits MuxEvent".
8. **`ipc/register.ts`**: new §5.10 (`registerIpc`, `createEventSender`, `IpcMainLike`, `EventTarget`). Implemented, since it is generic glue.
9. **`RC_FILES`** holds paths **relative to home** (`.zshrc`, …), because home is injectable (`MUXCODE_HOME`).
10. `USAGE_LIMIT_ERROR_PREFIXES` is filled with the 12 TF 4.2 strings. (`ACCOUNT_PALETTE` originally had the 5 TF 7.4 colours; see item 23.)
11. `TranscriptState` has only `items` and `index` so far. The implementer adds internal fields.
12. `paths.ts` treats empty env values as unset. `index.ts` calls `app.setPath('userData', MUXCODE_USER_DATA)` before taking the single-instance lock.
13. Stubs that return a Promise **reject** with `not implemented: <name>` rather than throw synchronously. The signatures are unchanged.

**contracts-v2 (same day): ARCHITECTURE §9 folded into §2–§5.** Everything below is written into ARCHITECTURE.md; §9 is now a changelog.

14. **Shared:** `models.ts` gained every §9.1 type; `chat.ts` gained `user.handoffSummary` and `account_switch.handoffMode`; `protocol.ts` gained
    `SystemInitFrame` and the `rename_session` / `mcp_status` control subtypes; new `accounts.ts` (**implemented**: `accountMonogram`,
    `accountAvailability`, `ALIAS_RE`, `ACCOUNT_COLORS`, `NEAR_LIMIT_PCT`), `transcript/tasks.ts` and `transcript/mission.ts` (stubs).
15. `accountAvailability` takes an optional 4th `now` (default `Date.now()`) so it is testable; precedence is disconnected > limited > current >
    overridden > near_limit > available (a limited *current* account shows as limited). The `AccountAvailability` type and the named
    `AccountAvailabilityInfo` live in `models.ts` and are re-exported by `accounts.ts`.
16. **IPC beyond the §9.2 draft:** `accounts.previewShellAlias(accountId, aliasName?)` (live preview while typing), `git.watch/unwatch(cwd)`
    (ref-counted; says which cwds emit `git.changed`), `git.removeWorktree(id, { force? })`, event `projects.changed` (ConversationStore already
    emitted `'projects'`), `AppInfo.git` (greeting + user monogram without a scan), and the preload-local `pathForFile(file)`
    (`webUtils.getPathForFile`, for the drop zone). `MuxLocalKey = 'onEvent' | 'pathForFile'`; `MuxApiGroup`/`MuxHandlers` exclude both.
    Named option types: `CreateConversationOptions`, `ContinueOnOptions`, `TerminalOpenOptions`, `ShellAliasPreview`, `ProjectPatch`.
17. `continueOn` now **requires** `mode`. `Conversation.initialAccountId` stores `create`'s `accountId` until the first segment exists (it had
    nowhere to live); `currentAccountId` falls back to it. `conversations.create` is served by `SessionManager.create` (worktrees), not ConversationStore.
18. `ConversationStore`: `listAllConversations()`, `ConversationPatch` adds `initialAccountId`/`worktree`, `NewConversationInput` adds both,
    default title "New session", `ProjectPatch` is the shared one (adds `lastOpenedAt`).
19. `SessionSummary` adds `accountId` and `branch`; `SessionActivity` is a named type; `LiveSessionState.mcpServers` carries live init status.
20. `SessionManager` takes a named `SessionManagerOptions` (adds `git`, `activity`, `settings`, `newId`, injectable `mcpServers`, `regenerate`)
    and gains `create`, `handoffPreview`, `regenerateHandoffSummary`, `tasks`, `summaries`, `removeWorktree`. History loading switched from
    "latest segment's transcript" to per-segment stitching (fork duplicates dropped), as §9.3 specified.
21. `handoff.ts`: `buildHandoffPackage(..., now)` takes `now` for determinism; added `SUMMARY_MODE_MIN_TOKENS`, `renderHandoffSummary`,
    `transcriptExcerpt`, `parseSectionsJson`, `RegenerateOptions`; `args.oneShotArgs({ model })` builds the regenerate argv (flags checked
    against the SDK bundle: `--tools ''`, `--max-turns`, `--no-session-persistence`).
22. `missionStatus`: phase `limited` maps to `awaiting` (§9.3 was silent); signature `(live, { lastTurnOk, hasUncommittedChanges })` plus
    `missionActivity(items, live)`.
23. `naming.ACCOUNT_PALETTE` is now `[...ACCOUNT_COLORS]` (DESIGN §2), replacing the TF 7.4 palette.
24. New `src/main/settings.ts` (**implemented**): `defaultSettings(home, exists)` and `migrateSettings(raw, defaults)`; `RecentRepos.defaultReposRoots`
    is implemented too.
25. `TerminalManager` takes a named `TerminalManagerOptions` with an injectable `spawn?: PtySpawn` (tests never load node-pty) and gains
    `dispose()`; `open(id, opts?: TerminalOpenOptions)` replaces the `size` parameter.
26. `ScanDeps` and `AccountServiceOptions` gain `gitInfo?` / `discoverRepos?`; `AccountServiceOptions` also gains `updateSettings` (required),
    `activity?`, `listMcpServers?`, `shellAliases?`. `AccountService` gains `setDefault`, `previewShellAlias`, `installShellAlias`, `mcpServers`.
27. `GitStatus` semantics pinned down: one entry per path, repo-root-relative paths, untracked lines count as additions; `FileEntry` paths are cwd-relative.
28. The renderer mock now uses the DESIGN placeholder data (accounts claude / claude-work / claude-client / claude-ops, workspaces Harbor /
    Tempo / Lumen Studio / Nimbus API, 10 sessions covering all four Mission Control statuses, claude-work limited) and implements every new
    method without calling unimplemented shared stubs. The E2E smoke test expects 4 account rows and the new preload keys.

**contracts-v2 review (same day): adversarial pass.** All written into ARCHITECTURE.md (§9 changelog lists them).

29. `ipc.ts` gains a compile-time duplicate check (`DuplicateChannels`): listing a channel twice now fails the typecheck, naming it.
30. `accountAvailability` fixes: model-scoped limits (scope `model` blocks; `seven_day_opus` / `seven_day_sonnet` /
    `seven_day_overage_included` / `model:*` windows at 100 %) give `near_limit` "Opus limited · resets …" instead of making the whole
    account `limited` (TF 4.5); the reset label adds the weekday whenever the reset is not on today's local date (the old "≥20 h" rule
    printed "resets 3:45 PM" at 8 PM for tomorrow afternoon). `accountMonogram` composes NFC and keeps one code point per letter (`ß`→S).
31. `missionStatus`: awaiting > running > review; `review` requires phase `idle` (restores the §9.3 draft; a closed session viewed after a
    restart must not jump to "Ready to review"). `missionActivity`: a pending permission wins (title ?? displayName ?? toolName).
32. `migrateSettings` requires absolute paths for `newAccountDirPrefix`, `worktreesRoot`, `reposRoots[]`, `customBinaryPath` (a `~` prefix would
    otherwise reach account creation and break the exact config-dir rule); `app.updateSettings` runs patches through it.
33. Contract hardening in the doc (no code yet): IPC cwd guard for `git.*`/`files.*`; `GIT_DIR`-style env removal and `--` for renderer
    arguments in GitService; shell terminal env without `CLAUDE_CODE_ENTRYPOINT`; exact MCP global-config path for the default profile;
    exact shell-alias escaping (zsh/bash recipe verified against real shells, fish unverified).
34. The mock's `continueOn` now rejects like SessionManager (disconnected target, project policy, org crossing without
    `acknowledgeCrossOrg`), follows the mission precedence, and `RecentRepo.name` is the dir basename.
35. New tests: `tests/unit/preload.test.ts` (electron mocked: every channel reaches `ipcRenderer.invoke`, `onEvent` unsubscribe,
    `pathForFile` fallback), a runtime half of `contracts.test.ts` (every §2b–§5.16 module loads in node and exports the documented names and
    constants), and adversarial cases in `accounts.test.ts` (checked in four time zones), `settings.test.ts` and `mockMux.test.ts`.

## 7. Configuration summary

- `tsconfig.json`: solution file referencing `tsconfig.node.json` (main, preload, shared, tests, configs) and `tsconfig.web.json`
  (renderer, shared, `tests/unit/renderer`). Both use `strict`, `moduleResolution: bundler`, `noEmit`, and `composite` for editor project references.
  Paths: `@shared/*` in both, and `@renderer/*` in web.
- `electron.vite.config.ts`: main, preload and renderer builds. The `@shared` alias applies to all three, the renderer also gets `@renderer`, node-pty is externalized, and the renderer
  plugins come from `vite.renderer.config.ts` (react, tailwind, and a **dev-only CSP relax**, `relaxCspForDevServer`: plugin-react's inline
  react-refresh preamble needs `script-src 'unsafe-inline'` and the HMR client needs `ws://localhost:* http://localhost:*` in `connect-src`
  while serving; production `out/renderer/index.html` keeps the strict CSP, checked by `tests/unit/csp.test.ts` and the E2E smoke).
- CSP (`src/renderer/index.html`): `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'` (shiki's oniguruma WASM); `style-src 'self'
  'unsafe-inline'` (shiki spans, xterm.js, Radix positioning); `img-src 'self' data: blob:`; `font-src 'self' data:`; `connect-src 'self'` (no
  localhost in production: an injected script could otherwise reach local services such as the CLI's sign-in callback, TF 1.8); `worker-src
  'self' blob:`; `object-src 'none'`. Main denies renderer permission requests and checks except `clipboard-sanitized-write`.
- Output: `package.json` has no `"type": "module"`, so main and preload build to CommonJS (`out/main/index.js`, `out/preload/index.js`). The
  preload runs **sandboxed**: it bundles `@shared/ipc` and requires only `electron`. Computer control adds a second preload input,
  `out/preload/overlay.js` (`window.muxOverlay` for the overlay windows, ARCHITECTURE §5.21), and a second renderer input,
  `out/renderer/overlay.html`; each preload must stay ONE self-contained file (a sandboxed preload cannot load a chunk), which holds as
  long as neither imports a runtime value the other does — `@shared/ipc` only imports types from `@shared/computer`.
- `vitest.config.ts`: node environment by default (renderer component tests opt in with `// @vitest-environment jsdom`). Includes
  `tests/unit/**/*.test.{ts,tsx}` and `tests/integration/**/*.test.ts`, or only `tests/live/**/*.test.ts` when `MUXCODE_LIVE=1`
  (with `passWithNoTests`). The setup file `tests/setup/scrubEnv.ts` deletes inherited `CLAUDE*` / `ANTHROPIC_*` / `AI_AGENT`.
- `playwright.config.ts`: `tests/e2e`, 1 worker, `outputDir: test-results/playwright`. Playwright wipes its outputDir, so named
  screenshots such as `test-results/smoke.png` sit beside it.
- `electron-builder.yml`: appId `app.muxcode`, mac arm64 dmg, `identity: null`, `notarize: false`, `hardenedRuntime: false`, `asarUnpack`
  for node-pty and the CLI binary package. It excludes `out/renderer-web`, source maps, the SDK's JS and `.d.ts` bundles, and node-pty sources and tests.
  `extraFiles` copies `muxcode-peercheck` into `Contents/Helpers`; the computer helper APP is not copied by electron-builder: `sign.cjs`
  signs it and packages it as a payload in `Contents/Resources/computer-helper/`, which setup installs in `~/Applications` (§12). No
  `electronFuses` key: `sign.cjs` flips the fuses itself, before it signs (electron-builder 26 would flip them after the `afterPack`
  hook, over a signed app; §12).

## 8. How to run

```sh
npm install                 # postinstall rebuilds node-pty for Electron
npm run check:native        # node-pty under Electron's ABI
npm run typecheck           # tsc node + web
npm test                    # vitest unit (+ integration)
npm run build               # electron-vite build -> out/
npm run test:e2e            # builds (pretest:e2e), then Playwright _electron on the real backend (temp HOME + fake CLI): smoke + the journeys in tests/e2e/journeys (21 at the time of writing); screenshots test-results/smoke*.png, test-results/e2e/<journey>/*-{dark,light}.png
npm run dev                 # Electron + Vite dev server (HMR)
npm run dev:web             # renderer only, plain browser, mock backend (http://localhost:5174)
VITE_CACHE_DIR=node_modules/.vite-<you> npx vite --config vite.renderer.config.ts --port <port> --strictPort   # parallel dev servers (own optimizer cache each)
node tests/ui/shoot.mjs --url 'http://localhost:<port>/#/…' --out test-results/ui/<area>/x.png [--theme light] [--actions '<json>']   # screenshots (click/type/press/hover/wait/scroll/mousedown/mousemove/mouseup)
npm run check:terminal      # fake claude TUI through real node-pty under Electron's ABI (new session, resume, fork into a second profile)
npm run build:web           # renderer only -> out/renderer-web (not packaged)
npm run dist                # builds (predist), then an arm64 dmg in dist/, signed ad hoc or with a local identity by build/sign.cjs and not notarized
npm run dist:release        # the same with MUXCODE_RELEASE=1 and electron-builder.release.cjs: Developer ID, hardened runtime, notarized, no CLI binary (docs/RELEASING.md)
npm run test:live                  # opt-in real-account check (tests/live/realSetup.test.ts): scan, probes, 3 haiku turns (new session,
                                   # full-history fork, summary handoff) in a scratch git repo, then deletes the scratch slug dirs.
                                   # MUXCODE_LIVE_CWD=<empty scratch dir>, MUXCODE_LIVE_LOG_DIR=<dir outside the repo> (diagnostics hold real data)
                                   # MUXCODE_LIVE_SONNET=1 adds two Sonnet 5.5 turns (a session, then a full-history fork onto the other
                                   # profile) for TF 3.4's org-locked thinking; without it that case is skipped. Each turn's level and
                                   # ultracode go to diagnostics.json (a settings file's ultracode runs it at xhigh with orchestration)
                                   # tests/live/grokLive.test.ts (the live Grok suite, TF 10.13) and grokCapture.test.ts (the Grok
                                   # Phase 0 capture, TF 10.12) are skipped unless MUXCODE_LIVE_GROK=1 too: run each alone. They use
                                   # the default ~/.grok (GROK_HOME unset) and the cheapest listed model, in scratch cwds, and delete
                                   # only the sessions they created
```

Results on 2026-09-16: typecheck ✔, `npm test` 3 files / 19 tests ✔, build ✔, `vite build --config vite.renderer.config.ts` ✔,
`test:e2e` 3 tests ✔, `check:native` ✔. `electron-builder --mac dir --arm64` ✔ (validation only; output deleted). `npm run dev` and
`dev:web` render with no console errors (checked over CDP and headless Chromium).

Verifier re-run (same day): typecheck ✔, `npm test` 5 files / 31 tests ✔ (adds `tests/unit/contracts.test.ts`, a type-level transcription of
every ARCHITECTURE §3/§5 signature plus a check that `USAGE_LIMIT_ERROR_PREFIXES` equals the SDK's constant, and `tests/unit/ipcRegister.test.ts`),
build ✔, `test:e2e` 3 tests ✔ (the preload test now compares the exposed methods with `IPC_CHANNELS` exactly), `check:native` ✔,
pinned binary `--version` → `2.1.273 (Claude Code)` with a scratch HOME (no files created), `node tests/fixtures/fake-claude.smoke.mjs` 17/17 ✔.

contracts-v2 re-run (same day): typecheck ✔, `npm test` 7 files / 51 tests ✔ (adds `tests/unit/shared/accounts.test.ts`,
`tests/unit/settings.test.ts`, the v2 sections of `contracts.test.ts` and the rewritten `tests/unit/renderer/mockMux.test.ts`), build ✔,
`test:e2e` 3 tests ✔ (preload exposes all 67 channels plus `onEvent` and `pathForFile`), `check:privacy` clean.

contracts-v2 review re-run (same day): typecheck ✔ (node + web), the module tests `contracts`, `shared/accounts`, `settings`,
`renderer/mockMux`, `ipcRegister`, `preload`, `smoke` 7 files / 52 tests ✔, `check:privacy` clean. Build and E2E were not re-run in the
review (the concurrency rules reserve them for the gate). Build-relevant changes: a type-level check plus one `true` constant in `ipc.ts`
(bundled by the preload), `shared/accounts.ts`, `main/settings.ts` and the renderer mock.

## 9. Known issues / notes for implementers

- **Services are wired** (ARCHITECTURE §5.10): `src/main/services.ts` builds the graph, `src/main/ipc/handlers.ts` serves every `MuxApi`
  method, `src/main/index.ts` registers them. The window opens immediately; IPC calls made while the services start (login-shell capture
  ≤ 5 s, `claude --version`) wait for them.
- **Environment switches** (all optional): `MUXCODE_HOME` (temp HOME; also skips the login-shell capture, `baseEnv` = `process.env`;
  in an unpackaged build the window is shown without activating MuxCode and is never focused, so an E2E run never takes the owner's
  keyboard: ARCHITECTURE §5.10),
  `MUXCODE_USER_DATA` (temp userData + single-instance scope), `MUXCODE_CLAUDE_BIN` (fake CLI), `MUXCODE_KEYCHAIN_FILE=<json>` (unpackaged
  builds only: `{ "items": [{ "service", "account" }] }` instead of the login keychain), `MUXCODE_PREVIEW_MOCK=<scenario>` (unpackaged only:
  UI on the mock, no services).
- **Real-data check (integration, 2026-09-16):** the built app with a scratch `MUXCODE_USER_DATA` and the real HOME captured the login shell,
  resolved the bundled 2.1.273 binary and Homebrew/CLT git, scanned two real profiles (auth status only where a global config exists),
  imported them, probed usage (Session / Weekly / Fable weekly windows) and models (the 2.1.273 lineup below), opened the palette from the
  View menu, re-created the window on `activate` after it was closed, and quit cleanly. No console errors. Screenshots stayed outside the repo.
- **CLI 2.1.273 `initialize` models** (what the fake CLI and the mock returned then): `default` "Default (recommended)" — "Opus 5 with 1M
  context · Best for everyday, complex tasks"; `opus[1m]` "Opus (1M context)" — "Opus 5 with 1M context"; `claude-fable-5-1[1m]` "Fable" —
  "Fable 5.1 · Most capable for your hardest and longest-running tasks"; `sonnet` "Sonnet" — "Sonnet 5 · Efficient for routine tasks";
  `haiku` "Haiku" — "Haiku 4.5 · Fastest for quick answers".
  On 2.1.280 the same five `value`s carried Opus 5.5 (`default` and `opus[1m]` resolved to `claude-opus-5-5[1m]`, described as "Opus 5.5
  with 1M context · Best for everyday, complex tasks"; TF 5.6).
- **CLI 2.1.284 `initialize` models** (the pin from 2026-09-29 to 2026-10-07; each row with the id it runs, `resolvedModel`): `default` "Default
  (recommended)" and `opus` "Opus" (2.1.283 renamed `opus[1m]` "Opus (1M context)" to it) — both "Opus 5.5 · Best for everyday, complex
  tasks", `claude-opus-5-5`; Fable as `claude-fable-5-1`; `sonnet` "Sonnet" — "Sonnet 5.5 · Efficient for routine tasks",
  `claude-sonnet-5-5` (1M window, default effort medium); `haiku`. Signed out the CLI appends " · $x/$y per Mtok" to each description.
  A subscriber's lineup (`tests/live/realSetup.test.ts` run on its own under `MUXCODE_LIVE=1`, 2026-09-30: a Max account and a Team seat
  alike; TF header, TF 5.6) is those five rows, then seven whose value is the id they run — `claude-sonnet-5`, `claude-opus-5`,
  `claude-fable-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6` — and no `[1m]` row. The fake CLI and
  the renderer mock return the five rows, except that Fable keeps 2.1.280's `claude-fable-5-1[1m]` value because many tests pin it (the
  mock's Team account lists no Fable at all); neither carries the seven older rows, and the e2e harness's Team seat (`TEAM_MODELS`) lists
  all 12 (ARCHITECTURE §7). `sonnet-5-5` is no alias. A conversation stored as `opus[1m]` is named and checked as the `opus` row (display
  only; `--model` still gets the stored string, which 2.1.284 resolves to the same 1M model).
- **CLI 2.1.312 `initialize` models** (the pin from 2026-10-28 to 2026-10-31; signed out, TF 5.6): the same five rows, except that `haiku` now resolves to `claude-haiku-5-5` (Haiku 5.5, all five effort levels; Haiku 4.5 only by naming `claude-haiku-4-5-20251001`), the descriptions end in a price, and every row has `supportsThinkingOff:false`. The note below is 2.1.292's (the pin 2026-10-07 to 2026-10-28):
- **CLI 2.1.292 `initialize` models** (signed out, TF 5.6): the same five rows and `resolvedModel`s, except that
  Fable's `value` is the alias `fable` (resolvedModel `claude-fable-5-1`). A subscriber's list on 2.1.292 is not recorded yet (`npm run
  test:live`). The fake CLI and the mock keep their rows.
- The electron-vite renderer build is **not minified** (677 kB). That is electron-vite's default and harmless for a local app;
  set `renderer.build.minify` if it matters. The standalone `build:web` output is minified (245 kB).
- **E2E runs on the real backend.** `tests/e2e/smoke.spec.ts` builds a temp HOME with `tests/fixtures/home.mjs` (a default profile + a
  `claude-work` shell-alias profile), copies the fake CLI into the temp dir (screenshots never show the checkout path), and launches the
  built app with `MUXCODE_HOME`, `MUXCODE_USER_DATA`, `MUXCODE_CLAUDE_BIN`, `MUXCODE_KEYCHAIN_FILE` and a temp `GIT_CONFIG_GLOBAL`. It checks
  the window, menu and preload, `app.getInfo`, onboarding with the two detected accounts, and that importing them writes `accounts.json`
  with every CLI run free of leaked `CLAUDE*`/`ANTHROPIC_*` keys, Finish setup, the menu, and the quit flush. Playwright's CommonJS loader
  reaches the ESM fixture only through `await import('../fixtures/home.mjs')`.
- **Menu accelerators in E2E:** Electron offers a key event to the native menu only when the renderer left it unhandled *and* it carries a
  native NSEvent. Keys injected over CDP (`page.keyboard.press`) carry none, so an E2E run cannot press ⌘K into the menu: the smoke test
  checks that the renderer ignores the combo and clicks the menu item programmatically instead.
- **E2E journeys** (`tests/e2e/journeys/01…08-*.spec.ts` are the eight described here; later ones are listed by file name in that directory. Harness `tests/e2e/support/harness.ts`): onboarding + sign-in, project + session
  (worktree, streaming, rename), permission, limit + full-history switch, summary/clean handoff, git/files/tasks, terminal dock, navigation.
  Each spec builds its own world: temp HOME with the default profile (alex@example.com, Max) and `~/.claude-work` (work@example.com, Team,
  Acme Ltd, alias line and a neutral zsh `PROMPT` in `~/.zshrc`), `.fake-usage.json` per profile, a `harbor` repo under `~/Projects` (3 commits,
  3 uncommitted changes), a file keychain, a gitconfig for Alex and `USER=alex`. It launches `out/` and stubs, in the main process,
  `dialog.showOpenDialog` (`setPickDirectory`), `shell.openExternal` / `showItemInFolder`, `clipboard.writeText` and `Notification.show` (each
  notification kept for `clickNotification`, never shown), so a run never opens a browser, Finder or a notification and never touches the
  real clipboard. The Dock's menu, badge and bounce are stubbed before main runs (`support/dock-stub.cjs`, preloaded with Electron's `-r`;
  `launch` refuses to go on if it did not take). With session windows MuxCode has more than one window: `mainPage` and `sessionWindow`
  find the live one (never `firstWindow()`), and `menuIn` runs a menu action in a session window. Journeys 2–8 import the accounts over IPC
  (`setup.*`). Menu-owned ⌘ shortcuts are clicked in the native menu (`clickMenu`); ⌘[ and Esc are real key presses. Screenshots go to
  `test-results/e2e/<journey>/<name>-{dark,light}.png` through the `?theme=` hash override. One journey against the current `out/`:
  `npx playwright test tests/e2e/journeys/04-limit-switch.spec.ts` (build first); `E2E_KEEP=1` keeps the temp world. The fake CLI's `todo`
  scenario feeds the Tasks journey. That was 44 tests (8 journeys + smoke) and about a minute; the suite has grown to 23 journeys since.
  No journey takes the owner's focus: the app under test shows its window without activating (ARCHITECTURE §5.10), Playwright emulates
  the page's focus, and journey 22 asserts with `lsappinfo front` that the app under test is never the frontmost app. A journey's
  `app.close()` waits for the app and every Chromium helper holding its stdout to exit. When all cores are busy that used to take over a
  minute: Electron's own shutdown starved. The exit watchdog now ends it about 5 s after the windows close (ARCHITECTURE §5.10), and
  journey 23 covers it.
- **Renderer screenshots:** `npx playwright install chromium` timed out twice during renderer-foundation. `tests/ui/shoot.mjs` uses
  `SHOOT_CHROMIUM_PATH` first, then Playwright's bundled Chromium, then the newest cached `~/Library/Caches/ms-playwright/chromium-*`
  (revision 1237 on this machine). Screenshots go under `test-results/` (gitignored).
- **README images (2026-12-07):** six of the desktop shots in `docs/images` were re-shot from the mock (`npm run dev:web`,
  `?mock=default`) when the agent browser went, all at 2000×1250 with the installed Chrome headless (`--use-angle=metal --enable-gpu
  --ignore-gpu-blocklist`, since Office needs WebGL 2) in Playwright's own temporary profile, and the clock pinned to 16:37 local with
  `clock.install`. `tests/ui/shoot.mjs` has no scale option; a context's `deviceScaleFactor` gives it. The session views
  (`#/s/conv-carer-home`): a 1440×900 viewport at scale 1.3889, the background time-limit notice above the composer dismissed, then
  shot as is (`desktop-session-limit-dark/light`), with ⌘K (`desktop-command-palette`) or with ⌘⇧A (`desktop-account-switcher`). The Agents views
  (`#/s/conv-carer-home/agents`): 1600×1000 at scale 1.25, Hide right panel and the limit banner dismissed; the Graph is taken once two
  agents show Writing (`desktop-agents`), Office about 2.5 s after it opens, while four agents still queue in beams
  (`desktop-agents-office`). How the other four (home, accounts, Mission Control, the handoff) were taken is not recorded.
- `vite.renderer.config.ts` takes `VITE_CACHE_DIR` (default `node_modules/.vite-web`) so several dev servers can run at once.
- Playwright's own Chromium (revision 1243) is not downloaded. `_electron` tests don't need it. For browser-only renderer screenshots, run
  `npx playwright install chromium`, or pass `executablePath` pointing at an already-cached Chromium.
- `node-pty/prebuilds/darwin-arm64/spawn-helper` lacks the exec bit (see §3). If `build/Release` is ever missing, `chmod +x` it or re-run `npm install`.
- A fresh clone downloads the Electron binary the first time `electron` runs (§2).
- **Hardening of the gate's MEDIUM issues (2026-09-16):** retracted CLI output leaves the transcript (`session.items` `removedIds`; frame
  names from the SDK types, `supersedes` and `model_refusal_fallback.retracted_message_uuids`, not yet seen live); structured tool results
  over ~64 KB are trimmed (`structuredTruncated`) and conversations open newest 300 items first ("Load earlier messages"); the dock starts
  its login shell only after 400 ms on screen and shells of sessions nobody shows or uses for 15 min are closed (a quiet dev server in such
  a shell goes too); the CLI, `auth login` and ptys are killed by process group on SIGKILL escalation; "Ready to review" needs an edit in the
  session's last turn; removing a worktree lists changed and ignored files and needs `force`. Main still parses a whole transcript when it
  loads a session, but `open` re-reads only when a segment or its transcript changed (size, mtime), and only the capped items stay in memory.
- Bump `@anthropic-ai/claude-agent-sdk` only together with a re-run of TF 8.4's re-verification suite. The binary version is part of the contract (2.1.322; TF 8.4 records what each pass from 2.1.273 → 2.1.280 to 2.1.321 → 2.1.322 ran and what it did not; the last one ran offline only, a made-up login standing in for the subscriber path, and the one before it, 2.1.319 → 2.1.321, ran on real accounts too, `npm run test:live`). Never pin a CLI from 2.1.288 to 2.1.290 (the quit message-loss regression 2.1.291 fixed; TF header). Bump with `npm install -w apps/desktop --save-exact @anthropic-ai/claude-agent-sdk@<version>` from the root, then check the binary's sha256 and size against the SDK's `manifest.json`, `codesign --verify --strict` and `--version` under a scratch HOME and CLAUDE_CONFIG_DIR. A fresh `npm install` of a new SDK pin runs the root postinstall (node-pty rebuilt for Electron) and leaves `node_modules/electron/dist` as it was.

## 10. Module status (gate, 2026-09-16)

Every module was implemented and then adversarially reviewed by a separate agent; the gate applied the cross-module REQUESTS, made all
checks green and audited the hard rules. Test counts are the module's own files at the end of its review (plus gate additions).

| Module | Files | Status | Tests |
|---|---|---|---|
| contracts-v2 | `src/shared/{models,chat,ipc,protocol,accounts}.ts`, `main/settings.ts`, preload, ARCHITECTURE §2–§5 | implemented + reviewed; gate: `conversations.remove`, `regenerateHandoffSummary` opts, shared `crossesOrgBoundary`, billing model blocks `near_limit` | contracts 17, shared/accounts 17, settings 4, preload 4 |
| claude-core | `main/env/*`, `main/claude/*` | implemented + reviewed (7 bugs fixed) | 162 in 14 files |
| usage-pure | `shared/usage/{classify,rank,format}.ts` | implemented + reviewed (9 bugs fixed) | 330 in 4 files |
| reducer | `shared/transcript/{reducer,tasks,mission,window}.ts` | implemented + reviewed (10 bugs fixed); hardening: retracted output evicted, structured results capped, history pages, `lastTurnMadeEdits` | 88 in 6 files (+14 in 2) |
| sessions-data | `main/sessions/{jsonl,TranscriptIndex,ConversationStore,configDiff,liveLock}.ts`, `main/activity/ActivityLog.ts` | implemented + reviewed (8 bugs fixed); gate: `removeConversation`, activity tests no longer leak temp dirs | 101 in 12 files (+1) |
| git-files | `main/git/GitService.ts`, `main/files/FileService.ts`, `main/repos/RecentRepos.ts` | implemented + reviewed (9 bugs fixed); gate: commit refuses conflicted files | 102 in 6 files |
| accounts | `main/accounts/*` | implemented + reviewed (11 bugs fixed) | 271 in 13 files |
| usage-monitor | `main/usage/UsageMonitor.ts` | implemented + reviewed (7 bugs fixed) | 75 in 3 files |
| session-manager | `main/sessions/{SessionManager,handoff,history,notifier}.ts` | implemented + reviewed (14 bugs fixed); gate: `remove`, `importDiscovered` re-scan, regenerate cross-org acknowledgement | 62 module tests (+1) |
| terminal | `main/terminal/*`, `scripts/check-terminal.cjs`, `tests/fixtures/fake-claude-interactive.mjs` | implemented + reviewed (12 bugs fixed); gate: contract pinned, flaky fs.watch test hardened | 43 |
| renderer-foundation | `renderer/src/{lib,state,components/ui,components/layout,mock}` | implemented + reviewed (12 bugs fixed); gate: R3 back stack + `BackButton`, Dialog pass-throughs, ⌘J reveal, commit focus request, mock fidelity | 129 + gate backStack 5 |
| renderer-layout-rev | TitleBar R1, `ResizablePanes`, `shellLayout` | implemented + reviewed (3 bugs fixed); gate: reduced-motion transitions off, `minWidth` 1002 | 47 |
| renderer-onboarding | `components/onboarding`, `state/setupStore.ts`, `mock/setupMock.ts` | implemented + reviewed (14 bugs fixed); gate: background clicks ignored while signing in | 88 |
| renderer-home | sidebar, home, accounts, settings | implemented + reviewed (15 bugs fixed); gate: real "Remove from MuxCode", Back button on Accounts/Settings | 133 |
| renderer-session | `components/session`, `state/sessionStore.ts`, `mock/sessionMock.ts` | implemented + reviewed (12 bugs fixed) | 101 |
| renderer-panels | `components/{panels,terminal}`, `state/{gitStore,terminalStore}.ts` | implemented + reviewed (8 bugs fixed); gate: Git tab commit box focus | 62 (+1) |
| renderer-switching | switcher, handoff, palette, mission | implemented + reviewed (8 bugs fixed); gate: Regenerate needs the org acknowledgement, Back button on Mission Control | 67 |
| integration | `src/main/{index,services,menu,windowState}.ts`, `main/ipc/handlers.ts`, `main/git/gitBinary.ts`, renderer `lib/{menuActions,models}.ts`, model pickers, usage details | implemented: every MuxApi method wired (typecheck-proven), per-window release, menu, lifecycle, real-data check | handlers 12, menu 6, gitBinary 5, windowState 3, keychainFile 1, ipcRegister +1, menuActions 7, models 4, newSession +2, contracts pins; E2E 6 on the real backend |

Gate results (same day): `npm run typecheck` ✔ (node + web), `npm test` 125 files / 1931 tests ✔, `node tests/fixtures/fake-claude.smoke.mjs`
17/17 ✔, `npm run check:native` ✔, `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/check-terminal.cjs` ✔ (also
`npm run check:terminal`), `npm run build` ✔, `npm run test:e2e` 3 ✔, `npm run check:privacy` clean.

Integration results (same day): `npm run typecheck` ✔ (node + web), `npm test` 132 files / 1972 tests ✔, `node tests/fixtures/fake-claude.smoke.mjs`
17/17 ✔, `npm run build` ✔, `npm run test:e2e` 6 ✔ (real backend, no mock), `npm run check:native` ✔, `npm run check:terminal` ✔,
`npm run check:privacy` clean.

## 11. Agents views: three.js and the Office assets (2026-09-24)

The Agents tab's Office view ("Night shift", ARCHITECTURE §6, DESIGN §6.1) is the one part of the renderer that uses WebGL. The rest of
the tab (the Graph, the List) is DOM and SVG and added no dependency.

- **Dependencies** (§1, §2): `three` 0.186.0, `@react-three/fiber` 9.8.0 and `@types/three` 0.186.0, all devDependencies (Vite bundles
  them); React pinned to 19.3.0 for R3F's peer range; no drei. One `npm install` from the root, no `--force` or `--legacy-peer-deps`;
  `npm run typecheck` confirms R3F's JSX augmentation compiles under TS 6.
- **Kept out of the entry bundle.** The Office is a lazy chunk (`office/OfficeSlot.tsx` → `React.lazy(() => import('./OfficeView'))`),
  and only `import type` crosses into it. `tests/unit/rendererChunks.test.ts` builds the renderer into a temp dir (about 17 s on an
  idle machine; 84 s in the docs check, with other suites running beside it) and fails when the entry script or a `modulepreload`
  contains `WebGLRenderer` or an inlined GLB, when `OfficeView-*.js` is not its own unpreloaded chunk, when three is not reached through
  that chunk, or when a GLB or PNG was inlined rather than emitted as a file. The OfficeView chunk is 1.29 MB (three, R3F and the
  scene; 1,288,354 bytes in the docs check's build).
- **Asset pipeline.** `designs/agents-view/night-shift-realtime/` rebuilds the `night-shift` still as real-time assets with headless
  Blender (Cycles, Metal when present): `node designs/agents-view/night-shift-realtime/build.mjs [stages]` runs city → room → desk → agent,
  one `Blender --background --factory-startup --python <stage>.py` each, then writes `manifest.json`. A full build takes five to eight
  minutes on an M-series GPU and fails past 3 MB of assets; `NSRT_FAST=1` is an eighth of the samples and marks the manifest
  (`fastStages`) so the asset test fails until those stages are rebuilt; `NSRT_ASSETS` / `NSRT_WORK` redirect the output. Intermediates
  (`.blend` snapshots, which store absolute paths, the raw EXR, `build-info.json`) go to the gitignored
  `designs/exports/agents-view/night-shift-realtime/`. The output, about 2.2 MB in
  `apps/desktop/src/renderer/src/components/session/agents/office/assets/`, is three GLBs (room, desk, agent), five PNGs (room and desk
  lightmaps, the desk glow, the floor shadows, the city plate) and `manifest.json`, the binding contract. The folder's README has the
  details.
- **Why the files look the way they do.** The renderer CSP has `connect-src 'self'`: three's GLTFLoader loads an image embedded in a GLB
  by `fetch()`ing a `blob:` URL, which that blocks — the texture is dropped with only a `console.error`. So no GLB carries a texture;
  every image is its own PNG, loaded by `TextureLoader` (an `<img>`, allowed by `img-src 'self'`) and bound by material name as the
  manifest says. Each GLB and PNG is imported with Vite's `?url&no-inline`, so it is emitted as a file and never inlined as a `data:`
  URL into a chunk (which `connect-src` would block too). No Draco, KTX2 or meshopt (each needs a bundled decoder). glTF UVs bind with
  `flipY = false`, lightmaps on TEXCOORD_1. No custom properties are exported, and `check:privacy` reads every GLB's JSON chunk; the PNGs
  carry no text chunks. `tests/unit/renderer/session/office/officeAssets.test.ts` pins all of it.
- **Dev server only: about 1.4 MB kept per Office visit.** React Refresh's runtime (`window.__registerBeforePerformReactRefresh` →
  `helpersByRoot`) keeps each closed Office's R3F root reachable while `npm run dev` / `dev:web` serve. A production build (`vite
  preview` under the strict CSP) retained no Office scene after 25 open/close cycles in heap snapshots; the WebGL contexts were
  collected. Do not chase the dev number. (The production cleanliness depends on `releaseGpuCopies`, ARCHITECTURE §6.)
- **A console warning that is not ours:** R3F 9.8 creates a `THREE.Clock`, so every Office mount logs "THREE.Clock: This module has been
  deprecated". It goes with an R3F update; nothing in the app uses `Clock`.
- **Screenshots:** `node apps/desktop/tools/agents-shots.mjs [baseUrl]` (default `http://localhost:5174/`; start `npm run dev:web`
  first) drives the installed Chrome with playwright-core, a throwaway user-data-dir and the mock only (`#/s/conv-carer-home/agents?mock=
  default`), and writes the Graph at main-column widths 520, 832, 990 and 1352 (logging the density each got), the monitor panel, the
  Sub-agents scope in Graph and Office, the Office overview and close-up, a close-up on an Edit, and the List, in both themes, to
  `designs/exports/agents-view/app/` (gitignored). `THEMES=dark,light`, `CROWD=1` (also `&agents=crowd`),
  `ONLY=graph,panel,office,edit,subagents,list`, `CHROME=<path>`, `DSF=<scale>`. Office needs WebGL 2 on the GPU, so Chrome is launched with `--use-angle=metal --enable-gpu
  --ignore-gpu-blocklist`; without them headless Chrome falls back to software GL, the probe refuses it, and Office stays disabled.
  Measured during the build with the same flags, by throwaway scripts outside the repo (Apple M4 Max, ANGLE/Metal): Office ready in 0.8–4.5 s, 30 fps animating, 2.7–3.0 fps under emulated reduced
  motion, 0 fps for a finished room; 20 Office ↔ Graph round trips left one canvas and no "too many WebGL contexts" warning. Not yet
  checked: the Electron app with macOS Reduce Motion switched on.

## 12. The computer helper: a Swift build inside an Electron app (2026-09-26)

MuxCode Computer Helper and `muxcode-peercheck` (ARCHITECTURE §5.21, TF 5.17) are the repo's only Swift. They live in a SwiftPM package,
`apps/desktop/native/computer-helper/` (swift-tools 6.0, macOS 15, Swift 6 language mode, no dependencies), and are built by
`apps/desktop/scripts/build-computer-helper.mjs`.

- **Toolchain.** `xcrun swift …`, so whichever Xcode `xcode-select -p` names builds it: on the machine this was written on, Xcode 27.0
  beta at `/Applications/Xcode-beta.app`, Swift 6.4, SDK 27.0. The Command Line Tools alone are not enough for `swift test` (XCTest).
  `xcrun swift build -c release --arch arm64` with a scratch dir per variant under `native/computer-helper/.build/` (gitignored,
  like `dist/`), so a dev flag never lands in a release object file.
- **Commands** (root pass-throughs exist for all four):
  - `npm run build:helper`: the release helper into `native/computer-helper/dist/` — `MuxCode Computer Helper.app` (Info.plist from
    `Resources/Info.plist.template` with MuxCode's `package.json` version, MuxCode's `build/icon.icns`, and
    `Resources/computer-policy.json` from `scripts/gen-computer-policy.ts`) and `muxcode-peercheck`. **Unsigned**: `predist` runs it
    after `electron-vite build`; electron-builder copies peercheck into `MuxCode.app/Contents/Helpers` (`extraFiles`), and
    `build/sign.cjs` signs peercheck there and the helper app in a staging copy, then packages the helper as the payload below.
  - `npm run helper:dev`: the dev helper into `dist/dev/` — `app.muxcode.computer.dev`, "MuxCode Computer Helper (Dev)", built with
    `-DMUX_DEV`, pinned to this checkout's dev Electron by cdhash (`MuxDevPeerCDHash` in its sealed Info.plist), and signed by the
    script itself, inside-out, with the identity `build/identity.cjs` picks. **Rebuild it after every Electron update** (the cdhash
    changes; the helper then refuses the new binary and main says so). It is a separate TCC identity: its grants never touch the
    release helper's. It screens its peer's launch like the release helper, but keeps a peer that fails the screen without its grant
    methods (`screenshot`, `requestPermission`, `keyWatch`) and window titles, so `helper:probe` (run as node) still works (CC-SEC-2).
    Signed with a Developer ID, its designated requirement is identifier + team, so a Screen Recording grant it gets survives every
    rebuild: **take it away when the manual checks are done** (the checklist's last step).
  - `npm run helper:dev -- --capture-test`: the same, plus `captureDisplayForTest` for the checklist's B3.3 — one full-display capture
    per launch, for an hour after the build (`MuxCaptureTestUntil`, sealed by `build/helper-dev-keys.cjs`). Build it again without the
    flag when the check is done. The root script passes arguments through (`npm run helper:dev -w apps/desktop --`); `--capture-test`
    without `--dev` is refused before anything is built.
  - `npm run test:helper`: `swift test` (73 tests since the dev helper screened its peers too). Not part of `npm test`: CI stays Node-only and
    never needs Swift or TCC.
    The policy test runs `node --import ./tools/ts-aliases.mjs scripts/gen-computer-policy.ts` to compare the Swift reading of the
    sealed never list with the TypeScript one (skipped when `node` is not on PATH); another reads `src/main/computer/wire.ts` to keep
    VIEW_FEATURES and the error codes identical on both sides.
  - `npm run helper:probe [-- --negative]` (the root script passes `-- --negative` through): the dev helper end to end with main's own
    `HelperClient`, run as the dev Electron
    (`ELECTRON_RUN_AS_NODE=1 electron --import ./tools/ts-aliases.mjs tools/computer-probe.ts`; `ts-aliases.mjs` now also loads a JSON
    import without `with { type: 'json' }`, the way Vite does, so the probe can use main's `buildChildEnv`).
- **`MUXCODE_SKIP_HELPER=1`** makes `build:helper` a no-op; electron-builder then warns that the `extraFiles` sources do not exist, and
  `sign.cjs` logs that the build has no computer control. `apps/desktop/scripts/` and `tools/` are ESM (`package.json` `type: module`).
- **Where the helper goes, and why (2026-09-27).** Not in `Contents/Helpers`: a helper app nested in MuxCode.app raised its Screen
  Recording prompt as "MuxCode" (TF 5.17 N1) — TCC names the outer app of a nested one — while a standalone app in `~/Applications` was
  named after itself (N2). So the packaged app carries the signed helper as a **payload**,
  `Contents/Resources/computer-helper/MuxCode Computer Helper.app.zip` plus `manifest.json` (`{identifier, version, cdhash, bytes}`):
  LaunchServices never registers a zip and nothing runs it in place; the zip keeps the helper's own signature byte for byte (TF 5.17 N4);
  MuxCode's seal covers both files. Setup installs it at `~/Applications/MuxCode Computer Helper.app` (ARCHITECTURE §5.21, "Installing
  it"), and main launches only that copy, verified again before every launch. The dev helper was never nested: it runs from
  `dist/dev`.
- **The signing order and why** (`build/sign.cjs`, TF 5.17 P7):
  0. The **Electron fuses** (`build/fuses.cjs`, next bullet), in the packed copy of Electron, **before the first signature**, read back;
     and app.asar's header checked against Info.plist's `ElectronAsarIntegrity`.
  1. `codesign --force --deep` over MuxCode.app — **first, and the only `--deep`**: it re-signs everything nested, and a `--deep` pass
     after step 2 would strip peercheck's hardened runtime again. (It cannot reach the helper at all any more: the helper is a zip.)
  2. `Contents/Helpers/muxcode-peercheck`: `--options runtime --identifier app.muxcode.computer.peercheck`.
  3. The helper, **signed before it is packaged**: a staging copy (`ditto`) of `dist/MuxCode Computer Helper.app` in a temp folder,
     `--options runtime --entitlements build/computer-helper.entitlements` (an empty dict: no get-task-allow, no library-validation or
     dyld exceptions, no JIT, no Apple Events, no sandbox), then **asserted** there: identifier, runtime flag, the app's team (compared in
     memory, never printed), empty entitlements (`assertHelperSignature`), a designated requirement naming the identifier and the team's
     leaf OU (`assertStableRequirement`: what keeps a Screen Recording grant across rebuilds and updates), and its version = MuxCode's.
  4. Packaged: `ditto -c -k --norsrc --noextattr --noqtn --keepParent` into `Contents/Resources/computer-helper/`, and `manifest.json`
     beside it (`payloadManifest`: the cdhash `codesign -dvvv` reports, the unpacked size).
  5. MuxCode.app again **without** `--deep`, to seal the payload. When MuxCode itself gains the hardened runtime or entitlements, they go
     on this line only.
  6. `codesign --verify --deep --strict`; the fuses read back again from the signed app; peercheck's identifier and runtime asserted
     (verify alone passes a nested tool re-signed without the runtime); **no app in `Contents/Helpers`** (an older layout is removed
     before step 1); and the payload unpacked again into a temp folder, verified, and checked against its manifest
     (`assertPayloadRoundTrip`). The temp folders go.
  With an ad-hoc identity steps 2–5 still run and the build warns: without a team neither side can verify the other, and main can tell no
  helper from another, so computer control cannot work in such a build. An ad-hoc designated requirement is the cdhash alone
  (`designated => cdhash H"…"`, one per architecture), which `assertStableRequirement` accepts for an ad-hoc build only — until the
  2026-09-27 review it demanded the identifier there too, and every build on a Mac without a certificate failed in afterPack. Checked
  then: `MUXCODE_SIGN_IDENTITY=- electron-builder --mac dir --arm64` into a temp folder (nothing launched, nothing registered with
  LaunchServices) builds; the app holds no bundle but Electron's own helpers, `Contents/Helpers` only peercheck, the payload the zip and
  its manifest (every entry under `MuxCode Computer Helper.app/`), `codesign --verify --deep --strict` passes, and the payload unpacks to
  the manifest's cdhash, 0755. `MUXCODE_SKIP_HELPER=1` (or no built helper) packages neither half: a peercheck electron-builder copied is
  removed before anything is sealed.
- **The Electron fuses (2026-09-27; ARCHITECTURE §5.21 "The Electron fuses", TF 5.17 F1–F7).** Stock Electron 44.4.1 ships
  `101100011` — RunAsNode, NODE_OPTIONS and `--inspect` on — so any program could run its own code as MuxCode. `build/fuses.cjs`
  (`closeFuses`, called by `sign.cjs` as step 0) sets RunAsNode, EnableNodeOptionsEnvironmentVariable and
  EnableNodeCliInspectArguments **off** and EnableEmbeddedAsarIntegrityValidation, OnlyLoadAppFromAsar and EnableCookieEncryption **on**,
  leaves LoadBrowserProcessSpecificV8Snapshot (off) and GrantFileProtocolExtraPrivileges (on: the renderer is `file://`) as shipped but
  checks them, and does not touch the 9th fuse @electron/fuses 1.8 does not know. It reads the wire back with `getCurrentFuseWire` and
  throws on any fuse not as shipped (`fuseProblems`, every wrong fuse by name), and does so again after `codesign --verify`
  (`checkFuses`). `assertAsarIntegrity` hashes each `Resources/*.asar` header (SHA-256 of the pickled JSON, exactly as electron-builder's
  `computeData`) against Info.plist: with the integrity fuse on, a mismatch or a missing entry stops MuxCode at launch, so it fails the
  build instead. **Why not electron-builder's `electronFuses`:** in 26.15.3 `pack()` runs the `afterPack` hook (sign.cjs, which signs),
  then `framework.afterPack`, the sanity check, and only then `doAddElectronFuses` ("the fuses MUST be flipped right before signing" —
  its own signing, which `identity: null` skips): the flip would land on a signed framework and break the signature. The dev and E2E
  Electron (`node_modules/electron`) is never flipped. Checked on 2026-09-27: `MUXCODE_SIGN_IDENTITY=- electron-builder --mac dir
  --arm64 --publish never` into a temp folder (nothing launched, nothing registered with LaunchServices) logged `electron fuses
  RunAsNode disabled, EnableCookieEncryption enabled, …, fuse 8 enabled`; `npx @electron/fuses read` on the result: `010011011`;
  `codesign --verify --deep --strict` valid; Info.plist's `ElectronAsarIntegrity` = the header's SHA-256; all 583 packed and 24
  unpacked entries in app.asar's header carry integrity, and the unpacked files (node-pty, the CLI binary) still hash to it after
  signing (codesign seals them as resources and rewrites none); main's `readOwnFuses` on the packaged binary: `closed` (two scans in
  62 ms); the dev Electron still `101100011`. What the closed fuses do, and a changed archive refused at launch, were measured on a
  throwaway copy of the dev Electron (TF 5.17 F4, F5), never on MuxCode. `EnableCookieEncryption` shares safeStorage's keychain item
  ("MuxCode Safe Storage"): a certificate build is asked nothing new; an ad-hoc build, already asked again for every folder and that
  item after each rebuild, may now be asked for it at launch rather than only when remote control reads its keys [I].
- **What no fuse covers, and SIGUSR1 (review, 2026-09-27; ARCHITECTURE §5.21 "What no fuse covers: the launch guard", TF 5.17
  F7–F10).** A packaged main refuses to start when launched with `--remote-debugging-*`, `--js-flags`, `--renderer-cmd-prefix`,
  `--utility-cmd-prefix`, `--gpu-launcher`, `--browser-subprocess-path`, any `--inspect*` / `--debug*`, `-e` / `--eval`, or with
  `DYLD_*`, `ELECTRON_RUN_AS_NODE` or `NODE_OPTIONS` in its environment: one line on stderr (`MuxCode won't start: it was launched with
  …`), exit **64**, before any window or service (`src/main/launchGuard.ts`, run by `launchGate.ts`, which must stay `index.ts`'s first
  import; `app.exit`, because `app.quit()` before `ready` lets Chromium start the DevTools server anyway, F8). A Finder or Dock launch
  carries none of them (launchd's environment here has none of the variables). From a shell: `open -a MuxCode` hands MuxCode `open`'s
  own environment (TF 5.17 A3), so an exported `ELECTRON_RUN_AS_NODE` ends it silently (a LaunchServices launch's stderr goes nowhere)
  — run `/Applications/MuxCode.app/Contents/MacOS/MuxCode` to see the line; `open` drops `DYLD_*` itself (SIP); an exported
  `NODE_OPTIONS` is removed by Electron before main runs (F10), so MuxCode starts, and only computer control's helper refuses it.
  A packaged main also ignores **SIGUSR1** (logged once): with NodeCliInspect off its default action would end MuxCode at once, exit
  158, with no quit sequence (F4, F9). Dev and E2E are unchanged (Playwright launches with `--inspect=0 --remote-debugging-port=0`).
  `sign.cjs` now also checks app.asar against Info.plist after the last signature (step 6), and a packaged main reads its own fuses at
  launch, from the framework it started from (`ownFusesReader`). Measured on a throwaway, renamed copy of the dev Electron (so
  `app.isPackaged` is true) running the real gate, never on MuxCode; the packaged app itself is still unlaunched with the closed fuses
  (the checklist's B9). Still open: `asarUnpack` puts all of `node_modules/node-pty/**` (its JS too, not only `pty.node` and
  `spawn-helper`) beside the archive in `app.asar.unpacked`; whether Electron checks an unpacked file against the header's integrity
  when main requires it was not measured. The bundle's seal covers those files [I]; narrowing `asarUnpack` to the native parts needs a
  packaged terminal run to confirm.
- **What `npm run dist` reports** (2026-09-26, Developer ID, no notarisation, with the helper still nested): helper and peercheck
  `flags=0x10000(runtime)`, empty entitlements, `codesign --verify --deep --strict` valid (also for the copy in the DMG), and `spctl -a
  -vv` "rejected, source=Unnotarized Developer ID" for the app, the helper and peercheck — the expected answer for a Developer ID build
  that is not notarised; a locally built app carries no quarantine, so Gatekeeper does not assess it at launch, and the helper MuxCode
  unzips into ~/Applications carries none either (`--noqtn`).
- **The payload layout through a Developer ID `dist`** (2026-09-27, final verification; nothing launched, nothing installed in
  /Applications or ~/Applications): `sign.cjs` ran every step, round trip included; `codesign --verify --deep --strict` valid;
  `Contents/Helpers` holds only peercheck (`flags=0x10000(runtime)`); the only bundles in MuxCode.app are Electron's four helpers, and
  no `Info.plist` in it names `app.muxcode.computer`. The payload, unpacked into the per-user temp folder: valid, `Mach-O thin (arm64)`
  (so the cdhash on disk is the one that runs, TF 5.17 B-e), runtime, DR identifier + `anchor apple generic` + the team's leaf OU, an
  empty entitlements dict, version = MuxCode's, cdhash = the manifest's, the team = MuxCode's. Main's own `HelperInstaller` over
  `codesignInstallerDeps`, pointed at a throwaway home in the per-user temp folder: `missing` → install → `current` → `verifyForLaunch`
  gives the manifest's cdhash, and the unsigned SwiftPM build put at the destination is `foreign` to `check`, `install` and
  `verifyForLaunch` (Remove, which runs tccutil, was not called). `lsregister -dump`: the payload zip is not registered, and neither is
  any unpacked temp copy. What IS registered as `app.muxcode.computer`: the unsigned build output
  `native/computer-helper/dist/MuxCode Computer Helper.app` (registered again at each `build:helper`, presumably by Spotlight indexing
  the checkout [I]), an installed older MuxCode's nested helper, and a stale record for the nested path of an older `dist` that no
  longer exists. Main never goes through LaunchServices by id: it launches the installed copy by path, verified right before, and
  pins the listener to its cdhash.
- **Phase B (view only) links** ScreenCaptureKit, CoreGraphics, ImageIO, UniformTypeIdentifiers and CryptoKit (Package.swift). Each
  dangerous capability lives in ONE file, and `Tests/HelperCoreTests/SourceRulesTests.swift` fails the build's tests otherwise: capture in
  `Capture.swift`, the keyboard tap in `Keys.swift`, the Screen Recording request and System Settings in `Permissions.swift`; posting
  events, activating apps, opening windows and the Accessibility / Input Monitoring prompts appear nowhere in `Sources/`. Nothing a test
  or the probe runs can raise a permission prompt: the probe calls no-grant methods only (never `screenshot`, `requestPermission` or
  `keyWatch {escape: true}`), and granting Screen Recording to the helper is the owner's manual step
  (`designs/exports/computer-control-manual-checklist.md`). A dev helper built before this checkout's `wire.ts` gained a method still
  connects, and Settings shows it; no computer tool runs on it ("older than MuxCode") until `npm run helper:dev` again.
- **Phase C (the helper's side of click)** adds no framework and no entitlement. Posting now exists, in ONE file: `Input.swift` posts,
  `HelperCore/InputEvents.swift` alone constructs the events (and never posts), `Activity.swift` holds the second event tap (listen-only,
  mouse only, made only with Accessibility), `AX.swift` the only Accessibility reads, and `Permissions.swift` the Accessibility request
  (the owner's click; nothing else asks) — the source scan fails the tests otherwise, and checks that the preflights, the targets and the
  owner's press come before Input.swift's one posting function. The Swift tests construct events and read them back; nothing in them
  posts. `npm run helper:probe -- --negative` sends click, drag, scroll, elementAt and focused only while the dev helper does NOT hold
  Accessibility (a preflight), at a point on no display, and expects `no_accessibility` for each; with the grant it sends none of them.
  Rebuild the dev helper (`npm run helper:dev`) after pulling: an older one lists no `CLICK_FEATURES`.
- **E2E** uses the fake helper, never the Swift one: the harness copies `tests/fixtures/fake-computer-helper.mjs` into the world and
  sets `MUXCODE_COMPUTER_HELPER=fake:<path>`, `MUXCODE_COMPUTER_SOCKET` (a short `os.tmpdir()` path: `sun_path` is 104 bytes),
  `FAKE_HELPER_WORLD`, `FAKE_HELPER_LOG` and `MUXCODE_COMPUTER_OVERLAY=hidden` (the overlay windows paint but never cover the screen);
  `scrubbedEnv()` strips `FAKE_HELPER_*`. A packaged build ignores all of them.
- **A dev MuxCode and a packaged MuxCode** each drive their own helper (different bundle ids and sockets). Two copies of the packaged app
  share the one installed helper and its socket path. Two different VERSIONS take turns: each replaces the installed helper with its own
  build when it next starts it (the helper serves only a MuxCode of its own version; main stops a listener running other code by pid) —
  run one version with computer control at a time. Replacing and trashing the helper stays within one team, which macOS's App
  Management protection allows without a prompt [I].
