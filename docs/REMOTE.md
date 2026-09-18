# MuxCode Remote — Contract & Threat Model

Remote control lets the owner drive **their own** MuxCode from **their own** phone: watch a session stream, answer a permission
request, send a prompt, switch accounts when one hits a limit. A phone becomes a second client of the same `MuxApi` the renderer
uses (§4 of `ARCHITECTURE.md`), narrowed by a policy table and gated by per-device capabilities.

**This document is the contract until the code lands.** `ARCHITECTURE.md` gains §4c (the wire envelope), the `remote` IPC group in §4
and §5.20 (`RemoteService`) in the same change as the desktop code, and `DESIGN.md` gains §6.15 for Settings › Remote. Section numbers
like (TF 8.2) point into `docs/technical-findings.md`, as everywhere else.

Read §1 and §3 before touching anything under `main/remote/` or `packages/protocol/src/policy.ts`. They are the reason the rest of
the design looks the way it does.

---

## 0. What this is, and what it is not

**It is** a remote keyboard and screen for the owner's own Mac. The Mac keeps running every CLI process, owns every credential, and
makes every decision. The phone sends `MuxApi` calls and renders `MuxEvent`s.

**It is not:**

- **Not a cloud service.** There is no account on the relay, no sign-up, no multi-tenancy. One Mac, up to eight of its owner's
  devices, one relay the owner pays for and can replace with a setting.
- **Not a second implementation of anything.** The phone does not parse CLI frames, does not run `transcript/reducer.ts`, and has no
  bespoke handlers. The Mac reduces frames into `ChatItem`s once; the phone renders them. A remote-only handler "just for the phone"
  is the drift this whole design exists to prevent; §3.1 is the structural defence.
- **Not a way to sign in, sign out, or provision anything.** Sign-in, sign-out, profile deletion, onboarding and the setup scan are
  permanently unreachable from a phone (§1.4). No OAuth material ever crosses the wire, and nothing in this feature reads the
  keychain.
- **Not unattended automation.** Nothing schedules work because a phone asked it to; routines stay the Mac's own timer.
- **Not offline-capable beyond reading.** The phone caches what it has seen so it renders instantly, labelled with a last-synced
  time. Every mutating control is disabled while disconnected.

---

## 1. Trust model

Three actors can go bad. Each gets a plain paragraph, because a sentence a maintainer can repeat from memory is worth more than a
matrix.

### 1.1 A hostile relay

The relay sees **metadata only**: which Mac (as an opaque room id), how many devices are attached, from which /24, at what minute,
and how many bytes moved. That is roughly *when the owner works and how much output streams* — real, and accepted.

It can **drop, delay, reorder, truncate or refuse** frames. So it can withhold an approval until it is stale: the Mac already
refuses a decision whose `requestId` no longer exists, so a late approval is **refused, not misapplied**. It can splice nothing: the
handshake prologue binds the session to the relay-assigned connection id, so two sessions cannot be joined.

It **cannot** read, forge, replay or inject a frame; cannot manufacture an approval; cannot pair a device (that needs the pairing
pre-shared key *and* six digits typed on the Mac); and cannot learn a push notification's contents (§6). Every application frame is
sealed end to end; the relay holds no key and has no code path that turns a frame into a string.

### 1.2 A stolen or lost phone

**With `shell` or `bypass` armed, a stolen phone is a shell on the Mac.** Bypass mode plus a terminal plus `files:write` is
arbitrary code execution as the Mac's user, in the session's project folder. No amount of transport crypto changes that. The honest
advice, which the UI repeats: leave `shell` and `bypass` off unless you are actively using them.

**With every capability off** — the default, and the state a device is paired into — a stolen phone still reads every transcript,
sends prompts, interrupts turns, **approves or denies ordinary permission cards** (which is arbitrary tool execution the CLI was
already asking about), creates and archives sessions, switches accounts, and changes model, effort and permission mode. That is real
damage and it is the price of the feature. It cannot write a file directly, commit, remove a worktree, open a terminal, enter bypass
mode, write a permission rule into an account's profile, open a browser window, touch the clipboard, pair another device, or grant
itself anything.

**The phone's biometrics are the convenience gate, not the control.** Face ID / Touch ID (`expo-local-authentication`) defends
against a phone someone *found*, not against a phone someone owns and has rooted. The real control is the per-device capability bit
held on the Mac (§3.4). Say it that way in code comments and in the UI.

### 1.3 A compromised Mac

