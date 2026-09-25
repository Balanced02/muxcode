// Question card (DESIGN §6.1 · ARCHITECTURE §6, TF 5.5): Claude's AskUserQuestion answered in place of the generic permission prompt. One
// block per question (header chip, question, its options as radio or checkbox rows, and an "Other" field for a free-text answer); Submit
// sends the answers, Skip sends none (Claude is told the user did not answer). ↵ / esc are routed by PermissionPrompt in the session;
// Mission Control's inbox (DESIGN §6.8 Inbox) drives the same card with 1–9 / ↵ / s through a controlled `state` (useQuestionAnswers).

import { Check, MessageCircleQuestion, SquarePen } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatAnswer, type AskQuestion } from '@shared/askUserQuestion';
import { cn } from '../../lib/cn';
import { Kbd } from '../ui/Kbd';
import { CARD_PADDING, CARD_SURFACE, CARD_TITLE, CardFrame, DecisionButton, type CardSurface } from './PermissionCard';

/** Option keys go up to 9 (one key each); a question with more options is answered with the mouse or Tab for the rest. */
export const MAX_OPTION_KEYS = 9;

export interface QuestionAnswers {
  picked: Record<string, string[]>;
  other: Record<string, string>;
  /** The answers as they would be sent now (formatAnswer per question; unanswered questions left out). */
  answers: Record<string, string>;
  answered: boolean;
  choose(q: AskQuestion, label: string): void;
  type(q: AskQuestion, value: string): void;
  /** The question the digit keys pick for (the inbox): follows focus, and moves on after a single-choice pick. */
  active: number;
  setActive(i: number): void;
  /** Picks option `optionIndex` (0-based) of the active question; returns its label (undefined when there is no such option). */
  pickIndex(optionIndex: number): string | undefined;
}

/** The card's answer state, lifted so a container (the inbox) can pick options by key and submit what is answered. */
export function useQuestionAnswers(questions: AskQuestion[]): QuestionAnswers {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [active, setActiveState] = useState(0);

  const answers = useMemo(() => {
    const out: Record<string, string> = {};
    for (const q of questions) {
      const answer = formatAnswer(picked[q.question] ?? [], other[q.question]);
      if (answer) out[q.question] = answer;
    }
    return out;
  }, [questions, picked, other]);
  const answered = Object.keys(answers).length > 0;

  const choose = useCallback((q: AskQuestion, label: string) => {
    if (q.multiSelect) {
      setPicked((p) => {
        const current = p[q.question] ?? [];
        return { ...p, [q.question]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] };
      });
      return;
    }
    setPicked((p) => ({ ...p, [q.question]: [label] }));
    setOther((o) => ({ ...o, [q.question]: '' }));   // one answer per single-choice question: an option replaces typed text
  }, []);
  const type = useCallback((q: AskQuestion, value: string) => {
    setOther((o) => ({ ...o, [q.question]: value }));
    if (!q.multiSelect && value.trim()) setPicked((p) => ({ ...p, [q.question]: [] }));   // …and typed text replaces the option
  }, []);
  const setActive = useCallback((i: number) => setActiveState(Math.max(0, Math.min(i, questions.length - 1))), [questions.length]);
  const pickIndex = (optionIndex: number): string | undefined => {
    const q = questions[active];
    const option = q?.options[optionIndex];
    if (!q || !option) return undefined;
    choose(q, option.label);
    if (!q.multiSelect) setActiveState(Math.min(active + 1, questions.length - 1));
    return option.label;
  };

  return { picked, other, answers, answered, choose, type, active, setActive, pickIndex };
}

export interface QuestionCardProps {
  questions: AskQuestion[];
  /** Requests waiting in total (shows "1 of N" when more than one). */
  waiting: number;
  busy: boolean;
  /** The answers as they stand after every change (PermissionPrompt's ↵ submits them). */
  onAnswersChange?(answers: Record<string, string>): void;
  onSubmit(answers: Record<string, string>): void;
  onSkip(): void;
  /** Controlled answer state (useQuestionAnswers); the card keeps its own when absent. */
  state?: QuestionAnswers;
  /** `session` (default): above the composer, an alertdialog. `inbox`: a group in Mission Control's detail pane. */
  variant?: CardSurface;
  /** Glyphs on Submit / Skip: ↵ / esc in the session; the inbox skips with s (esc is R3 "back" there). */
  keys?: { submit: string; skip: string };
  /** Key caps 1–9 on the active question's options, and "Pick with 1 2 3" in the header (the inbox). */
  optionKeys?: boolean;
  /** Right end of the button row. */
  aside?: ReactNode;
  /** Esc in an Other field (the inbox returns focus to its queue). */
  onFieldEscape?(): void;
}

