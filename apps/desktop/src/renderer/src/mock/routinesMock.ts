// routines.* for the browser mock (ARCHITECTURE §5.17): an in-memory list with one sample routine and its run history (its started run's
// session is MOCK_ROUTINE_CONVERSATION_ID in data.ts). Run now starts a real mock session (conversations.create + send) tagged with the
// routine, like RoutineService; the mock does not watch the clock. Scenarios without Harbor (empty, onboarding) have no sample routine.

import type { MuxApi } from '@shared/ipc';
import { ROUTINE_RUNS_KEPT, nextRunAfter, scheduleError, type Routine, type RoutineRun, type RoutineView } from '@shared/routines';
import type { MockContext } from './context';
import {
  HOUR, MOCK_ACCOUNT_IDS, MOCK_PROJECT_IDS, MOCK_ROUTINE_CONVERSATION_ID, MOCK_ROUTINE_ID, MOCK_ROUTINE_PROMPT, routineRunTitle,
} from './data';

export function createRoutinesMock(ctx: MockContext, conversations: Pick<MuxApi['conversations'], 'create' | 'send'>): MuxApi['routines'] {
  const now = ctx.now();
  const routines: Routine[] = !ctx.projectOf(MOCK_PROJECT_IDS.harbor) ? [] : [
    {
      id: MOCK_ROUTINE_ID, name: 'Morning PR summary', projectId: MOCK_PROJECT_IDS.harbor, accountId: MOCK_ACCOUNT_IDS.work,
      prompt: MOCK_ROUTINE_PROMPT,
      permissionMode: 'default', schedule: { kind: 'weekdays', time: '09:00' }, enabled: true,
      createdAt: now - 10 * 24 * HOUR, updatedAt: now - 10 * 24 * HOUR, lastSlotAt: now - 3 * HOUR,
      runs: [
        { id: 'run-2', at: now - 3 * HOUR, scheduledFor: now - 3 * HOUR, trigger: 'schedule', status: 'started', conversationId: MOCK_ROUTINE_CONVERSATION_ID },
        { id: 'run-1', at: now - 27 * HOUR, trigger: 'catchup', status: 'skipped', reason: 'claude-work is limited · resets 2:00 PM' },
      ],
    },
  ];

  const view = (r: Routine): RoutineView => {
    const next = r.enabled ? nextRunAfter(r.schedule, Math.max(ctx.now(), r.lastSlotAt ?? r.createdAt)) : undefined;
    return { ...r, runs: r.runs.map((x) => ({ ...x })), ...(next !== undefined ? { nextRunAt: next } : {}) };
  };
  const changed = () => ctx.emit({ type: 'routines.changed', routines: routines.map(view) });
  const find = (id: string) => routines.find((r) => r.id === id);

  return {
    list: () => ctx.reply(routines.map(view)),
    create: (input) => {
      const bad = scheduleError(input.schedule);
      if (bad) return ctx.fail(bad);
      if (!input.name.trim() || !input.prompt.trim()) return ctx.fail('A routine needs a name and instructions');
      const at = ctx.now();
      const routine: Routine = { ...input, ...(input.model ? {} : { model: undefined }), id: `routine-${ctx.uuid().slice(0, 8)}`, createdAt: at, updatedAt: at, runs: [] };
      routines.push(routine);
      changed();
      return ctx.reply(view(routine));
    },
    update: (id, patch) => {
      const r = find(id);
      if (!r) return ctx.fail('That routine no longer exists');
      const next: Routine = { ...r, ...patch, updatedAt: ctx.now() };
      const bad = scheduleError(next.schedule);
      if (bad) return ctx.fail(bad);
      if ((patch.schedule && JSON.stringify(patch.schedule) !== JSON.stringify(r.schedule)) || (next.enabled && !r.enabled)) next.lastSlotAt = ctx.now();
      routines[routines.indexOf(r)] = next;
      changed();
      return ctx.reply(view(next));
    },
    remove: (id) => {
      const r = find(id);
      if (r) routines.splice(routines.indexOf(r), 1);
      changed();
      return ctx.reply(undefined);
    },
    runNow: async (id) => {
      const r = find(id);
      if (!r) return ctx.fail('That routine no longer exists');
      const conversation = await conversations.create(r.projectId, {
        accountId: r.accountId, permissionMode: r.permissionMode, title: routineRunTitle(r.name, ctx.now()),
      });
      // SessionManager.create tags a routine's session from RoutineService only (§5.17); the renderer can't, so the mock tags its record.
      const record = ctx.data.conversations.find((c) => c.id === conversation.id);
      if (record) {
        record.routineId = r.id;
        ctx.emit({ type: 'conversation.updated', conversation: record });
        ctx.emitSummaries();
      }
      await conversations.send(conversation.id, r.prompt);
      const run: RoutineRun = { id: ctx.uuid(), at: ctx.now(), trigger: 'manual', status: 'started', conversationId: conversation.id };
      r.runs = [run, ...r.runs].slice(0, ROUTINE_RUNS_KEPT);
      changed();
      return ctx.reply(run);
    },
  };
}
