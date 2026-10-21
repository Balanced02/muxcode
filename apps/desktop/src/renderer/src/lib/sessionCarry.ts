// What goes with a session from one window to another (ARCHITECTURE §2 SessionCarry, §6.2; DESIGN §6.20): its draft and attachment
// chips, the Git tab's commit message, a handoff in progress, its terminal tabs (by reference: main keeps the terminals themselves) and
// docks, its clean open files, and the route it was on. Main holds a carry in memory only, never on disk, and hands it to the window that
// holds the session next (windows.takeCarry, read once).
//
//   - Pop out (popOutSession, the main window): the carry goes with windows.popOut; once the window is open, what went is cleared here —
//     the terminals are forgotten (main parked them), the draft and chips emptied, the handoff draft closed.
//   - While a session window holds its session it stashes its carry as it changes (startCarryStash: at once, then at most every
//     STASH_THROTTLE_MS), and once more on beforeunload and pagehide. So a window closed natively (the red button, ⌘W) or crashed never
//     loses more than its last STASH_THROTTLE_MS of typing, and only if that last flush loses its race with the page going: the stash is
//     kept up to date instead of trusted to a single unload (the P0 spike did not run; this is correct either way, owner-checklist S10).
//     A window whose session is gone (archived or deleted while out, lib/sessionGone) stashes nothing until the session is restored.
//   - Taking a carry over (applyCarry, lib/sessionHandover) never overwrites: a draft already here is joined with the carried one by a
//     blank line (as Interrupt joins queued messages), chips are merged, a commit message already written is kept and the carried one
//     appended. The docks and the route follow only in a window showing the session.

import type { PromptAttachment } from '@shared/models';
import { parseSessionCarry, type SessionCarry } from '@shared/sessionWindows';
import { useAppStore } from '../state/appStore';
import { useEditorStore } from '../state/editorStore';
import { useGitStore } from '../state/gitStore';
import { useHandoffStore } from '../state/handoffStore';
import { useProjectsStore } from '../state/projectsStore';
import { useSessionStore } from '../state/sessionStore';
import { useTerminalStore } from '../state/terminalStore';
import { useUiStore } from '../state/uiStore';
import { hostsHere, useWindowsStore } from '../state/windowsStore';
import { api, errorMessage, hasBridge, isMock } from './api';
import { formatRoute, parseHash, routeConversationId } from './router';
import { sessionGone } from './sessionGone';
import { isSessionWindow } from './windowMode';
import { askSaveFirst } from '../components/windows/SaveFirstDialog';

/** A session window stashes its carry at most this often while it changes (and at once after a quiet spell). */
export const STASH_THROTTLE_MS = 200;
/** Open files carried at most (the guard's bound, SESSION_CARRY_OPEN_PATHS_MAX). */
const OPEN_PATHS_MAX = 32;

/** The session's folder: its conversation as this window loaded it, else its summary. */
export function sessionCwd(conversationId: string): string | undefined {
  return useSessionStore.getState().sessions[conversationId]?.conversation?.cwd
    ?? useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId)?.conversation.cwd;
}

/** The session's title, for what the owner is told. */
function titleOf(conversationId: string): string {
  return useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId)?.conversation.title.trim() || 'this session';
}

/** The Electron preview mock (MUXCODE_PREVIEW_MOCK): the page talks to the mock although it runs in Electron. */
export const IN_PREVIEW_MOCK = hasBridge && isMock;

/**
 * Why the session cannot move to another window right now, or undefined. Every way to pop a session out (the row's menu, ⌘-click, the
 * palette, ⌘⇧O, the title-bar button, a drag) asks this first and says why instead of trying.
 */
export function popOutBlocker(conversationId: string, preview = IN_PREVIEW_MOCK): string | undefined {
  // The Electron preview mock has one window and a mock backend: there is no main process to open another. A plain browser's mock opens a
  // tab of its own instead (mock/windowsMock.ts), which is enough to see a session window's layout.
  if (preview) return 'Not available in the preview';
  const d = useHandoffStore.getState().draft;
  // A handoff that is submitting or regenerating runs in this window: moving the session would leave it with nowhere to land.
  if (d?.conversationId === conversationId && (d.regenerating || d.submit === 'submitting')) return 'Wait for the handoff to finish';
  return undefined;
}

