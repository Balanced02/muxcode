// AskUserQuestion helpers (TF 5.5): parsing the tool input, formatting an answer like the CLI's dialog, and what MuxCode passes on.
import { describe, expect, it } from 'vitest';
import { MAX_ANSWER_CHARS, askQuestions, formatAnswer, sanitizeAnswers, unansweredAnnotations } from '@shared/askUserQuestion';

const INPUT = {
  questions: [
    { question: 'Which sign-in should the berth planner use?', header: 'Sign-in', multiSelect: false,
      options: [{ label: 'Harbour account', description: 'One sign-in for every berth' }, { label: 'Email link' }] },
    { question: 'Which screens need the new header?', header: 'Screens', multiSelect: true, options: [{ label: 'Home' }, { label: 'Berths' }] },
  ],
};

describe('askUserQuestion', () => {
  it('askQuestions parses leniently: no question text or a repeated one is skipped, label-less options dropped; undefined when none', () => {
    expect(askQuestions(INPUT)).toEqual([
      { question: 'Which sign-in should the berth planner use?', header: 'Sign-in', multiSelect: false,
        options: [{ label: 'Harbour account', description: 'One sign-in for every berth' }, { label: 'Email link' }] },
      { question: 'Which screens need the new header?', header: 'Screens', multiSelect: true, options: [{ label: 'Home' }, { label: 'Berths' }] },
    ]);
    expect(askQuestions({ questions: [
      { question: 'Free text only?' }, { question: 'Free text only?' }, { header: 'x' }, 'nope',
      { question: 'Odd options', options: [{ label: '' }, { description: 'no label' }, { label: 'Keep', description: '  ' }], multiSelect: 'yes' },
    ] })).toEqual([
      { question: 'Free text only?', options: [], multiSelect: false },
      { question: 'Odd options', options: [{ label: 'Keep' }], multiSelect: false },
    ]);
    expect(askQuestions({ questions: [] })).toBeUndefined();
    expect(askQuestions({})).toBeUndefined();
    expect(askQuestions(null)).toBeUndefined();
  });

  it('formatAnswer joins labels with ", " (quoting a label that holds ", " or a quote), then the typed text', () => {
    expect(formatAnswer(['Home'])).toBe('Home');
    expect(formatAnswer(['Home', 'Berths'], '  and the footer ')).toBe('Home, Berths, and the footer');
    expect(formatAnswer(['Home, mobile', 'The "new" one'])).toBe('"Home, mobile", "The \\"new\\" one"');
    expect(formatAnswer([], 'Only text')).toBe('Only text');
    expect(formatAnswer([], '   ')).toBe('');
  });

  it('sanitizeAnswers keeps only the asked questions, non-empty strings, trimmed and capped', () => {
    expect(sanitizeAnswers(INPUT, {
      'Which sign-in should the berth planner use?': '  Email link ',
      'Which screens need the new header?': '',
      'A question Claude never asked': 'Harbour account',
      __proto__: 'x',
    })).toEqual({ 'Which sign-in should the berth planner use?': 'Email link' });
    expect(sanitizeAnswers(INPUT, { 'Which screens need the new header?': 42 })).toEqual({});
    expect(sanitizeAnswers(INPUT, undefined)).toEqual({});
    expect(sanitizeAnswers(INPUT, { 'Which screens need the new header?': 'x'.repeat(MAX_ANSWER_CHARS + 10) })['Which screens need the new header?']).toHaveLength(MAX_ANSWER_CHARS);
  });
});

describe('unansweredAnnotations (2.1.312 ask_user_question_unanswered_v1)', () => {
  const SIGN_IN = 'Which sign-in should the berth planner use?';
  const SCREENS = 'Which screens need the new header?';

  it('marks every question the answers leave out as skipped, and nothing when all are answered', () => {
    expect(unansweredAnnotations(INPUT, {})).toEqual({ [SIGN_IN]: { unanswered: 'skipped' }, [SCREENS]: { unanswered: 'skipped' } });
    expect(unansweredAnnotations(INPUT, { [SIGN_IN]: 'Email link' })).toEqual({ [SCREENS]: { unanswered: 'skipped' } });
    expect(unansweredAnnotations(INPUT, { [SIGN_IN]: 'Email link', [SCREENS]: 'Home' })).toBeUndefined();
  });

  it("keeps the input's own annotations, adding the mark beside a question's notes", () => {
    const input = { ...INPUT, annotations: { [SIGN_IN]: { notes: 'Ask the harbour master' }, [SCREENS]: { preview: 'Home' } } };
    expect(unansweredAnnotations(input, { [SCREENS]: 'Home' })).toEqual({
      [SIGN_IN]: { notes: 'Ask the harbour master', unanswered: 'skipped' },
      [SCREENS]: { preview: 'Home' },
    });
  });

  it('is undefined for an input without questions', () => {
    expect(unansweredAnnotations({}, {})).toBeUndefined();
    expect(unansweredAnnotations(null, {})).toBeUndefined();
  });
});
