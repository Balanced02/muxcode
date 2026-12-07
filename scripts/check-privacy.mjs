#!/usr/bin/env node
// Fails when personal data or a credential would be published with this public repo.
//
// Three passes:
//   1. working tree — the content of every project file, plus every file and directory NAME
//   2. git identity — `git config user.name`/`user.email`, every author and committer in `git log --all`, remote URLs.
//      A clone whose maintainer publishes under their real name sets `git config muxcode.publicCommitNames true`: the
//      denylist then skips the NAMES on commits (author, committer, user.name). Emails, remote URLs, commit messages,
//      blobs and files are checked as before. It is per clone and off by default, never a flag in package.json.
//   3. git history — the content and path of every blob reachable from a ref, and every commit message.
//      A string that was committed and later deleted still ships with a clone, so the working tree alone
//      says nothing about what a push would carry. Skip this pass with --worktree-only for a fast local loop.
//
// Binary files are skipped (and listed as skipped), with one exception: a glTF binary (.glb) is scanned through its
// JSON chunk, which is where a 3D export keeps its text — node, mesh and material names, `extras`, and image URIs that
// an exporter can fill with an absolute /Users/<name>/… path. The rules run over the chunk's strings DECODED, not its
// raw text: Blender writes the chunk with Python's json.dumps defaults, so a non-ASCII name arrives as \u escapes and a
// Windows path with doubled backslashes, and neither would match. In the working tree only the header and the JSON
// chunk are read, so the size cap never applies to a .glb there (the history pass still skips any blob over the cap,
// and lists it). A .glb whose JSON chunk is missing or does not parse is a finding, not a skip: the check cannot vouch
// for it.
//
// Rules, applied to every scanned string:
//   - substrings from .personal-denylist (local-only, gitignored, one case-insensitive entry per line), plus a few
//     entries seeded from this machine's user, home directory and host names, so a fresh clone with no denylist
//     still catches the obvious ones
//   - home directories of real users: /Users/<name>, /home/<name>, C:\Users\<name>
//   - email addresses outside the placeholder domains
//   - UUIDs that are not one of this repo's fixtures (CLAUDE.md bans real ones: they identify sessions and accounts)
//   - credentials: sk-ant-…, xAI keys (xai-…), GitHub tokens, AWS key ids, Slack tokens, private keys, JWTs, bearer headers, npm _authToken
//
// Findings are printed masked: a log that echoed the matched value (in a terminal scrollback, a CI job or a pasted bug report)
// would publish the very string the check exists to keep private; the location is enough to fix it.
//
// Usage: node scripts/check-privacy.mjs [--quiet] [--worktree-only] [--allow-missing-denylist]
//   MUXCODE_DENYLIST_FILE=<path>   read the denylist from <path> instead of <repo>/.personal-denylist
// Exit codes: 0 clean, 1 findings, 2 the check could not run (no denylist, unknown flag).

import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import os from 'node:os';

// fileURLToPath, not new URL(...).pathname: the pathname is percent-encoded, so a checkout under a path
// with a space (or any other escaped character) would resolve to a directory that does not exist.
const root = fileURLToPath(new URL('..', import.meta.url));

const FLAGS = new Set(['--quiet', '--worktree-only', '--allow-missing-denylist']);
const argv = process.argv.slice(2);
const unknown = argv.filter((a) => !FLAGS.has(a));
if (unknown.length) {
  console.error(`check-privacy: unknown flag ${unknown.join(' ')}`);
  console.error('usage: node scripts/check-privacy.mjs [--quiet] [--worktree-only] [--allow-missing-denylist]');
  process.exit(2);
}
const quiet = argv.includes('--quiet');
const worktreeOnly = argv.includes('--worktree-only');
const allowMissingDenylist = argv.includes('--allow-missing-denylist');

