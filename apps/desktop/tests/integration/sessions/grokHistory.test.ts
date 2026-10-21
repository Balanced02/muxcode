// A conversation that went from Claude to Grok loads its whole history (docs/ARCHITECTURE.md §5.8 "Loading history", grok design §5, P6):
// the Claude segment's items from its transcript, the account_switch divider, then the Grok segment's items from its session's
// updates.jsonl through the ACP reducer, with Grok's title, activity and context size from that session's files. The Grok session is the
// one fake-grok recorded (tests/fixtures/acp), placed in a temp GROK_HOME; nothing runs grok, and no real home is touched.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Account } from '@shared/models';
import { alive, makeHarness, type Harness } from './harness';

const SID = '00000000-0000-7000-8000-000000000001';
const FIXTURES = path.join(__dirname, '../../fixtures/acp');

let H: Harness;
let grok: Account;

function grokAccount(): Account {
  return {
    // Short: <GROK_HOME>/leader.sock must stay under 104 bytes (TF 10.2), and a temp HOME's real path is long already.
    id: 'acc-grok', alias: 'grok-team', color: '#4E9F72', configDir: path.join(H.home, '.gk'), origins: [{ kind: 'createdByApp' }], appOwned: true,
    identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready', provider: 'grok',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1, addedAt: 0, monogram: 'GR',
  };
}

/** The recorded Grok session, in the account's home: sessions/<encodeURIComponent(cwd)>/<id>/{updates.jsonl, summary.json} (TF 10.4). */
function writeGrokSession(): string {
  const dir = path.join(grok.configDir!, 'sessions', encodeURIComponent(H.repo), SID);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(FIXTURES, 'updates.jsonl'), path.join(dir, 'updates.jsonl'));
  fs.copyFileSync(path.join(FIXTURES, 'summary.json'), path.join(dir, 'summary.json'));
  return path.join(dir, 'updates.jsonl');
}

/** A Claude session with one finished turn, then (after a restart, no process left) a Grok segment continuing it with a summary. */
async function claudeThenGrok(): Promise<{ id: string; transcriptPath: string }> {
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  await H.sendAndWait(conv.id, 'Plan the berth screen');
  await H.restart();
  const transcriptPath = writeGrokSession();
  const claude = H.store.latestSegment(conv.id)!;
  H.store.endSegment(conv.id, claude.id, 'manual');
  H.store.appendSegment(conv.id, {
    provider: 'grok', accountId: grok.id, configDir: grok.configDir, claudeSessionId: SID, grokCwd: H.repo, transcriptPath,
    startedAt: 1_792_000_000_000, handoffMode: 'summary',
  });
  return { id: conv.id, transcriptPath };
}

const kinds = (items: ChatItem[]) => items.map((i) => i.kind);

beforeEach(async () => {
  H = await makeHarness();
  grok = grokAccount();
  H.accounts.push(grok);
});

afterEach(async () => {
  const pids = H.log().map((l) => l.pid);
  await H.cleanup();
  expect(pids.filter(alive)).toEqual([]);
});

describe('history across a Claude segment and a Grok segment', () => {
  it('loads the Claude items, the divider, then the Grok items from updates.jsonl', async () => {
    const { id } = await claudeThenGrok();
    const { items, conversation } = await H.sm.open(id);
    const at = items.findIndex((i) => i.kind === 'account_switch');
    expect(at).toBeGreaterThan(0);
    const claude = items.slice(0, at);
    const grokItems = items.slice(at + 1);
    expect(claude.find((i) => i.kind === 'user')).toMatchObject({ text: 'Plan the berth screen', segmentIndex: 0 });
    expect(claude.some((i) => i.kind === 'assistant_text')).toBe(true);
    expect(items[at]).toMatchObject({ kind: 'account_switch', id: `switch:${conversation.segments[1]!.id}`, fromAccountId: H.personal.id, toAccountId: 'acc-grok', handoffMode: 'summary', segmentIndex: 1 });
    expect(grokItems.every((i) => i.segmentIndex === 1 && i.id.startsWith('acp:'))).toBe(true);
    // The summary segment's first prompt is the handoff summary card; the Grok tool calls are Claude's cards.
    expect(grokItems[0]).toMatchObject({ kind: 'user', id: `acp:${SID}:u0`, text: 'Plan the Tempo release', handoffSummary: true });
    expect(grokItems.filter((i) => i.kind === 'tool_use').map((t) => t.kind === 'tool_use' && `${t.name}:${t.status}`))
      .toEqual(['Write:done', 'Bash:done', 'Write:denied', 'WebFetch:error', 'Edit:done', 'Bash:done', 'WebFetch:error', 'Write:error']);
    expect(kinds(grokItems).filter((k) => k === 'turn_result')).toHaveLength(10);
    expect(grokItems.find((i) => i.kind === 'system_note')).toMatchObject({ text: 'Grok stopped this turn because a tool was denied.' });
    // Opening takes the Grok session's own title (summary.json generated_title), as a Claude segment's ai-title.
    expect(H.store.getConversation(id)!.title).toBe('Title: Name this session');
    expect(H.log()).toHaveLength(1);   // the Claude turn only: reading a Grok segment runs nothing
  });

  it('a new line in updates.jsonl changes the history key, so the next open reads it again', async () => {
    const { id, transcriptPath } = await claudeThenGrok();
    const before = (await H.sm.open(id)).items;
    const line = {
      timestamp: 1_792_001_000, method: 'session/update',
      params: { sessionId: SID, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'One more thing about Harbor' }, _meta: { promptIndex: 11 } }, _meta: { eventId: `${SID}-2`, agentTimestampMs: 1_792_001_000_000 } },
    };
    fs.appendFileSync(transcriptPath, `${JSON.stringify(line)}\n`);
    const after = (await H.sm.open(id)).items;
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ kind: 'user', id: `acp:${SID}:u11`, text: 'One more thing about Harbor', segmentIndex: 1 });
  });

  it('a session not opened yet: its summary\'s activity comes from the Grok tail, its context size from the newest totalTokens', async () => {
    const { id, transcriptPath } = await claudeThenGrok();
    const summary = (await H.sm.summaries()).find((s) => s.conversation.id === id);
    // The tail ends on the cut-off write (an error, not an activity) after a finished turn: "finished".
    expect(summary?.activity).toMatchObject({ kind: 'finished' });
    // The size grok stamped on the cut-off prompt's frames (TF 10.12), then a newer prompt's.
    expect((await H.sm.previewSwitch(id, H.work.id)).contextTokens).toBe(15_830);
    fs.appendFileSync(transcriptPath, `${JSON.stringify({ timestamp: 1_792_001_000, method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, _meta: { promptId: 'p', totalTokens: 15_669 } } })}\n`);
    expect((await H.sm.previewSwitch(id, H.work.id)).contextTokens).toBe(15_669);
  });

  it('a Grok segment whose session folder is gone shows only its divider', async () => {
    const { id, transcriptPath } = await claudeThenGrok();
    fs.rmSync(path.dirname(transcriptPath), { recursive: true });
    const { items } = await H.sm.open(id);
    expect(items.at(-1)).toMatchObject({ kind: 'account_switch', toAccountId: 'acc-grok' });
    expect(items.filter((i) => i.segmentIndex === 1)).toHaveLength(1);
  });
});
