// What the Night shift office shows for an agent (DESIGN §6.1 "Agents view styles"): the pose, chair, beam and light levels for
// every node state; the tag's honest meta (test counts only from the agent's own test summary); and the sentence that stands in
// for the canvas.
import { describe, expect, it } from 'vitest';
import type { NodeState, ToolKind } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import {
  deskPose, officeSummary, tagClock, tagLabel, tagMeta, type DeskPose,
} from '../../../../../src/renderer/src/components/session/agents/office/officeModel';
import { NOW, scopeOf } from './fixtures';

describe('deskPose', () => {
  const cases: [NodeState, ToolKind | undefined, DeskPose][] = [
    ['queued', undefined, { clip: 'standing', held: false, beam: true, collar: 5, screen: 0.35 }],
    ['starting', undefined, { clip: 'standing', held: false, beam: true, collar: 5, screen: 0.35 }],
    ['working', 'edit', { clip: 'typing', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'bash', { clip: 'typing', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'agent', { clip: 'typing', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'other', { clip: 'typing', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'read', { clip: 'reading', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'search', { clip: 'reading', held: false, beam: false, collar: 5, screen: 1 }],
    ['working', 'web', { clip: 'reading', held: false, beam: false, collar: 5, screen: 1 }],
    ['thinking', undefined, { clip: 'reading', held: false, beam: false, collar: 5, screen: 1 }],
    ['wrapping', undefined, { clip: 'done', held: false, beam: false, collar: 5, screen: 1 }],
    ['quiet', undefined, { clip: 'reading', held: true, beam: false, collar: 5, screen: 0.5 }],
    ['paused', undefined, { clip: 'reading', held: true, beam: false, collar: 5, screen: 0.5 }],
    ['done', undefined, { clip: 'done', held: true, beam: false, collar: 2, screen: 0.7 }],
    ['cached', undefined, { clip: 'done', held: true, beam: false, collar: 2, screen: 0.7 }],
    ['failed', undefined, { clip: 'reading', held: true, beam: false, collar: 5, screen: 0.8 }],
    ['unfinished', undefined, { clip: 'done', held: true, beam: false, collar: 0.6, screen: 0.15 }],
    ['stopped', undefined, { clip: 'done', held: true, beam: false, collar: 0.6, screen: 0.15 }],
    ['ended', undefined, { clip: 'done', held: true, beam: false, collar: 0.6, screen: 0.15 }],
  ];
  it.each(cases)('%s (%s)', (state, kind, pose) => {
    expect(deskPose(state, kind)).toEqual(pose);
  });

  it('holds every clip of an agent that is not doing anything (nothing keeps the render loop awake)', () => {
    for (const s of ['quiet', 'paused', 'done', 'cached', 'failed', 'unfinished', 'stopped', 'ended'] as NodeState[]) expect(deskPose(s).held).toBe(true);
  });
});

describe('tag meta', () => {
  const scope = scopeOf();
  const byName = (name: string) => scope.nodes.find((n) => n.name === name)!;

  it('shows test counts only from the agent\'s own test summary', () => {
    expect(tagMeta(byName('Test runner'), NOW)).toEqual({ text: '8✓ 1✗', spoken: '8 tests passed, 1 failed', failing: true });
    // The Schedule writer has no test summary: its meta is its clock, never a count.
    expect(tagMeta(byName('Schedule writer'), NOW).text).toBe('02:14');
  });

  it('shows how long a queued agent has waited, and a finished one\'s run time', () => {
    expect(tagMeta(byName('Type checker'), NOW).text).toBe('0:42');
    expect(tagMeta(byName('Berth types'), NOW).text).toBe('1m 52s');
  });

  it('labels the tag with the whole sentence', () => {
    expect(tagLabel(byName('Schedule writer'), NOW)).toBe('Schedule writer, Writing, 2m 14s so far. Open its monitor.');
  });

  it('formats the clock as mm:ss, then h:mm:ss', () => {
    expect(tagClock(134_000)).toBe('02:14');
    expect(tagClock(3_725_000)).toBe('1:02:05');
  });
});

describe('officeSummary', () => {
  it('says what the room holds, including agents without a desk', () => {
    const scope = scopeOf();
    expect(officeSummary(scope, 0)).toBe('Office view of Berth allocator overhaul: 3 working, 1 queued, 2 done. Use the agent tags to open a monitor.');
    expect(officeSummary(scope, 2)).toContain('2 agents without a desk are listed under "more agents".');
  });
});
