// @vitest-environment jsdom
// Tasks tab (DESIGN §4 task checklist): groups In progress / Pending / Completed from the latest task state.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { TaskItem } from '@shared/models';
import { tasksFromItems } from '@shared/transcript/tasks';
import { TasksTab, groupTasks } from '../../../../src/renderer/src/components/session/tasks/TasksTab';
import { installDomShims, tool } from './fixtures';

beforeAll(installDomShims);
afterEach(cleanup);

const tasks: TaskItem[] = [
  { id: '1', content: 'Extract Avatar component from ShiftCard', status: 'completed' },
  { id: '2', content: 'Fix carer home header overlap', activeForm: 'Fixing carer home header overlap', status: 'in_progress' },
  { id: '3', content: 'Update CarerHome snapshot tests', status: 'pending' },
  { id: '4', content: 'Add compact breakpoint to theme/spacing', status: 'completed' },
];

describe('tasks grouping', () => {
  it('orders groups In progress, Pending, Completed, keeps list order and drops empty groups', () => {
    expect(groupTasks(tasks).map((g) => [g.label, g.tasks.map((t) => t.id)])).toEqual([
      ['In progress', ['2']], ['Pending', ['3']], ['Completed', ['1', '4']],
    ]);
    expect(groupTasks(tasks.filter((t) => t.status === 'completed')).map((g) => g.label)).toEqual(['Completed']);
    expect(groupTasks([])).toEqual([]);
  });

  it('renders the groups with counts, the active form for the running task, and progress', () => {
    render(<TasksTab tasks={tasks} />);
    const sections = screen.getAllByRole('region');
    expect(sections.map((s) => s.getAttribute('data-group'))).toEqual(['in_progress', 'pending', 'completed']);
    expect(within(sections[0]!).getByText('Fixing carer home header overlap')).toBeTruthy();
    expect(within(sections[0]!).getByText('in progress')).toBeTruthy();
    expect(within(sections[2]!).getAllByRole('listitem').map((li) => li.getAttribute('data-status'))).toEqual(['completed', 'completed']);
    expect(screen.getByText('2 of 4 completed')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  });

  it('uses the latest TodoWrite state only', () => {
    const items: ChatItem[] = [
      tool('a', 'TodoWrite', { todos: [{ content: 'Old', status: 'pending' }] }),
      tool('b', 'TodoWrite', { todos: [{ content: 'New', status: 'in_progress' }, { content: 'Next', status: 'pending' }] }),
    ];
    render(<TasksTab tasks={tasksFromItems(items)} />);
    expect(screen.queryByText('Old')).toBeNull();
    expect(groupTasks(tasksFromItems(items)).map((g) => g.label)).toEqual(['In progress', 'Pending']);
  });

  it('has empty and loading states', () => {
    const { rerender } = render(<TasksTab tasks={[]} />);
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    rerender(<TasksTab tasks={[]} loading />);
    expect(screen.getByLabelText('Loading tasks').getAttribute('aria-busy')).toBe('true');
  });
});
