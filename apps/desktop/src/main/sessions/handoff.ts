// Continue-with-another-account handoff package (docs/ARCHITECTURE.md §5.16, DESIGN §6.3).
// buildHandoffPackage is local and deterministic (no model call). regenerateWithClaude is the only model call: one short,
// non-persisted turn on the TARGET account (the UI says it uses that account's allowance).
//
// Section text format (built here, editable in the UI, rendered by renderHandoffSummary). Some generated lines carry a stable
// prefix so a context item that is switched off drops exactly what it contributed:
//   project    "<cwd name> — Branch <b>, N files modified."   (+ "Changed: a, b" from working_tree, + "Files: a, b" from files)
//   objective  "<objective>" (+ "Initial request: …", "Latest request: …", + "Progress: …" from conversation)
//   decisions  "- <sentence>" lines, or "No decisions recorded."
//   next       "- [~] <in-progress task>" / "- [ ] <pending task>" lines from tasks, else the last assistant proposal/question

import path from 'node:path';
import { authFailureNoteText } from '@shared/accounts';
import type { ChatItem } from '@shared/chat';
import type {
  BinaryInfo, ContextItemKey, Conversation, GitStatus, HandoffContextItem, HandoffMode, HandoffPackage, HandoffSections, TaskItem,
} from '@shared/models';
import { classifyResultFrame } from '@shared/usage/classify';
import { ClaudeProcess } from '../claude/ClaudeProcess';
import { oneShotArgs } from '../claude/args';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { startupFailureMessage, startupFailureOf } from '../claude/startupFailure';
import { buildChildEnv } from '../env/childEnv';

/** At or above this many context tokens `summary` is recommended, below it `full_history` (DESIGN §6.3). */
export const SUMMARY_MODE_MIN_TOKENS = 100_000;

/** First line of a summary-mode segment's first user message. */
export const HANDOFF_PREAMBLE = 'Continuing a session from another account. Handoff summary:';
/** Default title of a conversation that was never named (ConversationStore.DEFAULT_CONVERSATION_TITLE). */
const UNNAMED_TITLE = 'New session';
const DEFAULT_OBJECTIVE = 'Continue the work in this repository.';
const DEFAULT_NEXT = 'Review the current changes and decide the next step.';
const NO_DECISIONS = 'No decisions recorded.';
const MAX_LISTED_FILES = 15;
const MAX_DECISIONS = 6;
const DEFAULT_EXCERPT_CHARS = 24_000;
const DEFAULT_REGENERATE_MODEL = 'sonnet';
const DEFAULT_REGENERATE_TIMEOUT_MS = 90_000;

const ITEM_LABELS: Record<ContextItemKey, string> = {
  objective: 'Current objective',
  conversation: 'Conversation summary',
  files: 'Files referenced',
  working_tree: 'Working tree state',
  decisions: 'Recent decisions',
  tasks: 'Pending tasks',
};
const ITEM_ORDER: ContextItemKey[] = ['objective', 'conversation', 'files', 'working_tree', 'decisions', 'tasks'];

/** Generated line prefixes and the context item that owns them (see the header). */
const FILES_PREFIX = 'Files: ';
const CHANGED_PREFIX = 'Changed: ';
const PROGRESS_PREFIX = 'Progress: ';
const TASK_LINE_RE = /^- \[[ ~x]\] /;
const DECISION_RE = /\b(decided|switched|chose|instead|will use)\b/i;
const PROPOSAL_RE = /\b(next|should|could|would you like|let me know|shall|i can|i'll|i will)\b/i;

/** full_history when contextTokens is undefined or < SUMMARY_MODE_MIN_TOKENS, else summary. */
export function recommendMode(contextTokens: number | undefined): HandoffMode {
  return typeof contextTokens === 'number' && Number.isFinite(contextTokens) && contextTokens >= SUMMARY_MODE_MIN_TOKENS
    ? 'summary'
    : 'full_history';
}

// ---------------------------------------------------------------------------------------------------------------
// text helpers

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Cuts to `max` code points; a cut ends with an ellipsis. */
function clip(text: string, max: number): string {
  const cps = Array.from(text);
  if (cps.length <= max) return text;
  return `${cps.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Sentences of a markdown-ish text: code blocks removed, list/heading markers stripped, split on sentence ends and newlines. */
function sentences(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```/g, ' ');
  const out: string[] = [];
  for (const rawLine of withoutCode.split('\n')) {
    const line = rawLine.replace(/^\s*(?:[-*+]|\d+[.)]|#+)\s+/, '').trim();
    if (!line) continue;
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(])/)) {
      const t = oneLine(s);
      if (t.length >= 3) out.push(t);
    }
  }
  return out;
}

