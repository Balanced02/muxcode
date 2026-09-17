// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AccountChip, AccountLabel, AccountMonogram, AccountTag } from '../../../../src/renderer/src/components/ui/Account';
import { UsageMini } from '../../../../src/renderer/src/components/ui/UsageMini';
import { DiffView } from '../../../../src/renderer/src/components/ui/DiffView';
import { Markdown, isExternalHref } from '../../../../src/renderer/src/components/ui/Markdown';
import { api } from '../../../../src/renderer/src/lib/api';
import { diffStrings, parseUnifiedPatch } from '../../../../src/renderer/src/lib/diff';
import { formatLineStats, formatUsageMini, timeAgo } from '../../../../src/renderer/src/lib/format';
import type { AccountUsageState } from '@shared/models';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const work = { id: 'acc-claude-work', alias: 'claude-work', monogram: 'CW', color: '#8C7AE6' };
const personal = { id: 'acc-claude', alias: 'claude', monogram: 'CL', color: '#D97757' };

describe('AccountMonogram', () => {
  it('renders the stored monogram, alias as accessible name, and account-coloured tint', () => {
    render(<AccountMonogram account={work} size={28} />);
    const badge = screen.getByRole('img', { name: 'claude-work' });
    expect(badge.textContent).toBe('CW');
    expect(badge.style.width).toBe('28px');
    expect(badge.style.backgroundColor).toContain('#8C7AE6');
    expect(badge.style.boxShadow).toBe('');
  });

  it('derives the monogram from the alias when absent, supports outline and decorative', () => {
    const { container } = render(
      <>
        <AccountMonogram account={{ alias: 'my-team-acct', color: '#4E9F72' }} size={16} variant="outline" decorative />
        <AccountMonogram monogram="CO" color="#5B8DEF" size={32} shape="circle" />
      </>,
    );
    const [first, second] = [...container.querySelectorAll<HTMLElement>('[data-monogram]')];
    expect(first!.textContent).toBe('MT');
    expect(first!.getAttribute('aria-hidden')).toBe('true');
    expect(first!.style.boxShadow).toContain('#4E9F72');
    expect(second!.style.borderRadius).toBe('999px');
    expect(second!.textContent).toBe('CO');
  });
});

