# MuxCode Remote — Contract & Threat Model

Remote control lets the owner drive **their own** MuxCode from **their own** phone, on **their own** network: watch a session stream,
answer a permission request, send a prompt, switch accounts when one hits a limit. A phone becomes a second client of the same
`MuxApi` the renderer uses (§4 of `ARCHITECTURE.md`), narrowed by a policy table and gated by per-device capabilities.

**Remote control is LAN-only by default.** The desktop app runs a WebSocket server on the local network and the phone connects straight to it,
over the same Wi-Fi. There is no hosted relay, no server to deploy, no account of ours and no monthly bill — and, as the honest
price of that, no push notifications, and no access away from home unless the owner switches on **Reach over Tailscale** (§5.6), which
needs Tailscale on the Mac and the phone (§5, §6, §9).

**This document is the contract.** Phases 0–5 (§8) are built, with two exceptions: the phone's sealed offline cache (§0, §2.5, §4.4) and its local
notifications (§6) are specified here and **not built yet**, and the phone has three tabs (Sessions, Inbox and Settings), not the four §7 lists.
From phase 6 the Agents view is built as a screen of its own, reached from a session (§7.1).
Where the code lives: the wire envelope is `ARCHITECTURE.md` §4c, the `remote` IPC group is in §4,
`RemoteService` is §5.20 and Settings › Remote is `DESIGN.md` §6.15. Later phases are open. Section numbers like (TF 8.2) point into
`docs/technical-findings.md`, as everywhere else.

Read §1 and §3 before touching anything under `main/remote/` or `packages/protocol/src/policy.ts`. They are the reason the rest of
the design looks the way it does.

---

## 0. What this is, and what it is not

**It is** a remote keyboard and screen for the owner's own Mac, reachable from the owner's own network. The Mac keeps running every
CLI process, owns every credential, and makes every decision. The phone sends `MuxApi` calls and renders `MuxEvent`s.

**It is not:**

- **Not a cloud service, and not a hosted one either.** There is no relay, no server to run, no sign-up, no multi-tenancy and no
  bill. One Mac listening on one port, up to eight of its owner's devices, and no third party in the path — so no byte of remote
  control leaves the network the Mac is on, unless the owner switches on Tailscale, whose tunnel then carries the same sealed frames (§5.6).
- **Not remote access from anywhere, by default.** Same network or nothing: away from home the phone shows what it last saw and every control
  is disabled, and the Mac is simply unreachable. **Reach over Tailscale** restores it with no protocol change (§5.6). A relay would too, and is
  not built.
- **Not a pager.** With no server there is no push, so alerts exist only while the app is open and connected (§6). A phone in a
  pocket will not tell the owner that a session is waiting for an approval.
- **Not a second implementation of anything.** The phone does not parse CLI frames, does not run `transcript/reducer.ts`, and has no
  bespoke handlers. The Mac reduces frames into `ChatItem`s once; the phone renders them. A remote-only handler "just for the phone"
  is the drift this whole design exists to prevent; §3.1 is the structural defence.
- **Not a way to sign in, sign out, or provision anything.** Sign-in, sign-out, profile deletion, onboarding and the setup scan are
  permanently unreachable from a phone (§1.4). No OAuth material ever crosses the wire, and nothing in this feature reads the
  keychain.
- **Not unattended automation.** Nothing schedules work because a phone asked it to; routines stay the Mac's own timer.
- **Not offline-capable beyond reading.** The phone is meant to cache what it has seen (not built yet) so it renders instantly, labelled with a last-synced
  time. Every mutating control is disabled while disconnected.

---

## 1. Trust model

Three actors can go bad. Each gets a plain paragraph, because a sentence a maintainer can repeat from memory is worth more than a
matrix.

### 1.1 A hostile local network

Three shapes, one answer. **Another device on the same Wi-Fi** (a guest, a housemate, a compromised smart plug). **A hostile access
point** — the café's, the hotel's, or an evil twin advertising the owner's own SSID. **An on-path attacker inside a legitimate
network**, by ARP spoofing, a forged DHCP lease, or a poisoned answer for a `.local` name. All three end up with the same
capability — full control of the bytes in flight — so they get the same reply, and it is Noise (§4.1).

What such an attacker **does** get is **metadata**: that a device is speaking WebSocket to the Mac's port, at what minute, and how
many bytes moved. That is roughly *when the owner works and how much output streams* — real, and accepted. On a LAN this differs
from the old relay design in both directions: an observer also sees MAC addresses and the cleartext upgrade request (§5.2), but there
is no third party keeping any of it, and nothing is logged off the machine. The upgrade carries no identifier, which is the rule
§5.1 keeps for this reason.

It can **deny service**: drop, delay, reset the socket, or deauthenticate the phone. So it can withhold an approval until it is
stale — and the Mac already refuses a decision whose `requestId` no longer exists, so a late approval is **refused, not
misapplied**. It can also simply stop remote control working, which is indistinguishable from bad Wi-Fi; the app says that rather
than spinning (§9).

It can **take the Mac's address**, and this is the interesting one. ARP spoofing, a DNS answer for `mac.local`, an evil twin
handing out its own DHCP, or a DNS-SD announcement under the Mac's own instance name (§5.1) all let the attacker *be*
`192.168.1.24:7845`. None of it helps. The phone pinned the Mac's static X25519
public key when it paired, and `Noise_IK` cannot complete without the matching private key: the phone reports that this is not its
Mac and sends no payload at all. **An address is not a trust anchor here; the key is.** That is also precisely why there is no TLS
and no certificate for the owner to install (§5.2), and why a typed address, an mDNS name or a guessed IP are all equally safe to
try.

It **cannot** read, forge, replay or inject an application frame: every frame is sealed, and its counter is checked before any AEAD
work (§2.2). It cannot manufacture an approval. It cannot pair a device — that needs the pairing pre-shared key from the QR *and* six
digits typed on the Mac (§4.1). It cannot enumerate: an unknown static key and a revoked one fail identically, with close 4403 and no
hint whether the Mac has ever heard of it, so a port scanner learns that a port is open and nothing else.

