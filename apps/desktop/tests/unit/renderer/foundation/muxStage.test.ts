// `.mux-stage` (DESIGN §6.1 "Agents view styles", Night shift): the Office view is a night-time room, so its canvas, HUD and
// close-up stay dark in the light theme. The stage re-declares the dark token block, the `light:` / `dark:` variants treat
// everything inside a stage as dark (at zero specificity), and highlighted code inside it uses the dark shiki set.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../../../../src/renderer/src/styles/globals.css'), 'utf8');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The custom properties a rule block (found by its exact selector text) declares. */
function tokens(selector: RegExp): Set<string> {
  const m = selector.exec(code);
  expect(m, `block ${selector}`).toBeTruthy();
  const start = code.indexOf('{', m!.index);
  let depth = 0;
  let end = start;
  for (; end < code.length; end++) {
    if (code[end] === '{') depth++;
    else if (code[end] === '}' && --depth === 0) break;
  }
  return new Set([...code.slice(start, end).matchAll(/(--mux-[\w-]+)\s*:/g)].map((x) => x[1]!));
}

describe('.mux-stage', () => {
  it('re-declares the dark token block, with color-scheme dark', () => {
    expect(code).toMatch(/:root,\s*\.mux-stage\s*\{\s*color-scheme: dark;/);
  });

  it('overrides every token the light theme sets, so nothing light leaks onto the stage', () => {
    const dark = tokens(/:root,\s*\.mux-stage\s*\{/);
    const light = tokens(/:root\[data-theme='light'\]\s*\{/);
    expect(light.size).toBeGreaterThan(20);
    expect([...light].filter((t) => !dark.has(t))).toEqual([]);
  });

  it('keeps the variants at zero specificity and treats a stage as dark', () => {
    expect(code).toContain("@custom-variant light (&:where([data-theme='light']:not(.mux-stage *), [data-theme='light'] *:not(.mux-stage, .mux-stage *)));");
    expect(code).toContain("@custom-variant dark (&:where(:root:not([data-theme='light']), :root:not([data-theme='light']) *, .mux-stage, .mux-stage *));");
  });

  it('gives code on the stage the dark shiki colours in the light theme', () => {
    expect(code).toMatch(/:root\[data-theme='light'\] \.mux-stage \.shiki-token\s*\{\s*color: var\(--shiki-dark, inherit\);/);
  });

  it('stops the Agents views\' live loops (and the web monitor\'s loading bar) under reduced motion', () => {
    expect(code).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.mux-live-pulse,\s*\.mux-ghost-breathe,\s*\.mux-web-loading,\s*\.mux-return-pulse\s*\{\s*animation-name: none;/);
    // A session back from its own window (DESIGN §6.20): its row's one-time fill runs once, and not at all under reduced motion.
    expect(code).toMatch(/@utility mux-return-pulse \{\s*animation: mux-return-pulse 1\.6s ease-out 1;/);
    // The web monitor's loading bar holds still as a 40 % segment (the desk texture paints it that way).
    expect(code).toMatch(/\.mux-web-loading\s*\{\s*width: 40%;\s*transform: none;/);
  });
});
