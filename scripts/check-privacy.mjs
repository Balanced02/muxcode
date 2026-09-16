#!/usr/bin/env node
// Fails when personal data would be published with this public repo.
// Checks every project file (except build output and dependencies) for:
//   1. substrings listed in .personal-denylist (local-only, gitignored, one case-insensitive entry per line), and
//   2. generic leaks: home paths of real users (/Users/<name>) and email addresses outside placeholder domains.
// Usage: node scripts/check-privacy.mjs [--quiet]

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', '.git', 'test-results', 'playwright-report', '.vitest']);
const SKIP_PATHS = new Set(['.personal-denylist', 'designs/exports', 'package-lock.json']);
const MAX_BYTES = 8 * 1024 * 1024;
const TEXT_EXT = /\.(?:[cm]?[jt]sx?|json|md|css|html|ya?ml|txt|sh)$/i;

const ALLOWED_HOME_NAMES = new Set(['alex', 'runner', 'user', 'you', 'example', 'Shared', 'name', 'me']);
const ALLOWED_EMAIL_DOMAINS = [/(^|\.)example(\.[a-z]+)?$/i, /^acme\.example$/i, /^anthropic\.com$/i, /users\.noreply\.github\.com$/i];

const denylist = existsSync(join(root, '.personal-denylist'))
  ? readFileSync(join(root, '.personal-denylist'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.toLowerCase())
  : [];

const findings = [];

function scanFile(abs, rel) {
  const size = statSync(abs).size;
  if (size === 0 || size > MAX_BYTES) return;
  const buf = readFileSync(abs);
  // binary: skipped, except .pen (it holds design text) and source/doc files, which are scanned even when they contain a NUL byte
  if (buf.subarray(0, 8000).includes(0) && !rel.endsWith('.pen') && !TEXT_EXT.test(rel)) return;
  const lines = buf.toString('utf8').split('\n');
  lines.forEach((line, i) => {
    const lower = line.toLowerCase();
    for (const entry of denylist) {
      if (lower.includes(entry)) findings.push({ rel, line: i + 1, kind: 'denylist', detail: entry });
    }
    for (const m of line.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)) {
      if (!ALLOWED_HOME_NAMES.has(m[1])) findings.push({ rel, line: i + 1, kind: 'home path', detail: m[0] });
    }
    for (const m of line.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) {
      const domain = m[1];
      if (!/[a-z]/i.test(domain.split('.').pop() ?? '')) continue;
      if (!ALLOWED_EMAIL_DOMAINS.some((re) => re.test(domain))) findings.push({ rel, line: i + 1, kind: 'email', detail: m[0] });
    }
  });
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs);
    if (SKIP_PATHS.has(rel)) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(abs);
    } else if (entry.isFile()) {
      scanFile(abs, rel);
    }
  }
}

walk(root);

if (findings.length) {
  const quiet = process.argv.includes('--quiet');
  console.error(`check-privacy: ${findings.length} possible personal-data leak(s)`);
  const shown = quiet ? findings.slice(0, 20) : findings;
  for (const f of shown) console.error(`  ${f.rel}:${f.line}  [${f.kind}] ${f.detail}`);
  if (quiet && findings.length > shown.length) console.error(`  … and ${findings.length - shown.length} more`);
  process.exit(1);
}
console.log(`check-privacy: clean (${denylist.length} denylist entries checked)`);
