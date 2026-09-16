import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { highlightCode, normalizeLanguage, type HighlightedLine } from '../../lib/highlight';
import { IconButton } from './IconButton';

export interface CodeBlockProps {
  code: string;
  /** Fence language or file extension ("tsx", "bash"). */
  language?: string;
  /** Header label (file path); defaults to the language. Pass `header={false}` to hide the header. */
  title?: string;
  header?: boolean;
  /** Show line numbers (default false). */
  lineNumbers?: boolean;
  /** Collapse after this many lines with "Show all" (0 = never). Default 0. */
  collapseAfter?: number;
  className?: string;
  /** Skip syntax highlighting (huge files, tests). */
  plain?: boolean;
}

/** Above this size code renders plain: shiki tokenises synchronously on the renderer thread. */
export const MAX_HIGHLIGHT_CHARS = 200_000;

/**
 * Hook: shiki tokens for `code`, or null while loading/unsupported/too large. The previous tokens stay until the new ones arrive
 * (no colour flash while a block streams); callers must check a token line still matches its source line before using it.
 */
export function useHighlighted(code: string, language: string | undefined, enabled = true): HighlightedLine[] | null {
  const [lines, setLines] = useState<HighlightedLine[] | null>(null);
  const active = enabled && code.length <= MAX_HIGHLIGHT_CHARS;
  useEffect(() => {
    if (!active) {
      setLines(null);
      return;
    }
    let cancelled = false;
    highlightCode(code, language).then(
      (l) => !cancelled && setLines(l),
      () => !cancelled && setLines(null),
    );
    return () => {
      cancelled = true;
    };
  }, [code, language, active]);
  return active ? lines : null;
}

/** Code block with the diff-card styling (DESIGN §6.1: "code blocks get the diff-card styling without +/−"), shiki, copy. */
export function CodeBlock({ code, language, title, header = true, lineNumbers, collapseAfter = 0, className, plain }: CodeBlockProps) {
  const text = code.replace(/\n$/, '');
  const highlighted = useHighlighted(text, language, !plain);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const raw = text.split('\n');
  const total = raw.length;
  const limit = collapseAfter > 0 && !expanded && total > collapseAfter + 2 ? collapseAfter : total;
  const lang = normalizeLanguage(language);

  const copy = () => {
    void api.app.copyText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={cn('group/code overflow-hidden rounded-card border border-border bg-terminal', className)}>
      {header && (
        <div className="flex h-8 items-center gap-2 border-b border-border-soft bg-inset pr-1.5 pl-2.5">
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-2">{title ?? (lang === 'text' ? 'text' : lang)}</span>
          <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy code'} size="xs" onClick={copy} />
        </div>
      )}
      <pre className="selectable overflow-x-auto py-1.5 font-mono text-[11.5px] leading-[19px] text-diff-context">
        <code>
          {raw.slice(0, limit).map((line, i) => (
            <div key={i} className="flex min-w-max gap-2 px-2.5">
              {lineNumbers && <span className="w-6 shrink-0 text-right text-[10px] text-diff-gutter select-none">{i + 1}</span>}
              <span className="whitespace-pre">
                {line !== '' && lineMatches(highlighted?.[i], line)
                  ? highlighted![i]!.tokens.map((t, j) => (
                    <span key={j} className="shiki-token" style={t.style}>
                      {t.content}
                    </span>
                  ))
                  : line || ' '}
              </span>
            </div>
          ))}
        </code>
      </pre>
      {limit < total && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex h-7 w-full items-center justify-center border-t border-border-soft text-[11.5px] font-medium text-text-3 hover:bg-surface-2 hover:text-text"
        >
          Show all {total} lines
        </button>
      )}
    </div>
  );
}

/** Tokens are only used while they still spell the source line (stale tokens from a previous render never show old text). */
function lineMatches(tokens: HighlightedLine | undefined, line: string): boolean {
  if (!tokens) return false;
  let joined = '';
  for (const t of tokens.tokens) joined += t.content;
  return joined === line;
}
