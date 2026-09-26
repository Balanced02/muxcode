// Computer control's local audit log (docs/ARCHITECTURE.md §5.21): one JSON line per decision and per action, in
// <userData>/computer/audit.jsonl (the folder 0700, the file 0600), rotated at 10 MB into audit.1.jsonl (one kept). Settings ›
// Computer control shows the newest entries (computer:auditLog) and reveals the file.
//
// What it never holds: a picture (a screenshot is its sha256), or typed text (Phase D stores HMAC-SHA256(key, text) and the length,
// never the text; the key is 32 random bytes kept in computer/audit.key, encrypted with ElectronBindings.encryptSecret, so the log
// alone cannot be brute-forced back into short strings).

import { createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ComputerAuditEntry } from '@shared/computer';

export const AUDIT_MAX_BYTES = 10 * 1024 * 1024;
export const AUDIT_READ_MAX = 200;

export interface ComputerAuditOptions {
  /** <userData>/computer */
  dir: string;
  encryptSecret?: (plain: string) => string;
  decryptSecret?: (cipher: string) => string;
  now?: () => number;
  maxBytes?: number;
  log?: (line: string) => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const OUTCOMES = new Set(['granted', 'denied', 'refused', 'held', 'done', 'stopped', 'screenshot']);

export class ComputerAudit {
  readonly file: string;
  private readonly rotated: string;
  private readonly keyFile: string;
  private key: Buffer | undefined;

  constructor(private readonly o: ComputerAuditOptions) {
    this.file = path.join(o.dir, 'audit.jsonl');
    this.rotated = path.join(o.dir, 'audit.1.jsonl');
    this.keyFile = path.join(o.dir, 'audit.key');
  }

  private ensureDir(): void {
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.o.dir, 0o700);
  }

  /** Appends one entry. Never throws: an audit write that fails is logged, and the action it records has already been decided. */
  append(entry: Omit<ComputerAuditEntry, 'ts'> & { ts?: number }): ComputerAuditEntry {
    const full: ComputerAuditEntry = { ts: entry.ts ?? this.o.now?.() ?? Date.now(), ...entry };
    try {
      this.ensureDir();
      const line = `${JSON.stringify(full)}\n`;
      if (existsSync(this.file) && statSync(this.file).size + line.length > (this.o.maxBytes ?? AUDIT_MAX_BYTES)) {
        renameSync(this.file, this.rotated);
        chmodSync(this.rotated, 0o600);
      }
      appendFileSync(this.file, line, { mode: 0o600 });
      chmodSync(this.file, 0o600);
    } catch (e) {
      this.o.log?.(`[computer] audit write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return full;
  }

  /** The newest entries first, at most `limit` (≤ 200), from the current file and then the rotated one. */
  read(limit: number = 50): ComputerAuditEntry[] {
    const want = Math.max(1, Math.min(AUDIT_READ_MAX, Number.isInteger(limit) ? limit : 50));
    const out: ComputerAuditEntry[] = [];
    for (const file of [this.file, this.rotated]) {
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0 && out.length < want; i--) {
        const line = lines[i]!.trim();
        if (!line) continue;
        try {
          const e: unknown = JSON.parse(line);
          if (isObj(e) && typeof e.ts === 'number' && typeof e.outcome === 'string' && OUTCOMES.has(e.outcome) && typeof e.detail === 'string') {
            out.push(e as unknown as ComputerAuditEntry);
          }
        } catch {
          // a torn line from a crash mid-write: skipped
        }
      }
      if (out.length >= want) break;
    }
    return out;
  }

  /**
   * HMAC-SHA256 of typed text under the log's own key, and its length (Phase D records these, never the text). The key is created on
   * first use and stored encrypted; without encryptSecret (tests, headless) it lives only in memory for the run.
   */
  textDigest(text: string): { textHmac: string; length: number } {
    return { textHmac: createHmac('sha256', this.hmacKey()).update(text, 'utf8').digest('hex'), length: [...text].length };
  }

  private hmacKey(): Buffer {
    if (this.key) return this.key;
    if (this.o.decryptSecret) {
      try {
        const stored = readFileSync(this.keyFile, 'utf8').trim();
        const key = Buffer.from(this.o.decryptSecret(stored), 'base64');
        if (key.length === 32) return (this.key = key);
      } catch {
        // none yet, or unreadable: a new key starts a new series (older digests can no longer be matched, which only hides more)
      }
    }
    const key = randomBytes(32);
    if (this.o.encryptSecret) {
      try {
        this.ensureDir();
        writeFileSync(this.keyFile, this.o.encryptSecret(key.toString('base64')), { mode: 0o600 });
      } catch (e) {
        this.o.log?.(`[computer] audit key not saved: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return (this.key = key);
  }
}
