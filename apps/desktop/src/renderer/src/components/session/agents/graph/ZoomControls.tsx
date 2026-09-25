// Zoom out · readout · Zoom in · Fit, bottom right of the Graph canvas (DESIGN §6.1 "Agents view styles"; graph-2d overview.png).
// The readout is the real scale: a compact graph held at 75 % reads "75%", not "Fit".

import { Maximize, Minus, Plus } from 'lucide-react';
import { IconButton } from '../../../ui/IconButton';

export interface ZoomControlsProps {
  zoom: number;
  onZoomOut(): void;
  onZoomIn(): void;
  onFit(): void;
  canZoomOut: boolean;
  canZoomIn: boolean;
}

export function ZoomControls({ zoom, onZoomOut, onZoomIn, onFit, canZoomOut, canZoomIn }: ZoomControlsProps) {
  return (
    <div className="flex h-8 items-center gap-0.5 rounded-control border border-border bg-elevated px-1 shadow-popover" data-testid="zoom-controls">
      <IconButton icon={Minus} label="Zoom out" size="sm" onClick={onZoomOut} disabled={!canZoomOut} />
      <span className="min-w-[44px] text-center font-mono text-[11px] text-text-2 tabular" aria-live="off" data-testid="zoom-readout">
        {Math.round(zoom * 100)}%
      </span>
      <IconButton icon={Plus} label="Zoom in" size="sm" onClick={onZoomIn} disabled={!canZoomIn} />
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      <button
        type="button"
        onClick={onFit}
        className="inline-flex h-6 items-center gap-1 rounded-chip px-1.5 text-[11px] font-medium text-text-2 transition-colors hover:bg-surface-3 hover:text-text"
      >
        <Maximize size={12} aria-hidden />
        Fit
      </button>
    </div>
  );
}