Out of scope, and nothing here makes it worse. Remote control adds one X25519 private key and a device registry to the Mac's
`safeStorage` blob; an attacker already running as the Mac's user owns the CLI processes, the project files and the keychain items
regardless. What remote control must not do is *widen* that surface, which is why the remote path never goes through `ipcMain`
(`registerIpc`'s `isTrustedSender` check is untouched), and why the bridge reuses the handlers rather than reaching into the
services.

### 1.4 Never reachable from a phone, at any capability

Encoded as `{ mode: 'never', reason }` in the policy table, with the reason shipped to the phone so it greys the control instead of
failing a call:

| Channels | Why |
|---|---|
| `accounts:beginLogin`, `openLoginUrl`, `submitLoginCode`, `cancelLogin` | Sign-in completes in Anthropic's own flow, on the machine that owns the profile (TF 8.2). |
| `accounts:forget`, `accounts:removeAppOwned` | Irreversible credential and profile destruction. |
| `setup:scan`, `importCandidates`, `completeOnboarding` | Onboarding enumerates every profile directory; it belongs at the keyboard. |
| `accounts:previewShellAlias`, `installShellAlias` | Writes the owner's shell rc file — a persistence foothold. |
| `app:openExternal`, `app:copyText` | Attack primitives: navigating an unattended signed-in browser, or poisoning the clipboard so the owner pastes `curl … \| sh` themselves. |
| `app:pickDirectory`, `app:revealPath` | Native dialogs and Finder windows on a Mac nobody is sitting at. |
| `browser:openProfile` | Opens a Chrome window signed into the owner's sites. |
| the whole `remote:*` group | **A stolen phone must never pair a second device or grant itself a capability.** |

---

## 2. Wire protocol

**The relay carries `MuxApi` and `MuxEvent` verbatim inside a thin envelope, narrowed by a policy table.** `IPC_CHANNELS` already
reduces the API to a list of `"<group>:<method>"` strings and `ipc/register.ts` is generic glue over it, so the phone becomes one
more owner of `handlersFor()`. Adding a desktop method makes it remotely callable for free, and the repo's `Exclude<IpcChannel, …>`
idiom turns "someone forgot the phone" into a `npm run typecheck` failure naming the channel.

The contract lives in `packages/protocol` (`@muxcode/protocol`, reached through the `@protocol` alias). It is pure TS with no
`node:*`, `electron` or `react-native` imports, asserted by a test, because the identical code runs in Electron main, in Hermes and
in the relay's tests.

### 2.1 Frames

```ts
export const PROTOCOL_VERSION = 1;
export type Lane = 'ctrl' | 'rpc' | 'live' | 'bulk' | 'term' | 'blob';

type ClientFrame =
  | { t: 'hello'; v: number; device: { id; name; platform: 'ios' | 'android'; app: string } }
  | { t: 'req'; id: number; ch: IpcChannel; a: unknown[]; msgId?: string }   // msgId on every mutating call
  | { t: 'cancel'; id: number }
  | { t: 'sub'; focus: string | null; also?: string[]; cwds?: string[]; terminals?: string[]; lowData?: boolean }
  | { t: 'ack'; bytes: number } | { t: 'blobreq'; ref; offset; maxPx? }
  | { t: 'termattach'; terminalId: string } | { t: 'ping'; n: number };

type HostFrame =
  | { t: 'welcome'; v; appVersion; caps: RemoteCaps; capsUntil?: number; policy: PolicyView }
  | { t: 'res'; id: number; ok: true; v?: unknown } | { t: 'res'; id: number; ok: false; e: { message; code? } }
  | { t: 'ev'; seq: number; e: MuxEvent }
  | { t: 'items'; seq; conversationId; deltas: ItemDelta[]; reset?; removedIds?; earlier? }
  | { t: 'resync'; conversationId: string }
  | { t: 'blob'; ref; mediaType; total; offset; bytes; done }
  | { t: 'term'; terminalId; snapshot?; data? }
  | { t: 'bye'; reason: 'quit' | 'sleep' | 'revoked' | 'policy' | 'version'; message? }
  | { t: 'pong'; n: number };

/** `append` is only ever emitted when the previously sent text is a prefix of the new text. */
type ItemDelta = { op: 'put'; item: ChatItem } | { op: 'append'; id: string; add: string };
```

That is the shape, not the exact field list: `packages/protocol/src/frames.ts` is the authority, and it is where a new field goes.

Argument and result types are **derived** from `MuxHandlers` (`ArgsOf<C>`, `ResultOf<C>`), never restated — a second schema is a
second thing to keep in step. The mobile client builds a real `MuxApi` from `IPC_CHANNELS` with a `Proxy`, the same shape as the
preload, so there is no per-method code on either side and mobile screens read like renderer screens.

Decode leniently, per `CLAUDE.md`: an unknown `t`, an unknown `MuxEvent.type`, an unknown field is ignored, never fatal. The version
is negotiated in `hello`; too old gets `bye{reason:'version'}` carrying text the app shows.

### 2.2 Record layer and transport

`[1B version][1B flags: deflate | lane][8B BE counter][ciphertext‖tag]`, with the 10-byte header as AAD. The plaintext is
`JSON.stringify` then `deflateRaw` (`fflate`, which runs in Node and Hermes) above 1 KB — compression has to happen before sealing,
because the relay cannot compress ciphertext. The header counter must equal the expected cipher counter; a gap or a repeat tears the
connection down before any AEAD work, which doubles as replay defence. Any decryption failure, counter gap or reorder is an immediate
teardown with no detail on the wire.

Frames on the `ctrl`, `rpc` and `live` lanes are padded into 256-byte buckets, so an approve is not distinguishable from a deny by
length. Length leakage on `bulk` and `blob` is accepted and stated.

### 2.3 Correlation, ordering, idempotency

- `id` is a per-direction monotonic u32. Timeouts come from the policy table: 15 s by default, 120 s for the known-slow set
  (`accounts:refresh`, `usage:refresh`, `conversations:continueOn`, `regenerateHandoffSummary`, `projects:clone`, a large
  `conversations:open`).
- `cancel` suppresses delivery on both sides and nothing more. The handlers have no cancellation today; that is stated, not pretended.
- One ordered channel. Host frames carry a strictly increasing `seq` **for gap detection only**. Responses may complete out of order;
  events keep total order. The phone serialises mutating calls per conversation. The response-versus-event race is solved the way the
  renderer already solves it — a load buffer replayed onto the snapshot when `open()` resolves — not by a sequence number on the response.
- **Idempotency.** Every mutating call carries a `msgId`, and the Mac keeps a 10-minute / 200-entry LRU of `msgId → result` per
  device, replaying the stored result instead of re-executing. This is decisive for `conversations:send`, `respondPermission`,
  `continueOn`, `create`, `archive`, `git:commit` and `files:write`, because the socket dies exactly when the network flakes right
  after a send. Without it, a retry double-sends or double-answers a permission.
- Limits on the Mac: 8 in-flight requests per device, and per-channel token buckets (`conversations:send` 3/s, `files:search` 5/s,
  `git:diff` 10/s) so a buggy phone cannot wedge the app.

### 2.4 The event pipeline

`SessionManager` already coalesces `session.items` at `STREAM_FLUSH_MS` (33 ms) and that cadence is untouched. A per-device pipeline sits between
`services.onEvent` and the socket:

1. **Filter.** Drop `menu` (meaningless remotely) and `login.changed` (it carries a sign-in URL the phone may never act on). Scope
   `terminal.*` to ids this device opened, `session.items` / `session.background` to the focused conversation plus one previous, and
   `git.changed` to the cwds this device watches. Always send `session.state` (small, and it drives every badge and the Approvals
   inbox), `notice`, `summaries.changed`, `conversation.updated`, and the list events.
2. **Coalesce.** A keyed pending map flushed on a timer: 125 ms on the focused conversation, 1 s elsewhere, nothing at all while the
   app reports itself backgrounded (only `ctrl` and `live` continue), backing off to 500 ms as round-trip time or queue depth grows.
   `session.items` merges by item id, `removedIds` fold in first and never reorder, and a `reset` is a barrier that discards pending
   items.
3. **Delta-encode, with a prefix guard.** A streaming `assistant_text` resends its whole text each flush, which is quadratic in bytes
   on a phone link. Per connection, remember the last text sent per item and emit `{op:'append'}` **only when the previous text is a
   `startsWith` prefix of the new one**; otherwise send the whole item. That guard is load-bearing, not caution: the reducer rewrites
   item text wholesale in several places and `withoutStreaming` changes an item's shape. The transport re-expands deltas into an
   ordinary `session.items` event **before app code sees it**, with a test that the expansion is byte-identical, so compression can
   never leak upward into a second contract.
4. **Project.** An unprojected `conversations.open` really is megabytes (`MAX_TOOL_RESULT_CHARS` is 200 KB and
   `MAX_STRUCTURED_CHARS` 64 KB in `transcript/reducer.ts`, `HISTORY_PAGE_ITEMS` is 300). For the wire: trim `result.text` to 8 KB, drop `structured` above 4 KB, trim `thinking` to 8 KB,
   each with its `truncated` flag, keeping the full bytes behind a `muxblob://<sha256>` ref fetched on tap. Only touched items are
   cloned; the desktop's own items are never mutated.
5. **Blobs.** `ToolResultImage.src` is rewritten from the content-addressed `TOOL_IMAGE_SCHEME` (`muxcode-image://`) to
   `muxblob://<sha>`, served from `ToolImageStore.fileFor()` through `ElectronBindings.imageThumbnail` (max 1024 px, JPEG q70) in
   64 KB chunks, and refused above `TOOL_IMAGE_MAX_BYTES` (8 MB). A Claude-in-Chrome screenshot becomes tens of kilobytes instead of
   megabytes, and because the ref is a content hash the phone caches it forever with no revalidation.

### 2.5 Backpressure and resumption

Credit-based, with a priority reserve. Unacked bytes are tracked (the phone acks every ~64 KB or 250 ms) against a 256 KB window.
When it fills, lanes yield in order: **`blob`, then `term`** (which switches from deltas to one screen snapshot), **then `bulk`**.
`ctrl`, `rpc` and `live` hold a 16 KB reserve and **never** yield, because a permission request and its answer queueing behind
transcript bytes is exactly what makes approving a command feel unsafe. If a merged queue still exceeds its cap, or `bulk` stalls for
more than 10 s, the Mac emits `{t:'resync', conversationId}` and the phone calls `conversations.open`, which is always authoritative.

**Resumption is resync-always: there is no replay buffer, on either side.** A ring buffer's only win is avoiding a refetch after a
lock-screen blip, and it costs correctness, because append-deltas are per-connection state and replaying them into a fresh connection
corrupts the transcript. Instead: handshake → `hello` → `welcome` → the phone renders its encrypted cache immediately under "Last
synced 14:31" → one pipelined cold sync of calls that all already exist (`app.getInfo`, `accounts.list`, `usage.getAll`,
`projects.list`, `projects.summaries`, `activity.list`, `routines.list`, `browser.profiles`), then `conversations.open(id, { limit:
60 })` for the focused session and `conversations.backgroundTasks`. Git status, file contents, models and slash commands are fetched
lazily when a view opens. A permission answered on the Mac while the phone was away is simply absent from the snapshot — the correct
end state, and the phone says "already answered on your Mac".

