import { memo, type MouseEvent } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { CodeBlock } from './CodeBlock';

export interface MarkdownProps {
  children: string;
  className?: string;
  /** Override link handling (default: api.app.openExternal for http(s)/mailto; other schemes are inert). */
  onLinkClick?(href: string): void;
  /** Plain code blocks without shiki (tests, very long streaming output). */
  plainCode?: boolean;
}

/** Only these schemes are opened. Everything else (javascript:, file:, relative paths) renders as inert text. */
export function isExternalHref(href: string | undefined): href is string {
  return !!href && /^(https?:|mailto:)/i.test(href.trim());
}

function openLink(href: string, onLinkClick?: (href: string) => void) {
  if (onLinkClick) onLinkClick(href);
  else void api.app.openExternal(href);
}

/**
 * Assistant markdown (DESIGN §6.1): GFM, no raw HTML (react-markdown skips it with `skipHtml`), small headings (14/600),
 * mono `surface-2` code spans, fenced code as CodeBlock, links through app.openExternal.
 */
export const Markdown = memo(function Markdown({ children, className, onLinkClick, plainCode }: MarkdownProps) {
  const components: Components = {
    a: ({ href, children: c }) => {
      if (!isExternalHref(href)) return <span className="text-text underline decoration-text-3/50 underline-offset-2">{c}</span>;
      return (
        <a
          href={href}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            e.preventDefault();
            openLink(href, onLinkClick);
          }}
          // Middle-click would otherwise ask Electron for a new window.
          onAuxClick={(e: MouseEvent<HTMLAnchorElement>) => e.preventDefault()}
          className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary light:text-primary-text"
          rel="noreferrer noopener"
        >
          {c}
        </a>
      );
    },
    h1: ({ children: c }) => <h3 className="mt-3 mb-1.5 text-[14px] font-semibold text-text first:mt-0">{c}</h3>,
    h2: ({ children: c }) => <h3 className="mt-3 mb-1.5 text-[14px] font-semibold text-text first:mt-0">{c}</h3>,
    h3: ({ children: c }) => <h4 className="mt-3 mb-1 text-[13.5px] font-semibold text-text first:mt-0">{c}</h4>,
    h4: ({ children: c }) => <h5 className="mt-2.5 mb-1 text-[13px] font-semibold text-text first:mt-0">{c}</h5>,
    h5: ({ children: c }) => <h6 className="mt-2 mb-1 text-[13px] font-semibold text-text-2 first:mt-0">{c}</h6>,
    h6: ({ children: c }) => <h6 className="mt-2 mb-1 text-[13px] font-semibold text-text-2 first:mt-0">{c}</h6>,
    p: ({ children: c }) => <p className="my-2 first:mt-0 last:mb-0">{c}</p>,
    ul: ({ children: c }) => <ul className="my-2 list-disc space-y-1 pl-5 marker:text-text-3">{c}</ul>,
    ol: ({ children: c }) => <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-text-3">{c}</ol>,
    li: ({ children: c }) => <li className="pl-0.5">{c}</li>,
    blockquote: ({ children: c }) => <blockquote className="my-2 border-l-2 border-border pl-3 text-text-2">{c}</blockquote>,
    hr: () => <hr className="my-3 border-border" />,
    strong: ({ children: c }) => <strong className="font-semibold text-text">{c}</strong>,
    table: ({ children: c }) => (
      <div className="my-2 overflow-x-auto rounded-control border border-border">
        <table className="w-full border-collapse text-[12.5px]">{c}</table>
      </div>
    ),
    th: ({ children: c }) => <th className="border-b border-border bg-surface-2 px-2.5 py-1.5 text-left font-semibold text-text">{c}</th>,
    td: ({ children: c }) => <td className="border-b border-border-soft px-2.5 py-1.5 align-top">{c}</td>,
    // Fenced/indented code is always <pre><code>; a bare <code> is inline (even when the span wraps across source lines).
    pre: ({ node }) => {
      const code = node?.children.find((c): c is HastElement => c.type === 'element' && c.tagName === 'code');
      return <CodeBlock code={hastText(code ?? node)} language={fenceLanguage(code)} className="my-2.5" plain={plainCode} />;
    },
    code: ({ children: c }) => <code className="rounded-[5px] bg-surface-2 px-[5px] py-[1px] font-mono text-[0.86em] text-text">{c}</code>,
    img: ({ alt }) => <span className="text-text-3">[image{alt ? `: ${alt}` : ''}]</span>,
  };
  return (
    <div className={cn('type-transcript selectable min-w-0 break-words', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
});

type HastElement = NonNullable<ExtraProps['node']>;
type HastNode = HastElement | HastElement['children'][number];

/** Text content of a hast subtree (the raw code of a fenced block). */
function hastText(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map((c) => hastText(c)).join('') : '';
}

/** `language-tsx` class of a fenced block's <code>, if any. */
function fenceLanguage(code: HastElement | undefined): string | undefined {
  const cls: unknown = code?.properties?.className;
  const classes = Array.isArray(cls) ? cls.map(String) : typeof cls === 'string' ? cls.split(/\s+/) : [];
  for (const c of classes) if (c.startsWith('language-') && c.length > 'language-'.length) return c.slice('language-'.length);
  return undefined;
}
