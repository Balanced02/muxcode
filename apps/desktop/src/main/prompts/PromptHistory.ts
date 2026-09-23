// Prompt history (docs/ARCHITECTURE.md §5.18, TF 5.12): the messages sent from MuxCode's composers, recalled with ↑ / ↓. The CLI keeps
// prompt history only for its own terminal UI (<configDir>/history.jsonl), never for SDK / stream-json sessions, so MuxCode keeps its own
// in <userData>/prompt-history.json: per project, its newest PROMPT_HISTORY_PER_PROJECT, listed as the CLI lists its history.

import type { PromptHistoryEntry } from '@shared/models';
import { historyOrder, isRepeatOf, PROMPT_HISTORY_MAX_CHARS, PROMPT_HISTORY_PER_PROJECT, promptAttachments } from '@shared/promptHistory';
import type { JsonStore } from '../store/jsonStore';

export interface PromptHistoryFile { version: 1; entries: PromptHistoryEntry[] }   // oldest first

export interface PromptHistoryOptions {
  store: JsonStore<PromptHistoryFile>;
  now?: () => number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function readEntry(v: unknown): PromptHistoryEntry | undefined {
  if (!isObj(v) || typeof v.text !== 'string' || typeof v.projectId !== 'string' || typeof v.conversationId !== 'string' || typeof v.at !== 'number') return undefined;
  const attachments = promptAttachments(v.attachments);
  if (!v.text.trim() && !attachments) return undefined;
  return { text: v.text, ...(attachments ? { attachments } : {}), projectId: v.projectId, conversationId: v.conversationId, at: v.at };
}

export class PromptHistory {
  private readonly now: () => number;

  constructor(private readonly o: PromptHistoryOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Loads prompt-history.json, dropping entries it can't read. */
  async load(): Promise<void> {
    const raw = (await this.o.store.load()) as unknown;
    const list = isObj(raw) && Array.isArray(raw.entries) ? raw.entries : [];
    this.o.store.set({ version: 1, entries: list.map(readEntry).filter((e): e is PromptHistoryEntry => !!e) });
  }

  /** Writes pending changes (quit sequence). */
  flush(): Promise<void> {
    return this.o.store.flush();
  }

  /**
   * Adds a message sent from a composer (text trimmed). Skipped: no text and no attachments, text over PROMPT_HISTORY_MAX_CHARS, and a repeat
   * of the project's newest entry (isRepeatOf). Each project keeps its newest PROMPT_HISTORY_PER_PROJECT.
   */
  record(entry: { projectId: string; conversationId: string; text: unknown; attachments?: unknown }): void {
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    const attachments = promptAttachments(entry.attachments);
    if ((!text && !attachments) || text.length > PROMPT_HISTORY_MAX_CHARS) return;
    const entries = this.o.store.get().entries;
    const next = { conversationId: entry.conversationId, text, ...(attachments ? { attachments } : {}) };
    if (isRepeatOf(entries.findLast((e) => e.projectId === entry.projectId), next)) return;
    // Strictly increasing times keep the order of messages sent within one millisecond.
    const added: PromptHistoryEntry = { ...next, projectId: entry.projectId, at: Math.max(this.now(), (entries.at(-1)?.at ?? 0) + 1) };
    this.o.store.update((f) => {
      const all = [...f.entries, added];
      const ofProject = all.filter((e) => e.projectId === entry.projectId);
      const drop = new Set(ofProject.slice(0, Math.max(0, ofProject.length - PROMPT_HISTORY_PER_PROJECT)));
      return { ...f, entries: drop.size ? all.filter((e) => !drop.has(e)) : all };
    });
  }

  /** What ↑ walks through for a session (historyOrder): this session's messages first, then the project's other sessions', newest first. */
  list(projectId: string, conversationId: string): PromptHistoryEntry[] {
    return historyOrder(this.o.store.get().entries, projectId, conversationId);
  }

  /**
   * Drops one removed session's entries (conversations.remove with `transcripts`): the messages sent from its composer are that
   * session's content, so they go when its transcripts do. The project's other sessions keep theirs.
   */
  forgetConversation(projectId: string, conversationId: string): void {
    const matches = (e: PromptHistoryEntry) => e.projectId === projectId && e.conversationId === conversationId;
    if (!this.o.store.get().entries.some(matches)) return;
    this.o.store.update((f) => ({ ...f, entries: f.entries.filter((e) => !matches(e)) }));
  }

  /** Drops a removed project's entries. */
  forgetProject(projectId: string): void {
    if (!this.o.store.get().entries.some((e) => e.projectId === projectId)) return;
    this.o.store.update((f) => ({ ...f, entries: f.entries.filter((e) => e.projectId !== projectId) }));
  }
}
