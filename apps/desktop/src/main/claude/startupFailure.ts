// Structured start-up failures (docs/technical-findings.md TF 5.15, ARCHITECTURE §5.3). buildChildEnv sets
// CLAUDE_CODE_STARTUP_FAILURE_RESULTS, so a stream-json CLI that cannot start writes one zeroed `result` before it exits — before any
// `initialize` answer — with `startup_failure_reason` naming why (the SDK's SDKStartupFailureReason: 16 values on 2.1.280 and 2.1.284, 17
// on 2.1.292, which adds provider_not_allowed; 19 on 2.1.312, which adds org_config_required_unavailable and org_config_refused; 20 on
// 2.1.314, which adds sandbox_required_unavailable; 22 on 2.1.318, which adds config_file_invalid and initialize_not_first).
// Without the variable most of the same failures print stderr and exit 1, and the user saw the last three stderr lines: for the remote
// kill switch that is "To update, please run: / claude update / …", advice that cannot update the binary MuxCode ships. (Four are written
// as a result even without it, on 2.1.321 and 2.1.322: config_file_invalid, run so, and org_config_required_unavailable, org_config_refused
// and sandbox_required_unavailable, read so in the binary; TF 5.15.)
//
// These turn that result into one plain sentence. `errors[]` echoes the environment verbatim (a proxy URL's password with it, TF 5.15),
// so no CLI text reaches the UI without redactForUi, and a proxy's value is never quoted at all: only the variable's name.

import type { BinaryInfo } from '@shared/models';
import { redactForUi } from './stderrForUi';

/**
 * The claude that failed to start (BinaryInfo's source and path; binary.ts). Only the built-in one is updated by updating MuxCode: a
 * system or custom install, or MUXCODE_CLAUDE_BIN, is updated where it lives. Unknown = the built-in one, the default. `bundled` false
 * (a build that carries no claude) drops the advice to switch to the built-in one.
 */
export type StartupBinary = Pick<BinaryInfo, 'source' | 'path' | 'bundled'>;

/** The env switch (TF 5.15): with it, and only in stream-json mode, a start-up failure is a `result` frame, not only stderr. */
export const STARTUP_FAILURE_RESULTS_ENV = 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS';

/** A start-up failure a CLI reported: its `startup_failure_reason` and the result's `errors[]` (raw; redact before showing). */
export interface StartupFailure {
  reason: string;
  errors: string[];
}

/**
 * The start-up failure a frame reports: a `result` whose `startup_failure_reason` is a non-empty string, else undefined. A result with
 * `startup_failure_reason: null` (2.1.284 and 2.1.292), or with no such key (2.1.321 and 2.1.322), for "No conversation found with session
 * ID: …" (TF 3.3) is an ordinary error result, not one of these.
 */
export function startupFailureOf(frame: unknown): StartupFailure | undefined {
  if (!frame || typeof frame !== 'object') return undefined;
  const f = frame as Record<string, unknown>;
  if (f.type !== 'result' || typeof f.startup_failure_reason !== 'string' || !f.startup_failure_reason.trim()) return undefined;
  const errors = Array.isArray(f.errors) ? f.errors.filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [];
  return { reason: f.startup_failure_reason.trim(), errors };
}

/**
 * The organisation, managed-settings and gateway reasons: an admin's policy for the account, not something on this Mac. provider_not_allowed
 * (2.1.292, TF 5.15): managed settings list the API providers the machine may use (allowedProviders), and the session's is not one; the
 * CLI's first line names the allowed ones.
 */
const POLICY_REASONS: ReadonlySet<string> = new Set([
  'org_pin_api_key_conflict', 'provider_not_allowed', 'org_verify_failed', 'org_pin_mismatch', 'managed_settings_invalid',
  'remote_settings_required_unavailable', 'gateway_signin_required', 'gateway_access_denied',
]);

/** The first non-empty line of the CLI's own text, redacted, at most 300 characters; '' when there is none. */
function firstLine(f: StartupFailure, env: Record<string, string | undefined>): string {
  const line = f.errors.join('\n').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const safe = redactForUi(line, env);
  return safe.length > 300 ? `${safe.slice(0, 300)}…` : safe;
}

const withDetail = (text: string, detail: string) => (detail ? `${text} Claude Code said: ${detail}` : text);

/** `p` with the home folder as `~` (the child's HOME), for a path shown in a message. */
function tildePath(p: string, home: string | undefined): string {
  return home && home !== '/' && p.startsWith(`${home.replace(/\/+$/, '')}/`) ? `~${p.slice(home.replace(/\/+$/, '').length)}` : p;
}

/**
 * One plain sentence for a start-up failure, for the session's error and a probe's (§5.3, §5.5). Known reasons get their fix; the policy
 * group says it is the organisation's; anything else is the CLI's first line, redacted. `env` is the child's, whose secret-looking values
 * are redacted too (redactForUi). `binary` is the claude that was run: the kill switch's fix depends on where it came from.
 */
