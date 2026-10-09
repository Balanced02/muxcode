// The background time limit's actions in the renderer (DESIGN §6.1 "Background time limit"), shared by the Agents List row's Restart
// menu and the notice above the composer, so the two restart a command the same way:
// - Run it in a terminal / Move it to a terminal: a new MuxCode terminal tab in the session's folder, labelled with the command, the
//   command typed in and NOT run (terminal.open `initialInput`, never a newline), and an info line saying so. A command holding a line
//   break or any other control character is never typed: it is copied instead (typeInRefusal). "Move" leaves the background copy running
//   until the owner presses ↵ in that tab; the tab's first ↵ then stops it (stopBackgroundTask) and waits — at most STOP_LAND_MS — for the
//   stop to land, so its port is free, before the keystroke reaches the shell (terminalStore's first-run hold). The open names the task
//   (`limitTaskId`), so while that terminal lives main's session summary — all a phone knows of it — stops offering to have Claude
//   start it again.
// - Ask Claude to start it again: one ordinary message through sessionStore.send with ↵ semantics: it queues while a turn runs, and is
//   never sent now.
// The estimate, the naming and the words are @shared/agents/backgroundLimit's.

import { useMemo } from 'react';
import {
  NO_BASH_CALLS, commandHead, indexBashCalls, restartMessage, typeInRefusal, typeInRefusalText, type BashCall, type BashCallIndex,
  type LimitName,
} from '@shared/agents/backgroundLimit';
import { isTaskLive } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';
import { api } from '../../lib/api';
import { useAppStore } from '../../state/appStore';
import { useBackgroundLimitStore } from '../../state/backgroundLimitStore';
import { useBackgroundStore } from '../../state/backgroundStore';
import { useSessionStore } from '../../state/sessionStore';
import { useTerminalStore } from '../../state/terminalStore';
import { selectRightPanelVisible, useUiStore } from '../../state/uiStore';
import { focusTerminal } from '../terminal/xtermScreens';

/** How long a "Move" waits for its stop to land before the held ↵ goes through anyway (within terminalStore's FIRST_RUN_HOLD_MS). */
export const STOP_LAND_MS = 6_000;
/** A terminal tab's label is the command's first line, cut to this many characters. */
const LABEL_MAX = 32;

/** The session's Bash calls, indexed by tool_use id and by the task their result names (re-indexed when the items change). */
export function useBashCalls(conversationId: string): BashCallIndex {
  const items = useSessionStore((s) => s.sessions[conversationId]?.items);
  return useMemo(() => (items ? indexBashCalls(items) : NO_BASH_CALLS), [items]);
}

/** "npm run dev": the tab label of a typed-in command. */
export function terminalLabel(command: string): string {
  const head = commandHead(command);
  return head.length > LABEL_MAX ? `${head.slice(0, LABEL_MAX - 1)}…` : head;
}

/** Shows the session's terminals: the dock when the right panel is on screen (the owner stays where they are), else the Terminal tab. */
function revealTerminal(conversationId: string): void {
  const ui = useUiStore.getState();
  const r = ui.route;
  if (r.name === 'session' && r.conversationId === conversationId && r.tab === 'terminal') return;
  if (selectRightPanelVisible(ui)) {
    ui.setTerminalOpen(true);
    return;
  }
  ui.navigate({ name: 'session', conversationId, tab: 'terminal' });
}

/** Resolves once `done()` holds (checked on every background store change), or after `ms`. */
function until(done: () => boolean, ms: number): Promise<void> {
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const off = useBackgroundStore.subscribe(() => {
      if (done()) finish();
    });
  });
}

