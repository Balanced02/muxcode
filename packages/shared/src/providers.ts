// Agent providers (docs/ARCHITECTURE.md §2e): which CLI runs a session, and what each one can do. Pure TS: no node/electron imports, so
// the renderer, the phone and main read one table.
//
// Claude is the absence of a tag: only the literals `provider: 'grok'`, `'copilot'` and `'codex'` are ever stored, on an Account, a
// Segment, a ScanCandidate or a LiveSessionState, so every Claude record and payload stays byte-identical to what an older build wrote
// (and reads). A UsageSnapshot is tagged only for Grok. Grok runs over ACP (`grok agent --no-leader stdio`, TF 10.5). Copilot runs over
// ACP (`copilot --acp --stdio`). Codex runs over its own JSON-RPC (`codex app-server`, TF 13.1). Clients gate on `PROVIDER_CAPS[providerOf(…)]`; main refuses whatever a stale client still offers.

import type { Conversation, EffortLevel, HandoffMode, PermissionMode, SlashCommandInfo } from './models';

export type AgentProvider = 'claude' | 'grok' | 'copilot' | 'codex';

/** Absent = Claude. Only the literals 'grok', 'copilot' and 'codex' are ever stored, so every Claude record stays byte-identical. */
export interface ProviderTagged { provider?: 'grok' | 'copilot' | 'codex' }

/** 'grok', 'copilot' or 'codex' only for those literals; anything else (absent, junk) is Claude. */
export const providerOf = (x: ProviderTagged | null | undefined): AgentProvider =>
  x?.provider === 'grok' ? 'grok' : x?.provider === 'copilot' ? 'copilot' : x?.provider === 'codex' ? 'codex' : 'claude';

/**
 * Grok, Copilot and Codex: the providers MuxCode runs on an AgentDriver (GrokDriver, CopilotDriver, CodexDriver), not claude's stream-json. Each keeps its own model,
 * effort and transcript, has no keychain item and no Claude TUI. Test this rather than naming the providers, so a new one lands everywhere.
 */
export const runsOnDriver = (p: unknown): p is 'grok' | 'copilot' | 'codex' => p === 'grok' || p === 'copilot' || p === 'codex';

/**
 * Grok's always-approve (`_meta.yoloMode`) round trip is proven: the Phase 0 capture (TF 10.12) saw it honoured on `session/new`,
 * `session/resume` and `session/load`, in both directions, and read back in `_x.ai/sessions/changed.yolo`. So a Grok session may run
 * Bypass — still only behind the Settings opt-in (`allowBypassPermissions`), exactly as a Claude session.
 */
export const GROK_BYPASS_VERIFIED = true;

/**
 * What `accounts.beginLogin({ provider: 'grok' })` says when no grok was resolved at all (no `AppInfo.grokBinary`; a resolve that found
 * none says its own `warning` instead). Main and the renderer mock say the same.
 */
export const GROK_SIGN_IN_UNAVAILABLE = "Adding a Grok account needs the grok CLI, which wasn't found on this Mac";

/** What `accounts.submitLoginCode` says to a Grok attempt: its device code is typed at xAI, not pasted into MuxCode (ipc.ts). */
export const GROK_NO_CODE_TO_PASTE = 'Grok sign-in has no code to paste';

/**
 * What MuxCode says wherever a session would start, run or move on a Grok account or segment while the Mac runs no Grok sessions: no
 * grok was resolved at all (`AppInfo.grokBinary` absent — the resolve failed, or an older Mac). A grok that was looked for and not found
 * still counts as Grok sessions on: starting one then refuses with that resolve's `warning`, which says what to install. Main refuses
 * with it; clients show it on the choice they disable (`newSessionUnavailable`, `handoffUnavailable`). It is also the fence a path that
 * runs `claude` refuses a Grok account or segment with.
 */
export const GROK_SESSIONS_UNAVAILABLE = "Grok sessions need the grok CLI, which wasn't found on this Mac";

/** Why a Grok account can't be the default account, the app's or a project's (v1, ARCHITECTURE §2e): main refuses it, selects grey it. */
export const GROK_NO_DEFAULT = "A Grok account can't be the default account yet";

/** Why a routine can't run on a Grok account (v1, ARCHITECTURE §2e, §5.17): refused when saved, a run skipped with it. */
export const GROK_NO_ROUTINES = "Routines don't run on Grok accounts yet";

/**
 * Why a Grok session has no Claude TUI, no copyable resume command and never hands over to a terminal (grok design D18): grok keeps no
 * registry of its live processes, so a `grok` the owner ran on the session could not be detected (§0 rule 6, TF 10.11 q9), and
 * `claude --resume` cannot open a Grok session. A v1 limit, whatever grok is installed.
 */
