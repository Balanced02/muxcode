// Projects + conversations + segments persistence (docs/ARCHITECTURE.md §5.8).
// Owns <userData>/projects.json and <userData>/conversations.json (via JsonStore: atomic, debounced). App data only: never touches transcripts.
// Serves MuxApi `projects.list/add/update/remove`, the app-side half of `projects.sessions`, `conversations.importDiscovered`,
// `conversations.rename`, `conversations.archive`; SessionManager uses createConversation (conversations.create, §5.8) and the segment API;
// services.ts tags the sessions routine runs started before `Conversation.routineId` existed (tagRoutineRuns, §5.17).
// Every getter returns a copy, so callers cannot change stored state without going through the mutators.
// Grok (§2e): a Grok segment carries `provider: 'grok'` and `grokCwd`; only 'grok' is ever stored, so a Claude record is byte-identical
// to an older build's. The store holds `(provider === 'grok') === isGrokTranscriptPath(transcriptPath)` for every segment it keeps.

import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AccountId, Conversation, EffortLevel, PermissionMode, Project, Segment, SegmentEndReason, WorktreeInfo } from '@shared/models';
import { isEffortLevel } from '@shared/effort';
import { isCodexTranscriptPath } from '@shared/codex/paths';
import { isCopilotTranscriptPath } from '@shared/copilot/paths';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import type { ProjectPatch } from '@shared/ipc';
import { JsonStore } from '../store/jsonStore';
import { runsOnDriver } from '@shared/providers';

export type { ProjectPatch };

export interface ProjectsFile { version: 1; projects: Project[] }
export interface ConversationsFile { version: 1; conversations: Conversation[] }

export type ConversationPatch = Partial<Pick<Conversation, 'title' | 'model' | 'permissionMode' | 'archived' | 'archivedAt' | 'initialAccountId' | 'worktree' | 'effort' | 'ultracode' | 'chrome' | 'browserProfileId' | 'computer' | 'agentSettings'>>;

export interface NewConversationInput {
  projectId: string;
  cwd?: string;                      // default: worktree?.path ?? project path
  title?: string;                    // default: "New session"
  model?: string;
  permissionMode: PermissionMode;
  origin: Conversation['origin'];
  initialAccountId?: AccountId;
  worktree?: WorktreeInfo;
  effort?: EffortLevel | null;       // null/undefined: not stored (the model's default)
  ultracode?: boolean;               // true: session ultracode (workflow orchestration at the session's effort level); false/undefined: not stored (off)
  chrome?: boolean;                  // true: Claude in Chrome (--chrome on every spawn, TF 5.13); false/undefined: not stored (off)
  browserProfileId?: string;         // the agent browser profile (§5.19); undefined: none
  computer?: boolean;                // true: computer control for the session (§5.21); false/undefined: not stored (off)
  routineId?: string;                // the routine whose run creates it (§5.17; SessionManager.create's `internal`); stored only when non-empty
  agentSettings?: Conversation['agentSettings'];   // other providers' model/effort (§2e); stored only when something valid is set
}

export type NewSegmentInput = Omit<Segment, 'id' | 'index'>;

export interface ConversationStoreOptions {
  dir: string;                       // paths.userDataDir()
  debounceMs?: number;
  now?: () => number;
  newId?: () => string;
  realpath?: (p: string) => Promise<string>;
}

export const DEFAULT_CONVERSATION_TITLE = 'New session';

const isObject = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => structuredClone(v);

/** One-line title: whitespace collapsed, trimmed. */
function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function isWorktreeInfo(v: unknown): v is WorktreeInfo {
  return isObject(v) && nonEmptyString(v.path) && path.isAbsolute(v.path) && typeof v.branch === 'string'
    && typeof v.baseBranch === 'string' && typeof v.createdByApp === 'boolean';
}

/**
 * The valid part of a ProjectPatch. Patches arrive from the renderer (projects.update), so only the four ProjectPatch keys pass:
 * `path`/`id` must never change, because the IPC cwd guard trusts `Project.path` (§4). A key set to undefined or null clears an
 * optional field; a value of the wrong type is ignored; `name` cannot be cleared or blank.
 */
