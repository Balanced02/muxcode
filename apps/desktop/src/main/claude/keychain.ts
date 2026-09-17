// Keychain helpers (docs/ARCHITECTURE.md §0 rule 1, §5.3, TF 1.3).
// ATTRIBUTE-ONLY. The only `security` invocations in this file are `find-generic-password -a <acct> -s <svc>` (exit 0 = exists,
// 44 = missing) and a plain `dump-keychain` (attributes, no secret data). No password-printing or decrypting flag is ever passed;
// tests/unit/main/claude/keychain.test.ts scans this source to keep it that way.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const SECURITY_BIN = '/usr/bin/security';
export const CREDENTIALS_SERVICE = 'Claude Code-credentials';
/** `Claude Code` (legacy API key item) or `Claude Code-credentials`, each optionally with the `-<8 hex>` config-dir suffix (TF 1.3). */
export const CLAUDE_SERVICE_RE = /^Claude Code(-credentials)?(-[0-9a-f]{8})?$/;

const ITEM_TIMEOUT_MS = 5_000;
const DUMP_TIMEOUT_MS = 15_000;
const DUMP_MAX_BUFFER = 64 * 1024 * 1024;

export function credentialsServiceName(configDir: string | null): string {       // TF 1.3 (NFC + sha256 first 8 hex)
  // Mirrors the CLI: unset or "" -> no suffix; otherwise sha256 of the NFC-normalised string, byte for byte (no realpath, no
  // trailing-slash trimming: those are different identities).
  if (configDir === null || configDir === '') return CREDENTIALS_SERVICE;
  const hex = createHash('sha256').update(configDir.normalize('NFC'), 'utf8').digest('hex');
  return `${CREDENTIALS_SERVICE}-${hex.slice(0, 8)}`;
}

export interface KeychainProbe {
  itemExists(service: string, account: string): Promise<boolean>;
  listServices(): Promise<{ service: string; account: string }[]>;
}

/** Runs `/usr/bin/security` with the given argv. Resolves with the exit code (null when it could not run or timed out). */
export type SecurityExec = (args: string[], o: { timeoutMs: number; maxBuffer: number }) =>
  Promise<{ code: number | null; stdout: string }>;

const defaultSecurityExec: SecurityExec = (args, o) =>
  new Promise((resolve) => {
    execFile(SECURITY_BIN, args, { timeout: o.timeoutMs, maxBuffer: o.maxBuffer, encoding: 'utf8', killSignal: 'SIGKILL' },
      (error, stdout) => {
        if (!error) return resolve({ code: 0, stdout });
        const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
        resolve({ code: typeof code === 'number' ? code : null, stdout: typeof stdout === 'string' ? stdout : '' });
      });
  });

function decodeQuoted(s: string): string {
  // `security` prints printable bytes as-is and the rest as \ooo octal escapes.
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      const oct = /^[0-7]{3}/.exec(s.slice(i + 1, i + 4));
      if (oct) {
        bytes.push(parseInt(oct[0], 8));
        i += 3;
        continue;
      }
      const escaped = String.fromCodePoint(s.codePointAt(i + 1)!);
      bytes.push(...Buffer.from(escaped, 'utf8'));
      i += escaped.length;
      continue;
    }
    const whole = String.fromCodePoint(s.codePointAt(i)!);   // keep surrogate pairs together
    bytes.push(...Buffer.from(whole, 'utf8'));
    i += whole.length - 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Value of one `"name"<type>=…` attribute line: `"text"`, `0xHEX  "text"`, or `<NULL>` (undefined). */
function attributeValue(raw: string): string | undefined {
  const v = raw.trim();
  if (v === '<NULL>' || v === '') return undefined;
  const hex = /^0x([0-9A-Fa-f]*)(?:\s|$)/.exec(v);
  if (hex) return Buffer.from(hex[1].length % 2 ? `0${hex[1]}` : hex[1], 'hex').toString('utf8').replace(/\0+$/, '');
  const quoted = /^"(.*)"$/s.exec(v);
  if (quoted) return decodeQuoted(quoted[1]);
  return undefined;
}

