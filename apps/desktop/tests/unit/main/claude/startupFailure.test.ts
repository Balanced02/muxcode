// Start-up failures in plain words (src/main/claude/startupFailure.ts; TF 5.15). The `errors[]` texts are the ones CLI 2.1.284 wrote in
// a lab (a scratch profile; the proxy and the folder are placeholders), or the kill switch's and provider_not_allowed's (2.1.292) texts
// read from the binary; org_config_required_unavailable and org_config_refused (2.1.312) and sandbox_required_unavailable (2.1.314) and config_file_invalid (2.1.318) are described by the SDK (TF 5.15), their texts not captured.
import { describe, expect, it } from 'vitest';
import { startupFailureMessage, startupFailureOf } from '../../../../src/main/claude/startupFailure';

const zeroed = (reason: string | null, errors: unknown[]) => ({
  type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 0, num_turns: 0, stop_reason: null, errors,
  startup_failure_reason: reason, result_index: 0, uuid: '00000000-0000-4000-8000-000000000001',
});
const PROXY = 'Invalid proxy URL in HTTPS_PROXY: "http://alex:fakeProxyPass1@bad host:8080" cannot be parsed as a URL.\nProxy settings must be a complete URL including the scheme, e.g. "http://proxy.example.com:8080".\nFix or unset HTTPS_PROXY and restart Claude Code.';
const KILL_SWITCH = 'It looks like your version of Claude Code (2.1.292) needs an update.\nA newer version (2.1.300 or higher) is required to continue.\n\nTo update, please run:\n    claude update\n\nThis will ensure you have access to the latest features and improvements.';
const PROVIDER = "Your organization's managed settings allow Claude Code to use: Amazon Bedrock.\nThis session would go to the Anthropic API directly (a claude.ai or Console sign-in, or an Anthropic API key).\n\nTo continue: configure an allowed provider — Amazon Bedrock: set CLAUDE_CODE_USE_BEDROCK=1 with AWS credentials (https://code.claude.com/docs/en/amazon-bedrock) — then run claude again, or ask your administrator.\nAdmins: add \"anthropic\" to allowedProviders to permit it.";

describe('startupFailureOf', () => {
  it('reads the reason and errors of the zeroed result a failed start writes', () => {
    expect(startupFailureOf(zeroed('proxy_invalid', [PROXY, 42, '  ']))).toEqual({ reason: 'proxy_invalid', errors: [PROXY] });
  });

  it('is nothing for an ordinary result: startup_failure_reason null ("No conversation found", TF 3.3), absent, or not a result', () => {
    expect(startupFailureOf(zeroed(null, ['No conversation found with session ID: 11111111-2222-4333-8444-555555555555']))).toBeUndefined();
    expect(startupFailureOf({ type: 'result', subtype: 'success', result: 'ok' })).toBeUndefined();
    expect(startupFailureOf({ type: 'system', subtype: 'init', startup_failure_reason: 'proxy_invalid' })).toBeUndefined();
    expect(startupFailureOf(zeroed('  ', []))).toBeUndefined();
    expect(startupFailureOf(null)).toBeUndefined();
  });
});