export const GROK_NO_TERMINAL = "A Grok session doesn't run in a terminal: a second Grok process on it could not be detected";

/**
 * The scan candidate of the default Grok home (`configDir` null = GROK_HOME unset, `~/.grok`; ARCHITECTURE §5.6): never a Claude key
 * (`<default>` or a config dir), so a Claude profile and a Grok home never share an import card.
 */
export const GROK_DEFAULT_CANDIDATE_KEY = 'grok:<default>';

/**
 * What `accounts.beginLogin({ provider: 'copilot' })` says when no copilot was resolved at all (no `AppInfo.copilotBinary`; a resolve
 * that found none says its own `warning` instead).
 */
export const COPILOT_SIGN_IN_UNAVAILABLE = "Adding a Copilot account needs the copilot CLI, which wasn't found on this Mac";

/** What `accounts.submitLoginCode` says to a Copilot attempt: its device code is typed at GitHub, not pasted into MuxCode. */
export const COPILOT_NO_CODE_TO_PASTE = 'Copilot sign-in has no code to paste';

/**
 * What MuxCode says wherever a session would start, run or move on a Copilot account or segment while the Mac runs no Copilot sessions:
 * no copilot was resolved at all (`AppInfo.copilotBinary` absent). A copilot that was looked for and not found still counts as Copilot
 * sessions on: starting one then refuses with that resolve's `warning`.
 */
export const COPILOT_SESSIONS_UNAVAILABLE = "Copilot sessions need the copilot CLI, which wasn't found on this Mac";

/** Why a Copilot account can't be the default account (v1): main refuses it, selects grey it. */
export const COPILOT_NO_DEFAULT = "A Copilot account can't be the default account yet";

/** Why a routine can't run on a Copilot account (v1): refused when saved, a run skipped with it. */
export const COPILOT_NO_ROUTINES = "Routines don't run on Copilot accounts yet";

/**
 * Why a Copilot session has no Claude TUI and never hands over to a terminal: `claude --resume` cannot open a Copilot session, and a
 * second `copilot` the owner ran on it is not a process MuxCode tracks.
 */
export const COPILOT_NO_TERMINAL = "A Copilot session doesn't run in a terminal: a second Copilot process on it could not be detected";

/** The scan candidate of the default Copilot home (`configDir` null = COPILOT_HOME unset, `~/.copilot`). */
export const COPILOT_DEFAULT_CANDIDATE_KEY = 'copilot:<default>';

/** What `accounts.beginLogin({ provider: 'codex' })` says when no codex was resolved at all (no `AppInfo.codexBinary`). */
export const CODEX_SIGN_IN_UNAVAILABLE = "Adding a Codex account needs the codex CLI, which wasn't found on this Mac";

/** What `accounts.submitLoginCode` says to a Codex attempt: its code is typed at OpenAI, not pasted into MuxCode. */
export const CODEX_NO_CODE_TO_PASTE = 'Codex sign-in has no code to paste';

/**
 * What the device-code sign-in shows beside its code (TF 13.3): the ChatGPT setting has to be on, and with it off, or a code left unused,
 * nothing comes back, so the dialog says so rather than only waiting.
 */
export const CODEX_DEVICE_CODE_HINT = 'If the code is refused, turn on "Enable device code sign-in for Codex" in your ChatGPT security settings, then try again.';

/** Why a session can't start, run or move on a Codex account or segment while the Mac runs no Codex sessions (no `AppInfo.codexBinary`). */
export const CODEX_SESSIONS_UNAVAILABLE = "Codex sessions need the codex CLI, which wasn't found on this Mac";

/** Why a Codex account can't be the default account (v1): main refuses it, selects grey it. */
export const CODEX_NO_DEFAULT = "A Codex account can't be the default account yet";

/** Why a routine can't run on a Codex account (v1): refused when saved, a run skipped with it. */
export const CODEX_NO_ROUTINES = "Routines don't run on Codex accounts yet";

/** Why a Codex session has no Claude TUI and never hands over to a terminal: `claude --resume` cannot open it, and MuxCode runs it over app-server only. */
export const CODEX_NO_TERMINAL = "A Codex session doesn't run in a terminal: MuxCode runs it through Codex's app server";

/** What a resume says when another Codex client holds the thread (TF 13.7), e.g. the ChatGPT app on the same home. */
export const CODEX_THREAD_BUSY = 'Another Codex client is working in this session. Close it there, then try again.';

/** The scan candidate of the default Codex home (`configDir` null = CODEX_HOME unset, `~/.codex`). */
export const CODEX_DEFAULT_CANDIDATE_KEY = 'codex:<default>';

