// Composer prompt history (ARCHITECTURE §6 · §5.18, TF 5.12): ↑ / ↓ walk the messages sent in this session, then in the project's other
// sessions, the way the Claude Code CLI's prompt input does. One step through the history, and whether the caret is on the first / last row.

import type { PromptAttachment, PromptHistoryEntry } from '@shared/models';

/** What the composer holds: its text and its attachment chips. */
export interface DraftSnapshot {
  text: string;
  attachments: PromptAttachment[];
}

/**
 * Where ↑ / ↓ are. `index` -1: the composer shows the user's own draft; 0: the newest entry; 1: the one before… `saved`: the draft from
 * before browsing, when it had content. `edits`: entries changed while browsing, by index, shown again when browsing back to them.
 */
export interface HistoryBrowse {
  index: number;
  saved?: DraftSnapshot;
  edits: Record<number, DraftSnapshot>;
}

export const NOT_BROWSING: HistoryBrowse = { index: -1, edits: {} };

export const EMPTY_DRAFT: DraftSnapshot = { text: '', attachments: [] };

export function snapshotOf(entry: PromptHistoryEntry): DraftSnapshot {
  return { text: entry.text, attachments: (entry.attachments ?? []).map((a) => ({ ...a })) };
}

export function sameDraft(a: DraftSnapshot, b: DraftSnapshot): boolean {
  return a.text === b.text && a.attachments.length === b.attachments.length
    && a.attachments.every((x, i) => x.path === b.attachments[i]!.path && x.kind === b.attachments[i]!.kind);
}

const isBlank = (d: DraftSnapshot) => d.text.trim() === '' && d.attachments.length === 0;

export interface HistoryStep {
  browse: HistoryBrowse;
  /** What the composer shows now. */
  show: DraftSnapshot;
  /** Where the caret goes: the end after ↑, the start after ↓. */
  caret: 'start' | 'end';
}

/**
 * One ↑ (`older`) or ↓ (`newer`) step through `entries` (newest first) from `browse`, with `current` what the composer holds now. Leaving the
 * draft saves it when it has content; leaving an entry remembers its edits (a later visit shows them). ↓ past the newest entry brings the
 * saved draft back (or an empty composer). undefined when there is nothing to step to: ↑ at the oldest entry or with no history, ↓ while
 * not browsing.
 */
export function historyStep(entries: readonly PromptHistoryEntry[], browse: HistoryBrowse, current: DraftSnapshot, direction: 'older' | 'newer'): HistoryStep | undefined {
  const target = direction === 'older' ? browse.index + 1 : browse.index - 1;
  if (direction === 'older' ? target >= entries.length : browse.index < 0) return undefined;
  const saved = browse.index < 0 ? (isBlank(current) ? undefined : current) : browse.saved;
  const edits = { ...browse.edits };
  const left = browse.index >= 0 ? entries[browse.index] : undefined;
  if (left) {
    if (sameDraft(current, snapshotOf(left))) delete edits[browse.index];
    else edits[browse.index] = current;
  }
  if (target < 0) return { browse: { index: -1, edits }, show: saved ?? EMPTY_DRAFT, caret: 'start' };
  return {
    browse: { index: target, ...(saved ? { saved } : {}), edits },
    show: edits[target] ?? snapshotOf(entries[target]!),
    caret: direction === 'older' ? 'end' : 'start',
  };
}

/** No line break before the caret. */
export function caretOnFirstLine(text: string, caret: number): boolean {
  return !text.slice(0, caret).includes('\n');
}

/** No line break after the caret. */
export function caretOnLastLine(text: string, caret: number): boolean {
  return !text.slice(caret).includes('\n');
}

const MIRRORED_STYLES = [
  'box-sizing', 'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight', 'font-stretch', 'font-feature-settings', 'letter-spacing',
  'line-height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'tab-size', 'text-indent', 'text-transform', 'word-spacing',
];

/**
 * Whether a textarea's caret is on its first / last visual row, soft wraps included, so ↑ inside a wrapped paragraph moves the caret
 * rather than recalling history. Measured on a hidden copy with the same text layout; where nothing is laid out (jsdom) both are true.
 */
export function caretRowEdges(el: HTMLTextAreaElement): { first: boolean; last: boolean } {
  const doc = el.ownerDocument;
  const view = doc.defaultView;
  if (!view || !doc.body) return { first: true, last: true };
  const style = view.getComputedStyle(el);
  const mirror = doc.createElement('div');
  for (const prop of MIRRORED_STYLES) mirror.style.setProperty(prop, style.getPropertyValue(prop));
  Object.assign(mirror.style, {
    position: 'absolute', visibility: 'hidden', top: '0', left: '-10000px', height: 'auto', overflow: 'hidden', border: '0',
    boxSizing: 'border-box', width: `${el.clientWidth}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word', wordBreak: 'normal',
  });
  const caret = el.selectionStart ?? el.value.length;
  const marker = () => {
    const span = doc.createElement('span');
    span.textContent = '​';
    return span;
  };
  const start = marker();
  const at = marker();
  const end = marker();
  mirror.append(start, doc.createTextNode(el.value.slice(0, caret)), at, doc.createTextNode(el.value.slice(caret)), end);
  doc.body.appendChild(mirror);
  try {
    const half = (parseFloat(style.lineHeight) || at.offsetHeight || 16) / 2;
    return { first: at.offsetTop - start.offsetTop < half, last: end.offsetTop - at.offsetTop < half };
  } finally {
    mirror.remove();
  }
}