function sanitizeProjectPatch(patch: unknown): Record<string, unknown> {
  const src = isObject(patch) ? patch : {};
  const out: Record<string, unknown> = {};
  if ('name' in src && typeof src.name === 'string' && cleanTitle(src.name)) out.name = cleanTitle(src.name);
  if ('defaultAccountId' in src) {
    if (src.defaultAccountId == null) out.defaultAccountId = undefined;
    else if (nonEmptyString(src.defaultAccountId)) out.defaultAccountId = src.defaultAccountId;
  }
  if ('allowedAccountIds' in src) {
    if (src.allowedAccountIds == null) out.allowedAccountIds = undefined;
    else if (Array.isArray(src.allowedAccountIds)) out.allowedAccountIds = src.allowedAccountIds.filter(nonEmptyString);
  }
  if ('lastOpenedAt' in src) {
    if (src.lastOpenedAt == null) out.lastOpenedAt = undefined;
    else if (typeof src.lastOpenedAt === 'number' && Number.isFinite(src.lastOpenedAt)) out.lastOpenedAt = src.lastOpenedAt;
  }
  return out;
}

/** An agent browser profile id (BrowserProfiles ids: uuids). */
const isProfileId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v);

type AgentSettings = NonNullable<Conversation['agentSettings']>;

/**
 * The valid part of `Conversation.agentSettings` (§2e), or undefined when nothing valid is left: `grok.model` a non-empty string,
 * `grok.effort` a level or null (the model's default). `onlyKnown` (a patch) keeps nothing else; a load keeps a key a newer build added
 * as it found it, the way it keeps any other field it does not know.
 */
/** `grok`, `copilot` or `codex` inside agentSettings: a non-empty model and an effort that is a level or null. */
function cleanProviderChoice(v: unknown): { model?: string; effort?: EffortLevel | null } | undefined {
  if (!isObject(v)) return undefined;
  const out: { model?: string; effort?: EffortLevel | null } = {};
  if (nonEmptyString(v.model)) out.model = v.model;
  if (v.effort === null || isEffortLevel(v.effort)) out.effort = v.effort;
  return Object.keys(out).length > 0 ? out : undefined;
}

function cleanAgentSettings(v: unknown, o: { onlyKnown?: boolean } = {}): AgentSettings | undefined {
  if (!isObject(v)) return undefined;
  const out: Record<string, unknown> = {};
  // A load keeps a key a newer build added. A patch keeps only the known providers.
  if (!o.onlyKnown) for (const [k, x] of Object.entries(v)) if (!runsOnDriver(k) && isObject(x)) out[k] = x;
  const grok = cleanProviderChoice(v.grok);
  const copilot = cleanProviderChoice(v.copilot);
  if (grok) out.grok = grok;
  if (copilot) out.copilot = copilot;
  const codex = cleanProviderChoice(v.codex);
  if (codex) out.codex = codex;
  return Object.keys(out).length > 0 ? (out as AgentSettings) : undefined;
}

const isAbsoluteString = (v: unknown): v is string => typeof v === 'string' && path.isAbsolute(v) && !v.includes('\0');

/**
 * Why a segment cannot be stored, or undefined: a provider other than 'grok' (absent is Claude), a provider its transcript path
 * disagrees with (src/shared/grok/paths.ts), a `grokCwd` that is not an absolute path on a Grok segment, or one on a Claude segment.
 * `requireGrokCwd` (a new segment): a Grok segment must name the cwd its session was opened with, which resume repeats byte for byte.
 */
