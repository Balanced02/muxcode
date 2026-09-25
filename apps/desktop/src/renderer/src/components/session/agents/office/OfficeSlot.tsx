// Where the Office view mounts (DESIGN §6.1 "Agents view styles", Night shift). The view and its three.js scene are a LAZY chunk,
// like the Monaco CodeEditor: only this slot and `import type` live in the main chunk, so a session that never opens Office never
// downloads or parses three (tests/unit/rendererChunks.test.ts proves the entry bundle holds no WebGLRenderer).
//
// Never a blank canvas: Suspense shows StageLoading while the chunk and its assets load, and the boundary turns a chunk or asset
// error into an Office issue (agentsViewStore.reportOfficeIssue), which makes the tab fall back to Graph with a "Try again" banner.

import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { Armchair } from 'lucide-react';
import { useAgentsViewStore } from '../../../../state/agentsViewStore';
import type { OfficeViewProps } from './officeTypes';
import { StageLoading } from './StageLoading';

export { StageLoading };

const OfficeView = lazy(() => import('./OfficeView'));

export function OfficeSlot(props: OfficeViewProps) {
  const report = useAgentsViewStore((s) => s.reportOfficeIssue);
  return (
    <OfficeErrorBoundary onError={(message) => report(message, { retryable: true })}>
      <Suspense fallback={<StageLoading />}>
        <OfficeView {...props} />
      </Suspense>
    </OfficeErrorBoundary>
  );
}

interface BoundaryProps {
  onError(message: string): void;
  children: ReactNode;
}

class OfficeErrorBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[agents] Office view failed', error, info.componentStack);
    const message = error instanceof Error && error.message ? error.message : 'The Office view could not load.';
    this.props.onError(message);
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="mux-stage flex min-h-0 flex-1 items-center justify-center bg-terminal" role="status">
          <span className="flex items-center gap-2 text-[12px] text-text-3">
            <Armchair size={14} aria-hidden />
            Office stopped. Showing Graph…
          </span>
        </div>
      );
    }
    return this.props.children;
  }
}