/** The carry of `conversationId` as this window holds it now. */
export function buildCarry(conversationId: string): SessionCarry {
  const session = useSessionStore.getState();
  const ui = useUiStore.getState();
  const cwd = sessionCwd(conversationId);
  const commitMessage = cwd ? useGitStore.getState().commitMessages[cwd] : undefined;
  const handoff = useHandoffStore.getState().carryOf(conversationId);
  const layout = useTerminalStore.getState().layoutOf(conversationId);
  const showing = routeConversationId(ui.route) === conversationId;
  const editor = cwd ? editorCarry(cwd) : undefined;
  return {
    v: 1,
    ...(showing ? { hash: formatRoute(ui.route) } : {}),
    draft: session.drafts[conversationId] ?? '',
    attachments: [...(session.attachments[conversationId] ?? [])],
    ...(commitMessage ? { commitMessage } : {}),
    ...(handoff ? { handoff } : {}),
    terminal: { tabs: layout?.tabs ?? [], ...(layout?.active !== undefined ? { active: layout.active } : {}),
      ...(layout?.split !== undefined ? { split: layout.split } : {}), dockOpen: ui.terminalOpen },
    browserDockOpen: ui.browserDockOpen,
    ...(editor ? { editor } : {}),
  };
}

/** The folder's open files without unsaved edits (those stay behind the Save-first gate), and the one shown. */
function editorCarry(cwd: string): SessionCarry['editor'] {
  const w = useEditorStore.getState().byCwd[cwd];
  const clean = (w?.tabs ?? []).filter((t) => !t.dirty && t.status !== 'error').map((t) => t.path).slice(0, OPEN_PATHS_MAX);
  if (clean.length === 0) return undefined;
  return { openPaths: clean, ...(w?.active && clean.includes(w.active) ? { active: w.active } : {}) };
}

/**
 * The carry within the guard's bounds: what does not fit is left behind, least important first (the open files, then the handoff
 * draft's preview, then the terminal layout), and a draft over its bound stays in this window rather than going in half. Main refuses
 * a carry the guard rejects, so this never sends one.
 */
export function fitCarry(carry: SessionCarry): SessionCarry {
  const tries: ((c: SessionCarry) => SessionCarry)[] = [
    (c) => c,
    ({ editor: _e, ...c }) => c,
    ({ handoff: _h, ...c }) => c,
    ({ terminal: _t, ...c }) => c,
    (c) => ({ ...c, draft: '', attachments: [] }),
  ];
  let c = carry;
  for (const t of tries) {
    c = t(c);
    const parsed = parseSessionCarry(c);
    if (parsed) return parsed;
  }
  return { v: 1, draft: '', attachments: [] };
}

const joinDrafts = (here: string, carried: string): string => {
  if (!carried.trim() || here === carried) return here || carried;
  if (!here.trim()) return carried;
  return `${here}\n\n${carried}`;
};

const mergeAttachments = (here: readonly PromptAttachment[], carried: readonly PromptAttachment[]): PromptAttachment[] => {
  const out = [...here];
  for (const a of carried) if (!out.some((x) => x.path === a.path)) out.push(a);
  return out;
};

/**
 * Takes a carry into this window's stores. Never overwrites what is here: drafts are joined, chips merged, a commit message already
 * written is kept (the carried one appended); a handoff draft comes back unless another session's handoff is open here. The docks and
 * the route follow only in a window showing the session (the main window returns to the tab the session window was on, without coming
 * forward). The terminal layout is applied by the adoption (terminalStore.adopt). Returns nothing: the carry is read once.
 */
export function applyCarry(conversationId: string, carry: SessionCarry): void {
  const session = useSessionStore.getState();
  session.setDraft(conversationId, joinDrafts(session.drafts[conversationId] ?? '', carry.draft));
  if (carry.attachments.length) session.setAttachments(conversationId, mergeAttachments(session.attachments[conversationId] ?? [], carry.attachments));

  const cwd = sessionCwd(conversationId);
  if (cwd && carry.commitMessage) {
    const git = useGitStore.getState();
    git.setCommitMessage(cwd, joinDrafts(git.commitMessages[cwd] ?? '', carry.commitMessage));
  }

  if (carry.handoff) {
    const current = useHandoffStore.getState().draft;
    if (!current || current.conversationId === conversationId) useHandoffStore.getState().restore(conversationId, carry.handoff);
  }

  if (cwd && carry.editor) {
    const editor = useEditorStore.getState();
    const open = new Set((editor.byCwd[cwd]?.tabs ?? []).map((t) => t.path));
    for (const path of carry.editor.openPaths) if (!open.has(path)) void editor.open(cwd, path);
    if (carry.editor.active) useEditorStore.getState().activate(cwd, carry.editor.active);
  }

  const ui = useUiStore.getState();
  const showing = routeConversationId(ui.route) === conversationId;
  if (showing || isSessionWindow()) {
    if (carry.terminal?.dockOpen !== undefined) ui.setTerminalOpen(carry.terminal.dockOpen);
    if (carry.browserDockOpen !== undefined) ui.setBrowserDockOpen(carry.browserDockOpen);
  }
  // The main window showing the session's card goes on at the tab (or handoff) the session window was on. A session window opened on
  // its carried route already.
  if (showing && !isSessionWindow() && carry.hash) {
    const { route } = parseHash(carry.hash);
    if (routeConversationId(route) === conversationId && formatRoute(route) !== formatRoute(ui.route)) ui.navigate(route, { replace: true });
  }
}

