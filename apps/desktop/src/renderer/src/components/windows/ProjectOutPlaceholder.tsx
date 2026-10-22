// The main window's card for a project that is out in a window of its own (DESIGN §6.21), and for any of its sessions: the main window
// never shows them a second time — no transcript, composer, terminal or browser of them is mounted here — so every way of opening the
// project's page or one of its sessions in the main window (a row of its group, a Mission Control card, the palette, a link, Back) lands
// on this card, as a popped session's does on PoppedPlaceholder. It keeps what matters in view: for a session, its live status (the same
// box); for the project, how many of its sessions need the owner and what each waits for. Only its buttons act: [Show window] raises the
// project's window (at that session), an act of the owner that may switch desktop, and [Move back here] closes that window the guarded
// way, putting the project back here. A project removed while out, whose window stays open for its unsaved edits, says so and offers
// only [Show window].

import { AppWindow, FolderOpen } from 'lucide-react';
import { useMemo } from 'react';
import { formatRoute } from '../../lib/router';
import { moveProjectBackHere, showProjectWindow } from '../../lib/projectWindows';
import { showSessionWindow } from '../../lib/sessionWindows';
import { useProject, useProjectsStore, useSummary } from '../../state/projectsStore';
import { Button } from '../ui/Button';
import { needLine, useNeedsYou } from './NeedYouPill';
import { PoppedStatusBox, poppedStatus, usePoppedItem, usePoppedProvider } from './PoppedPlaceholder';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import { AppWindowArrowIn } from './windowIcons';

/** The project's sessions that need the owner, listed on its card at most this many (the rest are counted). */
const NEEDS_SHOWN = 3;

export function ProjectOutPlaceholder({ projectId, conversationId }: { projectId: string; conversationId?: string }) {
  const project = useProject(projectId);
  const projectsReady = useProjectsStore((s) => s.status.projects === 'ready');
  const summary = useSummary(conversationId);
  const sessions = useProjectsStore((s) => s.summaries.filter((x) => x.conversation.projectId === projectId && !x.conversation.routineId).length);
  const needs = useNeedsYou();
  const needing = useMemo(() => needs.filter((i) => i.summary.conversation.projectId === projectId), [needs, projectId]);
  const item = usePoppedItem(conversationId ?? '');
  const provider = usePoppedProvider(item);
  const now = Date.now();
  const status = conversationId && item ? poppedStatus(item, now, provider) : undefined;
  const gone = projectsReady && !project;
  const name = project?.name.trim();
  const title = summary?.conversation.title.trim();

  const heading = gone
    ? 'This project is no longer in MuxCode'
    : conversationId
      ? `${title ? `“${title}”` : 'This session'} is in ${name ? `${name}’s` : 'its project’s'} window`
      : `${name ?? 'This project'} is in its own window`;
  const lede = gone
    ? 'It was removed while it was out. Its window stays open for its unsaved edits, and nothing of it comes back here.'
    : conversationId
      ? `${name ?? 'Its project'} is in a window of its own, with its sessions. Closing that window brings them back here.`
      : 'Its sessions — their chats, files, terminals and browsers — are there. Closing that window brings them back here.';
  // A session's card raises the project window at it; once the project is gone (its sessions with it) only its window is left to raise.
  const show = () => {
    if (conversationId && !gone) void showSessionWindow(conversationId);
    else void showProjectWindow(projectId);
  };

  return (
    <main
      className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
      data-testid="project-out-placeholder"
      data-project-id={projectId}
      {...(conversationId ? { 'data-conversation-id': conversationId } : {})}
      {...(gone ? { 'data-gone': 'true' } : {})}
    >
      <section aria-label={heading} className="w-full max-w-[610px] overflow-hidden rounded-[14px] border border-border bg-surface shadow-float">
        <div className="flex items-start gap-3.5 px-5 pt-[18px] pb-3.5">
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-card bg-primary-soft text-primary-text shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_30%,transparent)]"
          >
            <FolderOpen size={20} strokeWidth={1.8} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <h2 className="text-[15px] leading-[1.35] font-semibold text-text">{heading}</h2>
            <p className="mt-1 text-[12.5px] leading-[1.55] text-text-2" data-testid="project-out-lede">{lede}</p>
          </div>
        </div>

        {conversationId && status && !gone && <PoppedStatusBox conversationId={conversationId} status={status} />}

        {!conversationId && !gone && (
          <div
            className="mx-5 flex flex-col gap-1.5 rounded-card border border-border-soft bg-bg px-3 py-[11px] light:border-border light:bg-surface-2"
            data-testid="project-out-status"
          >
            <div className="flex items-center gap-2">
              <span aria-hidden className={needing.length ? 'size-[7px] shrink-0 rounded-full bg-warning' : 'size-[7px] shrink-0 rounded-full bg-text-3/70 light:bg-text-4'} />
              <span className={needing.length
                ? 'text-[10px] leading-3 font-semibold tracking-[0.06em] text-warning-text uppercase'
                : 'text-[10px] leading-3 font-semibold tracking-[0.06em] text-text-3 uppercase'}
              >
                {sessions === 1 ? '1 session' : `${sessions} sessions`}
                {needing.length > 0 && ` · ${needing.length === 1 ? '1 needs you' : `${needing.length} need you`}`}
              </span>
            </div>
            {needing.slice(0, NEEDS_SHOWN).map((n) => (
              <button
                key={n.conversationId}
                type="button"
                onClick={() => void showSessionWindow(n.conversationId, formatRoute({ name: 'session', conversationId: n.conversationId, tab: 'chat' }))}
                className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-[7px] px-1.5 py-1 text-left transition-colors duration-150 hover:bg-surface-hover"
                data-testid="project-out-need"
              >
                <SessionStatusMark summary={n.summary} kind={n.kind === 'limit' ? 'limited' : 'awaiting'} />
                <span className="min-w-0 shrink truncate text-[12.5px] font-semibold text-text">{n.summary.conversation.title}</span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-3">{needLine(n, now)}</span>
              </button>
            ))}
            {needing.length > NEEDS_SHOWN && (
              <span className="text-[11.5px] text-text-3">and {needing.length - NEEDS_SHOWN} more</span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 px-5 pt-3.5 pb-4">
          <Button variant="primary" icon={AppWindow} onClick={show} data-testid="project-out-show-window">
            Show window
          </Button>
          {!gone && (
            <Button variant="secondary" icon={AppWindowArrowIn} onClick={() => void moveProjectBackHere(projectId)} data-testid="project-out-move-back">
              Move back here
            </Button>
          )}
          <span className="flex-1" />
          {status?.needsYou && status.hint && <span className="text-[11.5px] text-text-3" data-testid="project-out-hint">{status.hint}</span>}
        </div>
      </section>
    </main>
  );
}
