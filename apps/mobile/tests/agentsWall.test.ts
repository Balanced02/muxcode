// The Agents wall's pure half (src/agents/wall.ts, monitor.ts, decode.ts; docs/REMOTE.md §7): the desktop's one Agents view model,
// laid out as a phase strip and a wall of mini monitors, and one agent full screen. Nothing on it may be invented: an agent that
// reads shows its path and range and never the file; one with no transcript shows the CLI's own prose; a queued one is a ghost.

import { describe, expect, it } from 'vitest';

import { buildAgentsView, type AgentNode } from '@shared/agents/viewModel';
import { formatClock } from '@shared/format';
import type { AccountModel } from '@shared/models';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask } from '@shared/transcript/background';

import { asActivity, asTasks } from '@mobile/agents/decode';
import { leadPage, monitorPage, pagerCaption } from '@mobile/agents/monitor';
import { TILE_LINES, leadModelName, leadTile, miniScreen, phaseStrip, readRange, tileDiffWindow, wallModel, webText } from '@mobile/agents/wall';

import { ACCOUNTS, ACTIVITY, CARER, CW, NOW, PROJECTS, SEC, TASKS, WF_AGENTS, WORKFLOW } from './story';

const view = buildAgentsView({ tasks: TASKS, activity: ACTIVITY, now: NOW });
const scope = view.scope!;
const node = (name: string): AgentNode => scope.nodes.find((n) => n.name === name)!;
const wall = wallModel(view, { summary: CARER, projects: PROJECTS, accounts: ACCOUNTS, now: NOW })!;