/** Where the window opens (PopOutOptions), and, for a drag let go where nothing took it, whether its point was outside this page. */
export interface PopOutRequest {
  at?: 'cursor';
  outside?: true;
  near?: 'self';
  /**
   * A tear-off let go where nothing took it (`outside`): dragend's point was outside this page. Only this window's own reading, never
   * sent: main decides from the pointer itself. It decides whether to ask the Save-first question at all — a drag let go over this
   * window, or cancelled with Esc, has nothing to ask about.
   */
  pointerLeft?: boolean;
}

/**
 * The owner moves a session out of this (the main) window into a window of its own: unsaved edits in its folder are saved first (the
 * owner is asked), its carry goes with it, and once the window is open what went is cleared here. Resolves main's answer, or undefined
 * when it did not open (refused, cancelled at the Save-first question, or failed: the owner is told why).
 *
 * A tear-off (`at: 'cursor'`) that stopped at the Save-first question opens beside the main window instead of under the pointer: by the
 * time the question is answered the pointer is on it, not where the drag was let go, so main's placement and its "outside" check would
 * read the wrong point.
 */
export async function popOutSession(conversationId: string, o: PopOutRequest = {}): Promise<{ opened: boolean; focused?: boolean } | undefined> {
  const blocked = popOutBlocker(conversationId);
  if (blocked) {
    useAppStore.getState().pushNotice({ level: 'info', message: blocked });
    return undefined;
  }
  let place: Omit<PopOutRequest, 'pointerLeft'> = {
    ...(o.at ? { at: o.at } : {}), ...(o.outside ? { outside: o.outside } : {}), ...(o.near ? { near: o.near } : {}),
  };
  // Save first (DESIGN §6.20): unsaved edits in the session's folder live in this window's editor and cannot go with it.
  const cwd = sessionCwd(conversationId);
  if (cwd && useEditorStore.getState().dirtyTabs().some((t) => t.cwd === cwd)) {
    if (o.outside && !o.pointerLeft) return undefined;   // let go over this window, or Esc: nothing opens, so nothing to ask
    const summary = useProjectsStore.getState().summaries.find((s) => s.conversation.id === conversationId);
    const project = useProjectsStore.getState().projects.find((p) => p.id === summary?.conversation.projectId);
    const saved = await askSaveFirst({ cwd, projectName: project?.name ?? 'this project', title: titleOf(conversationId) });
    if (!saved) return undefined;
    if (place.at || place.outside) place = o.near ? { near: o.near } : {};
  }
  const carry = fitCarry(buildCarry(conversationId));
  try {
    const result = await api.windows.popOut(conversationId, { ...place, ...(carry.hash ? { hash: carry.hash } : {}), carry });
    if (result.opened) leaveWindow(conversationId, carry);
    return result;
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: `Couldn’t open “${titleOf(conversationId)}” in its own window.`, detail: errorMessage(err) });
    return undefined;
  }
}

/**
 * Whether a carry holds anything that is the session's own — a draft, chips, a handoff, terminal tabs — beyond the window's docks and route
 * and beyond its folder's state (the commit message and the open files, which every session in that folder shares): a project's move and
 * its window's stash carry the sessions with such state (lib/projectWindows), the folder's state once per folder, and the session on
 * screen for its route. Counting the folder's state here would make every session of a folder "have state" the moment one file is open,
 * and a big project would then crowd main's carry store.
 */
export function carryHasOwnState(carry: SessionCarry): boolean {
  return carry.draft.trim() !== '' || carry.attachments.length > 0 || !!carry.handoff || (carry.terminal?.tabs.length ?? 0) > 0;
}

/** Whether a carry holds its folder's state: the Git tab's commit message, or open files. */
export function carryHasFolderState(carry: SessionCarry): boolean {
  return !!carry.commitMessage || !!carry.editor?.openPaths.length;
}