function segmentProviderError(s: Partial<Segment>, o: { requireGrokCwd: boolean; requireCopilotCwd?: boolean; requireCodexCwd?: boolean }): string | undefined {
  if (s.provider !== undefined && !runsOnDriver(s.provider)) return `Unknown segment provider ${JSON.stringify(s.provider)}`;
  const grok = s.provider === 'grok';
  const copilot = s.provider === 'copilot';
  const grokPath = isGrokTranscriptPath(s.transcriptPath);
  const copilotPath = isCopilotTranscriptPath(s.transcriptPath);
  const codex = s.provider === 'codex';
  const codexPath = isCodexTranscriptPath(s.transcriptPath);
  if (grok !== grokPath) {
    if (grok) return `A Grok segment's transcript must be its session's updates.jsonl, not ${JSON.stringify(s.transcriptPath)}`;
    if (copilot || codex) return `A ${copilot ? 'Copilot' : 'Codex'} segment's transcript can't be a Grok session's updates.jsonl (${JSON.stringify(s.transcriptPath)})`;
    return `A Claude segment's transcript can't be a Grok session's updates.jsonl (${JSON.stringify(s.transcriptPath)})`;
  }
  if (copilot !== copilotPath) {
    if (copilot) return `A Copilot segment's transcript must be its session's updates.jsonl, not ${JSON.stringify(s.transcriptPath)}`;
    if (grok || codex) return `A ${grok ? 'Grok' : 'Codex'} segment's transcript can't be a Copilot session's updates.jsonl (${JSON.stringify(s.transcriptPath)})`;
    return `A Claude segment's transcript can't be a Copilot session's updates.jsonl (${JSON.stringify(s.transcriptPath)})`;
  }
  if (codex !== codexPath) {
    if (codex) return `A Codex segment's transcript must be its session's updates.jsonl, not ${JSON.stringify(s.transcriptPath)}`;
    return `A ${grok ? 'Grok' : copilot ? 'Copilot' : 'Claude'} segment's transcript can't be a Codex session's updates.jsonl (${JSON.stringify(s.transcriptPath)})`;
  }
  if (!grok && s.grokCwd !== undefined) return 'Only a Grok segment has a grokCwd';
  if (grok && s.grokCwd !== undefined && !isAbsoluteString(s.grokCwd)) return `A Grok segment's grokCwd must be an absolute path, not ${JSON.stringify(s.grokCwd)}`;
  if (grok && o.requireGrokCwd && s.grokCwd === undefined) return 'A Grok segment needs the absolute cwd its session was opened with (grokCwd)';
  if (!copilot && s.copilotCwd !== undefined) return 'Only a Copilot segment has a copilotCwd';
  if (copilot && s.copilotCwd !== undefined && !isAbsoluteString(s.copilotCwd)) return `A Copilot segment's copilotCwd must be an absolute path, not ${JSON.stringify(s.copilotCwd)}`;
  if (copilot && o.requireCopilotCwd && s.copilotCwd === undefined) return 'A Copilot segment needs the absolute cwd its session was opened with (copilotCwd)';
  if (!codex && s.codexCwd !== undefined) return 'Only a Codex segment has a codexCwd';
  if (codex && s.codexCwd !== undefined && !isAbsoluteString(s.codexCwd)) return `A Codex segment's codexCwd must be an absolute path, not ${JSON.stringify(s.codexCwd)}`;
  if (codex && o.requireCodexCwd && s.codexCwd === undefined) return 'A Codex segment needs the absolute cwd its session was opened with (codexCwd)';
  return undefined;
}

/** The valid part of a ConversationPatch (same rules; `title` and `permissionMode` cannot be cleared; `cwd`/`segments`/ids never pass). */
function sanitizeConversationPatch(patch: unknown): Record<string, unknown> {
  const src = isObject(patch) ? patch : {};
  const out: Record<string, unknown> = {};
  if ('title' in src && typeof src.title === 'string' && cleanTitle(src.title)) out.title = cleanTitle(src.title);
  if ('permissionMode' in src && nonEmptyString(src.permissionMode)) out.permissionMode = src.permissionMode;
  for (const key of ['model', 'initialAccountId'] as const) {
    if (!(key in src)) continue;
    if (src[key] == null || src[key] === '') out[key] = undefined;
    else if (typeof src[key] === 'string') out[key] = src[key];
  }
  if ('archived' in src) {
    if (src.archived == null) out.archived = undefined;
    else if (typeof src.archived === 'boolean') out.archived = src.archived;
  }
  // Only a usable instant is stored; anything else clears it, like every other optional field. It never travels without `archived: true`
  // (migrateConversationsFile drops a stray one), so "not archived" has one shape on disk.
  if ('archivedAt' in src) {
    out.archivedAt = typeof src.archivedAt === 'number' && Number.isFinite(src.archivedAt) && src.archivedAt > 0 ? src.archivedAt : undefined;
  }
  if ('effort' in src) {
    // null (or undefined) clears it: the model's default effort. An unknown level is ignored.
    if (src.effort == null) out.effort = undefined;
    else if (isEffortLevel(src.effort)) out.effort = src.effort;
  }
  if ('ultracode' in src) {
    // Only `true` is stored (session ultracode on); anything else (false/null/undefined) clears it (off = the default).
    out.ultracode = src.ultracode === true ? true : undefined;
  }
  if ('chrome' in src) out.chrome = src.chrome === true ? true : undefined;   // like ultracode: only `true` is stored
  if ('browserProfileId' in src) out.browserProfileId = isProfileId(src.browserProfileId) ? src.browserProfileId : undefined;
  if ('computer' in src) out.computer = src.computer === true ? true : undefined;   // like chrome: only `true` is stored
  if ('agentSettings' in src) {
    // null (or undefined, or nothing valid left) clears it; a value that is not an object is ignored.
    if (src.agentSettings == null) out.agentSettings = undefined;
    else if (isObject(src.agentSettings)) out.agentSettings = cleanAgentSettings(src.agentSettings, { onlyKnown: true });
  }
  if ('worktree' in src) {
    if (src.worktree == null) out.worktree = undefined;
    else if (isWorktreeInfo(src.worktree)) {
      const { path: wtPath, branch, baseBranch, createdByApp } = src.worktree;
      out.worktree = { path: wtPath, branch, baseBranch, createdByApp };
    }
  }
  return out;
}

