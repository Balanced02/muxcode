// The Office view's loading state (DESIGN §6.1 "Agents view styles", Night shift): the dark stage with a spinner and a line —
// "Loading the office…" while the lazy chunk arrives (OfficeSlot's Suspense fallback), then "Loading the office… 3 of 8" while the
// view fetches its models and textures. Never a blank canvas. Main chunk: no three imports.

import { Spinner } from '../../../ui/Spinner';

export function StageLoading({ label = 'Loading the office…' }: { label?: string }) {
  return (
    <div className="mux-stage flex min-h-0 flex-1 items-center justify-center bg-terminal" data-testid="office-loading" role="status">
      <span className="flex items-center gap-2.5 text-[12px] text-text-3">
        <Spinner size={14} />
        {label}
      </span>
    </div>
  );
}
