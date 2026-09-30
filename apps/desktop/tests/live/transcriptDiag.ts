// What the live Sonnet 5.5 case (realSetup.test.ts, case f) records about a transcript in diagnostics.json: attachment records and
// thinking blocks. Plain file reads; no profile is written. Kept apart so a unit test can pin them on made-up transcripts
// (tests/unit/live/transcriptDiag.test.ts), since the live case itself runs only with MUXCODE_LIVE=1 and MUXCODE_LIVE_SONNET=1.
import fs from 'node:fs';

/** The transcript's records, one per JSONL line; a partial line is skipped. */
export function transcriptRecords(transcript: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      /* partial line */
    }
  }
  return out;
}

/** Whether a record is an attachment record of `type`. */
function isAttachment(r: Record<string, unknown>, type: string): boolean {
  return r.type === 'attachment' && (r.attachment as { type?: string } | undefined)?.type === type;
}

/** How many of the transcript's attachment records are of `type` (credential_org, thinking_stripped, …). */
export function attachmentCount(transcript: string, type: string): number {
  return transcriptRecords(transcript).filter((r) => isAttachment(r, type)).length;
}

/**
 * The records the fork wrote itself: those whose uuid is not in the source transcript. A `--fork-session` copy carries the source chain's
 * records with their uuids (TF 3.4) — thinking blocks, and chain attachments such as `credential_org` and `thinking_stripped`, included.
 */
function forkOwnRecords(source: string, fork: string): Record<string, unknown>[] {
  const copied = new Set(transcriptRecords(source).map((r) => r.uuid).filter((u): u is string => typeof u === 'string'));
  return transcriptRecords(fork).filter((r) => !(typeof r.uuid === 'string' && copied.has(r.uuid)));
}

/** The thinking (and redacted thinking) blocks of one assistant record; 0 for any other record. */
function thinkingIn(r: Record<string, unknown>): number {
  const content = (r.message as { content?: unknown } | undefined)?.content;
  if (r.type !== 'assistant' || !Array.isArray(content)) return 0;
  return (content as { type?: string }[]).filter((b) => b?.type === 'thinking' || b?.type === 'redacted_thinking').length;
}

/** The thinking blocks in the transcript's assistant records. */
export function thinkingBlocks(transcript: string): number {
  return transcriptRecords(transcript).reduce((n, r) => n + thinkingIn(r), 0);
}

/**
 * The thinking blocks the forked turn itself wrote: those of the fork's assistant records whose uuid is not in the source transcript. A
 * `--fork-session` copy carries the source chain's records with their uuids, thinking blocks included (TF 3.4), so counting the whole fork
 * says only whether the source had thinking, not whether the turn after a switch to another organisation had any.
 */
export function forkTurnThinking(source: string, fork: string): number {
  return forkOwnRecords(source, fork).reduce((n, r) => n + thinkingIn(r), 0);
}

/**
 * The attachment records of `type` the forked turn itself wrote (`forkOwnRecords`). 2.1.284 writes `credential_org` when the credential's
 * organisation differs from the last one in the loaded chain (TF 3.4), and a fork loads the source's copy: counting the whole fork gives 1
 * for a turn in the same organisation that wrote nothing, so only the fork's own records say whether its organisation was new.
 */
export function forkTurnAttachments(source: string, fork: string, type: string): number {
  return forkOwnRecords(source, fork).filter((r) => isAttachment(r, type)).length;
}
