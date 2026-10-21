// Settings › Storage (docs/ARCHITECTURE.md §5.8c): the Claude sessions on disk that nothing in MuxCode claims, and the reviewed
// deletion of them. `storage.scan` / `storage.remove`.
//
// This is the first code in the app that unlinks files no MuxCode record names, so the rules it works to are stricter than a session
// removal's, not looser:
//
//   1. **"Stale" means unreachable, never old.** A row is offered because nothing leads back to it — no conversation on record lists it
//      by path, by `dev:ino` or by Claude session id — not because it has not been touched for a while. An ARCHIVED session is a record,
//      so it is never stale; it has its own list. The review's "older than" control is a filter on the view, nothing more.
//   2. **Liveness is asked of the disk, not of this process.** The in-memory lock only knows processes MuxCode started, while a `claude`
//      in Terminal.app appends to the same transcript. So `findLiveHolders` is consulted, which reads the CLI's own per-profile registry.
//   3. **Nothing is deleted that was not on screen.** `storage.remove` takes the reviewed rows, re-derives each one, intersects its fresh
//      footprint with the reviewed paths, and refuses the whole call when anything moved. It never iterates the caller's list and unlinks.
//   4. **An empty answer must not read as "nothing there".** Every filesystem error is swallowed per directory, so the scan carries its
//      own counts: `onDisk`, `claimed`, `liveSkipped`, `truncated` and the `unreadable` directories.

import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Account, RemoveStaleResult, ReviewedStaleSessions, StaleScan, StaleSession, StalePath } from '@shared/models';
import { providerOf } from '@shared/providers';
import type { ConversationStore } from './ConversationStore';
import type { TranscriptIndex } from './TranscriptIndex';
import { orphanFootprint, sessionFootprint, tmpMirrorRoot, type Footprint } from './history';
import { deleteFootprintEntries } from './footprintDelete';

/** The review lists at most this many unclaimed sessions (newest first); the rest is reported as `truncated`. */
export const STALE_MAX_SESSIONS = 300;

/** The CLI's own `cleanupPeriodDays` default (TF 3.7). The review's default "older than" FILTER — never a deletion criterion. */
export const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The per-id directories the CLI's sweep leaves behind when the transcript is already gone (TF 3.7). */
const SIDECAR_ROOTS = ['file-history', 'tasks', 'session-env'] as const;

export interface StaleSessionsOptions {
  home: string;
  tmpdir?: string;
  uid?: number;
  accounts: () => Account[];
  store: ConversationStore;
  index: TranscriptIndex;
  now?: () => number;
}

/** A path, its `dev:ino` and its resolved form: the three keys a claim is tested by (the same identity `removalPlan` uses). */
async function fileKeys(p: string): Promise<string[]> {
  const out = [path.resolve(p)];
  try {
    const st = await fsp.stat(p);
    if (st.ino) out.push(`${st.dev}:${st.ino}`);
  } catch {
    /* gone or unreadable: the resolved path is still a key */
  }
  return out;
}

export class StaleSessions {
  private readonly o: StaleSessionsOptions;
  private readonly now: () => number;
  /** One scan at a time: a second caller awaits the first rather than walking every profile again. */
  private scanning?: Promise<StaleScan>;

