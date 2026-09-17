// argv builders (docs/ARCHITECTURE.md §5.3, TF 5.1, 5.2, 5.6).
// Sessions always pass --permission-mode (TF 5.2). No builder ever passes a system-prompt flag: Claude Code's default prompt applies
// (ARCHITECTURE §0 rule 5). Values are separate argv elements (spawned without a shell), so nothing here is shell-quoted.

import type { EffortLevel, PermissionMode } from '@shared/models';
import { isEffortLevel } from '@shared/effort';

const STREAM_JSON = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'] as const;
/** No MCP servers: probes and one-shot turns must not start the profile's servers (TF 4.7). */
const NO_MCP = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] as const;
/** Injected into every hosted TUI so a limit stops the session instead of waiting for the reset (TF 4.8). */
export const TERMINAL_SETTINGS = { autoContinueAtUsageLimit: false } as const;

function assertResumeCombo(o: { resume?: string; forkSession?: boolean; sessionId?: string }): void {
  // The CLI rejects --session-id together with --resume unless --fork-session is also given (TF 3.4, TF 5.2).
  if (o.sessionId !== undefined && o.resume !== undefined && !o.forkSession) {
    throw new Error('sessionId together with resume requires forkSession (TF 3.4)');
  }
}

export function sessionArgs(o: { model?: string; permissionMode: PermissionMode; allowBypass?: boolean; resume?: string; forkSession?: boolean;
  sessionId?: string; includePartialMessages?: boolean; settings?: object; addDirs?: string[]; effort?: EffortLevel | null; chrome?: boolean }): string[] {
  // -> ['--output-format','stream-json','--verbose','--input-format','stream-json','--permission-prompt-tool','stdio',
  //     '--permission-mode',mode, '--allow-dangerously-skip-permissions'?, ('--model',m)?, ('--effort',level)?, ('--resume',r)?,
  //     '--fork-session'?, ('--session-id',id)?, '--include-partial-messages'?, ('--settings', JSON)?, ('--add-dir', d)*, '--chrome'?]
  assertResumeCombo(o);
  const args: string[] = [...STREAM_JSON, '--permission-prompt-tool', 'stdio', '--permission-mode', o.permissionMode];
  // The availability GATE for bypassPermissions (TF permission-mode / research §Bypass): `--allow-dangerously-skip-permissions` only,
  // never the bare `--dangerously-skip-permissions` (which also flips the mode). Emitted solely when the session is in bypass AND the
  // Settings opt-in is on, so a session never carries the flag without the explicit gate (§0 rule 4).
  if (o.permissionMode === 'bypassPermissions' && o.allowBypass) args.push('--allow-dangerously-skip-permissions');
  if (o.model !== undefined) args.push('--model', o.model);
  // Callers pass the level already clamped to the model (shared/effort.ts effortForModel); null/undefined = the model's default.
  if (isEffortLevel(o.effort)) args.push('--effort', o.effort);
  if (o.resume !== undefined) args.push('--resume', o.resume);
  if (o.forkSession) args.push('--fork-session');
  if (o.sessionId !== undefined) args.push('--session-id', o.sessionId);
  if (o.includePartialMessages) args.push('--include-partial-messages');
  if (o.settings !== undefined) args.push('--settings', JSON.stringify(o.settings));
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir);   // not restored on resume: callers re-pass them (TF 5.2)
  // Claude in Chrome (TF 5.13): a launch flag, never restored on resume. Without it a non-interactive process ignores the profile's
  // "enabled by default" setting, so off needs no --no-chrome.
  if (o.chrome) args.push('--chrome');
  return args;
}

export function probeArgs(): string[] {              // stream-json in/out + --verbose + --strict-mcp-config --mcp-config '{"mcpServers":{}}'
  return [...STREAM_JSON, ...NO_MCP];
}

/** A commands probe runs no hooks at all: the profile's SessionStart hooks must not fire each time a "/" menu lists commands (TF 5.6). */
export const COMMANDS_PROBE_SETTINGS = { disableAllHooks: true } as const;

export function commandsProbeArgs(o: { addDirs: string[] }): string[] {
  // probeArgs + '--settings' '{"disableAllHooks":true}' + ('--add-dir', d)*: the project folders' .claude/commands and .claude/skills load
  // (labelled "(project)") while the process itself starts in the neutral probe folder (§5.5 probeCommands, TF 5.6)
  const args = [...probeArgs(), '--settings', JSON.stringify(COMMANDS_PROBE_SETTINGS)];
  for (const dir of o.addDirs) args.push('--add-dir', dir);
  return args;
}

export function terminalArgs(o: { resume?: string; forkSession?: boolean; sessionId?: string; model?: string; permissionMode?: PermissionMode;
  allowBypass?: boolean; effort?: EffortLevel | null; chrome?: boolean }): string[] {
  // interactive TUI: ('--resume',r)?, '--fork-session'?, ('--session-id',id)?, ('--model',m)?, ('--effort',level)?, ('--permission-mode',mode)?,
  // '--allow-dangerously-skip-permissions'?, '--chrome'?, always '--settings' '{"autoContinueAtUsageLimit":false}'
  assertResumeCombo(o);
  const args: string[] = [];
  if (o.resume !== undefined) args.push('--resume', o.resume);
  if (o.forkSession) args.push('--fork-session');
  if (o.sessionId !== undefined) args.push('--session-id', o.sessionId);
  if (o.model !== undefined) args.push('--model', o.model);
  if (isEffortLevel(o.effort)) args.push('--effort', o.effort);
  if (o.permissionMode !== undefined) args.push('--permission-mode', o.permissionMode);
  // The bypass availability GATE (see sessionArgs): the flag, never the bare `--dangerously-skip-permissions`, and only with the opt-in.
  if (o.permissionMode === 'bypassPermissions' && o.allowBypass) args.push('--allow-dangerously-skip-permissions');
  // The session's Claude in Chrome choice; off passes nothing, so the account's own interactive default applies (TF 5.13).
  if (o.chrome) args.push('--chrome');
  args.push('--settings', JSON.stringify(TERMINAL_SETTINGS));
  return args;
}

export function oneShotArgs(o: { model: string }): string[] {
  // one non-persisted, tool-less turn (handoff summary regeneration, §5.16):
  // -> ['--output-format','stream-json','--verbose','--input-format','stream-json','--no-session-persistence','--max-turns','1',
  //     '--permission-mode','plan','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--model',model]
  return [...STREAM_JSON, '--no-session-persistence', '--max-turns', '1', '--permission-mode', 'plan', '--tools', '', ...NO_MCP,
    '--model', o.model];
}