describe('the wall', () => {
  it('names whose agents these are, how long the run has gone, and the view model\'s own counts', () => {
    expect(wall).toMatchObject({ context: 'Harbor · Carer home layout pass', title: 'Verify the release', live: true, elapsed: '4m 10s so far' });
    expect(wall.counts.map((c) => `${c.n} ${c.label}`)).toEqual(['3 working', '1 queued', '1 done']);
    expect(wallModel(buildAgentsView({ tasks: [], now: NOW }), { projects: PROJECTS, accounts: ACCOUNTS, now: NOW })).toBeUndefined();
  });

  it('the phase strip: one cell per phase in order, its members, a bar per agent in its tone, and its progress', () => {
    expect(wall.phases.map((p) => [p.number, p.title, p.members.map((m) => m.monogram), p.bars, p.progress])).toEqual([
      ['01', 'Plan', ['DT'], ['success'], '1 of 1 done so far'],
      ['02', 'Implement', ['AT', 'UT'], ['active', 'active'], '0 of 2 done so far'],
      ['03', 'Verify', ['RT', 'TT'], ['active', 'queued'], '0 of 2 done so far'],
    ]);
    expect(wall.phases[0]!.members[0]).toMatchObject({ done: true, ghost: false });
    expect(wall.phases[2]!.members[1]).toMatchObject({ done: false, ghost: true });
    // Plain sub-agents have no phases, so no strip.
    const agents: BackgroundTask = { id: 'ag', kind: 'agent', status: 'running', background: true, source: 'live', title: 'Explore the sync module' };
    expect(phaseStrip(buildAgentsView({ tasks: [agents], now: NOW }).scope!)).toEqual([]);
  });

  it('the lead first, then each agent in phase order; the pager walks the same order', () => {
    expect(wall.tiles.map((t) => (t.kind === 'lead' ? 'lead' : t.name))).toEqual([
      'lead', 'Draft the verification plan', 'Add the repeat helper', 'Update the booking copy', 'Run the routine tests', 'Typecheck the app',
    ]);
    expect(wall.order).toEqual(wall.tiles.map((t) => t.key));
  });

  it('the lead waits on the owner while its session has a request, and links to the Inbox', () => {
    const lead = wall.tiles[0]!;
    expect(lead).toMatchObject({
      kind: 'lead', needsYou: true, pill: { label: 'Needs you', tone: 'warning' },
      screen: { kind: 'text', tone: 'warning', title: 'Waiting on you', detail: 'Bash\nnpm test -- CarerHome --updateSnapshot' },
      activity: { text: 'Answer in Inbox', link: true }, foot: 'claude-work · opus',
    });
    const calm = leadTile(scope, { summary: { ...CARER, live: { ...CARER.live!, pendingPermissions: [] } }, account: CW });
    expect(calm).toMatchObject({ needsYou: false, pill: { label: 'Orchestrating', tone: 'active', dot: true } });
    expect(calm.screen).toMatchObject({ kind: 'text', title: 'Orchestrating Verify the release', detail: '5 agents so far' });
  });

  it("names the lead's model as the chip and the Mac's pill do: the chosen row's name, never the id it runs or a stored opus[1m]", () => {
    // CLI 2.1.284's lineup: each row names the id it runs (TF 5.6).
    const models: AccountModel[] = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
    ];
    const account = { ...CW, models };
    const calm = { ...CARER, live: { ...CARER.live!, pendingPermissions: [] } };
    const sonnet = { ...calm, conversation: { ...calm.conversation, model: 'sonnet' }, live: { ...calm.live, model: 'claude-sonnet-5-5' } };
    expect(leadTile(scope, { summary: sonnet, account }).foot).toBe('claude-work · Sonnet');
    const idle = { ...calm, conversation: { ...calm.conversation, model: 'opus[1m]' }, live: undefined };
    expect(leadTile(scope, { summary: idle, account }).foot).toBe('claude-work · Opus');
    expect(leadTile(scope, { summary: { ...calm, live: { ...calm.live, model: 'claude-opus-5-5' } }, account }).foot).toBe('claude-work · Default');
    // The lead's page names it the same way.
    expect(leadPage(scope, { accountAlias: 'claude-work', model: leadModelName(sonnet, account)! }).meta).toBe('claude-work · Sonnet · 4m 10s');
    expect(leadModelName(undefined, account)).toBeUndefined();
  });

  it('each tile: its state pill, a mini screen of what it does now, and one honest line under it', () => {
    const tile = (name: string) => wall.tiles.find((t) => t.kind === 'agent' && t.name === name);
    expect(tile('Add the repeat helper')).toMatchObject({
      pill: { label: 'Writing', tone: 'active', dot: true }, live: true, ghost: false,
      activity: { text: 'Edit repeat.ts', stats: { add: 5, del: 1 } }, foot: '3m 26s · 6.2k tok',
      screen: { kind: 'diff', rows: [{ no: 44, sign: '+' }, { no: 45, sign: '+' }, { no: 46, sign: '+' }, { no: 47, sign: '+' }] },
    });
    // A read shows the path and the range, never the file.
    expect(tile('Update the booking copy')).toMatchObject({
      activity: { text: 'Read Booking.tsx · 40–70' },
      screen: { kind: 'read', path: 'src/screens/Booking.tsx', range: 'Lines 40–70 of 212' },
    });
    expect(tile('Run the routine tests')).toMatchObject({
      screen: { kind: 'lines', lines: ['$ npx vitest run src/lib', '   ✓ weekly on weekdays', '   ✓ skips the listed days'], footer: 'running 0:12', footerTone: 'primary' },
    });
    expect(tile('Typecheck the app')).toMatchObject({
      ghost: true, live: false, pill: { label: 'Queued', tone: 'queued' },
      screen: { kind: 'center', title: 'Queued · waiting to start', detail: 'for 0:42' }, activity: { text: 'Verify · haiku' }, foot: 'no tool calls yet',
    });
    expect(tile('Draft the verification plan')).toMatchObject({
      done: true, pill: { label: 'Done', tone: 'success' }, screen: { kind: 'text', tone: 'success', title: 'Finished in 42s' },
      activity: { text: 'last: Read repeat.ts' }, foot: '6 tool calls · 3.1k tok',
    });
  });
});