/** The scan candidate key an account answers to: Claude's configDir, or a `grok:` / `copilot:` / `codex:` home. */
export function candidateKeyOf(a: ProviderTagged & { configDir: string | null }): string {
  const provider = providerOf(a);
  if (provider === 'grok') return a.configDir === null ? GROK_DEFAULT_CANDIDATE_KEY : `grok:${a.configDir}`;
  if (provider === 'copilot') return a.configDir === null ? COPILOT_DEFAULT_CANDIDATE_KEY : `copilot:${a.configDir}`;
  if (provider === 'codex') return a.configDir === null ? CODEX_DEFAULT_CANDIDATE_KEY : `codex:${a.configDir}`;
  return a.configDir ?? '<default>';
}

/** GROK_SESSIONS_UNAVAILABLE when any of these (an account, a segment, a session's state) is Grok, else undefined. */
export function grokSessionsUnavailable(...tagged: readonly (ProviderTagged | null | undefined)[]): string | undefined {
  return tagged.some((x) => providerOf(x) === 'grok') ? GROK_SESSIONS_UNAVAILABLE : undefined;
}

/** COPILOT_SESSIONS_UNAVAILABLE when any of these is Copilot, else undefined. */
export function copilotSessionsUnavailable(...tagged: readonly (ProviderTagged | null | undefined)[]): string | undefined {
  return tagged.some((x) => providerOf(x) === 'copilot') ? COPILOT_SESSIONS_UNAVAILABLE : undefined;
}

/** CODEX_SESSIONS_UNAVAILABLE when any of these is Codex, else undefined. */
export function codexSessionsUnavailable(...tagged: readonly (ProviderTagged | null | undefined)[]): string | undefined {
  return tagged.some((x) => providerOf(x) === 'codex') ? CODEX_SESSIONS_UNAVAILABLE : undefined;
}

/** GROK_NO_DEFAULT, COPILOT_NO_DEFAULT or CODEX_NO_DEFAULT for that provider's account, else undefined. */
export function defaultAccountUnavailable(account: ProviderTagged | null | undefined): string | undefined {
  const provider = providerOf(account);
  if (provider === 'grok') return GROK_NO_DEFAULT;
  if (provider === 'copilot') return COPILOT_NO_DEFAULT;
  if (provider === 'codex') return CODEX_NO_DEFAULT;
  return undefined;
}

/** Why a routine can't use this account: Grok, Copilot and Codex are refused, a Claude account is not. */
export function routineAccountUnavailable(account: ProviderTagged | null | undefined): string | undefined {
  const provider = providerOf(account);
  if (provider === 'grok') return GROK_NO_ROUTINES;
  if (provider === 'copilot') return COPILOT_NO_ROUTINES;
  if (provider === 'codex') return CODEX_NO_ROUTINES;
  return undefined;
}

/**
 * Why a client's new-session picker can't start a session on `account`, else undefined: a Grok account only while the Mac runs Grok
 * sessions (`grokSessions`: `AppInfo.grokBinary` present), a Copilot account only while it runs Copilot sessions (`copilotSessions`:
 * `AppInfo.copilotBinary` present; absent means off, as for Grok). Main refuses `conversations.create` the same way. A handoff to or from
 * either has the same gate (handoffUnavailable).
 */
export function newSessionUnavailable(
  account: ProviderTagged | null | undefined, grokSessions: boolean, copilotSessions = false, codexSessions = false,
): string | undefined {
  if (providerOf(account) === 'grok' && !grokSessions) return GROK_SESSIONS_UNAVAILABLE;
  if (providerOf(account) === 'copilot' && !copilotSessions) return COPILOT_SESSIONS_UNAVAILABLE;
  if (providerOf(account) === 'codex' && !codexSessions) return CODEX_SESSIONS_UNAVAILABLE;
  return undefined;
}

/**
 * Why a handoff (or its summary's regenerate) from a session on `from` to `to` can't run at all, else undefined: GROK_SESSIONS_UNAVAILABLE
 * when either side is Grok and the Mac runs no Grok sessions (`grokSessions`, as newSessionUnavailable's); COPILOT_SESSIONS_UNAVAILABLE the
 * same way for Copilot (`copilotSessions`, absent means off). Main refuses it the same way
 * (SessionManager.assertCanContinueOn), before anything stops; with Grok sessions on, the modes are handoffModes'.
 */
export function handoffUnavailable(
  from: ProviderTagged | null | undefined, to: ProviderTagged | null | undefined, grokSessions: boolean, copilotSessions = false, codexSessions = false,
): string | undefined {
  const grok = grokSessions ? undefined : grokSessionsUnavailable(from, to);
  if (grok) return grok;
  if (!copilotSessions && [from, to].some((x) => providerOf(x) === 'copilot')) return COPILOT_SESSIONS_UNAVAILABLE;
  if (!codexSessions && [from, to].some((x) => providerOf(x) === 'codex')) return CODEX_SESSIONS_UNAVAILABLE;
  return undefined;
}