/** Sets or (for `undefined`) deletes each key present in `patch`. */
function applyPatch(target: Record<string, any>, patch: Record<string, any>, required: readonly string[] = []): void {
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value === undefined) {
      if (!required.includes(key)) delete target[key];
    } else {
      target[key] = isObject(value) || Array.isArray(value) ? clone(value) : value;
    }
  }
}

/** Keeps the first entry for each id. */
function uniqueById<T extends { id: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    if (seen.has(x.id)) return false;
    seen.add(x.id);
    return true;
  });
}

export function migrateProjectsFile(raw: unknown): ProjectsFile {
  if (!isObject(raw)) throw new Error('projects.json: not an object');
  const list: unknown[] = Array.isArray(raw.projects) ? raw.projects : [];
  const projects = uniqueById(list.filter((p): p is Project => isObject(p) && typeof p.id === 'string' && typeof p.path === 'string'))
    .map((p) => ({ ...p, name: typeof p.name === 'string' && p.name ? p.name : path.basename(p.path) || p.path,
      addedAt: typeof p.addedAt === 'number' ? p.addedAt : 0 }));
  return { version: 1, projects };
}

export function migrateConversationsFile(raw: unknown): ConversationsFile {
  if (!isObject(raw)) throw new Error('conversations.json: not an object');
  const list: unknown[] = Array.isArray(raw.conversations) ? raw.conversations : [];
  const conversations = uniqueById(list
    .filter((c): c is Conversation => isObject(c) && typeof c.id === 'string' && typeof c.projectId === 'string' && typeof c.cwd === 'string'))
    .map((c) => ({
      ...c,
      title: typeof c.title === 'string' ? c.title : DEFAULT_CONVERSATION_TITLE,
      createdAt: typeof c.createdAt === 'number' ? c.createdAt : 0,
      updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : (typeof c.createdAt === 'number' ? c.createdAt : 0),
      permissionMode: typeof c.permissionMode === 'string' ? c.permissionMode : 'default',
      origin: c.origin === 'imported' ? 'imported' as const : 'app' as const,
      segments: (Array.isArray(c.segments) ? c.segments : [])
        .filter((s): s is Segment => isObject(s) && typeof s.id === 'string' && typeof s.claudeSessionId === 'string' && typeof s.index === 'number')
        .map(migrateSegment)
        .filter((s) => {
          const grokPath = isGrokTranscriptPath(s.transcriptPath);
          const copilotPath = isCopilotTranscriptPath(s.transcriptPath);
          if (grokPath) return s.provider === 'grok';
          if (copilotPath) return s.provider === 'copilot';
          if (isCodexTranscriptPath(s.transcriptPath)) return s.provider === 'codex';
          return !runsOnDriver(s.provider);
        })
        .sort((a, b) => a.index - b.index),
    }));
  // §9.4 titleSource: only 'auto' | 'user' survive a load (absent means 'auto').
  for (const c of conversations) if ('titleSource' in c && c.titleSource !== 'auto' && c.titleSource !== 'user') delete c.titleSource;
  for (const c of conversations) if ('effort' in c && !isEffortLevel(c.effort)) delete c.effort;   // only a known level is stored
  for (const c of conversations) if ('ultracode' in c && c.ultracode !== true) delete c.ultracode;   // only `true` is stored (off = absent)
  for (const c of conversations) if ('chrome' in c && c.chrome !== true) delete c.chrome;   // likewise for Claude in Chrome
  for (const c of conversations) if ('computer' in c && c.computer !== true) delete c.computer;   // and for computer control (§5.21)
  // "Not archived" has exactly one shape on disk (the key absent), so a legacy `archived: false` cannot hide a session from every list.
  for (const c of conversations) if ('archived' in c && c.archived !== true) { delete c.archived; delete c.archivedAt; }
  // A record archived before `archivedAt` existed gets its last write as the archive instant: the Archived list needs an order, and
  // `updatedAt` is the closest true thing on file. A stray or unusable one is dropped rather than shown as 1970.
  for (const c of conversations) {
    if (!c.archived) continue;
    if (typeof c.archivedAt !== 'number' || !Number.isFinite(c.archivedAt) || c.archivedAt <= 0) c.archivedAt = c.updatedAt;
  }
  for (const c of conversations) if ('browserProfileId' in c && !isProfileId(c.browserProfileId)) delete c.browserProfileId;
  for (const c of conversations) if ('routineId' in c && !nonEmptyString(c.routineId)) delete c.routineId;   // a routine id, or absent
  for (const c of conversations) {
    if (!('agentSettings' in c)) continue;
    const settings = cleanAgentSettings(c.agentSettings);   // §2e: only what is valid, and nothing at all rather than an empty object
    if (settings) c.agentSettings = settings;
    else delete c.agentSettings;
  }
  return { version: 1, conversations };
}

