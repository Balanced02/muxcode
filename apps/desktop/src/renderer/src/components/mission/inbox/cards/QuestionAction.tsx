// The question card in the inbox (DESIGN §6.8 Inbox): the session's own QuestionCard with its answer state lifted
// (useQuestionAnswers), so 1–9 pick an option of the active question, ↵ sends what is answered and s skips (esc stays "back", R3).
// Answers are exactly what the session's card sends (answersDecision / skipQuestionsDecision).

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Account } from '@shared/models';
import { QuestionCard, useQuestionAnswers } from '../../../session/QuestionCard';
import { answersDecision, skipQuestionsDecision } from '../../../session/permissionDecisions';
import { questionsOf } from '@shared/permissionRequest';
import type { PermissionDecision } from '../../../../state/sessionStore';
import type { ClearedVerb } from '@shared/inbox/cleared';
import { requestRecord } from '../inboxActions';
import { useInbox } from '../inboxContext';
import type { InboxItem } from '@shared/inbox/model';

export function QuestionAction({ item, account }: { item: InboxItem; account?: Account }) {
  const inbox = useInbox();
  const request = item.request!;
  const questions = useMemo(() => questionsOf(request) ?? [], [request]);
  const state = useQuestionAnswers(questions);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const decide = async (decision: PermissionDecision, verb: ClearedVerb, target?: string): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await inbox.submitDecision(item, decision, { ...requestRecord(item, verb), ...(target ? { target } : {}) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const submit = (answers: Record<string, string>) => {
    if (Object.keys(answers).length === 0) return;
    void decide(answersDecision(answers), 'Answered', Object.values(answers)[0]);
  };

  const latest = useRef({ state, submit, decide });
  latest.current = { state, submit, decide };
  const { registerHandle, reportQuestion, echoPick } = inbox;
  useEffect(() => {
    registerHandle({
      run(action, binding) {
        const { state: s, submit: send, decide: d } = latest.current;
        switch (action) {
          case 'pick': {
            const q = questions[s.active];
            const index = binding?.option ?? -1;
            const option = q?.options[index];
            if (!q || !option) return false;
            const current = s.picked[q.question] ?? [];
            const after = q.multiSelect ? (current.includes(option.label) ? current.filter((l) => l !== option.label) : [...current, option.label]) : [option.label];
            // Still answered after the key: an option of this question, its typed Other answer (kept beside a multi-select's options),
            // or another question's answer — useQuestionAnswers' own rule for what Submit sends.
            const typed = q.multiSelect && (s.other[q.question] ?? '').trim() !== '';
            const answeredElsewhere = Object.keys(s.answers).some((k) => k !== q.question);
            s.pickIndex(index);
            echoPick(String(index + 1), option.label, after.length > 0 || typed || answeredElsewhere, after.includes(option.label));
            return true;
          }
          case 'submit':
            if (!s.answered) return false;
            send(s.answers);
            return true;
          case 'skip':
            void d(skipQuestionsDecision(), 'Skipped');
            return true;
          default:
            return false;
        }
      },
    });
    return () => registerHandle(null);
  }, [registerHandle, echoPick, questions]);

  const active = state.active;
  const optionCount = questions[active]?.options.length ?? 0;
  useEffect(() => {
    reportQuestion({ answered: state.answered, active, optionCount });
  }, [reportQuestion, state.answered, active, optionCount]);
  useEffect(() => () => reportQuestion(null), [reportQuestion]);

  return (
    <QuestionCard
      questions={questions}
      waiting={item.waiting}
      busy={busy}
      state={state}
      variant="inbox"
      keys={{ submit: '↵', skip: 's' }}
      optionKeys
      onSubmit={submit}
      onSkip={() => void decide(skipQuestionsDecision(), 'Skipped')}
      onFieldEscape={inbox.focusQueue}
      aside={account ? `Claude carries on in this session, on ${account.alias}` : 'Claude carries on in this session'}
    />
  );
}