A `remote:<deviceId>` owner scope **survives a socket drop for 90 seconds** before `releaseOwner`, so a lock-screen blip does not
kill the phone's pty and git watches. Revocation and `bye` release immediately.

---

## 3. Policy and capabilities

### 3.1 The policy table

```ts
export type RemoteCap = 'write' | 'shell' | 'bypass' | 'rules';
export type RemoteRule =
  | { mode: 'allow'; timeoutMs?: number; guard?: GuardId }
  | { mode: 'cap'; cap: RemoteCap; timeoutMs?: number; guard?: GuardId }
  | { mode: 'never'; reason: string };

export const REMOTE_POLICY = { /* one entry per channel */ } as const satisfies Record<IpcChannel, RemoteRule>;

// The repo's own idiom (ipc.ts): fails `npm run typecheck`, naming the channel, until someone decides.
type Missing = Exclude<IpcChannel, keyof typeof REMOTE_POLICY>;
const _allClassified: [Missing] extends [never] ? true : Missing = true;
```

The bridge itself is short, and deliberately so:

```ts
const rule = REMOTE_POLICY[ch];
if (rule.mode === 'never') throw new RemoteError('REMOTE_DENIED', rule.reason);
if (rule.mode === 'cap' && !capActive(device, rule.cap)) throw new RemoteError('NEEDS_CAP', capMessage(rule.cap));
const args = rule.guard ? applyGuard(rule.guard, ch, f.args, device, scope) : f.args;
return dispatchChannel(handlers(`remote:${device.id}`), ch, args);   // the same dispatchChannel registerIpc calls
```

`dispatchChannel` is extracted out of `registerIpc` so **the phone runs the identical path as the renderer**. Everything that lives
in the handlers therefore applies to the phone for free: the cwd guard, `assertExternalUrl`, `assertAbsolutePath`,
`matchingPermissionSuggestions`, the single-writer `LiveLock`, a project's `allowedAccountIds`, the cross-org acknowledgement, the
`FILE_CHANGED_MESSAGE` `expected` check, and the worktree-removal review. `handlersFor('remote:<id>')` already gives the device its
own git-watch refs and terminal ids, and `releaseOwner` already unwatches and closes them, so there is no new lifecycle code.
Exposing `MuxApi` this directly is safe for the reason §5.10 already gives: the renderer is treated as an untrusted input source, and
the phone is the same class of caller with a *narrower* policy — not a new class of risk.

### 3.2 The four capabilities

All default **off**. A device is paired into read-plus-prompt and nothing more.

| Cap | Unlocks | Why it is its own bit |
|---|---|---|
| `write` | `files:write`, `files:create`, `files:rename`, `files:remove`, `git:commit`, `git:removeWorktree`, `conversations:remove`, `projects:add`, `projects:remove`, `projects:clone`, `browser:removeProfile` | Changing files and history from a phone is a normal want; it should not drag a shell along with it. |
| `shell` | `terminal:open`, and `write`/`resize`/`close` through the `terminalOwned` guard | A remote shell is the single most dangerous thing here, and the one most people will never need. |
| `bypass` | reached only through the `permissionMode` guard | Bypass skips the question that makes every other control meaningful. |
| `rules` | reached only through the `permissionAnswer` and `settingsPatch` guards | "Always allow" writes a lasting rule into an account's profile. A privilege, not a UI affordance. |