function wordsIn(sections: HandoffSections): number {
  return [sections.project, sections.objective, sections.decisions, sections.next]
    .reduce((n, s) => n + (s.match(/\S+/g)?.length ?? 0), 0);
}

type UserItem = Extract<ChatItem, { kind: 'user' }>;
type TextItem = Extract<ChatItem, { kind: 'assistant_text' }>;

function humanPrompts(items: ChatItem[]): string[] {
  return items
    .filter((i): i is UserItem => i.kind === 'user' && !i.synthetic && !i.handoffSummary)
    .map((i) => i.text.trim())
    .filter(Boolean);
}

function assistantTexts(items: ChatItem[]): string[] {
  return items
    .filter((i): i is TextItem => i.kind === 'assistant_text' && !i.parentToolUseId)
    .map((i) => i.text.trim())
    .filter(Boolean);
}

/** file_path / path / notebook_path inputs of tool calls, most recently used first, cwd-relative when inside cwd. */
function referencedFiles(items: ChatItem[], cwd: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind !== 'tool_use' || !it.input || typeof it.input !== 'object') continue;
    const input = it.input as Record<string, unknown>;
    for (const key of ['file_path', 'notebook_path', 'path']) {
      const v = input[key];
      if (typeof v !== 'string' || !v.trim()) continue;
      const rel = path.isAbsolute(v) && (v === cwd || v.startsWith(`${cwd.replace(/\/+$/, '')}/`)) ? path.relative(cwd, v) || '.' : v;
      if (!seen.has(rel)) {
        seen.add(rel);
        out.push(rel);
      }
      break;
    }
  }
  return out;
}

function listLine(prefix: string, names: string[]): string {
  const shown = names.slice(0, MAX_LISTED_FILES).join(', ');
  const more = names.length > MAX_LISTED_FILES ? ` (+${names.length - MAX_LISTED_FILES} more)` : '';
  return `${prefix}${shown}${more}`;
}

// ---------------------------------------------------------------------------------------------------------------
// package

/**
 * Deterministic package from what is already local. Items, in ContextItemKey order, all `included: true`:
 * - objective: title + first/last human prompts -> detail = the objective sentence ("Fix carer home header overlap")
 * - conversation: last assistant texts, condensed -> "14 messages → 280 words"
 * - files: tool_use inputs with file_path/path/notebook_path, deduped -> "6 files"
 * - working_tree: git -> "6 changed · feature/carer-home" ("clean · main"; "not a git repository")
 * - decisions: assistant sentences containing decided/switched/chose/instead/will use -> "4 entries"
 * - tasks: open TaskItems -> "2 open"
 * sections: project ("<cwd basename> — Branch <b>, N files modified."), objective, decisions, next (open tasks, else the last
 * assistant question/proposal). wordCount counts words over all sections. generatedBy 'local', generatedAt = now.
 */