/** The company each provider's account belongs to: who a handoff to it sends the conversation to (orgLabel). */
export const PROVIDER_COMPANY: Readonly<Record<AgentProvider, 'Anthropic' | 'xAI' | 'GitHub' | 'OpenAI'>> = {
  claude: 'Anthropic', grok: 'xAI', copilot: 'GitHub', codex: 'OpenAI',
};

/**
 * Whether a move from a session on `from` to `to` changes provider (Claude ↔ Grok). What the handoff carries — the summary, or the
 * owner's first message — then goes to another company, so the acknowledgement is required whatever `confirmCrossOrgSwitch` says
 * (grok design R6; SwitchPreview.crossesProvider). An unknown source is a Claude one, as handoffModes reads it.
 */
export function crossesProvider(from: ProviderTagged | null | undefined, to: ProviderTagged | null | undefined): boolean {
  return providerOf(from) !== providerOf(to);
}

/** How a provider takes a permission mode: switched in the running process, by a restart at the next idle boundary, or not at all. */
export type ModeSupport = 'live' | 'restart' | 'unsupported';

export interface ProviderCaps {
  name: 'Claude' | 'Grok' | 'Copilot' | 'Codex';
  permissionModes: Readonly<Record<PermissionMode, ModeSupport>>;
  sendNow: boolean;            // grok false: ⌘↵ queues at the front and cancels the turn (SessionManager's send-now fallback)
  images: boolean;             // grok true: image blocks are sent whatever initialize advertises for promptCapabilities.image (false on 1.0.62, true on 1.0.77; TF 10.5, 10.14)
  ultracode: boolean; chrome: boolean; agentBrowser: boolean; computer: boolean;
  backgroundAgents: boolean;   // the Agents tab, time limits, Stop chips
  planCard: boolean; questionCard: boolean;
  denyEndsTurn: boolean;       // grok true: ACP's reject_once ends the whole turn (TF 10.5)
  claudeTui: boolean;          // "Open in Claude TUI"
  terminalCommand: boolean;    // a copyable resume command
  regenerateOnTarget: boolean; // can host the handoff summary's regenerate turn
  renameInCli: boolean;        // rename_session
  autoCompactPct: boolean;
}

export const PROVIDER_CAPS: Readonly<Record<AgentProvider, ProviderCaps>> = {
  claude: {
    name: 'Claude',
    // Bypass is the one mode a Claude process cannot enter live: it needs a respawn with the opt-in flag (§5.8 setPermissionMode).
    permissionModes: { default: 'live', acceptEdits: 'live', plan: 'live', auto: 'live', bypassPermissions: 'restart', dontAsk: 'live' },
    sendNow: true, images: true, ultracode: true, chrome: true, agentBrowser: true, computer: true, backgroundAgents: true,
    planCard: true, questionCard: true, denyEndsTurn: false, claudeTui: true, terminalCommand: true, regenerateOnTarget: true,
    renameInCli: true, autoCompactPct: true,
  },
  grok: {
    name: 'Grok',
    // ACP opens a session with `_meta.yoloMode` and nothing else that sets a mode (TF 10.7), so Ask ↔ Bypass is a restart with the
    // other value and the rest are not offered. `session/set_mode` does not change permissions (TF 10.7).
    permissionModes: {
      default: 'restart', bypassPermissions: GROK_BYPASS_VERIFIED ? 'restart' : 'unsupported',
      acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', dontAsk: 'unsupported',
    },
    sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false,
    planCard: false, questionCard: false, denyEndsTurn: true, claudeTui: false, terminalCommand: false, regenerateOnTarget: false,
    renameInCli: false, autoCompactPct: false,
  },
  copilot: {
    name: 'Copilot',
    // Model, effort and allow-all are process flags (`--model`, `--effort`, `--allow-all`), so Ask ↔ Bypass restarts. The other modes
    // are not offered. Bypass still needs Settings › allowBypassPermissions, the same opt-in as Grok; the CLI's answer to the flag is
    // the driver's error when the combination is refused. Nothing here claims a live capture of that flag.
    permissionModes: {
      default: 'restart', bypassPermissions: 'restart',
      acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', dontAsk: 'unsupported',
    },
    sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false,
    planCard: false, questionCard: false, denyEndsTurn: false, claudeTui: false, terminalCommand: false, regenerateOnTarget: false,
    renameInCli: false, autoCompactPct: false,
  },
  codex: {
    name: 'Codex',
    // A thread opens with an approval policy and a sandbox: Ask is `untrusted` + `workspace-write`, Bypass `never` + `danger-full-access`
    // (TF 13.9), so Ask ↔ Bypass restarts, as on Grok and Copilot. Bypass still needs Settings › allowBypassPermissions. A declined
    // command does not end the turn (TF 13.9). Images go as `localImage` paths (TF 13.10).
    permissionModes: {
      default: 'restart', bypassPermissions: 'restart',
      acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', dontAsk: 'unsupported',
    },
    sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false,
    planCard: false, questionCard: false, denyEndsTurn: false, claudeTui: false, terminalCommand: false, regenerateOnTarget: false,
    renameInCli: false, autoCompactPct: false,
  },
};