Two things are worth stating plainly because they changed with the decision. **Worse than the relay design:** the listener is
reachable by anything on the network, so the Mac's own pre-handshake code is now the attack surface that used to belong to a server —
which is why §5.1 keeps it to an address check, a random connection id, one mode byte and a fixed-length handshake message, with no
JSON parsed before the first sealed frame and the whole thing unbound when remote access is off. **Better than the relay design:**
there is no third party, no token and nothing archived elsewhere, so collecting ciphertext to break later means being on the owner's
own network while they work (§9's post-quantum note).

### 1.2 A stolen or lost phone

**With `shell` or `bypass` armed, a stolen phone is a shell on the Mac.** Bypass mode plus a terminal plus `files:write` is
arbitrary code execution as the Mac's user, in the session's project folder. No amount of transport crypto changes that. The honest
advice, which the UI repeats: leave `shell` and `bypass` off unless you are actively using them.

**With every capability off** — the default, and the state a device is paired into — a stolen phone still reads every transcript,
sends prompts, interrupts turns, stops background agents, workflows and commands, **approves or denies ordinary permission cards** (which
is arbitrary tool execution the CLI was already asking about), creates and archives sessions, switches accounts, and changes model,
effort and permission mode. That is real
damage and it is the price of the feature. It cannot write a file directly, commit, remove a worktree, open a terminal, enter bypass
mode, write a permission rule into an account's profile, open a browser window, touch the clipboard, pair another device, or grant
itself anything.

**Being LAN-only is a speed bump, not a control.** A phone lost in a city cannot reach the Mac at all, which is genuine containment
and worth saying. With Tailscale switched on that containment is gone: while the phone stays on the tailnet it reaches the Mac from anywhere, so
Revoke (and removing it from the tailnet) is what is left, and `shell` and `bypass` deserve a second thought. Do not lean on it: the same phone holds the Wi-Fi credential and rejoins the network automatically the moment it is
back in range, so a thief who is in the house — or who returns to the street outside it — is on the network. The control is
**Revoke** at the Mac (§4.3), which deletes the key and cannot be waited out.

**The phone's biometrics are the convenience gate, not the control.** Face ID / Touch ID (`expo-local-authentication`) defends
against a phone someone *found*, not against a phone someone owns and has rooted. The real control is the per-device capability bit
held on the Mac (§3.4). Say it that way in code comments and in the UI.

### 1.3 A compromised Mac

Out of scope, and nothing here makes it worse. Remote control adds one X25519 private key, a device registry in the Mac's
`safeStorage` blob, and **one listening socket**; an attacker already running as the Mac's user owns the CLI processes, the project
files and the keychain items regardless. What remote control must not do is *widen* that surface. That is why the remote path never
goes through `ipcMain` (`registerIpc`'s `isTrustedSender` check is untouched), why the bridge reuses the handlers rather than reaching
into the services, and why the one part a stranger on the network can reach — the listener before a handshake completes — is kept as
small as §5.1 describes and is not bound at all unless remote access is on.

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
| `browser:watch`, `browser:unwatch` | The in-app browser (ARCHITECTURE §5.19a) is that same window, as pixels: a live picture of a Chrome signed in to the owner's sites, at up to 60 frames a second. It stays on the Mac. |
| `browser:setViewport`, `input`, `clipboard`, `navigate`, `openTab`, `closeTab`, `selectTab`, `setFollow`, `answer`, `activities` | The in-app browser's controls: typing, clicking, pasting, navigating and answering dialogs in pages signed in to the owner's sites, and the per-session activity feed. Reason shipped: "The in-app browser is used at your Mac: its pages are signed in to your sites." (`NEVER.browserControl`). The events that go with them — `browser.view`, `browser.frame`, `browser.cursor`, `browser.favicon` and `browser.activity` — are dropped in the coalescer as well, so no half of the feature can reach a device. That includes B9's activity: a session's tab count, the tool running and the page the agent is on stay on the Mac. A browser on the phone would be its own decision here, with its own capability — not a side effect of a desktop panel. |
| `conversations:saveAttachment` | It writes bytes the caller chose onto the Mac's disk, under a name derived from what the caller sent (ARCHITECTURE §5.12b): a phone that could reach it could plant files on the Mac. The phone's composer attaches project files by `@`-mention only, so it never needs it. The reason shipped to the phone: "Attaching a file writes it onto your Mac, so files are only attached at the Mac." |
| `conversations:taskOutput` | The raw tail of a background command's output (ARCHITECTURE §5.8): a dev server's log, which can print a secret. The phone draws no shells yet, so it has no use for it; when it does, it is classified then, as `files:read` and `agentTranscript` were. The reason shipped: "A background command's output is read at your Mac: the phone doesn't show it yet." (`NEVER.taskOutput`). |
| `routines:create`, `routines:update` | A routine is the Mac's own timer (§0). One created from a phone would keep firing after that device was revoked, with whatever permission mode it was given. |
| the whole `remote:*` group | **A stolen phone must never pair a second device or grant itself a capability.** |
| `computer:startHelper`, `installHelper`, `removeHelper`, `restartHelper`, `requestPermission`, `apps`, `icons`, `rules`, `setRule`, `auditLog`, `revealAuditLog` | Computer control (ARCHITECTURE §5.21) is set up, widened and audited only at the Mac: the helper — installing it in ~/Applications, removing it (which clears the permissions macOS gave it) — and its permission prompts, the standing per-app rules, the app list and the log. Reason shipped: "Computer control is set up and changed only at your Mac." (`NEVER.computerSetup`). `computer:getState`, `computer:stop` and `computer:revokeApp` are `allow` at no capability (2/s each): taking access away is always safe (a Stop from the phone, like the Mac's, holds what is queued: the interrupted turn never starts a new one, ARCHITECTURE §5.8). |
| `computer:testCapture` | A picture of the Mac's screen. Reason shipped: "Pictures of your Mac's screen never go to the phone." (`NEVER.computerPixels`). |
| `storage:scan`, `storage:remove` | The scan reads every profile MuxCode manages, which is materially wider than one session's footprint; the removal then unlinks files no MuxCode record claims, permanently. Both stay at the Mac, where every path can be seen first (§3.3). `storage:archived` is `allow` — see below. |
| the whole `windows:*` group (`popOut`, `dock`, `focus`, `showMain`, `list`, `stash`, `takeCarry`, `setEdited`, `setInterruptible`, `keepOpen`, `popOutProject`, `dockProject`, `focusProject`), `terminal:adopt` | Session and project windows (ARCHITECTURE §5.10): a session, or a whole project with its sessions, taken out of the main window into a macOS window of its own. Which window holds a session, where it opens, what it carries to the next one and which window takes over the terminals it left are the Mac's own screen, arranged at the Mac. Reason shipped: "Windows are arranged at your Mac: a phone never opens or moves them." (`NEVER.desktopWindows`). A phone reads and prompts a session the same way whichever window shows it, and its own terminals (`remote:` scope) are never parked, moved or taken over by a window, and their output reaches no window (ARCHITECTURE §5.10 **Who hears what**: a terminal's bytes go to the scope that holds it; the phone reads the event stream itself); it may open one for a session whichever window shows it (a window may not: only the session's host). A phone's archive (`allow`) or remove (`write`) of a session that is out in a window of its own closes that window, as the Mac's own archive does, giving nothing back to the main window (ARCHITECTURE §5.10 `closeFor`); so does its `projects:remove` of a project out in a window of its own (`closeForProject`). The events that go with them — `windows.changed`, `window.navigate`, `window.quitRefused` and `settings.changed` (one Mac window telling the others; a phone reads settings with `app:getInfo`) — are dropped in the coalescer. |

---

## 2. Wire protocol

**The link carries `MuxApi` and `MuxEvent` verbatim inside a thin envelope, narrowed by a policy table.** `IPC_CHANNELS` already
reduces the API to a list of `"<group>:<method>"` strings and `ipc/register.ts` is generic glue over it, so the phone becomes one
more owner of `handlersFor()`. Adding a desktop method makes it remotely callable for free, and the repo's `Exclude<IpcChannel, …>`
idiom turns "someone forgot the phone" into a `npm run typecheck` failure naming the channel.

The contract lives in `packages/protocol` (`@muxcode/protocol`, reached through the `@protocol` alias). It is pure TS with no
`node:*`, `electron` or `react-native` imports, asserted by a test, because the identical code runs in Electron main, in Hermes and in
the headless probe.

### 2.1 Frames

```ts
export const PROTOCOL_VERSION = 1;
export type Lane = 'ctrl' | 'rpc' | 'live' | 'bulk' | 'term' | 'blob';

type ClientFrame =
  | { t: 'hello'; v: number; device: { id; name; platform: 'ios' | 'android'; app: string } }
  | { t: 'req'; id: number; ch: IpcChannel; a: unknown[]; msgId?: string }   // msgId on every mutating call
  | { t: 'cancel'; id: number }
  | { t: 'sub'; focus: string | null; also?: string[]; cwds?: string[]; terminals?: string[]; agents?: string[]; lowData?: boolean }
  | { t: 'ack'; bytes: number } | { t: 'blobreq'; ref; offset; maxPx? }
  | { t: 'termattach'; terminalId: string } | { t: 'ping'; n: number } | { t: 'pong'; n: number };

type HostFrame =
  | { t: 'welcome'; v; appVersion; caps: RemoteCaps; capsUntil?: number; policy: PolicyView }
  | { t: 'res'; id: number; ok: true; v?: unknown } | { t: 'res'; id: number; ok: false; e: { message; code? } }
  | { t: 'ev'; seq: number; e: MuxEvent }
  | { t: 'items'; seq; conversationId; deltas: ItemDelta[]; reset?; removedIds?; earlier? }
  | { t: 'resync'; conversationId: string }
  | { t: 'blob'; ref; mediaType; total; offset; bytes; done }
  | { t: 'term'; terminalId; snapshot?; data? }
  | { t: 'bye'; reason: 'quit' | 'sleep' | 'revoked' | 'policy' | 'version'; message? }
  | { t: 'ping'; n: number } | { t: 'pong'; n: number };   // the heartbeat is symmetric: either side may ping, both answer

/** `append` is only ever emitted when the previously sent text is a prefix of the new text. */
type ItemDelta = { op: 'put'; item: ChatItem } | { op: 'append'; id: string; add: string };
```

That is the shape, not the exact field list: `packages/protocol/src/frames.ts` is the authority, and it is where a new field goes.

Argument and result types are **derived** from `MuxHandlers` (`ArgsOf<C>`, `ResultOf<C>`), never restated — a second schema is a
second thing to keep in step. The mobile client builds a real `MuxApi` from `IPC_CHANNELS` with a `Proxy`, the same shape as the
preload, so there is no per-method code on either side and mobile screens read like renderer screens.

Decode leniently, per `CLAUDE.md`: an unknown `t`, an unknown `MuxEvent.type`, an unknown field is ignored, never fatal. The version
is negotiated in `hello`; too old gets `bye{reason:'version'}` carrying text the app shows.

### 2.2 Transport and record layer

**The transport is a WebSocket server inside the desktop app** — `ws` on a `node:http` server in Electron main (§5.1). There is
nothing else to run, and nothing to deploy.

- **What it binds to.** One listener on all interfaces — `::` dual-stack, falling back to `0.0.0.0` where that is refused — so it
  answers on loopback, which is what the tests and the headless probe use, and on every LAN interface. A connection is refused **on
  the TCP accept** — before the HTTP parser reads a byte of it, and so before any handshake — unless its remote address is loopback,
  an RFC1918 private address (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`), or an IPv6 unique-local or link-local
  address (`fc00::/7`, `fe80::/10`); the same check runs again at the upgrade as a backstop. Nothing a refused peer sent is parsed or
  answered, not even a 404. That makes "LAN-only" true at the socket rather than only in prose: if the Mac ever sits on a public IP,
  the port is not an internet service. Tailscale's ranges, `100.64.0.0/10` and `fd7a:115c:a1e0::/48` (inside `fc00::/7`), are carved out of that
  list and refused unless the owner switches Tailscale on, and then only on this Mac's own Tailscale address (§5.6).
- **Refused browsers.** A WebSocket is exempt from the same-origin policy, so a page the owner opens could otherwise dial the port
  and read the connection-id prelude — a fingerprint that would let a drive-by page sweep the LAN for MuxCode. An upgrade carrying
  `Sec-Fetch-*` (forbidden headers, so script can neither forge nor remove them) is dropped. `Origin` is deliberately not the key:
  React Native's WebSocket sets one, and keying on it would refuse the phone.
- **The port.** Default **7845**, a plain app setting. If it is already taken the listener asks for it again for about two seconds —
  a quit-and-relaunch can find the previous instance still letting go of it — and only then binds an ephemeral port and shows the real
  one; Settings › Remote always displays `host:port` exactly as the phone will use it, and a pairing QR and the DNS-SD announcement
  (§5.1) always carry whatever is live. Never a privileged port, never UPnP or NAT-PMP, never a router change — a port opened to the
  internet by the app would quietly undo the paragraph above.
- **How the phone finds it.** The QR is the first path and carries host and port (§4.1). After that the Mac **announces itself** for
  as long as the listener is bound — DNS-SD service `_muxcode._tcp`, instance `MuxCode <id>` (§5.1) — and the phone looks for that id
  on every reconnect, so an address or a port that moved is the ordinary case rather than a reason to pair again. The id is derived
  from the Mac's static public key (`@protocol/discovery`), which the phone pinned at pairing, so a phone paired before discovery
  existed computes it with no new field in the QR and no new pairing. A typed `host:port` is the last resort, offered whenever a
  connection fails on a network where the Mac should be.
- **When the Mac's address changes** — a new DHCP lease, a different network, Ethernet instead of Wi-Fi, a port that fell back — every
  reconnect starts a browse for the Mac's id at the same moment it dials, and walks the candidates in order: the address that last
  worked in this run, the address the Mac was last seen at (the marker's hint, §4.4 — an address the owner types becomes the hint at
  once, so it is tried first), the paired address, then **every address the browse found** (a private or link-local IPv4 address only — the ranges the listener itself accepts; anything
  else a browse returns is never dialled), then the other addresses the record
  remembers. The browse ends 0.6 s after its first match, so a stale or forged announcement cannot hide the real one behind it, with at
  most four addresses, or after 4 s with nothing; a browse that has already answered when a known address fails goes ahead of the known
  addresses not yet tried, since a sighting from this second beats a guess from the last launch. None of that is a security decision:
  a browse result is exactly as untrusted as a typed address, every attempt fails closed unless the peer holds the pinned static key
  (§1.1), and a peer that answers a stale address with another key is one more failed candidate, not the end of the walk.

  Two closes do end the walk, and the second one only sometimes. A version mismatch always does. A **4403** — the close that makes the
  phone wipe its key (§4.3) — is unauthenticated, because the Mac sends it before any sealed frame exists, so it is believed only from
  the phone's **own** addresses: the one it was paired at and any the owner typed. From anything else — a browse result, or a hint that
  only ever came from one — it reads as "could not be verified" and the walk goes on, because anything on the network can announce any
  name and discovery must not widen who can un-pair a phone. The address that last answered stays a hint to dial first and never
  becomes one of the phone's own: otherwise a relay that once answered there would be believed the next time. On a connection that is
  **already live**, revocation arrives as a sealed `bye{reason:'revoked'}`, which the Mac always sends before it closes (§4.3), so a
  bare 4403 on a live socket, with no `bye`, is read as a dropped connection and retried. The cost of all of this is one sentence: a
  phone revoked at a Mac that has also moved reads "could not be verified — pair again", which is the right next step anyway.

  An address that worked becomes the marker's hint, with no biometric prompt. The phone also tries again **the moment its own network
  changes** — a fresh chance, not the next rung of the backoff — and probes a live socket at once rather than waiting out the
  heartbeat, because a socket on a network the phone has just left can look open for tens of seconds. The Mac watches for interface
  changes and re-renders the pairing QR while it is on screen. The advice the UI gives the owner is still one line: give the Mac a
  reserved DHCP lease and the address stops moving.
- **Heartbeat and idle.** A WebSocket ping every 20 s, plus an **application-level `ping`/`pong` every 25 s inside the encrypted
  channel**. The app-level one is not redundant: it is what detects a peer that holds the socket open while frames stop arriving — a
  proxy on a hostile AP, or a wedged radio. The Mac closes an idle socket after 60 s of silence with 4408, so the close code is ours
  and diagnosable. There is no 55-second router to design around; that constraint left with the relay.
- **Close codes are the Mac's own**: 4401 handshake failed or pairing not open, 4403 unknown or revoked key, 4408 idle, 4413 frame too
  large, 4429 rate-limited. There is deliberately no `4404 peer absent` and no `peer_online` hint, because there is no third party to
  ask — and what replaces them is most of the way there: a connect that fails **instantly** was turned away before it crossed the
  network (the Mac not listening, no route off the phone, or the phone's own platform refusing the socket — §5.3) and one that fails
  **slowly** was never answered at all. The phone has no errno to narrow the first group with, so it names those possibilities rather
  than picking one. §9 says how the UI words the states.
- **Limits at the listener**: a 160 KB frame cap (the largest legitimate frame is a 64 KB blob chunk), 8 paired devices, 2 sockets per
  device so a reconnect may overlap a dying socket but a third is refused, 20 connections/min and 5 pairing attempts/min per source
  address, plus the per-channel token buckets of §2.3. Before any of those can be spent there is the socket itself: at most **32**
  open at once (twice the 16 that 8 devices x 2 sockets allows) and **5 s** to produce an upgrade request, checked every second, so a
  peer that connects and says nothing cannot hold file descriptors in Electron main. A peer filling those 32 is denial of service,
  which §1.1 already accepts; what the cap removes is the unbounded case.
- **Limits on serving a blob**: a `blobreq` is a few dozen bytes and turns into a file read of up to 8 MB, and one image is fetched
  64 KB at a time, so the bytes behind a ref are cached for the life of the connection (one read per image, not one per chunk), at
  most two reads run at once, and cache misses come out of a token bucket. Over budget is served as "cannot serve this ref" — what an
  unknown ref already is on the wire — so there is no new frame and no new close code for it.

The record layer is unchanged: `[1B version][1B flags: deflate | lane][8B BE counter][ciphertext‖tag]`, with the 10-byte header as
AAD. The plaintext is `JSON.stringify` then `deflateRaw` (`fflate`, which runs in Node and Hermes) above 1 KB — compression has to
happen before sealing, because sealed bytes do not compress, so `permessage-deflate` is disabled on the socket and compression lives
above the cipher. The header counter must equal the expected cipher counter; a gap or a repeat tears the connection down before any
AEAD work, which doubles as replay defence. Any decryption failure, counter gap or reorder is an immediate teardown with no detail on
the wire.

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
  `continueOn`, `create`, `archive`, `git:commit` and `files:write`, because the socket dies exactly when the Wi-Fi flakes right
  after a send. Without it, a retry double-sends or double-answers a permission.
- Limits on the Mac: 8 in-flight requests per device, and per-channel token buckets (`conversations:send` 3/s, `files:search` 5/s,
  `git:diff` 10/s) so a buggy phone cannot wedge the app.

### 2.4 The event pipeline

`SessionManager` already coalesces `session.items` at `STREAM_FLUSH_MS` (33 ms) and that cadence is untouched. A per-device pipeline sits between
`services.onEvent` and the socket:

1. **Filter.** Drop `menu` (meaningless remotely), `session.open` and `routines.open` (a notification clicked on the Mac is the Mac's own
   navigation), `login.changed` (it carries a sign-in URL the phone may never act on), the in-app browser's `browser.view`,
   `browser.frame`, `browser.cursor`, `browser.favicon` and `browser.activity` (§1.4: pixels and state of pages signed in to the owner's
   sites, and the site the agent is on), and the session windows' `windows.changed`, `window.navigate`, `window.quitRefused` and
   `settings.changed` (§1.4: the Mac's own window arrangement). Scope
   `terminal.*` to ids this device opened, `session.items` / `session.background` to the focused conversation plus one previous,
   `git.changed` to the cwds this device watches, and `session.agentActivity` (ARCHITECTURE §5.8e) to the conversations the device names in
   `sub.agents` — and never in low-data mode. Being focused on a conversation is not enough: a Mac window watching its agents would otherwise
   push up to four events a second of code previews at a phone that asked for none. A phone that wants them calls
   `conversations:watchAgents` **and** lists the conversation in `agents`, the way `git.watch` pairs with `cwds`. What it gets is
   `projectAgentActivity`'s copy (`@protocol/project`), for the events and for the `watchAgents` reply alike: **never a page picture**
   (a WebFetch monitor's `snapshot`, a `muxcode-image://snapshot/…` URL of a page the Mac loaded on its own) **and never a file's lines**
   (a Read monitor's `content`, read from the Mac's disk; ARCHITECTURE §5.8f). The URL, the prompt, the result's text, the search results
   and the read's path and range stay. Always send `session.state` (small, and it drives every badge and the Inbox), `notice` (with
   the `conversationId` of the session it is about, when it is about one: ARCHITECTURE §5.8; a phone may ignore it),
   `summaries.changed`, `conversation.updated`, and the list events. A summary carries what a phone with nothing focused must still hear
   of a session it is not streaming — its background time limit too (`SessionSummary.backgroundLimit`: a command about 5 minutes from
   its estimated stop, or stopped at it; ARCHITECTURE §2, §5.8; TF 5.8), which is how the Inbox deck learns of it (§7.1).
2. **Coalesce.** A keyed pending map drained by **two clocks, one per urgency**, because the traffic has two urgencies and they do not
   line up with the focus.
   - The **`live`** lane — `session.state`, `summaries.changed`, `usage.changed`, `notice`, `conversation.updated`, the list events —
     flushes at `FLUSH_LIVE_MS` (125 ms) **whatever the phone has on screen**, and `ctrl`/`rpc` ride the same clock so a `resync` never
     waits behind the transcript it invalidates.
   - The **`bulk`** and **`term`** lanes — transcript items and pty bytes — flush at 125 ms on the focused conversation, 1 s elsewhere,
     and not at all while the app reports itself backgrounded (only `ctrl` and `live` continue).

   This was one timer for the whole device, chosen by whether any conversation was focused, and that was wrong about which traffic the
   slow cadence was catching. `summaries.changed` *is* the badge-and-list frame, and the one screen with nothing focused is the one
   screen where the owner is watching status — so a phone on the Sessions list got the slowest cadence in the pipeline at exactly the
   wrong moment: 1 s here on top of `SUMMARIES_DEBOUNCE_MS` on the Mac, ~1.5 s for a lone status change, as the typical case and not a
   tail. It is now ~130 ms, measured on the wire in `tests/integration/remote/stream.test.ts`.

   The live lane is safe to release early on both counts that matter: it is already exempt from the send window (`RESERVED_LANES`), so
   nothing it sends was waiting on credit; and **every event on it is rate-limited where it is produced** — `summaries.changed` by
   `SUMMARIES_DEBOUNCE_MS`, `usage.changed` by its own emit throttle, `session.state` at lifecycle boundaries — so a shorter window
   cannot make anything arrive oftener, only sooner. An event that is not throttled at its source does not belong on this lane. The
   time-limit timer (ARCHITECTURE §5.8 summaries) is not a new source: at a background command's soon edge it asks for the same
   debounced recompute, and an identical summary array is never sent.

   Queue depth applies `FLUSH_BACKOFF_MS` (500 ms) as a **floor on the interval, never a replacement**. As a replacement it was a
   speed-up for the screen that mattered: against the 1 s a list-watching phone used to get, the branch named "backoff" was the fastest
   cadence such a phone could obtain. (There is still no round-trip-time measurement anywhere; the back-off is queue depth alone.)

   Neither clock is armed unless its own lanes have something pending, so an idle link schedules nothing and wakes no radio.

   **The greeting snapshot.** Straight after `welcome` the Mac sends one live-lane reading of the four lists — `accounts.changed`,
   `projects.changed`, `usage.changed`, `summaries.changed` — through the ordinary pipeline. A cold sync is still the phone's own first
   move; this is the floor under it. Every list screen is a projection of *change* events, so a phone whose cold sync did not run shows
   nothing at all against a Mac that is merely quiet, and no cadence makes an event that was never sent arrive sooner. A snapshot is
   dropped if a real event of that type has already been queued for this connection: `projects:summaries` awaits a real `git status`
   and can resolve after a change that happened while it ran, and the live lane replaces by type, so an unguarded snapshot would
   overwrite the newer reading with its own older one.
   `session.items` merges by item id, `removedIds` fold in first and never reorder, and a `reset` is a barrier that discards pending
   items. `terminal.data` for one terminal is concatenated, and the merged frame carries the **later** chunk's `offset` (the end of the
   output it holds, ARCHITECTURE §4), never the first's: nothing on the phone reads the field yet, but a reader that skips what a
   snapshot already holds must never skip bytes a merge added. A flush drains only the lanes it was asked for and leaves the rest pending, so releasing the live lane early cannot disturb a
   merged transcript or re-trip its overflow test.
3. **Delta-encode, with a prefix guard.** A streaming `assistant_text` resends its whole text each flush, which is quadratic in bytes
   even on a fast link and quadratic in the phone's own JSON work. Per connection, remember the last text sent per item and emit
   `{op:'append'}` **only when the previous text is a `startsWith` prefix of the new one**; otherwise send the whole item. That guard
   is load-bearing, not caution: the reducer rewrites item text wholesale in several places and `withoutStreaming` changes an item's
   shape. The transport re-expands deltas into an ordinary `session.items` event **before app code sees it**, with a test that the
   expansion is byte-identical, so compression can never leak upward into a second contract.
4. **Project.** An unprojected `conversations.open` really is megabytes (`MAX_TOOL_RESULT_CHARS` is 200 KB and
   `MAX_STRUCTURED_CHARS` 64 KB in `transcript/reducer.ts`, `HISTORY_PAGE_ITEMS` is 300). For the wire: trim `result.text` to 8 KB, drop `structured` above 4 KB, trim `thinking` to 8 KB,
   each with its `truncated` flag, keeping the full bytes behind a `muxblob://<sha256>` ref fetched on tap. Only touched items are
   cloned; the desktop's own items are never mutated.
5. **Blobs.** `ToolResultImage.src` is rewritten from the content-addressed `TOOL_IMAGE_SCHEME` (`muxcode-image://`) to
   `muxblob://<sha>`, served from `ToolImageStore.fileFor()` through `ElectronBindings.imageThumbnail` (max 1024 px, JPEG q70) in
   64 KB chunks, and refused above `TOOL_IMAGE_MAX_BYTES` (8 MB). A Claude-in-Chrome screenshot becomes tens of kilobytes instead of
   megabytes, and because the ref is a content hash the phone caches it forever with no revalidation — **except `muxcode-computer`
   screenshots, which are removed before projection: the phone never receives a picture of the Mac's screen, at any capability**
   (ARCHITECTURE §5.21). `projectItem` drops the images of every computer tool result (a nested agent's too) before any ref is made, so
   no `muxblob://` for one is ever registered or served; a browser screenshot beside it still travels. `conversations:agentTranscript`
   replies go through the same projection. `computer.state` (the helper, permissions, the lock) is dropped by the filter; a session's own
   `LiveSessionState.computer` (grants, the action line, no pixels) travels in `session.state`, which is what a phone's Stop needs.

### 2.5 Backpressure and resumption

Credit-based, with a priority reserve. Unacked bytes are tracked (the phone acks every ~64 KB or 250 ms) against a 256 KB window.
When it fills, lanes yield in order: **`blob`, then `term`** (which switches from deltas to one screen snapshot), **then `bulk`**.
`ctrl`, `rpc` and `live` hold a 16 KB reserve and **never** yield, because a permission request and its answer queueing behind
transcript bytes is exactly what makes approving a command feel unsafe. If a merged queue still exceeds its cap, or `bulk` stalls for
more than 10 s, the Mac emits `{t:'resync', conversationId}` and the phone calls `conversations.open`, which is always authoritative.
On a LAN the window rarely fills, so the machinery earns its place elsewhere: the phone's own decode, layout and battery are the
binding constraint now, not bandwidth (§9), and Phase 2 measures which.

**Resumption is resync-always: there is no replay buffer, on either side.** A ring buffer's only win is avoiding a refetch after a
lock-screen blip, and it costs correctness, because append-deltas are per-connection state and replaying them into a fresh connection
corrupts the transcript. Instead: handshake → `hello` → `welcome` → the phone renders its encrypted cache (not built yet) immediately under "Last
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
Exposing `MuxApi` this directly is safe for the reason §5.10 of `ARCHITECTURE.md` already gives: the renderer is treated as an
untrusted input source, and the phone is the same class of caller with a *narrower* policy — not a new class of risk.

### 3.2 The four capabilities

All default **off**. A device is paired into read-plus-prompt and nothing more.

| Cap | Unlocks | Why it is its own bit |
|---|---|---|
| `write` | `files:write`, `files:create`, `files:rename`, `files:remove`, `git:commit`, `git:removeWorktree`, `conversations:remove` (record only, through the `removeOptions` guard), `projects:add`, `projects:remove`, `projects:clone`, `browser:removeProfile` | Changing files and history from a phone is a normal want; it should not drag a shell along with it. |
| `shell` | `terminal:open`, and `write`/`resize`/`close` through the `terminalOwned` guard | A remote shell is the single most dangerous thing here, and the one most people will never need. |
| `bypass` | reached only through the `permissionMode` guard | Bypass skips the question that makes every other control meaningful. |
| `rules` | reached only through the `permissionAnswer` and `settingsPatch` guards | "Always allow" writes a lasting rule into an account's profile. A privilege, not a UI affordance. It unlocks nothing on a request Claude Code asks about every time (§3.3). |

Splitting a single `elevate` bit into four is the point: one bit forces "I want to commit from my phone" to also mean "I want a
remote shell", which is exactly the pressure that makes people leave it switched on.

**Two controls, two channels.** The Thinking sheet offers the levels and, separately, an Ultracode switch (DESIGN §6.17); the wire keeps
the two settings the Mac keeps. A level (or the model's default) sends `conversations:setEffort` only and never touches ultracode; the switch
sends `conversations:setUltracode` only and never touches the level. Both entries are `allow`, so nothing here changes the table or the four
capabilities; what it changes is how a refusal is shown: the level rows are greyed with the **effort** channel's reason and the switch with the
**ultracode** channel's, so the sentence on the row is the one that actually applies (§9).
A **typed `/effort`** goes through `session/controls.effortPickSteps`, the planner the sheet uses: a level is the same single `setEffort`, and
`/effort ultracode` is the one pick of two calls, `setEffort('xhigh')` then `setUltracode(true)` (skipped when ultracode is already on). A device
without the ultracode capability is refused by the Mac and the refusal is shown as a notice — the typed form cannot grey a control in advance the
way the sheet does. The sheet is also told what the CLI *applied*: `live.ultracode.applied` goes to `EffortSheet` beside `live.effort.applied`, and
to the thinking chip. The switch, the chip and the skip above read that value (`controls.ultracodeNow`: the applied flag when the Mac reports one,
else `Conversation.ultracode`), as the Mac does. The two differ after a model change: the owner's settings file can run ultracode the conversation
never stored, and a model that cannot run it takes the owner's own off while the preference stays stored (ARCHITECTURE §5.8).

### 3.3 Guards

Eight guards, all pure argument validation in `packages/protocol/src/guards.ts`, because a rule keyed only by channel cannot
discriminate by argument:

- **`permissionAnswer`** (`conversations:respondPermission`) — a deny, or an allow with no `updatedPermissions`, is free. With
  `updatedPermissions`, an entry whose canonical JSON is in `EXIT_PLAN_MODE_ANSWERS` is free, because those are a session-scoped
  `setMode` and never a profile write. Any other entry needs `rules`. The handler still runs
  `matchingPermissionSuggestions` / `matchingExitPlanModeSuggestions`, so the phone gains nothing by lying. This is the sharpest
  control in the design. The guard cannot see the request, so one rule lives only in the handler: on a request Claude Code marked
  `suppress_always_allow_rule` (TF 5.5) main keeps no suggestions and refuses every `updatedPermissions` — the session-scoped `setMode`
  the guard lets through for free included, an ExitPlanMode approval's two answers excepted — with "Claude Code asks about this every
  time, so it can only be allowed once." (`HANDLER_ERROR`), at every capability, from a window and a phone alike. **Computer control's
  card** (ARCHITECTURE §5.21) is answered with a `muxcodeComputerGrant` entry: until the phone's `computer` capability exists (the plan's
  Phase E), every such entry is refused `REMOTE_DENIED` ("Letting Claude use an app on your Mac is only given at your Mac."), at every
  capability; mixed with any other entry it is `BAD_ARGS`. Denying the card is free.
  Main holds a `remote:` owner to `see` on its own, whatever the guard says.
- **`computerSwitch`** (`conversations:setComputer`) — turning computer control **off** for a session is free (it also takes the
  session's grants back) and the call is dispatched with the id and `false` only; turning it **on** is refused at every capability
  ("Turning computer control on is done at your Mac."); the phone's capability may relax this later.
- **`permissionMode`** (`conversations:setPermissionMode`) — `bypassPermissions` needs the `bypass` cap **and** the existing
  `settings.allowBypassPermissions`; both gates, no new settings key. `dontAsk` maps to *deny* at runtime, so it increases safety and
  is free. `default`, `acceptEdits`, `plan` and `auto` are free. Entering bypass briefly buys nothing lasting in computer control: what
  bypass mode granted a session there is taken back the moment the session leaves it (ARCHITECTURE §5.21), so switching back to a normal
  mode brings MuxCode's cards back.
- **`settingsPatch`** (`app:updateSettings`) — a field allowlist. Free: `theme`, `uiScale`, `warnThresholdPct`, `idlePollMinutes`,
  `defaultPermissionMode`, `defaultEffort`, `claudeInChrome`, `defaultBrowserProfileId`, `rightPanelOpen`, `offerShellAliases`,
  `defaultAccountId`, `agentsView`, `graphMouseWheel` — every one of them cosmetic or a preference, and instantly reversible at the Mac. Needs `rules`:
  `allowBypassPermissions`, `bypassConfirmed`, `confirmCrossOrgSwitch`. **Never, at any capability** (nineteen fields): `claudeBinary`,
  `customBinaryPath`, `newAccountDirPrefix`, `worktreesRoot`, `reposRoots`, `onboardingComplete`, Grok's `grokBinary`,
  `customGrokBinaryPath` and `newGrokAccountDirPrefix`, Copilot's `copilotBinary`, `customCopilotBinaryPath` and
  `newCopilotAccountDirPrefix`, and Codex's `codexBinary`, `customCodexBinaryPath` and `newCodexAccountDirPrefix` (ARCHITECTURE §2e, §2f) — those decide which binary runs and where files land; `computerControl`, `computerNewSessions` and `computerSetupDone`, because computer control is switched on and set up
  only at the Mac (ARCHITECTURE §5.21); `notifications`, because notifications are how the Mac gets the owner's attention while they are away from it, and a
  phone that could silence them — or turn them all on at 3 a.m. — would be deciding what the owner hears in a room it is not in;
  `agentPageSnapshots`, because it decides whether the Mac loads web pages on its own (ARCHITECTURE §5.8f), and a phone never shows the
  pictures, so it has no reason to switch it; and
  the listener's own three, `remoteEnabled`, `remotePort` and `remoteTailscale`, because a device that could patch the port could move the listener out from
  under the owner and one that could patch the switch could keep it bound (they are also `remote:*` channels, and §1.4 puts that whole
  group out of reach). Those three lists cover every field of `AppSettings` as it stands: an `Exclude<>` check in `guards.ts` fails
  `npm run typecheck` until a new field is put in one of them, and an unlisted field is refused at runtime as well.
- **`terminalOwned`** (`terminal:write`, `resize`, `close`) — the id must be in this device's scope. This closes a real gap: only
  `terminal:open` and `close` touch `scope.terminals` today. Ids are `term-<uuid>` so it is not practically exploitable from the
  renderer, but the remote path makes the check explicit. The handlers now make the same check for every caller (ARCHITECTURE §5.10
  Per window: only the scope that holds a terminal types into it, sizes it or closes it, and anyone else gets a silent no-op), so a
  window cannot type into a phone's shell either; for a phone the guard still answers first, with `NOT_OWNER`.
- **`pageLimit`** (`conversations:open`, `loadEarlier`, `agentTranscript`) — clamp `limit` to 300 for remote callers.
- **`removeOptions`** (`conversations:remove`) — the call is dispatched with the session id and nothing else; **any** second argument is
  refused, an empty object included. `conversations:remove` once meant one thing, "drop the app's record", and that is the button a
  paired phone already has. It now also takes `RemoveConversationOptions`, which deletes every segment's transcript and destroys an
  app-created worktree with whatever uncommitted work is in it. Letting that ride in on the existing channel would silently change what
  a button on someone's phone does, which is the one thing a capability cannot make safe: the owner armed `write` for the old meaning.
  So deleting a session's files stays at the Mac, and the phone keeps exactly the removal it was paired into. The guard is written against
  the *presence* of a second argument, not its shape, so widening `RemoveConversationOptions` (the worktree option now carries the lists
  the owner reviewed) cannot open a hole in it.
  `conversations:previewRemove` is `allow`: reading what a removal *would* destroy deletes nothing, and a phone that shows the session
  list should be able to say what removing one would cost.

  **Clearing the context.** `conversations:clearContext` is `allow` (with `SLOW_TIMEOUT_MS`, since it stops a process and spawns another).
  It is `conversations:continueOn` — already `allow` — minus every extra: the same account, the same config dir, the same cwd, the
  conversation's own model and effort, the same permission mode through `spawnPermissionMode`, which preserves bypass and cannot grant
  it. A phone that can hand a session to a *different* account, discarding its context and spending a second account's allowance, is not
  newly empowered by one that cannot even change account. Not `cap: 'write'`: §3.2 scopes `write` to changing files and history, and a
  clear unlinks nothing and drops no record — the previous segment stays in the store, its transcript stays on disk, and the seam names
  itself in the transcript the phone is already reading. Archived sessions refuse with `ARCHIVED_MESSAGE`, so a phone cannot start a CLI
  process for a session that appears in no list on the Mac.

  **Stopping background work.** `conversations:stopBackgroundTask` is `allow` at no capability, beside `conversations:interrupt`. Since
  every `initialize` declares `perTaskStopAffordance` (TF 5.8), the phone's composer Stop stops the turn alone, and this channel is the
  only way a phone ends a sub-agent, a workflow or a background command: one `stop_task` for one task of a live chat session, which
  ends work, starts nothing, writes no file and drops no record — a workflow can be resumed later, and finished work is kept. A
  capability would put the brake behind a grant the owner has to walk to the Mac for, which is the wrong way round. What a stolen phone
  gains is the interrupt it already had, task by task (§1.2). The handler is the Mac's own (`SessionManager.stopBackgroundTask`): it
  refuses with no live process, so a terminal's or an external session's work is stopped there, with `/tasks`. The phone holds every
  stop rather than tapping it (§3.4), and a background command's output stays `never` (`conversations:taskOutput`, §1.4): a phone may
  stop a command it cannot read.

  **Archive, and the way back.** `conversations:archive` is `allow`, and so is its inverse `conversations:unarchive`: it clears two keys on
  a record, starts nothing, and touches nothing on disk, so it is strictly less consequential than the archive the phone already has.
  `storage:archived` is `allow` too, and for a reason that is about the phone rather than about the read: archiving hides a session from
  every other list, so a device that can archive one and cannot list the archived ones **owns a one-way door**. That is the shape of bug
  this whole section exists to prevent, so the three travel together.

  Archiving also now makes a session **read-only** on the Mac (`send`, `scheduleResumeAtReset` and `continueOn` refuse with
  `ARCHIVED_MESSAGE`), which closes a real hole: a paired phone could prompt a session that appeared in no list on this Mac. A phone build
  that predates this will see its composer refuse with that sentence until the session is restored, which is the correct answer rather than
  a regression — and it has Restore to hand.

**A capability gates what streams, not only what is called.** A subscription names terminals; it does not grant them. Terminal frames
reach a device only while its `shell` capability is armed, read per event rather than captured at subscribe time — so switching
Terminals off in Settings, or the eight hours simply lapsing, stops the bytes on the next one. Without it the pty stays alive (only
the owner grace kills it) and keeps printing to a phone the owner has already disarmed. The attached list is bounded for the same
reason a subscription is not a grant: the ids in it are the device's wish, not the Mac's record.

### 3.4 Arming, expiry, and the two gates

A sensitive action passes **two** gates, and they are not the same kind of thing:

1. **The Mac-side capability.** Armed only at the Mac, in Settings › Remote, per device, behind a fresh local unlock. It
   **auto-expires 8 hours** after arming (`capsUntil`, shown to the phone as a countdown). The first `shell` or `bypass` use of a
   connection raises a Mac-side `notice` and an `ActivityEntry`.
2. **The phone's biometric prompt.** `expo-local-authentication` on cold start, after five minutes backgrounded, and before any
   capability-gated action. Plus typing `BYPASS` to enter bypass mode, and hold-to-allow on a dangerous call with the full,
   never-truncated command visible — and on a request Claude Code marked `default_to_no` (TF 5.5), which its own dialog will not let
   one key approve. That hold is the phone's alone: main cannot tell a hold from a tap, so a phone built before it allows such a request
   with one tap. Its "Always allow" is gone all the same, because main strips the suggestions and refuses the answer.

Gate 1 is the security boundary. Gate 2 is convenience and a speed bump against a shoulder-surfer with a found phone. Do not let the
UI or the docs imply otherwise.

---

## 4. Pairing and revocation

### 4.1 Pairing

Crypto is named Noise patterns in pure TypeScript over `@noble/{curves,ciphers,hashes}` — X25519, ChaCha20-Poly1305, HKDF-SHA256 —
with entropy as an injected seam (`node:crypto` on the Mac, `expo-crypto` on the phone) so the package stays node-free. Pinned
against the published Noise test vectors as fixtures. No libsodium, no native module, and **no post-quantum layer in v1**: a recorder
sitting on the network and archiving ciphertext today, plus a future quantum attacker, could read old transcripts. Mixing in an
ML-KEM-768 pre-shared key is a small later change; it is a named risk, not a v1 requirement (§9).

**Pair with `Noise_XXpsk0_25519_ChaChaPoly_SHA256`.** The Mac shows a QR of about 150 characters:

```
muxcode://pair?v=1&h=<host>&p=<port>&s=<mac static X25519 pub>&k=<psk>
```

`h` is the address the Mac is reachable at on this network — an IPv4 literal, or its mDNS name when it has one — and `p` is the live
port, whatever §2.2 actually bound. `v` is the protocol version, so an old phone fails with a sentence rather than a handshake error.
`s` is the Mac's **public** static key, which the phone pins forever and which every later connection is authenticated against; it is
the reason the address in `h` need not be trusted (§1.1). `k` is the pairing pre-shared key.

A pairing attempt is **one at a time, 90 seconds, single use** — a window on the Mac's own listener, where the relay design had a
rendezvous slot. A socket that asks to pair while no attempt is open is closed 4401, which also means the pairing path does not exist
for a stranger unless the owner is standing at the Mac with the dialog open. The `psk` is fresh per attempt and destroyed when the
attempt completes or expires — **it is never persisted by either side and never reused**, with one path worth naming: the Mac's dialog can copy the whole invite to the clipboard for an owner whose camera will not read the code, and macOS's general pasteboard is readable by every app on the Mac, is written to disk by clipboard managers, and syncs to the owner's other devices under Universal Clipboard. The exposure is bounded — the psk is single-use and dies with the 90 s window, and the static key it sits beside is public — but it is a persistence path and §4.1 should not pretend otherwise; reconnect authentication comes from the pinned static keys,
not from a long-lived shared secret. The QR carries no private key, no token and no session data.

Scan → connect to `h:p` → the first byte says `pair` → XXpsk0, with the psk mixed at message 0 so both sides are authenticated from
the first byte even against an on-path attacker → the phone aborts if the Mac's static key differs from the scanned one → both derive
`sas = decimal6(HKDF(handshakeHash, "muxcode/remote/sas/v1"))`. The phone **displays** six digits; the Mac shows the device name,
platform and **the address it connected from** — which is what a LAN gives us in place of the relay's observed region — and asks the
owner to **type** them, then press Confirm. Typing beats compare-and-tap because it defeats confirming without looking. Only then is
the device written to the registry and granted read and prompt with **no capabilities**. Nothing is handed back but the `welcome`:
there is no device token to mint and, because there is no push (§6), no `pushKey` to derive. Pairing writes an `ActivityEntry` and
raises a desktop notification. The sheet says: do not show this code on a screen share, and do not pair on a network you do not
control.

**Reconnect with `Noise_IK_25519_ChaChaPoly_SHA256`, every time.** One round trip, mutually authenticated, forward secret through
fresh ephemerals. IK rather than KK because the phone's static key travels *encrypted* inside message 1: there is no device lookup
before authentication, and an observer on the network cannot tell which device is calling. The prologue is
`"muxcode/remote/v1" ‖ PROTOCOL_VERSION ‖ connId`, where `connId` is 16 random bytes the **Mac** sends as the first thing on an
accepted socket. It costs one short write and it binds the handshake to this connection, so handshake bytes captured on one socket
cannot be replayed onto another. The Mac accepts only a static key that is in the registry and not revoked; unknown and revoked fail
identically, with no distinguishing error, and close 4403. Message 1's payload carries only `{v, deviceId, appVersion}` and never a
secret, since IK's first payload has weak forward secrecy. There is deliberately **no stored per-device handshake counter**:
freshness comes from the connection's ephemerals and from `connId`, and a stored integer would brick a restored phone.

### 4.2 If someone photographs the QR

On a LAN this is at once a **narrower** risk and a **closer** one, and both halves are worth saying. Narrower: the attacker must be on
the same network to reach the listener at all, and within the same 90 seconds, where a relay slot was claimable from anywhere on the
internet. Closer: the people who can photograph a screen in the owner's room are mostly the people already on the owner's Wi-Fi.

What the photograph gives them is host, port, the Mac's public key and the psk. **The psk no longer buys much** — its job was to make
the handshake unreachable by anyone who had not scanned, and "unreachable" now excludes only the rest of the internet. So the control
is the SAS, and it is worth stating exactly what it buys: **it converts "whoever reached the listener first with the psk" into "the
device the owner is holding".** Nothing else in the pairing flow distinguishes those two.

In practice: they can drive XXpsk0 to completion, and then they stall, because the Mac enrols nobody until the owner types six digits
the attacker cannot see. If they win the race, the Mac shows *their* six digits while the owner's phone shows different ones: the
mismatch is visible, the owner rejects, the attempt burns, the attacker's static key is discarded, and the owner has learned that
someone on their network is watching — which is worth knowing for reasons well beyond MuxCode. If they lose the race, the attempt was
single use and is already spent.

### 4.3 Revocation

Settings › Remote › device › **Revoke** deletes the static key from the registry, closes the live socket with `bye{reason:'revoked'}`
(4403), and writes an `ActivityEntry`. There is no token to tell anyone to drop, no server-side list, no certificate revocation list
and no expiry to wait out: the next IK handshake fails because the key is gone, at the Mac, which is where enforcement was always
meant to live. The phone wipes its secure store and its cache on that close — on a live connection only when the sealed `bye{reason:'revoked'}`
came first, and before a session exists only from an address the phone was paired at or the owner typed, because a bare close code is
unauthenticated and anything on the network can send one (§2.2). Also provided: "Revoke all", a master **Remote
access off** switch — which unbinds the listening socket entirely, so the feature stops existing on the network rather than merely
refusing — and an automatic revoke after 30 days with no handshake.

### 4.4 Key storage

- **Mac.** The static private key and the device registry go through `ElectronBindings.encryptSecret` (`safeStorage`,
  login-keychain-backed) into `<userData>/remote/identity.enc` and `devices.enc`, mode 0600 inside a 0700 directory.
  **Deliberately no `security` CLI, no `-w`/`-g`, no keychain read**: `CLAUDE.md` keeps keychain access attribute-only, and macOS
  here protects only *our own* blob, never Claude's items. Losing that blob — a new Mac, a keychain reset, a Migration Assistant
  move — forces every device to re-pair with physical access to the Mac, and the UI has to say so rather than showing a mysterious
  authentication failure. A blob that is there and will not decrypt is never overwritten, and it is only set aside once its
  replacement has been **encrypted**: renamed to `<name>.unreadable-<epoch ms>` and the new one written, with the warning raised
  whether or not the device registry survived, since a registry under the same key usually did not. If nothing can be encrypted right
  now — a locked keychain, or the Safe Storage prompt refused — the read failure is the keychain's, not the blob's: both files stay
  exactly where they are, the listener stays down with "Remote control could not unlock its key on this Mac. Paired phones keep their
  pairing; try again once the Mac is unlocked.", and the next switch-on or wake tries again. Setting a good key aside then would have
  turned a locked keychain into every phone pairing again.
- **Phone.** Static private key, the pinned Mac static key, and the paired host and port in `expo-secure-store`
  (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, `requireAuthentication: true`). Never `AsyncStorage`. The address is not a secret, but it is kept
  beside the key so the two cannot be edited apart. **Where the Mac was last seen** is the one exception, and it lives in the
  unprotected marker beside the record (`seen`, a `host:port`): writing the protected record is a Face ID or fingerprint prompt on
  both platforms, a Mac that moves would turn every reconnect into one, and the Mac now announces that same address to the whole
  network over DNS-SD (§5.1), so it is not worth a prompt to keep. It is a dialling hint and nothing more — the trust stays in the
  pinned key inside the protected record (§1.1). The offline cache (not built yet) is sealed with XChaCha20-Poly1305 under a key held in the secure
  store, so a device backup or a filesystem extraction yields nothing.

---

## 5. The LAN transport

### 5.1 The listener

`apps/desktop/src/main/remote/server.ts`: `ws` on a `node:http` server inside Electron main, no framework, on the order of 200 lines.
It is not bound at all unless remote access is on; it is bound and unbound with that switch, closed with `bye{reason:'quit'}` once a
quit can no longer be called off (the first `will-quit`, after every window has closed: `ARCHITECTURE.md` §5.10), and closed with
`bye{reason:'sleep'}` on `powerMonitor 'suspend'`.

The pre-handshake surface is deliberately tiny, because §1.1 and §1.3 put it in reach of anything on the network: check the remote
address against the allowed ranges (§2.2) → write `connId` → read one byte of mode (`pair` or `reconnect`) → read one
fixed-length handshake message → sealed frames only, from then on. No path routing, no query-string parsing, no JSON decoded before
the first sealed frame, and nothing a stranger sent is ever logged (§5.5). The upgrade path is `/` and carries no identifier: the
relay design had that rule because a platform router logs paths, and it survives here for a different reason — a LAN observer reads
the upgrade in the clear.

What that buys, negatively, is most of the old §5: **no server to run, nothing to deploy, no dyno to cycle, no registration
endpoint, no token to mint or rotate, no per-token rate limiting, no idle router to dodge, no ephemeral filesystem to design around,
no third party holding anything, and no monthly cost.** What is left is a socket and the crypto above it.

**The announcement.** While the listener is bound, and only then, the Mac announces it over DNS-SD so a paired phone can find it
again after its address or port moves (§2.2): service `_muxcode._tcp`, instance `MuxCode <id>` in `local.`, the live port, and a TXT
record of `v` (the protocol version) and `id`. The id is twelve hex characters of a domain-separated SHA-256 of the Mac's static public
key (`macDiscoveryId`, `packages/protocol/src/discovery.ts`): stable for as long as the key is, different for every Mac, and useless as
anything but a lookup. It rides the **instance name** because the phone's scanner reports a service's name, host and port and drops
its TXT record. `apps/desktop/src/main/remote/advertise.ts` registers it through macOS's own `/usr/bin/dns-sd -R`, run as a child of
main with an environment from `buildChildEnv`: mDNSResponder does the multicast, follows the Mac's interfaces as they come and go,
renames on a conflict, and answers for a sleeping Mac through a sleep proxy, and Electron main never sends multicast itself. The child
is withdrawn with the listener — the master switch, `suspend`, quit — and respawned with a back-off if it dies while it is wanted. Its
pid is kept in `<userData>/remote/advertise.pid` so that a child orphaned by a crash, which would go on announcing a dead port, is
stopped on the next launch. `MUXCODE_MDNS=off` turns the announcement off, and the E2E harness sets it so a test run never announces
anything on the network it runs on.

What it costs is the trade that used to be an open question in §11.1 — convenience against quiet — decided in §11.2, and it is worth listing exactly, because "it only says a port is open" would
be wrong. Anything on the network can now see that a MuxCode with remote control on is listening, at which address and port — more
than a port scan showed before. The instance name carries no computer name, device or account, but the record's SRV target is the
Mac's own `.local` host name, which `dns-sd -R` registers against and which is usually derived from the computer's name; macOS already
answers for that name on every network it joins, so the announcement points at it rather than revealing it. The id is **stable across
networks**, so someone watching two networks can tell that the same MuxCode Mac visited both — which the host name already lets them do,
and which a per-network id could not avoid without a secret the phone and the Mac share before the phone knows where the Mac is. And
on iOS the phone's scanner resolves each `_muxcode._tcp` service it sees by opening a connection to it, so the Mac's listener sees one
short socket per browse that never upgrades: the resolver hangs up as soon as it is connected, so the socket spends none of a source
address's 20 connections a minute (those are spent at the upgrade) and holds one of the 32 socket slots for a moment, with the
5-second upgrade deadline as the backstop (§2.2). The phone pays a share too: it multicasts a `_muxcode._tcp` query on every
reconnect and every change of network, on whatever network it has joined, which tells that network that this phone has a MuxCode
paired. None of it is trusted: §1.1 already assumes the attacker can *be* the Mac's address, and a
forged announcement is one more way to try, which fails the same way.

### 5.2 Why plain `ws://` is the right answer

The question every reader asks, so it gets a direct answer: there is no TLS on this link, and there should not be.

- **A certificate is not obtainable for the thing we are connecting to.** No public CA will issue for `192.168.1.24`, and a `.local`
  name is no better. The alternatives are a self-signed certificate the owner installs as a **trusted root on their phone** — a root
  certificate on a phone, to protect one socket, is a straight downgrade in the owner's overall security — or an ACME DNS-01 dance for
  a real name pointed at a private address, which means public DNS describing the owner's network, a renewal that can silently break
  pairing a year later, and a private key on disk anyway.
- **Noise already provides everything TLS would.** Confidentiality and integrity per frame; mutual authentication against keys
  **pinned at pairing**, which is strictly stronger than a CA's name check; forward secrecy from fresh ephemerals on every connection;
  replay defence in the counter (§2.2). TLS on top would be a second, weaker authentication layer wrapped around the first, and
  `ws://` is fine *precisely because* Noise authenticates and encrypts above it.
- **What `ws://` does leak** is the upgrade request and its headers — an observer learns that something speaks WebSocket to that port.
  §5.1 keeps identifiers out of it, and §1.1 accepts the metadata.

So: no certificate, nothing to install on the phone, nothing to renew, and no expiry to be surprised by.

### 5.3 What each platform blocks, and what the app declares

Both mobile platforms refuse a cleartext connection to a LAN address until the app says otherwise, and they refuse it in different
ways: iOS asks the owner and can be told no, Android never asks and simply kills the connect. Both declarations are load-bearing,
and neither is visible in development — the simulator does not model the iOS prompt faithfully, and a debug APK allows cleartext
for Metro.

**iOS**

- **Local Network permission.** iOS requires the user's permission for any connection to a LAN address.
  `NSLocalNetworkUsageDescription` carries the string the system shows ("MuxCode connects to your Mac on this Wi-Fi network"), and
  `NSBonjourServices` lists the service types the phone browses (`app.config.ts` carries the list and why each is there): an app may
  browse only the types it declares there, so without `_muxcode._tcp` the phone could never find a Mac that moved (§2.2). The prompt
  appears on the first connection attempt or the first browse, whichever comes first, and a
  **denied** permission surfaces as an ordinary connection failure with no distinguishing error — so the app must treat "cannot reach
  the Mac on a network where it should be reachable" as possibly a denial, say so, and deep-link into Settings. That belongs in
  Phase 4 and on a real device; the simulator does not model it faithfully.
- **App Transport Security.** ATS blocks cleartext by default. `NSAllowsLocalNetworking = true` permits it to private addresses and
  `.local` names **without** `NSAllowsArbitraryLoads`, which is the narrow key for exactly this case and the one to use. Whether ATS
  applies at all depends on which networking layer React Native's `WebSocket` sits on in the shipping Expo SDK, so the Info.plist
  declaration goes in and is **verified on a device** rather than assumed.
- Also verified on a device in Phase 4: that a locked phone drops the socket and reconnects on unlock (§9), and that iOS's Private
  Wi-Fi Address makes no difference here, because nothing is keyed on a MAC address.

**Android**

- **What Android blocks by default.** Since **targetSdk 28** the platform refuses cleartext traffic unless the app declares
  otherwise; this app targets 36 with minSdk 24. There is no prompt and no permission the owner can grant: the connect is killed
  inside the app's own process, so **every `ws://` attempt fails instantly, on every network, on emulator and hardware alike**. It is
  also invisible in development, because Expo's generated `android/app/src/debug/AndroidManifest.xml` sets
  `usesCleartextTraffic="true"` for Metro — only a **release** build shows it, which is exactly how it reached an owner's phone.
- **What the app declares.** A local config plugin, `apps/mobile/plugins/withAndroidLanCleartext.ts`. It writes
  `res/xml/network_security_config.xml` with `<base-config cleartextTrafficPermitted="true">` (the system trust anchors restated, so
  TLS trust elsewhere is unchanged) and sets `<application android:networkSecurityConfig="@xml/network_security_config">`. It has to
  be a plugin rather than a key in `app.config.ts`: `android.usesCleartextTraffic` is not part of `ExpoConfig`, and `android/` is
  gitignored and regenerated by `expo prebuild`, so a hand-edited manifest would be wiped on the next prebuild. `usesCleartextTraffic`
  is deliberately *not* also set — minSdk is 24 and a network security config wins over that attribute from 24 up, so the attribute
  would be a second, blunter knob free to drift from the first, and React Native's own Gradle plugin already defines a
  `usesCleartextTraffic` manifest placeholder (`false` in release) that any dependency's manifest may write in beside ours. The
  network security config wins over that as well, which is the point of choosing it.
- **How tightly it can be scoped: less tightly than on iOS, and this document will not pretend otherwise.** Android's network
  security config has no CIDR support — `<domain-config>` matches host names and literal addresses, and the Mac's address is
  whatever the owner's DHCP handed it — so "private address ranges only", which is precisely what `NSAllowsLocalNetworking` means,
  **cannot be expressed**. The result is a **blanket cleartext permission for the app, broader than the iOS declaration beside it**.
- **Why that is acceptable here.** Not because cleartext is harmless, but because of what this app is. It opens one kind of
  connection, to an address the owner supplied or the Mac announced on the LAN (a private IPv4 address only, §2.2), and everything on
  it is sealed by Noise against a static key pinned at pairing (§1.1, §5.2) — the same reason TLS would add nothing. A forged
  announcement can steer that connection to another device, and what it gets there is a handshake it cannot finish and no payload.
  There is no WebView, no analytics and no other HTTP anywhere in the app, so the wider permission cannot be spent on anything else;
  what an on-path attacker gains from it is the metadata §1.1 already accepts.
  If the phone ever fetches anything else over the network, this paragraph stops being true and the scope has to be revisited.
- **Android has no Local Network permission**, so there is nothing to prompt for, nothing to deny and nothing to deep-link into: the
  declaration is the whole of it. Because the failure is invisible until an APK is on a phone, the plugin's transform and the
  resource it writes are asserted in `apps/mobile/tests/androidLanCleartext.test.ts` rather than left to a device.

### 5.4 Networks where this does not work

State these in the UI, not only here — most of them look like a bug in MuxCode and none of them is.

- **Client isolation (AP isolation).** Many café, hotel, airport and enterprise access points forbid traffic between clients, and home
  routers usually do the same on their *guest* network. The Mac and the phone are both online and cannot see each other at all.
  Nothing in this design fixes it. The phone must say "Your Mac is not reachable on this network", not "offline".
- **Captive portals.** Before the portal is satisfied, DNS and most traffic are intercepted; after it, client isolation usually applies
  anyway. A portal can also answer a `.local` lookup with its own address, which is one more reason the pinned key and not the name is
  the trust anchor (§1.1).
- **Different networks.** The phone on cellular while the Mac is on Wi-Fi, two SSIDs that do not bridge, or a VLAN between them: no
  connection, by design.
- **A full-tunnel VPN on either side.** The phone routes the Mac's private address into the tunnel and it never arrives. Split
  tunnelling, an exclusion, or turning the VPN off is the answer — and a VPN *mesh* is the interesting case, because Tailscale turns
  this limitation into the feature in §5.6.

- **Networks that filter multicast.** Some access points and mesh systems drop mDNS between clients, or between their 2.4 and 5 GHz
  radios, while still passing ordinary traffic. Remote control still works there; what is lost is finding a Mac that **moved** (§2.2):
  the phone dials the addresses it already has, and a Mac at a new one needs a typed address or a fresh QR, exactly as before the
  announcement existed.

These are the cost of the LAN decision. §5.6 is what to do if the owner tires of paying it.

### 5.5 What it logs

Structured JSON into the app's own log: a minute-bucketed timestamp, the device ref's short hash, the role, the close code, frame and
byte counts, and an error class. **Never** frame bodies, the psk, device names, or a full address — an address is bucketed to its /24
exactly as the relay's was, because a log on the owner's own Mac is still a log and MuxCode's logs are the thing people attach to a bug
report. A CI test replays a scripted session and asserts the captured log contains no substring of the payload or the psk; a
regression there is the whole design failing, so it gets a test.

### 5.6 If a relay, or Tailscale, is ever added

The door is deliberately left open, and it costs nothing today, because **the protocol does not know what it is running over**. Noise
authenticates the Mac's static key rather than a name or an address; the record layer needs an ordered byte stream and nothing else;
resumption is resync-always, so a transport that drops a connection is already the normal case, not an exception.

- **Tailscale is built: Settings › Remote control › Reach over Tailscale** (`AppSettings.remoteTailscale`, off by default, and never settable from
  a phone, §3.3). The Mac keeps the same listener and the phone connects to the Mac's tailnet address instead of its LAN address, with no new
  protocol, no server of ours, and a mesh the owner already trusts or would not have installed. What it took:
  - **The address check.** `100.64.0.0/10` is also the carrier-grade NAT range: a Mac on a phone hotspot can hold such an address on Wi-Fi, with strangers
    behind the same carrier. So allowing the range is not enough. A peer in either Tailscale range is accepted only with the switch on AND on one of this
    Mac's own Tailscale addresses, which are those ranges on a `utun` interface, read from the accepted socket's local address (`acceptsPeer`). Noise
    still decides everything after that: a tailnet peer without a paired key gets a handshake it cannot finish.
  - **The address the phone keeps.** With the switch on, the pairing QR carries the Tailscale address first, so a phone paired on Tailscale keeps working
    on any network, at home too, and must have Tailscale on while it pairs. A phone paired already takes the address as a typed one (it shows under the
    switch), or pairs again. A browse never finds a Mac over the tunnel, as DNS-SD does not cross it; a Tailscale address rarely moves.
  - **Switching it.** On takes effect at the next accept. Either way an open pairing ends, since its QR names an address that changed. Off says `bye` to
    every phone and rebinds, which is how one on Tailscale goes; those on the LAN reconnect.
  - **Limits.** The Mac must be awake, as ever (§9). A phone has one VPN slot. `.local`, multicast and the "address it connected from" read as Tailscale's.
    Android's blanket cleartext permission covers the tunnel (§5.3); iOS's `NSAllowsLocalNetworking` is not known to cover `100.64/10` and is untried.
    Written and tested with no real tailnet: the accept on a real `utun` interface and the phone across it wait for the owner's first run.
- **An optional relay** would be a byte pipe that holds no key and understands nothing — the shape the previous version of this
  document specified in detail, parked in §8.1 rather than deleted. The app-facing change is a second entry in a transport list ("on this
  network" or "through `<host>`") and a QR that carries a relay host instead of an address. What comes back with it is the hostile-relay
  column of §1.1, including the metadata it sees and its ability to delay an approval until the Mac refuses it as stale.
- **Only a server brings back push** (§6): a push notification needs something that holds an APNs or FCM key, so Tailscale alone does not.

The relay is out of scope until it is wanted. Adding it is a phase, not a redesign: no frame changes, no policy changes, one transport seam and one
Settings row.

---

## 6. Alerts and notifications

**There is no push. Alerts exist only while the app is open and connected.** That is the honest consequence of having no server: a
push has to come from something holding an APNs key that Apple's gateway will accept, reachable from the internet — which is exactly
the hosted service this design removed. And a notification the phone could not act on, because the phone is not on the Mac's network,
would be a buzz and a dead end.

What exists instead:

- **Local notifications while connected (not built yet).** The Mac's event stream already tells the phone everything a push would have said, so the
  phone posts a **local** notification (`expo-notifications`, scheduled on the device — no push token, no APNs entitlement, no server)
  for the same six kinds: a session needs approval, Claude has a question, an account hit its usage limit, a turn finished, a session
  stopped with an error, a routine failed. Because it is local, the body is simply the real one — "Harbor · Bash: rm -rf build — needs
  approval" — with no sealed blob, no notification service extension and no canned string to degrade to, and nothing descriptive
  crosses a network that was not already carrying the transcript.
- **The same firing rules**, derived from the `MuxEvent` stream exactly as before: `pendingPermissions` becoming non-empty with a
  1.5 s debounce and then at most one per session per 60 s, a limit block, a turn finishing after more than two minutes running,
  `phase: 'error'`, a routine failure. `SessionManager` needs no change and `sessions/notifier.ts` stays a desktop concern.
- **The Inbox and its badge are the mechanism**, as the Approvals list was before it (§7.1). Permission cards are driven **only** by
  `LiveSessionState.pendingPermissions` and never by a notification payload, so nothing can go stale into a wrong state; a vanished
  request resolves to "already answered on your Mac" by construction.
- **Lock-screen Deny survives, in a reduced form.** The notification is local and the socket is live, so the deny action answers
  directly. It works while the app holds the socket, which in practice means while it is foregrounded or very recently backgrounded
  (§9). **Allow still opens the app** — deliberate friction, so a locked phone plus a shoulder-surfer cannot approve a tool call.

**What the owner sees when the app is closed: nothing.** No banner, no badge, no record of what they missed beyond the Inbox
waiting for them when they next open the app — and the Mac's own desktop notifications firing at the keyboard as they always did. A
session waiting on an approval simply waits. Say this where the owner will read it once, in Settings › Remote beside the master
switch, rather than leaving them to infer it from silence: this feature is "pick up the phone and look", not "the phone taps you on the
shoulder". The machinery that would change that — a relay, an APNs key, a sealed push blob and a notification service extension — is
specified and parked in §8.1.

---

## 7. Where the code lives

```text
packages/protocol/        @muxcode/protocol — pure TS, no node/electron/react-native (asserted by a test)
  src/frames.ts           the frame unions, lenient encode/decode
  src/channels.ts         ArgsOf<C>, ResultOf<C> derived from MuxHandlers
  src/policy.ts           RemoteCap, RemoteRule, REMOTE_POLICY + the Exclude<> exhaustiveness check
  src/guards.ts           the eight guards, pure argument validation (computerSwitch and the computer branch of permissionAnswer, §3.3)
  src/coalesce.ts         the items/event coalescers and their cadences
  src/deltas.ts           DeltaEncoder (startsWith-guarded) and DeltaExpander
  src/project.ts          the mobile projection: trimming, muxblob:// rewriting, and removing every muxcode-computer picture (§2.4)
  src/noise/              CipherState, SymmetricState, HandshakeState, XXpsk0, IK
  src/crypto.ts           the record layer and SAS derivation; injected randomBytes
  src/client.ts           createRemoteMux: a MuxHandlers Proxy over IPC_CHANNELS, correlation, the in-flight cap, timeouts, cancel
  src/session.ts          the per-connection state machine: the prelude and mode byte, close codes, heartbeat, acks, the window
  src/discovery.ts        the DNS-SD service type and the Mac's discovery id, derived from its static public key (§2.2, §5.1)
packages/shared/          extractions from the renderer, so the clients cannot diverge. Each one is pure TS, and the renderer
                          re-exports every name, so its own call sites are unchanged:
  src/transcript/items.ts upsertItems, removeItems, applyItemsEvent — keeping the earlier/firstTs filter
  src/diff.ts             the pure half of the renderer's lib/diff.ts, for the mobile diff view
  src/transcript/tools.ts toolVerb, toolTarget, toolMeta, editHunks, bashOutput, toolErrorLine — the tool row's own wording.
                          `editHunks` takes a `StringDiff`: the desktop injects the npm `diff` package's Myers line diff and
                          caches per item, and a client without that dependency gets `replacementDiff`, the whole-block
                          fallback the renderer already showed for a change too large to diff
  src/transcript/blocks.ts buildTranscript — the turn grouping (DESIGN §6.1). The phone flattens these blocks into list rows
                          rather than regrouping, so a turn reads the same on both
  src/format.ts           timeAgo, formatClock, formatElapsed, formatTokens, formatLineStats, plural — relative and clock
                          times, beside a session and under a turn
  src/modelNames.ts       modelLabel, selectedModelValue, listedModelValue, modelOptionName — what a model is called and which
                          row of an account's list is checked. The Mac's header pill and picker and the phone's model chip and
                          Model sheet run the same rules, so the chip names a live Sonnet 5.5 session "Sonnet" (not the system/init
                          id `claude-sonnet-5-5`), the sheet checks the chosen row (a stored `opus[1m]` checks `opus`, the row CLI
                          2.1.283 renamed it to), and the sheet's meta line is the id each row runs (`AccountModel.resolvedModel`)
  src/mentions.ts         composePrompt, parsePrompt, findMentions, formatMention, activeMention, basename — the `@path`
                          tokens a composer writes and a transcript reads back, including the half-typed mention a file
                          picker opens on
  src/slashCommands.ts    activeSlash, rankSlashCommands, startsCommand, namesCommand, nativeSlashAction, FOCUS_REFUSAL — the "/"
                          menu's matching, and the commands MuxCode runs itself or refuses (/exit, and CLI 2.1.284's /focus,
                          never offered on either client). Only the *route out* of a refusal
                          differs per client (a Mac names ⌘⇧N, a phone names its + button), so that is a
                          `NativeSlashHints` parameter defaulting to the desktop's wording, not a second function.
                          `/effort` yields an `EffortChoice` (a level, `ultracode` — xhigh with ultracode on — or the model's default), which each
                          client runs through its own ordered pick — the phone's is `effortPickSteps` (§3.2)
  src/inbox/              Mission Control's inbox model, moved whole: `model.ts` (the sections, the kinds, oldest first by the
                          real wait, the row text, where a decision moves to), `cleared.ts` (the cleared log's shape and day
                          filter) and `digest.ts` (what Claude last said, "In this session"). The phone's deck runs the same
                          functions, so the two clients cannot disagree about what needs the owner. Unlike the extractions
                          above, the renderer imports these from `@shared` directly and re-exports nothing; the Myers line diff
                          behind an Edit row's "+12 −3" is passed in (`RowContext.editHunks`) rather than depended on
  src/permissionRequest.ts what a pending request is: which card answers it, the tool it names, its target — the one
                          classification the Mac's cards, both inboxes and the phone's approvals use
  src/agents/             the Agents views' view model (`viewModel.ts`), identity colours (`identity.ts`) and task facts
                          (`tasks.ts`): the desktop's Graph and Office and the phone's wall draw the same nodes
apps/desktop/src/main/remote/
  server.ts               the ws listener: bind/unbind, the address check, connId, the pre-handshake bytes, the WebSocket ping
  RemoteService.ts        listener lifecycle, both handshakes, the pairing window, the device registry, one session per connection
  RemoteSession.ts        the event pipeline, the request path with the token buckets and the msgId LRU, blobs, lane yielding
  dispatch.ts             createRemoteDispatch: { ch, args } -> policy + guards -> handlersFor('remote:<deviceId>')
  identity.ts devices.ts  the Mac's static key pair and the pinned devices, through ElectronBindings.encryptSecret
  pairing.ts addresses.ts the 90 s window and the typed SAS; the private-address allowlist and the address the QR carries
  blobs.ts secretFile.ts  muxblob:// refs per connection; 0600-in-0700 encrypted files
  advertise.ts            the DNS-SD announcement through /usr/bin/dns-sd, withdrawn with the listener (§5.1)
  log.ts                  the structured log of §5.5, and terminalBridge.ts when Phase 7 lands
apps/desktop/src/main/ipc/dispatch.ts    dispatchChannel, extracted from registerIpc, called by both clients
apps/desktop/tools/remote-probe.ts       the headless "fake phone": pairs, reconnects, streams, measures. Phase 2 onwards
apps/mobile/              Expo SDK 57, expo-router, zustand, FlashList, expo-secure-store, expo-camera,
                          expo-local-authentication, expo-notifications (local only), expo-network,
                          @dawidzawada/bonjour-zeroconf (DNS-SD browsing, §2.2), fflate, @noble/*
  src/theme/              the DESIGN token system in React Native units: colour arithmetic for color-mix, points for line
                          heights and tracking, a family per weight because Geist ships as static ttf
  src/remote/ src/state/  the connection: the invite, the backoff, the state machine, the vault, the socket, the store, and
                          finding a Mac that moved (`discovery.ts`, and `bonjourDiscovery.ts` over the native scanner)
  src/session/            the half above it. `dataStore.ts` folds the cold sync, the events and the load buffer with
                          `@shared/transcript/items`; `rows.ts` flattens `buildTranscript`'s blocks into FlashList rows and
                          keeps a row's identity when its items are unchanged; `status.ts` and `groups.ts` are the Sessions
                          screen's wording and grouping; `blobs.ts` turns a muxblob:// ref into a data URI; `markdown.ts` is
                          the small block splitter an assistant turn is rendered through; `live.tsx` is the one file that
                          imports both halves. `limitNotice.ts` and `BackgroundLimitNotice.tsx` are the background time-limit
                          notice above the composer (§7.1): the Mac's state machine and words over the session's own task list,
                          for what the summary's `backgroundLimit` names (a call older than the window made from it), the
                          estimate and the restart message as two sheets, and `createAskFlow`, one ordinary send.
                          From phase 5: `controls.ts` decides which controls a capability set enables
                          and what the rest say instead (`welcome.policy` first, this build's table as the fallback) and
                          names the model chip and the Model sheet's rows (`modelChipLabel`, `modelSheetRows`; `modelSheetPick`: a
                          press on the checked row picks nothing, as on the Mac, so a stored `opus[1m]` is not rewritten `opus`), and
                          `switching.ts` turns a `SwitchPreview` / `HandoffPreview` into the account-switch sheet's states
  src/approvals/          the answers: `decisions.ts` builds each of the three cards' answers by running the Mac's own
                          validators (`matchingPermissionSuggestions`, `matchingExitPlanModeSuggestions`, `sanitizeAnswers`),
                          `danger.ts` classifies a call as writing / deleting / running a command (and `holdReason` adds
                          a request Claude Code marked `default_to_no`, held but not ringed red), `errors.ts` turns each
                          `RemoteError` into a sentence that says whether the answer was sent, and `answer.ts` runs the
                          `permissionAnswer` guard locally before the gate, beside the RN cards themselves. Which card a
                          request gets and what it names are `@shared/permissionRequest`'s, re-exported here
  src/inbox/              the Inbox deck (§7.1): `deck.ts` lays the desktop's own inbox model (`@shared/inbox/model`) out one
                          card at a time — the card on screen and after a decision, the strip, each kind's words, the queue
                          sheet, what a decision records, the time-limit card's words (`timeLimitCard`) — and `memory.ts` is
                          what only this phone remembers (answered requests until the Mac drops them, dismissed errors, time
                          limits put away — shared with the session's notice —, cards settling, "cleared today"); `motion.ts`
                          is the slide or, under Reduce motion, the cut. Beside them the RN deck card, the limit, error, review
                          and time-limit actions, the header and the queue sheet
  src/agents/             the Agents wall (§7.1): `decode.ts` reads `session.background` and `session.agentActivity` leniently
                          (a newer Mac's `stopReason`, `effort`, `parentTaskId`, `runs` kept only when this build can read them),
                          `wall.ts` lays `@shared/agents/viewModel` out as a phase strip and tiles of mini monitors (the lead's
                          model named as the chip names it, `leadModelName`, on its tile and its page; a stopped agent's reason,
                          `stopReasonText`, on its screen and its page),
                          `monitor.ts` is one agent full screen and the pager's caption, and `stop.ts` is what each surface may
                          stop and how it says so (the targets, the confirmation's words, Stop all over `@shared/agents/tasks`
                          `stopAllTasks`, `createStopFlow` — open, hold, one call — `createSheetStops` for the "…" sheet's two
                          holds, and `stopProblem`); the RN tiles, monitor and `StopControls.tsx` (the Stop chip, the hold sheet
                          and the hooks over the two controllers) render them
  src/session/agentWatches.ts  following a session's agents: `sub.agents` before `conversations.watchAgents`, reference-counted
                          per session, serialised so no ref is left behind, re-watched on every `welcome`, and a seed never
                          overwrites a newer event. Beside the watch, `follow` (the store's `followBackground`, the hook
                          `useBackgroundTasks`): the task list alone, for the session screen's time-limit notice — one
                          `conversations.backgroundTasks`, then the `session.background` the Mac already streams to the focused
                          conversation; no `watchAgents`, no `sub.agents`, re-seeded on `welcome`, let go with the screen
  src/auth/               the phone's own gate: `gate.ts` is the five-minute re-auth window over an injected prompt, and
                          `localAuth.ts` is the `expo-local-authentication` half no test loads
  src/composer/           the write path's own pure half: `queue.ts` (send, queue, send now, stop the turn, take a queued
                          message back; Stop keeps its place beside Send while a call is in flight),
                          `parsing.ts` (the `TextInput` edits over `@shared/mentions` and `@shared/slashCommands`) and
                          `history.ts` (prompt history as a list, because a phone has no ↑), beside the RN components that
                          render them
  src/layout/             the tablet layout (DESIGN §6.17 "On a tablet"): `windowClass.ts` is the one breakpoint — a window 700 pt
                          or wider is regular — and the widths measured against it (the list pane, the readable measure, the
                          wall's columns); `selection.ts` the session the Sessions split has open; `hooks.ts` the live window, the
                          inset a tab's screen owes the bottom edge and `useOpenSession` (pushed on a phone, chosen in the split on
                          a tablet); `SideRail.tsx` the tab bar as a rail; `Column.tsx` a page's centred column. The session screen
                          itself is `src/session/SessionView.tsx`, drawn by the `/session/[id]` route and by the split's pane
```

There is **no `apps/relay`**: the workspace stays `apps/desktop`, `apps/mobile`, `packages/shared` and `packages/protocol`. The
headless probe, which the relay design kept beside the server, is a script in `apps/desktop` because the thing it talks to is the
desktop app. It runs straight from source — `npm run probe -w apps/desktop -- pair "<what the QR encodes>"`, then `… -- connect` —
with `tools/ts-aliases.mjs` teaching node the `@protocol` and `@shared` aliases, and its own state (the phone's key, the Mac's
pinned key, the last address) in a scratch file. The Phase 2 socket tests drive the same `RemoteProbe` class, so the tool the owner
runs is the one the suite exercises rather than a second client that can rot.

`ElectronBindings` gains `encryptSecret`, `decryptSecret` and `imageThumbnail` rather than the service graph importing `electron`, so
the integration tests keep building the whole graph in plain node.

**The naming debt is cleared.** Phase 0 landed before the LAN decision and left relay-shaped names behind; Phase 2 renamed them,
so `packages/protocol` now says `host` / `port`, `createRemoteMux` and `RemotePairingInvite.url`, and no identifier or comment in it
mentions a relay except §8.1's parked design. `REMOTE_DEFAULT_PORT` is **7845**, the number §2.2 and §11.1 name; the 51789 that
Phase 1 briefly carried is gone.

The mobile app follows `DESIGN.md`'s system — the same tokens, Geist Sans and Geist Mono, dark-first — ported into a React Native
token module; the renderer's Tailwind, Radix and Monaco stack does not cross over. It may look **richer** than the desktop:
`expo-glass-effect` (57.0.3) for iOS 26 glass surfaces, with `expo-blur` as the fallback on older systems. Screens are deliberately a
*subset* with an explicit "Do this on the Mac" affordance rather than a half-finished clone; the tabs are Sessions, Inbox
and Settings (an Accounts tab is planned and not built), and the Inbox — everything that needs the owner, one decision at a time —
is the screen the app exists for (§7.1). On an iPad, or any window 700 pt or wider, the same screens take a tablet layout (DESIGN §6.17
"On a tablet"): a rail instead of the tab bar, the session beside its list, the Inbox's queue beside its card, centred sheets and a
readable measure. It is a different frame for the same subset: the policy table, the capabilities and every guard are the phone's.

**Running it on a device.** `ios/` and `android/` are gitignored (§11.2), so the native projects are generated on demand:
`npm run prebuild -w apps/mobile` writes them from `app.config.ts`, and `npm run apk -w apps/mobile` goes on to produce
`apps/mobile/android/app/build/outputs/apk/release/app-release.apk` — a ~125 MB universal build, every ABI in one file, that
`adb install -r` puts on an emulator or a real phone. It is **signed with the debug keystore** Expo generates, which is what lets it
install without a Play account; it is a build for the owner's own devices and nothing more. The one asset this needs is
`assets/splash-icon.png`, 96 transparent bytes: `expo-splash-screen` always points its generated Android theme at
`drawable/splashscreen_logo`, so the Gradle build fails on a colour-only splash without it. An iPhone or an iPad is built through
EAS (below); the phases below reach TestFlight at 8. **iOS 27 will not launch an app built with its SDK unless the app has adopted
the UIScene life cycle** — UIKit traps in `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` before the first frame, on
an iPhone and an iPad alike — and Expo SDK 57's prebuild template has not, though Expo ships the scene delegate itself
(`ExpoAppSceneDelegate`). `plugins/withSceneLifecycle.ts` wires it in: a scene manifest in Info.plist (one scene: one connection, one
store) and an `AppDelegate` that makes the React Native factory but leaves the window to the scene. It checks the template's lines
before it edits them, so a template that changes fails the prebuild with a sentence; one that adopts scenes itself is left alone, and
the plugin can go.

**Building through EAS.** `apps/mobile/eas.json` is how an iPhone or an iPad gets the app: Expo's builders run the same `expo prebuild`
from `app.config.ts` on a Mac in the cloud, sign the result and hand back an install link. Two profiles, both extending `base`:
**`preview`**, `distribution: internal` — an ad hoc build for the devices registered to the owner's Apple team (an APK on Android) —
and **`production`**, a store build for TestFlight, with EAS counting the build numbers (`appVersionSource: remote`). Neither has a
`channel`: EAS here builds, it never updates (below). Every step is the owner's, because each is a sign-in or a device in hand, and
all of them run from the repo root through `npm run mobile:eas -- …` (`npx eas-cli@^27.9.0`, run in `apps/mobile`):

1. `npm run mobile:eas -- login`, with an Expo account (a free one is enough);
2. create the EAS project — on expo.dev, or with `npm run mobile:eas -- init` once — and put its ID, from the project's page on
   expo.dev, in `apps/mobile/eas.local.json` as `{ "projectId": "…" }`. `init` cannot finish here, and says so: it writes the id and an
   `owner` into the app config, which it cannot do to a dynamic `app.config.ts` (its bundled config loader cannot even load this one's
   TypeScript plugins), and it never prints the id. Nothing needs it to finish: with the id in `eas.local.json`, `eas build` checks the
   project's slug against `muxcode-remote` and goes on. Run `init` no more after that;
3. `npm run mobile:eas -- device:create`, and open the link it gives on the iPad (or the iPhone): that registers the device's UDID
   with the Apple team;
4. `npm run mobile:eas -- build --platform ios --profile preview`, signing in to the Apple Developer account when asked and letting
   EAS make the distribution certificate and an ad hoc profile with the device in it;
5. on the device, open the build's install link, then turn on Settings › Privacy & Security › Developer Mode, which iOS asks for
   before it opens an ad hoc app.

A device registered after a build needs the profile regenerated (`npm run mobile:eas -- credentials`) and another build.
**The project id stays off the tree.** It is a UUID that belongs to the owner's Expo account, and this repo is public (CLAUDE.md), so
`app.config.ts` never names it: `easProjectId` reads `EAS_BUILD_PROJECT_ID` on EAS's own builders, else `MUXCODE_EAS_PROJECT_ID`, else
`eas.local.json` — gitignored, so never committed and never uploaded. There is no `owner` either; EAS takes the signed-in account.
Nor can the EAS CLI write anything else into `app.config.ts`, for the same reason, so whatever it would ask at a build and save is
declared there instead: today that is export compliance (`ios.config.usesNonExemptEncryption: false`, the owner's answer of
2026-11-13 — the app's only cryptography is the standard Noise suite of §5.2 and the Keychain; recheck it with App Store Connect's
questions before TestFlight).
The builder installs the whole workspace to reach `packages/shared` and `packages/protocol`, so two things keep that install to what
the phone needs: the desktop's `postinstall` skips its Electron rebuild when `EAS_BUILD` is set (`apps/desktop/scripts/postinstall.mjs`;
npm runs it as the workspace's own and again through the root's, so the gate sits in the one script both reach), and `eas.json` sets
`ELECTRON_SKIP_BINARY_DOWNLOAD`.

**No over-the-air updates: a change to the phone is a rebuild.** Settled, not pending. `expo-updates` is not installed, `app.config.ts`
declares no `updates` URL and no `runtimeVersion`, and `eas.json` builds without a `channel` — so every change to `apps/mobile`, down
to a copy fix, means a rebuild (`npm run apk`, or an EAS build) and a reinstall. Adopting OTA would cost exactly one native rebuild and would then cover the whole JS bundle, but two
things here argue against it. `plugins/withAndroidLanCleartext.ts` justifies the app's blanket Android cleartext permission with "there is
no WebView, no third-party SDK phoning home and no other HTTP in the app, so the permission cannot be spent on anything else" — a sentence
it also ships *into the APK's network security config* — and a hosted updater makes it false, while handing a third party the ability to
push executable code into the app that holds the pairing key (§1.2, §4.4). And `PROTOCOL_VERSION` is mixed into the Noise prologue before
the handshake (§5.2), so a bundle that bumped it would fail at the first AEAD tag rather than reach the graceful version negotiation — it
is native-rebuild-class whatever the file extension says. During development Metro over the LAN already gives instant JS reload, which is
most of what OTA would buy. If reinstall friction ever becomes real, the option that keeps §0's "no relay, no server to run" closest to
true is a self-hosted update server — and that is the form to revisit, not the hosted one.

### 7.1 The Inbox and the Agents wall (phase 6, part)

The owner chose these from three sampled directions ("One by one"). Both are the desktop's own models on a phone's screen:
`@shared/inbox/model` decides which sessions need the owner and in what order, and `@shared/agents/viewModel` decides what every agent
is doing, so the phone and the Mac cannot disagree about either (ARCHITECTURE §6, "Shared with the phone").

**The Inbox is a deck** (`app/(tabs)/inbox.tsx`, the tab that was Approvals). One decision fills the screen, blocking first and then
oldest first — the desktop inbox's order — with the context the desktop's detail pane gives it: the kicker and how long it has waited,
the session, its branch, account and mode, the last thing Claude said, the action, the session's latest calls, and a footer with the
way into the session (or "5 agents · Watch" when it has agents at work) and "Next", which skips without deciding. The kinds are the
desktop's: a permission (a dangerous call is held, and may ask for Face ID, §3.4; "Or deny with a note…" under it), a plan, a question,
a limit (continue on another account through the switch sheet, or resume at the reset — `continueOn` and `scheduleResumeAtReset`, both
`allow`), a failed turn (reply in the session, continue elsewhere when the account is limited, reconnect it on the Mac when it is
disconnected — "claude-ops's sign-in was revoked." when a turn found its sign-in dead, ARCHITECTURE §5.6 — or dismiss on this phone), and a
finished session to review (its changed files from `git.status`, a commit box, archive) — plus one of the phone's own, a background
command near or at its time limit (below; the shared model's `timeLimitCards`, off in Mission Control). Acting slides the next card in by the
desktop's rule (`advanceTarget` / `afterDecision`: the same session when it asked again, else where the decision was headed), with a
confirmation over it for a moment — "Allowed · Carer home layout pass", your Mac has it; under Reduce motion it is a cut. A note typed
for a request that has since been replaced is never sent to the new one. The strip counts what this phone cleared against what waits.
The list button opens **Everything in the deck** — the old Approvals list, surviving as the queue: every card with the desktop's row
words, where the running and idle sessions are (on Sessions — the deck holds only needs and reviews), and what this phone cleared today.

**A background command's time limit** (the owner's two picks, combined: a card in the deck and a notice in the session; TF 5.8; DESIGN
§6.17). Claude Code stops a chat session's background command 30 minutes in (the call's own timeout up to 2 hours), and no frame carries
the deadline, so every time shown is an estimate, in the phone's clock format, from the Mac's own `@shared/agents/backgroundLimit` — the
phone and the Mac say the same thing, word for word.
- **The deck's card** is one more kind, "Time limit", after every request, usage limit and error (the shared model's `timeLimitCards`,
  on for the phone, off for Mission Control, which keeps the Mac's List row and composer notice). It is built from the summary's
  `backgroundLimit`, so it reaches a phone that streams nothing of that session: main re-summarises at each command's soon edge (§2.4).
  About 5 minutes before the estimated stop a heads-up — the countdown in the kicker, the estimate's bar and why it is one, **Let it
  stop** — then the stop in the same slot: the exact message **Ask Claude to start it again** sends, over **Leave it stopped**. Several
  commands at once are one card with Dismiss. The row in the queue sheet reads "Time limit · The dev server stopped", and the tab's badge
  counts it. Asking records "Asked Claude" ("Your Mac has it"); putting it away records "Left stopped" ("On this phone only").
- **The session's notice** sits above the composer's chips, and above a permission card when one is up: soon (warning, the command and
  "≈ 30 min limit", an ⓘ that opens the estimate as a sheet, Let it stop), stopped (neutral, ✕, Ask Claude to start it again, and "Run it
  in a terminal on your Mac: no time limit there."), several (one line, ✕). It reads the session's task list without an Agents watch
  (`agentWatches.follow`: one `conversations.backgroundTasks`, then `session.background`), and it clears when Claude starts the same command
  again. **Whether it has anything to say is the summary's**: it speaks only of a command `backgroundLimit` names, because the phone opens
  a session's newest 60 items and the Bash call behind a long-running command is often older than that — without it the estimate would be
  the 30-minute default, the restart message would lose the command, and a restart under another description would go unseen. Main reads
  every item, so a call the window lacks is made from the summary's command, timeout and name, and the card and the notice say the same
  thing. Nothing is drawn until the open's first page has landed.
- **Asking is one ordinary message.** Both send `conversations:send` (`allow`) with the restart message and nothing else — never
  `interrupt`, so the Mac queues it while a turn runs (the notice's sheet says "Queue it", else "Send") and it carries origin human as
  every phone send does. It is shown before it goes (the card's "Sends Claude" box, the notice's sheet), and drawn disabled with the
  composer's own sentence when the session cannot send (not connected, archived, the account limited, switching, starting).
- **Putting it away is this phone's.** Let it stop, Leave it stopped, ✕ and asking put the command away on this phone only, for both the
  card and the notice (`memory.ts` `dismissedLimits`); the Mac's notice is the Mac's. A command the owner handed to a terminal at the Mac is
  not a dismissal but a fact — it runs there now, or waits for ↵, and a second copy from Claude would fight it for its port — so main
  hears of it (`TerminalOpenOptions.limitTaskId`, ARCHITECTURE §5.8 summaries) and leaves it out of the summary while that terminal
  lives, which takes it off the card and the notice alike. When the terminal goes the command comes back: closed before its ↵ it never
  ran, as the Mac's notice says too; closed after, it took the command down with it.

**The Agents wall** (`app/agents/[id]`) is reached from the deck's footer and from the session header. A phase strip, then a tile per
agent in phase order, the lead first, each with a mini monitor of what it is doing now: the diff being written, the command and its
output tail, the file and range being read (never its contents), a search and its first matches, a web fetch as words — its host and
what was asked, then the first line of what came back (never the Mac's picture of the page) — a web search's query and result titles, the
CLI's own progress line for an agent whose transcript has not been read yet, and a ghost for a queued one. Tap a tile for its monitor full screen
(`app/agents/[id]/[key]`): the whole hunk, the recent calls, the details, and a Transcript tab; swipe from agent to agent.

**Stopping from the wall** (`src/agents/stop.ts`). The composer's Stop stops the turn alone (TF 5.8), so this is where background work
ends, with the Mac's own rules and `conversations.stopBackgroundTask` (`allow`, §3.3): a standalone agent from the **Stop** beside its
state on its monitor, or a long press on its tile (VoiceOver: the tile's Stop action); a workflow **as a whole** — never one agent inside
it, as on the Mac — from **Stop workflow** beside its lead's state, a long press on the lead's tile, or the "…" sheet; and **Stop all** in
that sheet, which stops what the Mac's header does (`stopAllTasks`: every backgrounded task of a live chat session — agents, workflows and
commands — never the running turn's own foreground work), its calls sent together as the Mac's header sends them (the client queues past
eight in flight and starts each deadline at once, so the sheet waits one timeout at most). It is offered for two or more tasks, as on the
Mac, or for a background command, which the wall does not draw and so has no Stop of its own. Each is **held**, never tapped; the
confirmation names what stops ("Stop agent?" / "Stop workflow?", the Mac's sentences) and belongs to the task it opened for, so a swipe
under it never changes what it stops. The wall keeps the scope on screen, as the Mac's Agents view does (`shownKey`), so the sheet's
workflow hold — which names its workflow while held — and the monitor a tile opens never move to another workflow because two live
counts crossed. A call in flight keeps its sheet, and the "…" sheet's scope rows wait for it; a refusal stays under the hold that was
asked, until the next press or close, in a sentence that says whether anything was sent (`stopProblem`: no live process, not connected,
a newer Mac's policy — or a timeout or a dropped link, which may or may not have arrived, since the client fails a call already written
to the socket as well as a queued one). A partial Stop all says how many stopped, did not, or were not confirmed, and its section stays
on the sheet with that sentence (`createSheetStops`) even once the stream has marked the stopped ones and fewer than two are left; its
hold is then for what still runs. Nothing is optimistic: the Stop reads "Stopping…" until the next `session.background` turns the tile
Stopped (ten seconds at most), and a stopped agent's tile and page give the CLI's reason when it gave one. A terminal's or an external
session's live work has no Stop, and its page — and, for a workflow, the sheet — say it is stopped there, with `/tasks`.

What they cannot do, and say where it matters:
- **No push.** The deck fills only while the app is open and on the Mac's network (§6, §9); its empty state says so. A time limit's
  five-minute heads-up is the card most likely to be missed for it.
- **No terminal for a command at its time limit.** `terminal:open` needs `shell`, the phone has no terminal screen to show a typed-in
  line or take the ↵ that runs it, and a terminal it opened would close with its link (§1.4). So "Move it to a terminal" and "Run it in a
  terminal" are named as the Mac's buttons, in text, never drawn as controls; asking Claude to start it again is the phone's way back.
  No time-limit channel is new: the card and the notice use `conversations:send` and `conversations:backgroundTasks`, both `allow`, and
  `conversations:taskOutput` stays `never` (the command's output stays on the Mac).
- **Commit and "Always allow" need the Mac's grants** — "Files and Git" (`write`) and "Permission rules" (`rules`), armed at the Mac
  for eight hours (§3.2). Without them the buttons are drawn disabled with the Mac's own sentence, never hidden — except on a request
  Claude Code asks about every time, which has no "Always allow" at any grant (§3.3). Deny, deny with a note, a plain allow, answers,
  continuing on another account and resuming at the reset are all free.
- **Dangerous calls are held, not tapped,** and so are requests Claude Code asks to have confirmed deliberately; the phone's gate may
  ask for Face ID first (§3.4).
- **"Cleared today" is this phone's own record.** Main keeps no decision log, so it lists only what this phone decided, in memory for as
  long as the app runs; a decision made at the Mac simply leaves the deck. Dismissing an error is local too, as it is on the desktop.
- **A card's full context costs a round trip.** Items stream only for the focused conversation and one previous (§2.4), so each card
  makes one `conversations.open`; until it lands the card shows the summary's one-line activity. A time-limit card's own words come
  with the summary; only a command too long for it (over 1,000 characters) waits for the open's Bash call. The footer's agent count needs the
  session's task list, one `conversations.backgroundTasks` for a card with background work.
- **Live monitors only while the Agents screen is open, and never in low-data mode.** The wall names the session in `sub.agents` and
  calls `conversations:watchAgents` — both needed, §2.4 step 1 — and gives both back when it closes; it also focuses the session, since
  `session.background` streams only for the focused conversation. The phone has no low-data switch of its own yet; the Mac's coalescer
  drops `session.agentActivity` whenever one is set.
- **Trimmed data.** Tool results arrive trimmed to 8 KB (§2.4 step 4), an agent's transcript is read at most 300 items at a time (the
  `pageLimit` guard), and a read's monitor shows a path and a range, never the file; a web fetch's, the address and the text Claude got
  back, never a picture (`projectAgentActivity` strips both, §2.4). No Office view and no browser pages: those stay on the Mac (§1.4).

---

## 8. Phases

Each phase is shippable on its own and each ends with something the owner can try. Phases 0–5 are built apart from the two items named at the top of this document; the later ones are open.

| Phase | Delivers |
|---|---|
| **0** | `packages/protocol` (frames, derived arg/result types, `REMOTE_POLICY` with the exhaustiveness check, the five guards, the subscription filter, both coalescers, the delta codec, the projection, blob refs), `ipc/dispatch.ts` extracted, `remote/dispatch.ts` driven by an **in-process loopback transport**, and the two `packages/shared` extractions. No network, no crypto, no phone. Done when an integration test walks every `IPC_CHANNELS` entry: each allowed channel returns the same value through the remote dispatch as through `handlersFor` directly, each `never` refuses with its reason, each `cap` refuses without the bit, every guard refuses its bad argument, and a streaming turn's deltas re-expand byte-identically. |
| **1** | **Crypto.** Noise XXpsk0 and IK in pure TS, the record layer, SAS derivation. Done when the published test vectors pass and property tests reject a tampered byte, a reorder, a replay, a stale counter, an unknown or revoked static key, a spliced `connId` and a wrong psk. Cost of sealing measured on a phone-class engine. |
| **2** | **The LAN server, and the headless probe.** `server.ts` (bind, the private-address check, `connId`, the pre-handshake state machine, close codes, the ws ping plus the app-level ping, the idle close) and `RemoteService` / `RemoteSession` end to end: both handshakes, the event pipeline, acks and backpressure, the `msgId` LRU, the 90 s owner grace. Done when the probe pairs against a SAS typed in the harness, watches a fake-CLI turn stream, reconnects after a forced close, cold-syncs, is revoked, and is **refused from a non-private address**; plus the frame cap, the connection caps, and a log with no plaintext in it. **The numbers the mobile experience hangs on are measured here, not assumed**: bytes and round-trip time for a long streaming turn over Wi-Fi, with and without the pipeline, and the phone-side decode cost that is now the binding constraint instead of bandwidth. |
| **3** | **Pairing, and Settings › Remote.** The `remote` IPC group (all `never` remotely), the `remote.state` event, two new `ActivityKind`s, the master switch, the port setting, the address shown as the phone will use it, the QR with a live address, the two-step pairing dialog with the typed SAS, the devices list with per-capability switches and countdowns, manual-address help, `powerMonitor` suspend/resume, `before-quit`, and re-rendering the QR when an interface changes. `ARCHITECTURE.md` §4/§4c/§5.10/§5.20 and `DESIGN.md` §6.15 land in this same change. |
| **4** | **The phone, read-only.** `apps/mobile`: camera pairing, manual `host:port` entry, the Local Network permission and the ATS declaration verified on a device, and on Android the cleartext declaration without which a release build cannot connect at all (§5.3), secure storage behind biometrics, the generic `MuxApi` proxy, cold sync with the load buffer, the encrypted cache (not built yet), Sessions and the Session transcript. Done on a real phone on the owner's own network, with time-to-first-token, bytes per minute and battery measured, and with "not on this network", "Mac asleep", a connect that failed and "permission denied" each shown correctly rather than as a spinner. Note the phone never claims "the Mac is not listening": React Native hands it one opaque error, so a failed connect names its possibilities instead of asserting a cause (§9). |
| **5** | **The write path and the Approvals inbox:** composer, send/queue/send now/Stop — the phone's send now is `conversations.send` with `interrupt: true`, the desktop's ⌘↵, which takes the message into the running turn (or, on an older CLI, interrupts it first) and never stops background agents, and its Stop stops the turn alone (ARCHITECTURE §5.8, TF 5.8), permission cards (ordinary, ExitPlanMode, AskUserQuestion), hold-to-allow, "Always allow" behind `rules`, the model/effort/mode sheets, the account switcher, the full continue-on flow, and the local notifications of §6 (not built yet). Adversarial tests over the wire. |
| **6** | **The remaining views:** Diff, Files, Tasks, Agents, Routines, Browser, Activity, search, and the "show full result" path for trimmed output. Built so far: the Inbox deck, which replaced the Approvals list, and the Agents wall with its Stops — per agent, per workflow and Stop all (§7.1). |
| **7** | **Terminal behind `shell`:** the headless-xterm bridge, the network-less xterm WebView, the accessory key bar, snapshot-on-reattach. |
| **8** | **Hardening and TestFlight:** control-lane padding, the elevated-action counter and audit entries, the `powerSaveBlocker` with its honest closed-lid copy, a **hostile-LAN simulator** (an on-path proxy, an ARP-spoofed address, a wrong static key, a replayed handshake, a peer that holds the socket open and drops frames), the lost-phone drill, the privacy decision about the Expo prebuild artefacts, TestFlight, and **this document revised against what actually shipped**. |

### 8.1 Parked: if a relay is ever added

Not in the plan, kept because it was designed in detail and because §5.6 says it slots in behind the same protocol. Two phases' worth
of work, and it changes no frame and no policy entry.

**The relay.** `apps/relay` (`muxcode-relay`): Node 22 and TypeScript, `node:http` plus `ws`, no framework, no ORM, no Redis, on the
order of 400 lines. A byte pipe that understands nothing: it never holds a key and never sees plaintext, and it imports
`@muxcode/protocol` only in its tests. `POST /v1/register`, `/v1/pair/claim`, `/v1/devices/issue`, `/v1/devices/revoke`, `/v1/push`,
and `WS /v1/socket?room=<id>&as=mac|device` with the bearer token in `Sec-WebSocket-Protocol` and never in the URL.
`roomId = base64url(SHA256("muxcode/room" ‖ macPub))` — derived, never stored. Tokens are **stateless HMACs** over
`(role ‖ roomId ‖ deviceRef ‖ exp)` under one `RELAY_SECRET` the Mac never sees, so a restart needs no store; `RELAY_ALLOWED_MACS`
pins the owner's own Mac, which for a one-person service is the entire abuse story. Nothing on disk: rooms, pairings, rate-limit
buckets keyed by a hashed /24, and a best-effort revoked-ref set, all in memory. **Zero buffering of application frames** — an absent
peer is `4404` and the client retries — which is what makes "the relay never holds your data" structural rather than a promise, and it
is why resumption is resync-always. One unencrypted, explicitly untrusted `peer_online` / `peer_offline` control byte, a hint and never
state. Logs with no bodies, no tokens and no identifiers in any path, because a platform router logs paths.
A hosted relay also drags its host's behaviour into the design — on Heroku it was a 55-second idle router, dynos cycling daily, and an
ephemeral filesystem, which between them produced the heartbeat, "a socket close is routine, not an incident", and the no-database
rule. Only the heartbeat survived onto the LAN. And §1.1 grows its hostile-relay column back: metadata, denial of service, a delayed
approval the Mac refuses as stale, and no ability to read, forge, replay or pair.

**Push.** `POST /v1/push` with `{ token, platform, k, s, n, b }`, the relay mapping `k` to one of six fixed strings and forwarding to
APNs (token auth) or FCM v1. `sessionRef` is an opaque per-device HMAC of the conversation id, so notifications collapse per session
and mean nothing to the relay. `b` is a ≤180 B blob — `{ conversationId, requestId, sessionTitle, toolLine, sentAt }` — sealed with
XChaCha20-Poly1305 under `pushKey = HKDF(handshakeHash, "muxcode/push/v1", 32)` derived at pairing (§4.1 would derive it again), which
an iOS **notification service extension** decrypts **locally, with no network**, rewriting the body to the real one and dropping blobs
older than five minutes or with a `requestId` it has already seen. On Android a background handler does the same, with Doze delay as a
stated caveat and the canned string as the fallback. The push token lives on the Mac in the encrypted registry, never on the server. A
test asserts the outgoing APNs/FCM body contains no session title, project name, conversation id or prompt text. This is the only part
of §11 that would change: it needs the Apple Developer enrolment's APNs key.

---

## 9. Honest limits

State these in the UI, not only here. A feature that looks broken is worse than a feature that explains itself.

- **It only works on the same network.** The phone has to be on the same LAN as the Mac, with peer-to-peer traffic allowed (§5.4).
  Away from home remote control is not degraded, it is **absent**. So the app never shows a bare spinner: it names which of the three
  states it is in — not on this network, a connection that failed the instant it was tried, the Mac is asleep — because each has a
  different answer and a `bye{reason:'sleep'}`, a timeout and an immediate failure distinguish them cheaply. The last of those is a
  group rather than a cause: React Native reports one opaque error, so the phone names what it could be (nothing listening, no
  network on this phone, or the platform refusing a local connection — §5.3) and never asserts one of them. Tailscale restores
  access with one setting and no protocol change (§5.6).
- **A sleeping Mac means no remote control.** A closed lid sleeps the Mac and no `powerSaveBlocker` changes that. The Mac sends
  `bye{reason:'sleep'}` on `powerMonitor 'suspend'` so the phone can say "Your Mac is asleep" with a last-connected time, and
  reconnects on `'resume'`. An optional "keep the Mac awake while a phone is connected" setting helps only with the lid open, and must
  say so. Because there are no notifications (§6), a sleeping Mac is simply silent: the work waits.
- **No notifications when the app is closed, and iOS closes it quickly.** iOS suspends background sockets within seconds, so
  "connected" means "on screen, or very recently backgrounded", and there is no push to fill the gap (§6). A phone in a pocket will
  not tell the owner that a session is waiting; the Inbox on open is the mechanism. **This is the single biggest thing the
  LAN decision costs**, and the one to say out loud before anyone builds a habit around it.
- **A locked phone drops the socket, and reconnecting is cheap.** One IK round trip plus a cold sync, which on a LAN is fast enough to
  feel instant, and the 90-second owner grace keeps the phone's pty and git watches alive across a lock-screen blip (§2.5).
- **Streaming a transcript to a phone is not free, but the constraint moved.** On a LAN the bytes are cheap; what hurts is the phone's
  own JSON decoding, layout and battery. The coalescer, the guarded append deltas, the trimmed tool results and the downscaled blobs
  stay for that reason, and a low-data mode that streams only `session.state` and the newest assistant text stays as the fallback —
  measured in Phase 2 with the headless probe, not claimed.
- **Losing the Mac's `safeStorage` blob means re-pairing every device**, in person. A keychain reset, a restore or a Migration
  Assistant move does it. The UI must say that rather than showing an authentication error.
- **Fragile by design, degrading on purpose.** The weakest single component is xterm in a WebView, which is why the terminal is last
  and capability-gated. And an App Store submission would have to explain a remote-shell app, so plan on a TestFlight-only life.
- **No post-quantum protection in v1.** Someone recording ciphertext today, plus a future quantum attacker, could read old transcripts.
  Collecting it now takes being on the owner's own network while they work, which is a genuinely smaller exposure than a server that
  kept everything — but it is the same named risk, and an ML-KEM-768 hybrid psk is the same small later change.

---

## 10. Anthropic's terms

Read TF 8.2 first; this paragraph is the reading, not the source. The legal and compliance page says subscription OAuth is for
"ordinary use of Claude Code", that advertised limits "assume ordinary, individual usage", and that developers "may not collect,
store, or intermediate Claude.ai credentials or session tokens"; press coverage quotes Anthropic saying third-party harnesses using
Claude subscriptions are prohibited. The same page also does not prevent an end user from signing in to the **unmodified** Claude
Code binary with their own subscription, which is the lane MuxCode already sits in.

Remote control is designed to stay in that lane. It touches no credential: the unmodified binary owns every token, sign-in, sign-out
and setup are permanently `never` (§1.4), nothing reads the keychain, no config directory ever leaves the Mac, and with no relay in
the path **no byte of remote control leaves the network the Mac is on**. The honest framing is *a remote keyboard and screen for the
owner's own Mac*. The residual risk is real anyway, and worth naming: handing someone the phone — and the Wi-Fi password — is handing
them the subscription, which **would** be sharing; and pushing usage across accounts from a phone is the most exposed thing in the
whole app. The guardrails that keep it defensible are therefore not optional: one owner, one Mac, no server and no account anywhere,
no invite link and no transferable pairing (a device has to be in the room, with six digits typed at the Mac), a visible device count,
remote access off by default, no automatic failover, and never remotely-triggered unattended scheduling. Being LAN-only is itself a
guardrail — there is no link to hand out — and that is a reason to think twice before §5.6 ever relaxes it. Expect that consumer terms
do not positively bless any of this. The worst case is account action rather than a technical failure, the decision is the owner's, and
the README's note on Anthropic's terms carries the sentence about remote control that this asked for.

---

## 11. What the owner needs to provide

| # | What | Why, and when it is needed |
|---|---|---|
| 1 | **An Apple Developer Program enrolment** (the paid one, about $99/year) — the owner has one | TestFlight, and a build that does not re-sign itself every seven days, which is what makes a free account unusable in practice. No APNs key and no notification service extension are needed now (§6); they come back only with a relay (§5.6). |
| 2 | **A phone to pair, and physical access to the Mac** | Pairing needs six digits typed at the Mac, and so does arming any capability. |
| 3 | **A Wi-Fi network where the Mac and the phone can see each other** | Same LAN, peer traffic allowed, no full-tunnel VPN in the way (§5.4). In practice, the owner's home network. |
| 4 | **Ideally, a reserved DHCP lease for the Mac** | Not required — the phone finds a Mac that moved through its DNS-SD announcement (§2.2, §5.1) — it just stops the address moving in the first place, and it is what keeps a network that filters multicast working (§5.4). |
| 5 | **An Expo account** (a free one is enough), for an iPhone or iPad build | EAS builds and signs the iOS app (§7, "Building through EAS"); the paid Apple enrolment above is what it signs with. The EAS project id stays on the owner's Mac (`apps/mobile/eas.local.json`), never in the tree. Not needed for the Android APK. |

**No hosted service, no relay app, no region to choose, no domain and no monthly cost.** The running cost of remote control is the
Apple enrolment and nothing else; EAS's free tier covers an owner's own builds.

### 11.1 Decisions still open

- **Does the `shell` capability ship at all?** `shell` and `bypass` together turn a lost phone into arbitrary code execution as the
  Mac's user. They can be built and left off by default, which is the plan, or `shell` can be dropped from v1 entirely and the
  Terminal screen omitted. That is a personal risk call, not an engineering one.
- **A fixed port, or a random one shown in the UI?** The plan is fixed 7845 with an ephemeral fallback when it is taken, because a
  predictable address is easier to type and to support. An owner who would rather not advertise a known port can invert that default;
  it buys obscurity and nothing more, since §1.1 does not rely on the port being secret.
- **Eight paired devices, or fewer?** Multiple devices (a phone plus a tablet, or a spare) is the thing that most resembles account
  sharing if a device ever leaves the owner's hands. Being LAN-only makes a stray device less *reachable*, not less trusted.
- **An optional relay, later?** §5.6 costs a phase, and is what push would need. Tailscale is decided (§11.2).
- **Staying awake.** Is the owner willing to run a clamshell or caffeinated setup when they expect to use this, or does the app ship
  the "keep the Mac awake" setting and accept that it only helps with the lid open?

### 11.2 Decided

- **Access away from home: Tailscale, switched on by the owner** (2026-11-01, §5.6). Off by default; "it cannot be reached from outside this network" stays true until it is on.
- **iOS and Android both.** Android is built: a universal release APK from `npm run apk -w apps/mobile`, signed with the debug keystore, for
  the owner's own devices (§7). Android costs no FCM service account because there is no push at all.
- **Advertise over DNS-SD: yes.** Decided on 2026-10-22, after paired phones kept losing a Mac whose address had moved — a new lease,
  another network, a port that fell back — with no way back but a typed address the owner had to find, or pairing again. The Mac
  announces `_muxcode._tcp` while the listener is bound and the phone finds it by an id derived from the pinned key (§2.2, §5.1). The
  cost is the one §11.1 used to weigh, convenience against quiet: the network can see that a MuxCode is listening, on which port, at
  which `.local` host name, under an id that is the same on every network, and that a phone browsing for it has MuxCode paired (§5.1).
  It is kept as small as it goes: no computer name in the instance name, nothing announced while remote control is off — a crash's
  orphaned announcement is swept at the next launch — and nothing in it trusted.
- **Expo prebuild artefacts are not committed.** `ios/` and `android/` are gitignored and regenerated by `expo prebuild --clean` from
  `app.config.ts`, which keeps the Apple team id, bundle identifiers and provisioning references out of the public tree. A native edit
  therefore has to become a config plugin, as `plugins/withAndroidLanCleartext.ts` and `plugins/withSceneLifecycle.ts` do.
- **The iPad is a tablet layout, not a scaled phone** (2026-11-12). `supportsTablet` is on, an iPad turns every way and multitasks,
  and the layout follows the window — 700 pt and wider is the tablet's (DESIGN §6.17 "On a tablet"). The subset, the policy table and
  the capabilities are the phone's: a tablet is the same paired device in a bigger frame, and counts against the same eight.
- **iOS builds through EAS** (2026-11-12). `apps/mobile/eas.json`: an internal (ad hoc) `preview` build for the owner's registered
  devices and a store `production` build for TestFlight, with no `channel` (no over-the-air updates, §7). The EAS project id and the
  Expo account stay off the tree (`app.config.ts` `easProjectId`); EAS holds the signing credentials, as it does for any EAS app.
