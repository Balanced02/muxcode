// An app's icon as computer control shows it (plan §6): the app's own icon from `computer.icons` (a PNG data URL, ≤ 16 KB) when main
// has one, else a neutral tile with the app's initial. Decorative: every place that draws one also names the app in text.

import { MonitorCog } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface AppTileProps {
  name: string;
  /** data:image/png from `computer.icons`, or undefined for the initial tile. */
  icon?: string;
  size?: number;
  className?: string;
}

export function AppTile({ name, icon, size = 18, className }: AppTileProps) {
  const radius = Math.max(3, Math.round(size * 0.24));
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden
        draggable={false}
        width={size}
        height={size}
        className={cn('shrink-0 object-contain', className)}
        style={{ width: size, height: size, borderRadius: radius }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center bg-surface-3 font-semibold text-text-2 shadow-[inset_0_0_0_1px_var(--mux-border)]', className)}
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.max(8, Math.round(size * 0.5)), lineHeight: 1 }}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** MuxCode Computer Helper's tile (it has no Dock icon of its own to show): a monitor with a gear. */
export function HelperTile({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center bg-surface-3 text-text-2 shadow-[inset_0_0_0_1px_var(--mux-border)]', className)}
      style={{ width: size, height: size, borderRadius: Math.max(3, Math.round(size * 0.24)) }}
    >
      <MonitorCog size={Math.round(size * 0.62)} strokeWidth={2} />
    </span>
  );
}