  constructor(o: StaleSessionsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  private tmpRoot(): string | undefined {
    return tmpMirrorRoot(this.o.tmpdir ?? os.tmpdir(), this.o.uid ?? process.getuid?.());
  }

  /**
   * Every key every conversation ON RECORD claims: the resolved path and `dev:ino` of each segment transcript, and `sid:<id>` for each
   * Claude session id. `everyConversation` and not `listAllConversations`, for the same reason `removalPlan` uses it — archived records
   * and records whose project row is missing can still be opened and resumed, so a check whose job is to stop a deletion must not be
   * narrower than the records the app can still act on.
   */
  private async claimedKeys(): Promise<Set<string>> {
    const out = new Set<string>();
    for (const c of this.o.store.everyConversation()) {
      for (const seg of c.segments) {
        if (seg.claudeSessionId) out.add(`sid:${seg.claudeSessionId}`);
        if (!seg.transcriptPath) continue;
        for (const key of await fileKeys(seg.transcriptPath)) out.add(key);
      }
    }
    return out;
  }

  /** storage.scan. Read-only. */
  scan(): Promise<StaleScan> {
    if (!this.scanning) {
      this.scanning = this.runScan().finally(() => {
        this.scanning = undefined;
      });
    }
    return this.scanning;
  }

  private async runScan(): Promise<StaleScan> {
    const profiles = this.o.index.profileRoots();   // Claude profiles only (TranscriptIndex)
    const accounts = this.o.accounts().filter((a) => providerOf(a) === 'claude');   // a Grok `null` is ~/.grok, not this default profile
    const aliasFor = (configDir: string | null): string =>
      accounts.find((a) => a.configDir === configDir)?.alias ?? (configDir ? path.basename(configDir) : 'default');
    const claimed = await this.claimedKeys();
    const tmpRoot = this.tmpRoot();

    // Pass 1: the transcripts. `keep` runs on every candidate, so it also counts what a record claims.
    let claimedCount = 0;
    const byPathClaimed = new Set<string>();
    const scan = await this.o.index.scanAll({
      limit: STALE_MAX_SESSIONS,
      keep: (sessionId, file) => {
        const abs = path.resolve(file);
        if (claimed.has(abs) || claimed.has(`sid:${sessionId}`)) {
          claimedCount += 1;
          byPathClaimed.add(abs);
          return false;
        }
        return true;
      },
    });

    // `dev:ino` cannot be tested inside the synchronous `keep`, so the claim is checked again here — before anything is offered.
    const candidates: typeof scan.sessions = [];
    for (const s of scan.sessions) {
      const keys = await fileKeys(s.transcriptPath);
      if (keys.some((k) => claimed.has(k))) {
        claimedCount += 1;
        continue;
      }
      candidates.push(s);
    }

    const sessions: StaleSession[] = [];
    let liveSkipped = 0;
    const offeredIds = new Set<string>();
    for (const s of candidates) {
      // A `claude` running in a terminal right now holds this transcript: never offered, and counted so the total adds up.
      if ((await this.o.index.findLiveHolders(s.sessionId)).length > 0) {
        liveSkipped += 1;
        continue;
      }
      const profile = profiles.find((p) => p.configDir === s.configDir) ?? profiles.find((p) => path.resolve(p.dir) === path.resolve(path.dirname(path.dirname(path.dirname(s.transcriptPath)))));
      if (!profile) continue;   // outside every profile MuxCode manages: not this app's to delete
      const footprint = await sessionFootprint(s.transcriptPath, profile.dir, tmpRoot);
      offeredIds.add(s.sessionId);
      sessions.push(this.rowOf({
        sessionId: s.sessionId, configDir: s.configDir, accountAlias: aliasFor(s.configDir), reason: 'no-record',
        transcriptPath: s.transcriptPath, cwd: s.cwd, title: s.title, firstPrompt: s.firstPrompt,
        lastModified: s.lastModified, footprint,
      }));
    }

    // Pass 2: ids whose transcript is already gone but whose sidecars are not — what the CLI's uneven sweep left (TF 3.7).
    for (const profile of profiles) {
      for (const sid of await this.orphanIds(profile.dir, claimed, offeredIds)) {
        if ((await this.o.index.findLiveHolders(sid)).length > 0) {
          liveSkipped += 1;
          continue;
        }
        const footprint = await orphanFootprint(sid, profile.dir, tmpRoot);
        if (footprint.entries.length === 0 && footprint.blocked.length === 0) continue;
        const newest = await this.newestMtime(footprint);
        sessions.push(this.rowOf({
          sessionId: sid, configDir: profile.configDir, accountAlias: aliasFor(profile.configDir), reason: 'sidecar-only',
          title: 'Leftover session files', lastModified: newest, footprint,
        }));
      }
    }

    sessions.sort((a, b) => b.lastModified - a.lastModified);
    return {
      scannedAt: this.now(),
      profiles: profiles.length,
      onDisk: scan.onDisk,
      claimed: claimedCount,
      liveSkipped,
      sessions,
      totalBytes: sessions.reduce((sum, s) => sum + s.sizeBytes, 0),
      truncated: scan.truncated,
      unreadable: scan.unreadable,
    };
  }

  /**
   * Session ids under one profile that have sidecar files and no transcript anywhere in it. The "no transcript" test is deliberately
   * generous: an `agent-<sid>.jsonl` or a `<sid>.jsonl.superseded-*` in any slug dir counts, or an agent run's edit history would be
   * reported as an orphan while the conversation it belongs to is still on disk.
   */
  private async orphanIds(profileRoot: string, claimed: Set<string>, alreadyOffered: Set<string>): Promise<string[]> {
    const ids = new Set<string>();
    for (const root of SIDECAR_ROOTS) {
      for (const name of await fsp.readdir(path.join(profileRoot, root)).catch(() => [] as string[])) {
        if (name.startsWith('.') || name.includes(path.sep)) continue;
        ids.add(name);
      }
    }
    for (const name of await fsp.readdir(path.join(profileRoot, 'debug')).catch(() => [] as string[])) {
      if (name.endsWith('.txt')) ids.add(name.slice(0, -'.txt'.length));
    }
    if (ids.size === 0) return [];

    // Every id a transcript in this profile mentions, in any form.
    const onDisk = new Set<string>();
    const projects = path.join(profileRoot, 'projects');
    for (const slug of await fsp.readdir(projects).catch(() => [] as string[])) {
      for (const f of await fsp.readdir(path.join(projects, slug)).catch(() => [] as string[])) {
        if (!f.includes('.jsonl')) continue;
        const base = f.startsWith('agent-') ? f.slice('agent-'.length) : f;
        onDisk.add(base.slice(0, base.indexOf('.jsonl')));
      }
    }
    return [...ids].filter((sid) => !onDisk.has(sid) && !claimed.has(`sid:${sid}`) && !alreadyOffered.has(sid));
  }

  /** The newest mtime among a footprint's entries, so a row with no transcript still has an honest date. */
  private async newestMtime(footprint: Footprint): Promise<number> {
    let newest = 0;
    for (const e of footprint.entries) {
      const st = await fsp.stat(e.path).catch(() => undefined);
      if (st && st.mtimeMs > newest) newest = st.mtimeMs;
    }
    return newest;
  }

  private rowOf(o: {
    sessionId: string; configDir: string | null; accountAlias: string; reason: StaleSession['reason'];
    transcriptPath?: string; cwd?: string; title: string; firstPrompt?: string; lastModified: number; footprint: Footprint;
  }): StaleSession {
    const paths: StalePath[] = o.footprint.entries.map((e) => ({
      path: e.path, kind: e.kind, dir: e.dir, sizeBytes: e.sizeBytes, ...(e.fileCount === undefined ? {} : { fileCount: e.fileCount }),
    }));
    const row: StaleSession = {
      sessionId: o.sessionId,
      configDir: o.configDir,
      accountAlias: o.accountAlias,
      reason: o.reason,
      title: o.title,
      lastModified: o.lastModified,
      sizeBytes: paths.reduce((sum, p) => sum + (Number.isFinite(p.sizeBytes) ? p.sizeBytes : 0), 0),
      fileCount: paths.length,
      paths,
      blocked: o.footprint.blocked,
      // Nothing to delete but something refused (a lone symlink) must not present a tick that would do nothing.
      deletable: paths.length > 0,
    };
    if (o.transcriptPath) row.transcriptPath = o.transcriptPath;
    if (o.cwd) row.cwd = o.cwd;
    if (o.firstPrompt) row.firstPrompt = o.firstPrompt;
    return row;
  }

  /**
   * storage.remove: **refuse, delete, report** — one step shorter than a session removal, because no record names these sessions, so
   * there is no live entry, no terminal and no agent browser to stop first. The reason is stated rather than assumed.
   *
   * Every refusal aborts the WHOLE call and deletes nothing. Partial obedience to a request whose premise has changed is the one outcome
   * a reviewed deletion must not have.
   */
  async remove(reviewed: ReviewedStaleSessions): Promise<RemoveStaleResult> {
    const rows = Array.isArray(reviewed?.sessions) ? reviewed.sessions : [];
    if (rows.length === 0) return { deleted: [], freedBytes: 0, removedSessions: 0, blocked: [] };

    const profiles = this.o.index.profileRoots();
    const claimed = await this.claimedKeys();
    const tmpRoot = this.tmpRoot();

    // (1) The only unguarded input on the app's first `rm` of files no record claims: check it before a single path is built.
    const planned: { sid: string; entries: Footprint['entries']; blocked: Footprint['blocked'] }[] = [];
    for (const row of rows) {
      const profile = profiles.find((p) => p.configDir === (row?.configDir ?? null));
      if (!profile) throw new Error('That profile is not one MuxCode manages.');
      const sid = typeof row?.sessionId === 'string' ? row.sessionId.trim() : '';
      if (!sid || sid === '.' || sid === '..' || sid.includes(path.sep)) throw new Error('That session id is not one MuxCode can act on.');
      const wanted = new Set((Array.isArray(row.paths) ? row.paths : []).map((p) => path.resolve(String(p))));

      // (2) Re-derive and re-classify. A row that is now claimed, now live, or holds a path the owner never saw refuses everything.
      if (claimed.has(`sid:${sid}`)) throw new Error('A session in MuxCode now uses those files. Scan again before deleting them.');
      if ((await this.o.index.findLiveHolders(sid)).length > 0) throw new Error('A Claude Code is using that session right now. Scan again before deleting it.');

      const transcript = await this.transcriptOf(sid, profile.dir, wanted);
      const fresh = transcript
        ? await sessionFootprint(transcript, profile.dir, tmpRoot)
        : await orphanFootprint(sid, profile.dir, tmpRoot);
      if (transcript && (await fileKeys(transcript)).some((k) => claimed.has(k))) {
        throw new Error('A session in MuxCode now uses those files. Scan again before deleting them.');
      }
      for (const e of fresh.entries) {
        if (!wanted.has(path.resolve(e.path))) {
          throw new Error('This session changed on disk since you reviewed it. Scan again before deleting it.');
        }
      }
      if (transcript) {
        const st = await fsp.stat(transcript).catch(() => undefined);
        if (st && Number.isFinite(row.lastModified) && Math.round(st.mtimeMs) !== Math.round(row.lastModified)) {
          throw new Error('This session changed on disk since you reviewed it. Scan again before deleting it.');
        }
      }
      // (3) Only the intersection is ever passed to the deleter: the fresh footprint filtered by what was on screen.
      planned.push({ sid, entries: fresh.entries.filter((e) => wanted.has(path.resolve(e.path))), blocked: fresh.blocked });
    }

    const deleted: string[] = [];
    const blocked = planned.flatMap((p) => p.blocked);
    let freedBytes = 0;
    let removedSessions = 0;
    for (const p of planned) {
      const result = await deleteFootprintEntries(p.entries);
      deleted.push(...result.deleted);
      freedBytes += result.freedBytes;
      blocked.push(...result.blocked);
      if (result.blocked.length === 0 && p.entries.length > 0) removedSessions += 1;
    }
    return { deleted, freedBytes, removedSessions, blocked };
  }

  /** The reviewed transcript path for this id, if the review listed one inside this profile's `projects/`. */
  private async transcriptOf(sid: string, profileRoot: string, wanted: Set<string>): Promise<string | undefined> {
    const projects = path.resolve(path.join(profileRoot, 'projects'));
    for (const p of wanted) {
      if (path.basename(p) === `${sid}.jsonl` && p.startsWith(`${projects}${path.sep}`)) return p;
    }
    return undefined;
  }
}
