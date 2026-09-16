// Round trip against the fake CLI (tests/fixtures/fake-claude.mjs, ARCHITECTURE §7): the items built from a turn's live stream-json
// frames match the items built from the JSONL transcript the same turn wrote. Temp HOME only; the child is always reaped.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { applyFrame, applyRecord, createTranscriptState, itemsFromRecords } from '@shared/transcript/reducer';
import {
  FAKE_CLAUDE_BIN, type FakeScenario, type TempHome, fakeClaudeEnv, listTranscripts, makeTempHome, readJsonl, writeDefaultProfile,
} from '../../../fixtures/home.mjs';

let home: TempHome | undefined;
afterEach(() => {
  home?.cleanup();
  home = undefined;
});

async function runTurn(scenario: FakeScenario, prompt: string): Promise<{ frames: Record<string, unknown>[]; records: unknown[] }> {
  home = makeTempHome({ prefix: 'muxcode-reducer-' });
  const profile = writeDefaultProfile(home.home, { account: { email: 'alex@example.com' } });
  const cwd = home.path('Projects', 'harbor');
  fs.mkdirSync(cwd, { recursive: true });
  const child = spawn(process.execPath, [FAKE_CLAUDE_BIN, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
    '--include-partial-messages', '--permission-mode', 'default', '--model', 'haiku'], {
    cwd, env: fakeClaudeEnv(home.home, { extra: { FAKE_CLAUDE_SCENARIO: scenario } }), stdio: ['pipe', 'pipe', 'pipe'],
  });
  const frames: Record<string, unknown>[] = [];
  let buf = '';
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
  try {
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const frame = JSON.parse(line) as Record<string, unknown>;
          frames.push(frame);
          if (frame.type === 'result') resolve();
        }
      });
      child.on('exit', () => resolve());
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' })}\n`);
    });
    child.stdin.end();
    expect(await exited).toBe(0);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  const transcripts = listTranscripts(profile.dir);
  expect(transcripts).toHaveLength(1);
  return { frames, records: readJsonl(transcripts[0]!.path) };
}

/** Comparable shape: ids, timestamps and message ids differ by source by design. */
const shape = (items: ChatItem[]) => items.map((i) => {
  const { id: _id, ts: _ts, ...rest } = i as ChatItem & { messageId?: string };
  void _id; void _ts;
  delete (rest as { messageId?: string }).messageId;
  return rest;
});

function fromFrames(frames: unknown[]): { items: ChatItem[]; sawStreaming: boolean; maxLen: number } {
  const s = createTranscriptState();
  let sawStreaming = false;
  frames.forEach((f, i) => {
    for (const c of applyFrame(s, f, { segmentIndex: 0, now: 1_000 + i })) if ('streaming' in c && c.streaming) sawStreaming = true;
  });
  return { items: s.items, sawStreaming, maxLen: s.items.length };
}

describe('reducer vs fake CLI output', () => {
  it('ok turn: streamed items equal the transcript items', async () => {
    const { frames, records } = await runTurn('ok', 'Hello there');
    const live = fromFrames(frames);
    expect(live.sawStreaming).toBe(true);
    expect(live.items.map((i) => i.kind)).toEqual(['assistant_text', 'turn_result']);
    expect(live.items[0]).toMatchObject({ text: 'Echo: Hello there', parentToolUseId: null });
    expect(live.items[0]).not.toHaveProperty('streaming');
    const history = itemsFromRecords(records, { segmentIndex: 0 });
    expect(history.map((i) => i.kind)).toEqual(['user', 'assistant_text']);
    expect(shape(history.slice(1))).toEqual(shape(live.items.slice(0, 1)));
  });

  it('permission scenario (auto-denied without stdio prompts): denied tool in both sources, JSONL onto live adds only the user item', async () => {
    const { frames, records } = await runTurn('permission', 'Create a file');
    const live = fromFrames(frames);
    expect(live.items.map((i) => [i.kind, i.kind === 'tool_use' ? i.status : ''])).toEqual([
      ['assistant_text', ''], ['tool_use', 'denied'], ['assistant_text', ''], ['turn_result', ''],
    ]);
    const history = itemsFromRecords(records, { segmentIndex: 0 });
    expect(shape(history.filter((i) => i.kind !== 'user'))).toEqual(shape(live.items.filter((i) => i.kind !== 'turn_result')));

    const s = createTranscriptState();
    frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: 1_000 + i }));
    for (const r of records) applyRecord(s, r, { segmentIndex: 0 });
    expect(s.items.map((i) => i.kind)).toEqual(['assistant_text', 'tool_use', 'assistant_text', 'turn_result', 'user']);
  });

  it('limit scenario: error note from the live frame and from the isApiErrorMessage record (TF 4.2)', async () => {
    const { frames, records } = await runTurn('limit_on_first_turn', 'Hello again');
    const live = fromFrames(frames);
    expect(live.items.map((i) => i.kind)).toEqual(['system_note', 'turn_result']);
    expect(live.items[0]).toMatchObject({ level: 'error', text: expect.stringMatching(/^You've hit your/) });
    expect(live.items[1]).toMatchObject({ isError: true });
    const history = itemsFromRecords(records, { segmentIndex: 0 });
    expect(shape(history.filter((i) => i.kind !== 'user'))).toEqual(shape(live.items.slice(0, 1)));
  });
});