/**
 * The provider a session runs on now: Grok when its live state says so, else its latest segment's, else its account's (LiveSessionState's
 * own rule). An untagged live state is not read as Claude's: main tags it only when it knows, and a session that has not started yet
 * has a live state too. Every client gates a session's controls on `PROVIDER_CAPS[sessionProvider(…)]`.
 */
export function sessionProvider(
  live: ProviderTagged | null | undefined, latestSegment: ProviderTagged | null | undefined, account: ProviderTagged | null | undefined,
): AgentProvider {
  if (runsOnDriver(live?.provider)) return live.provider;
  return providerOf(latestSegment ?? account);
}

/** The segment with the highest index (the newest run of the conversation), else undefined. */
export function latestSegmentOf<S extends { index: number }>(segments: readonly S[] | null | undefined): S | undefined {
  let latest: S | undefined;
  for (const s of segments ?? []) if (!latest || s.index > latest.index) latest = s;
  return latest;
}

/** The controls a provider without them leaves out or disables: each is a `PROVIDER_CAPS` flag. */
export type ProviderFeature = 'images' | 'ultracode' | 'chrome' | 'agentBrowser' | 'computer' | 'backgroundAgents';

/** Why each Claude-only control is off on a Grok session, worded for its disabled control and for main's refusal. */
const GROK_FEATURE_REASONS: Readonly<Record<ProviderFeature, string>> = {
  images: "Image attachments are turned off for this Grok session",               // unused while PROVIDER_CAPS.grok.images is true
  ultracode: "Ultracode is Claude Code's workflow orchestration; Grok doesn't have it",
  chrome: "Claude in Chrome isn't available on Grok sessions",
  agentBrowser: "The agent browser isn't available on Grok sessions yet",          // its MCP server is Claude's (§5.19)
  computer: "Computer control isn't available on Grok sessions yet",               // its MCP server is Claude's (§5.21)
  backgroundAgents: "MuxCode can't show Grok's background work yet",               // its shape is unknown (TF 10.9)
};

/** Why `feature` is off on a session of `provider` (its disabled control's reason), or undefined when the provider has it. */
export function featureUnavailableReason(feature: ProviderFeature, provider: AgentProvider): string | undefined {
  if (PROVIDER_CAPS[provider][feature]) return undefined;
  return (provider === 'grok' ? GROK_FEATURE_REASONS[feature] : undefined) ?? `Not available on ${PROVIDER_CAPS[provider].name} sessions`;
}

/**
 * The model, effort and ultracode a session's controls read and change. `Conversation.model`, `effort` and `ultracode` are Claude's; a
 * Grok session's are `agentSettings.grok`, a Copilot session's `agentSettings.copilot`, a Codex session's `agentSettings.codex` (so a round trip keeps the Claude model), and
 * ultracode is Claude Code's own. A model absent = nothing chosen: the session opens on its home's default (`AccountModel.isDefault`).
 */
export function sessionModelSettings(
  c: Pick<Conversation, 'model' | 'effort' | 'ultracode' | 'agentSettings'> | null | undefined, provider: AgentProvider,
): { model?: string; effort?: EffortLevel | null; ultracode: boolean } {
  if (runsOnDriver(provider)) {
    const own = c?.agentSettings?.[provider];
    return { ...(own?.model ? { model: own.model } : {}), ...(own?.effort !== undefined ? { effort: own.effort } : {}), ultracode: false };
  }
  return { ...(c?.model ? { model: c.model } : {}), ...(c?.effort !== undefined ? { effort: c.effort } : {}), ultracode: c?.ultracode === true };
}

