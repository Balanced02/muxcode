// Focus ring (DESIGN §7): the ring colour is set on every element up front, so `transition-colors` (which includes outline-color in
// Tailwind v4) never animates a Tab ring from currentColor (black in light) to primary. Only outline-style changes on focus.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../../../../src/renderer/src/styles/globals.css'), 'utf8');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('focus ring colour', () => {
  it('every element carries --mux-focus as its outline colour in the base layer', () => {
    expect(code).toMatch(/\*,\s*::before,\s*::after\s*\{\s*outline-color: var\(--mux-focus\);\s*\}/);
  });

  it('the focus rules never use the outline shorthand (it resets outline-color to currentColor)', () => {
    const rules = [...code.matchAll(/:focus(?:-visible|:not\(:focus-visible\))\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    expect(rules.length).toBeGreaterThanOrEqual(3);   // :focus-visible, :focus:not(:focus-visible), the focus-ring utility
    for (const body of rules) expect(body).not.toMatch(/(^|[\s;])outline:/);
    expect(code).toMatch(/:focus:not\(:focus-visible\)\s*\{\s*outline-style: none;\s*\}/);
  });
});
