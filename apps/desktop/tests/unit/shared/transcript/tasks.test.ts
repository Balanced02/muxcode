import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolResultView } from '@shared/chat';
import { tasksFromItems } from '@shared/transcript/tasks';
import { itemsFromRecords } from '@shared/transcript/reducer';
import { assistantRecord, toolUse, userRecord } from './frames';

let seq = 0;
function tool(name: string, input: unknown, o: { status?: 'running' | 'done' | 'error' | 'denied'; result?: ToolResultView; parent?: string } = {}): ChatItem {
  seq++;
  return {
    kind: 'tool_use', id: `m${seq}:0`, toolUseId: `toolu_${seq}`, name, input, status: o.status ?? 'done', ts: seq, segmentIndex: 0,
    ...(o.result ? { result: o.result } : {}), ...(o.parent ? { parentToolUseId: o.parent } : {}),
  };
}
const created = (id: string, subject: string) => ({ text: `Task #${id} created successfully: ${subject}`, isError: false, structured: { task: { id, subject } } });

describe('tasksFromItems: TodoWrite', () => {
  it('returns the latest TodoWrite todos with 1-based ids', () => {
    const items = [
      tool('TodoWrite', { todos: [{ content: 'Old', status: 'pending', activeForm: 'Doing old' }] }),
      { kind: 'assistant_text', id: 'a', text: 'ok', ts: 0, segmentIndex: 0 } as ChatItem,
      tool('TodoWrite', { todos: [
        { content: 'Extract Avatar component from ShiftCard', activeForm: 'Extracting Avatar component', status: 'completed' },
        { content: 'Fix carer home header overlap', activeForm: 'Fixing carer home header overlap', status: 'in_progress' },
        { content: 'Update CarerHome snapshot tests', status: 'bogus' },
        { status: 'pending' },
      ] }),
    ];
    expect(tasksFromItems(items)).toEqual([
      { id: '1', content: 'Extract Avatar component from ShiftCard', activeForm: 'Extracting Avatar component', status: 'completed' },
      { id: '2', content: 'Fix carer home header overlap', activeForm: 'Fixing carer home header overlap', status: 'in_progress' },
      { id: '3', content: 'Update CarerHome snapshot tests', status: 'pending' },
    ]);
  });

  it('keeps explicit todo ids, and ignores subagent, failed and denied calls', () => {
    const items = [
      tool('TodoWrite', { todos: [{ id: 'a', content: 'Main task', status: 'in_progress' }, { id: 7, content: 'Second', status: 'pending' }] }),
      tool('TodoWrite', { todos: [{ content: 'Subagent todo', status: 'pending' }] }, { parent: 'toolu_task' }),
      tool('TodoWrite', { todos: [{ content: 'Rejected', status: 'pending' }] }, { status: 'denied' }),
      tool('TodoWrite', { todos: [{ content: 'Errored', status: 'pending' }] }, { status: 'error' }),
      tool('TodoWrite', { notTodos: true }),
    ];
    expect(tasksFromItems(items)).toEqual([
      { id: 'a', content: 'Main task', status: 'in_progress' },
      { id: '7', content: 'Second', status: 'pending' },
    ]);
  });

  it('includes a running (not yet answered) TodoWrite so the checklist updates immediately', () => {
    expect(tasksFromItems([tool('TodoWrite', { todos: [{ content: 'Now', status: 'in_progress' }] }, { status: 'running' })])).toEqual([
      { id: '1', content: 'Now', status: 'in_progress' },
    ]);
  });

  it('keeps ids unique when todos repeat or mix explicit and positional ids, and an empty list clears the checklist', () => {
    const items = [tool('TodoWrite', { todos: [
      { id: '2', content: 'A', status: 'completed' }, { id: '2', content: 'B', status: 'in_progress' }, { content: 'C', status: 'pending' },
      { id: 3, content: 'D', status: 'pending' },
    ] })];
    const tasks = tasksFromItems(items);
    expect(tasks.map((t) => t.id)).toEqual(['2', '2-2', '3', '4']);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
    expect(tasks.map((t) => t.status)).toEqual(['completed', 'in_progress', 'pending', 'pending']);
    expect(tasksFromItems([...items, tool('TodoWrite', { todos: [] })])).toEqual([]);
  });

  it('[] when there are no task tools', () => {
    expect(tasksFromItems([])).toEqual([]);
    expect(tasksFromItems([tool('Bash', { command: 'ls' })])).toEqual([]);
  });
});