describe('AccountChip / AccountLabel / AccountTag', () => {
  it('default chip shows the dot + alias and is a button', () => {
    const onClick = vi.fn();
    render(<AccountChip account={personal} onClick={onClick} />);
    const button = screen.getByRole('button', { name: /claude/ });
    expect(button.textContent).toContain('claude');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('session variant shows the monogram, caption, mono alias and ⌘⇧A', () => {
    render(<AccountChip account={work} variant="session" />);
    const button = screen.getByRole('button', { name: 'Session account: claude-work' });
    expect(button.textContent).toContain('Session account');
    expect(button.textContent).toContain('claude-work');
    expect(button.textContent).toContain('⌘⇧A');
    expect(button.querySelector('[data-monogram="CW"]')).not.toBeNull();
  });

  it('falls back to a placeholder without an account; label and tag show the alias', () => {
    render(
      <>
        <AccountChip account={null} placeholder="Pick an account" />
        <AccountLabel account={work} />
        <AccountTag account={personal} />
      </>,
    );
    expect(screen.getByRole('button').textContent).toContain('Pick an account');
    expect(screen.getByText('claude-work')).toBeTruthy();
    expect(screen.getByText('claude')).toBeTruthy();
  });
});

describe('UsageMini', () => {
  const usage: AccountUsageState = {
    accountId: 'acc-claude', probing: false,
    snapshot: {
      accountId: 'acc-claude', observedAt: 0, source: 'probe',
      windows: [
        { key: 'five_hour', label: '5-hour', usedPct: 12.4, resetsAt: null },
        { key: 'seven_day', label: 'Weekly', usedPct: 40, resetsAt: null },
      ],
    },
  };

  it('renders "5h 12% · wk 40%" from the usage windows', () => {
    render(<UsageMini usage={usage} />);
    const el = screen.getByRole('img');
    expect(el.textContent).toBe('5h12%·wk40%');   // visual spacing comes from flex gaps
    expect(el.getAttribute('aria-label')).toBe('5-hour usage 12%, weekly usage 40%');
    expect(formatUsageMini(12.4, 40)).toBe('5h 12% · wk 40%');
  });

  it('shows — for unknown windows and tints near-limit / limited values', () => {
    const { container } = render(
      <>
        <UsageMini />
        <UsageMini fiveHourPct={92} weekPct={100} bars={false} />
      </>,
    );
    const [unknown, hot] = [...container.querySelectorAll('[role="img"]')];
    expect(unknown!.getAttribute('aria-label')).toBe('5-hour usage —, weekly usage —');
    expect(hot!.querySelector('.text-warning')?.textContent).toBe('92%');
    expect(hot!.querySelector('.text-error')?.textContent).toBe('100%');
    expect(hot!.querySelectorAll('.rounded-full').length).toBe(0);   // no bars
  });
});

const PATCH = `diff --git a/src/screens/CarerHome.tsx b/src/screens/CarerHome.tsx
index 1111111..2222222 100644
--- a/src/screens/CarerHome.tsx
+++ b/src/screens/CarerHome.tsx
@@ -61,4 +61,5 @@ export function CarerHome({ carer }: Props) {
 export function CarerHome({ carer }: Props) {
-  <View style={styles.header}>
+  <View style={[styles.header, compact && styles.compact]}>
+    <Avatar size={40} source={carer.photo} />
     {greeting}
 }
@@ -90,2 +91,2 @@
-const a = 1;
+const a = 2;
\\ No newline at end of file
`;

describe('diff parsing', () => {
  it('parses a unified patch with line numbers, stats and paths', () => {
    const d = parseUnifiedPatch(PATCH);
    expect([d.additions, d.deletions]).toEqual([3, 2]);
    expect(d.newPath).toBe('src/screens/CarerHome.tsx');
    expect(d.rows.map((r) => r.kind)).toEqual(['hunk', 'context', 'del', 'add', 'add', 'context', 'context', 'hunk', 'del', 'add', 'note']);
    expect(d.rows[1]).toMatchObject({ oldNo: 61, newNo: 61 });
    expect(d.rows[2]).toMatchObject({ kind: 'del', oldNo: 62, text: '  <View style={styles.header}>' });
    expect(d.rows[4]).toMatchObject({ kind: 'add', newNo: 63 });
    expect(d.rows[9]).toMatchObject({ kind: 'add', newNo: 91, text: 'const a = 2;' });
    expect(parseUnifiedPatch('Binary files a/x.png and b/x.png differ\n').binary).toBe(true);
    expect(d.headerNotes).toBeUndefined();
  });

  it('describes a patch that changes no lines: a file mode, an empty file, a rename', () => {
    const notes = (patch: string) => parseUnifiedPatch(patch).headerNotes;
    expect(notes('diff --git a/deploy.sh b/deploy.sh\nold mode 100644\nnew mode 100755\n')).toEqual(['Made executable (100644 → 100755)']);
    expect(notes('diff --git a/deploy.sh b/deploy.sh\nold mode 100755\nnew mode 100644\n')).toEqual(['No longer executable (100755 → 100644)']);
    expect(notes('diff --git a/.keep b/.keep\nnew file mode 100644\nindex 0000000..e69de29\n')).toEqual(['New empty file']);
    expect(notes('diff --git a/.keep b/.keep\ndeleted file mode 100644\nindex e69de29..0000000\n')).toEqual(['Deleted an empty file']);
    expect(notes('diff --git a/x.sh b/y.sh\nold mode 100644\nnew mode 100755\nsimilarity index 100%\nrename from x.sh\nrename to y.sh\n'))
      .toEqual(['Renamed with no content changes', 'Made executable (100644 → 100755)']);
    // A new file with content is described by its lines.
    expect(notes('diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+a\n')).toBeUndefined();
    render(<DiffView patch={'diff --git a/deploy.sh b/deploy.sh\nold mode 100644\nnew mode 100755\n'} path="deploy.sh" />);
    expect(screen.getByText('Made executable (100644 → 100755)')).toBeTruthy();
  });

  it('diffs old/new strings with an optional start line and no newline notes', () => {
    const d = diffStrings('a\nb\nc', 'a\nB\nc\nd', { startLine: 10 });
    expect([d.additions, d.deletions]).toEqual([2, 1]);
    expect(d.rows.find((r) => r.kind === 'del')).toMatchObject({ text: 'b', oldNo: 11 });
    expect(d.rows.filter((r) => r.kind === 'add').map((r) => [r.text, r.newNo])).toEqual([['B', 11], ['d', 13]]);
    expect(d.rows.some((r) => r.kind === 'note')).toBe(false);
    expect(formatLineStats(18, 4)).toBe('+18 −4');
    expect(formatLineStats(41, 0)).toBe('+41');
  });
});

describe('DiffView', () => {
  it('renders a patch with header path, stats and tinted rows', () => {
    const { container } = render(<DiffView patch={PATCH} />);
    expect(screen.getByTitle('src/screens/CarerHome.tsx')).toBeTruthy();
    expect(screen.getByLabelText('3 additions, 2 deletions').textContent).toBe('+3−2');
    expect(container.querySelectorAll('[data-kind="add"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-kind="del"]')).toHaveLength(2);
    // the leading hunk header is dropped; the second one stays as a separator
    expect(container.querySelectorAll('[data-kind="hunk"]')).toHaveLength(1);
  });

  it('renders old/new strings and collapses after N rows with "Show all"', () => {
    const newString = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const { container } = render(<DiffView path="src/hooks/useBreakpoint.ts" oldString="" newString={newString} collapseAfter={12} />);
    expect(container.querySelectorAll('[data-kind="add"]')).toHaveLength(12);
    const more = screen.getByRole('button', { name: 'Show all 30 lines' });
    fireEvent.click(more);
    expect(container.querySelectorAll('[data-kind="add"]')).toHaveLength(30);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('copies the new string through app.copyText', () => {
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
    render(<DiffView path="a.ts" oldString="x" newString="y" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledWith('y');
  });
});

describe('Markdown', () => {
  it('opens http(s) links through app.openExternal and never navigates', () => {
    const open = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    render(<Markdown plainCode>{'See [the guide](https://example.com/guide) and [mail](mailto:alex@example.com).'}</Markdown>);
    const link = screen.getByRole('link', { name: 'the guide' });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com/guide');
    fireEvent.click(screen.getByRole('link', { name: 'mail' }));
    expect(open).toHaveBeenCalledWith('mailto:alex@example.com');
  });

  it('renders unsafe or relative links as inert text and skips raw HTML', () => {
    const open = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    const { container } = render(
      <Markdown plainCode>{'[bad](javascript:alert(1)) [rel](docs/x.md)\n\n<script>alert(1)</script>\n\nInline <b>raw</b> and **bold**'}</Markdown>,
    );
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(screen.getByText('bad'));
    expect(open).not.toHaveBeenCalled();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(isExternalHref('HTTPS://example.com')).toBe(true);
    expect(isExternalHref('file:///etc/hosts')).toBe(false);
  });

  it('uses onLinkClick when given, renders inline code pills and fenced code blocks', () => {
    const onLinkClick = vi.fn();
    const { container } = render(<Markdown plainCode onLinkClick={onLinkClick}>{'Use `npm test` and [docs](https://example.com).\n\n```bash\nnpm test\n```'}</Markdown>);
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    expect(onLinkClick).toHaveBeenCalledWith('https://example.com');
    expect(container.querySelector('code.rounded-\\[5px\\]')?.textContent).toBe('npm test');
    expect(container.querySelector('pre')?.textContent).toContain('npm test');
    expect(screen.getByText('bash')).toBeTruthy();
  });
});

describe('format helpers', () => {
  it('formats relative times in short and long styles', () => {
    const now = new Date(2026, 8, 16, 12, 0).getTime();
    expect(timeAgo(now - 18 * 60_000, now)).toBe('18m');
    expect(timeAgo(now - 18 * 60_000, now, 'long')).toBe('18 min ago');
    expect(timeAgo(now - 2 * 3_600_000, now, 'long')).toBe('2 hours ago');
    expect(timeAgo(now - 20 * 3_600_000, now)).toBe('Yesterday');
    expect(timeAgo(now - 12_000, now)).toBe('12s');
  });
});
