// Workspaces (Project), session summaries (sidebar / home / Mission Control), recent repositories, activity feed, and the
// current selection (derived from the route by lib/bootstrap.ts). Patched by projects.changed / summaries.changed /
// activity.added / conversation.updated.

import { create } from 'zustand';
import type { ActivityEntry, Conversation, Project, RecentRepo, SessionSummary } from '@shared/models';
import { api, errorMessage } from '../lib/api';
import type { LoadStatus } from './appStore';

export type ProjectsResource = 'projects' | 'summaries' | 'recentRepos' | 'activity';

export interface ProjectsState {
  projects: Project[];
  summaries: SessionSummary[];
  recentRepos: RecentRepo[];
  activity: ActivityEntry[];
  status: Record<ProjectsResource, LoadStatus>;
  errors: Partial<Record<ProjectsResource, string>>;
  selectedProjectId?: string;
  selectedConversationId?: string;

  /** Everything (projects, summaries, recent repos, activity). */
  load(): Promise<void>;
  loadProjects(): Promise<void>;
  loadSummaries(): Promise<void>;
  loadRecentRepos(): Promise<void>;
  loadActivity(limit?: number): Promise<void>;
  select(sel: { projectId?: string; conversationId?: string }): void;

  applyProjects(projects: Project[]): void;
  applySummaries(summaries: SessionSummary[]): void;
  addActivity(entry: ActivityEntry): void;
  /** Drops the feed's entries about a session deleted with its transcripts (main drops them from activity.json too). */
  forgetActivityOf(conversationId: string): void;
  applyConversation(conversation: Conversation): void;
}

export const ACTIVITY_LIMIT = 50;

export const useProjectsStore = create<ProjectsState>()((set, get) => {
  const run = async <K extends ProjectsResource>(key: K, fetch: () => Promise<ProjectsState[K]>) => {
    const hasData = (get()[key] as unknown[]).length > 0;
    set({ status: { ...get().status, [key]: hasData ? 'ready' : 'loading' }, errors: { ...get().errors, [key]: undefined } });
    try {
      const value = await fetch();
      set({ [key]: value, status: { ...get().status, [key]: 'ready' } } as Partial<ProjectsState>);
    } catch (err) {
      set({ status: { ...get().status, [key]: 'error' }, errors: { ...get().errors, [key]: errorMessage(err) } });
    }
  };

  return {
    projects: [],
    summaries: [],
    recentRepos: [],
    activity: [],
    status: { projects: 'idle', summaries: 'idle', recentRepos: 'idle', activity: 'idle' },
    errors: {},

    async load() {
      await Promise.all([get().loadProjects(), get().loadSummaries(), get().loadRecentRepos(), get().loadActivity()]);
    },
    loadProjects: () => run('projects', () => api.projects.list()),
    loadSummaries: () => run('summaries', () => api.projects.summaries()),
    loadRecentRepos: () => run('recentRepos', () => api.projects.recentRepos()),
    loadActivity: (limit = ACTIVITY_LIMIT) => run('activity', () => api.activity.list(limit)),

    select({ projectId, conversationId }) {
      let pid = projectId;
      if (!pid && conversationId) pid = get().summaries.find((s) => s.conversation.id === conversationId)?.conversation.projectId;
      if (pid === get().selectedProjectId && conversationId === get().selectedConversationId) return;
      set({ selectedProjectId: pid, selectedConversationId: conversationId });
    },

    applyProjects(projects) {
      set({ projects, status: { ...get().status, projects: 'ready' } });
    },

    applySummaries(summaries) {
      const patch: Partial<ProjectsState> = { summaries, status: { ...get().status, summaries: 'ready' } };
      const conv = get().selectedConversationId;
      if (conv && !get().selectedProjectId) patch.selectedProjectId = summaries.find((s) => s.conversation.id === conv)?.conversation.projectId;
      set(patch);
    },

    addActivity(entry) {
      if (get().activity.some((a) => a.id === entry.id)) return;
      set({ activity: [entry, ...get().activity].sort((a, b) => b.ts - a.ts).slice(0, ACTIVITY_LIMIT) });
    },

    forgetActivityOf(conversationId) {
      const activity = get().activity.filter((a) => a.conversationId !== conversationId);
      if (activity.length !== get().activity.length) set({ activity });
    },

    applyConversation(conversation) {
      const summaries = get().summaries;
      const i = summaries.findIndex((s) => s.conversation.id === conversation.id);
      if (i < 0) {
        // A new session (its conversation.updated comes before conversations.create answers): listed at once, so the sidebar and the
        // session's panels have it before summaries.changed brings the full summary (debounced in main).
        if (conversation.archived || get().status.summaries !== 'ready') return;
        const provisional: SessionSummary = { conversation, status: 'idle' };
        const accountId = conversation.segments.at(-1)?.accountId ?? conversation.initialAccountId;
        if (accountId) provisional.accountId = accountId;
        if (conversation.worktree?.branch) provisional.branch = conversation.worktree.branch;
        set({ summaries: [provisional, ...summaries] });
        return;
      }
      const next = [...summaries];
      next[i] = { ...next[i]!, conversation };
      set({ summaries: conversation.archived ? next.filter((s) => s.conversation.id !== conversation.id) : next });
    },
  };
});

/** Summaries grouped by projectId, newest first within each project. */
export function groupSummariesByProject(summaries: SessionSummary[]): Map<string, SessionSummary[]> {
  const map = new Map<string, SessionSummary[]>();
  for (const s of summaries) {
    const list = map.get(s.conversation.projectId) ?? [];
    list.push(s);
    map.set(s.conversation.projectId, list);
  }
  for (const list of map.values()) list.sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt);
  return map;
}

export function useProject(projectId: string | undefined): Project | undefined {
  return useProjectsStore((s) => (projectId ? s.projects.find((p) => p.id === projectId) : undefined));
}

export function useSummary(conversationId: string | undefined): SessionSummary | undefined {
  return useProjectsStore((s) => (conversationId ? s.summaries.find((x) => x.conversation.id === conversationId) : undefined));
}
