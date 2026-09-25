// The Agents tab's view state (DESIGN §6.1 "Agents view styles"), in memory only: which view each session's tab shows, the scope
// the user picked, the scope last on screen, the agent whose monitor is open, and whether the Office view has stopped for this run.
//
// The header toggle writes `byConv[conv].view` and nothing else: it lasts for the window run and resets on reload. The persisted
// preference is the Settings default (AppSettings.agentsView) only. `openKey` is shared by the views, so the Graph's monitor
// panel and the Office close-up hand the selected agent to each other when the user switches views. `shownKey` is kept here, not
// in the tab, so leaving the Agents tab (or the session) and coming back shows the scope you were looking at while it still exists.

import { create } from 'zustand';
import type { AgentsViewKind } from '@shared/models';

export interface AgentsConvView {
  /** The view picked on the header toggle for this session; undefined follows the Settings default. */
  view?: AgentsViewKind;
  /** The scope picked in the header; undefined follows the live work. */
  scopeKey?: string;
  /**
   * The scope last on screen in Graph or Office (buildAgentsView `shownKey`): kept while the session still has it, across the tab
   * unmounting and session switches, so the view does not jump to other live work on the way back. A pick (scopeKey) still wins.
   */
  shownKey?: string;
  /** The node whose monitor is open (AgentNode.key). */
  openKey?: string;
}

export interface OfficeIssueState {
  reason: string;
  retryable: boolean;
}

/** A second lost graphics context in one run disables Office until the app restarts: the GPU is not coping. */
export const OFFICE_MAX_CONTEXT_LOSSES = 2;

export interface AgentsViewStoreState {
  byConv: Record<string, AgentsConvView>;
  office: { issue?: OfficeIssueState; losses: number };
  setView(conversationId: string, view: AgentsViewKind): void;
  setScope(conversationId: string, scopeKey: string | undefined): void;
  /** The scope now on screen (the tab calls it when Graph or Office shows a different one); a no-op when it is already that. */
  setShown(conversationId: string, shownKey: string | undefined): void;
  setOpen(conversationId: string, openKey: string | undefined): void;
  /**
   * The Office view stopped (a chunk or asset error, a lost graphics context): the tab falls back to Graph with a banner. A context
   * loss counts toward OFFICE_MAX_CONTEXT_LOSSES; after that the issue is never retryable.
   */
  reportOfficeIssue(reason: string, o?: { retryable?: boolean; contextLost?: boolean }): void;
  /** "Try again": clears a retryable issue so the Office view remounts. */
  clearOfficeIssue(): void;
}

export const useAgentsViewStore = create<AgentsViewStoreState>()((set, get) => {
  const patch = (conversationId: string, p: Partial<AgentsConvView>) => {
    const byConv = get().byConv;
    set({ byConv: { ...byConv, [conversationId]: { ...byConv[conversationId], ...p } } });
  };
  return {
    byConv: {},
    office: { losses: 0 },
    setView: (conversationId, view) => patch(conversationId, { view }),
    setScope: (conversationId, scopeKey) => patch(conversationId, { scopeKey, openKey: undefined }),
    setShown(conversationId, shownKey) {
      if (get().byConv[conversationId]?.shownKey === shownKey) return;
      patch(conversationId, { shownKey });
    },
    setOpen: (conversationId, openKey) => patch(conversationId, { openKey }),
    reportOfficeIssue(reason, o = {}) {
      const losses = get().office.losses + (o.contextLost ? 1 : 0);
      const retryable = (o.retryable ?? true) && losses < OFFICE_MAX_CONTEXT_LOSSES;
      set({ office: { issue: { reason, retryable }, losses } });
    },
    clearOfficeIssue() {
      const { issue, losses } = get().office;
      if (issue && !issue.retryable) return;
      set({ office: { losses } });
    },
  };
});
