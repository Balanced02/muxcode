// Mock: git.* (Changes panel, Git tab, commit, worktrees). Owner after renderer-foundation: renderer-panels.
// Placeholder data only (see data.ts: Harbor has the design's 9 changed files, +126 −14).
// Diffs are generated so their +/− counts match the status rows (the design's CarerHome.tsx lines come first).
// A commit message containing "hook-fail" fails like a rejecting pre-commit hook (visual QA of the commit error state).
// QA knob `changes=many` (read once at load): the main session's status also lists a staged rename with spaces in its path and
// 3 000 untracked files (the virtualised Changes list); those extras are for looking at, commits ignore them.

import type { Conversation, GitFileChange, GitStatus, WorktreeRemovalPreview } from '@shared/models';
import type { MuxApi } from '@shared/ipc';
import { parseHash } from '../lib/router';
import type { MockContext } from './context';
import { MOCK_MAIN_CONVERSATION_ID } from './data';

const MAX_DIFF_LINES = 60;
/** Ignored entries every mock worktree holds (build output and dependencies, which `git worktree remove` deletes). */
const MOCK_IGNORED_WORKTREE_FILES = ['.env.local', 'dist/', 'node_modules/'];

/**
 * What removing this session's app-created worktree would delete; undefined when there is none the app may remove.
 * Shared with the conversations mock, whose previewRemove embeds the same lists.
 */
export function mockWorktreePreview(ctx: MockContext, c: Conversation): WorktreeRemovalPreview | undefined {
  if (!c.worktree?.createdByApp) return undefined;
  return {
    path: c.worktree.path, branch: c.worktree.branch,
    changedFiles: (ctx.data.changesByCwd.get(c.cwd) ?? []).map((f) => f.path),
    ignoredFiles: [...MOCK_IGNORED_WORKTREE_FILES], ignoredTruncated: false,
  };
}

/** The A SrMh4 diff card lines, reused for the first lines of any .tsx change. */
const TSX_REMOVED = ['    <View style={styles.header}>', '      <Text style={styles.greeting}>Good morning</Text>', '      <Text style={styles.subtitle}>{shiftCount} shifts today</Text>', '    </View>'];
const TSX_ADDED = [
  '    <View style={[styles.header, compact && styles.compact]}>',
  '      <Avatar size={40} source={carer.photo} />',
  '      <Text style={styles.greeting} numberOfLines={1}>',
  '        {greeting}, {carer.firstName}',
  '      </Text>',
  '    </View>',
  '    <ShiftSummary count={shiftCount} compact={compact} />',
];

function codeLine(path: string, i: number, added: boolean): string {
  if (path.endsWith('.json')) return added ? `    "react-native-safe-area-context": "^5.${i}.0",` : `    "react-native-safe-area-context": "^4.${i}.0",`;
  if (path.endsWith('.tsx')) {
    const pool = added ? TSX_ADDED : TSX_REMOVED;
    if (i < pool.length) return pool[i]!;
    return added ? `  const gap${i} = compact ? theme.space.sm : theme.space.md;` : `  const gap${i} = theme.space.md;`;
  }
  return added ? `export const space${i} = scale(${i + 1}) * density;` : `export const space${i} = ${(i + 1) * 4};`;
}

/** A unified patch with exactly min(additions, 60) added and min(deletions, 60) removed lines. */
export function mockPatch(f: GitFileChange): string {
  const add = Math.min(f.additions, MAX_DIFF_LINES);
  const del = Math.min(f.deletions, MAX_DIFF_LINES);
  const plus = Array.from({ length: add }, (_, i) => `+${codeLine(f.path, i, true)}`);
  const minus = Array.from({ length: del }, (_, i) => `-${codeLine(f.path, i, false)}`);
  const header = [`diff --git a/${f.oldPath ?? f.path} b/${f.path}`];
  if (f.status === 'A' || f.status === '?') {
    return [...header, 'new file mode 100644', '--- /dev/null', `+++ b/${f.path}`, `@@ -0,0 +1,${add} @@`, ...plus].join('\n');
  }
  if (f.status === 'D') {
    return [...header, 'deleted file mode 100644', `--- a/${f.path}`, '+++ /dev/null', `@@ -1,${del} +0,0 @@`, ...minus].join('\n');
  }
  const before = f.path.endsWith('.tsx') ? [' export function CarerHome({ carer }: Props) {', '   const compact = useBreakpoint() === "compact";', '   return ('] : [' // spacing scale', ' import { scale } from "./scale";', ''];
  const after = f.path.endsWith('.tsx') ? ['     {children}', '   );', ' }'] : [' ', ' export default space;', ''];
  const context = (lines: string[]) => lines.filter((l) => l !== '');
  const pre = context(before);
  const post = context(after);
  return [
    ...header,
    `--- a/${f.oldPath ?? f.path}`,
    `+++ b/${f.path}`,
    `@@ -61,${pre.length + del + post.length} +61,${pre.length + add + post.length} @@`,
    ...pre,
    ...minus,
    ...plus,
    ...post,
  ].join('\n');
}

const HOOK_FAILURE = [
  'husky - pre-commit hook exited with code 1 (error)',
  '',
  '✖ eslint --max-warnings=0:',
  '',
  '/Users/alex/Projects/harbor/src/screens/CarerHome.tsx',
  "  42:7  error  'shiftCount' is assigned a value but never used  @typescript-eslint/no-unused-vars",
  '',
  '✖ 1 problem (1 error, 0 warnings)',
].join('\n');