describe('startupFailureMessage', () => {
  it("the kill switch: MuxCode's own Claude Code is too old, with both versions, and no `claude update`", () => {
    const text = startupFailureMessage({ reason: 'cli_version_too_old', errors: [KILL_SWITCH] });
    expect(text).toBe("MuxCode's built-in Claude Code (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update MuxCode to start sessions again.");
    expect(startupFailureMessage({ reason: 'cli_version_too_old', errors: [] }))
      .toBe("MuxCode's built-in Claude Code is too old: Anthropic now requires a newer version. Update MuxCode to start sessions again.");
  });

  it('the kill switch on a claude MuxCode did not ship: updating MuxCode would not help, so each says where to update it', () => {
    const f = { reason: 'cli_version_too_old', errors: [KILL_SWITCH] };
    const env = { HOME: '/Users/alex' };
    expect(startupFailureMessage(f, env, { source: 'bundled', path: '/Applications/MuxCode.app/Contents/Resources/claude' }))
      .toBe("MuxCode's built-in Claude Code (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update MuxCode to start sessions again.");
    expect(startupFailureMessage(f, env, { source: 'system', path: '/Users/alex/.local/bin/claude' }))
      .toBe('The Claude Code at ~/.local/bin/claude (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update it (`claude update` for a native install), or choose Bundled under Settings › Claude Code › Binary.');
    expect(startupFailureMessage(f, env, { source: 'custom', path: '/opt/homebrew/bin/claude' }))
      .toBe('The Claude Code at /opt/homebrew/bin/claude (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update it (`claude update` for a native install), or choose Bundled under Settings › Claude Code › Binary.');
    expect(startupFailureMessage(f, env, { source: 'env', path: '/Users/alex/bin/claude-canary' }))
      .toBe("The Claude Code in MUXCODE_CLAUDE_BIN (~/bin/claude-canary) (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update it, or unset MUXCODE_CLAUDE_BIN to use MuxCode's built-in one.");
    // Only a path under HOME is shortened, and a home of "/" shortens nothing.
    expect(startupFailureMessage({ reason: 'cli_version_too_old', errors: [] }, { HOME: '/' }, { source: 'system', path: '/usr/local/bin/claude' }))
      .toBe('The Claude Code at /usr/local/bin/claude is too old: Anthropic now requires a newer version. Update it (`claude update` for a native install), or choose Bundled under Settings › Claude Code › Binary.');
  });

  it('the kill switch in a build with no bundled claude (a release build) never points at a Bundled that is not there', () => {
    const f = { reason: 'cli_version_too_old', errors: [KILL_SWITCH] };
    const env = { HOME: '/Users/alex' };
    expect(startupFailureMessage(f, env, { source: 'system', path: '/Users/alex/.local/bin/claude', bundled: false }))
      .toBe('The Claude Code at ~/.local/bin/claude (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update it (`claude update` for a native install).');
    expect(startupFailureMessage(f, env, { source: 'custom', path: '/opt/tools/claude', bundled: false })).not.toMatch(/Bundled/);
    expect(startupFailureMessage(f, env, { source: 'env', path: '/Users/alex/bin/claude-canary', bundled: false }))
      .toBe('The Claude Code in MUXCODE_CLAUDE_BIN (~/bin/claude-canary) (2.1.292) is too old: Anthropic now requires version 2.1.300 or newer. Update it, or unset MUXCODE_CLAUDE_BIN to use the one Settings › Claude Code › Binary chooses.');
    // `bundled: true` (or absent, as before the field) keeps the built-in one as a way out.
    expect(startupFailureMessage(f, env, { source: 'system', path: '/Users/alex/.local/bin/claude', bundled: true }))
      .toMatch(/or choose Bundled under Settings › Claude Code › Binary\.$/);
  });

  it("a bad proxy is named by its variable, never by its value, which can hold a password", () => {
    const text = startupFailureMessage({ reason: 'proxy_invalid', errors: [PROXY] });
    expect(text).toBe("Claude Code can't start: the proxy in HTTPS_PROXY isn't a valid URL. Fix or unset HTTPS_PROXY in your shell profile, then quit and reopen MuxCode.");
    expect(text).not.toContain('fakeProxyPass1');
    expect(text).not.toContain('bad host');
    expect(startupFailureMessage({ reason: 'proxy_invalid', errors: ['Invalid proxy'] })).toContain('a proxy setting in your shell environment');
  });

  it('gives each known reason its fix', () => {
    const m = (reason: string, errors: string[] = []) => startupFailureMessage({ reason, errors });
    expect(m('temp_dir_unusable', ["EROFS: read-only file system, mkdir '/tmp/claude-501'"])).toBe(
      "Claude Code can't start: it can't write to its temporary folder in /tmp. Check that /tmp is writable, then try again. Claude Code said: EROFS: read-only file system, mkdir '/tmp/claude-501'");
    expect(m('temp_dir_unusable')).toBe("Claude Code can't start: it can't write to its temporary folder in /tmp. Check that /tmp is writable, then try again.");
    expect(m('cwd_unavailable')).toContain("the session's folder is missing");
    expect(m('session_held_by_background')).toBe('Another Claude Code process is still running this session in the background. Let it finish, or stop it, then try again.');
    expect(m('bypass_root')).toBe("Bypass permissions can't run as the root user. Pick another permission mode for this session.");
    expect(m('worktree_resume_refused', ['The worktree has moved; re-run to continue without it'])).toBe(
      "Claude Code wouldn't resume this session in its worktree. Claude Code said: The worktree has moved; re-run to continue without it");
    expect(m('worktree_unverified')).toBe("Claude Code couldn't verify this session's worktree, so it didn't start.");
    expect(m('shell_tool_missing')).toContain("can't find the shell");
  });

  it("names the organisation's policy for the policy group, with the CLI's first line, redacted", () => {
    for (const reason of ['org_pin_api_key_conflict', 'provider_not_allowed', 'org_verify_failed', 'org_pin_mismatch', 'managed_settings_invalid',
      'remote_settings_required_unavailable', 'gateway_signin_required', 'gateway_access_denied']) {
      expect(startupFailureMessage({ reason, errors: [] })).toBe("Your organisation's settings for this account stopped Claude Code from starting.");
    }
    // provider_not_allowed (2.1.292): the first line names the providers the managed settings allow.
    expect(startupFailureMessage({ reason: 'provider_not_allowed', errors: [PROVIDER] })).toBe(
      "Your organisation's settings for this account stopped Claude Code from starting. Claude Code said: Your organization's managed settings allow Claude Code to use: Amazon Bedrock.");
    expect(startupFailureMessage({ reason: 'gateway_access_denied', errors: ['Gateway refused token=fakeGatewayValue9\nsecond line'] }))
      .toBe("Your organisation's settings for this account stopped Claude Code from starting. Claude Code said: Gateway refused token=[redacted]");
  });

  it('says what to do for the two 2.1.312 org-config reasons: try again when the settings could not be loaded, sign in again when they were refused', () => {
    const unavailable = startupFailureMessage({ reason: 'org_config_required_unavailable', errors: [] });
    expect(unavailable).toBe("Your organisation requires its settings to be loaded before Claude Code starts, and they couldn't be loaded just now. Check your network connection, then try again.");
    const refused = startupFailureMessage({ reason: 'org_config_refused', errors: [] });
    expect(refused).toBe("Anthropic refused your organisation's settings for this account, so Claude Code didn't start. Sign in to this account again, or ask your administrator. Trying again won't help.");
    // The CLI's first line is appended, redacted.
    expect(startupFailureMessage({ reason: 'org_config_refused', errors: ['Refused token=fakeOrgValue12\nmore'] }))
      .toBe(`${refused} Claude Code said: Refused token=[redacted]`);
    expect(startupFailureOf(zeroed('org_config_required_unavailable', ['x']))).toEqual({ reason: 'org_config_required_unavailable', errors: ['x'] });
  });

  it('says what to do for the 2.1.314 sandbox_required_unavailable reason: a sandbox is required and cannot run, so make one available or change the requirement', () => {
    const text = "Claude Code requires a sandbox here and can't run one in this session. Make a sandbox available, or ask your administrator to change the requirement.";
    expect(startupFailureMessage({ reason: 'sandbox_required_unavailable', errors: [] })).toBe(text);
    expect(startupFailureMessage({ reason: 'sandbox_required_unavailable', errors: ['Sandbox unavailable token=fakeSandboxValue1\nmore'] }))
      .toBe(`${text} Claude Code said: Sandbox unavailable token=[redacted]`);
    expect(startupFailureOf(zeroed('sandbox_required_unavailable', ['x']))).toEqual({ reason: 'sandbox_required_unavailable', errors: ['x'] });
  });

  it('says what to do for the 2.1.318 config_file_invalid reason: a configuration file is not valid JSON, so repair or remove it', () => {
    const text = "Claude Code can't start: one of its configuration files isn't valid JSON. Repair or remove that file, then try again.";
    expect(startupFailureMessage({ reason: 'config_file_invalid', errors: [] })).toBe(text);
    expect(startupFailureMessage({ reason: 'config_file_invalid', errors: ['Invalid JSON in /Users/alex/.claude.json token=fakeCfgValue123\nmore'] }))
      .toBe(`${text} Claude Code said: Invalid JSON in /Users/alex/.claude.json token=[redacted]`);
    expect(startupFailureOf(zeroed('config_file_invalid', ['x']))).toEqual({ reason: 'config_file_invalid', errors: ['x'] });
    // initialize_not_first needs --await-initialize, which MuxCode never passes: it takes the CLI's own line.
    expect(startupFailureMessage({ reason: 'initialize_not_first', errors: ['The first line was not initialize'] })).toBe('The first line was not initialize');
  });

  it("says an unknown reason with the CLI's first line, redacted (the env's secret values too), else the reason itself", () => {
    const env = { MY_SERVICE_TOKEN: 'fakeEnvSecret0123' };
    expect(startupFailureMessage({ reason: 'something_new', errors: ['Could not use fakeEnvSecret0123 here'] }, env)).toBe('Could not use [redacted] here');
    expect(startupFailureMessage({ reason: 'something_new', errors: [] })).toBe("Claude Code couldn't start (something_new).");
  });
});