describe('the mini screens', () => {
  it('a diff tile ends at the newest change, not at the context above or below it', () => {
    const hunks = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [' a', '-b', '+B', '+C', ' d', ' e', ' f'] }];
    expect(tileDiffWindow(hunks).map((r) => `${r.no}${r.sign}${r.text}`)).toEqual(['1 a', '2-b', '2+B', '3+C']);
    expect(tileDiffWindow(hunks, 2).map((r) => r.text)).toEqual(['B', 'C']);
    expect(TILE_LINES).toBe(4);
  });

  it('a read range reads "Lines 40–70 of 212", "Line 12", or nothing when the call named none', () => {
    expect(readRange({ startLine: 40, endLine: 70, totalLines: 212 })).toBe('Lines 40–70 of 212');
    expect(readRange({ startLine: 40, endLine: 70 })).toBe('Lines 40–70');
    expect(readRange({ startLine: 12, endLine: 12 })).toBe('Line 12');
    expect(readRange({})).toBeUndefined();
  });

  it('a finished test run says how it went; stderr and prose are said as what they are', () => {
    expect(miniScreen({ kind: 'bash', command: 'npm test', output: '12 passed', stderr: false, running: false, at: NOW, test: { passed: 12, failed: 1 } } as never, NOW))
      .toMatchObject({ kind: 'lines', footerTone: 'error' });
    expect(miniScreen({ kind: 'prose', text: 'Searching for syncCalendar in src/' } as never, NOW))
      .toEqual({ kind: 'text', title: 'Searching for syncCalendar in src/' });
    expect(miniScreen({ kind: 'failed', error: 'Typecheck failed\nsrc/a.ts(3,1)' } as never, NOW)).toEqual({ kind: 'text', tone: 'error', title: 'Failed', detail: 'Typecheck failed' });
  });

  it('a stopped agent says why when the Mac knows (TF 5.8), else its state', () => {
    expect(miniScreen({ kind: 'halted', state: 'stopped', stopReason: 'time_limit' }, NOW, { stateLabel: 'Stopped' }))
      .toEqual({ kind: 'text', tone: 'muted', title: 'Stopped at its background time limit' });
    expect(miniScreen({ kind: 'halted', state: 'stopped', stopReason: 'worker_restart', last: 'Read a.ts' }, NOW, { stateLabel: 'Stopped' }))
      .toEqual({ kind: 'text', tone: 'muted', title: 'Stopped when its process restarted', detail: 'last: Read a.ts' });
    expect(miniScreen({ kind: 'halted', state: 'stopped' }, NOW, { stateLabel: 'Stopped' })).toEqual({ kind: 'text', tone: 'muted', title: 'Stopped' });
    // From the payload, through the decoder and the shared view model, to the tile.
    const stopped = asTasks([{ id: 'ag-stop', kind: 'agent', status: 'stopped', background: true, source: 'live', title: 'Survey the berths', stopReason: 'time_limit' }]);
    const tile = wallModel(buildAgentsView({ tasks: stopped, now: NOW }), { projects: PROJECTS, accounts: ACCOUNTS, now: NOW })!.tiles[1]!;
    expect(tile.kind === 'agent' && tile.screen).toEqual({ kind: 'text', tone: 'muted', title: 'Stopped at its background time limit' });
  });
});

