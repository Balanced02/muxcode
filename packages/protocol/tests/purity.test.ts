// The package may import only @shared, its own modules and the pure-JS crypto libraries: the identical code runs in Electron main and in
// Hermes on the phone, so one `node:crypto` in here is a mobile app that crashes at start (docs/REMOTE.md §2.1). @noble/* and fflate are
// plain JavaScript with no native binding and no node built-in, which is why the crypto layer could be written against them at all.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('../src', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

/** Every module specifier in `from '…'`, `import('…')` and `require('…')`. */
function specifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/from\s+'([^']+)'/g)) out.push(m[1]!);
  for (const m of text.matchAll(/import\s*\(\s*'([^']+)'\s*\)/g)) out.push(m[1]!);
  for (const m of text.matchAll(/require\s*\(\s*'([^']+)'\s*\)/g)) out.push(m[1]!);
  return out;
}

describe('packages/protocol purity', () => {
  const files = sources(srcDir);

  it('has sources to check', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('imports only @shared, its own relative modules and the pure-JS crypto libraries', () => {
    // Anything added here has to run in Hermes: no native binding, no node built-in, no bundler-only resolution.
    const RUNTIME_SAFE = [/^@noble\/(?:ciphers|curves|hashes)\//, /^fflate$/];
    const offenders: string[] = [];
    for (const file of files) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        const ok = spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('@shared/')
          || RUNTIME_SAFE.some((re) => re.test(spec));
        if (!ok) offenders.push(`${file.slice(srcDir.length + 1)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('names no node, electron or react-native module', () => {
    const banned = /(?:^|\b)(?:node:[a-z_]+|electron|react|react-dom|react-native|fs|path|crypto|os|child_process|worker_threads)$/;
    const offenders: string[] = [];
    for (const file of files) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        // Relative specifiers are this package's own modules and can never be a host builtin. Skipping them is not a loophole, it
        // is the difference between `from 'crypto'` and `from './crypto'` — and this package owns a `crypto.ts`.
        if (spec.startsWith('./') || spec.startsWith('../')) continue;
        if (banned.test(spec)) offenders.push(`${file.slice(srcDir.length + 1)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('touches no runtime-specific global', () => {
    // Not a lint rule, a smoke test: `types: []` in tsconfig.json already rejects node globals at typecheck time, and the DOM lib is
    // only there for shared's own `URL`/`File` references. Comments and string literals are stripped first, because prose about a
    // terminal "window" or a reference to `transcript/window.ts` is not a use of `window`.
    const banned = /\b(?:process|Buffer|__dirname|__filename|window|document|localStorage|navigator)\s*(?:\.|\[)/;
    const offenders: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\]|\\.)*`/g, '``');
      if (banned.test(code)) offenders.push(file.slice(srcDir.length + 1));
    }
    expect(offenders).toEqual([]);
  });
});
