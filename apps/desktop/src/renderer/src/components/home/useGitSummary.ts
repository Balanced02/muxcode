// Branch + uncommitted count per project folder for Home rows and the project overview header (git.status, cached briefly so
// moving between views doesn't re-run git for every project). Refetches on git.changed for a folder that someone watches.

import { useEffect, useState } from 'react';
import type { GitStatus } from '@shared/models';
import { api } from '../../lib/api';
import { onMuxEventType } from '../../lib/events';

export interface GitSummary {
  isRepo: boolean;
  branch?: string;
  uncommitted: number;
  error?: string;
}

const TTL_MS = 15_000;
/** At most this many git.status calls run at once ("View all" on 50 projects queues the rest). */
export const GIT_SUMMARY_CONCURRENCY = 4;
const cache = new Map<string, { at: number; value: GitSummary }>();
const inflight = new Map<string, Promise<GitSummary>>();
let running = 0;
const queue: (() => void)[] = [];

function limited<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        running--;
        queue.shift()?.();
      });
    };
    if (running < GIT_SUMMARY_CONCURRENCY) start();
    else queue.push(start);
  });
}

const toSummary = (s: GitStatus): GitSummary => ({ isRepo: s.isRepo, branch: s.branch, uncommitted: s.files.length, error: s.error });

function fetchSummary(path: string, force = false): Promise<GitSummary> {
  const hit = cache.get(path);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value);
  const pending = inflight.get(path);
  if (pending && !force) return pending;
  const p = limited(() => api.git.status(path)).then(
    (s) => toSummary(s),
    (err: unknown) => ({ isRepo: false, uncommitted: 0, error: err instanceof Error ? err.message : String(err) }),
  ).then((value) => {
    cache.set(path, { at: Date.now(), value });
    if (inflight.get(path) === p) inflight.delete(path);
    return value;
  });
  inflight.set(path, p);
  return p;
}

/** Test helper. */
export function clearGitSummaryCache(): void {
  cache.clear();
  inflight.clear();
}

export function useGitSummaries(paths: string[]): Record<string, GitSummary | undefined> {
  const key = paths.join('\n');
  const [state, setState] = useState<Record<string, GitSummary | undefined>>(() =>
    Object.fromEntries(paths.map((p) => [p, cache.get(p)?.value])));

  useEffect(() => {
    let live = true;
    const list = key ? key.split('\n') : [];
    for (const path of list) {
      void fetchSummary(path).then((value) => {
        if (live) setState((prev) => (prev[path] === value ? prev : { ...prev, [path]: value }));
      });
    }
    const off = onMuxEventType('git.changed', (e) => {
      if (!list.includes(e.cwd)) return;
      void fetchSummary(e.cwd, true).then((value) => live && setState((prev) => ({ ...prev, [e.cwd]: value })));
    });
    return () => {
      live = false;
      off();
    };
  }, [key]);

  return state;
}

export function useGitSummary(path: string | undefined): GitSummary | undefined {
  return useGitSummaries(path ? [path] : [])[path ?? ''];
}