describe('tasksFromItems: TaskCreate / TaskUpdate fold', () => {
  it('folds creates and updates in order, taking ids from the structured result', () => {
    const items = [
      tool('TaskCreate', { subject: 'Extract Avatar component', description: 'From ShiftCard', activeForm: 'Extracting Avatar component' }, { result: created('1', 'Extract Avatar component') }),
      tool('TaskCreate', { subject: 'Fix header overlap', description: '…' }, { result: created('2', 'Fix header overlap') }),
      tool('TaskCreate', { subject: 'Remove me', description: '…' }, { result: created('3', 'Remove me') }),
      tool('TaskUpdate', { taskId: '1', status: 'in_progress' }),
      tool('TaskUpdate', { taskId: '1', status: 'completed' }),
      tool('TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'Fix carer home header overlap', activeForm: 'Fixing header' }),
      tool('TaskUpdate', { taskId: '3', status: 'deleted' }),
      tool('TaskUpdate', { taskId: '2', owner: 'agent' }),
      tool('TaskUpdate', { taskId: '99', status: 'completed' }),                                  // never created: ignored
      tool('TaskOutput', { task_id: 'b1', block: true, timeout: 1000 }),                        // background tasks are not checklist items
    ];
    expect(tasksFromItems(items)).toEqual([
      { id: '1', content: 'Extract Avatar component', activeForm: 'Extracting Avatar component', status: 'completed' },
      { id: '2', content: 'Fix carer home header overlap', activeForm: 'Fixing header', status: 'in_progress' },
    ]);
  });

  it('falls back to "Task #n" in the result text, then to the next number; failed updates are skipped', () => {
    const items = [
      tool('TaskCreate', { subject: 'A' }, { result: { text: 'Task #4 created successfully: A', isError: false } }),
      tool('TaskCreate', { subject: 'B' }, { status: 'running' }),
      tool('TaskUpdate', { task_id: 5, status: 'completed' }),
      tool('TaskUpdate', { taskId: '4', status: 'completed' }, { result: { text: 'no', isError: false, structured: { success: false, taskId: '4', updatedFields: [] } } }),
      tool('TaskCreate', { description: 'no subject' }),
    ];
    expect(tasksFromItems(items)).toEqual([
      { id: '4', content: 'A', status: 'pending' },
      { id: '5', content: 'B', status: 'completed' },
    ]);
  });

  it('the most recent task tool decides between TodoWrite and the Task tools', () => {
    const todo = tool('TodoWrite', { todos: [{ content: 'Todo item', status: 'pending' }] });
    const create = tool('TaskCreate', { subject: 'Task item' }, { result: created('1', 'Task item') });
    expect(tasksFromItems([todo, create])).toEqual([{ id: '1', content: 'Task item', status: 'pending' }]);
    expect(tasksFromItems([create, todo])).toEqual([{ id: '1', content: 'Todo item', status: 'pending' }]);
  });

  it('works end to end from JSONL records (TaskCreate structured result {task: {id, subject}})', () => {
    const items = itemsFromRecords([
      assistantRecord('m1', [toolUse('toolu_c1', 'TaskCreate', { subject: 'Update snapshot tests', description: 'CarerHome', activeForm: 'Updating snapshot tests' })]),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_c1', content: 'Task #1 created successfully: Update snapshot tests' }],
        { extra: { toolUseResult: { task: { id: '1', subject: 'Update snapshot tests' } } } }),
      assistantRecord('m2', [toolUse('toolu_u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' })]),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_u1', content: 'Updated task #1 status' }],
        { extra: { toolUseResult: { success: true, taskId: '1', updatedFields: ['status'], statusChange: { from: 'pending', to: 'in_progress' } } } }),
    ], { segmentIndex: 0 });
    expect(tasksFromItems(items)).toEqual([{ id: '1', content: 'Update snapshot tests', activeForm: 'Updating snapshot tests', status: 'in_progress' }]);
  });
});