/** Why each unsupported mode is off on Grok, worded for the disabled menu row and main's refusal. */
const GROK_MODE_REASONS: Readonly<Partial<Record<PermissionMode, string>>> = {
  acceptEdits: 'Grok over ACP has no Accept edits mode',                           // TF 10.7: ACP has no knob for it
  dontAsk: "Grok over ACP has no Don't ask mode",                                  // TF 10.7
  plan: "Grok's plan mode is not supported yet",                                   // leaving it is unverified (TF 10.7)
  auto: "Grok's auto mode is not supported yet",                                   // `_meta.autoMode` is never sent true (TF 10.7)
  bypassPermissions: 'Bypass on Grok is not verified yet',                         // only while GROK_BYPASS_VERIFIED is false
};

/** The reason `mode` is not available on `provider`, or undefined when it is. The Settings bypass opt-in is a separate gate. */
export function permissionModeUnavailableReason(mode: PermissionMode, provider: AgentProvider): string | undefined {
  if (PROVIDER_CAPS[provider].permissionModes[mode] !== 'unsupported') return undefined;
  return (provider === 'grok' ? GROK_MODE_REASONS[mode] : undefined) ?? `${PROVIDER_CAPS[provider].name} has no ${mode} mode`;
}

/**
 * The mode a provider actually runs for a stored `Conversation.permissionMode`: the stored one when the provider supports it, else
 * `default` (Ask). Never persisted — the stored mode is kept for a later segment on a provider that has it.
 */
export function effectiveModeFor(provider: AgentProvider, stored: PermissionMode): PermissionMode {
  return PROVIDER_CAPS[provider].permissionModes[stored] === 'unsupported' ? 'default' : stored;
}

const ALL_HANDOFF_MODES: readonly HandoffMode[] = ['full_history', 'summary', 'clean'];
const SUMMARY_OR_CLEAN: readonly HandoffMode[] = ['summary', 'clean'];

/**
 * The handoff modes a move from `from` to `to` can use: Claude → Claude all three; any pair involving Grok `summary` and `clean` only
 * (Claude ↔ Grok full history is impossible on 1.0.77, TF 10.4; Grok → Grok's fork is deferred). `from` undefined = no segment yet.
 */
export function handoffModes(from: AgentProvider | undefined, to: AgentProvider): readonly HandoffMode[] {
  return (from ?? 'claude') === 'claude' && to === 'claude' ? ALL_HANDOFF_MODES : SUMMARY_OR_CLEAN;
}

/**
 * Whether a move can't carry the whole conversation (handoffModes has no full_history: any pair involving Grok): the "summary only"
 * marker of a switcher row and a ranked candidate (§5.7).
 */
export function summaryOnlyHandoff(from: AgentProvider | undefined, to: AgentProvider): boolean {
  return !handoffModes(from, to).includes('full_history');
}

/**
 * `mode` unless it is one of `unavailable` (SwitchPreview.unavailableModes), else the first of summary, clean, full_history that is not:
 * a recommendation, a default or a stale pick never lands on a card the target can't take.
 */
export function availableHandoffMode(mode: HandoffMode, unavailable: Partial<Record<HandoffMode, string>> | null | undefined): HandoffMode {
  if (!unavailable?.[mode]) return mode;
  return (['summary', 'clean', 'full_history'] as const).find((m) => !unavailable[m]) ?? mode;
}

/**
 * Why the handoff summary's regenerate turn can't run on a `to` account, else undefined (SwitchPreview.regenerateUnavailable): it is a
 * short `claude` turn on the TARGET (§5.16), which only a provider with `regenerateOnTarget` hosts. Grok → Claude may regenerate.
 */
export function regenerateUnavailableReason(to: AgentProvider, toAlias: string): string | undefined {
  if (PROVIDER_CAPS[to].regenerateOnTarget) return undefined;
  return `${toAlias} is a ${PROVIDER_CAPS[to].name} account, and only a Claude account can rewrite the summary`;
}

/**
 * What runs on the target of a handoff to another provider, worded for SwitchPreview's `model` warning and the handoff screen's model
 * row: no model crosses (D20). A Grok target runs `agentSettings.grok`'s model, else its home's default; a Claude one the conversation's
 * own Claude model, kept through the Grok hop, else the account's default.
 */
export function crossProviderModelLine(to: AgentProvider, toAlias: string, model?: string): string {
  const name = PROVIDER_CAPS[to].name;
  return `${toAlias} is a ${name} account: the session runs ${model || `${name}'s default model`} there`;
}

/** The acknowledgement's second line for a move to another provider: who runs what, and that it is required (R6). */
export function crossProviderAckDetail(fromAlias: string, from: AgentProvider, toAlias: string, to: AgentProvider): string {
  return `${fromAlias} runs ${PROVIDER_CAPS[from].name} and ${toAlias} runs ${PROVIDER_CAPS[to].name}, at ${PROVIDER_COMPANY[to]}. Required before continuing.`;
}

