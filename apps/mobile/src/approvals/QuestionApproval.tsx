// The question card: Claude's own AskUserQuestion, answered in place of Allow / Deny (DESIGN §6.1 question card, TF 5.5).
//
// One block per question — the header chip, the question, its options as radio or checkbox rows, and an "Other" field — exactly
// as the desktop's QuestionCard draws it. The answers themselves are built by `formatAnswer` and sanitised by `sanitizeAnswers`
// (decisions.ts), which is the same pair main runs, so an answer that reaches the CLI reads identically from either client.
//
// Nothing here is held or gated: a question answers a question. It writes no rule, runs no command and changes no mode.

import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { formatAnswer, type AskQuestion } from '@shared/askUserQuestion';

import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { Check } from '../components/transcript/icons';
import { useTheme } from '../theme/ThemeProvider';
import { TextField } from './TextField';
import { answersDecision, skipDecision } from './decisions';
import type { CardBodyProps } from './cardBody';

export interface QuestionApprovalProps extends CardBodyProps {
  questions: AskQuestion[];
}

export function QuestionApproval({ request, busy, answer, questions }: QuestionApprovalProps) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const answers = useMemo(() => {
    const out: Record<string, string> = {};
    for (const q of questions) {
      const text = formatAnswer(picked[q.question] ?? [], other[q.question]);
      if (text) out[q.question] = text;
    }
    return out;
  }, [questions, picked, other]);
  const answered = Object.keys(answers).length > 0;

  const choose = (q: AskQuestion, label: string) => {
    if (q.multiSelect) {
      setPicked((p) => {
        const current = p[q.question] ?? [];
        return { ...p, [q.question]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] };
      });
      return;
    }
    setPicked((p) => ({ ...p, [q.question]: [label] }));
    setOther((o) => ({ ...o, [q.question]: '' }));         // one answer per single-choice question: an option replaces typed text
  };

  const type = (q: AskQuestion, value: string) => {
    setOther((o) => ({ ...o, [q.question]: value }));
    if (!q.multiSelect && value.trim()) setPicked((p) => ({ ...p, [q.question]: [] }));   // …and typed text replaces the option
  };

  return (
    <View style={styles.body}>
      {questions.map((q) => (
        <Question key={q.question} q={q} chosen={picked[q.question] ?? []} other={other[q.question] ?? ''} busy={busy} onChoose={choose} onType={type} />
      ))}

      <View style={styles.actions}>
        <Button
          label="Submit answers"
          variant="primary"
          disabled={!answered}
          disabledReason="Choose an option or type an answer first."
          busy={busy}
          onPress={() => answer(answersDecision(request, answers))}
        />
        {/* Skip is an allow with no answers, which tells Claude the user did not answer — not a deny, which would reject the call. */}
        <Button label="Skip" variant="ghost" busy={busy} onPress={() => answer(skipDecision())} />
      </View>
    </View>
  );
}

function Question({
  q,
  chosen,
  other,
  busy,
  onChoose,
  onType,
}: {
  q: AskQuestion;
  chosen: string[];
  other: string;
  busy: boolean;
  onChoose(q: AskQuestion, label: string): void;
  onType(q: AskQuestion, value: string): void;
}) {
  const theme = useTheme();
  return (
    <View accessibilityRole="none" style={styles.question}>
      <View style={styles.questionHead}>
        {q.header ? (
          <Text variant="mono" tone="text3" style={[styles.chip, { borderColor: theme.colours.border, borderRadius: theme.radii.chip }]}>
            {q.header}
          </Text>
        ) : null}
        <Text variant="ui" style={styles.questionText}>
          {q.question}
        </Text>
        {q.multiSelect ? <Text variant="meta" tone="text4">Choose any</Text> : null}
      </View>

      {q.options.map((option) => {
        const on = chosen.includes(option.label);
        return (
          <Pressable
            key={option.label}
            accessibilityRole={q.multiSelect ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: on, disabled: busy }}
            disabled={busy}
            onPress={() => onChoose(q, option.label)}
            style={[
              styles.option,
              {
                borderColor: on ? theme.colours.primary : theme.colours.border,
                backgroundColor: on ? theme.colours.primarySoft : 'transparent',
                borderRadius: theme.radii.input,
              },
            ]}
          >
            <View
              style={[
                styles.mark,
                {
                  borderRadius: q.multiSelect ? 4 : 999,
                  borderColor: on ? theme.colours.primary : theme.colours.borderStrong,
                  backgroundColor: on ? theme.colours.primary : 'transparent',
                },
              ]}
            >
              {on ? <Check size={10} strokeWidth={3} color={theme.colours.onPrimary} /> : null}
            </View>
            <View style={styles.optionBody}>
              <Text variant="ui">{option.label}</Text>
              {option.description ? (
                <Text variant="secondary" tone="text3">
                  {option.description}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}

      <TextField
        value={other}
        onChangeText={(value) => onType(q, value)}
        editable={!busy}
        placeholder={q.options.length ? 'Other…' : 'Your answer…'}
        accessibilityLabel={`Other answer: ${q.question}`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  question: { gap: 6 },
  questionHead: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 6, paddingVertical: 1, borderWidth: StyleSheet.hairlineWidth, fontSize: 10 },
  questionText: { flexShrink: 1 },
  option: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 10, borderWidth: StyleSheet.hairlineWidth, minHeight: 44 },
  mark: { width: 16, height: 16, marginTop: 2, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  optionBody: { flex: 1, minWidth: 0, gap: 2 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
