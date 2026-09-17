// Question card (DESIGN §6.1 · ARCHITECTURE §6, TF 5.5): Claude's AskUserQuestion answered in place of the generic permission prompt. One
// block per question (header chip, question, its options as radio or checkbox rows, and an "Other" field for a free-text answer); Submit
// sends the answers, Skip sends none (Claude is told the user did not answer). ↵ / esc are routed by PermissionPrompt.

import { Check, MessageCircleQuestion } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatAnswer, type AskQuestion } from '@shared/askUserQuestion';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';

export interface QuestionCardProps {
  questions: AskQuestion[];
  /** Requests waiting in total (shows "1 of N" when more than one). */
  waiting: number;
  busy: boolean;
  /** The answers as they stand after every change (PermissionPrompt's ↵ submits them). */
  onAnswersChange(answers: Record<string, string>): void;
  onSubmit(answers: Record<string, string>): void;
  onSkip(): void;
}

export function QuestionCard({ questions, waiting, busy, onAnswersChange, onSubmit, onSkip }: QuestionCardProps) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const answers = useMemo(() => {
    const out: Record<string, string> = {};
    for (const q of questions) {
      const answer = formatAnswer(picked[q.question] ?? [], other[q.question]);
      if (answer) out[q.question] = answer;
    }
    return out;
  }, [questions, picked, other]);
  const answered = Object.keys(answers).length > 0;
  useEffect(() => onAnswersChange(answers), [answers, onAnswersChange]);

  const choose = (q: AskQuestion, label: string) => {
    if (q.multiSelect) {
      setPicked((p) => {
        const current = p[q.question] ?? [];
        return { ...p, [q.question]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] };
      });
      return;
    }
    setPicked((p) => ({ ...p, [q.question]: [label] }));
    setOther((o) => ({ ...o, [q.question]: '' }));   // one answer per single-choice question: an option replaces typed text
  };
  const type = (q: AskQuestion, value: string) => {
    setOther((o) => ({ ...o, [q.question]: value }));
    if (!q.multiSelect && value.trim()) setPicked((p) => ({ ...p, [q.question]: [] }));   // …and typed text replaces the option
  };

  return (
    <div className="mx-auto w-full max-w-[832px] shrink-0 px-4 pb-2" data-testid="permission-prompt">
      <div
        role="alertdialog"
        aria-modal={false}
        aria-labelledby="permission-title"
        className="relative flex flex-col gap-3 overflow-hidden rounded-card border border-border bg-tool-card py-2.5 pr-3 pl-4 shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)] light:bg-surface light:shadow-popover"
        data-testid="question-card"
      >
        <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-primary" />
        <div className="flex min-w-0 items-center gap-2">
          <MessageCircleQuestion size={14} aria-hidden className="shrink-0 text-primary" />
          <span id="permission-title" className="min-w-0 flex-1 truncate text-[13px] font-semibold text-text">
            {questions.length > 1 ? `Claude has ${questions.length} questions` : 'Claude has a question'}
          </span>
          {waiting > 1 && (
            <span className="shrink-0 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${waiting} requests waiting`}>
              1 of {waiting}
            </span>
          )}
        </div>

        <div className="flex max-h-[380px] flex-col gap-3.5 overflow-y-auto pr-0.5">
          {questions.map((q, qi) => {
            const labelId = `question-${qi}`;
            const chosen = picked[q.question] ?? [];
            return (
              <div key={q.question} role="group" aria-labelledby={labelId} className="flex min-w-0 flex-col gap-1.5" data-testid="question">
                <div id={labelId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  {q.header && (
                    <span className="shrink-0 rounded-chip border border-border px-1.5 py-px font-mono text-[10px] leading-4 text-text-3">{q.header}</span>
                  )}
                  <span className="min-w-0 text-[12.5px] leading-snug font-medium text-text">{q.question}</span>
                  {q.multiSelect && <span className="shrink-0 text-[11px] text-text-4">Choose any</span>}
                </div>
                <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question} className="flex flex-col gap-1">
                  {q.options.map((o) => {
                    const on = chosen.includes(o.label);
                    return (
                      <button
                        key={o.label}
                        type="button"
                        role={q.multiSelect ? 'checkbox' : 'radio'}
                        aria-checked={on}
                        disabled={busy}
                        onClick={() => choose(q, o.label)}
                        className={cn(
                          'flex min-w-0 items-start gap-2.5 rounded-[8px] border px-2.5 py-1.5 text-left outline-none transition-colors duration-150 focus-visible:border-primary disabled:opacity-60',
                          on ? 'border-primary bg-[color-mix(in_srgb,var(--mux-primary)_8%,transparent)]' : 'border-border hover:bg-surface-hover',
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'mt-[2px] flex size-3.5 shrink-0 items-center justify-center border',
                            q.multiSelect ? 'rounded-[4px]' : 'rounded-full',
                            on ? 'border-primary bg-primary text-on-primary' : 'border-border-strong',
                          )}
                        >
                          {on && <Check size={9} strokeWidth={3} />}
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="text-[12.5px] leading-[18px] font-medium text-text">{o.label}</span>
                          {o.description && <span className="text-[11.5px] leading-snug text-text-3">{o.description}</span>}
                        </span>
                      </button>
                    );
                  })}
                  <input
                    type="text"
                    value={other[q.question] ?? ''}
                    disabled={busy}
                    onChange={(e) => type(q, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      if (answered) onSubmit(answers);
                    }}
                    placeholder={q.options.length ? 'Other…' : 'Your answer…'}
                    aria-label={`Other answer: ${q.question}`}
                    className="h-8 rounded-[8px] border border-border bg-surface px-2.5 text-[12.5px] text-text outline-none placeholder:text-text-4 focus-visible:border-primary light:bg-surface-2"
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <Button variant="primary" size="sm" shortcut="↵" disabled={busy || !answered} onClick={() => onSubmit(answers)} data-testid="question-submit">
            Submit answers
          </Button>
          <Button variant="ghost" size="sm" shortcut="esc" disabled={busy} onClick={onSkip} data-testid="question-skip">
            Skip
          </Button>
        </div>
      </div>
    </div>
  );
}