/** Why `mode` is not available for this move, worded for the disabled handoff card and main's refusal; undefined when it is. */
export function handoffModeUnavailableReason(mode: HandoffMode, from: AgentProvider | undefined, to: AgentProvider, toAlias: string): string | undefined {
  if (handoffModes(from, to).includes(mode)) return undefined;
  const instead = 'Continue with a summary or start clean.';
  const source = from ?? 'claude';
  if (from === 'grok' && to === 'grok') return `Grok can't carry a whole conversation to another Grok account yet. ${instead}`;
  if (to === 'grok' && source === 'claude') return `${toAlias} is a Grok account and can't read a Claude conversation. ${instead}`;
  if (to === 'claude' && source === 'grok') return `${toAlias} is a Claude account and can't read a Grok conversation. ${instead}`;
  if (from === 'copilot' && to === 'copilot') return `Copilot can't carry a whole conversation to another Copilot account yet. ${instead}`;
  if (from === 'codex' && to === 'codex') return `Codex can't carry a whole conversation to another Codex account yet. ${instead}`;
  const fromName = PROVIDER_CAPS[source].name;
  const toName = PROVIDER_CAPS[to].name;
  return `${toAlias} is a ${toName} account and can't read a ${fromName} conversation. ${instead}`;
}

/**
 * Slash commands MuxCode never sends to a Grok session (and leaves out of its "/" menu). `/always-approve` (alias `/yolo`) would turn on
 * always-approve while MuxCode shows Ask (TF 10.7); `/auto` (alias `/auto-review`) is the TUI's other permission toggle, Auto-review, a
 * classifier approving tools unasked — not in the ACP agent's list on 1.0.77, refused should a later one add it; `/login` and `/logout`
 * start or end a sign-in outside the visible dialog (TF 10.3); `/import-claude` copies a Claude profile's permissions, hooks and MCP servers
 * into the home (TF 10.7); `/settings` (aliases `/config`, `/preferences`, `/prefs`) edits them.
 */
export const GROK_REFUSED_SLASH: ReadonlySet<string> = new Set([
  'always-approve', 'yolo', 'auto', 'auto-review', 'login', 'logout', 'import-claude', 'settings', 'config', 'preferences', 'prefs',
]);

/** Any other command whose name could change approvals or the sign-in: refused too, so a renamed or new one fails closed. */
export const GROK_REFUSED_SLASH_RE = /approve|yolo|auth|login|logout|permission/i;

/**
 * The refused Grok slash command `text` starts with (its name, lowercase, without the "/"), else undefined. Only a first word with no
 * further "/" is a command name, so a message that opens with an absolute path ("/Users/alex/auth.ts …") is not one.
 */
export function refusedGrokSlash(text: string): string | undefined {
  const m = /^\/([^\s/]+)(?=\s|$)/.exec(typeof text === 'string' ? text.trimStart() : '');
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  return GROK_REFUSED_SLASH.has(name) || GROK_REFUSED_SLASH_RE.test(name) ? name : undefined;
}

/** Why MuxCode refuses each named command on a Grok session, said after "MuxCode doesn't run /x on Grok sessions:". */
const GROK_SLASH_REASONS: Readonly<Record<string, string>> = {
  'always-approve': 'it would approve every tool while MuxCode shows Ask',              // TF 10.7
  yolo: 'it would approve every tool while MuxCode shows Ask',
  auto: 'it would let a classifier approve tools while MuxCode shows Ask',
  'auto-review': 'it would let a classifier approve tools while MuxCode shows Ask',
  login: "sign in from Accounts, where you can see grok's own sign-in",                  // TF 10.3: no background sign-in
  logout: 'disconnect the account from Accounts instead',
  'import-claude': "it would copy a Claude profile's permissions, hooks and MCP servers into the Grok home",
  settings: "it edits the Grok home's own permissions",
  config: "it edits the Grok home's own permissions",
  preferences: "it edits the Grok home's own permissions",
  prefs: "it edits the Grok home's own permissions",
};

/**
 * What a client and main say to a refused Grok command (refusedGrokSlash): "MuxCode doesn't run /always-approve on Grok sessions: it
 * would approve every tool while MuxCode shows Ask." Undefined when `text` does not open with one.
 */
export function grokSlashRefusal(text: string): string | undefined {
  const name = refusedGrokSlash(text);
  if (name === undefined) return undefined;
  return `MuxCode doesn't run /${name} on Grok sessions: ${GROK_SLASH_REASONS[name] ?? 'it could change approvals or the sign-in'}.`;
}

/**
 * Why a message can't go to a Grok session, else undefined: it opens with a refused command (grokSlashRefusal). An image is not refused
 * here — the driver reads each image @mention and sends it (promptImages.ts). Main checks every Grok send and every deny note it queues.
 */
