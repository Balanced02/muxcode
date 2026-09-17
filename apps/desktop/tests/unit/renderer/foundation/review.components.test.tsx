// @vitest-environment jsdom
// Adversarial review (renderer-foundation): modal focus trap / esc / scrim, markdown code + links, diff parsing edge cases, usage text.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AccountUsageState } from '@shared/models';
import { Button } from '../../../../src/renderer/src/components/ui/Button';
import { Dialog, DialogSearchHeader } from '../../../../src/renderer/src/components/ui/Dialog';
import { DiffView } from '../../../../src/renderer/src/components/ui/DiffView';
import { IconButton } from '../../../../src/renderer/src/components/ui/IconButton';
import { Markdown } from '../../../../src/renderer/src/components/ui/Markdown';
import { UsageMini } from '../../../../src/renderer/src/components/ui/UsageMini';
import { api } from '../../../../src/renderer/src/lib/api';
import { diffStrings, parseUnifiedPatch } from '../../../../src/renderer/src/lib/diff';
import { formatDuration, formatPct, formatResetTime, windowPct } from '../../../../src/renderer/src/lib/format';
import { Search, X } from 'lucide-react';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

function ModalHarness({ onOpenChange }: { onOpenChange(o: boolean): void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button">outside</button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          onOpenChange(o);
          setOpen(o);
        }}
        title="Account switcher"
        footerLabel="Account switcher"
      >
        <DialogSearchHeader icon={Search} placeholder="Search accounts for this session…" aria-label="Search accounts" />
        <Button>First action</Button>
        <IconButton icon={X} label="Last action" tooltip={false} />
      </Dialog>
    </>
  );
}