/**
 * A stored segment's provider fields (§2e): `provider` survives only as 'grok' (absent is Claude, and an older build never writes it), and
 * `grokCwd` only as an absolute string on a Grok segment. The caller then drops a segment whose provider and transcript path disagree,
 * as it drops one without a session id: the readers that go by the path and the code that goes by the provider must never disagree.
 */
function migrateSegment(s: Segment): Segment {
  if ('provider' in s && !runsOnDriver(s.provider)) delete s.provider;
  if ('grokCwd' in s && !(s.provider === 'grok' && isAbsoluteString(s.grokCwd))) delete s.grokCwd;
  if ('copilotCwd' in s && !(s.provider === 'copilot' && isAbsoluteString(s.copilotCwd))) delete s.copilotCwd;
  if ('codexCwd' in s && !(s.provider === 'codex' && isAbsoluteString(s.codexCwd))) delete s.codexCwd;
  return s;
}

export class ConversationStore extends EventEmitter {
  // emits 'conversation' (Conversation)   -> MuxEvent conversation.updated
  // emits 'projects'     (Project[])        -> MuxEvent projects.changed
  private readonly projectsStore: JsonStore<ProjectsFile>;
  private readonly conversationsStore: JsonStore<ConversationsFile>;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly realpath: (p: string) => Promise<string>;
  private readonly customRealpath: boolean;

  constructor(o: ConversationStoreOptions) {
    super();
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
    this.customRealpath = !!o.realpath;
    this.realpath = o.realpath ?? ((p) => fsp.realpath(p));
    this.projectsStore = new JsonStore<ProjectsFile>({
      path: path.join(o.dir, 'projects.json'),
      defaults: () => ({ version: 1, projects: [] }),
      migrate: migrateProjectsFile,
      debounceMs: o.debounceMs,
      now: o.now,
    });
    this.conversationsStore = new JsonStore<ConversationsFile>({
      path: path.join(o.dir, 'conversations.json'),
      defaults: () => ({ version: 1, conversations: [] }),
      migrate: migrateConversationsFile,
      debounceMs: o.debounceMs,
      now: o.now,
    });
  }

  /** Loads projects.json and conversations.json (missing -> empty; corrupt -> backed up by JsonStore, empty). */
  async load(): Promise<void> {
    await Promise.all([this.projectsStore.load(), this.conversationsStore.load()]);
  }

  /** Writes pending changes of both files. */
  async flush(): Promise<void> {
    await Promise.all([this.projectsStore.flush(), this.conversationsStore.flush()]);
  }

  private get projects(): Project[] {
    return this.projectsStore.get().projects;
  }

  private get conversations(): Conversation[] {
    return this.conversationsStore.get().conversations;
  }

  private emitProjects(): void {
    this.projectsStore.scheduleSave();
    this.emit('projects', this.listProjects());
  }

  private touch(c: Conversation): Conversation {
    c.updatedAt = Math.max(this.now(), c.updatedAt);
    this.conversationsStore.scheduleSave();
    const copy = clone(c);
    this.emit('conversation', copy);
    return clone(c);
  }

  private project(id: string): Project {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw new Error(`Unknown project: ${id}`);
    return p;
  }

  private conversation(id: string): Conversation {
    const c = this.conversations.find((x) => x.id === id);
    if (!c) throw new Error(`Unknown conversation: ${id}`);
    return c;
  }

  // ---- projects ----

  /** In the order they were added. */
  listProjects(): Project[] {
    return clone(this.projects);
  }

