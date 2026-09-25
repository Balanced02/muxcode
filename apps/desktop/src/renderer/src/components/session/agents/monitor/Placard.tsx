// The placard (DESIGN §6.1 "Monitor screens"): what a monitor shows when it has nothing of the page or the file to show — a web fetch
// without MuxCode's picture (loading, blocked, failed, off) and a Read whose lines are hidden. An icon on a disc, a title, a line under
// it and a one-line detail, centred: the reason is the screen's content, not one grey line on a black screen.
//
// `StagePlacard` is the close-up's crisp copy of what drawScreen paints on the desk texture, at the same boxes (screenGeometry's
// placardLayout); the panel and the cards lay theirs out with flex (LargePlacard, and the cards' own small notes). Decorative: the
// monitors are aria-hidden.

import {
  Binary, CircleAlert, CircleDashed, EyeOff, FileDown, FileWarning, FileX, FolderX, Globe, Hourglass, ImageOff, Layers, Lock, ShieldBan,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../../../../lib/cn';
import {
  PLACARD_DETAIL_H, PLACARD_DISC, PLACARD_ICON_SIZE, PLACARD_METER_H, PLACARD_METER_W, PLACARD_TEXT_H, PLACARD_TITLE_H, SCREEN_W, WEB_INSET,
  placardLayout,
} from './screenGeometry';
import type { PlacardIcon } from './screenLines';

export const PLACARD_ICON: Record<PlacardIcon, LucideIcon> = {
  page: Globe,
  loading: Globe,
  off: EyeOff,
  blocked: ShieldBan,
  approval: Hourglass,
  failed: CircleAlert,
  'not-page': FileDown,
  blank: CircleDashed,
  skipped: Layers,
  picture: ImageOff,
  secret: Lock,
  outside: FolderX,
  binary: Binary,
  large: FileWarning,
  unreadable: FileX,
};

export type PlacardTone = 'muted' | 'error';

/** The icon (a gentle pulse while loading, still under reduced motion). */
export function PlacardGlyph({ icon, size, className }: { icon: PlacardIcon; size: number; className?: string }) {
  const Icon = PLACARD_ICON[icon] ?? Globe;
  return <Icon size={size} strokeWidth={1.8} aria-hidden className={cn('shrink-0', icon === 'loading' && 'motion-safe:animate-pulse', className)} />;
}

/** The icon on its disc: surface-3 and text-3, or the error wash. */
export function PlacardDisc({ icon, tone, size, iconSize, className, style }: {
  icon: PlacardIcon; tone: PlacardTone; size: number; iconSize: number; className?: string; style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full',
        tone === 'error' ? 'bg-error/15 text-error-text' : 'bg-surface-3 text-text-3',
        className,
      )}
      style={{ width: size, height: size, ...style }}
      data-part="placard-disc"
    >
      <PlacardGlyph icon={icon} size={iconSize} />
    </span>
  );
}

export interface PlacardContent {
  icon: PlacardIcon;
  tone: PlacardTone;
  title: string;
  /** The title is a path (mono, regular weight). */
  titleMono?: boolean;
  /** Under the title: the notice (a web fetch), or the range (a read: mono, muted). */
  text?: string;
  textMono?: boolean;
  detail?: string;
  /** A read's place in its file: [left, width] as fractions of the whole. */
  meter?: [number, number];
}

const textTone = (c: PlacardContent) => (c.textMono ? 'text-text-3' : c.tone === 'error' ? 'text-error-text' : 'text-text-2');

/**
 * The panel's placard: centred in whatever room it is given. `textProps` and `titleProps` carry the test ids and row attributes;
 * `children` go under the detail (a read's range), before the meter.
 */
export function LargePlacard({ c, className, titleProps, textProps, children }: {
  c: PlacardContent; className?: string; titleProps?: Record<string, string>; textProps?: Record<string, string>; children?: ReactNode;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-1 px-6 text-center', className)} data-part="placard">
      <PlacardDisc icon={c.icon} tone={c.tone} size={52} iconSize={24} className="mb-2" />
      <span
        className={cn('max-w-full truncate text-text', c.titleMono ? 'font-mono text-[13px] leading-[20px]' : 'font-sans text-[15px] leading-[22px] font-semibold')}
        {...titleProps}
      >
        {c.title}
      </span>
      {c.text && (
        <span className={cn('max-w-full leading-[18px]', c.textMono ? 'font-mono text-[12px]' : 'font-sans text-[12.5px]', textTone(c))} {...textProps}>
          {c.text}
        </span>
      )}
      {c.detail && <span className="max-w-[min(100%,440px)] font-sans text-[11.5px] leading-[17px] text-text-3">{c.detail}</span>}
      {children}
      {c.meter && (
        <span aria-hidden className="relative mt-2 h-1.5 w-full max-w-[320px] overflow-hidden rounded-full bg-surface-3">
          <span className="absolute inset-y-0 rounded-full bg-[var(--agent-c,var(--mux-primary))]" style={{ left: `${c.meter[0] * 100}%`, width: `${Math.max(1, c.meter[1] * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

/**
 * The close-up's placard at the texture's boxes: `top` and `height` are the room it is centred in, in the parent's px (the parent is
 * `relative`). The title and the text keep their own attributes (`data-row`, test ids) so the overlay's rows match the texture's.
 */
export function StagePlacard({ c, top, height, titleProps, textProps }: {
  c: PlacardContent; top: number; height: number; titleProps?: Record<string, string>; textProps?: Record<string, string>;
}) {
  const l = placardLayout(top, height, { text: !!c.text, detail: !!c.detail, meter: !!c.meter });
  const line = (t: number, h: number): CSSProperties => ({ position: 'absolute', top: t, left: WEB_INSET, right: WEB_INSET, height: h, lineHeight: `${h}px` });
  return (
    <>
      <PlacardDisc
        icon={c.icon}
        tone={c.tone}
        size={PLACARD_DISC}
        iconSize={PLACARD_ICON_SIZE}
        style={{ position: 'absolute', left: SCREEN_W / 2 - PLACARD_DISC / 2, top: l.discCy - PLACARD_DISC / 2 }}
      />
      <div
        className={cn('truncate text-center text-text', c.titleMono ? 'font-mono text-[24px]' : 'font-sans text-[30px] font-semibold')}
        style={line(l.titleTop, PLACARD_TITLE_H)}
        {...titleProps}
      >
        {c.title}
      </div>
      {c.text && l.textTop != null && (
        <div
          className={cn('truncate text-center', c.textMono ? 'font-mono text-[20px]' : 'font-sans text-[22px]', textTone(c))}
          style={line(l.textTop, PLACARD_TEXT_H)}
          {...textProps}
        >
          {c.text}
        </div>
      )}
      {c.detail && l.detailTop != null && (
        <div className="truncate text-center font-sans text-[19px] text-text-3" style={line(l.detailTop, PLACARD_DETAIL_H)}>{c.detail}</div>
      )}
      {c.meter && l.meterTop != null && (
        <span
          aria-hidden
          className="absolute overflow-hidden bg-surface-3"
          style={{ top: l.meterTop, left: SCREEN_W / 2 - PLACARD_METER_W / 2, width: PLACARD_METER_W, height: PLACARD_METER_H }}
        >
          <span
            className="absolute inset-y-0 bg-[var(--agent-c,var(--mux-primary))]"
            style={{ left: c.meter[0] * PLACARD_METER_W, width: Math.max(6, c.meter[1] * PLACARD_METER_W) }}
          />
        </span>
      )}
    </>
  );
}