describe('Dialog (DESIGN §4 modal)', () => {
  it('moves focus inside, traps Tab / Shift+Tab, and hides the rest of the page from assistive tech', async () => {
    render(<ModalHarness onOpenChange={() => {}} />);
    await tick();
    const dialog = screen.getByRole('dialog', { name: 'Account switcher' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const search = screen.getByRole('textbox', { name: 'Search accounts' });
    const last = screen.getByRole('button', { name: 'Last action' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    // the trigger outside is inert for screen readers while the modal is open
    expect(screen.queryByRole('button', { name: 'outside' })).toBeNull();
    // footer hint bar
    expect(dialog.textContent).toContain('Navigate');
    expect(dialog.textContent).toContain('esc');
  });

  it('closes on Escape', async () => {
    const onOpenChange = vi.fn();
    render(<ModalHarness onOpenChange={onOpenChange} />);
    await tick();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Radix defers an outside pointerdown to the following click (Dialog `deferPointerDownOutside`), so replay the browser sequence.
  const browserClick = async (el: Element) => {
    fireEvent.pointerDown(el, { button: 0 });
    fireEvent.mouseDown(el, { button: 0 });
    fireEvent.pointerUp(el, { button: 0 });
    fireEvent.mouseUp(el, { button: 0 });
    fireEvent.click(el, { button: 0 });
    await tick();
  };

  it('closes when the scrim is clicked, not when the content is', async () => {
    const onOpenChange = vi.fn();
    render(<ModalHarness onOpenChange={onOpenChange} />);
    await tick();
    await tick();
    await browserClick(screen.getByRole('button', { name: 'First action' }));
    await browserClick(screen.getByRole('dialog'));
    expect(onOpenChange).not.toHaveBeenCalled();
    const scrim = document.querySelector<HTMLElement>('.bg-scrim');
    expect(scrim).not.toBeNull();
    expect(scrim!.className).toContain('no-drag');   // the scrim over the title bar must not become a window drag area
    await browserClick(scrim!);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Markdown code + links', () => {
  it('keeps inline code inline even when the span wraps across source lines', () => {
    const { container } = render(<Markdown plainCode>{'Run `npm\ntest` now.'}</Markdown>);
    expect(container.querySelector('pre')).toBeNull();
    expect(container.querySelector('p code')?.textContent).toBe('npm test');
  });

  it('renders fenced blocks without a language, indented blocks and language fences as code blocks', () => {
    const md = '```\nplain one\n```\n\n    indented()\n\n```tsx title="x"\nconst a = <A />;\n```';
    const { container } = render(<Markdown plainCode>{md}</Markdown>);
    const pres = [...container.querySelectorAll('pre')];
    expect(pres.map((p) => p.textContent?.trim())).toEqual(['plain one', 'indented()', 'const a = <A />;']);
    expect(screen.getByText('tsx')).toBeTruthy();                // language label from language-tsx
    expect(container.querySelectorAll('p code')).toHaveLength(0);
  });

  it('middle-click on a link never navigates or opens a window; data: and vbscript: links are inert', () => {
    const open = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    render(<Markdown plainCode>{'[site](https://example.com) [d](data:text/html,hi) [v](vbscript:x) [p](//example.com)'}</Markdown>);
    const link = screen.getByRole('link', { name: 'site' });
    const aux = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(aux);
    expect(aux.defaultPrevented).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('renders images as text (no remote fetch) and no raw HTML inside tables', () => {
    const { container } = render(<Markdown plainCode>{'![tracker](https://example.com/p.png)\n\n| a |\n|---|\n| <img src=x onerror=alert(1)> |'}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('[image: tracker]');
  });
});

describe('parseUnifiedPatch edge cases', () => {
  it('does not read the next file header of a plain `diff -u` concatenation as changed lines', () => {
    const patch = [
      '--- a/one.ts', '+++ b/one.ts', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new',
      '--- a/two.ts', '+++ b/two.ts', '@@ -5 +5 @@', '-x', '+y',
    ].join('\n');
    const d = parseUnifiedPatch(patch);
    expect([d.additions, d.deletions]).toEqual([2, 2]);
    expect(d.rows.filter((r) => r.kind === 'del').map((r) => r.text)).toEqual(['old', 'x']);
    expect(d.rows.find((r) => r.text === 'y')).toMatchObject({ kind: 'add', newNo: 5 });
  });

  it('handles a hunk header without counts, a blank context line without its leading space, and a note after the last line', () => {
    const d = parseUnifiedPatch(['@@ -3,3 +3,3 @@', ' a', '', '-b', '+B', '\\ No newline at end of file', 'trailing garbage'].join('\n'));
    expect(d.rows.map((r) => r.kind)).toEqual(['hunk', 'context', 'context', 'del', 'add', 'note']);
    expect(d.rows[2]).toMatchObject({ text: '', oldNo: 4, newNo: 4 });
    const single = parseUnifiedPatch('@@ -1 +1 @@\n-a\n+b\n+c\n');
    expect([single.additions, single.deletions]).toEqual([1, 1]);   // +c is outside the declared hunk
  });

  it('ends a truncated hunk at the next `diff --git` header', () => {
    const d = parseUnifiedPatch(['diff --git a/a b/a', '@@ -1,50 +1,50 @@', ' x', 'diff --git a/b b/b', '--- a/b', '+++ b/b', '@@ -1 +1 @@', '-p', '+q'].join('\n'));
    expect([d.additions, d.deletions]).toEqual([1, 1]);
    expect(d.newPath).toBe('b');
  });

  it('treats an empty patch and CRLF patches sanely', () => {
    expect(parseUnifiedPatch('').rows).toEqual([]);
    const d = parseUnifiedPatch('@@ -1 +1 @@\r\n-a\r\n+b\r\n');
    expect(d.rows.map((r) => r.text)).toEqual(['@@ -1 +1 @@', 'a', 'b']);
  });

  it('renders a very large patch without overflowing the call stack', () => {
    const n = 150_000;
    const patch = [`@@ -1,0 +1,${n} @@`, ...Array.from({ length: n }, (_, i) => `+line ${i}`)].join('\n');
    const { container } = render(<DiffView path="big.txt" patch={patch} />);
    expect(container.querySelectorAll('[data-kind="add"]')).toHaveLength(12);
    expect(screen.getByRole('button', { name: `Show all ${n} lines` })).toBeTruthy();
  });

  it('diffStrings: identical strings give no rows; deleting everything and adding to empty both count', () => {
    expect(diffStrings('same', 'same').rows).toEqual([]);
    expect(diffStrings('a\nb', '')).toMatchObject({ additions: 0, deletions: 2 });
    expect(diffStrings('', 'a')).toMatchObject({ additions: 1, deletions: 0 });
    expect(diffStrings('', 'a').rows.some((r) => r.kind === 'note')).toBe(false);
  });
});

describe('usage text (delegates to shared/usage/format, TF 7.3)', () => {
  it('rounds durations down and never shows an exhausted 100 % early', () => {
    expect(formatDuration(59 * 60_000 + 40_000)).toBe('59m');
    expect(formatDuration(119 * 60_000 + 40_000)).toBe('1h 59m');
    expect(formatDuration(20_000)).toBe('<1m');
    expect(formatPct(99.6)).toBe('99%');
    expect(formatPct(100)).toBe('100%');
    expect(formatPct(undefined)).toBe('—');
    expect(formatResetTime(Number.NaN)).toBe('');
  });

  it('UsageMini shows 0 % for a window whose reset has passed and warns from 85 %', () => {
    const now = 1_000_000;
    const usage: AccountUsageState = {
      accountId: 'a', probing: false,
      snapshot: {
        accountId: 'a', observedAt: 0, source: 'live',
        windows: [
          { key: 'five_hour', label: '5-hour', usedPct: 100, resetsAt: now - 1 },
          { key: 'seven_day', label: 'Weekly', usedPct: 99.6, resetsAt: now + 60_000 },
        ],
      },
    };
    expect(windowPct(usage.snapshot!.windows[0], now)).toBe(0);
    const { container } = render(<UsageMini usage={usage} now={now} />);
    const el = container.querySelector('[role="img"]')!;
    expect(el.getAttribute('aria-label')).toBe('5-hour usage 0%, weekly usage 99%');
    expect(el.querySelector('.text-error')).toBeNull();
    expect(el.querySelector('.text-warning')?.textContent).toBe('99%');
  });
});