const SESSION_KEYS = { submit: '↵', skip: 'esc' };

interface OtherFieldProps {
  inbox: boolean;
  /** The active question in the inbox: `r` focuses this field, so it wears the key cap. */
  keyed: boolean;
  value: string;
  disabled: boolean;
  index: number;
  placeholder: string;
  ariaLabel: string;
  onChange(value: string): void;
  onKeyDown(e: KeyboardEvent<HTMLInputElement>): void;
}

/**
 * The free-text answer. The session keeps its plain 32 px field; the inbox draws the triage sample's 34 px row with a pen icon and,
 * on the active question, the `r` cap its key legend promises ("r other answer").
 */
function OtherField({ inbox, keyed, value, disabled, index, placeholder, ariaLabel, onChange, onKeyDown }: OtherFieldProps) {
  const input = (
    <input
      type="text"
      value={value}
      disabled={disabled}
      data-question-other={index}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={cn(
        'rounded-[8px] border border-border bg-surface text-[12.5px] text-text outline-none placeholder:text-text-4 focus-visible:border-primary light:bg-surface-2',
        inbox ? 'h-[34px] w-full min-w-0 pr-10 pl-8' : 'h-8 px-2.5',
      )}
    />
  );
  if (!inbox) return input;
  return (
    <span className="relative mt-0.5 flex min-w-0 items-center">
      <SquarePen size={13} aria-hidden className="pointer-events-none absolute left-3 text-text-4" />
      {input}
      {keyed && (
        <span aria-hidden className="pointer-events-none absolute right-2.5 flex">
          <Kbd className="h-[17px] min-w-[17px] px-1 font-sans text-[11px] font-medium">r</Kbd>
        </span>
      )}
    </span>
  );
}