export function grokMessageRefusal(text: string): string | undefined {
  return grokSlashRefusal(text);
}

/**
 * A Grok session's "/" menu: its commands less every one MuxCode refuses, by name or alias. Main filters the list it sends already; a
 * client filters again, so a stale or hand-made list never offers one.
 */
export function grokSlashMenu<C extends Pick<SlashCommandInfo, 'name' | 'aliases'>>(commands: readonly C[]): C[] {
  return commands.filter((c) => ![c.name, ...(c.aliases ?? [])].some((n) => refusedGrokSlash(`/${n}`) !== undefined));
}

/**
 * Slash commands MuxCode never sends to a Copilot session (and leaves out of its "/" menu). `/login` and `/logout` start or end a
 * sign-in outside the visible dialog; `/permissions`, `/allow-all` and `/yolo` would approve tools while MuxCode shows Ask; `/settings`
 * edits the home. A command whose name could change approvals or the sign-in is refused too.
 */
export const COPILOT_REFUSED_SLASH: ReadonlySet<string> = new Set([
  'login', 'logout', 'permissions', 'allow-all', 'yolo', 'settings',
]);

/** Fail closed on a renamed approval or sign-in command, including `allow-all`. */
export const COPILOT_REFUSED_SLASH_RE = /approve|yolo|auth|login|logout|permission|allow-all/i;

/** The refused Copilot slash command `text` starts with (its name, lowercase, without the "/"), else undefined. */
export function refusedCopilotSlash(text: string): string | undefined {
  const m = /^\/([^\s/]+)(?=\s|$)/.exec(typeof text === 'string' ? text.trimStart() : '');
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  return COPILOT_REFUSED_SLASH.has(name) || COPILOT_REFUSED_SLASH_RE.test(name) ? name : undefined;
}

/** Why MuxCode refuses each named command on a Copilot session, said after "MuxCode doesn't run /x on Copilot sessions:". */
const COPILOT_SLASH_REASONS: Readonly<Record<string, string>> = {
  login: "sign in from Accounts, where you can see Copilot's own sign-in",
  logout: 'disconnect the account from Accounts instead',
  permissions: 'it would change what Copilot may do while MuxCode shows Ask',
  'allow-all': 'it would approve every tool while MuxCode shows Ask',
  yolo: 'it would approve every tool while MuxCode shows Ask',
  settings: "it edits the Copilot home's own settings",
};

/** What a client and main say to a refused Copilot command. Undefined when `text` does not open with one. */
export function copilotSlashRefusal(text: string): string | undefined {
  const name = refusedCopilotSlash(text);
  if (name === undefined) return undefined;
  return `MuxCode doesn't run /${name} on Copilot sessions: ${COPILOT_SLASH_REASONS[name] ?? 'it could change approvals or the sign-in'}.`;
}

/** Why a message can't go to a Copilot session, else undefined: it opens with a refused command. */
export function copilotMessageRefusal(text: string): string | undefined {
  return copilotSlashRefusal(text);
}

/** A Copilot session's "/" menu: its commands less every one MuxCode refuses, by name or alias. */
export function copilotSlashMenu<C extends Pick<SlashCommandInfo, 'name' | 'aliases'>>(commands: readonly C[]): C[] {
  return commands.filter((c) => ![c.name, ...(c.aliases ?? [])].some((n) => refusedCopilotSlash(`/${n}`) !== undefined));
}

/**
 * Slash commands MuxCode never sends to a Codex session. Over app-server a turn's text is the model's input, not a TUI command, so a
 * "/" line would only reach the model: this fence is for the ones that read as a change to approvals or the sign-in, as on Grok and Copilot.
 */
export const CODEX_REFUSED_SLASH_RE = /approv|yolo|auth|login|logout|permission|sandbox|full-access/i;

/** What a client and main say to a refused Codex command. Undefined when `text` does not open with one. */
export function codexMessageRefusal(text: string): string | undefined {
  const m = /^\/([^\s/]+)(?=\s|$)/.exec(typeof text === 'string' ? text.trimStart() : '');
  const name = m?.[1]?.toLowerCase();
  if (!name || !CODEX_REFUSED_SLASH_RE.test(name)) return undefined;
  return `MuxCode doesn't run /${name} on Codex sessions: it could change approvals or the sign-in.`;
}

/** A Codex session's "/" menu: its commands less every one MuxCode refuses, by name or alias. */
export function codexSlashMenu<C extends Pick<SlashCommandInfo, 'name' | 'aliases'>>(commands: readonly C[]): C[] {
  return commands.filter((c) => ![c.name, ...(c.aliases ?? [])].some((n) => codexMessageRefusal(`/${n}`) !== undefined));
}
