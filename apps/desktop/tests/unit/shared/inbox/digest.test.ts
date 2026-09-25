// What an inbox item carries from its session's transcript (@shared/inbox/digest): the last thing Claude said, and the tool calls of
// "In this session". Both clients read them, the Mac from its session store and the phone from the one open it makes per card.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { digestTools, latestAssistantText } from '@shared/inbox/digest';

const said = (id: string, text: string, o: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem =>
  ({ kind: 'assistant_text', id, text, ts: 1, segmentIndex: 0, ...o });
const call = (id: string, name: string, o: Partial<Extract<ChatItem, { kind: 'tool_use' }>> = {}): ChatItem =>
  ({ kind: 'tool_use', id, toolUseId: `tu_${id}`, name, input: {}, status: 'done', ts: 1, segmentIndex: 0, ...o });

describe('the inbox digest', () => {
  it('the newest non-empty text; top level only skips what an agent said', () => {
    const items = [said('a', 'The layout pass is in.'), said('b', 'Agent: reading the tests.', { parentToolUseId: 'tu_task' }), said('c', '   ')];
    expect(latestAssistantText(items)).toBe('Agent: reading the tests.');
    expect(latestAssistantText(items, { topLevelOnly: true })).toBe('The layout pass is in.');
    expect(latestAssistantText(undefined)).toBe('');
    expect(latestAssistantText([])).toBe('');
  });

  it('top-level calls, oldest first, without task bookkeeping, agents\' own calls, or the call being asked about', () => {
    const items = [
      call('read', 'Read'), said('x', 'Reading.'), call('todo', 'TodoWrite'), call('inner', 'Grep', { parentToolUseId: 'tu_task' }),
      call('edit', 'Edit'), call('asked', 'Bash'),
    ];
    expect(digestTools(items, 'tu_asked').map((t) => t.id)).toEqual(['read', 'edit']);
    expect(digestTools(items).map((t) => t.id)).toEqual(['read', 'edit', 'asked']);
  });
});
