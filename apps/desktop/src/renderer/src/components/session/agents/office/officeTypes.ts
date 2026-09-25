// The contract between the Agents tab (main chunk) and the lazy Office chunk (office/OfficeView.tsx). Types only: nothing here
// may pull three.js into the entry bundle (tests/unit/rendererChunks.test.ts).

import type { AccountLike } from '../../../ui/Account';
import type { AgentsScope } from '@shared/agents/viewModel';
import type { TranscriptTarget } from '../AgentTranscriptDrawer';
import type { MotionBudget } from '../useMotionBudget';

export interface OfficeViewProps {
  conversationId: string;
  /** The scope on screen: nodes (with their ScreenModel, colour and state), columns for the phase strip, counts. */
  scope: AgentsScope;
  /** Epoch ms, ticking once a second (AgentsTab's clock). */
  now: number;
  motion: MotionBudget;
  /** The agent whose close-up is open (shared with the Graph's monitor panel: agentsViewStore.openKey). */
  openKey?: string;
  onOpen(key: string | undefined): void;
  /** "Open in Graph" for an agent without a desk (the "+N more" popover): opens the Graph's monitor panel on it. */
  onOpenInGraph(key: string): void;
  /** "Open transcript" in the close-up: the tab's AgentTranscriptDrawer. */
  onOpenTranscript(target: TranscriptTarget): void;
  /** Stop a standalone live chat agent (AgentNode.stoppable), after the close-up's ConfirmDialog. */
  onStopAgent(taskId: string): Promise<void>;
  /** The session's account and model, for the close-up breadcrumb. */
  account?: AccountLike | null;
  model?: string;
  /** Called once the scene has rendered its first frame (the E2E test waits on `data-office-ready`). */
  onReady?(): void;
}
