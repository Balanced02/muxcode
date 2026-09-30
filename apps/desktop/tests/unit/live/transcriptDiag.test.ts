// The live Sonnet 5.5 case's transcript diagnostics (tests/live/transcriptDiag.ts), on made-up transcripts in a temp dir: the case itself
// runs only against real accounts (MUXCODE_LIVE=1 with MUXCODE_LIVE_SONNET=1). A full-history fork's transcript starts with the source
// chain copied with its uuids, thinking blocks and chain attachments such as credential_org included (TF 3.4), so only the forked turn's
// own records say whether it had thinking, or recorded an organisation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attachmentCount, forkTurnAttachments, forkTurnThinking, thinkingBlocks } from '../../live/transcriptDiag';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-transcript-diag-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(name: string, records: unknown[], tail = ''): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n' + tail);
  return file;
}

const user = (uuid: string, text: string) => ({ type: 'user', uuid, message: { role: 'user', content: text } });
const assistant = (uuid: string, blocks: { type: string }[]) => ({ type: 'assistant', uuid, message: { role: 'assistant', content: blocks } });
const attachment = (uuid: string, type: string) => ({ type: 'attachment', uuid, attachment: { type } });

// The source: a Sonnet 5.5 turn that thought.
const SOURCE = [
  user('u1', 'What is 17 times 23?'),
  assistant('a1', [{ type: 'thinking' }, { type: 'text' }]),
  attachment('c1', 'credential_org'),
];

describe('the live Sonnet 5.5 case: thinking in a fork', () => {
  it("counts only the forked turn's own thinking: the copied chain's is not the turn's", () => {
    const source = write('source.jsonl', SOURCE);
    // The fork copies the chain (same uuids), then its own turn answers without thinking after the switch.
    const fork = write('fork.jsonl', [...SOURCE, attachment('c2', 'credential_org'), user('u2', 'Add 1'), assistant('a2', [{ type: 'text' }])]);

    expect(thinkingBlocks(source)).toBe(1);
    expect(thinkingBlocks(fork)).toBe(1);             // the whole fork: the copy's block
    expect(forkTurnThinking(source, fork)).toBe(0);   // the forked turn had none
  });

  it('counts thinking and redacted thinking the forked turn wrote', () => {
    const source = write('source.jsonl', SOURCE);
    const fork = write('fork.jsonl', [...SOURCE, user('u2', 'Add 1'), assistant('a2', [{ type: 'redacted_thinking' }, { type: 'thinking' }, { type: 'text' }])]);

    expect(forkTurnThinking(source, fork)).toBe(2);
  });

  it('counts attachments by type, and skips a partial last line', () => {
    const fork = write('fork.jsonl', [...SOURCE, attachment('c2', 'credential_org'), attachment('t1', 'thinking_stripped')], '{"type":"attach');

    expect(attachmentCount(fork, 'credential_org')).toBe(2);
    expect(attachmentCount(fork, 'thinking_stripped')).toBe(1);
    expect(thinkingBlocks(fork)).toBe(1);
  });
});

describe("the live Sonnet 5.5 case: a fork's own attachment records", () => {
  it("does not count the source's credential_org the fork copied: the same organisation writes none", () => {
    // 2.1.284 writes credential_org only when the organisation differs from the last one in the loaded chain, which a fork carries over.
    const source = write('source.jsonl', SOURCE);
    const fork = write('fork.jsonl', [...SOURCE, user('u2', 'Add 1'), assistant('a2', [{ type: 'text' }])]);

    expect(attachmentCount(fork, 'credential_org')).toBe(1);                   // the whole fork: the copy
    expect(forkTurnAttachments(source, fork, 'credential_org')).toBe(0);      // the forked turn wrote none
  });

  it('counts a credential_org and a thinking_stripped the forked turn wrote', () => {
    const source = write('source.jsonl', [...SOURCE, attachment('t0', 'thinking_stripped')]);
    const fork = write('fork.jsonl', [
      ...SOURCE, attachment('t0', 'thinking_stripped'), attachment('c2', 'credential_org'), attachment('t1', 'thinking_stripped'),
      user('u2', 'Add 1'), assistant('a2', [{ type: 'text' }]),
    ]);

    expect(forkTurnAttachments(source, fork, 'credential_org')).toBe(1);
    expect(forkTurnAttachments(source, fork, 'thinking_stripped')).toBe(1);   // the source's strip-retry is not the fork's
  });
});