const SKIP_DIRS = new Set([
  'node_modules', 'out', 'out-dev', 'out-play', 'dist', '.git', 'test-results', 'playwright-report', '.vitest', 'coverage',
]);
const SKIP_PATHS = new Set(['.personal-denylist', 'designs/exports']);
// package-lock.json is scanned for everything but the email rule: the addresses in it belong to the authors of
// upstream packages, not to us, while a private registry URL or a personal scope in there would matter.
const RULE_EXEMPTIONS = [{ path: /^package-lock\.json$/, rules: new Set(['email']) }];
const MAX_BYTES = 8 * 1024 * 1024;
// Scanned even when the first bytes hold a NUL: source, docs, and designs.pen, which is part binary but holds text.
const TEXT_EXT = /\.(?:[cm]?[jt]sx?|json|md|css|html|ya?ml|txt|sh|pen)$/i;

// glTF binary layout (glTF 2.0 §4.4): a 12-byte header (magic "glTF", version, total length), then chunks of
// [u32 length][u32 type][bytes]. The first chunk must be JSON; the BIN chunk after it is vertex data, never text.
const GLB_EXT = /\.glb$/i;
const GLB_MAGIC = 0x46546c67; // "glTF", little-endian
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON", little-endian

// A JSON string token. Matched left to right over text that parses as JSON, it finds exactly the document's strings.
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

/**
 * Every string token in a .glb's JSON chunk, keys included, decoded and one per line; null when the bytes are not a
 * glTF binary whose JSON chunk parses. The tokens come from the text, not from the parsed object: JSON.parse keeps only
 * the last of two equal keys, and the first one's bytes ship all the same. `buf` needs to hold the header and the JSON
 * chunk; the BIN chunk may be cut off.
 */
function glbText(buf) {
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLB_MAGIC) return null;
  const length = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== GLB_CHUNK_JSON || 20 + length > buf.length) return null;
  const raw = buf.toString('utf8', 20, 20 + length);
  try {
    JSON.parse(raw);
  } catch {
    return null;
  }
  return (raw.match(JSON_STRING) ?? []).map((token) => JSON.parse(token)).join('\n');
}

/** The header and JSON chunk of a .glb on disk, never its BIN chunk (vertex data holds no text). At most MAX_BYTES. */
function readGlbHead(abs, size) {
  const fd = openSync(abs, 'r');
  try {
    const head = Buffer.alloc(Math.min(20, size));
    readSync(fd, head, 0, head.length, 0);
    if (head.length < 20) return head;
    // A JSON chunk longer than the cap reads short, and glbText then reports the file as unreadable.
    const buf = Buffer.alloc(Math.min(20 + head.readUInt32LE(12), size, MAX_BYTES));
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0));
  } finally {
    closeSync(fd);
  }
}

const ALLOWED_HOME_NAMES = new Set(['alex', 'runner', 'user', 'username', 'you', 'example', 'shared', 'name', 'me']);
// users.noreply.github.com is deliberately absent: that is the shape of the owner's own commit address, and the
// point of this rule is that such an address can never be pasted into a tracked file unnoticed (audit item 5).
const ALLOWED_EMAIL_DOMAINS = [/(^|\.)example(\.[a-z]+)?$/i, /^acme\.example$/i, /^anthropic\.com$/i];

const UUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
// Fixtures and public constants. Everything else is treated as a real session, account or profile id.
const ALLOWED_UUIDS = new Set([
  '9d1c250a-e61b-44d9-88ed-5944d1962f5e', // Claude Code's published OAuth client id (docs/technical-findings.md, TF 4.1)
  'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', // browser profile fixtures
  'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
  '0b6f2c3e-1d2a-4c5b-9e8f-7a6b5c4d3e2f',
  '5f0c6a8e-4a51-4c1e-9d0e-6b2f7f1a2b3c', // transcript tail fixture
]);
// Hand-written ids repeat a digit: 00000000-0000-4000-8000-…, 11111111-2222-4333-8444-…, bbbbbbbb-….
const FIXTURE_UUID_RUN = /(.)\1{5}/;
const isFixtureUuid = (value) => {
  const lower = value.toLowerCase();
  return ALLOWED_UUIDS.has(lower) || FIXTURE_UUID_RUN.test(lower.replace(/-/g, ''));
};

