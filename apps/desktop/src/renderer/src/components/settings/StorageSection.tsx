// Settings › Storage (ARCHITECTURE §5.8c, DESIGN §6.18): what MuxCode still holds on disk, and the way back from an archive.
//
// This section exists because Archive used to be a trapdoor. An archived session is filtered out of `projects.summaries`, out of
// `projects.sessions`, out of the sidebar and out of the workspace's "found on disk" list (an archived record still counts as linked),
// so it became invisible while keeping every byte — its transcripts, its `file-history/` copies and its worktree. Two rules follow:
//   1. **This is the only list an archived session appears in**, so it must always be reachable, and it must offer both ways out:
//      Restore puts the record back, Delete is the existing preview-gated removal. A list you cannot act from is the same trapdoor.
//   2. **It says what is on disk, in bytes.** "Nothing has been deleted" is only reassuring if the sentence is followed by the size.
//      The number is one `stat` per segment transcript (storage.archived); the exact footprint is what the delete dialog asks for.

import { Archive, ArchiveRestore, Ellipsis, FolderOpen, HardDrive, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ArchivedSession, Conversation } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { formatBytes, plural, timeAgo } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { Button } from '../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { SectionLabel } from '../ui/SectionLabel';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { RemoveSessionDialog } from '../sidebar/RemoveSessionDialog';
import { removeSession, restoreSession } from '../sidebar/Sidebar';
import { StaleSessionsDialog } from './StaleSessionsDialog';

type ListState =
  | { status: 'loading' }
  | { status: 'ready'; rows: ArchivedSession[] }
  | { status: 'error'; error: string };

export function StorageSection() {
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [confirm, setConfirm] = useState<Conversation>();
  const [busyId, setBusyId] = useState<string>();
  const [staleOpen, setStaleOpen] = useState(false);
  const now = Date.now();

  const load = useCallback(() => {
    setState({ status: 'loading' });
    return api.storage.archived().then(
      (rows) => setState({ status: 'ready', rows }),
      (err) => setState({ status: 'error', error: errorMessage(err) }),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api.storage.archived().then(
      (rows) => !cancelled && setState({ status: 'ready', rows }),
      (err) => !cancelled && setState({ status: 'error', error: errorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = state.status === 'ready' ? state.rows : [];
  const totalBytes = rows.reduce((sum, r) => sum + (Number.isFinite(r.transcriptBytes) ? r.transcriptBytes : 0), 0);

  return (
    <section aria-labelledby="settings-storage" className="flex flex-col gap-2" data-testid="storage-section">
      <SectionLabel
        as="h2"
        id="settings-storage"
        className="px-0.5"
        action={rows.length > 0 ? <span className="text-[11.5px] text-text-3">{plural(rows.length, 'session')} · {formatBytes(totalBytes)}</span> : undefined}
      >
        Storage
      </SectionLabel>
      <div className="divide-y divide-border-soft rounded-[11px] border border-border bg-surface">
        {/*
          * The other half of the disk question, and the one the app had no answer to at all: transcripts from sessions MuxCode never
          * knew about, or stopped knowing about, which nothing in the app would ever lead you to.
          */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
          <div className="min-w-[240px] flex-1">
            <div className="text-[13px] font-medium text-text">Sessions nothing in MuxCode claims</div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
              Transcripts and the files beside them, in the Claude profiles MuxCode manages, that no session in MuxCode lists and that
              nothing is writing to. Deleting them is permanent: they do not go to the Trash.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="secondary" icon={HardDrive} onClick={() => setStaleOpen(true)}>
              Review…
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
          <div className="min-w-[240px] flex-1">
            <div className="text-[13px] font-medium text-text">Archived sessions</div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
              Archiving takes a session out of the sidebar and stops it. Nothing on disk is touched, so this is the only list it
              appears in — restore it, or delete it and its transcripts for good.
            </p>
          </div>
        </div>

        {state.status === 'loading' && (
          <div aria-busy="true" aria-label="Loading archived sessions" className="flex flex-col gap-2 px-4 py-3.5">
            <Skeleton height={12} width={220} />
            <Skeleton height={12} width={300} />
          </div>
        )}

        {state.status === 'error' && (
          <div className="px-4 py-3.5">
            <p role="alert" className="selectable text-[12px] text-error">
              Couldn't load the archived sessions: {state.error}
            </p>
          </div>
        )}

        {state.status === 'ready' && rows.length === 0 && (
          <div className="px-4 py-6">
            <EmptyState icon={Archive} size="sm" title="Nothing is archived">
              Archive a session from its row in the sidebar and it waits here.
            </EmptyState>
          </div>
        )}

        {rows.map((row) => {
          const c = row.conversation;
          const meta = [
            row.projectName,
            row.accountAlias,
            `Archived ${timeAgo(c.archivedAt ?? c.updatedAt, now)}`,
            // A session whose transcripts are gone can only be forgotten, so the row says that instead of showing "0 B".
            row.transcriptsGone ? 'Transcript gone' : formatBytes(row.transcriptBytes),
          ].filter(Boolean);
          return (
            <div key={c.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3" data-testid={`archived-row-${c.id}`}>
              <div className="min-w-[200px] flex-1">
                <div className="truncate text-[13px] font-medium text-text" title={c.title}>{c.title}</div>
                <p className="mt-0.5 font-mono text-[11px] text-text-3">{meta.join(' · ')}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={ArchiveRestore}
                  loading={busyId === c.id}
                  onClick={async () => {
                    setBusyId(c.id);
                    try {
                      await restoreSession(c);
                      await load();
                    } finally {
                      setBusyId(undefined);
                    }
                  }}
                >
                  Restore
                </Button>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton icon={Ellipsis} size="xs" label={`${c.title} actions`} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[220px]">
                    <DropdownMenuItem icon={FolderOpen} onSelect={() => void revealCwd(c.cwd)}>
                      Reveal folder
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem icon={Trash2} destructive onSelect={() => setConfirm(c)}>
                      Delete session and transcripts…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          );
        })}
      </div>

      <StaleSessionsDialog open={staleOpen} onOpenChange={setStaleOpen} />

      {/* The same preview-gated dialog the sidebar uses: an archived session is deleted by exactly the route a live one is. */}
      <RemoveSessionDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(undefined)}
        conversation={confirm}
        onRemove={async (conversation, options) => {
          await removeSession(conversation, options);
          await load();
        }}
      />
    </section>
  );
}

async function revealCwd(path: string): Promise<void> {
  try {
    await api.app.revealPath(path);
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't reveal the folder", detail: errorMessage(err) });
  }
}