Splitting a single `elevate` bit into four is the point: one bit forces "I want to commit from my phone" to also mean "I want a
remote shell", which is exactly the pressure that makes people leave it switched on.

### 3.3 Guards

Five guards, all pure argument validation in `packages/protocol/src/guards.ts`, because a rule keyed only by channel cannot
discriminate by argument:

- **`permissionAnswer`** (`conversations:respondPermission`) — a deny, or an allow with no `updatedPermissions`, is free. With
  `updatedPermissions`, an entry whose canonical JSON is in `EXIT_PLAN_MODE_ANSWERS` is free, because those are a session-scoped
  `setMode` and never a profile write. Any other entry needs `rules`. The handler still runs
  `matchingPermissionSuggestions` / `matchingExitPlanModeSuggestions`, so the phone gains nothing by lying. This is the sharpest
  control in the design.
- **`permissionMode`** (`conversations:setPermissionMode`) — `bypassPermissions` needs the `bypass` cap **and** the existing
  `settings.allowBypassPermissions`; both gates, no new settings key. `dontAsk` maps to *deny* at runtime, so it increases safety and
  is free. `default`, `acceptEdits`, `plan` and `auto` are free.
- **`settingsPatch`** (`app:updateSettings`) — a field allowlist. Free: `theme`, `warnThresholdPct`, `idlePollMinutes`,
  `defaultPermissionMode`, `defaultEffort`, `claudeInChrome`, `defaultBrowserProfileId`, `rightPanelOpen`, `offerShellAliases`,
  `defaultAccountId`. Needs `rules`: `allowBypassPermissions`, `bypassConfirmed`, `confirmCrossOrgSwitch`. **Never, at any
  capability**: `claudeBinary`, `customBinaryPath`, `newAccountDirPrefix`, `worktreesRoot`, `reposRoots`, `onboardingComplete` —
  those decide which binary runs and where files land. Those three lists cover every field of `AppSettings` as it stands, and a new
  field has to be put in one of them; an unlisted field is refused.
- **`terminalOwned`** (`terminal:write`, `resize`, `close`) — the id must be in this device's scope. This closes a real gap: only
  `terminal:open` and `close` touch `scope.terminals` today. Ids are `term-<uuid>` so it is not practically exploitable from the
  renderer, but the remote path makes the check explicit.
- **`pageLimit`** (`conversations:open`, `loadEarlier`, `agentTranscript`) — clamp `limit` to 300 for remote callers.

### 3.4 Arming, expiry, and the two gates

A sensitive action passes **two** gates, and they are not the same kind of thing:

1. **The Mac-side capability.** Armed only at the Mac, in Settings › Remote, per device, behind a fresh local unlock. It
   **auto-expires 8 hours** after arming (`capsUntil`, shown to the phone as a countdown). The first `shell` or `bypass` use of a
   connection raises a Mac-side `notice` and an `ActivityEntry`.
2. **The phone's biometric prompt.** `expo-local-authentication` on cold start, after five minutes backgrounded, and before any
   capability-gated action. Plus typing `BYPASS` to enter bypass mode, and hold-to-allow on a dangerous call with the full,
   never-truncated command visible.

Gate 1 is the security boundary. Gate 2 is convenience and a speed bump against a shoulder-surfer with a found phone. Do not let the
UI or the docs imply otherwise.

---

## 4. Pairing and revocation

### 4.1 Pairing

Crypto is named Noise patterns in pure TypeScript over `@noble/{curves,ciphers,hashes}` — X25519, ChaCha20-Poly1305, HKDF-SHA256 —
with entropy as an injected seam (`node:crypto` on the Mac, `expo-crypto` on the phone) so the package stays node-free. Pinned
against the published Noise test vectors as fixtures. No libsodium, no native module, and **no post-quantum layer in v1**: a relay
archiving ciphertext today plus a future quantum attacker could read old transcripts. Mixing in an ML-KEM-768 pre-shared key is a
small later change; it is a named risk, not a v1 requirement.

**Pair with `Noise_XXpsk0_25519_ChaChaPoly_SHA256`.** The Mac shows a QR of about 170 characters:

```
muxcode://pair?v=1&r=<relay host>&c=<pairCode>&s=<mac static X25519 pub>&k=<psk>
```

`pairCode` is a relay rendezvous slot: **90 seconds, single use, one slot per Mac at a time**. The `psk` is fresh per attempt and
destroyed when the attempt completes or expires — **it is never persisted and never reused**; reconnect authentication comes from
the pinned static keys, not from a long-lived shared secret. The QR carries no private key, no token and no session data.

Scan → claim the slot → XXpsk0, with the psk mixed at message 0 so both sides are authenticated against a hostile relay from the
first byte → the phone aborts if the Mac's static key differs from the scanned one → both derive
`sas = decimal6(HKDF(handshakeHash, "muxcode/remote/sas/v1"))`. The phone **displays** six digits; the Mac shows the device name,
platform and relay-observed region, and asks the owner to **type** them, then press Confirm. Typing beats compare-and-tap because it
defeats confirming without looking. Only then is the device written to the registry, granted read and prompt with **no
capabilities**, and handed its relay device token and `pushKey = HKDF(handshakeHash, "muxcode/push/v1", 32)` inside the encrypted
channel. Pairing writes an `ActivityEntry` and raises a desktop notification. The sheet says: do not show this code on a screen share.

**Reconnect with `Noise_IK_25519_ChaChaPoly_SHA256`, every time.** One round trip, mutually authenticated, forward secret through
fresh ephemerals. IK rather than KK because the phone's static key travels *encrypted* inside message 1: one relay route serves any
number of devices, there is no device lookup before authentication, and a passive relay cannot tell which device is calling. The
prologue is `"muxcode/remote/v1" ‖ PROTOCOL_VERSION ‖ connId`, binding the session to the relay-assigned connection so a relay cannot
splice two sessions. The Mac accepts only a static key that is in the registry and not revoked; unknown and revoked fail
identically, with no distinguishing error, and close 4403. Message 1's payload carries only `{v, deviceId, appVersion}` and never a
secret, since IK's first payload has weak forward secrecy. There is deliberately **no stored per-device handshake counter**:
freshness comes from the connection's ephemerals, and a stored integer would brick a restored phone and race its own notification
extension.

