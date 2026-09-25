// A WebFetch on an agent's monitor (DESIGN §6.1 "Monitor screens"): a mini browser frame — traffic lights, an address bar with a
// lock and the host — around MuxCode's OWN picture of the page (§5.8f: loaded by main without scripts or cookies, public sites only),
// a thin loading bar while that loads, and a sheet: "Asked of the page" while the call runs, then "What Claude found". With no picture
// the page is a placard (Placard.tsx) that says why, honestly — the host, the notice and the rule behind it — over a taller sheet.
//
// Three sizes, one frame (screenLines.webFrame): `mini` on a Graph card (the picture and the domain, a one-line strip once the call
// ended), `large` in the panel, and `stage` in the Office close-up, laid out with inline styles from screenGeometry so it sits
// exactly over the desk texture drawScreen paints (chrome, page, sheet). Decorative: callers mark it aria-hidden.

import { Globe, Lock } from 'lucide-react';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../../../lib/cn';
import type { ScreenModel } from '@shared/agents/viewModel';
import { LargePlacard, PlacardGlyph, StagePlacard, type PlacardContent } from './Placard';
import {
  SCREEN_W, WEB_BARE_SHEET_H, WEB_BARE_SHEET_LINES, WEB_CHROME_H, WEB_DOT_R, WEB_DOT_XS, WEB_INSET, WEB_LINE_H, WEB_LOAD_BAR_H, WEB_PAGE_H,
  WEB_PILL_H, WEB_PILL_X, WEB_SHEET_H, WEB_SHEET_LINES,
} from './screenGeometry';
import { WEB_PICTURE_FAILED_NOTICE, webFrame, type WebFrame } from './screenLines';
import { useSnapshotImage } from './useSnapshotImage';

type WebModel = Extract<ScreenModel, { kind: 'web' }>;

export interface WebScreenProps {
  screen: WebModel;
  size: 'mini' | 'large' | 'stage';
  /** The mini's title bar (the stage draws none: the close-up has its own). */
  bar?: boolean;
  barRight?: ReactNode;
  /** The mini's row count: four is the Graph's standard card, with a shorter strip. */
  rows?: number;
  className?: string;
}

/** The address pill's box on the stage (drawScreen paints the same rect). */
export const STAGE_PILL = { left: WEB_PILL_X, right: SCREEN_W - WEB_INSET, top: (WEB_CHROME_H - WEB_PILL_H) / 2, height: WEB_PILL_H } as const;

const NOTICE_TONE = { muted: 'text-text-3', error: 'text-error-text' } as const;
const SHEET_TONE = { default: 'text-text', muted: 'text-text-3', error: 'text-error-text' } as const;
const DOTS = ['bg-error/70', 'bg-warning/70', 'bg-success/70'] as const;

/** The picture to show: the frame's, unless it failed to load (main evicted it, or its origin check failed). */
function usePicture(frame: WebFrame): { image?: WebFrame['image']; notice?: WebFrame['notice']; onError(): void } {
  const src = frame.image?.src;
  const cached = useSnapshotImage(src);
  const [failedSrc, setFailedSrc] = useState<string>();
  const failed = !!src && (cached.status === 'error' || failedSrc === src);
  return {
    image: failed ? undefined : frame.image,
    notice: failed ? { ...WEB_PICTURE_FAILED_NOTICE } : frame.notice,
    onError: () => setFailedSrc(src),
  };
}

function Picture({ image, onError }: { image: NonNullable<WebFrame['image']>; onError(): void }) {
  return (
    <img
      src={image.src}
      width={image.width}
      height={image.height}
      alt=""
      crossOrigin="anonymous"
      decoding="async"
      draggable={false}
      onError={onError}
      className="absolute inset-0 size-full object-cover object-top select-none"
      data-testid="web-snapshot"
      data-state="ready"
    />
  );
}

/** The thin bar over the page's top edge while MuxCode loads its picture (static under reduced motion). */
function LoadingBar({ height }: { height: number }) {
  return (
    <span
      aria-hidden
      className="absolute inset-x-0 top-0 z-10 overflow-hidden bg-[color-mix(in_srgb,var(--mux-primary)_18%,transparent)]"
      style={{ height }}
      data-testid="web-loading"
    >
      <span className="mux-web-loading absolute inset-y-0 left-0 w-[30%] bg-primary" />
    </span>
  );
}

/** The placard a page without a picture shows: the host, and why (none asked for: the host alone). */
function placardOf(frame: WebFrame, notice: WebFrame['notice']): PlacardContent {
  return {
    icon: notice?.icon ?? 'page', tone: notice?.tone ?? 'muted', title: frame.address.host,
    ...(notice ? { text: notice.text } : {}), ...(notice?.detail ? { detail: notice.detail } : {}),
  };
}