  getProject(id: string): Project | undefined {
    const p = this.projects.find((x) => x.id === id);
    return p && clone(p);
  }

  /** Exact match on the stored realpath. */
  findProjectByPath(realPath: string): Project | undefined {
    const p = this.projects.find((x) => x.path === realPath);
    return p && clone(p);
  }

  /**
   * projects.add: realpath()s the path; returns the existing project unchanged (no event) when already added. A new project gets
   * name = basename and addedAt = lastOpenedAt = now, and emits 'projects'. A relative or empty path is rejected (it would
   * resolve against the main process cwd).
   */
  async addProject(p: string): Promise<Project> {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('A workspace needs an absolute folder path');
    const real = await this.realpath(p);
    if (!this.customRealpath) {
      const st = await fsp.stat(real);
      if (!st.isDirectory()) throw new Error('Not a folder');
    }
    const existing = this.projects.find((x) => x.path === real);   // checked after the await, so concurrent adds dedupe too
    if (existing) return clone(existing);
    const at = this.now();
    const project: Project = { id: this.newId(), path: real, name: path.basename(real) || real, addedAt: at, lastOpenedAt: at };
    this.projects.push(project);
    this.emitProjects();
    return clone(project);
  }

  /**
   * projects.update. A key present with undefined clears an optional field (`name` cannot be cleared or blank). Only ProjectPatch
   * keys with valid values apply; anything else (e.g. `path`, `id`) is ignored.
   */
  updateProject(id: string, patch: ProjectPatch): Project {
    const p = this.project(id);
    applyPatch(p as unknown as Record<string, any>, sanitizeProjectPatch(patch), ['name']);
    this.emitProjects();
    return clone(p);
  }

  /** projects.remove: removes the project and its conversations from the app store (transcripts are untouched). Unknown id: no-op. */
  removeProject(id: string): void {
    const i = this.projects.findIndex((x) => x.id === id);
    if (i === -1) return;
    this.projects.splice(i, 1);
    const file = this.conversationsStore.get();
    const kept = file.conversations.filter((c) => c.projectId !== id);
    if (kept.length !== file.conversations.length) {
      file.conversations = kept;
      this.conversationsStore.scheduleSave();
    }
    this.emitProjects();
  }

  // ---- conversations ----

  /** Newest updatedAt first. */
  listConversations(projectId: string, o?: { includeArchived?: boolean }): Conversation[] {
    return this.listAllConversations(o).filter((c) => c.projectId === projectId);
  }

