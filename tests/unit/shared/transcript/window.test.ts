// History windows (src/shared/transcript/window.ts) and lastTurnMadeEdits (mission.ts). Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { lastTurnMadeEdits } from '@shared/transcript/mission';
import { tasksFromItems } from '@shared/transcript/tasks';
import { HISTORY_PAGE_ITEMS, countMessages, earlierHistory, historyWindow, taskSeed } from '@shared/transcript/window';

type Tool = Extract<ChatItem, { kind: 'tool_use' }>;
let ts = 0;
const user = (id: string, o: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text: id, ts: ++ts, segmentIndex: 0, ...o });
const say = (id: string, parentToolUseId: string | null = null): ChatItem => ({ kind: 'assistant_text', id, text: id, ts: ++ts, segmentIndex: 0, parentToolUseId });
const tool = (id: string, name: string, input: unknown = {}, o: Partial<Tool> = {}): Tool =>
  ({ kind: 'tool_use', id, toolUseId: `toolu_${id}`, name, input, status: 'done', ts: ++ts, segmentIndex: 0, ...o });

/** `turns` turns of: user, text, tool call. */
function conversation(turns: number): ChatItem[] {
  const out: ChatItem[] = [];
  for (let t = 0; t < turns; t++) out.push(user(`u${t}`), say(`a${t}`), tool(`t${t}`, 'Read'));
  return out;
}

describe('historyWindow', () => {
  it('returns everything without an earlier part when it fits', () => {
    const items = conversation(3);
    expect(historyWindow(items, items.length, 50)).toEqual({ items, earlier: undefined });
    expect(historyWindow([], 0)).toEqual({ items: [], earlier: undefined });
    expect(HISTORY_PAGE_ITEMS).toBe(300);
  });

  it('pages back from the end to the start at a turn boundary, and the pages add up to the whole conversation', () => {
    const items = conversation(40);                     // 120 items
    const first = historyWindow(items, items.length, 20);
    expect(first.items[0]!.kind).toBe('user');           // cut moved back to the turn's user message (within a quarter page)
    expect(first.items.length).toBeLessThanOrEqual(20 + 5);
    expect(first.earlier).toEqual({ count: items.length - first.items.length, messages: countMessages(items, items.length - first.items.length), taskItems: [] });
    const pages = [first.items];
    let earlier = first.earlier;
    while (earlier) {
      const page = historyWindow(items, earlier.count, 20);
      pages.unshift(page.items);
      earlier = page.earlier;
    }
    expect(pages.flat()).toEqual(items);
  });

  it('never separates subagent items from their (nested) tool card', () => {
    const items: ChatItem[] = [user('u0'), say('a0')];
    items.push(tool('agent', 'Task', { description: 'Review' }));
    for (let i = 0; i < 10; i++) items.push(say(`sub${i}`, 'toolu_agent'));
    items.push(tool('nested', 'Task', {}, { parentToolUseId: 'toolu_agent' }));
    for (let i = 0; i < 10; i++) items.push(say(`deep${i}`, 'toolu_nested'));
    items.push(say('done'));
    const page = historyWindow(items, items.length, 5);
    const onPage = new Set(page.items.flatMap((i) => (i.kind === 'tool_use' ? [i.toolUseId] : [])));
    for (const it of page.items) {
      const parent = 'parentToolUseId' in it ? it.parentToolUseId : null;
      if (parent) expect(onPage.has(parent), it.id).toBe(true);
    }
    expect(page.items[0]!.id).toBe('agent');             // pulled back to the outer agent card (its turn start is too far back)
    expect(historyWindow(items, items.length, 8).items[0]!.id).toBe('u0');   // within a quarter page: the page starts at the turn
  });

  it('earlier.taskItems reproduce the task state of the whole conversation with any later page', () => {
    const items: ChatItem[] = [user('u0'),
      tool('w1', 'TodoWrite', { todos: [{ content: 'old', status: 'pending' }] }),
      tool('c1', 'TaskCreate', { subject: 'Ship it' }, { result: { text: 'Task #1 created', isError: false } }),
      tool('w2', 'TodoWrite', { todos: [{ content: 'Plan', status: 'completed' }, { content: 'Build', status: 'in_progress' }] }),
      tool('sub', 'TaskCreate', { subject: 'subagent task' }, { parentToolUseId: 'toolu_x' }),
      ...conversation(10),
      tool('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }),
      say('end')];
    for (let end = 1; end <= items.length; end++) {
      const seed = taskSeed(items, end);
      expect(tasksFromItems([...seed, ...items.slice(end)]), `end ${end}`).toEqual(tasksFromItems(items));
    }
    expect(taskSeed(items, 5).map((i) => i.id)).toEqual(['c1', 'w2']);
    expect(earlierHistory(items, 0)).toBeUndefined();
  });

  it('counts human prompts and top-level assistant texts (not synthetic prompts or subagent text)', () => {
    const items = [user('u'), user('c', { synthetic: true }), say('a'), say('s', 'toolu_x'), tool('t', 'Bash')];
    expect(countMessages(items)).toBe(2);
    expect(countMessages(items, 1)).toBe(1);
  });
});

describe('lastTurnMadeEdits', () => {
  it('looks at the tool calls after the newest user message only', () => {
    expect(lastTurnMadeEdits([])).toBe(false);
    expect(lastTurnMadeEdits([user('u0'), tool('e', 'Edit'), say('a')])).toBe(true);
    expect(lastTurnMadeEdits([user('u0'), tool('e', 'Edit'), say('a'), user('u1'), say('b')])).toBe(false);   // a later question turn
    expect(lastTurnMadeEdits([user('u0'), tool('w', 'Write'), user('u1', { synthetic: true }), say('b')])).toBe(false);
    for (const name of ['Write', 'MultiEdit', 'NotebookEdit']) expect(lastTurnMadeEdits([user('u'), tool('x', name)]), name).toBe(true);
    expect(lastTurnMadeEdits([user('u'), tool('r', 'Read'), tool('g', 'Grep')])).toBe(false);
    expect(lastTurnMadeEdits([user('u'), tool('sub', 'Edit', {}, { parentToolUseId: 'toolu_agent' })])).toBe(true);   // a subagent's edit counts
  });

  it('ignores denied, failed and running edits; a Bash command that ran counts even when it failed', () => {
    expect(lastTurnMadeEdits([user('u'), tool('e', 'Edit', {}, { status: 'denied' })])).toBe(false);
    expect(lastTurnMadeEdits([user('u'), tool('e', 'Edit', {}, { status: 'error' })])).toBe(false);
    expect(lastTurnMadeEdits([user('u'), tool('e', 'Write', {}, { status: 'running' })])).toBe(false);
    expect(lastTurnMadeEdits([user('u'), tool('b', 'Bash', {}, { status: 'error', result: { text: 'exit 1', isError: true } })])).toBe(true);
    expect(lastTurnMadeEdits([user('u'), tool('b', 'Bash', {}, { status: 'error', result: { text: '<tool_use_error>InputValidationError</tool_use_error>', isError: true } })])).toBe(false);
    expect(lastTurnMadeEdits([user('u'), tool('b', 'Bash', {}, { status: 'denied' })])).toBe(false);
  });
});