function Address({ address, className, style, iconSize }: {
  address: WebFrame['address']; className?: string; style?: CSSProperties; iconSize: number;
}) {
  const Icon = address.secure ? Lock : Globe;
  return (
    <span className={cn('flex min-w-0 items-center', className)} style={style}>
      <Icon size={iconSize} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
      <span className="min-w-0 truncate" data-testid="web-address">
        <span className="text-text-2">{address.host}</span>
        <span className="text-text-4">{address.path}</span>
      </span>
    </span>
  );
}

/** The mini's one-line strip once the call ended: what came back, or that it failed. */
function stripOf(m: WebModel): { text: string; className: string } | undefined {
  switch (m.callStatus) {
    case 'running':
      return undefined;
    case 'error':
      return { text: '✗ The fetch failed', className: 'text-error-text' };
    case 'denied':
      return { text: 'Denied', className: 'text-text-3' };
    case 'ok': {
      if (m.status != null && m.status >= 400) return { text: `✗ HTTP ${m.status}`, className: 'text-error-text' };
      if (m.redirect) return { text: `↪ Redirected to ${m.redirect}`, className: 'text-text-3' };
      const first = (m.result ?? '').split('\n').find((l) => l.trim())?.trim();
      return { text: `✓ ${first || 'Nothing came back.'}`, className: 'text-text-2' };
    }
  }
}