  /**
   * Every conversation of every project, newest updatedAt first (SessionManager.summaries). Conversations whose project is gone
   * (a crash between the two debounced writes of removeProject) are hidden but kept on disk.
   */
  listAllConversations(o?: { includeArchived?: boolean }): Conversation[] {
    const projectIds = new Set(this.projects.map((p) => p.id));
    return this.conversations
      .filter((c) => (o?.includeArchived || !c.archived) && projectIds.has(c.projectId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(clone);
  }

  /**
   * Every conversation on record, archived ones and ones whose project row is missing included. `listAllConversations` hides the latter
   * because the UI cannot show a session without its project; a PROTECTIVE check must not be narrower than what the app can still act
   * on, and `getConversation` does not filter — so such a record can still be opened, resumed and removed. conversations.remove's
   * "another session uses this transcript" check reads this one (§5.8).
   */
  everyConversation(): Conversation[] {
    return this.conversations.map(clone);
  }

  getConversation(id: string): Conversation | undefined {
    const c = this.conversations.find((x) => x.id === id);
    return c && clone(c);
  }

  /** conversations.create / importDiscovered (then appendSegment). A new app conversation has no segments until the first send. */
  createConversation(input: NewConversationInput): Conversation {
    const project = this.project(input.projectId);
    const at = this.now();
    const c: Conversation = {
      id: this.newId(),
      projectId: project.id,
      title: cleanTitle(input.title ?? '') || DEFAULT_CONVERSATION_TITLE,
      cwd: input.cwd ?? input.worktree?.path ?? project.path,
      createdAt: at,
      updatedAt: at,
      permissionMode: input.permissionMode,
      segments: [],
      origin: input.origin,
    };
    if (input.model !== undefined) c.model = input.model;
    if (input.initialAccountId !== undefined) c.initialAccountId = input.initialAccountId;
    if (input.worktree !== undefined) c.worktree = clone(input.worktree);
    if (isEffortLevel(input.effort)) c.effort = input.effort;
    if (input.ultracode === true) c.ultracode = true;
    if (input.chrome === true) c.chrome = true;
    if (isProfileId(input.browserProfileId)) c.browserProfileId = input.browserProfileId;
    if (input.computer === true) c.computer = true;
    if (nonEmptyString(input.routineId)) c.routineId = input.routineId;
    const agentSettings = cleanAgentSettings(input.agentSettings, { onlyKnown: true });
    if (agentSettings) c.agentSettings = agentSettings;
    this.conversations.push(c);
    return this.touch(c);
  }

  /**
   * Startup backfill (§5.17, services.ts): tags each conversation a routine run started with that routine, so it lists on the Routines
   * page's Runs tab rather than in its project's groups. Only a conversation with no routineId is tagged — a different one is never
   * overwritten — and unknown ids are skipped. `updatedAt` is left alone: tagging is not activity, and the session order must not change.
   * Emits 'conversation' for each one it changed and returns how many. Not part of ConversationPatch: the renderer can never tag a session.
   */
  tagRoutineRuns(pairs: ReadonlyArray<{ conversationId: string; routineId: string }>): number {
    const changed: Conversation[] = [];
    for (const { conversationId, routineId } of pairs) {
      if (!nonEmptyString(routineId)) continue;
      const c = this.conversations.find((x) => x.id === conversationId);
      if (!c || c.routineId) continue;
      c.routineId = routineId;
      changed.push(c);
    }
    if (changed.length === 0) return 0;
    this.conversationsStore.scheduleSave();
    for (const c of changed) this.emit('conversation', clone(c));
    return changed.length;
  }

  /**
   * Generic patch; bumps updatedAt; emits 'conversation'. A key present with value undefined clears the field (e.g. worktree);
   * `title` and `permissionMode` cannot be cleared. Setting or clearing `worktree` also moves `cwd` to `worktree?.path ?? project.path`.
   */
  updateConversation(id: string, patch: ConversationPatch): Conversation {
    const c = this.conversation(id);
    const next = sanitizeConversationPatch(patch);
    applyPatch(c as unknown as Record<string, any>, next, ['title', 'permissionMode']);
    if ('worktree' in next) {
      const project = this.projects.find((x) => x.id === c.projectId);
      const cwd = (next.worktree as WorktreeInfo | undefined)?.path ?? project?.path;
      if (cwd) c.cwd = cwd;
    }
    return this.touch(c);
  }

  /** conversations.rename (single line; rejects a blank title). A rename is a user title: `titleSource: 'user'` (§9.4). */
  renameConversation(id: string, title: string): Conversation {
    const clean = cleanTitle(title ?? '');
    if (!clean) throw new Error('A session name is required');
    this.conversation(id).titleSource = 'user';
    return this.updateConversation(id, { title: clean });
  }

  /**
   * §9.4 auto-title: sets the title only while `titleSource` is not 'user' (it stays 'auto'). Returns the updated conversation,
   * or undefined (no event) when the title was set by the user, is blank, or is unchanged. Unknown ids throw.
   */
  setAutoTitle(id: string, title: string): Conversation | undefined {
    const c = this.conversation(id);
    const clean = cleanTitle(title ?? '');
    if (c.titleSource === 'user' || !clean || clean === c.title) return undefined;
    c.title = clean;
    return this.touch(c);
  }

  /** conversations.archive. `archivedAt` is when it went away: the Archived list is ordered by it, and `updatedAt` is bumped by too much else. */
  archiveConversation(id: string): Conversation {
    return this.updateConversation(id, { archived: true, archivedAt: this.now() });
  }

  /**
   * conversations.unarchive: clears both keys (a key present with `undefined` deletes it), so a restored record is byte-identical to one
   * that was never archived. The app record only — archiving touched nothing on disk, and putting a session back is not starting it.
   */
  unarchiveConversation(id: string): Conversation {
    return this.updateConversation(id, { archived: undefined, archivedAt: undefined });
  }

  /**
   * Every archived conversation, newest `archivedAt` first (Settings › Storage › Archived). Archived rows are hidden from every other
   * list, so this is the only way back to one: without it, archiving is a trapdoor.
   */
  listArchivedConversations(): Conversation[] {
    return this.listAllConversations({ includeArchived: true })
      .filter((c) => c.archived === true)
      .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt));
  }

