// DESIGN §2: the inbox uses design tokens only, so light is first-class. No hard-coded hex colours in its components.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../../../src/renderer/src/components/mission/inbox');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

/** Source without comments (a comment may name a sample colour; code may not use one). */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('inbox design tokens', () => {
  it('has no #hex literals outside comments', () => {
    const offenders = files(ROOT).flatMap((f) => {
      const hits = code(readFileSync(f, 'utf8')).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
      return hits.map((h) => `${f.slice(ROOT.length + 1)}: ${h}`);
    });
    expect(files(ROOT).length).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });
});