### 4.2 If someone photographs the QR

They get a single-use 90-second slot and a psk. They can reach the handshake, and then they stall, because the Mac will not enrol
them until the owner types a SAS they cannot see. If they win the race, the Mac shows *their* six digits while the owner's phone
shows different ones: the mismatch is visible, the owner rejects, the slot burns, the attacker's static key is discarded, and the
owner has learned that someone is watching.

### 4.3 Revocation

Settings › Remote › device › **Revoke** deletes the static key from the registry, zeroises the `pushKey`, closes the live socket with
`bye{reason:'revoked'}` (4403), tells the relay to drop the token (§5.3: in memory, best-effort), and writes an `ActivityEntry`. The next IK handshake fails because
the key is gone — there is no certificate revocation list and no token expiry to wait out. The phone wipes its secure store and its
cache on that close code. Also provided: "Revoke all", a master **Remote access off** switch, and an automatic revoke after 30 days
with no handshake. **Enforcement is cryptographic at the Mac**; the relay's list is defence in depth so a revoked device cannot burn
connections.

### 4.4 Key storage

- **Mac.** The static private key, the device registry and the relay token go through `ElectronBindings.encryptSecret`
  (`safeStorage`, login-keychain-backed) into `<userData>/remote/identity.enc` and `devices.enc`, mode 0600 inside a 0700 directory.
  **Deliberately no `security` CLI, no `-w`/`-g`, no keychain read**: `CLAUDE.md` keeps keychain access attribute-only, and macOS
  here protects only *our own* blob, never Claude's items. Losing that blob — a new Mac, a keychain reset, a Migration Assistant
  move — forces every device to re-pair with physical access to the Mac, and the UI has to say so rather than showing a mysterious
  authentication failure.
- **Phone.** Static private key, the pinned Mac static key, the relay host and the `pushKey` in `expo-secure-store`
  (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, `requireAuthentication: true`). Never `AsyncStorage`. The offline cache is sealed with
  XChaCha20-Poly1305 under a key held in the secure store, so a device backup or a filesystem extraction yields nothing.

---

## 5. The relay, on Heroku

### 5.1 Shape and endpoints

`apps/relay` (`muxcode-relay`): Node 22 and TypeScript, `node:http` plus `ws`, no framework, no ORM, no Redis, on the order of 400
lines. **A byte pipe that understands nothing**: it never holds a key and never sees plaintext. It imports `@muxcode/protocol` only
in its tests, because the runtime never parses a frame.

```
POST /v1/register        { macPub, sig(challenge) }            -> { macToken }   # once per Mac
POST /v1/pair/claim      { code, devPub? }                     -> { room, ttl }  # 90 s, single use
POST /v1/devices/issue   (mac auth) { deviceRef }              -> { devToken }   # minted after the SAS is confirmed
POST /v1/devices/revoke  (mac auth) { deviceRef }              -> 204
POST /v1/push            (mac auth) { token, platform, k, s, n, b } -> 202
WS   /v1/socket?room=<id>&as=mac|device     # bearer token in Sec-WebSocket-Protocol, never in the URL
```

`roomId = base64url(SHA256("muxcode/room" ‖ macPub))` — derived, never stored. The Mac holds one socket as `as=mac`; a pairing claim
is forwarded to it as a control frame carrying only a code and a public key; the Mac runs XXpsk0 end to end, the owner types the SAS,
the Mac mints the device token, and everything after that is end to end. Up to 8 devices per room, fanned out by the Mac. Tokens are
**stateless HMACs** over `(role ‖ roomId ‖ deviceRef ‖ exp)` under one `RELAY_SECRET` held only by the relay: the Mac never sees it,
so it cannot mint a token for itself, and a token stays valid across a dyno restart with no store behind it. `RELAY_ALLOWED_MACS` pins the owner's own Mac public key, so nobody else
can register on their relay; for a one-person service that is the entire abuse story.

Limits: 160 KB maximum frame (the largest legitimate frame is a 64 KB blob chunk); 200 frames/s and 2 MB/s sustained per token;
20 connections/min; 2 sockets per side per room, so a reconnect may overlap a dying socket but a third is refused; 5 pair claims/min
per IP and per code. Close codes: 4401 unauthenticated, 4403 revoked, 4404 peer absent, 4408 idle, 4413 too large, 4429
rate-limited. One unencrypted, explicitly untrusted `peer_online` / `peer_offline` control byte lets the phone say "Your Mac is
offline" instead of spinning; it is a hint, never state.

### 5.2 Heroku's three facts, and what they force

Hosting is **Heroku**, one **Eco** dyno, a `Procfile` (`web: node dist/index.js`), the port taken from `process.env.PORT`, the Node
version pinned in `engines`, secrets in **config vars**, deployed by pushing to the Heroku remote. A `Dockerfile` is kept so a small
VPS with Caddy is a drop-in, and the relay host is a plain app setting, so swapping providers takes minutes and no app update.

Three Heroku behaviours shape the design, and every one of them has to be handled on both sides:

1. **The router closes an idle WebSocket after 55 seconds.** So the heartbeat lives well under that: a WebSocket ping every
   20 seconds, plus an **application-level `ping`/`pong` every 25 seconds inside the encrypted channel**. The app-level one is not
   redundant — it is what detects a relay that holds the socket open while silently dropping frames. The relay's own idle close fires
   at 50 seconds so the close code is ours (4408) and diagnosable, rather than the router's opaque one.
2. **Dynos cycle at least daily, and on every deploy and config-var change.** A socket close is therefore *routine*, not an
   incident. On `SIGTERM` the relay has 30 seconds: it closes every socket with 4408 so clients reconnect immediately instead of
   waiting out a timeout. The Mac reconnects with jittered backoff (1 s → 60 s); the phone re-handshakes on next use. Because
   resumption is resync-always and the relay holds no session state, a cycle costs exactly one cold sync.
3. **The filesystem is ephemeral.** So the relay keeps **no database at all** (§5.3). That is a constraint that improved the design.

