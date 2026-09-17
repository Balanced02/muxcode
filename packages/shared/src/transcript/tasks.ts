// Task checklist from transcript items (docs/ARCHITECTURE.md §3 derived views, DESIGN §4 "Task checklist"). Pure and deterministic.

import type { ChatItem } from '../chat';
import type { TaskItem } from '../models';

type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
type Obj = Record<string, unknown>;

const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate']);

/**
 * Latest task state of a conversation. Whichever task tool ran last decides the source:
 * - `TodoWrite`: its input `todos[]` ({content, activeForm?, status}); id = the todo's own `id`, else its 1-based position.
 * - `TaskCreate` / `TaskUpdate` (newer CLIs): the fold of every such tool_use input in order. TaskCreate `{subject, description?,
 *   activeForm?}` takes its id from the structured result `{task: {id}}`, else "Task #3" in the result text, else the next number;
 *   TaskUpdate `{taskId, status?, subject?, activeForm?}` patches it, and status `deleted` removes it.
 * Subagent items (parentToolUseId set) and tool calls that failed or were denied are ignored. [] when none.
 */
export function tasksFromItems(items: ChatItem[]): TaskItem[] {
  const tools = items.filter((it): it is ToolItem =>
    it.kind === 'tool_use' && !it.parentToolUseId && it.status !== 'error' && it.status !== 'denied' && isResultOk(it));
  let last: ToolItem | undefined;
  for (let i = tools.length - 1; i >= 0 && !last; i--) {
    const t = tools[i]!;
    if ((t.name === 'TodoWrite' && isObj(t.input) && Array.isArray(t.input.todos)) || TASK_TOOLS.has(t.name)) last = t;
  }
  if (!last) return [];
  if (last.name === 'TodoWrite') return todosFrom((last.input as Obj).todos as unknown[]);
  return foldTaskTools(tools.filter((t) => TASK_TOOLS.has(t.name)));
}

function todosFrom(todos: unknown[]): TaskItem[] {
  const out: TaskItem[] = [];
  const used = new Set<string>();
  todos.forEach((t, i) => {
    if (!isObj(t) || typeof t.content !== 'string') return;
    // ids key list rows: a repeated or missing todo id falls back to the position (then `<position>-<n>`), so ids stay unique
    let id = idOf(t.id);
    if (id === undefined || used.has(id)) id = String(i + 1);
    for (let n = 2; used.has(id); n++) id = `${i + 1}-${n}`;
    used.add(id);
    const item: TaskItem = { id, content: t.content, status: statusOf(t.status) ?? 'pending' };
    if (typeof t.activeForm === 'string') item.activeForm = t.activeForm;
    out.push(item);
  });
  return out;
}

function foldTaskTools(tools: ToolItem[]): TaskItem[] {
  const tasks = new Map<string, TaskItem>();
  let maxNumericId = 0;
  const noteId = (id: string) => {
    if (/^\d+$/.test(id)) maxNumericId = Math.max(maxNumericId, Number(id));
  };
  for (const t of tools) {
    const input = isObj(t.input) ? t.input : {};
    if (t.name === 'TaskCreate') {
      const subject = text(input.subject) ?? text(input.content) ?? text(input.title);
      if (!subject) continue;
      const structured = t.result?.structured;
      const id = (isObj(structured) && isObj(structured.task) ? idOf(structured.task.id) : undefined)
        ?? /Task #(\d+)/.exec(t.result?.text ?? '')?.[1]
        ?? String(maxNumericId + 1);
      noteId(id);
      const item: TaskItem = { id, content: subject, status: statusOf(input.status) ?? 'pending' };
      if (typeof input.activeForm === 'string') item.activeForm = input.activeForm;
      tasks.set(id, item);
    } else {
      const id = idOf(input.taskId) ?? idOf(input.task_id) ?? idOf(input.id);
      if (!id) continue;
      noteId(id);
      if (input.status === 'deleted') {
        tasks.delete(id);
        continue;
      }
      const prev = tasks.get(id);
      const subject = text(input.subject) ?? text(input.content);
      if (!prev && !subject) continue;          // an update for a task we never saw created
      const next: TaskItem = { ...(prev ?? { id, content: subject!, status: 'pending' as const }) };
      if (subject) next.content = subject;
      if (typeof input.activeForm === 'string') next.activeForm = input.activeForm;
      next.status = statusOf(input.status) ?? next.status;
      tasks.set(id, next);
    }
  }
  return [...tasks.values()];
}

/** A structured result `{success: false}` means the tool did not apply its input. */
function isResultOk(t: ToolItem): boolean {
  const s = t.result?.structured;
  return !(isObj(s) && s.success === false);
}

function statusOf(v: unknown): TaskItem['status'] | undefined {
  return v === 'pending' || v === 'in_progress' || v === 'completed' ? v : undefined;
}

function idOf(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