export function buildHandoffPackage(conversation: Conversation, items: ChatItem[], git: GitStatus | undefined, tasks: TaskItem[], now: number): HandoffPackage {
  const cwd = conversation.cwd;
  const name = path.basename(cwd) || cwd;
  const prompts = humanPrompts(items);
  const replies = assistantTexts(items);
  const messageCount = prompts.length + replies.length;

  // project + working tree
  const projectLines: string[] = [];
  let workingTreeDetail: string;
  if (!git || !git.isRepo) {
    projectLines.push(`${name} — not a git repository.`);
    workingTreeDetail = 'not a git repository';
  } else {
    const branch = git.branch ?? (git.head ? `detached at ${git.head}` : 'detached HEAD');
    const n = git.files.length;
    projectLines.push(n === 0 ? `${name} — Branch ${branch}, working tree clean.` : `${name} — Branch ${branch}, ${plural(n, 'file', 'files')} modified.`);
    if (n > 0) projectLines.push(listLine(CHANGED_PREFIX, git.files.map((f) => f.path)));
    workingTreeDetail = n === 0 ? `clean · ${branch}` : `${n} changed · ${branch}`;
  }
  const files = referencedFiles(items, cwd);
  if (files.length > 0) projectLines.push(listLine(FILES_PREFIX, files));

  // objective + condensed conversation
  const title = oneLine(conversation.title ?? '');
  const first = prompts[0] ? oneLine(prompts[0]) : '';
  const last = prompts.length > 1 ? oneLine(prompts[prompts.length - 1]!) : '';
  const objectiveLine = title && title !== UNNAMED_TITLE ? title : first ? clip(sentences(prompts[0]!)[0] ?? first, 200) : DEFAULT_OBJECTIVE;
  const objectiveLines = [objectiveLine];
  if (first && first !== objectiveLine) objectiveLines.push(`Initial request: ${clip(first, 300)}`);
  if (last && last !== first) objectiveLines.push(`Latest request: ${clip(last, 300)}`);
  const progress = replies.slice(-3).map((t) => sentences(t).slice(0, 2).join(' ')).filter(Boolean).join(' ');
  if (progress) objectiveLines.push(`${PROGRESS_PREFIX}${clip(progress, 600)}`);

  // decisions: most recent last, deduped
  const decisionSet = new Set<string>();
  const decisions: string[] = [];
  for (const text of replies) {
    for (const s of sentences(text)) {
      if (!DECISION_RE.test(s)) continue;
      const key = s.toLowerCase();
      if (decisionSet.has(key)) continue;
      decisionSet.add(key);
      decisions.push(clip(s, 200));
    }
  }
  const recentDecisions = decisions.slice(-MAX_DECISIONS);

  // next: open tasks, else the last proposal/question
  const open = tasks.filter((t) => t.status !== 'completed');
  let next: string;
  if (open.length > 0) {
    next = open.map((t) => `- [${t.status === 'in_progress' ? '~' : ' '}] ${oneLine(t.content)}`).join('\n');
  } else {
    const lastReply = replies.length ? sentences(replies[replies.length - 1]!) : [];
    const question = [...lastReply].reverse().find((s) => s.endsWith('?'));
    const proposal = question ?? [...lastReply].reverse().find((s) => PROPOSAL_RE.test(s));
    next = proposal ? clip(proposal, 300) : DEFAULT_NEXT;
  }

  const sections: HandoffSections = {
    project: projectLines.join('\n'),
    objective: objectiveLines.join('\n'),
    decisions: recentDecisions.length ? recentDecisions.map((d) => `- ${d}`).join('\n') : NO_DECISIONS,
    next,
  };
  const wordCount = wordsIn(sections);
  const details: Record<ContextItemKey, string> = {
    objective: clip(objectiveLine, 120),
    conversation: `${plural(messageCount, 'message', 'messages')} → ${plural(wordCount, 'word', 'words')}`,
    files: plural(files.length, 'file', 'files'),
    working_tree: workingTreeDetail,
    decisions: plural(recentDecisions.length, 'entry', 'entries'),
    tasks: `${open.length} open`,
  };
  const contextItems: HandoffContextItem[] = ITEM_ORDER.map((key) => ({ key, label: ITEM_LABELS[key], detail: details[key], included: true }));
  return { items: contextItems, sections, wordCount, messageCount, generatedBy: 'local', generatedAt: now };
}

