// A node's monitor in the DOM (DESIGN §6.1 "Agents view styles"): the Graph card's 128 px mini monitor, the panel's large monitor and
// the Office close-up's crisp stage overlay (part 2) all render a ScreenModel through screenLines, the same rows the Office paints
// onto its desk screens. Decorative: the card's activity line carries the accessible text, so callers mark this aria-hidden.
//
// Rows by kind (DESIGN §6.1 "Monitor screens"): a diff and a command's output as before; a read as an editor (a path tab, numbered
// code rows, the range it asked for highlighted in the agent's colour); a search as a search panel (the pattern in a box, then each
// file with its numbered matches); a web search as a results page (the query box, titles and their addresses). A web fetch is its
// own frame (WebScreen): a mini browser around MuxCode's picture of the page.

import { Brain, CircleCheck, CircleDashed, CirclePause, CircleX, Ban, FileText, Search, type LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../../../../lib/cn';
import { Spinner } from '../../../ui/Spinner';
import type { ScreenModel } from '@shared/agents/viewModel';
import { LINE_ICON } from '../graph/agentVisuals';
import { PlacardGlyph, StagePlacard } from './Placard';
import { READ_PLACARD_H, READ_PLACARD_TOP, SCREEN_ROWS } from './screenGeometry';
import { readHiddenPlacard, readMeterOf, readRangeText, screenLines, type ScreenRow } from './screenLines';
import { WebScreen } from './WebScreen';

export type MonitorSize = 'mini' | 'large' | 'stage';

// `stage` is the Office close-up's crisp overlay on a 1024 × 640 desk screen: its insets, row pitch, diff gutter, prose paragraph and
// status mark follow the canvas painter (office/screens/drawScreen.ts), so the cross-fade from texture to DOM does not shift. Its row
// count IS the painter's (screenGeometry SCREEN_ROWS, 18): asking for more would lay out rows the 532 px body cannot hold, and a long
// output's tail would start further down than the texture's and lose its last line (the test result) under the footer. The literal
// classes below mirror screenGeometry: h-16 = SCREEN_BAR_H, pt-3 = SCREEN_ROWS_GAP, h-[28px] = SCREEN_ROW_H.
const SIZE = {
  mini: {
    rows: 7, text: 'text-[10.5px] leading-[13px]', row: 'h-[13px]', bar: 'h-5 text-[10.5px]', gutter: 'w-[3ch] text-[9.5px]', icon: 11,
    body: 'py-1', pad: 'gap-1.5 px-2', padX: 'px-2', prose: 'gap-1.5 px-2 whitespace-normal font-sans', status: 22, statusTitle: '', statusRow: '',
    hlBar: 2, rowIcon: 10, url: 'text-[9.5px]', note: 'text-[9.5px]', line: 'border', result: 'text-[10.5px]',
  },
  large: {
    rows: 40, text: 'text-[12px] leading-[19px]', row: 'h-[19px]', bar: 'h-7 text-[11.5px]', gutter: 'w-[4ch] text-[10.5px]', icon: 13,
    body: 'py-1', pad: 'gap-1.5 px-2', padX: 'px-2', prose: 'gap-1.5 px-2 whitespace-normal font-sans', status: 28, statusTitle: '', statusRow: '',
    hlBar: 2, rowIcon: 12, url: 'text-[11px]', note: 'text-[11px]', line: 'border', result: 'text-[12.5px]',
  },
  stage: {
    rows: SCREEN_ROWS, text: 'text-[20px] leading-[28px]', row: 'h-[28px]', bar: 'h-16 text-[20px]', gutter: 'w-[52px] text-[17px]', icon: 22,
    body: 'pt-3', pad: 'gap-[14px] px-6', padX: 'px-6', prose: 'whitespace-normal px-12 pt-4 font-sans text-[30px] leading-[42px] font-medium',
    status: 96, statusTitle: 'text-[32px] leading-[46px]', statusRow: 'text-[21px] leading-[32px]',
    hlBar: 5, rowIcon: 16, url: 'text-[17px]', note: 'text-[18px]', line: 'border-2', result: 'text-[20px]',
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
  code: 'text-text-2',
  tab: 'text-text',
  query: 'text-text',
  file: 'font-medium text-text',
  match: 'text-text-2',
  result: 'font-sans text-primary-text',
  url: 'text-text-3',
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

/** The highlighted range of a read: a wash and a left bar in the agent's colour (primary outside an agent's style). */
const HL_WASH: CSSProperties = { background: 'color-mix(in srgb, var(--agent-c, var(--mux-primary)) 14%, transparent)' };
const TAB_SIZE: CSSProperties = { tabSize: 2 };
/** Clips a code line with an ellipsis and keeps its indentation (`truncate` is `nowrap`, which collapses leading spaces). */
const CLIP_PRE = 'min-w-0 overflow-hidden text-ellipsis whitespace-pre';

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

/** `lines`, or `hidden:<reason>`, on a read screen whose lines main looked for (§5.8f); nothing on other screens. */
function readAttr(screen: ScreenModel): string | undefined {
  if (screen.kind !== 'read' || !screen.content) return undefined;
  return screen.content.state === 'lines' ? 'lines' : `hidden:${screen.content.reason}`;
}

type Size = (typeof SIZE)[MonitorSize];

/** A line number in the diff gutter's place (code and match rows), then the sign column's width, so text starts where a diff's does. */
function Gutter({ s, no }: { s: Size; no?: number }) {
  return (
    <>
      <span className={cn('shrink-0 text-right text-diff-gutter tabular select-none', s.gutter)}>{no ?? ''}</span>
      <span aria-hidden className="w-[1ch] shrink-0 select-none" />
    </>
  );
}

function Note({ s, text }: { s: Size; text?: string }) {
  return text ? <span className={cn('ml-auto max-w-[55%] shrink-0 truncate pl-2 font-mono font-normal text-text-3', s.note)}>{text}</span> : null;
}

function RowView({ r, s, screen, size }: { r: ScreenRow; s: Size; screen: ScreenModel; size: MonitorSize }) {
  const tone = r.tone === 'success' ? 'text-success-text' : r.tone === 'error' ? 'text-error-text' : ROW_TONE[r.kind];
  const text = r.text || ' ';
  switch (r.kind) {
    case 'code':
      return (
        <div
          className={cn('relative flex items-center whitespace-pre', s.pad, s.row, tone)}
          style={r.hl ? HL_WASH : undefined}
          data-row="code"
          data-no={r.no}
          data-hl={r.hl ? 'true' : undefined}
        >
          {r.hl && <span aria-hidden className="absolute inset-y-0 left-0 bg-[var(--agent-c,var(--mux-primary))]" style={{ width: s.hlBar }} />}
          <Gutter s={s} no={r.no} />
          <span className={CLIP_PRE} style={TAB_SIZE}>{text}</span>
        </div>
      );
    case 'match':
      return (
        <div className={cn('flex items-center whitespace-pre', s.pad, s.row, tone)} data-row="match" data-no={r.no}>
          <Gutter s={s} no={r.no} />
          <span className={CLIP_PRE} style={TAB_SIZE}>{text}</span>
        </div>
      );
    case 'tab':
      // An editor tab: a chip with the file name, the rest of the row its bottom rule.
      return (
        <div className={cn('flex items-stretch', s.padX, s.row)} data-row="tab">
          <span className={cn('flex min-w-0 shrink items-center rounded-t-[5px] border-border-soft bg-inset px-2 whitespace-pre light:border-border', s.line, 'border-b-0', size === 'stage' && 'rounded-t-[7px] px-4', tone)}>
            <span className="truncate">{text}</span>
          </span>
          <span aria-hidden className={cn('min-w-0 flex-1 border-0 border-b border-border-soft light:border-border', size === 'stage' && 'border-b-2')} />
        </div>
      );
    case 'query':
      // The search box: the pattern (or the query) and, on its right, where it looked.
      return (
        <div className={cn('flex items-center', s.padX, s.row)} data-row="query">
          <span
            className={cn(
              'flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[5px] border-border bg-inset whitespace-pre',
              size === 'stage' ? 'gap-2 rounded-[7px] px-[10px]' : 'px-1.5',
              s.line,
            )}
          >
            <Search size={s.rowIcon} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
            <span className={cn('min-w-0 truncate', tone)}>{text}</span>
            <Note s={s} text={r.note} />
          </span>
        </div>
      );
    case 'file':
      return (
        <div className={cn('flex items-center whitespace-pre', s.pad, s.row, tone)} data-row="file">
          <FileText size={s.rowIcon + 2} strokeWidth={1.8} aria-hidden className="shrink-0 text-text-3" />
          <span className="min-w-0 truncate">{text}</span>
          <Note s={s} text={r.note} />
        </div>
      );
    case 'result':
      return (
        <div className={cn('flex items-center whitespace-pre', s.pad, s.row)} data-row="result">
          <span className={cn('min-w-0 truncate font-medium', s.result, tone)}>{text}</span>
          <Note s={s} text={r.note} />
        </div>
      );
    case 'url':
      return (
        <div className={cn('flex items-center whitespace-pre', s.pad, s.row, s.url, tone)} data-row="url">
          <span className="min-w-0 truncate">{text}</span>
        </div>
      );
    default: {
      const diff = screen.kind === 'edit';
      return (
        <div
          className={cn(
            'flex items-center',
            screen.kind === 'prose' && r.kind === 'text'
              ? s.prose
              : screen.kind === 'prose' && size === 'stage'
                // The prose's "updated 8s ago" sits under the paragraph at its 48 px inset, as drawScreen paints it.
                ? cn('px-12 pt-5 whitespace-pre', s.row)
                : cn(s.pad, 'whitespace-pre', s.row),
            tone,
          )}
          data-row={r.kind}
        >
          {diff && (
            <>
              <span className={cn('shrink-0 text-right text-diff-gutter tabular select-none', s.gutter)}>{r.no ?? ''}</span>
              <span aria-hidden className="w-[1ch] shrink-0 select-none">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}</span>
            </>
          )}
          <span className={cn(screen.kind === 'prose' && r.kind === 'text' ? cn('min-w-0', size === 'stage' ? 'line-clamp-6' : 'line-clamp-4') : CLIP_PRE)}>{text}</span>
        </div>
      );
    }
  }
}

export function MonitorScreen({ screen, size, now, barRight, bar = true, rows: maxRows, className }: MonitorScreenProps) {
  if (screen.kind === 'web') return <WebScreen screen={screen} size={size} bar={bar} barRight={barRight} rows={maxRows} className={className} />;
  const s = SIZE[size];
  const { bar: title, rows: allRows } = screenLines(screen, maxRows ?? s.rows, now);
  const BarIcon = LINE_ICON[title.icon];
  const StatusIcon = STATUS_ICON[screen.kind];
  // A four-row mini monitor (the Graph's standard card) has 58 px under its bar: a status there is a small icon over two one-line
  // rows, or its last row is cut in half.
  const short = size === 'mini' && (maxRows ?? s.rows) <= 4;
  // A card's mini monitor already says the prose's age in its bar ("updated 8s ago"): the body keeps just the sentence.
  const rows = short && StatusIcon ? allRows.slice(0, 2) : size === 'mini' && screen.kind === 'prose' && barRight ? allRows.filter((r) => r.kind !== 'meta') : allRows;
  // A hidden read is a placard, not two grey rows: on a card a small centred note that may wrap; on the desk (the stage) its editor
  // tab, then the texture's placard at the same boxes (the reason and the range keep their rows' attributes).
  const hidden = screen.kind === 'read' && screen.content?.state === 'hidden' ? screen.content.reason : undefined;
  const hiddenRead = size === 'mini' ? hidden : undefined;
  const hiddenStage = size === 'stage' ? hidden : undefined;

  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden bg-terminal font-mono', className)} data-screen={screen.kind} data-read={readAttr(screen)}>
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
      ) : hiddenRead && screen.kind === 'read' ? (
        <div className={cn('flex flex-1 flex-col items-center justify-center gap-1 px-3 text-center', s.text)}>
          <PlacardGlyph icon={readHiddenPlacard(hiddenRead).icon} size={short ? 13 : 16} className="text-text-3" />
          <span className="line-clamp-2 font-sans text-text-2" data-row="meta">{readHiddenPlacard(hiddenRead).text}</span>
          {!short && <span className="truncate text-text-4" data-row="meta">{readRangeText(screen)}</span>}
        </div>
      ) : hiddenStage && screen.kind === 'read' ? (
        <div className={cn('relative min-h-0 flex-1 overflow-hidden', s.text)}>
          <div className={s.body}>
            {rows.filter((r) => r.kind === 'tab').map((r, i) => <RowView key={i} r={r} s={s} screen={screen} size={size} />)}
          </div>
          <StagePlacard
            c={{
              ...readHiddenPlacard(hiddenStage), tone: 'muted', title: readHiddenPlacard(hiddenStage).text, text: readRangeText(screen), textMono: true,
              ...(readMeterOf(screen) ? { meter: readMeterOf(screen) } : {}),
            }}
            top={READ_PLACARD_TOP}
            height={READ_PLACARD_H}
            titleProps={{ 'data-row': 'meta' }}
            textProps={{ 'data-row': 'meta' }}
          />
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
          {rows.map((r, i) => <RowView key={i} r={r} s={s} screen={screen} size={size} />)}
        </div>
      )}
    </div>
  );
}