export interface GitMockKnobs {
  changes?: 'many';
}

function readKnobs(): GitMockKnobs {
  if (typeof window === 'undefined' || !window.location) return {};
  return parseHash(window.location.hash).query.changes === 'many' ? { changes: 'many' } : {};
}

const MANY_EXTRA: GitFileChange[] = [
  { path: 'docs/Design notes/Carer home.md', oldPath: 'docs/carer-home.md', status: 'R', staged: true, unstaged: false, additions: 4, deletions: 2 },
  ...Array.from({ length: 3000 }, (_, i): GitFileChange => ({
    path: `vendor/cache/pkg-${String(i).padStart(4, '0')}/index.js`, status: '?', staged: false, unstaged: true, additions: 12 + (i % 40), deletions: 0,
  })),
];

export function createGitMock(ctx: MockContext, knobs: GitMockKnobs = readKnobs()): MuxApi['git'] {
  const { data } = ctx;
  const statusOf = (cwd: string): GitStatus => {
    const s = ctx.gitStatus(cwd);
    const main = data.conversations.find((c) => c.id === MOCK_MAIN_CONVERSATION_ID);
    if (knobs.changes !== 'many' || !s.isRepo || cwd !== main?.cwd) return s;
    const files = [...s.files, ...MANY_EXTRA];
    return { ...s, files, additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0) };
  };
  return {
    status: (cwd) => ctx.reply(statusOf(cwd)),
    diff: (cwd, path, opts) => {
      const f = statusOf(cwd).files.find((x) => x.path === path);
      // Mock files are unstaged, so the index has nothing to show.
      const patch = f && opts?.staged !== true ? mockPatch(f) : '';
      return ctx.reply({ path, patch, truncated: false, binary: !!f?.binary });
    },
    commit: (cwd, message, paths, opts) => {
      const files = data.changesByCwd.get(cwd) ?? [];
      // Like main: `staged` commits exactly the staged files; otherwise the listed paths (or everything).
      const committed = opts?.staged ? files.filter((f) => f.staged) : paths ? files.filter((f) => paths.includes(f.path)) : files;
      if (!message.trim()) return ctx.reply({ ok: false, error: 'Aborting commit due to empty commit message.' });
      if (opts?.staged && committed.length === 0) return ctx.reply({ ok: false, error: 'Nothing is staged' });
      if (committed.length === 0) return ctx.reply({ ok: false, error: 'nothing to commit, working tree clean' });
      if (/hook-fail/i.test(message)) return ctx.reply({ ok: false, error: HOOK_FAILURE });
      data.changesByCwd.set(cwd, files.filter((f) => !committed.includes(f)));
      const branch = data.branchByCwd.get(cwd) ?? 'main';
      const project = data.projects.find((p) => p.path === cwd);
      ctx.logActivity({ kind: 'committed', text: `Committed ${committed.length} files on ${branch}`, projectId: project?.id });
      ctx.emit({ type: 'git.changed', cwd });
      ctx.emitSummaries();
      return ctx.reply({ ok: true, commit: ctx.uuid().replace(/-/g, '').slice(0, 7), summary: `[${branch}] ${message.split('\n')[0]}` });
    },
    branches: (cwd) => {
      const current = ctx.gitStatus(cwd).branch;
      return ctx.reply({ current, local: [...new Set(['main', ...(current ? [current] : [])])] });
    },
    removeWorktree: (conversationId, opts) => {
      const c = ctx.findConversation(conversationId);
      if (!c.worktree?.createdByApp) return ctx.fail('Only worktrees created by MuxCode can be removed');
      // Like main: changed or ignored files (which removal deletes) need force, after the confirmation listed them.
      const changed = (data.changesByCwd.get(c.cwd) ?? []).map((f) => f.path);
      if ((changed.length > 0 || MOCK_IGNORED_WORKTREE_FILES.length > 0) && !opts?.force) {
        return ctx.fail('Removing this worktree deletes changed or ignored files. Review the list and confirm to remove it.');
      }
      if (opts?.force) {
        // Like main: force only deletes what the user reviewed (opts.expected, the preview the confirmation listed).
        const expected = opts.expected;
        if (!expected || !Array.isArray(expected.changedFiles) || !Array.isArray(expected.ignoredFiles)) {
          return ctx.fail('Removing this worktree with its files needs the lists you reviewed. Review the worktree again.');
        }
        const unseen = [
          ...changed.filter((p) => !expected.changedFiles.includes(p)),
          ...(expected.ignoredTruncated ? [] : MOCK_IGNORED_WORKTREE_FILES.filter((p) => !expected.ignoredFiles.includes(p))),
        ];
        if (unseen.length) return ctx.fail(`The worktree changed since you reviewed it (${unseen.slice(0, 3).join(', ')}). Review the list again before removing it.`);
      }
      c.worktree = undefined;
      c.cwd = ctx.findProject(c.projectId).path;
      ctx.touch(c);
      ctx.emitSummaries();
      return ctx.reply(undefined);
    },
    previewRemoveWorktree: (conversationId) => {
      const preview = mockWorktreePreview(ctx, ctx.findConversation(conversationId));
      if (!preview) return ctx.fail('Only worktrees created by MuxCode can be removed');
      return ctx.reply(preview);
    },
    watch: () => ctx.reply(undefined),
    unwatch: () => ctx.reply(undefined),
  };
}
