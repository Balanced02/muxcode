// AskUserQuestion (TF 5.5). Claude asks 1–4 multiple-choice questions through an ordinary can_use_tool request; the host answers by
// allowing it with `updatedInput = { ...input, answers: { [question text]: answer } }` — an allow without answers tells Claude "The user
// did not answer the questions.". Pure helpers shared by the question card (renderer) and SessionManager (main).

export const ASK_USER_QUESTION = 'AskUserQuestion';
/** The longest answer passed on (the CLI's own cap for an answer card, TF 5.5). */
export const MAX_ANSWER_CHARS = 8192;

export interface AskOption { label: string; description?: string }
export interface AskQuestion { question: string; header?: string; options: AskOption[]; multiSelect: boolean }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/**
 * The questions of an AskUserQuestion input, leniently: an entry without question text (or repeating one) is skipped, options without a
 * label are dropped, `multiSelect` is true only when set. `undefined` when no question remains — the caller falls back to the generic prompt.
 */
export function askQuestions(input: unknown): AskQuestion[] | undefined {
  if (!isObj(input) || !Array.isArray(input.questions)) return undefined;
  const out: AskQuestion[] = [];
  const seen = new Set<string>();
  for (const raw of input.questions) {
    if (!isObj(raw)) continue;
    const question = text(raw.question);
    if (!question || seen.has(question)) continue;
    seen.add(question);
    const options: AskOption[] = [];
    for (const o of Array.isArray(raw.options) ? raw.options : []) {
      const label = isObj(o) ? text(o.label) : undefined;
      if (!label) continue;
      const description = text((o as Record<string, unknown>).description);
      options.push(description ? { label, description } : { label });
    }
    const header = text(raw.header)?.trim();
    out.push({ question, ...(header ? { header } : {}), options, multiSelect: raw.multiSelect === true });
  }
  return out.length ? out : undefined;
}

/**
 * One answer the way the CLI's own question dialog builds it: the chosen labels joined with ", " (a label holding ", " or a quote is
 * JSON-quoted so the join stays readable), then any typed text. Empty when nothing was chosen or typed.
 */
export function formatAnswer(labels: readonly string[], other?: string): string {
  const parts = labels.map((l) => (l.includes(', ') || l.includes('"') ? JSON.stringify(l) : l));
  const typed = other?.trim();
  if (typed) parts.push(typed);
  return parts.join(', ');
}

/** The `answers` MuxCode sends: only keys that name one of the input's questions, non-empty string values (trimmed, capped). */
export function sanitizeAnswers(input: unknown, answers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(answers)) return out;
  const questions = new Set((askQuestions(input) ?? []).map((q) => q.question));
  for (const [question, value] of Object.entries(answers)) {
    if (!questions.has(question) || question === '__proto__' || typeof value !== 'string') continue;
    const answer = value.trim();
    if (answer) out[question] = answer.length > MAX_ANSWER_CHARS ? answer.slice(0, MAX_ANSWER_CHARS) : answer;
  }
  return out;
}

/** system/init capability (2.1.312, TF 5.5): an answer may mark a question it leaves unanswered, `annotations[question].unanswered`. */
export const ASK_UNANSWERED_CAPABILITY = 'ask_user_question_unanswered_v1';

/**
 * The `annotations` to send beside `answers` for a CLI that advertises ASK_UNANSWERED_CAPABILITY: each asked question the answers leave out
 * marked `{ unanswered: 'skipped' }` (Skip, or a Submit with some left blank), over any annotations the input already carries. The model
 * does not see the mark — `answers` still says "The user did not answer" — but the tool result and the transcript record how it ended.
 * Undefined when every question was answered and the input had none. Send it only to a CLI that advertises it: an older one on a strict host
 * refuses the whole answer (sdk.d.ts).
 */
export function unansweredAnnotations(input: unknown, answers: Readonly<Record<string, string>>): Record<string, unknown> | undefined {
  const given = isObj(input) && isObj(input.annotations) ? input.annotations : {};
  const out: Record<string, unknown> = { ...given };
  for (const q of askQuestions(input) ?? []) {
    if (q.question in answers || q.question === '__proto__') continue;
    out[q.question] = { ...(isObj(given[q.question]) ? given[q.question] as Record<string, unknown> : {}), unanswered: 'skipped' };
  }
  return Object.keys(out).length ? out : undefined;
}