An Eco dyno also sleeps after 30 minutes with no traffic and pays a few seconds of cold start on the next request. A held-open socket
counts as traffic, so the dyno is awake whenever the Mac is connected; it sleeps only when the Mac is quit or asleep, which is
already a state where remote control does not work. The cost is a slightly slow first connection of the day.

### 5.3 What it stores

**Nothing on disk.** In memory only: `rooms: roomId → { mac?, devices }`, `pairings: code → { macWs, expiresAt }`, the rate-limit
buckets (a one-hour window keyed by a hashed /24), and the in-memory revoked-ref set. In config vars: `RELAY_SECRET`,
`RELAY_ALLOWED_MACS`, the APNs key and its identifiers, the FCM service account, and the log level.

Two consequences worth stating plainly:

- **The push token lives on the Mac, not on the relay.** The phone sends its current APNs/FCM token over the encrypted channel on
  each connect; the Mac keeps it in the encrypted device registry and passes it with each `/v1/push` call. The relay signs the APNs
  JWT with the key in its config vars and forwards. So there is no token table to lose on a dyno cycle, and no device token sitting
  on a server.
- **The relay's revocation list is best-effort.** It is rebuilt by the Mac after a restart, and it is defence in depth only. Real
  enforcement is the deleted static key in the Mac's registry (§4.3). If a durable server-side list is ever wanted, that is a Heroku
  Postgres plan and roughly doubles the monthly bill — named, not built.

There is also, on purpose, **zero buffering of application frames**: if the peer is absent the relay answers `4404 peer absent` and
the client retries. That makes "the relay never holds your data" a structural property rather than a promise, and it is why
resumption is resync-always.

### 5.4 What it logs

Structured JSON to stdout: a minute-bucketed timestamp, `sha256(roomId)[0..8]`, the role, the close code, frame and byte counts, and
an error class. **Never** frame bodies (`forward()` takes an `ArrayBuffer` and has no stringify path), tokens, push tokens, device
names, `Authorization` headers, query strings, or raw IP addresses — only a hashed /24, and only in the in-memory rate-limit window.
A CI test replays a scripted session and asserts the captured log contains no substring of the payload, the psk or a token; a
regression there is the whole design failing, so it gets a test.

One thing the relay does not control: **Heroku's router logs every request with its path and the client IP**, and `heroku logs` keeps
a rolling buffer. That is why no identifier ever appears in a path or a query string — the device ref travels in the body, and the
WebSocket token travels in `Sec-WebSocket-Protocol`. Anyone adding an endpoint must keep it that way.

### 5.5 Cost

The Eco plan is $5/month for 1000 dyno hours shared across the account's Eco dynos; one dyno running continuously uses about 720 of
them, so a single relay fits with room to spare. Bandwidth is not metered separately at this size — roughly 200 MB/day is nothing.
FCM is free; APNs needs the Apple Developer enrolment that TestFlight needs anyway. So: **about $5/month, plus a domain the owner may
already have, plus the yearly Apple fee.**

---

## 6. Push notifications

The Mac is the only thing that knows a session needs approval, so it is the source. When a device has no live socket, the Mac posts
to `/v1/push` and the relay forwards to APNs (token auth) or FCM v1. Relay-mediated rather than Expo Push, because Expo would insert
a fourth party holding a device token when the relay already routes to that device; Expo Push is the documented fallback if APNs JWT
signing proves annoying.

**What the Mac sends:** `{ token, platform, k: 'approval'|'question'|'limit'|'finished'|'error'|'routine', s: sessionRef, n: <count>,
b: <≤180 B sealed blob> }`. `sessionRef` is an opaque 8-byte HMAC of the conversation id under a per-device key — stable, so
notifications collapse per session, and meaningless to the relay. `b` is `{ conversationId, requestId, sessionTitle, toolLine,
sentAt }` sealed with XChaCha20-Poly1305 under the pairing-derived `pushKey`.