function MiniWeb({ screen, bar, barRight, rows, className }: WebScreenProps) {
  const frame = webFrame(screen);
  const { image, notice, onError } = usePicture(frame);
  const strip = stripOf(screen);
  const short = (rows ?? 7) <= 4;
  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-terminal font-mono', className)} data-screen="web" data-testid="monitor-web">
      {bar && (
        <div className="flex h-5 shrink-0 items-center gap-1.5 border-b border-border-soft bg-inset px-2 text-[10.5px] text-text-3">
          {frame.address.secure ? <Lock size={11} strokeWidth={2} aria-hidden className="shrink-0" /> : <Globe size={11} strokeWidth={2} aria-hidden className="shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{screen.domain || frame.address.host}</span>
          {barRight}
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-inset">
        {image ? (
          <Picture image={image} onError={onError} />
        ) : notice ? (
          <div className={cn('absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center', strip ? 'pb-4' : 'pb-1', NOTICE_TONE[notice.tone])}>
            {!short && <PlacardGlyph icon={notice.icon} size={15} />}
            <span className="line-clamp-2 font-sans text-[10.5px] leading-[13px]" data-testid="web-notice">{notice.text}</span>
          </div>
        ) : screen.prompt ? (
          <div className="absolute inset-0 flex items-center px-2 pb-3">
            <span className="line-clamp-3 font-sans text-[10.5px] leading-[13px] text-text-3">{screen.prompt}</span>
          </div>
        ) : null}
        {frame.loading && <LoadingBar height={2} />}
        {strip && (
          <div
            className={cn(
              'absolute inset-x-0 bottom-0 flex items-center border-t border-border-soft bg-inset px-2 text-[10px]',
              short ? 'h-[13px]' : 'h-[15px]',
            )}
            data-testid="web-strip"
          >
            <span className={cn('min-w-0 truncate', strip.className)}>{strip.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function Sheet({ sheet, lines, className, style, titleClass, bodyClass, bodyStyle }: {
  sheet: NonNullable<WebFrame['sheet']>; lines: number; className?: string; style?: CSSProperties; titleClass: string; bodyClass: string;
  bodyStyle?: CSSProperties;
}) {
  return (
    <div className={className} style={style} data-testid="web-sheet" data-part="sheet">
      <div className={cn('truncate font-sans font-semibold', SHEET_TONE[sheet.tone], titleClass)} data-testid="web-sheet-title">{sheet.title}</div>
      {sheet.body && (
        <div
          className={cn('overflow-hidden font-sans whitespace-pre-line text-text-2', bodyClass)}
          style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, ...bodyStyle }}
          data-testid="web-sheet-body"
        >
          {sheet.body}
        </div>
      )}
    </div>
  );
}

function LargeWeb({ screen, barRight, className }: WebScreenProps) {
  const frame = webFrame(screen);
  const { image, notice, onError } = usePicture(frame);
  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-terminal font-mono', className)} data-screen="web" data-testid="monitor-web">
      <div className="flex h-8 shrink-0 items-center gap-2.5 border-b border-border-soft px-3" data-part="chrome">
        <span aria-hidden className="flex shrink-0 items-center gap-1.5">
          {DOTS.map((d) => <span key={d} className={cn('size-2.5 rounded-full', d)} />)}
        </span>
        <Address
          address={frame.address}
          iconSize={11}
          className="h-6 flex-1 gap-1.5 rounded-full border border-border-soft bg-inset px-2.5 text-[11.5px] light:border-border"
        />
        {barRight}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-inset" data-part="page">
        {frame.loading && <LoadingBar height={2} />}
        {image ? (
          <>
            <Picture image={image} onError={onError} />
            {frame.sheet && (
              <Sheet
                sheet={frame.sheet}
                lines={6}
                className="absolute inset-x-0 bottom-0 max-h-[45%] overflow-hidden border-t border-border-soft bg-inset px-3 py-2"
                titleClass="text-[11.5px] leading-[18px]"
                bodyClass="text-[12px] leading-[18px]"
              />
            )}
          </>
        ) : (
          <div className="flex h-full flex-col">
            <LargePlacard c={placardOf(frame, notice)} className="min-h-0 flex-1 py-3" textProps={{ 'data-testid': 'web-notice' }} />
            {frame.sheet && (
              <Sheet
                sheet={frame.sheet}
                lines={6}
                className="max-h-[55%] shrink-0 overflow-hidden border-t border-border-soft px-3 py-2 light:border-border"
                titleClass="text-[11.5px] leading-[18px]"
                bodyClass="text-[12px] leading-[18px]"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The close-up's crisp overlay: the texture's geometry exactly (screenGeometry's WEB_* numbers, as inline styles). */
function StageWeb({ screen, className }: WebScreenProps) {
  const frame = webFrame(screen);
  const { image, notice, onError } = usePicture(frame);
  const text = { fontSize: 20, lineHeight: `${WEB_LINE_H}px` } as const;
  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-terminal font-mono', className)} data-screen="web" data-testid="monitor-web">
      <div className="relative shrink-0 border-b-2 border-border-soft" style={{ height: WEB_CHROME_H }} data-part="chrome">
        {WEB_DOT_XS.map((x, i) => (
          <span
            key={x}
            aria-hidden
            className={cn('absolute rounded-full', DOTS[i])}
            style={{ left: x - WEB_DOT_R, top: WEB_CHROME_H / 2 - WEB_DOT_R, width: WEB_DOT_R * 2, height: WEB_DOT_R * 2 }}
          />
        ))}
        {/* The pill: from WEB_PILL_X to 24 px short of the right edge, centred in the chrome (the texture draws the same rect). */}
        <Address
          address={frame.address}
          iconSize={16}
          className="absolute gap-2 rounded-full border-2 border-border-soft bg-inset pr-4 pl-[14px] text-[18px]"
          style={{ left: STAGE_PILL.left, width: STAGE_PILL.right - STAGE_PILL.left, top: STAGE_PILL.top, height: STAGE_PILL.height }}
        />
      </div>
      <div className="relative shrink-0 overflow-hidden bg-inset" style={{ height: WEB_PAGE_H }} data-part="page">
        {frame.loading && <LoadingBar height={WEB_LOAD_BAR_H} />}
        {image ? (
          <>
            <Picture image={image} onError={onError} />
            {frame.sheet && (
              <Sheet
                sheet={frame.sheet}
                lines={WEB_SHEET_LINES}
                className="absolute inset-x-0 bottom-0 overflow-hidden border-t-2 border-border-soft bg-inset"
                style={{ height: WEB_SHEET_H, padding: `${WEB_INSET - 2}px ${WEB_INSET}px 0` }}
                titleClass="text-[20px] leading-[28px]"
                bodyClass=""
                bodyStyle={text}
              />
            )}
          </>
        ) : (
          <>
            {/* The placard in the room above the sheet (all of the page without one): drawScreen paints the same boxes. */}
            <StagePlacard
              c={placardOf(frame, notice)}
              top={0}
              height={WEB_PAGE_H - (frame.sheet ? WEB_BARE_SHEET_H : 0)}
              textProps={{ 'data-testid': 'web-notice' }}
            />
            {frame.sheet && (
              <Sheet
                sheet={frame.sheet}
                lines={WEB_BARE_SHEET_LINES}
                className="absolute inset-x-0 bottom-0 overflow-hidden border-t-2 border-border-soft bg-inset"
                style={{ height: WEB_BARE_SHEET_H, padding: `${WEB_INSET - 2}px ${WEB_INSET}px 0` }}
                titleClass="text-[20px] leading-[28px]"
                bodyClass=""
                bodyStyle={text}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function WebScreen(props: WebScreenProps) {
  if (props.size === 'mini') return <MiniWeb {...props} />;
  if (props.size === 'large') return <LargeWeb {...props} />;
  return <StageWeb {...props} />;
}
