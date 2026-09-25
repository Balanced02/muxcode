// A node's monitor in the DOM (DESIGN §6.1 "Agents view styles"): the Graph card's 128 px mini monitor, the panel's large monitor and
// the Office close-up's crisp stage overlay (part 2) all render a ScreenModel through screenLines, the same rows the Office paints
// onto its desk screens. Decorative: the card's activity line carries the accessible text, so callers mark this aria-hidden.

import { Brain, CircleCheck, CircleDashed, CirclePause, CircleX, Ban, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../../../lib/cn';
import { Spinner } from '../../../ui/Spinner';
import type { ScreenModel } from '@shared/agents/viewModel';
import { LINE_ICON } from '../graph/agentVisuals';
import { SCREEN_ROWS } from './screenGeometry';
import { screenLines, type ScreenRow } from './screenLines';

export type MonitorSize = 'mini' | 'large' | 'stage';

// `stage` is the Office close-up's crisp overlay on a 1024 × 640 desk screen: its insets, row pitch, diff gutter, prose paragraph and
// status mark follow the canvas painter (office/screens/drawScreen.ts), so the cross-fade from texture to DOM does not shift. Its row
// count IS the painter's (screenGeometry SCREEN_ROWS, 18): asking for more would lay out rows the 532 px body cannot hold, and a long
// output's tail would start further down than the texture's and lose its last line (the test result) under the footer. The literal
// classes below mirror screenGeometry: h-16 = SCREEN_BAR_H, pt-3 = SCREEN_ROWS_GAP, h-[28px] = SCREEN_ROW_H.
const SIZE = {
  mini: {
    rows: 7, text: 'text-[10.5px] leading-[13px]', row: 'h-[13px]', bar: 'h-5 text-[10.5px]', gutter: 'w-[3ch] text-[9.5px]', icon: 11,
    body: 'py-1', pad: 'gap-1.5 px-2', prose: 'gap-1.5 px-2 whitespace-normal font-sans', status: 22, statusTitle: '', statusRow: '',
  },
  large: {
    rows: 40, text: 'text-[12px] leading-[19px]', row: 'h-[19px]', bar: 'h-7 text-[11.5px]', gutter: 'w-[4ch] text-[10.5px]', icon: 13,
    body: 'py-1', pad: 'gap-1.5 px-2', prose: 'gap-1.5 px-2 whitespace-normal font-sans', status: 28, statusTitle: '', statusRow: '',
  },
  stage: {
    rows: SCREEN_ROWS, text: 'text-[20px] leading-[28px]', row: 'h-[28px]', bar: 'h-16 text-[20px]', gutter: 'w-[52px] text-[17px]', icon: 22,
    body: 'pt-3', pad: 'gap-[14px] px-6', prose: 'whitespace-normal px-12 pt-4 font-sans text-[30px] leading-[42px] font-medium',
    status: 96, statusTitle: 'text-[32px] leading-[46px]', statusRow: 'text-[21px] leading-[32px]',
  },
} as const;

const ROW_TONE: Record<ScreenRow['kind'], string> = {
  add: 'bg-diff-add text-diff-add-text',
  del: 'bg-diff-del text-diff-del-text',
  ctx: 'text-diff-context',
  hunk: 'text-text-4',
  cmd: 'text-text',
  out: 'text-text-2',
  err: 'text-error-text',
  text: 'text-text-2',
  meta: 'text-text-3',
};

/** States drawn as a centred status (an icon over a line or two) rather than as code rows. */
const STATUS_ICON: Partial<Record<ScreenModel['kind'], LucideIcon>> = {
  queued: CircleDashed,
  thinking: Brain,
  quiet: CirclePause,
  paused: CirclePause,
  wrapping: CircleCheck,
  done: CircleCheck,
  failed: CircleX,
  halted: Ban,
};

export interface MonitorScreenProps {
  screen: ScreenModel;
  size: MonitorSize;
  now: number;
  /** The bar's right side: "LIVE", "updated 8s ago". */
  barRight?: ReactNode;
  /** Hide the title bar (the panel draws its own). */
  bar?: boolean;
  /** Fewer rows than the size's default (the Graph's standard card shows four). */
  rows?: number;
  className?: string;
}

export function MonitorScreen({ screen, size, now, barRight, bar = true, rows: maxRows, className }: MonitorScreenProps) {
  const s = SIZE[size];
  const { bar: title, rows: allRows } = screenLines(screen, maxRows ?? s.rows, now);
  const BarIcon = LINE_ICON[title.icon];
  const StatusIcon = STATUS_ICON[screen.kind];
  const diff = screen.kind === 'edit';
  // A four-row mini monitor (the Graph's standard card) has 58 px under its bar: a status there is a small icon over two one-line
  // rows, or its last row is cut in half.
  const short = size === 'mini' && (maxRows ?? s.rows) <= 4;
  // A card's mini monitor already says the prose's age in its bar ("updated 8s ago"): the body keeps just the sentence.
  const rows = short && StatusIcon ? allRows.slice(0, 2) : size === 'mini' && screen.kind === 'prose' && barRight ? allRows.filter((r) => r.kind !== 'meta') : allRows;

  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-terminal font-mono', className)} data-screen={screen.kind}>
      {bar && (
        <div className={cn('flex shrink-0 items-center gap-1.5 border-b border-border-soft bg-inset px-2 text-text-3', s.bar)}>
          <BarIcon size={s.icon} strokeWidth={2} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{title.title}</span>
          {barRight}
        </div>
      )}
      {screen.kind === 'starting' ? (
        <div className={cn('flex flex-1 flex-col items-center justify-center gap-2 text-text-3', s.text)}>
          <Spinner size={s.icon + 3} />
          {rows.map((r, i) => (
            <span key={i} className={cn('max-w-full truncate px-2', i === 0 ? 'text-text-2' : 'text-text-4')}>{r.text}</span>
          ))}
        </div>
      ) : StatusIcon ? (
        <div className={cn('flex flex-1 flex-col items-center justify-center px-3 text-center', short ? 'gap-1' : 'gap-1.5', s.text)}>
          <StatusIcon
            size={short ? 15 : s.status}
            strokeWidth={size === 'stage' ? 1.4 : 1.8}
            aria-hidden
            className={cn(
              !short && 'mb-1',
              screen.kind === 'done' || screen.kind === 'wrapping' ? 'text-success' : screen.kind === 'failed' ? 'text-error' : 'text-text-3',
            )}
          />
          {rows.map((r, i) => (
            <span
              key={i}
              className={cn(
                'max-w-full',
                short ? 'line-clamp-1' : size === 'mini' ? 'line-clamp-2' : 'line-clamp-4',
                i === 0 ? cn('font-sans font-semibold text-text', s.statusTitle) : s.statusRow,
                i > 0 && (r.tone === 'success' ? 'text-success-text' : r.tone === 'error' ? 'text-error-text' : ROW_TONE[r.kind]),
              )}
            >
              {r.text}
            </span>
          ))}
        </div>
      ) : (
        <div className={cn('min-h-0 flex-1 overflow-hidden', s.body, s.text)}>
          {rows.map((r, i) => (
            <div
              key={i}
              className={cn(
                'flex items-center',
                screen.kind === 'prose' && r.kind === 'text'
                  ? s.prose
                  : screen.kind === 'prose' && size === 'stage'
                    // The prose's "updated 8s ago" sits under the paragraph at its 48 px inset, as drawScreen paints it.
                    ? cn('px-12 pt-5 whitespace-pre', s.row)
                    : cn(s.pad, 'whitespace-pre', s.row),
                r.tone === 'success' ? 'text-success-text' : r.tone === 'error' ? 'text-error-text' : ROW_TONE[r.kind],
              )}
              data-row={r.kind}
            >
              {diff && (
                <>
                  <span className={cn('shrink-0 text-right text-diff-gutter tabular select-none', s.gutter)}>{r.no ?? ''}</span>
                  <span aria-hidden className="w-[1ch] shrink-0 select-none">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}</span>
                </>
              )}
              <span className={cn('min-w-0', screen.kind === 'prose' && r.kind === 'text' ? (size === 'stage' ? 'line-clamp-6' : 'line-clamp-4') : 'truncate')}>{r.text || ' '}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
