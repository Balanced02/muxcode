// Settings › Storage › "Sessions nothing in MuxCode claims" (ARCHITECTURE §5.8c, DESIGN §6.18).
//
// This is the answer to "transcripts pile up on disk and there is no way to get to them and delete". Everything about it follows from
// the fact that it deletes files MuxCode has no record of, permanently:
//
//   1. **Nothing is ever preselected.** Not by age, not by size, not "all". The owner ticks rows, and the count they ticked is what the
//      confirmation names. An "older than" control exists, but it filters the VIEW — it never decides what may go.
//   2. **The counts are stated out loud.** "312 on disk, 271 listed by MuxCode, 3 open right now, 38 below" is the sentence that makes
//      an empty list readable. Without it, a scan that could not read a directory looks identical to a clean disk.
//   3. **A row that cannot be deleted says why.** Its tick is disabled with the reason from `blocked`, rather than being absent.
//   4. **A refusal re-scans.** Main refuses the whole call when a row moved since it was listed, so the dialog reloads and the owner is
//      looking at what is on disk now.

import { HardDrive, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StaleScan, StaleSession } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { formatBytes, plural, timeAgo, tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Checkbox, SegmentedControl } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { RemoveStaleDialog } from './RemoveStaleDialog';

/** The default "older than" filter: the CLI's own retention default (TF 3.7). A filter on the view, never a deletion criterion. */
export const STALE_FILTER_DAYS = 30;

type ScanState =
  | { status: 'loading' }
  | { status: 'ready'; scan: StaleScan }
  | { status: 'error'; error: string };

const keyOf = (s: StaleSession): string => `${s.configDir ?? 'default'}:${s.sessionId}`;

export interface StaleSessionsDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