const SECRET_RULES = [
  { kind: 'anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{8,}/g },
  { kind: 'xai key', re: /\bxai-[A-Za-z0-9]{20,}/g },
  { kind: 'github token', re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g },
  { kind: 'github fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { kind: 'aws access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'private key', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { kind: 'json web token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: 'bearer header', re: /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*/g },
  { kind: 'npm auth token', re: /_authToken\s*=\s*\S+/g },
];
// The repo's own examples label themselves. The marker has to be inside the matched token, not merely on the line,
// so that a real key next to the word "example" is still reported. A straight run of digits counts as a marker too:
// the test fixtures end in 0123456789, and an issued credential does not.
const SELF_LABELLED_FAKE = /fake|redacted|example|placeholder|dummy|0123456789/i;

// ---------------------------------------------------------------------------------------------- denylist

const denylistPath = process.env.MUXCODE_DENYLIST_FILE?.trim() || join(root, '.personal-denylist');
const shownDenylistPath = denylistPath.startsWith(root) ? relative(root, denylistPath) : denylistPath;
const denylist = [];

if (existsSync(denylistPath)) {
  const seen = new Set();
  readFileSync(denylistPath, 'utf8').split('\n').forEach((raw, i) => {
    const value = raw.trim().toLowerCase();
    if (!value || value.startsWith('#') || seen.has(value)) return;
    seen.add(value);
    denylist.push({ value, label: `denylist line ${i + 1}` });
  });
} else if (allowMissingDenylist) {
  console.warn(`check-privacy: no denylist at ${shownDenylistPath} — generic rules only (--allow-missing-denylist)`);
} else {
  console.error('check-privacy: FAILED — the personal denylist is missing, so this check is blind.');
  console.error(`  expected at: ${shownDenylistPath}`);
  console.error('  The denylist is local-only and gitignored, so every clone writes its own; without it the names,');
  console.error('  handles and project names that must never reach a public repo are invisible to this check.');
  console.error('  Fix: create it (one case-insensitive substring per line), or set MUXCODE_DENYLIST_FILE to its path,');
  console.error('  or pass --allow-missing-denylist to knowingly run the generic rules only.');
  process.exit(2);
}

// Self-seeding: a fresh clone still catches this machine's obvious strings. Values are never printed, and short or
// common ones are dropped — "runner" or "user" as a substring rule would match ordinary prose everywhere.
const SEED_STOPWORDS = new Set([
  'alex', 'user', 'users', 'admin', 'root', 'runner', 'ubuntu', 'debian', 'build', 'builder', 'home', 'test', 'tests',
  'node', 'localhost', 'macbook', 'mac', 'imac', 'macbook-pro', 'macbook-air', 'shared', 'name', 'example', 'default',
  'guest', 'dev', 'developer', 'main', 'claude', 'muxcode', 'harbor', 'tempo', 'github', 'runneradmin',
]);
function seed(kind, raw) {
  const value = (raw ?? '').trim().toLowerCase();
  if (value.length < 4 || SEED_STOPWORDS.has(value)) return;
  if (denylist.some((e) => value.includes(e.value))) return; // already covered by a file entry
  denylist.push({ value, label: `machine ${kind}` });
}
try {
  seed('user name', os.userInfo().username);
  seed('home directory name', basename(os.homedir()));
  seed('host name', os.hostname().replace(/\.(local|lan|localdomain|home|internal)$/i, ''));
} catch {
  // os.userInfo() throws when there is no passwd entry (some containers); the file entries still apply.
}

// ---------------------------------------------------------------------------------------------- scanning

const findings = [];
const seenFindings = new Set();
const skipped = [];
let scannedFiles = 0;
let scannedBlobs = 0;
let scannedCommits = 0;

function addFinding(where, kind, detail) {
  const key = `${where}|${kind}|${detail}`;
  if (seenFindings.has(key)) return;
  seenFindings.add(key);
  findings.push({ where, kind, detail });
}

/** Keeps the first character and the length, and nothing else. Enough to tell two hits apart, not enough to republish. */
function mask(value) {
  const s = String(value);
  if (s.length <= 2) return '*'.repeat(s.length);
  return `${s[0]}${'*'.repeat(Math.min(s.length - 1, 12))}`;
}

/**
 * Locations are printed, and a path can hold the very string this check exists to hide (a folder named after a
 * person, a transcript named after a session id), so paths are redacted as well.
 */
function safe(text) {
  let out = String(text);
  for (const entry of denylist) {
    let i = out.toLowerCase().indexOf(entry.value);
    while (i !== -1) {
      out = `${out.slice(0, i)}***${out.slice(i + entry.value.length)}`;
      i = out.toLowerCase().indexOf(entry.value, i + 3);
    }
  }
  return out.replace(UUID_RE, (m) => (isFixtureUuid(m) ? m : '<uuid>'));
}

function maskEmail(value) {
  const [local, domain = ''] = String(value).split('@');
  const dot = domain.lastIndexOf('.');
  const tld = dot === -1 ? '' : domain.slice(dot); // the TLD alone identifies nobody and helps spot the rule that fired
  return `${mask(local)}@${mask(dot === -1 ? domain : domain.slice(0, dot))}${tld}`;
}

/** Line number of a byte offset, built only when a rule actually matched. */
function lineIndexer(text) {
  let offsets = null;
  return (index) => {
    if (!offsets) {
      offsets = [0];
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) offsets.push(i + 1);
    }
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

const NO_RULES_SKIPPED = new Set();

/**
 * Runs every rule over `text`. `where` is a location prefix; when `withLines` is set the line number is appended.
 * Returns findings rather than pushing them, so the history pass can fold many blobs of one path together.
 */
function scanText(text, where, { withLines = true, skipRules = NO_RULES_SKIPPED } = {}) {
  const out = [];
  const lineOf = lineIndexer(text);
  const at = (index) => (withLines ? `${where}:${lineOf(index)}` : where);
  const push = (index, kind, detail) => out.push({ where: at(index), kind, detail });

  if (!skipRules.has('denylist')) {
    const lower = text.toLowerCase();
    for (const entry of denylist) {
      for (let i = lower.indexOf(entry.value); i !== -1; i = lower.indexOf(entry.value, i + entry.value.length)) {
        push(i, 'denylist', entry.label);
      }
    }
  }

  if (!skipRules.has('home path')) {
    // Case-insensitive, and not only macOS. The lookbehind keeps import paths such as `components/home/HomeView`
    // out of it: only a `/home/` or `/Users/` that starts a path segment of its own counts.
    const re = /(?<![A-Za-z0-9._-])(?:\/users\/|\/home\/|[a-z]:\\users\\)([A-Za-z0-9._-]+)/gi;
    for (const m of text.matchAll(re)) {
      const name = m[1];
      if (!/[A-Za-z]/.test(name)) continue; // /users/42 is an API route, not a home directory
      if (!ALLOWED_HOME_NAMES.has(name.toLowerCase())) push(m.index, 'home path', mask(name));
    }
  }

  if (!skipRules.has('email')) {
    for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) {
      const domain = m[1];
      if (!/[a-z]/i.test(domain.split('.').pop() ?? '')) continue;
      // `'look\n\n@shot.png'` in source: the `n` of an escape sequence is not the start of an address, it is an @mention.
      if (m.index > 0 && text[m.index - 1] === '\\') continue;
      if (!ALLOWED_EMAIL_DOMAINS.some((re) => re.test(domain))) push(m.index, 'email', maskEmail(m[0]));
    }
  }

  if (!skipRules.has('uuid')) {
    for (const m of text.matchAll(UUID_RE)) {
      if (isFixtureUuid(m[0])) continue;
      push(m.index, 'uuid', 'real-looking id');
    }
  }

  if (!skipRules.has('secret')) {
    for (const rule of SECRET_RULES) {
      for (const m of text.matchAll(rule.re)) {
        if (SELF_LABELLED_FAKE.test(m[0])) continue;
        push(m.index, 'secret', rule.kind);
      }
    }
  }

  return out;
}

function rulesSkippedFor(rel) {
  const exemption = RULE_EXEMPTIONS.find((e) => e.path.test(rel));
  return exemption ? exemption.rules : NO_RULES_SKIPPED;
}

// ---------------------------------------------------------------------------------------------- pass 1: working tree

const git = (args, opts = {}) => {
  const res = spawnSync('git', args, {
    cwd: root,
    input: opts.input,
    encoding: opts.encoding ?? 'utf8',
    maxBuffer: 1 << 29,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
};

const insideRepo = git(['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';
// Files git already refuses to track cannot be published, and .claude/, .env and friends are full of absolute paths.
// They are skipped, but reported, so the exclusion is never silent.
const gitIgnored = new Set(
  insideRepo ? (git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']) ?? '').split('\0').filter(Boolean) : [],
);

function scanFile(abs, rel) {
  const size = statSync(abs).size;
  if (size === 0) {
    scannedFiles += 1;
    return;
  }
  if (GLB_EXT.test(rel)) {
    const text = glbText(readGlbHead(abs, size));
    if (text === null) {
      addFinding(rel, 'unreadable glb', 'no glTF JSON chunk that parses, so its names and URIs cannot be checked');
      return;
    }
    scannedFiles += 1;
    for (const f of scanText(text, `${rel} (glTF JSON)`, { withLines: false, skipRules: rulesSkippedFor(rel) })) {
      addFinding(f.where, f.kind, f.detail);
    }
    return;
  }
  if (size > MAX_BYTES) {
    skipped.push({ rel, reason: `over ${MAX_BYTES / 1024 / 1024} MiB` });
    return;
  }
  const buf = readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0) && !TEXT_EXT.test(rel)) {
    skipped.push({ rel, reason: 'binary (NUL byte)' });
    return;
  }
  scannedFiles += 1;
  for (const f of scanText(buf.toString('utf8'), rel, { skipRules: rulesSkippedFor(rel) })) {
    addFinding(f.where, f.kind, f.detail);
  }
}

function scanName(rel) {
  // File and directory names ship too: a folder named after a person or a transcript named after a session id.
  for (const f of scanText(rel, `${rel} (name)`, { withLines: false })) addFinding(f.where, f.kind, f.detail);
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs);
    if (SKIP_PATHS.has(rel)) {
      skipped.push({ rel, reason: 'excluded path' });
      continue;
    }
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        skipped.push({ rel, reason: 'excluded directory' });
        continue;
      }
      if (gitIgnored.has(`${rel}/`)) {
        skipped.push({ rel, reason: 'gitignored' });
        continue;
      }
      scanName(rel);
      walk(abs);
    } else if (entry.isFile()) {
      // In a linked worktree (`git worktree add`) or a submodule, `.git` is a file: git's pointer to the real repository, holding its
      // absolute path. It is never repo content (git cannot track a `.git`), so it is skipped like the `.git` directory.
      if (rel === '.git') {
        skipped.push({ rel, reason: 'git pointer file' });
        continue;
      }
      if (gitIgnored.has(rel)) {
        skipped.push({ rel, reason: 'gitignored' });
        continue;
      }
      scanName(rel);
      scanFile(abs, rel);
    }
  }
}

walk(root);

// ---------------------------------------------------------------------------------------------- pass 2: git identity

let gitPassRan = false;
let gitIdentityFindings = 0;
let gitNameFindings = 0;

/**
 * `git config muxcode.publicCommitNames true`: this clone's maintainer publishes under their real name, as on their GitHub
 * profile, so the denylist skips the name on a commit (and user.name). Only names: an email, a message or a file holding
 * the same entry is still a finding. Per clone (local git config), so it never switches on for a contributor.
 */
const publicCommitNames =
  insideRepo && git(['config', '--type=bool', '--get', 'muxcode.publicCommitNames'])?.trim() === 'true';

/**
 * The identity this repo publishes under (`git config user.email`, e.g. a GitHub noreply address): it is on every commit
 * by choice, so the email rule would only repeat itself. The denylist still applies to it, and so does every rule when
 * the same address appears in a FILE, where it does not belong.
 */
const publishedEmail = (insideRepo ? git(['config', '--get', 'user.email'])?.trim() : '')?.toLowerCase();

function scanIdentity(value, where, { noreplyIsFine = false, isName = false } = {}) {
  if (!value) return;
  // The repo's own commit address is on every commit by choice, so the email rule would only repeat the obvious. Every
  // other rule still applies to it, and so does the email rule wherever the address turns up in a FILE.
  //
  // In a commit's author/committer fields a GitHub noreply address is fine for anyone, not only for the configured one:
  // it is the address GitHub itself gives an author who keeps their email private, and a fork or a fresh clone carries the
  // maintainers' addresses in `git log` while its own `user.email` says something else. Without this, the first contributor
  // to run the check would fail it on somebody else's commits.
  // GitHub's own committer address (`noreply` at github.com) is on every commit merged or squashed in the web UI: it names
  // GitHub, not a person.
  const isOwn = publishedEmail && value.toLowerCase() === publishedEmail;
  const isCommitNoreply = noreplyIsFine && /(@users\.noreply\.github\.com|^noreply@github\.com)$/i.test(value);
  const skipRules = new Set();
  if (isOwn || isCommitNoreply) skipRules.add('email');
  if (isName && publicCommitNames) skipRules.add('denylist');
  for (const f of scanText(value, where, { withLines: false, skipRules })) {
    gitIdentityFindings += 1;
    if (isName) gitNameFindings += 1;
    addFinding(f.where, 'git identity', f.detail);
  }
}

if (insideRepo && !worktreeOnly) {
  gitPassRan = true;
  scanIdentity(git(['config', '--get', 'user.name'])?.trim(), 'git config user.name', { isName: true });
  scanIdentity(git(['config', '--get', 'user.email'])?.trim(), 'git config user.email');

  const logValues = (format) =>
    new Set((git(['log', '--all', `--format=${format}`]) ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
  for (const value of logValues('%an%n%cn')) scanIdentity(value, 'git log (author/committer name)', { isName: true });
  for (const value of logValues('%ae%n%ce')) scanIdentity(value, 'git log (author/committer email)', { noreplyIsFine: true });

  for (const line of (git(['config', '--get-regexp', '^remote\\..*\\.url']) ?? '').split('\n')) {
    if (!line.trim()) continue;
    scanIdentity(line.slice(line.indexOf(' ') + 1).trim(), 'git remote url');
  }
}

// ---------------------------------------------------------------------------------------------- pass 3: git history

if (insideRepo && !worktreeOnly) {
  // Fold the many historical versions of one path into a single finding, with the number of blobs behind it.
  const historyHits = new Map(); // `${path}|${kind}|${detail}` -> { path, kind, detail, blobs:Set }
  const noteHit = (path, kind, detail, sha) => {
    const key = `${path}|${kind}|${detail}`;
    const hit = historyHits.get(key) ?? { path, kind, detail, blobs: new Set() };
    hit.blobs.add(sha);
    historyHits.set(key, hit);
  };

  const objects = (git(['rev-list', '--objects', '--all']) ?? '').split('\n').filter(Boolean);
  const pathOf = new Map();
  const historyPaths = new Set();
  for (const line of objects) {
    const sha = line.slice(0, 40);
    const path = line.slice(41);
    if (path) {
      if (!pathOf.has(sha)) pathOf.set(sha, path);
      historyPaths.add(path);
    }
  }

  // Deleted names are as telling as deleted content.
  for (const path of historyPaths) {
    for (const f of scanText(path, path, { withLines: false })) noteHit(path, f.kind, f.detail, 'path');
  }

  const shas = [...pathOf.keys()];
  const meta = (git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)', '--buffer'], { input: shas.join('\n') }) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' '));
  const wanted = [];
  for (const [sha, type, size] of meta) {
    if (type !== 'blob') continue;
    const path = pathOf.get(sha) ?? '(unknown path)';
    if (SKIP_PATHS.has(path) || [...SKIP_PATHS].some((p) => path.startsWith(`${p}/`))) {
      skipped.push({ rel: `history ${path}`, reason: 'excluded path' });
      continue;
    }
    if (Number(size) > MAX_BYTES) {
      skipped.push({ rel: `history ${path}`, reason: `over ${MAX_BYTES / 1024 / 1024} MiB` });
      continue;
    }
    wanted.push(sha);
  }

  if (wanted.length) {
    const res = spawnSync('git', ['cat-file', '--batch', '--buffer'], {
      cwd: root,
      input: wanted.join('\n'),
      maxBuffer: 1 << 29,
    });
    const buf = res.status === 0 && !res.error ? res.stdout : Buffer.alloc(0);
    let off = 0;
    while (off < buf.length) {
      const nl = buf.indexOf(10, off);
      if (nl === -1) break;
      const [sha, , sizeText] = buf.toString('utf8', off, nl).split(' ');
      const size = Number(sizeText);
      if (!Number.isFinite(size)) break;
      const start = nl + 1;
      const content = buf.subarray(start, start + size);
      off = start + size + 1; // objects are separated by a newline
      const path = pathOf.get(sha) ?? '(unknown path)';
      if (GLB_EXT.test(path)) {
        const text = glbText(content);
        if (text === null) {
          noteHit(path, 'unreadable glb', 'no glTF JSON chunk that parses, so its names and URIs cannot be checked', sha);
          continue;
        }
        scannedBlobs += 1;
        for (const f of scanText(text, path, { withLines: false, skipRules: rulesSkippedFor(path) })) {
          noteHit(path, f.kind, f.detail, sha);
        }
        continue;
      }
      if (content.subarray(0, 8000).includes(0) && !TEXT_EXT.test(path)) {
        skipped.push({ rel: `history ${path}`, reason: 'binary (NUL byte)' });
        continue;
      }
      scannedBlobs += 1;
      for (const f of scanText(content.toString('utf8'), path, { withLines: false, skipRules: rulesSkippedFor(path) })) {
        noteHit(path, f.kind, f.detail, sha);
      }
    }
  }

  // Commit messages ship with the history as well.
  const log = git(['log', '--all', '--format=%x00%H%n%B']) ?? '';
  for (const chunk of log.split('\0')) {
    if (!chunk.trim()) continue;
    const nl = chunk.indexOf('\n');
    const sha = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
    const message = nl === -1 ? '' : chunk.slice(nl + 1);
    scannedCommits += 1;
    for (const f of scanText(message, '', { withLines: false })) {
      noteHit(`commit message ${sha.slice(0, 7)}`, f.kind, f.detail, sha);
    }
  }

  for (const hit of historyHits.values()) {
    const count = hit.blobs.has('path') && hit.blobs.size === 1 ? 'path only' : `${hit.blobs.size} object(s)`;
    addFinding(`history ${hit.path}`, hit.kind, `${hit.detail} — ${count}`);
  }
}

// ---------------------------------------------------------------------------------------------- report

const skipCounts = new Map();
for (const s of skipped) skipCounts.set(s.reason, (skipCounts.get(s.reason) ?? 0) + 1);

const scope = [`${scannedFiles} file(s)`];
if (gitPassRan) scope.push(`${scannedBlobs} history blob(s)`, `${scannedCommits} commit message(s)`);
console.log(`check-privacy: scanned ${scope.join(', ')} with ${denylist.length} denylist entries`);
if (worktreeOnly) console.log('check-privacy: git identity and history passes skipped (--worktree-only)');
else if (!insideRepo) console.log('check-privacy: not a git repository — identity and history passes skipped');

if (skipped.length) {
  const summary = [...skipCounts].map(([reason, n]) => `${n} ${reason}`).join(', ');
  console.log(`check-privacy: skipped ${skipped.length} path(s): ${summary}`);
  if (!quiet) for (const s of skipped) console.log(`  skipped ${safe(s.rel)}  (${s.reason})`);
}

if (findings.length) {
  console.error(`check-privacy: ${findings.length} possible personal-data leak(s)`);
  const shown = quiet ? findings.slice(0, 20) : findings;
  for (const f of shown) console.error(`  ${safe(f.where)}  [${f.kind}] ${f.detail}`);
  if (findings.length > shown.length) console.error(`  … and ${findings.length - shown.length} more`);
  console.error('check-privacy: values are masked on purpose — open the location to see what matched.');
  if (findings.some((f) => f.where.startsWith('history ')) || gitIdentityFindings) {
    console.error('check-privacy: hits in git identity or history cannot be fixed by editing files. Publish from a fresh');
    console.error('  history (git checkout --orphan) or rewrite the existing one, and set the repo identity accordingly.');
  }
  if (gitNameFindings && !publicCommitNames) {
    console.error('check-privacy: if a name hit is your own name on your own commits and you publish under it, run');
    console.error('  `git config muxcode.publicCommitNames true` in this clone: it accepts names on commits, nothing else.');
  }
  process.exit(1);
}
console.log('check-privacy: clean');
