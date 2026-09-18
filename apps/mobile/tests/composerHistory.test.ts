// Prompt history as a phone shows it: a list, not a walk (ARCHITECTURE §5.18).

import { describe, expect, it } from 'vitest';

import type { PromptHistoryEntry } from '@shared/models';

import { historyDraft, historyRows, recordedPrompt } from '@mobile/composer/history';

const entry = (o: Partial<PromptHistoryEntry> & { text: string }): PromptHistoryEntry => ({
  projectId: 'p-harbor',
  conversationId: 'c1',
  at: 1_000,
  ...o,
});

describe('historyRows', () => {
  it('keeps the order the Mac sent — this session first, then the project — and labels which is which', () => {
    const rows = historyRows(
      [
        entry({ text: 'Fix the header', at: 3_000 }),
        entry({ text: 'Run the tests', at: 2_000 }),
        entry({ text: 'Rename the column', conversationId: 'c2', at: 9_000 }),
      ],
      'c1',
    );
    expect(rows.map((r) => r.text)).toEqual(['Fix the header', 'Run the tests', 'Rename the column']);
    expect(rows.map((r) => r.scope)).toEqual(['session', 'session', 'project']);
  });

  it('drops a repeat anywhere in the list, not only next to its twin', () => {
    const rows = historyRows(
      [entry({ text: 'Run the tests' }), entry({ text: 'Fix the header' }), entry({ text: 'Run the tests', conversationId: 'c2' })],
      'c1',
    );
    expect(rows.map((r) => r.text)).toEqual(['Run the tests', 'Fix the header']);
  });

  it('treats a different chip list as a different message', () => {
    const rows = historyRows(
      [
        entry({ text: 'Fix the header' }),
        entry({ text: 'Fix the header', attachments: [{ path: 'src/Header.tsx', kind: 'file' }] }),
      ],
      'c1',
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]!.attachments).toEqual([{ path: 'src/Header.tsx', kind: 'file' }]);
  });

  it('drops blank entries: one could only ever restore an empty draft', () => {
    expect(historyRows([entry({ text: '   ' }), entry({ text: '' })], 'c1')).toEqual([]);
  });

  it('trims what it shows, so a trailing newline is not a blank last line on a six-row list', () => {
    expect(historyRows([entry({ text: 'Fix the header\n\n' })], 'c1')[0]!.text).toBe('Fix the header');
  });
});

describe('historyDraft', () => {
  it('copies the chips, so editing the restored draft cannot mutate the cached history', () => {
    const rows = historyRows([entry({ text: 'Fix it', attachments: [{ path: 'src/a.ts', kind: 'file' }] })], 'c1');
    const draft = historyDraft(rows[0]!);
    draft.attachments[0]!.path = '/elsewhere';
    expect(rows[0]!.attachments![0]!.path).toBe('src/a.ts');
  });
});

describe('recordedPrompt', () => {
  it('records the message as sent: trimmed, and without an attachments key when there are none', () => {
    expect(recordedPrompt('  Fix the header  ', [])).toEqual({ text: 'Fix the header' });
    expect(recordedPrompt('Fix it', [{ path: 'src/a.ts', kind: 'file' }])).toEqual({
      text: 'Fix it',
      attachments: [{ path: 'src/a.ts', kind: 'file' }],
    });
  });
});
