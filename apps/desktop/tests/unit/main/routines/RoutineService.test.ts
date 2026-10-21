// RoutineService (ARCHITECTURE §5.17, TF 5.11): validation, the clock check (on-time run, one catch-up, dropped old slots, never twice),
// skip reasons (account limited / disconnected, project removed, previous run still going), Run now, edits that restart the schedule,
// persistence and events, and every run's session tagged with its routine. A fake clock and fake sessions; a real JsonStore in a temp dir.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateConversationOptions } from '@shared/ipc';
import type { Account, AccountUsageState, Conversation, LiveSessionState, Project } from '@shared/models';
import type { RoutineInput, RoutineView } from '@shared/routines';
import { GROK_SESSIONS_UNAVAILABLE } from '@shared/providers';
import { RoutineService, type RoutinesFile } from '../../../../src/main/routines/RoutineService';
import type { SessionNotification } from '../../../../src/main/sessions/notifier';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

const at = (month: number, day: number, h = 0, m = 0, s = 0) => new Date(2026, month - 1, day, h, m, s).getTime();   // 2026-09-17 is a Thursday

const project: Project = { id: 'proj-harbor', name: 'harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 } as Project;
const account = (o: Partial<Account> = {}): Account => ({
  id: 'acc-work', alias: 'claude-work', color: '#D97757', configDir: '/Users/alex/.claude-work', origins: [], appOwned: false, identity: {},
  kind: 'organization', status: 'ready', flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
  tierWeight: 1, addedAt: 0, monogram: 'CW', ...o,
});

let dir: string;
let clock: number;
let seq: number;
let accounts: Account[];
let projects: Project[];
let usage: AccountUsageState[];
let live: Map<string, LiveSessionState['phase']>;
let stores: JsonStore<RoutinesFile>[];
let created: { projectId: string; opts: CreateConversationOptions; internal: { routineId: string } }[];
let sent: { id: string; text: string }[];
let failSend: string | undefined;
let activity: { kind: string; text: string }[];
let notified: SessionNotification[];

function service(o: { file?: string } = {}) {
  const store = new JsonStore<RoutinesFile>({ path: o.file ?? path.join(dir, 'routines.json'), defaults: () => ({ version: 1, routines: [] }), debounceMs: 5 });
  stores.push(store);
  return new RoutineService({
    store,
    sessions: {
      create: async (projectId, opts, internal) => {
        created.push({ projectId, opts, internal });
        return { id: `conv-${created.length}`, projectId, title: opts.title ?? '' } as Conversation;
      },
      send: async (id, text) => {
        if (failSend) throw new Error(failSend);
        sent.push({ id, text });
      },
      liveState: (id) => (live.has(id) ? ({ conversationId: id, phase: live.get(id)! } as LiveSessionState) : undefined),
    },
    accounts: () => accounts, projects: () => projects, usage: () => usage,
    activity: { add: (e) => void activity.push({ kind: e.kind, text: e.text }) },
    notifier: (n) => void notified.push(n),
    now: () => clock, newId: () => `id-${++seq}`,
  });
}

const INPUT: RoutineInput = {
  name: 'Morning PR summary', prompt: 'Summarise the pull requests opened since yesterday.', projectId: 'proj-harbor', accountId: 'acc-work',
  permissionMode: 'acceptEdits', schedule: { kind: 'weekdays', time: '09:00' }, enabled: true,
};

beforeEach(() => {
  dir = makeTempDir('muxcode-routines-');
  clock = at(9, 16, 12);   // Wednesday noon
  seq = 0;
  accounts = [account()];
  projects = [project];
  usage = [];
  live = new Map();
  stores = [];
  created = [];
  sent = [];
  failSend = undefined;
  activity = [];
  notified = [];
});
afterEach(async () => {
  for (const s of stores.splice(0)) {
    await s.flush().catch(() => undefined);
    s.dispose();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('RoutineService', () => {
  it('validates input: name, instructions, project, account and schedule', async () => {
    const r = service();
    await r.load();
    await expect(r.create({ ...INPUT, name: '  ' })).rejects.toThrow('A routine needs a name');
    await expect(r.create({ ...INPUT, prompt: '' })).rejects.toThrow('A routine needs instructions');
    await expect(r.create({ ...INPUT, projectId: 'nope' })).rejects.toThrow('Pick a project');
    await expect(r.create({ ...INPUT, accountId: 'nope' })).rejects.toThrow('Pick an account');
    await expect(r.create({ ...INPUT, schedule: { kind: 'cron', expression: '0 9 * * MON' } })).rejects.toThrow(/day of week/);
    const view = await r.create({ ...INPUT, name: '  Morning PR summary ' });
    expect(view).toMatchObject({ name: 'Morning PR summary', enabled: true, runs: [], nextRunAt: at(9, 17, 9) });
  });

  it('runs a routine at its slot as a new session, once; records the run, activity and a notification', async () => {
    const r = service();
    await r.load();
    const changed = vi.fn();
    r.on('changed', changed);
    const { id } = await r.create(INPUT);
    await r.check();
    expect(created).toEqual([]);                                         // not due yet

    clock = at(9, 17, 9, 0, 20);
    await r.check();
    await r.check();                                                     // a second check at the same time does nothing
    expect(created).toEqual([{
      projectId: 'proj-harbor', opts: { accountId: 'acc-work', permissionMode: 'acceptEdits', title: 'Morning PR summary · Sep 17' },
      internal: { routineId: id },                                       // the session is tagged as this routine's run (Runs tab)
    }]);
    expect(sent).toEqual([{ id: 'conv-1', text: INPUT.prompt }]);
    const [view] = r.list();
    expect(view!.runs).toEqual([{ id: expect.any(String), at: clock, trigger: 'schedule', scheduledFor: at(9, 17, 9), status: 'started', conversationId: 'conv-1' }]);
    expect(view!.lastSlotAt).toBe(at(9, 17, 9));
    expect(view!.nextRunAt).toBe(at(9, 18, 9));
    expect(activity).toEqual([{ kind: 'routine_ran', text: 'Ran routine “Morning PR summary” in harbor' }]);
    expect(notified.at(-1)).toMatchObject({ conversationId: 'conv-1', title: 'Routine “Morning PR summary” started', body: 'harbor · claude-work' });
    expect(changed).toHaveBeenCalled();
    expect((changed.mock.calls.at(-1)![0] as RoutineView[])[0]!.runs).toHaveLength(1);
  });

  it('a slot missed while closed runs once as a catch-up; a slot older than 7 days is dropped and recorded as skipped', async () => {
    const file = path.join(dir, 'routines.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, routines: [
      { ...INPUT, id: 'r-daily', createdAt: at(9, 1), updatedAt: at(9, 1), lastSlotAt: at(9, 14, 9), runs: [] },
      { ...INPUT, id: 'r-monthly', schedule: { kind: 'cron', expression: '0 9 1 * *' }, createdAt: at(1, 1), updatedAt: at(1, 1), lastSlotAt: at(8, 1, 9), runs: [] },
      { id: 'broken', name: 7 },
    ] }));
    const r = service({ file });
    await r.load();
    expect(r.list().map((x) => x.id)).toEqual(['r-daily', 'r-monthly']);   // an unreadable entry is dropped
    clock = at(9, 17, 15);
    await r.check();
    const [daily, monthly] = r.list();
    expect(daily!.runs).toEqual([expect.objectContaining({ trigger: 'catchup', scheduledFor: at(9, 17, 9), status: 'started' })]);
    expect(created).toHaveLength(1);
    expect(monthly!.runs).toEqual([expect.objectContaining({ trigger: 'catchup', scheduledFor: at(9, 1, 9), status: 'skipped', reason: expect.stringContaining('more than 7 days ago') })]);
    expect(monthly!.lastSlotAt).toBe(at(9, 1, 9));
  });

  it('skips with a reason: account limited or disconnected, project removed, previous run still going (Run now may overlap)', async () => {
    const r = service();
    await r.load();
    const { id } = await r.create(INPUT);
    usage = [{ accountId: 'acc-work', probing: false, block: { accountId: 'acc-work', kind: 'five_hour', scope: 'account', resetsAt: at(9, 17, 14), observedAt: at(9, 17, 8) } }];
    clock = at(9, 17, 9);
    await r.check();
    expect(r.list()[0]!.runs[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^claude-work is limited/) });
    expect(notified.at(-1)).toMatchObject({ conversationId: '', routineId: expect.any(String), title: 'Routine “Morning PR summary” skipped' });   // a click opens Routines › Runs, this routine's

    usage = [];
    accounts = [account({ status: 'needs_signin' })];
    expect(await r.runNow(id)).toMatchObject({ status: 'skipped', reason: 'claude-work needs to be connected again' });
    accounts = [account()];
    projects = [];
    expect(await r.runNow(id)).toMatchObject({ status: 'skipped', reason: 'Its project was removed from MuxCode' });
    projects = [project];

    expect(await r.runNow(id)).toMatchObject({ status: 'started', trigger: 'manual', conversationId: 'conv-1' });
    live.set('conv-1', 'running');
    clock = at(9, 18, 9);
    await r.check();
    expect(r.list()[0]!.runs[0]).toMatchObject({ trigger: 'schedule', status: 'skipped', reason: 'The previous run is still in progress' });
    expect(await r.runNow(id)).toMatchObject({ status: 'started', conversationId: 'conv-2' });   // an explicit Run now still starts
    expect(created.map((c) => c.internal)).toEqual([{ routineId: id }, { routineId: id }]);   // Run now tags its session too
  });

  it('a Grok account runs no routine until Grok sessions land (ARCHITECTURE §2e): refused when saved, skipped when one already names it', async () => {
    const r = service();
    await r.load();
    accounts = [account(), account({ id: 'acc-grok', alias: 'grok-team', configDir: '/Users/alex/.grok-team', provider: 'grok' })];
    await expect(r.create({ ...INPUT, accountId: 'acc-grok' })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    const { id } = await r.create(INPUT);
    await expect(r.update(id, { ...INPUT, accountId: 'acc-grok' })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    // A routines.json naming a Grok account (hand-edited, or from a later build) never starts a session on it.
    accounts = [account({ provider: 'grok' })];
    expect(await r.runNow(id)).toMatchObject({ status: 'skipped', reason: GROK_SESSIONS_UNAVAILABLE });
    clock = at(9, 17, 9);
    await r.check();
    expect(r.list()[0]!.runs[0]).toMatchObject({ trigger: 'schedule', status: 'skipped', reason: GROK_SESSIONS_UNAVAILABLE });
    expect(created).toEqual([]);
  });

  it('a failed start is recorded with the error (and the session, when one was created)', async () => {
    const r = service();
    await r.load();
    const { id } = await r.create({ ...INPUT, schedule: { kind: 'manual' } });
    failSend = "claude-work isn't available for new requests";
    expect(await r.runNow(id)).toMatchObject({ status: 'failed', reason: failSend, conversationId: 'conv-1' });
    expect(created[0]!.internal).toEqual({ routineId: id });             // the session it did create is still the routine's run
    expect(notified.at(-1)).toMatchObject({ conversationId: 'conv-1', routineId: id, title: 'Routine “Morning PR summary” didn\'t start' });   // its session wins the click
  });

  it('paused routines wait (Run now still works); a new schedule or resuming starts from now instead of catching up', async () => {
    const r = service();
    await r.load();
    const { id } = await r.create(INPUT);
    await r.update(id, { enabled: false });
    expect(r.list()[0]!.nextRunAt).toBeUndefined();
    clock = at(9, 17, 12);
    await r.check();
    expect(created).toEqual([]);
    expect(await r.runNow(id)).toMatchObject({ status: 'started' });

    clock = at(9, 18, 12);
    await r.update(id, { enabled: true });          // Friday 09:00 passed while paused: not caught up
    await r.check();
    expect(created).toHaveLength(1);
    expect(r.list()[0]!.nextRunAt).toBe(at(9, 21, 9));

    await r.update(id, { schedule: { kind: 'daily', time: '08:00' } });   // today 08:00 has passed: next is tomorrow
    await r.check();
    expect(created).toHaveLength(1);
    expect(r.list()[0]!.nextRunAt).toBe(at(9, 19, 8));
    await r.update(id, { model: 'claude-opus-4-8' });
    expect(r.list()[0]!.model).toBe('claude-opus-4-8');
    await r.update(id, { model: '' });
    expect(r.list()[0]).not.toHaveProperty('model');
  });

  it('persists routines and their runs; remove deletes the routine only', async () => {
    const file = path.join(dir, 'routines.json');
    const r = service({ file });
    await r.load();
    const { id } = await r.create({ ...INPUT, schedule: { kind: 'manual' } });
    await r.runNow(id);
    await stores[0]!.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as RoutinesFile;
    expect(saved.routines[0]).toMatchObject({ id, name: 'Morning PR summary', runs: [expect.objectContaining({ status: 'started', conversationId: 'conv-1' })] });

    const again = service({ file });
    await again.load();
    expect(again.list()[0]!.runs).toHaveLength(1);
    await again.remove(id);
    expect(again.list()).toEqual([]);
    await expect(again.runNow(id)).rejects.toThrow('That routine no longer exists');
  });

  it('stamps taggedSince on the first load without it and keeps it after (the backfill title match looks only before it)', async () => {
    const file = path.join(dir, 'routines.json');
    const first = service({ file });
    await first.load();
    const stamped = clock;
    expect(first.taggedSince()).toBe(stamped);
    await stores[0]!.flush();
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as RoutinesFile).taggedSince).toBe(stamped);

    clock += 86_400_000;
    const later = service({ file });
    await later.load();
    expect(later.taggedSince()).toBe(stamped);

    fs.writeFileSync(file, JSON.stringify({ version: 1, routines: [], taggedSince: 'soon' }));
    const repaired = service({ file });
    await repaired.load();
    expect(repaired.taggedSince()).toBe(clock);
  });
});
