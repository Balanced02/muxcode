// No focus theft, ever (ARCHITECTURE §5.19, §5.19a, TF 5.14): nothing in the agent browser may raise or activate Chrome's window — with or
// without "Show window". This reads every file of src/main/browser and fails on the calls that would: activating a target, bringing a page
// to front, a page script focusing its window, or a tab made with context.newPage() (which Chrome shows, and macOS then activates) outside
// openBackgroundPage's one fallback. Comments may name them (to say why they are not used); code may not. The one element focus() that is
// allowed — the <select> answered in MuxCode, inside the page — carries the marker `muxcode-allow-focus`.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../../../src/main/browser');

interface Hit { file: string; line: number; text: string; rule: string }

function scan(): Hit[] {
  const hits: Hit[] = [];
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))) {
    const lines = fs.readFileSync(path.join(DIR, file), 'utf8').split('\n');
    lines.forEach((raw, i) => {
      const text = raw.trim();
      if (text.startsWith('//') || text.startsWith('*') || text.startsWith('/*')) return;   // a comment naming a call is not the call
      const code = text.replace(/\s\/\/ (?!muxcode-allow-focus).*$/, '');
      const rules: [string, boolean][] = [
        ['bringToFront(', code.includes('bringToFront(')],
        ["'Page.bringToFront'", code.includes("'Page.bringToFront'") || code.includes('"Page.bringToFront"')],
        ['activateTarget', code.includes('activateTarget')],
        ['window.focus(', code.includes('window.focus(')],
        ['.focus() in a page script', /\.focus\(/.test(code) && !code.includes('muxcode-allow-focus')],
        ['context.newPage(', code.includes('context.newPage(') && !(file === 'BrowserSession.ts' && code.includes('if (!browser) return { page: await context.newPage() }'))],
      ];
      for (const [rule, hit] of rules) if (hit) hits.push({ file, line: i + 1, text, rule });
    });
  }
  return hits;
}

describe('no focus theft in the agent browser (§5.19)', () => {
  it('never activates a target, brings a page to front, focuses a window or opens a tab Chrome would show', () => {
    expect(scan()).toEqual([]);
  });

  it('allows exactly one element focus (the <select> answered in MuxCode) and one newPage (openBackgroundPage\'s fallback)', () => {
    const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n');
    expect(all.match(/muxcode-allow-focus/g)).toHaveLength(1);
    expect(all.match(/context\.newPage\(\)/g)?.length).toBeGreaterThanOrEqual(1);
    expect(all.split('\n').filter((l) => l.includes('context.newPage()') && !l.trim().startsWith('*') && !l.trim().startsWith('//'))).toHaveLength(1);
    // Every tab the agent browser makes is a background target.
    expect(all).toContain("cdp.send('Target.createTarget', { url: 'about:blank', background: true })");
  });
});