// ---------------------------------------------------------------------------------------------------------------
// render

function included(pkg: HandoffPackage, key: ContextItemKey): boolean {
  // An item missing from an edited package counts as included; malformed entries (renderer input) are ignored.
  return !Array.isArray(pkg.items) || pkg.items.find((i) => !!i && typeof i === 'object' && i.key === key)?.included !== false;
}

function dropLines(text: string, drop: (line: string) => boolean): string {
  return text.split('\n').filter((l) => !drop(l)).join('\n').trim();
}

/**
 * First user frame of a `summary` segment: a short preamble ("Continuing a session from another account. Handoff summary:"),
 * then only the included items as PROJECT / OBJECTIVE / DECISIONS / NEXT blocks (+ files and open tasks when included),
 * then `message` when given.
 * - PROJECT is always shown; without `working_tree` its first line keeps only the project name and `Changed:` lines are dropped;
 *   without `files` the `Files:` line is dropped.
 * - OBJECTIVE needs `objective` (its `Progress:` line needs `conversation`); DECISIONS needs `decisions`.
 * - NEXT drops task lines (`- [ ] …`) without `tasks` and is omitted when nothing is left.
 */
export function renderHandoffSummary(pkg: HandoffPackage, message?: string): string {
  const s = pkg.sections;
  const blocks: [string, string][] = [];
  let project = dropLines(s.project ?? '', (l) => (!included(pkg, 'files') && l.startsWith(FILES_PREFIX))
    || (!included(pkg, 'working_tree') && l.startsWith(CHANGED_PREFIX)));
  if (!included(pkg, 'working_tree')) {
    const [head, ...rest] = project.split('\n');
    const cut = head!.indexOf(' — ');
    project = [cut > 0 ? head!.slice(0, cut) : head!, ...rest].join('\n').trim();
  }
  blocks.push(['PROJECT', project]);
  if (included(pkg, 'objective')) {
    blocks.push(['OBJECTIVE', dropLines(s.objective ?? '', (l) => !included(pkg, 'conversation') && l.startsWith(PROGRESS_PREFIX))]);
  }
  if (included(pkg, 'decisions')) blocks.push(['DECISIONS', (s.decisions ?? '').trim()]);
  blocks.push(['NEXT', dropLines(s.next ?? '', (l) => !included(pkg, 'tasks') && TASK_LINE_RE.test(l))]);
  const body = blocks.filter(([, text]) => text).map(([head, text]) => `${head}\n${text}`).join('\n\n');
  const extra = typeof message === 'string' ? message.trim() : '';
  return `${HANDOFF_PREAMBLE}\n\n${body}${extra ? `\n\n${extra}` : ''}`;
}

/** Plain-text excerpt for the regenerate prompt: newest-first human/assistant text (no tool output), clipped to maxChars (default 24_000). */
export function transcriptExcerpt(items: ChatItem[], maxChars: number = DEFAULT_EXCERPT_CHARS): string {
  const budget = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_EXCERPT_CHARS;
  const entries: string[] = [];
  for (const it of items) {
    if (it.kind === 'user' && !it.synthetic && it.text.trim()) {
      entries.push(`${it.handoffSummary ? 'User (handoff summary)' : 'User'}: ${clip(it.text.trim(), 4000)}`);
    } else if (it.kind === 'assistant_text' && !it.parentToolUseId && it.text.trim()) {
      entries.push(`Assistant: ${clip(it.text.trim(), 4000)}`);
    }
  }
  // Newest messages win the budget; the excerpt reads oldest first.
  const picked: string[] = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    const cost = e.length + (picked.length ? 2 : 0);
    if (used + cost > budget) {
      if (picked.length === 0) picked.push(e.slice(0, budget));
      break;
    }
    picked.push(e);
    used += cost;
  }
  return picked.reverse().join('\n\n');
}

