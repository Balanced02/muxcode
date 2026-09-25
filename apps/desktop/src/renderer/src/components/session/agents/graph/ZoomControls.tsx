// Zoom out · readout · Zoom in · Fit, bottom right of the Graph canvas (DESIGN §6.1 "Agents view styles"; graph-2d overview.png).
// The readout is the real scale: a compact graph held at 75 % reads "75%", not "Fit". Clicking it goes back to 100 % about the
// centre, and its tooltip names the gestures, so the wheel, the pinch and the drag are findable from the one control that shows zoom.
// The tooltips open upwards (the bar sits on the canvas's bottom edge) and carry the graph's own keys (+ − 0), which work while focus
// is inside the graph.

import { Maximize, Minus, Plus } from 'lucide-react';
import { IconButton } from '../../../ui/IconButton';
import { Tooltip } from '../../../ui/Tooltip';

export interface ZoomControlsProps {
  zoom: number;
  onZoomOut(): void;
  onZoomIn(): void;
  onFit(): void;
  /** Back to 100 % about the centre (the readout). */
  onReset(): void;
  canZoomOut: boolean;
  canZoomIn: boolean;
}

/** The readout's tooltip: what it does, then how to zoom and pan without it. */
export const ZOOM_HINT = 'Reset to 100% · ⌘ + scroll or pinch to zoom · drag to pan';

export function ZoomControls({ zoom, onZoomOut, onZoomIn, onFit, onReset, canZoomOut, canZoomIn }: ZoomControlsProps) {
  const pct = Math.round(zoom * 100);
  return (
    <div className="flex h-8 items-center gap-0.5 rounded-control border border-border bg-elevated px-1 shadow-popover" data-testid="zoom-controls">
      <IconButton icon={Minus} label="Zoom out" shortcut="−" size="sm" tooltipSide="top" onClick={onZoomOut} disabled={!canZoomOut} />
      <Tooltip content={ZOOM_HINT} side="top">
        <button
          type="button"
          onClick={onReset}
          aria-label={`Zoom ${pct}%, reset to 100%`}
          className="h-6 min-w-[44px] rounded-chip px-1 text-center font-mono text-[11px] text-text-2 tabular transition-colors hover:bg-surface-3 hover:text-text"
          data-testid="zoom-readout"
        >
          {pct}%
        </button>
      </Tooltip>
      <IconButton icon={Plus} label="Zoom in" shortcut="+" size="sm" tooltipSide="top" onClick={onZoomIn} disabled={!canZoomIn} />
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      <Tooltip content="Fit the graph" shortcut="0" side="top">
        <button
          type="button"
          onClick={onFit}
          className="inline-flex h-6 items-center gap-1 rounded-chip px-1.5 text-[11px] font-medium text-text-2 transition-colors hover:bg-surface-3 hover:text-text"
        >
          <Maximize size={12} aria-hidden />
          Fit
        </button>
      </Tooltip>
    </div>
  );
}