/** The first ↵ of a moved command: stop the background copy, and wait for the stop to land so its port is free. */
async function stopBackgroundCopy(conversationId: string, taskId: string): Promise<void> {
  useBackgroundLimitStore.getState().markRan(conversationId, taskId);
  const live = () => {
    const t = useBackgroundStore.getState().byConv[conversationId]?.find((x) => x.id === taskId);
    return !!t && isTaskLive(t.status);
  };
  if (!live()) return;   // it stopped meanwhile (at its limit, or from Agents): nothing to wait for
  try {
    await useBackgroundStore.getState().stop(conversationId, taskId);
  } catch {
    return;   // the store said why; the command runs anyway, as the owner asked
  }
  await until(() => !live(), STOP_LAND_MS);
}

export interface TerminalHandoffOptions {
  conversationId: string;
  task: BackgroundTask;
  call: BashCall;
  /** `run`: the command already stopped; `move`: it still runs in the background, and the tab's first ↵ stops it first. */
  mode: 'run' | 'move';
}

/**
 * Opens a new terminal tab with the call's command typed in but not run, shows it (the dock, or the Terminal tab), focuses it, and
 * remembers the handoff for the notice. undefined, and nothing opened, when the command must not be typed (typeInRefusal): copy it.
 */
export function openInTerminal({ conversationId, task, call, mode }: TerminalHandoffOptions): string | undefined {
  const command = call.command.trim();
  if (typeInRefusal(command)) return undefined;
  const title = task.title || call.description || commandHead(command);
  const limits = useBackgroundLimitStore.getState();
  revealTerminal(conversationId);
  void useTerminalStore.getState().open(conversationId, 'shell', {
    label: terminalLabel(command),
    typed: {
      input: command,
      note: mode === 'move'
        ? `Typed in for “${title}”. Press ↵ to stop the background copy and run it here; this terminal has no time limit.`
        : `Typed in for “${title}”. Press ↵ to run it; this terminal has no time limit.`,
      waitNote: `Typing in “${title}” once the shell is ready…`,
      failNote: `This shell never said it was ready, so “${title}” wasn't typed in. Copy the command to run it here.`,
      holdNote: 'Stopping the background copy so its port is free…',
      beforeRun: mode === 'move' ? () => stopBackgroundCopy(conversationId, task.id) : () => limits.markRan(conversationId, task.id),
      // Main learns of the hand-off too: while this terminal lives, the session summary leaves the command's time limit out (§5.8).
      limitTaskId: task.id,
    },
  });
  // The tab exists as soon as open() is called (its pty may still be starting): it is the active one now.
  const key = useTerminalStore.getState().groups[conversationId]?.active;
  if (!key) return undefined;
  limits.handOff(conversationId, { taskId: task.id, terminalKey: key, mode });
  focusTerminal(key);
  return key;
}

/** Copies a command MuxCode will not type in, and says so. */
export function copyCommand(command: string): void {
  void api.app.copyText(command);
  const head = commandHead(command);
  useAppStore.getState().pushNotice({ level: 'success', message: 'Command copied', detail: command.trim() === head ? head : `${head} …` });
}

/**
 * "Ask Claude to start it again": the restart message through the composer's ↵ path (queued while a turn runs, never sent now). The
 * notice is done with the command once main took the message. Resolves whether it did.
 */
export async function askClaudeToRestart(conversationId: string, task: BackgroundTask, call: BashCall | undefined, name: LimitName): Promise<boolean> {
  const ok = await useSessionStore.getState().send(conversationId, restartMessage(name, call?.command));
  if (ok) useBackgroundLimitStore.getState().dismiss(conversationId, [task.id]);
  return ok;
}

/** What "Run it in a terminal" can do for a call: type it in, copy it instead (why), or nothing (no command known). */
export type TerminalPath = { kind: 'type'; command: string } | { kind: 'copy'; command: string; why: string } | { kind: 'none'; why: string };

export function terminalPath(call: BashCall | undefined): TerminalPath {
  const command = call?.command.trim() ?? '';
  const refusal = typeInRefusal(command);
  if (!refusal) return { kind: 'type', command };
  if (refusal === 'empty') return { kind: 'none', why: typeInRefusalText(refusal) };
  return { kind: 'copy', command, why: typeInRefusalText(refusal) };
}
