// The one place a session's on-disk footprint is unlinked (docs/ARCHITECTURE.md §5.8 "Removing a session", §5.8c Storage).
//
// It is its own module because two callers need it — `conversations.remove` for a session MuxCode has a record of, and `storage.remove`
// for the Claude sessions on disk that no record claims — and a second copy would be a second set of verification rules. The rules:
//
//   * **Transcripts first**, so the conversation text goes even if something later fails.
//   * `recursive` only for a directory, and never follow a symlink: `sessionFootprint`/`orphanFootprint` already refuse those, and this
//     keeps the guarantee at the point of the `rm` as well.
//   * **Check the path again afterwards.** `fsp.rm` with `force: true` swallows errors, so a file still on disk after a "successful" rm
//     becomes a blocked entry rather than a silent claim that it went.
//   * Permanent: `fsp.rm`, not the Trash. Every dialog above this says so.
//
// history.ts stays read-only ("transcripts are only ever read here"), so the deleting half lives here rather than beside the listing half.

import { existsSync, promises as fsp } from 'node:fs';
import type { RemovalObstacle } from '@shared/models';
import type { FootprintEntry } from './history';

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The order the kinds are deleted in: the conversation text first, then the owner's own files, then the rest. */
const ORDER: FootprintEntry['kind'][] = ['transcript', 'file-history', 'other'];

/**
 * Deletes each entry and reports, per path, which of the two happened. `freedBytes` counts only what really went, so a caller can never
 * report space it did not free.
 */
export async function deleteFootprintEntries(
  entries: readonly FootprintEntry[],
): Promise<{ deleted: string[]; freedBytes: number; blocked: RemovalObstacle[] }> {
  const deleted: string[] = [];
  const blocked: RemovalObstacle[] = [];
  let freedBytes = 0;
  for (const kind of ORDER) {
    for (const e of entries.filter((x) => x.kind === kind)) {
      try {
        await fsp.rm(e.path, { recursive: e.dir, force: true, maxRetries: 3 });
        if (existsSync(e.path)) throw new Error('it is still on disk');
        deleted.push(e.path);
        freedBytes += Number.isFinite(e.sizeBytes) ? e.sizeBytes : 0;
      } catch (err) {
        blocked.push({ what: e.path, kind: e.kind, reason: `MuxCode could not delete it (${errorMessage(err)}).` });
      }
    }
  }
  return { deleted, freedBytes, blocked };
}