**What may be in the payload in transit: nothing descriptive.** The relay maps `k` to one of six fixed strings ("A session needs your
approval", "Claude has a question", "An account hit its usage limit", "A session finished its turn", "A session stopped with an
error", "A routine failed") and sends it with `mutable-content: 1`, `thread-id = sessionRef` and a time-sensitive interruption level.
An iOS **notification service extension** then decrypts `b` **locally, with no network**, and rewrites the body to
"Harbor · Bash: rm -rf build — needs approval", dropping blobs older than five minutes or with a `requestId` it has already seen.
Decrypting locally is strictly better than opening a relay connection inside the extension's budget, because it still works when the
Mac is asleep. On Android a background handler decrypts a data-plus-notification message and posts a local notification, with the
honest caveat that Doze can delay it; after two failed data deliveries the relay falls back to the canned string so something still
arrives. A test asserts the outgoing APNs/FCM body contains no session title, project name, conversation id or prompt text.

**Actions.** **Deny** is actionable from the lock screen, because deny is the safe direction and a stale deny is harmless.
**Allow always opens the app** — deliberate friction, so a locked phone plus a shoulder-surfer cannot approve a tool call.

**When it fires.** `pendingPermissions` becoming non-empty (1.5 s debounce so a quickly auto-approved call does not buzz, then at
most one per session per 60 s), a limit block, a turn finishing after more than two minutes running, `phase: 'error'`, a routine
failure. All of it is derived from the `MuxEvent` stream the remote service already receives, so `SessionManager` needs no change and
`sessions/notifier.ts` stays a desktop concern. Permission cards on the phone are driven **only** by
`LiveSessionState.pendingPermissions` and never by a push payload, so a stale notification resolves to "already answered on your Mac"
by construction.

---

## 7. Where the code lives

```text
packages/protocol/        @muxcode/protocol — pure TS, no node/electron/react-native (asserted by a test)
  src/frames.ts           the frame unions, lenient encode/decode
  src/channels.ts         ArgsOf<C>, ResultOf<C> derived from MuxHandlers
  src/policy.ts           RemoteCap, RemoteRule, REMOTE_POLICY + the Exclude<> exhaustiveness check
  src/guards.ts           the five guards, pure argument validation
  src/coalesce.ts         the items/event coalescers and their cadences
  src/deltas.ts           DeltaEncoder (startsWith-guarded) and DeltaExpander
  src/project.ts          the mobile projection: trimming, muxblob:// rewriting
  src/noise/              CipherState, SymmetricState, HandshakeState, XXpsk0, IK
  src/crypto.ts           the record layer, SAS and pushKey derivation, the sealed push blob; injected randomBytes
  src/client.ts           createRelayMux({ send, msgId? }): a MuxHandlers object over IPC_CHANNELS, plus receive/failAll/inflight
packages/shared/          two additions, both extracted from the renderer so the clients cannot diverge:
  src/transcript/items.ts upsertItems, removeItems, applyItemsEvent — keeping the earlier/firstTs filter
  src/diff.ts             the pure half of the renderer's lib/diff.ts, for the mobile diff view
apps/desktop/src/main/remote/
  RemoteService.ts        relay dialer, pairing state machine, device registry, one RemoteSession per device
  RemoteSession.ts        handshake, frame codec, event pipeline, acks and backpressure, the msgId LRU
  dispatch.ts             createRemoteDispatch: { ch, args } -> policy + guards -> handlersFor('remote:<deviceId>')
  devices.ts identity.ts blobs.ts terminalBridge.ts push.ts
apps/desktop/src/main/ipc/dispatch.ts    dispatchChannel, extracted from registerIpc, called by both clients
apps/relay/               Node 22 + ws, the blind forward, stateless HMAC tokens, Procfile, Dockerfile,
                          tools/probe.ts — the headless "fake phone" used from Phase 2 onwards
apps/mobile/              Expo SDK 57, expo-router, zustand, FlashList, expo-secure-store, expo-camera,
                          expo-local-authentication, expo-notifications + a native NSE, fflate, @noble/*
```

`ElectronBindings` gains `encryptSecret`, `decryptSecret` and `imageThumbnail` rather than the service graph importing `electron`, so
the integration tests keep building the whole graph in plain node.

The mobile app follows `DESIGN.md`'s system — the same tokens, Geist Sans and Geist Mono, dark-first — ported into a React Native
token module; the renderer's Tailwind, Radix and Monaco stack does not cross over. It may look **richer** than the desktop:
`expo-glass-effect` (57.0.3) for iOS 26 glass surfaces, with `expo-blur` as the fallback on older systems. Screens are deliberately a
*subset* with an explicit "Do this on the Mac" affordance rather than a half-finished clone; the tabs are Sessions, Approvals,
Accounts and Settings, and the Approvals inbox — every `pendingPermissions` from every live session in one list — is the screen the
app exists for.

---

## 8. Phases

Each phase is shippable on its own and each ends with something the owner can try. Phase 0 is where the repo is now.

| Phase | Delivers |
|---|---|
| **0** | `packages/protocol` (frames, derived arg/result types, `REMOTE_POLICY` with the exhaustiveness check, the five guards, the subscription filter, both coalescers, the delta codec, the projection, blob refs), `ipc/dispatch.ts` extracted, `remote/dispatch.ts` driven by an **in-process loopback transport**, and the two `packages/shared` extractions. No network, no crypto, no phone. Done when an integration test walks every `IPC_CHANNELS` entry: each allowed channel returns the same value through the remote dispatch as through `handlersFor` directly, each `never` refuses with its reason, each `cap` refuses without the bit, every guard refuses its bad argument, and a streaming turn's deltas re-expand byte-identically. |
| **1** | Noise XXpsk0 and IK in pure TS, the record layer, SAS and `pushKey` derivation. Done when the published test vectors pass and property tests reject a tampered byte, a reorder, a replay, a stale counter, an unknown or revoked static key, a spliced `connId` and a wrong psk. Cost of sealing measured on a phone-class engine. |
| **2** | The relay on Heroku, and `RemoteService`/`RemoteSession` end to end. Done when the owner pairs the headless probe, types the SAS, watches a fake-CLI turn stream, reconnects, cold-syncs and revokes — plus a dyno restart, `4404 peer absent`, the frame cap, the app-level ping catching a frame-dropping relay, and a log with no plaintext in it. **The number the whole mobile experience hangs on is measured here, not assumed**: bytes per second and round-trip time for a long streaming turn on a throttled 3G profile, with and without the pipeline. |
| **3** | The `remote` IPC group (7 methods, all `never` remotely), the `remote.state` event, two new `ActivityKind`s, Settings › Remote, the two-step pairing dialog, the devices list with per-capability switches and countdowns, `powerMonitor` suspend/resume and `before-quit`. `ARCHITECTURE.md` §4/§4c/§5.10/§5.20 and `DESIGN.md` §6.15 land in this same change. |
| **4** | `apps/mobile`, read-only: camera pairing, secure storage behind biometrics, the generic `MuxApi` proxy, cold sync with the load buffer, the encrypted cache, Sessions and the Session transcript. Done on a real phone over cellular, with time-to-first-token, bytes per minute and battery measured. |
| **5** | The write path and the Approvals inbox: composer, send/interrupt/queue, permission cards (ordinary, ExitPlanMode, AskUserQuestion), hold-to-allow, "Always allow" behind `rules`, the model/effort/mode sheets, the account switcher and the full continue-on flow. Adversarial tests over the wire. |
| **6** | Push: `/v1/push`, the canned strings, the Mac-side derivation and sealed blob, the iOS extension's local rewrite, the Android handler, collapse ids, badges, lock-screen Deny, deep links. |
| **7** | The remaining views: Diff, Files, Tasks, Agents, Routines, Browser, Activity, search, and the "show full result" path for trimmed output. |
| **8** | Terminal behind `shell`: the headless-xterm bridge, the network-less xterm WebView, the accessory key bar, snapshot-on-reattach. |
| **9** | Hardening: control-lane padding, the elevated-action counter and audit entries, the `powerSaveBlocker` with its honest closed-lid copy, the hostile-relay simulator, the lost-phone drill, the privacy decision about the Expo prebuild artefacts, TestFlight, and **this document revised against what actually shipped**. |

---

## 9. Honest limits

State these in the UI, not only here. A feature that looks broken is worse than a feature that explains itself.

- **A sleeping Mac means no remote control, and no notifications either.** A closed lid sleeps the Mac and no `powerSaveBlocker`
  changes that. A sleeping Mac also generates no push, and because the relay stores nothing, there is no store-and-forward: from the
  phone's point of view the event simply has not happened yet. The Mac sends `bye{reason:'sleep'}` on `powerMonitor 'suspend'` so the
  phone can say "Your Mac is asleep" with a last-connected time instead of spinning, and reconnects on `'resume'`. An optional "keep
  the Mac awake while a phone is connected" setting helps only with the lid open, and must say so.
- **iOS kills background sockets within seconds.** The phone is push-driven, not connection-driven. Push latency belongs to APNs and
  FCM, and is worse on Android under Doze — expect "I approved it four minutes late" sometimes. This is why the Approvals inbox is
  built around `pendingPermissions` rather than around notifications.
- **A relay outage stops remote control, and its worst failure is confident staleness rather than a crash.** The desktop app is
  entirely unaffected, which is the containment that matters. On the phone, mitigations are: "Last synced HH:MM" on every screen, no
  optimistic write that cannot be replayed, the `peer_online`/`peer_offline` hint so "Mac asleep" and "relay unreachable" are
  distinguishable, a relay of a few hundred lines with no database so it redeploys in minutes, and the relay host as a plain setting
  so a spare swaps in with no app update. A same-LAN direct transport over the identical Noise channel is designed and deliberately
  not in the plan.
- **Streaming a transcript to a phone is expensive.** A naive full-item stream is on the order of megabytes per minute. The
  coalescer, the guarded append deltas, the trimmed tool results and the downscaled blobs should land roughly an order of magnitude
  lower — but that is a hypothesis measured in Phase 2 with the headless probe, not a claim. A low-data mode that streams only
  `session.state` and the newest assistant text is the fallback.
- **Losing the Mac's `safeStorage` blob means re-pairing every device**, in person. A keychain reset, a restore or a Migration
  Assistant move does it. The UI must say that rather than showing an authentication error.
- **Fragile by design, degrading on purpose.** The notification extension's body rewrite is exactly the kind of trick an OS update
  breaks — which is why it degrades to the canned string. The weakest single component is xterm in a WebView, which is why the
  terminal is last and capability-gated. And an App Store submission would have to explain a remote-shell app, so plan on a
  TestFlight-only life.
- **No post-quantum protection in v1.** A relay archiving ciphertext today plus a future quantum attacker could read old transcripts.

---

## 10. Anthropic's terms

Read TF 8.2 first; this paragraph is the reading, not the source. The legal and compliance page says subscription OAuth is for
"ordinary use of Claude Code", that advertised limits "assume ordinary, individual usage", and that developers "may not collect,
store, or intermediate Claude.ai credentials or session tokens"; press coverage quotes Anthropic saying third-party harnesses using
Claude subscriptions are prohibited. The same page also does not prevent an end user from signing in to the **unmodified** Claude
Code binary with their own subscription, which is the lane MuxCode already sits in.

Remote control is designed to stay in that lane. It touches no credential: the unmodified binary owns every token, sign-in, sign-out
and setup are permanently `never` (§1.4), nothing reads the keychain, no config directory ever leaves the Mac, and the relay carries
only ciphertext it cannot read. The honest framing is *a remote keyboard and screen for the owner's own Mac*. The residual risk is
real anyway, and worth naming: a remote link is trivially shareable, so handing someone the phone is handing them the subscription,
which **would** be sharing; and pushing usage across accounts from a phone is the most exposed thing in the whole app. The
guardrails that keep it defensible are therefore not optional — one owner, one Mac (`RELAY_ALLOWED_MACS` pinned), never a
multi-tenant relay, no invite links and no transferable pairing, a visible device count, remote access off by default, no automatic
failover, and never remotely-triggered unattended scheduling. Expect that consumer terms do not positively bless any of this. The
worst case is account action rather than a technical failure, the decision is the owner's, and the README's note on Anthropic's terms
needs a sentence about remote control before any of this reaches a phone.

---

## 11. What the owner needs to provide

| # | What | Why, and when it is needed |
|---|---|---|
| 1 | **An Apple Developer Program enrolment** (the paid one, about $99/year) | TestFlight, APNs token authentication, and the notification service extension. A free account re-signs the app every seven days, which makes it unusable in practice. Nothing in Phase 6 or Phase 9 ships without it. |
| 2 | **A Heroku app**, Eco dyno, region chosen nearest the Mac | The relay. Every frame round-trips through it, so the region is a latency decision. Secrets go in config vars; a config-var change restarts the dyno, which is by now a routine event (§5.2). |
| 3 | **An APNs authentication key** (a `.p8`, with its key id and team id), and an FCM service account if Android is in scope | Held only by the relay, as config vars, so there is one place to rotate. |
| 4 | **A hostname** — the Heroku app's default domain is fine, a custom domain is nicer | It is a plain app setting on the Mac, so it can change later without an app update. |
| 5 | **A phone to pair, and physical access to the Mac** | Pairing needs six digits typed at the Mac, and so does arming any capability. |

### 11.1 Decisions still open

- **iOS only, or Android as well?** The design is written for both, but Android costs an FCM service account, a second background
  push path with Doze latency to measure, and a second store of secrets. iOS-only for v1 is a defensible cut.
- **May the Expo prebuild artefacts be committed?** `ios/`, `android/` and `eas.json` carry the Apple team id, bundle identifiers
  and provisioning references. `check:privacy` already walks the whole tree, so extending the check is not the work — deciding what
  may be published is. Options: commit them with placeholders and keep real values in EAS secrets; gitignore `ios/` and `android/`
  and rely on `expo prebuild --clean`; or keep the mobile app in a private repo depending on the public packages. **Decide before
  Phase 4.**
- **Does the `shell` capability ship at all?** `shell` and `bypass` together turn a lost phone into arbitrary code execution as the
  Mac's user. They can be built and left off by default, which is the plan, or `shell` can be dropped from v1 entirely and the
  Terminal screen omitted. That is a personal risk call, not an engineering one.
- **Eight paired devices, or fewer?** Multiple devices (a phone plus a tablet, or a spare) is the thing that most resembles account
  sharing if a device ever leaves the owner's hands.
- **A same-LAN direct transport as a later phase?** The identical Noise channel over mDNS discovery with no relay in the path, so a
  relay outage at home is survivable. Designed, deliberately not in the plan.
- **Staying awake.** Is the owner willing to run a clamshell or caffeinated setup when they expect to use this, or does the app ship
  the "keep the Mac awake" setting and accept that it only helps with the lid open?