export function startupFailureMessage(f: StartupFailure, env: Record<string, string | undefined> = {}, binary?: StartupBinary): string {
  const text = f.errors.join('\n');
  switch (f.reason) {
    case 'cli_version_too_old': {
      // "It looks like your version of Claude Code (X) needs an update. A newer version (Y or higher) is required to continue." (TF 5.15)
      const have = /version of Claude Code \(([0-9][\w.+-]*)\)/.exec(text)?.[1];
      const need = /newer version \(([0-9][\w.+-]*) or higher\)/.exec(text)?.[1];
      const version = have ? ` (${have})` : '';
      const requires = `Anthropic now requires ${need ? `version ${need} or newer` : 'a newer version'}`;
      // Updating MuxCode updates only the claude it ships; any other one is updated where it lives, and the CLI's own advice fits it.
      if (!binary || binary.source === 'bundled') return `MuxCode's built-in Claude Code${version} is too old: ${requires}. Update MuxCode to start sessions again.`;
      const where = tildePath(binary.path, env.HOME);
      // A release build has no built-in one to point at (BinaryInfo.bundled false, docs/RELEASING.md).
      const hasBundled = binary.bundled !== false;
      if (binary.source === 'env') {
        const instead = hasBundled ? "to use MuxCode's built-in one" : 'to use the one Settings › Claude Code › Binary chooses';
        return `The Claude Code in MUXCODE_CLAUDE_BIN (${where})${version} is too old: ${requires}. Update it, or unset MUXCODE_CLAUDE_BIN ${instead}.`;
      }
      const orBundled = hasBundled ? ', or choose Bundled under Settings › Claude Code › Binary' : '';
      return `The Claude Code at ${where}${version} is too old: ${requires}. Update it (\`claude update\` for a native install)${orBundled}.`;
    }
    case 'proxy_invalid': {
      // Only the variable's name: its value can hold a password (TF 5.15).
      const name = /\b((?:HTTPS?|ALL|NO)_PROXY|(?:https?|all|no)_proxy)\b/.exec(text)?.[1];
      return name
        ? `Claude Code can't start: the proxy in ${name} isn't a valid URL. Fix or unset ${name} in your shell profile, then quit and reopen MuxCode.`
        : "Claude Code can't start: a proxy setting in your shell environment isn't a valid URL. Fix or unset it, then quit and reopen MuxCode.";
    }
    case 'temp_dir_unusable':
      // The CLI's own per-user folder, /tmp/claude-<uid>, whatever TMPDIR says (only CLAUDE_CODE_TMPDIR moves it, and buildChildEnv drops
      // every CLAUDE* name); its first line is the mkdir error that names the path (2.1.321 and 2.1.322, TF 5.15).
      return withDetail("Claude Code can't start: it can't write to its temporary folder in /tmp. Check that /tmp is writable, then try again.", firstLine(f, env));
    case 'cwd_unavailable':
      return "Claude Code can't start: the session's folder is missing or can't be opened. Restore the folder, or start a session in another one.";
    case 'shell_tool_missing':
      return withDetail("Claude Code can't start: it can't find the shell it runs commands with.", firstLine(f, env));
    case 'session_held_by_background':
      return 'Another Claude Code process is still running this session in the background. Let it finish, or stop it, then try again.';
    case 'worktree_resume_refused':
      return withDetail("Claude Code wouldn't resume this session in its worktree.", firstLine(f, env));
    case 'worktree_unverified':
      return withDetail("Claude Code couldn't verify this session's worktree, so it didn't start.", firstLine(f, env));
    case 'bypass_root':
      return "Bypass permissions can't run as the root user. Pick another permission mode for this session.";
    case 'org_config_required_unavailable':
      // 2.1.312 (TF 5.15): the organisation requires its policy limits and managed settings before a session starts, and they could not be
      // loaded (network, proxy, or an Anthropic error). Retrying may succeed.
      return withDetail("Your organisation requires its settings to be loaded before Claude Code starts, and they couldn't be loaded just now. Check your network connection, then try again.", firstLine(f, env));
    case 'org_config_refused':
      // 2.1.312 (TF 5.15): Anthropic refused those settings for this sign-in. Retrying does not help.
      return withDetail('Anthropic refused your organisation\'s settings for this account, so Claude Code didn\'t start. Sign in to this account again, or ask your administrator. Trying again won\'t help.', firstLine(f, env));
    case 'sandbox_required_unavailable':
      // 2.1.314 (TF 5.15): a working sandbox is required (a setting, usually the organisation's) and cannot run in this session (bubblewrap
      // missing, or the platform unsupported). Its own sentence, not the policy group's: the policy is not what is wrong, the sandbox is.
      return withDetail("Claude Code requires a sandbox here and can't run one in this session. Make a sandbox available, or ask your administrator to change the requirement.", firstLine(f, env));
    case 'config_file_invalid':
      // 2.1.318 (TF 5.15): a configuration file read at start-up is not valid JSON; the CLI's first line names the file and, for the global
      // one, how to restore it. It is a file on this Mac, not the organisation's policy.
      return withDetail("Claude Code can't start: one of its configuration files isn't valid JSON. Repair or remove that file, then try again.", firstLine(f, env));
    default:
      if (POLICY_REASONS.has(f.reason)) {
        return withDetail("Your organisation's settings for this account stopped Claude Code from starting.", firstLine(f, env));
      }
      return firstLine(f, env) || `Claude Code couldn't start (${f.reason}).`;
  }
}
