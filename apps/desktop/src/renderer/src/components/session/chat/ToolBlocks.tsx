import { Check, Copy, SquareTerminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { DiffView } from '../../ui/DiffView';
import { IconButton } from '../../ui/IconButton';
import { useSessionChat } from './SessionContext';
import { bashOutput, editHunks, hunksToPatch, inputOf, relativePath, type ToolItem } from './toolInfo';

/** Diff card for an Edit / MultiEdit / Write call (DESIGN §4, §6.1): collapsed after 12 lines with "Show all". */
export function ToolDiffCard({ tool, collapseAfter = 12, className }: { tool: ToolItem; collapseAfter?: number; className?: string }) {
  const { cwd } = useSessionChat();
  const input = inputOf(tool);
  const patch = useMemo(() => hunksToPatch(editHunks(tool)), [tool]);
  const path = relativePath(typeof input.file_path === 'string' ? input.file_path : '', cwd);
  const copyText = typeof input.new_string === 'string' ? input.new_string : typeof input.content === 'string' ? input.content : patch;
  return <DiffView path={path} patch={patch} collapseAfter={collapseAfter} copyText={copyText} className={className ?? 'min-w-0'} />;
}

const OUTPUT_LINES = 12;
/** Collapsed output shows at most this many characters (one minified line can be megabytes). */
export const OUTPUT_COLLAPSED_CHARS = 2_000;
/** Expanded output renders at most this many characters; Copy output still copies everything. */
export const OUTPUT_MAX_CHARS = 64_000;

/** Bash output (DESIGN §6.1): mono block with the command in the header, max 12 lines with expand; huge output is capped. */
export function BashOutputCard({ tool, className }: { tool: ToolItem; className?: string }) {
  const input = inputOf(tool);
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const { text, stderr } = useMemo(() => bashOutput(tool), [tool]);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const lineCount = useMemo(() => countNewlines(text) + 1, [text]);
  const collapsible = lineCount > OUTPUT_LINES + 2 || text.length > OUTPUT_COLLAPSED_CHARS;
  const limit = collapsible && !expanded ? OUTPUT_COLLAPSED_CHARS : OUTPUT_MAX_CHARS;
  const shown = useMemo(() => {
    const head = collapsible && !expanded ? firstLines(text, OUTPUT_LINES) : text;
    return head.length > limit ? head.slice(0, limit) : head;
  }, [text, collapsible, expanded, limit]);
  const clipped = expanded && text.length > OUTPUT_MAX_CHARS;
  const failed = tool.status === 'error';

  const copy = () => {
    void api.app.copyText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={cn('overflow-hidden rounded-card border border-border bg-terminal', className)} data-testid="bash-output">
      <div className="flex h-8 items-center gap-2 border-b border-border-soft bg-inset pr-1.5 pl-2.5">
        <SquareTerminal size={12} aria-hidden className="shrink-0 text-text-3" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-2" title={command}>
          <span aria-hidden className="text-text-4">$ </span>
          {command.split('\n', 1)[0]}
        </span>
        {failed && <span className="shrink-0 font-mono text-[10.5px] text-error">failed</span>}
        <IconButton icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy output'} size="xs" onClick={copy} />
      </div>
      <pre
        className={cn(
          'selectable overflow-auto px-2.5 py-1.5 font-mono text-[11.5px] leading-[19px] whitespace-pre-wrap break-words',
          failed || stderr ? 'text-error-text' : 'text-diff-context',
          expanded && 'max-h-[480px]',
        )}
      >
        {shown}
      </pre>
      {clipped && (
        <div className="border-t border-border-soft px-2.5 py-1 text-[11px] text-text-3" role="note">
          Showing the first {Math.round(OUTPUT_MAX_CHARS / 1000)} KB of {formatKb(text.length)}. Copy output copies all of it.
        </div>
      )}
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex h-7 w-full items-center justify-center border-t border-border-soft text-[11.5px] font-medium text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
        >
          {expanded ? 'Show less' : lineCount > 1 ? `Show all ${lineCount} lines` : 'Show all'}
        </button>
      )}
    </div>
  );
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

function firstLines(text: string, lines: number): string {
  let at = -1;
  for (let i = 0; i < lines; i++) {
    at = text.indexOf('\n', at + 1);
    if (at === -1) return text;
  }
  return text.slice(0, at);
}

function formatKb(chars: number): string {
  return chars >= 1_000_000 ? `${(chars / 1_000_000).toFixed(1)} MB` : `${Math.round(chars / 1000)} KB`;
}
