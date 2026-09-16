// @vitest-environment jsdom
// Adversarial review (renderer-foundation): CodeBlock never shows stale tokens while code streams, and skips huge inputs.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const pending = new Map<string, (lines: { tokens: { content: string; style: Record<string, string> }[] }[]) => void>();
const highlightCode = vi.fn((code: string) => new Promise((resolve) => pending.set(code, resolve)));
vi.mock('../../../../src/renderer/src/lib/highlight', async (orig) => ({
  ...(await orig<typeof import('../../../../src/renderer/src/lib/highlight')>()),
  highlightCode: (code: string) => highlightCode(code),
}));

const { CodeBlock, MAX_HIGHLIGHT_CHARS } = await import('../../../../src/renderer/src/components/ui/CodeBlock');

const tokensFor = (code: string) => code.split('\n').map((line) => ({ tokens: line ? [{ content: line, style: { '--shiki-dark': '#fff' } }] : [] }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  cleanup();
  pending.clear();
  highlightCode.mockClear();
});

describe('CodeBlock highlighting', () => {
  it('shows new text immediately while the next tokens load (old tokens never spell stale text)', async () => {
    const { container, rerender } = render(<CodeBlock code={'const a = 1;\n\nlet b;'} language="ts" />);
    await act(async () => pending.get('const a = 1;\n\nlet b;')!(tokensFor('const a = 1;\n\nlet b;')));
    expect(container.querySelectorAll('.shiki-token')).toHaveLength(2);
    // blank lines keep their height (a space) instead of collapsing to an empty span
    expect([...container.querySelectorAll('pre code > div')].map((d) => d.textContent)).toEqual(['const a = 1;', ' ', 'let b;']);

    rerender(<CodeBlock code={'const a = 2;\n\nlet b;'} language="ts" />);
    const lines = [...container.querySelectorAll('pre code > div')].map((d) => d.textContent);
    expect(lines).toEqual(['const a = 2;', ' ', 'let b;']);
    // the unchanged line keeps its colour; the changed one renders plain until its tokens arrive
    expect([...container.querySelectorAll('.shiki-token')].map((t) => t.textContent)).toEqual(['let b;']);
    await act(async () => pending.get('const a = 2;\n\nlet b;')!(tokensFor('const a = 2;\n\nlet b;')));
    expect([...container.querySelectorAll('.shiki-token')].map((t) => t.textContent)).toEqual(['const a = 2;', 'let b;']);
  });

  it('does not tokenise inputs above MAX_HIGHLIGHT_CHARS or when plain', () => {
    const huge = 'x'.repeat(MAX_HIGHLIGHT_CHARS + 1);
    render(<CodeBlock code={huge} language="ts" />);
    render(<CodeBlock code="small" language="ts" plain />);
    expect(highlightCode).not.toHaveBeenCalled();
  });
});