  /**
   * conversations.remove (additive): drops the conversation and its segments from conversations.json. The app record only:
   * transcripts, Claude sessions and worktrees stay on disk. No event (the caller refreshes summaries). Unknown id throws.
   */
  removeConversation(id: string): void {
    const file = this.conversationsStore.get();
    const i = file.conversations.findIndex((c) => c.id === id);
    if (i === -1) throw new Error(`Unknown conversation: ${id}`);
    file.conversations.splice(i, 1);
    this.conversationsStore.scheduleSave();
  }

  /**
   * Conversation whose segments include this Claude session id (links DiscoveredSession.linkedConversationId). Archived included;
   * conversations of a removed project are not.
   */
  findBySessionId(claudeSessionId: string): { conversation: Conversation; segment: Segment } | undefined {
    const projectIds = new Set(this.projects.map((p) => p.id));
    for (const c of this.conversations) {
      if (!projectIds.has(c.projectId)) continue;
      const s = c.segments.find((x) => x.claudeSessionId === claudeSessionId);
      if (s) return { conversation: clone(c), segment: clone(s) };
    }
    return undefined;
  }

  // ---- segments ----

  /**
   * Appends a segment with the next index and a new id; emits 'conversation'. Throws, storing nothing, for a segment whose provider and
   * transcript path disagree (§2e: a Grok segment is `provider: 'grok'` + its updates.jsonl + an absolute `grokCwd`; a Claude one has none).
   */
  appendSegment(conversationId: string, segment: NewSegmentInput): Segment {
    const c = this.conversation(conversationId);
    const index = c.segments.reduce((max, s) => Math.max(max, s.index), -1) + 1;
    const s = { ...clone(segment), id: this.newId(), index } as Segment;
    for (const k of Object.keys(s) as (keyof Segment)[]) if (s[k] === undefined) delete s[k];
    const error = segmentProviderError(s, { requireGrokCwd: true, requireCopilotCwd: true, requireCodexCwd: true });
    if (error) throw new Error(error);
    c.segments.push(s);
    this.touch(c);
    return clone(s);
  }

  /**
   * Patches a segment (`id`/`index` are fixed; a key present with undefined clears an optional field). Throws, changing nothing, when the
   * result would break the provider/path invariant (appendSegment).
   */
  updateSegment(conversationId: string, segmentId: string, patch: Partial<NewSegmentInput>): Segment {
    const c = this.conversation(conversationId);
    const s = this.segment(c, segmentId);
    const next: Record<string, any> = { ...patch };
    delete next.id;
    delete next.index;
    const required = ['accountId', 'configDir', 'claudeSessionId', 'transcriptPath', 'startedAt'];
    const after = clone(s);
    applyPatch(after as unknown as Record<string, any>, next, required);
    const error = segmentProviderError(after, { requireGrokCwd: false });
    if (error) throw new Error(error);
    applyPatch(s as unknown as Record<string, any>, next, required);
    this.touch(c);
    return clone(s);
  }

  /**
   * Sets endedAt (default now) and endReason. Idempotent: a segment that already ended is returned unchanged, without an event,
   * so a later 'closed' (process exit) cannot overwrite 'limit_5h'. Use updateSegment to correct an end deliberately.
   */
  endSegment(conversationId: string, segmentId: string, reason: SegmentEndReason, at?: number): Segment {
    const c = this.conversation(conversationId);
    const s = this.segment(c, segmentId);
    if (s.endedAt !== undefined) return clone(s);
    s.endedAt = typeof at === 'number' && Number.isFinite(at) ? at : this.now();
    s.endReason = reason;
    this.touch(c);
    return clone(s);
  }

  latestSegment(conversationId: string): Segment | undefined {
    const c = this.conversations.find((x) => x.id === conversationId);
    if (!c || c.segments.length === 0) return undefined;
    return clone(c.segments.reduce((a, b) => (b.index > a.index ? b : a)));
  }

  /** Account of the latest segment, else conversation.initialAccountId, else the project default. */
  currentAccountId(conversationId: string): AccountId | undefined {
    const c = this.conversations.find((x) => x.id === conversationId);
    if (!c) return undefined;
    const latest = c.segments.length ? c.segments.reduce((a, b) => (b.index > a.index ? b : a)) : undefined;
    return latest?.accountId ?? c.initialAccountId ?? this.projects.find((p) => p.id === c.projectId)?.defaultAccountId;
  }

  private segment(c: Conversation, segmentId: string): Segment {
    const s = c.segments.find((x) => x.id === segmentId);
    if (!s) throw new Error(`Unknown segment: ${segmentId}`);
    return s;
  }
}