export function QuestionCard({
  questions, waiting, busy, onAnswersChange, onSubmit, onSkip, state, variant = 'session', keys = SESSION_KEYS, optionKeys, aside, onFieldEscape,
}: QuestionCardProps) {
  const own = useQuestionAnswers(questions);
  const s = state ?? own;
  const { picked, other, answers, answered } = s;
  useEffect(() => onAnswersChange?.(answers), [answers, onAnswersChange]);
  const inbox = variant === 'inbox';
  const labelId = useId();
  const titleId = inbox ? labelId : 'permission-title';
  const activeOptions = Math.min(questions[s.active]?.options.length ?? 0, MAX_OPTION_KEYS);

  const card = (
    <div
      {...(inbox ? {} : { role: 'alertdialog', 'aria-modal': false, 'aria-labelledby': titleId })}
      className={cn(CARD_SURFACE, 'gap-3', CARD_PADDING[variant])}
      data-testid="question-card"
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-primary" />
      <div className="flex min-w-0 items-center gap-2">
        <MessageCircleQuestion size={14} aria-hidden className="shrink-0 text-primary" />
        <span id={titleId} className={cn('min-w-0 flex-1 truncate font-semibold text-text', CARD_TITLE[variant])}>
          {questions.length > 1 ? `Claude has ${questions.length} questions` : 'Claude has a question'}
        </span>
        {optionKeys && activeOptions > 0 && (
          <span aria-hidden className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-text-3" data-testid="question-pick-hint">
            Pick with
            {Array.from({ length: activeOptions }, (_, i) => <Kbd key={i} className="h-[17px] min-w-[17px] px-1 text-[10.5px]">{i + 1}</Kbd>)}
          </span>
        )}
        {waiting > 1 && (
          <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${waiting} requests waiting`}>
            1 of {waiting}
          </span>
        )}
      </div>

      <div className={cn('flex flex-col gap-3.5 overflow-y-auto pr-0.5', inbox ? 'max-h-[520px]' : 'max-h-[380px]')}>
        {questions.map((q, qi) => {
          const qLabelId = `${labelId}-question-${qi}`;
          const chosen = picked[q.question] ?? [];
          const keyed = !!optionKeys && qi === s.active;
          return (
            <div
              key={q.question}
              role="group"
              aria-labelledby={qLabelId}
              className="flex min-w-0 flex-col gap-1.5"
              data-testid="question"
              data-active={optionKeys ? keyed : undefined}
              onFocusCapture={() => s.setActive(qi)}
            >
              <div id={qLabelId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                {q.header && (
                  <span className="shrink-0 rounded-chip border border-border px-1.5 py-px font-mono text-[10px] leading-4 text-text-3">{q.header}</span>
                )}
                <span className={cn('min-w-0 leading-snug font-medium text-text', inbox ? 'text-[14px]' : 'text-[12.5px]')}>{q.question}</span>
                {q.multiSelect && <span className="shrink-0 text-[11px] text-text-4">Choose any</span>}
              </div>
              <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question} className={cn('flex flex-col', inbox ? 'gap-1.5' : 'gap-1')}>
                {q.options.map((o, oi) => {
                  const on = chosen.includes(o.label);
                  return (
                    <button
                      key={o.label}
                      type="button"
                      role={q.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={on}
                      aria-keyshortcuts={keyed && oi < MAX_OPTION_KEYS ? String(oi + 1) : undefined}
                      disabled={busy}
                      onClick={() => s.choose(q, o.label)}
                      // One alignment per variant (cn is clsx, not tailwind-merge: items-start beside items-center would win by CSS order):
                      // the inbox centres the radio and the key cap on the option, as the triage sample draws it.
                      className={cn(
                        'flex min-w-0 rounded-[8px] border text-left outline-none transition-colors duration-150 focus-visible:border-primary disabled:opacity-60',
                        inbox ? 'min-h-[48px] items-center gap-3 px-3 py-2' : 'items-start gap-2.5 px-2.5 py-1.5',
                        on ? 'border-primary bg-[color-mix(in_srgb,var(--mux-primary)_8%,transparent)]' : 'border-border hover:bg-surface-hover light:hover:bg-surface-2',
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'flex size-3.5 shrink-0 items-center justify-center border',
                          inbox ? '' : 'mt-[2px]',
                          q.multiSelect ? 'rounded-[4px]' : 'rounded-full',
                          on ? 'border-primary bg-primary text-on-primary' : 'border-border-strong',
                        )}
                      >
                        {on && <Check size={9} strokeWidth={3} />}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn('leading-[18px] font-medium text-text', inbox ? 'text-[13px]' : 'text-[12.5px]')}>{o.label}</span>
                        {o.description && <span className="text-[11.5px] leading-snug text-text-3">{o.description}</span>}
                      </span>
                      {keyed && oi < MAX_OPTION_KEYS && (
                        <kbd
                          aria-hidden
                          className={cn(
                            'ml-auto inline-flex size-[22px] shrink-0 items-center justify-center rounded-chip border font-mono text-[11.5px] leading-none',
                            on ? 'border-primary bg-primary text-on-primary' : 'border-border bg-surface-2 text-text-3',
                            on && inbox && 'shadow-[0_0_0_3px_color-mix(in_srgb,var(--mux-primary)_28%,transparent)]',
                          )}
                        >
                          {oi + 1}
                        </kbd>
                      )}
                    </button>
                  );
                })}
                <OtherField
                  inbox={inbox}
                  keyed={keyed}
                  value={other[q.question] ?? ''}
                  disabled={busy}
                  index={qi}
                  onChange={(v) => s.type(q, v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && onFieldEscape && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      onFieldEscape();
                      return;
                    }
                    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (answered) onSubmit(answers);
                  }}
                  placeholder={q.options.length ? (inbox ? 'Other… type your own answer' : 'Other…') : 'Your answer…'}
                  ariaLabel={`Other answer: ${q.question}`}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <DecisionButton surface={variant} variant="primary" glyph={keys.submit} primaryAction disabled={busy || !answered} onClick={() => onSubmit(answers)} data-testid="question-submit">
          Submit answers
        </DecisionButton>
        <DecisionButton surface={variant} variant="ghost" glyph={keys.skip} disabled={busy} onClick={onSkip} data-testid="question-skip">
          Skip
        </DecisionButton>
        {aside && <span className="ml-auto inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] text-text-4">{aside}</span>}
      </div>
    </div>
  );

  if (!inbox) return <CardFrame surface="session">{card}</CardFrame>;
  return (
    <div role="group" aria-labelledby={titleId} data-testid="inbox-action-card" data-kind="question">
      {card}
    </div>
  );
}
