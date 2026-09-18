// The item-to-row mapping: the desktop's grouping, flattened, with rows that keep their identity across a streaming flush.

import { beforeEach, describe, expect, it } from 'vitest';

import type { ChatItem } from '@shared/chat';

import { buildRows, rowType, sameRow, streamingInterval, type TranscriptRow } from '@mobile/session/rows';

import { assistant, limit, note, resetIds, result, thinking, tool, turnResult, user } from './fixtures';

beforeEach(resetIds);

const kinds = (rows: readonly TranscriptRow[]) => rows.map((r) => r.kind);

describe('buildRows', () => {
  it('flattens a turn into one row per part, in transcript order', () => {
    const items: ChatItem[] = [
      user('Fix the availability sync'),
      thinking('The bug is in the reducer'),
      assistant('Reading the file first.'),
      tool('Read', { file_path: '/Users/alex/Projects/harbor/src/sync.ts' }, { result: result('142 lines') }),
      tool('Bash', { command: 'npm test' }, { result: result('ok\n2 passed') }),
      assistant('Two tests pass.'),
      turnResult(),
    ];
    expect(kinds(buildRows(items))).toEqual(['user', 'thinking', 'text', 'tools', 'bash', 'text', 'turn']);
  });

  it('marks only the first row of an assistant turn, so one Claude mark is drawn per turn', () => {
    const rows = buildRows([user('hi'), assistant('one'), assistant('two'), turnResult(), user('again'), assistant('three')]);
    expect(rows.filter((r) => r.turnStart).map((r) => r.kind)).toEqual(['text', 'text']);
    expect(rows[1]!.turnStart).toBe(true);
    expect(rows[2]!.turnStart).toBeUndefined();
  });

  it('gives an edit its diff row and screenshots their own row', () => {
    const shot = { src: 'muxblob://'.concat('a'.repeat(64)), mediaType: 'image/png' };
    const items: ChatItem[] = [
      tool('Edit', { file_path: 'src/sync.ts', old_string: 'a', new_string: 'b' }, { result: result('ok') }),
      tool('mcp__chrome__computer', { action: 'screenshot' }, { result: result('', { images: [shot] }) }),
    ];
    // The card first, then the images that belong to a call in it, then the diff part the grouping already produced.
    expect(kinds(buildRows(items))).toEqual(['tools', 'images', 'diff']);
  });

  it('keeps the earlier-history row only when the Mac said there is more', () => {
    expect(kinds(buildRows([user('hi')]))).toEqual(['user']);
    expect(kinds(buildRows([user('hi')], { earlier: { count: 312, messages: 40, taskItems: [] } }))).toEqual(['earlier', 'user']);
    expect(kinds(buildRows([user('hi')], { earlier: { count: 0, messages: 0, taskItems: [] } }))).toEqual(['user']);
  });

  it('carries a limit item and the CLI text the card stands in for', () => {
    const rows = buildRows([note("You've hit your session limit", 'error'), limit()]);
    expect(kinds(rows)).toEqual(['limit']);
    const row = rows[0]!;
    expect(row.kind === 'limit' && row.cliText).toBe("You've hit your session limit");
  });

  it('types every row by kind, which is what FlashList recycles on', () => {
    for (const row of buildRows([user('hi'), assistant('there'), turnResult()])) {
      expect(rowType(row)).toBe(row.kind);
    }
  });
});

describe('row reuse', () => {
  it('hands back the same object for every row whose items did not change', () => {
    const items: ChatItem[] = [user('Fix it'), assistant('Working…', { streaming: true }), tool('Read', { file_path: 'a.ts' })];
    const first = buildRows(items);

    // One streaming flush: the text item is replaced, everything else is the identical object.
    const streamed = items[1] as Extract<ChatItem, { kind: 'assistant_text' }>;
    const grown: ChatItem[] = [items[0]!, { ...streamed, text: 'Working on it…' }, items[2]!];
    const second = buildRows(grown, { previous: first });

    expect(second[0]).toBe(first[0]);
    expect(second[2]).toBe(first[2]);
    expect(second[1]).not.toBe(first[1]);
  });

  it('reuses by key, so a retraction above a row does not invalidate it', () => {
    const first = user('one');
    const retracted = user('two');
    const text = assistant('three');
    const keep = tool('Read', { file_path: 'a.ts' });
    const before = buildRows([first, retracted, text, keep]);
    const after = buildRows([first, text, keep], { previous: before });
    expect(after.find((r) => r.kind === 'tools')).toBe(before.find((r) => r.kind === 'tools'));
    expect(after.find((r) => r.kind === 'text')).toBe(before.find((r) => r.kind === 'text'));
    expect(after.map((r) => r.kind)).toEqual(['user', 'text', 'tools']);
  });

  it('does redraw a row that became the start of its turn, because it now draws the mark', () => {
    const text = assistant('one');
    const call = tool('Read', { file_path: 'a.ts' });
    const before = buildRows([text, call]);
    const after = buildRows([call], { previous: before });
    expect(after[0]!.turnStart).toBe(true);
    expect(after[0]).not.toBe(before.find((r) => r.kind === 'tools'));
  });

  it('notices a subagent that gained a child, and one that did not', () => {
    const agent = tool('Task', { description: 'Review the diff' });
    const child = tool('Read', { file_path: 'b.ts' }, { parentToolUseId: agent.toolUseId });
    const before = buildRows([agent]);
    expect(buildRows([agent], { previous: before })[0]).toBe(before[0]);
    expect(buildRows([agent, child], { previous: before })[0]).not.toBe(before[0]);
  });

  it('compares the turn mark too, so a row that became a turn start is redrawn', () => {
    const a = assistant('one');
    const rows = buildRows([a]);
    expect(sameRow(rows[0]!, { ...rows[0]!, turnStart: undefined } as TranscriptRow)).toBe(false);
  });
});

describe('streamingInterval', () => {
  it('updates a short reply every frame and a very long one a few times a second', () => {
    expect(streamingInterval(0)).toBe(33);
    expect(streamingInterval(1_000)).toBe(33);
    expect(streamingInterval(40_000)).toBe(250);
    // Monotonic: a reply never refreshes more often as it grows.
    expect(streamingInterval(9_000)).toBeGreaterThanOrEqual(streamingInterval(6_000));
  });
});
