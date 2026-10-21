// The tear-off's drag image (DESIGN §6.20, direction B, sample png/b-2): a small "window card", 240 × 150 — a mini title bar with three
// window dots, the session's status mark, its title and its account's monogram; a body of quiet lines with, when the session waits on the
// owner, its status ("Awaiting you"); and a narrow right panel. It is rendered off-screen from dragstart to dragend only (lib/tearOff.ts
// startSessionDrag renders it synchronously and hands it to setDragImage), so it never shows in the window itself.

import { FolderOpen } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useAccount } from '../../state/accountsStore';
import { useProject, useProjectsStore, useSummary } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { SESSION_MARK_LABEL, sessionMark } from '../sidebar/sidebarModel';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import { AccountMonogram } from '../ui/Account';

export const GHOST_WIDTH = 240;
export const GHOST_HEIGHT = 150;

export function TearOffGhost() {
  const conversationId = useUiStore((s) => s.sessionDragGhost);
  const summary = useSummary(conversationId ?? undefined);
  const account = useAccount(summary?.live?.accountId ?? summary?.accountId);
  if (!conversationId || typeof document === 'undefined') return null;
  const mark = summary ? sessionMark(summary) : 'idle';
  const waits = mark === 'awaiting' || mark === 'limited';
  return createPortal(
    <div
      aria-hidden
      data-tearoff-ghost={conversationId}
      className="pointer-events-none fixed top-0 left-[-10000px] z-[200] flex flex-col overflow-hidden rounded-[10px] border border-border-strong bg-surface text-text shadow-float"
      style={{ width: GHOST_WIDTH, height: GHOST_HEIGHT }}
    >
      <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-border bg-chrome px-2">
        <span className="flex shrink-0 gap-[3px]">
          <span className="size-[6px] rounded-full bg-text-4" />
          <span className="size-[6px] rounded-full bg-text-4" />
          <span className="size-[6px] rounded-full bg-text-4" />
        </span>
        <SessionStatusMark kind={mark} className="ml-1 size-[11px]" />
        <span className="min-w-0 flex-1 truncate text-[11.5px] leading-none font-semibold">{summary?.conversation.title || 'New session'}</span>
        {account && <AccountMonogram account={account} size={16} decorative />}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col gap-[5px] p-2.5">
          <span className="h-[4px] w-[82%] rounded-full bg-text-4/45" />
          <span className="h-[4px] w-[64%] rounded-full bg-text-4/45" />
          <span className="h-[4px] w-[74%] rounded-full bg-text-4/45" />
          {waits && (
            <span className="mt-auto inline-flex h-[18px] max-w-full items-center gap-1 self-start rounded-[5px] bg-warning-soft px-1.5 text-[9.5px] font-semibold whitespace-nowrap text-warning-text">
              <span className="size-[5px] shrink-0 rounded-full bg-warning" />
              <span className="truncate">{SESSION_MARK_LABEL[mark]}</span>
            </span>
          )}
        </div>
        <div className="flex w-[64px] shrink-0 flex-col gap-[5px] border-l border-border bg-bg p-2">
          <span className="h-[4px] w-[80%] rounded-full bg-text-4/35" />
          <span className="h-[4px] w-[55%] rounded-full bg-text-4/35" />
          <span className="mt-auto h-[26px] rounded-[4px] bg-surface-2" />
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * A project's drag image (DESIGN §6.21): the same 240 × 150 window card, with the project's name in its mini title bar and, in place of the
 * chat's quiet lines, a mini sidebar listing its first sessions with their marks — the window it is about to become.
 */
export function ProjectTearOffGhost() {
  const projectId = useUiStore((s) => s.projectDragGhost);
  const project = useProject(projectId ?? undefined);
  const summaries = useProjectsStore((s) => s.summaries);
  if (!projectId || typeof document === 'undefined') return null;
  const sessions = summaries.filter((x) => x.conversation.projectId === projectId && !x.conversation.routineId).slice(0, 4);
  return createPortal(
    <div
      aria-hidden
      data-tearoff-project-ghost={projectId}
      className="pointer-events-none fixed top-0 left-[-10000px] z-[200] flex flex-col overflow-hidden rounded-[10px] border border-border-strong bg-surface text-text shadow-float"
      style={{ width: GHOST_WIDTH, height: GHOST_HEIGHT }}
    >
      <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-border bg-chrome px-2">
        <span className="flex shrink-0 gap-[3px]">
          <span className="size-[6px] rounded-full bg-text-4" />
          <span className="size-[6px] rounded-full bg-text-4" />
          <span className="size-[6px] rounded-full bg-text-4" />
        </span>
        <FolderOpen aria-hidden size={11} strokeWidth={2.2} className="ml-1 shrink-0 text-text-3" />
        <span className="min-w-0 flex-1 truncate text-[11.5px] leading-none font-semibold">{project?.name || 'Project'}</span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[104px] shrink-0 flex-col gap-[3px] border-r border-border bg-chrome p-1.5">
          {sessions.map((s) => (
            <span key={s.conversation.id} className="flex h-[16px] min-w-0 items-center gap-1 rounded-[4px] px-1">
              <SessionStatusMark kind={sessionMark(s)} className="size-[9px]" />
              <span className="min-w-0 flex-1 truncate text-[9.5px] leading-none text-text-2">{s.conversation.title || 'New session'}</span>
            </span>
          ))}
          {sessions.length === 0 && <span className="h-[4px] w-[70%] rounded-full bg-text-4/45" />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-[5px] p-2.5">
          <span className="h-[4px] w-[82%] rounded-full bg-text-4/45" />
          <span className="h-[4px] w-[64%] rounded-full bg-text-4/45" />
          <span className="h-[4px] w-[74%] rounded-full bg-text-4/45" />
        </div>
      </div>
    </div>,
    document.body,
  );
}