// ---------------------------------------------------------------------------------------------------------------
// parse

function sectionValue(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.map((x) => `- ${String(x).trim()}`).join('\n');
  return undefined;
}

function asSections(v: unknown): HandoffSections | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const project = sectionValue(o.project);
  const objective = sectionValue(o.objective);
  const decisions = sectionValue(o.decisions);
  const next = sectionValue(o.next);
  if (project === undefined || objective === undefined || decisions === undefined || next === undefined) return null;
  return { project, objective, decisions, next };
}

/** End index (exclusive) of the balanced JSON object starting at `start`, or -1. Strings and escapes are respected. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Parses the model reply: the first JSON object with string project/objective/decisions/next. null when absent or malformed.
 * Lenient: code fences and prose around the object are ignored, and an array of strings becomes "- " lines.
 */
export function parseSectionsJson(text: string): HandoffSections | null {
  if (typeof text !== 'string' || !text.includes('{')) return null;
  let attempts = 0;
  for (let start = text.indexOf('{'); start !== -1 && attempts < 64; start = text.indexOf('{', start + 1), attempts++) {
    const end = objectEnd(text, start);
    if (end === -1) continue;
    try {
      const sections = asSections(JSON.parse(text.slice(start, end)));
      if (sections) return sections;
    } catch {
      /* not JSON: try the next brace */
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// regenerate

export interface RegenerateOptions {
  binary: string;
  binarySource?: BinaryInfo['source'];                  // where `binary` came from (the kill switch's advice; default: the built-in one)
  binaryBundled?: boolean;                               // BinaryInfo.bundled: that advice offers the built-in one only when this build has it
  account: { configDir: string | null };                 // the TARGET account
  baseEnv: Record<string, string | undefined>;
  cwd: string;
  package: HandoffPackage;
  excerpt: string;
  model?: string;                                        // default 'sonnet'
  timeoutMs?: number;                                    // default 90_000
  spawn?: typeof ClaudeProcess.spawn;                    // injectable for tests
  now?: () => number;
}

/** The single user message of the regenerate turn. */
export function regeneratePrompt(pkg: HandoffPackage, excerpt: string): string {
  return [
    'You are writing a handoff summary so that a fresh Claude Code session can continue this work.',
    'Reply with ONLY a JSON object with exactly four string fields: "project", "objective", "decisions", "next". No code fences, no prose.',
    '- project: repository, branch and working tree state (one or two sentences).',
    '- objective: what the user wants to achieve and the progress so far.',
    '- decisions: the important decisions made, as "- " lines.',
    '- next: the concrete next steps, as "- " lines.',
    'Keep the whole summary under 300 words. Do not use tools.',
    '',
    'Current local summary (JSON):',
    JSON.stringify(pkg.sections),
    '',
    'Conversation excerpt (oldest first):',
    excerpt || '(empty)',
  ].join('\n');
}

/**
 * Spawns `oneShotArgs({model})` with buildChildEnv(base, account) in cwd, sends `initialize` (no systemPrompt), then one user frame
 * asking for the four sections as JSON; waits for `result`, closes input. Returns the package with the new sections, recomputed
 * wordCount, generatedBy 'claude' and generatedAt; item `included` flags are kept. Rejects on error result, limit, timeout or bad JSON.
 */
export async function regenerateWithClaude(o: RegenerateOptions): Promise<HandoffPackage> {
  const now = o.now ?? Date.now;
  const spawn = o.spawn ?? ((opts) => ClaudeProcess.spawn(opts));
  const timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : DEFAULT_REGENERATE_TIMEOUT_MS;
  const env = buildChildEnv(o.baseEnv, o.account);       // throws for an invalid config dir (before anything is spawned)
  const args = oneShotArgs({ model: o.model ?? DEFAULT_REGENERATE_MODEL });

  return new Promise<HandoffPackage>((resolve, reject) => {
    let settled = false;
    let text = '';
    let authFailed = false;                                // an `authentication_failed` reply: the target's sign-in failed
    let proc: ClaudeProcess | undefined;
    let timer: NodeJS.Timeout | undefined;

    const settle = (err: Error | null, sections?: HandoffSections) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (proc && !proc.exited) {
        proc.closeInput();
        void proc.waitForExit(3_000);
      }
      if (err) {
        reject(err);
        return;
      }
      const wordCount = wordsIn(sections!);
      const items = o.package.items.map((item) => (item.key === 'conversation'
        ? { ...item, detail: `${plural(o.package.messageCount, 'message', 'messages')} → ${plural(wordCount, 'word', 'words')}` }
        : { ...item }));
      resolve({ ...o.package, items, sections: sections!, wordCount, generatedBy: 'claude', generatedAt: now() });
    };

    const onFrame = (frame: any) => {
      if (!frame || typeof frame !== 'object') return;
      if (frame.type === 'assistant' && !frame.parent_tool_use_id && Array.isArray(frame.message?.content)) {
        if (typeof frame.error === 'string') {            // the error text arrives again in `result`
          if (frame.error === 'authentication_failed') authFailed = true;
          return;
        }
        for (const b of frame.message.content) if (b?.type === 'text' && typeof b.text === 'string') text += `${b.text}\n`;
      } else if (frame.type === 'result') {
        const failure = startupFailureOf(frame);   // TF 5.15: the CLI could not start, and said why before exiting
        if (failure) {
          settle(new Error(startupFailureMessage(failure, env, { source: o.binarySource ?? 'bundled', path: o.binary, bundled: o.binaryBundled })));
          return;
        }
        if (frame.is_error === true) {
          const limit = classifyResultFrame('target', frame, now()).block;
          const detail = typeof frame.result === 'string' && frame.result.trim()
            ? frame.result.trim()
            : Array.isArray(frame.errors) && typeof frame.errors[0] === 'string' ? frame.errors[0] : 'the summary request failed';
          // A lost sign-in's text, without 2.1.318's setup-token advice, which cannot reach a MuxCode child (TF 1.6, authFailureNoteText).
          const said = authFailed ? authFailureNoteText(detail) : detail;
          // CLI text reaches a UI notice: redacted like every stderr-derived string (§0 rule 1).
          settle(new Error(redactForUi(limit ? `The target account is limited: ${limit.message ?? detail}` : said, env)));
          return;
        }
        const reply = typeof frame.result === 'string' && frame.result.trim() ? frame.result : text;
        const sections = parseSectionsJson(reply) ?? parseSectionsJson(text);
        if (!sections) settle(new Error('Claude did not reply with a usable summary'));
        else settle(null, sections);
      }
    };

    try {
      proc = spawn({
        binary: o.binary, cwd: o.cwd, env, args, onFrame,
        onExit: (code, signal) => {
          const why = stderrForUi(proc?.stderrTail() ?? '', 1, env);   // no stdout echoes, secrets redacted (§0 rule 1)
          settle(new Error(`Claude Code exited before replying (${signal ?? `code ${code}`})${why ? `: ${why}` : ''}`));
        },
      });
    } catch (e) {
      settle(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    if (proc.spawnError) {
      settle(new Error(`The claude binary could not be started: ${proc.spawnError.message}`));
      return;
    }
    timer = setTimeout(() => {
      proc?.kill('SIGTERM');
      settle(new Error(`The summary request timed out after ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    // initialize and the user frame may be pipelined (TF 5.4); initialize never carries systemPrompt (§0 rule 5).
    proc.request('initialize').catch((e: unknown) => settle(e instanceof Error ? e : new Error(String(e))));
    proc.sendUser(regeneratePrompt(o.package, o.excerpt));
  });
}