describe('web monitors on a phone: words only, never the Mac\'s picture', () => {
  const web = { kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, at: NOW } as const;

  it('a fetch says its host and what was asked while it runs, then the first line of what came back', () => {
    expect(miniScreen({ ...web, callStatus: 'running', prompt: 'What does a berth cost?' }, NOW))
      .toEqual({ kind: 'text', title: 'Fetching docs.example.com', detail: 'Asked: What does a berth cost?' });
    expect(miniScreen({ ...web, callStatus: 'ok', result: '\nA 12 m berth costs 42.\n• Power included' }, NOW))
      .toEqual({ kind: 'text', title: 'Fetched docs.example.com', detail: 'A 12 m berth costs 42.' });
    expect(webText({ ...web, callStatus: 'ok', status: 404, result: 'The server returned HTTP 404 Not Found.' }))
      .toEqual({ title: 'docs.example.com answered 404', tone: 'error', detail: 'The server returned HTTP 404 Not Found.' });
    expect(webText({ ...web, callStatus: 'ok', redirect: 'example.org' }).title).toBe('docs.example.com redirects to example.org');
    expect(webText({ ...web, callStatus: 'error', result: 'Could not fetch' })).toEqual({ title: "Couldn't fetch docs.example.com", tone: 'error', detail: 'Could not fetch' });
    expect(webText({ ...web, callStatus: 'denied' })).toEqual({ title: 'Fetch denied: docs.example.com', tone: 'muted' });
    // A snapshot a newer Mac might still send is never drawn: the phone's screens have no field for it.
    const withPicture = { ...web, callStatus: 'ok' as const, result: 'ok', snapshot: { state: 'ready' as const, src: 'muxcode-image://snapshot/' + 'a'.repeat(32) + '.jpg' } };
    expect(JSON.stringify(miniScreen(withPicture, NOW))).not.toContain('muxcode-image');
  });

  it('a web search lists its result titles, and its count once it ends', () => {
    const hits = [
      { title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' },
      { title: 'Harbor fees', url: 'https://example.org/fees', domain: 'example.org' },
      { title: 'Marina rates', url: 'https://example.net/rates', domain: 'example.net' },
    ];
    const search = { kind: 'websearch', query: 'harbor berth pricing', results: hits, count: 3, callStatus: 'ok', at: NOW } as const;
    expect(miniScreen(search, NOW)).toEqual({ kind: 'lines', lines: ['"harbor berth pricing"', 'Berth pricing guide', 'Harbor fees'], footer: '3 results' });
    expect(miniScreen({ ...search, results: [], count: undefined, callStatus: 'running' }, NOW))
      .toEqual({ kind: 'lines', lines: ['"harbor berth pricing"'], footer: 'searching…', footerTone: 'primary' });
  });
});

describe('one agent, full screen', () => {
  const at = monitorPage(node('Add the repeat helper'), scope, NOW);

  it('the whole hunk with its line numbers, the recent calls newest first, and the facts about it', () => {
    expect(at).toMatchObject({
      context: 'Verify the release · Implement', title: 'Add the repeat helper', monogram: 'AT', live: true,
      pill: { label: 'Writing', tone: 'active', dot: true }, meta: 'opus · worktree · 3m 26s · 6.2k tok', calls: '9 tool calls',
      transcript: { taskId: 'wf-verify', agentId: 'wfa-at', runId: 'run-verify' },
    });
    expect(at.screen).toMatchObject({ kind: 'diff', path: 'src/lib/repeat.ts', add: 5, del: 1, running: true });
    if (at.screen.kind !== 'diff') throw new Error('diff');
    expect(at.screen.rows.map((r) => `${r.no}${r.sign}`)).toEqual(['41 ', '42 ', '43-', '43+', '44+', '45+', '46+', '47+', '48 ', '49 ']);
    expect(at.activity.map((a) => [a.status, a.tool, a.age])).toEqual([['running', 'Edit', 'now'], ['ok', 'Edit', '38s'], ['ok', 'Read', '1m'], ['ok', 'Grep', '1m']]);
    expect(at.details).toEqual([
      { label: 'Phase', value: 'Implement · attempt 1' },
      { label: 'Started', value: `${formatClock(NOW - 206 * SEC)} · 3 min ago` },
    ]);
  });

  it('a queued agent\'s page waits, and a read\'s page places the range in the file', () => {
    expect(monitorPage(node('Typecheck the app'), scope, NOW).screen).toEqual({ kind: 'text', title: 'Queued · waiting to start', detail: 'Waiting for 0:42' });
    expect(monitorPage(node('Update the booking copy'), scope, NOW).screen).toMatchObject({
      kind: 'read', path: 'src/screens/Booking.tsx', range: 'Lines 40–70 of 212', bar: { from: 39 / 212, to: 70 / 212 },
    });
  });

  it('the pager caption names the next page, or the one before on the last', () => {
    const order = wall.tiles.map((t) => ({ key: t.key, name: t.kind === 'lead' ? 'Lead session' : t.name }));
    expect(pagerCaption(order, 'wf-verify#1')).toBe('3 of 6 · swipe for Update the booking copy');
    expect(pagerCaption(order, 'wf-verify#4')).toBe('6 of 6 · swipe back for Run the routine tests');
    expect(pagerCaption(order.slice(0, 1), 'lead')).toBe('1 of 1');
    expect(pagerCaption(order, 'gone')).toBe('');
  });

  it('the lead\'s page: the run it orchestrates, and the request it is waiting on', () => {
    expect(leadPage(scope, { waiting: 'Bash · npm test -- CarerHome', accountAlias: 'claude-work', model: 'opus' })).toMatchObject({
      key: 'lead', title: 'Lead session', pill: { label: 'Needs you', tone: 'warning' }, meta: 'claude-work · opus · 4m 10s',
      waiting: 'Bash · npm test -- CarerHome', details: [{ label: 'Agents', value: '5 so far' }, { label: 'Tokens', value: '15.5k' }, { label: 'Started' }],
    });
  });
});

describe('reading the two payloads leniently', () => {
  it('keeps the tasks it can use, whatever else a newer Mac adds, and drops the rest', () => {
    const tasks = asTasks([
      WORKFLOW,
      { ...WORKFLOW, id: 'wf-2', futureField: { any: 'thing' } },
      { id: '', kind: 'agent', status: 'running' },
      { id: 'x', kind: 'teleport', status: 'running' },
      { id: 'y', kind: 'agent', status: 'vanished' },
      { id: 'z', kind: 'workflow', status: 'running', workflow: 'nope' },
      { id: 'w', kind: 'workflow', status: 'running', workflow: { phases: 'x', agents: [{ index: 0, label: 'a' }, { label: 'no index' }, 7] } },
      'garbage',
    ]);
    expect(tasks.map((t) => t.id)).toEqual(['wf-verify', 'wf-2', 'z', 'w']);
    expect((tasks[1] as unknown as { futureField: unknown }).futureField).toEqual({ any: 'thing' });
    expect(tasks[2]!.workflow).toBeUndefined();
    expect(tasks[3]!.workflow).toMatchObject({ phases: [], agents: [{ index: 0, label: 'a' }] });
    expect(tasks[0]!.title).toBe('Verify the release');
    expect(asTasks({ not: 'a list' })).toEqual([]);
    expect(asTasks([{ id: 't', kind: 'agent', status: 'running' }])[0]!.title).toBe('');
    expect(WF_AGENTS).toHaveLength(5);
  });

  it('keeps a newer Mac\'s stop reason, effort, parent and runs only when this build can read them', () => {
    const [known, unknown] = asTasks([
      { id: 'a', kind: 'agent', status: 'stopped', stopReason: 'time_limit', effort: 'high', parentTaskId: 'p', runs: 2, runStartedAt: NOW },
      { id: 'b', kind: 'agent', status: 'stopped', stopReason: 'meteor', effort: 'ludicrous', parentTaskId: 7, runs: '2', runStartedAt: Number.NaN },
    ]);
    expect(known).toMatchObject({ stopReason: 'time_limit', effort: 'high', parentTaskId: 'p', runs: 2, runStartedAt: NOW });
    for (const k of ['stopReason', 'effort', 'parentTaskId', 'runs', 'runStartedAt']) expect(k in unknown!, k).toBe(false);
  });

  it('keeps the activity it can use: an agent id and a known state; recent calls must name their tool', () => {
    const [ok, missingTime, badCurrent] = asActivity([
      ACTIVITY[1],
      { agentId: 'a2', state: 'thinking', recent: [{ toolUseId: 't', tool: 'Read' }, { tool: 'Read' }, null] },
      { agentId: 'a3', state: 'tool', recent: 'nope', current: { text: 'no tool' }, updatedAt: Number.NaN },
      { agentId: 'a4', state: 'dreaming' },
      { state: 'tool' },
      42,
    ]) as AgentActivity[];
    expect(ok).toEqual(ACTIVITY[1]);
    expect(missingTime).toMatchObject({ agentId: 'a2', updatedAt: 0, recent: [{ toolUseId: 't', tool: 'Read' }] });
    expect(badCurrent).toMatchObject({ agentId: 'a3', recent: [], updatedAt: 0 });
    expect('current' in badCurrent!).toBe(false);
    expect(asActivity(undefined)).toEqual([]);
  });
});