/** The carry without its folder's state, for every session of a folder but the one that carries it (lib/projectWindows). */
export function withoutFolderState(carry: SessionCarry): SessionCarry {
  const { commitMessage: _c, editor: _e, ...rest } = carry;
  void _c; void _e;
  return rest;
}

/**
 * What went with the session is no longer this window's (a pop-out that opened): cleared, never closed. `leaving`: every session that left
 * with it (a project's move), none of which keeps the folder's commit message here.
 */
export function leaveWindow(conversationId: string, carry: SessionCarry, leaving?: ReadonlySet<string>): void {
  useTerminalStore.getState().forget(conversationId);
  const session = useSessionStore.getState();
  // Only what went: text typed during the round trip stays (and comes back joined when the session does).
  if ((session.drafts[conversationId] ?? '') === carry.draft) session.setDraft(conversationId, '');
  const chips = session.attachments[conversationId] ?? [];
  if (carry.attachments.length) session.setAttachments(conversationId, chips.filter((a) => !carry.attachments.some((x) => x.path === a.path)));
  const cwd = sessionCwd(conversationId);
  if (cwd && carry.commitMessage) {
    // The folder's commit message stays when another session this window still holds works in the same folder: it is theirs too.
    const popped = useWindowsStore.getState().popped;
    const lists = { popped, projects: useWindowsStore.getState().projects };
    const shared = useProjectsStore.getState().summaries.some((s) => s.conversation.id !== conversationId && s.conversation.cwd === cwd
      && !leaving?.has(s.conversation.id) && hostsHere(s.conversation.id, lists));
    const git = useGitStore.getState();
    if (!shared && git.commitMessages[cwd] === carry.commitMessage) git.setCommitMessage(cwd, '');
  }
  const handoff = useHandoffStore.getState();
  if (carry.handoff && handoff.draft?.conversationId === conversationId) handoff.close();
}

/**
 * A session window keeps its carry in main as it changes (see the header): at once after a quiet spell, then at most every
 * STASH_THROTTLE_MS, never twice the same, and once more on beforeunload and pagehide. Started after the window took its session over
 * (lib/sessionHandover), so it never replaces the carry it has not taken yet. Returns a stop function.
 */
export function startCarryStash(conversationId: string, now: () => number = () => Date.now()): () => void {
  let last = '';
  let lastSent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (sessionGone(conversationId)) {
      // Archived or deleted while out here: main dropped its carry and gives nothing of it back, so nothing is stashed. Restored, the
      // whole carry is stashed again (`last` forgotten: main no longer holds what was sent before).
      last = '';
      return;
    }
    const carry = fitCarry(buildCarry(conversationId));
    const json = JSON.stringify(carry);
    if (json === last) return;
    last = json;
    lastSent = now();
    api.windows.stash(conversationId, carry).catch((err: unknown) => {
      last = '';   // try again with the next change
      console.warn('[windows] stash failed', errorMessage(err));
    });
  };
  const schedule = () => {
    if (timer !== undefined) return;
    timer = setTimeout(send, Math.max(0, lastSent + STASH_THROTTLE_MS - now()));
  };
  const offs = [
    useSessionStore.subscribe((s, p) => {
      if (s.drafts[conversationId] !== p.drafts[conversationId] || s.attachments[conversationId] !== p.attachments[conversationId]
        || s.sessions[conversationId]?.conversation?.archived !== p.sessions[conversationId]?.conversation?.archived) schedule();
    }),
    useGitStore.subscribe((s, p) => {
      if (s.commitMessages !== p.commitMessages) schedule();
    }),
    useHandoffStore.subscribe((s, p) => {
      if (s.draft !== p.draft) schedule();
    }),
    useTerminalStore.subscribe((s, p) => {
      if (s.groups[conversationId] !== p.groups[conversationId] || s.sessions !== p.sessions) schedule();
    }),
    useUiStore.subscribe((s, p) => {
      if (s.route !== p.route || s.terminalOpen !== p.terminalOpen || s.browserDockOpen !== p.browserDockOpen) schedule();
    }),
    useEditorStore.subscribe((s, p) => {
      if (s.byCwd !== p.byCwd) schedule();
    }),
  ];
  const flush = () => send();
  window.addEventListener('beforeunload', flush);
  window.addEventListener('pagehide', flush);
  send();   // what it holds right after taking its session over
  return () => {
    for (const off of offs) off();
    window.removeEventListener('beforeunload', flush);
    window.removeEventListener('pagehide', flush);
    if (timer !== undefined) clearTimeout(timer);
  };
}
