// "Context being carried forward" (DESIGN §6.3, A LRtDc): the context checklist (left) and the editable sectioned handoff summary
// PROJECT / OBJECTIVE / DECISIONS / NEXT (right) with Regenerate on the target account. Only shown for "Continue with summary";
// the other modes get CompactContextLine.

import { ChevronDown, ChevronUp, Eraser, History, Info, Package, RefreshCw, Square, SquareCheck, Undo2 } from 'lucide-react';
import { useId } from 'react';
import type { HandoffPreview } from '@shared/models';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { formatTokens, plural } from '../../lib/format';
import { SECTION_KEYS, countWords, sectionInclusion, useHandoffStore, type HandoffDraft, type SectionKey } from '../../state/handoffStore';
import { Spinner } from '../ui/Spinner';
import { Tooltip } from '../ui/Tooltip';

/** LRtDc mid-tones: #C9CBCE checklist labels, #B9BBBF summary text, #A6A9AE panel title. */
const TEXT_SOFT = 'text-[color-mix(in_srgb,var(--mux-text)_60%,var(--mux-text-2))]';
const TEXT_BODY = 'text-[color-mix(in_srgb,var(--mux-text)_38%,var(--mux-text-2))]';
const TEXT_MUTED = 'text-[color-mix(in_srgb,var(--mux-text)_17%,var(--mux-text-2))]';

const SECTION_LABELS: Record<SectionKey, string> = { project: 'PROJECT', objective: 'OBJECTIVE', decisions: 'DECISIONS', next: 'NEXT' };

export interface ContextCardProps {
  draft: HandoffDraft;
  preview: HandoffPreview;
  targetAlias: string;
  /** Regenerate is unavailable (target limited or disconnected, a Grok target that can't host the turn): the reason. */
  regenerateBlocked?: string | null;
}