/**
 * Parses `security dump-keychain` output (attributes only) into the Claude Code items: generic-password items whose service
 * matches CLAUDE_SERVICE_RE, with their account attribute. Deduplicated, in output order.
 */
export function parseDumpKeychain(output: string): { service: string; account: string }[] {
  const result: { service: string; account: string }[] = [];
  const seen = new Set<string>();
  let cls: string | undefined;
  let svce: string | undefined;
  let acct: string | undefined;
  const flush = () => {
    if (svce !== undefined && (cls === undefined || cls === 'genp') && CLAUDE_SERVICE_RE.test(svce)) {
      const account = acct ?? '';
      const key = `${svce}\0${account}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ service: svce, account });
      }
    }
    cls = svce = acct = undefined;
  };
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('keychain: ')) {
      flush();
      continue;
    }
    const classMatch = /^\s*class:\s*(.*)$/.exec(line);
    if (classMatch) {
      if (cls !== undefined || svce !== undefined || acct !== undefined) flush();   // a new item without its own `keychain:` line
      cls = attributeValue(classMatch[1]) ?? classMatch[1].trim();
      continue;
    }
    const attr = /^\s*"(svce|acct)"\s*<[^>]*>\s*=(.*)$/.exec(line);
    if (attr) {
      const value = attributeValue(attr[2]);
      if (attr[1] === 'svce') svce = value;
      else acct = value;
    }
  }
  flush();
  return result;
}

/** A KeychainProbe backed by `/usr/bin/security` (attribute-only). `exec` is injectable for tests. */
export function createSystemKeychain(exec: SecurityExec = defaultSecurityExec): KeychainProbe {
  return {
    async itemExists(service: string, account: string): Promise<boolean> {
      try {
        // Exit 0 prints the item's attributes (ignored); 44 = not found. Anything else (locked keychain, timeout) -> false.
        const r = await exec(['find-generic-password', '-a', account, '-s', service], { timeoutMs: ITEM_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
        return r.code === 0;
      } catch {
        return false;
      }
    },
    async listServices(): Promise<{ service: string; account: string }[]> {
      try {
        // A non-zero exit (an unreadable keychain in the search list, a timeout) can still carry the items printed so far.
        const r = await exec(['dump-keychain'], { timeoutMs: DUMP_TIMEOUT_MS, maxBuffer: DUMP_MAX_BUFFER });
        return parseDumpKeychain(r.stdout);
      } catch {
        return [];
      }
    },
  };
}

export const systemKeychain: KeychainProbe = createSystemKeychain();                // /usr/bin/security, attribute-only

/**
 * A KeychainProbe over a JSON file `{ "items": [{ "service": "Claude Code-credentials-1a2b3c4d", "account": "alex" }] }`, re-read on
 * every call (a missing or unreadable file = no items). Test seam for isolated app instances (`MUXCODE_KEYCHAIN_FILE`, unpackaged
 * builds only; ARCHITECTURE §5.10): an E2E run with a temp HOME must not look at the real login keychain, whose unsuffixed default
 * item would otherwise make every temp default profile look signed in.
 */
export function createJsonFileKeychain(file: string, readText: (p: string) => Promise<string> = (p) => readFile(p, 'utf8')): KeychainProbe {
  const items = async (): Promise<{ service: string; account: string }[]> => {
    try {
      const raw = JSON.parse(await readText(file)) as { items?: unknown };
      if (!Array.isArray(raw?.items)) return [];
      return raw.items.filter((i): i is { service: string; account: string } =>
        !!i && typeof i === 'object' && typeof (i as { service?: unknown }).service === 'string' && typeof (i as { account?: unknown }).account === 'string')
        .map((i) => ({ service: i.service, account: i.account }));
    } catch {
      return [];
    }
  };
  return {
    async itemExists(service, account) {
      return (await items()).some((i) => i.service === service && i.account === account);
    },
    async listServices() {
      return (await items()).filter((i) => CLAUDE_SERVICE_RE.test(i.service));
    },
  };
}