export function StaleSessionsDialog({ open, onOpenChange }: StaleSessionsDialogProps) {
  const home = useAppStore((s) => s.appInfo?.home);
  const [state, setState] = useState<ScanState>({ status: 'loading' });
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [age, setAge] = useState<'old' | 'all'>('old');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const now = Date.now();

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    setTicked(new Set());   // a fresh scan is a fresh review: a tick from the last one means nothing now
    try {
      setState({ status: 'ready', scan: await api.storage.scan() });
    } catch (err) {
      setState({ status: 'error', error: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const scan = state.status === 'ready' ? state.scan : undefined;
  const shown = useMemo(() => {
    const all = scan?.sessions ?? [];
    if (age === 'all') return all;
    const cutoff = now - STALE_FILTER_DAYS * 24 * 60 * 60 * 1000;
    return all.filter((s) => s.lastModified <= cutoff);
  }, [scan, age, now]);

  const deletable = shown.filter((s) => s.deletable);
  // A tick can survive a filter change, so the selection is always intersected with what is on screen before it is acted on.
  const selected = useMemo(() => deletable.filter((s) => ticked.has(keyOf(s))), [deletable, ticked]);
  const selectedBytes = selected.reduce((sum, s) => sum + s.sizeBytes, 0);
  const allTicked = deletable.length > 0 && selected.length === deletable.length;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Sessions on this Mac that MuxCode doesn't list"
      showTitle
      width={720}
      placement="center"
      actions={
        <>
          <Button variant="ghost" icon={RefreshCw} onClick={() => void load()} disabled={state.status === 'loading'}>
            Rescan
          </Button>
          <span className="flex-1 truncate text-[11.5px] text-text-3">
            {selected.length > 0
              ? `${plural(selected.length, 'session')} selected · ${formatBytes(selectedBytes)}`
              : scan
                ? `Checked ${timeAgo(scan.scannedAt, now)}`
                : ''}
          </span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button variant="danger" disabled={selected.length === 0} onClick={() => setConfirmOpen(true)}>
            {selected.length > 0 ? `Delete ${plural(selected.length, 'session')}…` : 'Delete…'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 px-5 py-4" data-testid="stale-sessions">
        <p className="text-[13px] leading-relaxed text-text-2">
          These are Claude Code sessions in the profiles MuxCode manages that no session in MuxCode lists and that nothing is writing to.
          Deleting them is permanent — they do not go to the Trash, and they can't be resumed afterwards.
        </p>

        {state.status === 'loading' && (
          <div aria-busy="true" aria-label="Scanning the profiles" className="flex flex-col gap-2">
            <Skeleton height={12} width={280} />
            <Skeleton height={12} width={360} />
            <Skeleton height={12} width={320} />
          </div>
        )}

        {state.status === 'error' && (
          <p role="alert" className="selectable text-[12px] text-error">
            Couldn't scan the profiles: {state.error}
          </p>
        )}

        {scan && (
          <>
            {/* The sentence that makes an empty list readable: every session on disk is accounted for in one of four ways. */}
            <p className="text-[12px] text-text-3" data-testid="stale-counts">
              {plural(scan.onDisk, 'session')} on disk across {plural(scan.profiles, 'profile')}. MuxCode lists {scan.claimed}
              {scan.liveSkipped > 0 ? `, ${scan.liveSkipped} ${scan.liveSkipped === 1 ? 'is' : 'are'} open in another Claude Code right now` : ''}
              , and {scan.sessions.length} {scan.sessions.length === 1 ? 'is' : 'are'} unclaimed.
            </p>

            {scan.truncated && (
              <Banner tone="info" title="Only the newest are listed">
                There are more unclaimed sessions than this list holds. Delete some and scan again.
              </Banner>
            )}
            {scan.unreadable.length > 0 && (
              <Banner tone="warning" title={`MuxCode couldn't read ${plural(scan.unreadable.length, 'folder')}`}>
                This list may be short. {scan.unreadable.map((u) => tildify(u.path, home)).join(', ')}
              </Banner>
            )}

            <div className="flex items-center justify-between gap-3">
              <Checkbox
                checked={allTicked ? true : selected.length > 0 ? 'indeterminate' : false}
                disabled={deletable.length === 0}
                aria-label="Select every session listed"
                onCheckedChange={(on) => setTicked(on ? new Set(deletable.map(keyOf)) : new Set())}
                label={<span className="text-[12px] font-normal text-text-2">{plural(shown.length, 'session')} listed</span>}
              />
              <SegmentedControl
                size="sm"
                aria-label="How old"
                value={age}
                onValueChange={setAge}
                options={[{ value: 'old', label: `Older than ${STALE_FILTER_DAYS} days` }, { value: 'all', label: 'All' }]}
              />
            </div>

            {shown.length === 0 ? (
              <EmptyState icon={HardDrive} size="sm" title={scan.sessions.length === 0 ? 'Nothing is unclaimed' : `Nothing older than ${STALE_FILTER_DAYS} days`}>
                {scan.sessions.length === 0
                  ? 'Every Claude session in these profiles belongs to a session MuxCode lists.'
                  : 'Switch to All to see the rest.'}
              </EmptyState>
            ) : (
              <ul className="divide-y divide-border-soft overflow-hidden rounded-[11px] border border-border bg-surface">
                {shown.map((s) => {
                  const key = keyOf(s);
                  const reason = s.blocked[0]?.reason;
                  return (
                    <li key={key} className="flex items-start gap-3 px-3 py-2.5" data-testid={`stale-row-${s.sessionId}`}>
                      <span className="pt-[3px]">
                        <Checkbox
                          checked={ticked.has(key)}
                          disabled={!s.deletable}
                          aria-label={s.deletable ? `Delete ${s.title}` : `${s.title} can't be deleted: ${reason ?? 'nothing to delete'}`}
                          onCheckedChange={(on) =>
                            setTicked((prev) => {
                              const next = new Set(prev);
                              if (on) next.add(key);
                              else next.delete(key);
                              return next;
                            })
                          }
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-text" title={s.title}>{s.title}</span>
                          <Badge variant="soft" tone={s.reason === 'no-record' ? 'neutral' : 'warning'}>
                            {s.reason === 'no-record' ? 'Nothing claims it' : 'Leftover files'}
                          </Badge>
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-text-3" title={s.transcriptPath ?? s.cwd}>
                          {s.transcriptPath ? tildify(s.transcriptPath, home) : `${plural(s.fileCount, 'file')} keyed to ${s.sessionId}`}
                        </p>
                        <p className="mt-0.5 text-[11px] text-text-3">
                          {[s.accountAlias, formatBytes(s.sizeBytes), `Last written ${timeAgo(s.lastModified, now)}`].join(' · ')}
                        </p>
                        {/* Never silently undeletable: the reason main gave is the reason on screen. */}
                        {!s.deletable && <p className="mt-1 text-[11px] text-warning">{reason ?? 'MuxCode found nothing here it may delete.'}</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>

      {scan && (
        <RemoveStaleDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          scannedAt={scan.scannedAt}
          sessions={selected}
          onDone={() => void load()}
        />
      )}
    </Dialog>
  );
}