export function ContextCard({ draft, preview, targetAlias, regenerateBlocked }: ContextCardProps) {
  const { toggleItem, setSection, regenerate, undoRegenerate, setContextOpen } = useHandoffStore.getState();
  const bodyId = useId();
  const items = preview.package.items;
  const includedCount = items.filter((i) => draft.included[i.key]).length;
  const open = draft.contextOpen;
  const words = countWords(draft.sections);
  const disabled = draft.submit === 'submitting';

  return (
    <section className="overflow-hidden rounded-modal border border-border bg-surface" aria-label="Context being carried forward">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setContextOpen(!open)}
        className={cn('flex h-[42px] w-full items-center gap-[9px] px-3.5 text-left transition-colors duration-150 hover:bg-surface-2/60', open && 'border-b border-border')}
      >
        <Package size={14} aria-hidden className="shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text">Context being carried forward</span>
        <span className="shrink-0 text-[11px] text-text-3" data-testid="handoff-included-count">
          {includedCount} of {items.length} included
        </span>
        {open ? <ChevronUp size={13} aria-hidden className="shrink-0 text-text-4" /> : <ChevronDown size={13} aria-hidden className="shrink-0 text-text-4" />}
      </button>
      {open && (
        <div id={bodyId} className="grid grid-cols-1 md:grid-cols-[318px_minmax(0,1fr)]">
          <ul className="flex flex-col gap-1.5 border-b border-border p-3 md:border-r md:border-b-0" aria-label="Context items">
            {items.map((item) => {
              const on = draft.included[item.key];
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    disabled={disabled}
                    onClick={() => toggleItem(item.key)}
                    className="group flex w-full items-center gap-[9px] rounded-[7px] px-1 py-0.5 text-left transition-colors duration-150 hover:bg-surface-2 disabled:opacity-60"
                  >
                    {on ? (
                      <SquareCheck size={14} aria-hidden className="shrink-0 text-success" />
                    ) : (
                      <Square size={14} aria-hidden className="shrink-0 text-text-4 group-hover:text-text-3" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                      <span className={cn('truncate text-[12px] font-medium', on ? TEXT_SOFT : 'text-text-3 line-through decoration-text-4')}>{item.label}</span>
                      <span className="truncate font-mono text-[10.5px] text-text-3" title={item.detail}>
                        {item.key === 'conversation' ? `${plural(preview.package.messageCount, 'message')} → ${plural(words, 'word')}` : item.detail}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="flex min-w-0 flex-col gap-2 p-3">
            <div className="flex min-h-[22px] items-center gap-2">
              <span className={cn('text-[11.5px] font-semibold', TEXT_MUTED)}>Handoff summary</span>
              <span className="rounded-[5px] bg-surface-3 px-1.5 py-px text-[10px] text-text-3">
                {draft.generatedBy === 'claude' ? `rewritten by ${targetAlias} · editable` : 'editable'}
              </span>
              <span className="flex-1" />
              {draft.undoSections && !draft.regenerating && (
                <button
                  type="button"
                  onClick={undoRegenerate}
                  disabled={disabled}
                  className="inline-flex h-6 items-center gap-[5px] rounded-chip px-1.5 text-[11px] text-text-3 transition-colors duration-150 hover:bg-surface-2 hover:text-text"
                >
                  <Undo2 size={11} aria-hidden />
                  Undo
                </button>
              )}
              <Tooltip content={regenerateBlocked ?? `Asks ${targetAlias} to rewrite the summary. Uses one short request from ${targetAlias}'s allowance.`}>
                <button
                  type="button"
                  onClick={() => void regenerate()}
                  disabled={draft.regenerating || !!regenerateBlocked || disabled}
                  aria-describedby={`${bodyId}-regen-note`}
                  className={cn(
                    'inline-flex h-6 items-center gap-[5px] rounded-chip px-1.5 text-[11px] transition-colors duration-150 hover:bg-surface-2 hover:text-text disabled:pointer-events-none disabled:opacity-50',
                    'text-[color-mix(in_srgb,var(--mux-text-2)_56%,var(--mux-text-3))]',
                  )}
                >
                  {draft.regenerating ? <Spinner size={11} /> : <RefreshCw size={11} aria-hidden />}
                  {draft.regenerating ? `Regenerating on ${targetAlias}…` : 'Regenerate'}
                </button>
              </Tooltip>
            </div>

            <div className={cn('flex flex-col gap-[9px] rounded-[9px] border border-border-soft bg-bg px-3 py-[11px]', draft.regenerating && 'animate-shimmer')}>
              {SECTION_KEYS.map((key) => {
                const inclusion = sectionInclusion(key, draft.included);
                const inputId = `${bodyId}-${key}`;
                return (
                  <div key={key} className={cn('flex flex-col gap-[3px]', inclusion.state === 'dropped' && 'opacity-70')} data-inclusion={inclusion.state}>
                    <label htmlFor={inputId} className="font-mono text-[9.5px] font-bold tracking-[0.06em] text-text-3">
                      {SECTION_LABELS[key]}
                      {inclusion.note && <span className="font-sans font-normal tracking-normal"> · {inclusion.note}</span>}
                    </label>
                    <textarea
                      id={inputId}
                      value={draft.sections[key]}
                      onChange={(e) => setSection(key, e.target.value)}
                      rows={1}
                      disabled={draft.regenerating || disabled}
                      spellCheck
                      className={cn(
                        'selectable -mx-1 resize-none rounded-[5px] bg-transparent px-1 text-[12px] leading-[1.55] outline-none [field-sizing:content]',
                        'transition-colors duration-150 hover:bg-surface-2/60 focus:bg-surface-2 focus-visible:outline-none focus:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_45%,transparent)]',
                        TEXT_BODY,
                      )}
                    />
                  </div>
                );
              })}
            </div>

            {/* A disabled button shows no tooltip: the reason Regenerate is unavailable is the note itself (its aria-describedby). */}
            <p
              id={`${bodyId}-regen-note`}
              className={cn('flex items-start gap-1.5 text-[11px] leading-snug', regenerateBlocked ? 'text-warning-text' : 'text-text-3')}
              data-testid="handoff-regen-note"
            >
              <Info size={11} aria-hidden className="mt-[2px] shrink-0" />
              <span>
                {regenerateBlocked
                  ? `${plural(words, 'word')}. Regenerate is unavailable. ${regenerateBlocked}.`
                  : `${plural(words, 'word')}. Regenerate asks ${targetAlias} for a new summary; it uses one short request from ${targetAlias}'s allowance.`}
              </span>
            </p>
            {draft.regenerateError && (
              <p role="alert" className="text-[11.5px] text-error">
                Couldn't regenerate: {draft.regenerateError}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Full history / clean: a one-line summary of what the new account receives instead of the context card. */
export function CompactContextLine({ mode, preview, targetAlias, targetProvider = 'claude' }: {
  mode: 'full_history' | 'clean'; preview: HandoffPreview; targetAlias: string; targetProvider?: AgentProvider;
}) {
  const full = mode === 'full_history';
  const Icon = full ? History : Eraser;
  return (
    <div className="flex items-center gap-2.5 rounded-card border border-border bg-surface px-3.5 py-3" data-testid="handoff-compact-context">
      <Icon size={14} aria-hidden className={cn('shrink-0', full ? 'text-primary' : 'text-text-3')} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[12.5px] font-semibold text-text">
          {full ? 'The full conversation history is carried forward' : 'No conversation context is carried forward'}
        </span>
        <span className="text-[11.5px] text-text-3">
          {full
            ? `${plural(preview.package.messageCount, 'message')}${preview.contextTokens ? ` · ~${formatTokens(preview.contextTokens)} tokens` : ''} · the transcript is forked onto ${targetAlias}, the original stays on disk`
            : `Repository, branch and working tree stay as they are. ${PROVIDER_CAPS[targetProvider].name} starts without the previous conversation.`}
        </span>
      </div>
    </div>
  );
}
