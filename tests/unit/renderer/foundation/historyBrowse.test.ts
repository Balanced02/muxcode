// @vitest-environment jsdom
// Composer prompt history steps (lib/historyBrowse; ARCHITECTURE §6 · §5.18, TF 5.12): ↑ / ↓ through the messages sent before as the CLI
// walks its history — the draft saved and brought back, edits remembered, the caret at the end after ↑ and the start after ↓ — and which
// row the caret is on, soft wraps included.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PromptAttachment, PromptHistoryEntry } from '@shared/models';
import {
  caretOnFirstLine, caretOnLastLine, caretRowEdges, historyStep, NOT_BROWSING, sameDraft, type DraftSnapshot, type HistoryBrowse,
} from '../../../../src/renderer/src/lib/historyBrowse';

const entry = (text: string, attachments?: PromptAttachment[]): PromptHistoryEntry => ({
  text, ...(attachments ? { attachments } : {}), projectId: 'proj-harbor', conversationId: 'conv-carer-home', at: 1,
});
const CHIP: PromptAttachment = { path: 'src/screens/CarerHome.tsx', kind: 'file' };
const ENTRIES = [entry('Run the snapshot tests'), entry('Fix the header spacing', [CHIP]), entry('/compact')];   // newest first
const draft = (text: string, attachments: PromptAttachment[] = []): DraftSnapshot => ({ text, attachments });

/** Steps through `keys` from `start`, returning what the composer showed after each. */
function walk(keys: ('older' | 'newer')[], start: DraftSnapshot, edit?: (i: number, shown: DraftSnapshot) => DraftSnapshot) {
  let browse: HistoryBrowse = NOT_BROWSING;
  let current = start;
  return keys.map((k, i) => {
    const step = historyStep(ENTRIES, browse, current, k);
    if (!step) return undefined;
    browse = step.browse;
    current = edit ? edit(i, step.show) : step.show;
    return { text: step.show.text, attachments: step.show.attachments, caret: step.caret, index: browse.index };
  });
}

describe('historyStep', () => {
  it('↑ from the draft shows the newest message with the caret at the end; the draft is saved only when it has content', () => {
    expect(historyStep(ENTRIES, NOT_BROWSING, draft('half typed'), 'older')).toEqual({
      browse: { index: 0, saved: draft('half typed'), edits: {} }, show: draft('Run the snapshot tests'), caret: 'end',
    });
    expect(historyStep(ENTRIES, NOT_BROWSING, draft('  \n'), 'older')!.browse).toEqual({ index: 0, edits: {} });
    expect(historyStep(ENTRIES, NOT_BROWSING, draft('', [CHIP]), 'older')!.browse.saved).toEqual(draft('', [CHIP]));   // chips alone count
  });

  it('↑ walks older (chips come back) and stops at the oldest; ↓ walks newer with the caret at the start, then brings the draft back', () => {
    expect(walk(['older', 'older', 'older', 'older', 'newer', 'newer', 'newer', 'newer'], draft('half typed'))).toEqual([
      { text: 'Run the snapshot tests', attachments: [], caret: 'end', index: 0 },
      { text: 'Fix the header spacing', attachments: [CHIP], caret: 'end', index: 1 },
      { text: '/compact', attachments: [], caret: 'end', index: 2 },
      undefined,                                                                            // nothing older
      { text: 'Fix the header spacing', attachments: [CHIP], caret: 'start', index: 1 },
      { text: 'Run the snapshot tests', attachments: [], caret: 'start', index: 0 },
      { text: 'half typed', attachments: [], caret: 'start', index: -1 },                  // the draft is back
      undefined,                                                                            // not browsing: ↓ is the caret's
    ]);
    expect(walk(['older', 'newer'], draft(''))[1]).toEqual({ text: '', attachments: [], caret: 'start', index: -1 });
  });

  it('edits made to a recalled message are remembered while browsing; changing one back forgets the edit', () => {
    const shown = walk(['older', 'older', 'newer', 'older', 'newer'], draft('half typed'), (i, show) => (i === 0 ? draft(`${show.text} again`) : show));
    expect(shown.map((s) => s?.text)).toEqual(['Run the snapshot tests', 'Fix the header spacing', 'Run the snapshot tests again', 'Fix the header spacing', 'Run the snapshot tests again']);

    const edited = historyStep(ENTRIES, { index: 0, edits: { 0: draft('Run the snapshot tests again') } }, draft('Run the snapshot tests'), 'older')!;
    expect(edited.browse.edits).toEqual({});
    const chipsRemoved = historyStep(ENTRIES, { index: 1, edits: {} }, draft('Fix the header spacing'), 'newer')!;
    expect(chipsRemoved.browse.edits).toEqual({ 1: draft('Fix the header spacing') });   // same text without its chip is an edit
  });

  it('no history: ↑ steps nowhere', () => {
    expect(historyStep([], NOT_BROWSING, draft('half typed'), 'older')).toBeUndefined();
    expect(sameDraft(draft('a', [CHIP]), draft('a', [{ ...CHIP }]))).toBe(true);
    expect(sameDraft(draft('a', [CHIP]), draft('a', [{ ...CHIP, kind: 'image' }]))).toBe(false);
  });
});

describe('caret rows', () => {
  afterEach(() => vi.restoreAllMocks());

  it('first / last line: no line break before / after the caret', () => {
    expect(caretOnFirstLine('Run the tests', 5)).toBe(true);
    expect(caretOnFirstLine('first\nsecond', 5)).toBe(true);
    expect(caretOnFirstLine('first\nsecond', 6)).toBe(false);
    expect(caretOnLastLine('first\nsecond', 6)).toBe(true);
    expect(caretOnLastLine('first\nsecond', 5)).toBe(false);
    expect(caretOnLastLine('', 0)).toBe(true);
  });

  it('caretRowEdges measures soft-wrapped rows on a hidden copy (and leaves nothing behind)', () => {
    // A fake layout: 10 characters per 20 px row. A marker's top is the row of the text before it.
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      let before = 0;
      for (let n = this.previousSibling; n; n = n.previousSibling) before += (n.textContent ?? '').replace(/​/g, '').length;
      return Math.floor(before / 10) * 20;
    });
    const el = document.createElement('textarea');
    el.style.lineHeight = '20px';
    document.body.appendChild(el);
    el.value = 'a paragraph long enough to wrap onto three rows';   // 47 characters: rows 0–4
    const at = (caret: number) => {
      el.setSelectionRange(caret, caret);
      return caretRowEdges(el);
    };
    expect(at(4)).toEqual({ first: true, last: false });
    expect(at(25)).toEqual({ first: false, last: false });
    expect(at(45)).toEqual({ first: false, last: true });
    el.value = 'short';
    expect(at(5)).toEqual({ first: true, last: true });
    expect(document.body.children).toHaveLength(1);
    el.remove();
  });
});
