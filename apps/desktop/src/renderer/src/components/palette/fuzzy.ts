// Fuzzy matching for the command palette (DESIGN §6.6) and the account switcher search. Pure, no DOM.
// A query is split into whitespace tokens; every token must match the text as a subsequence. Matches score higher at word starts,
// in consecutive runs, as a contiguous substring and as a prefix, so "sw acc" ranks "Switch account for this session" first and
// "gc" finds "Show git changes".

const WORD_BREAK = /[^a-z0-9]/;

/**
 * Lower-case one UTF-16 unit at a time; a unit whose lower case is longer ("İ" → "i" + combining dot) keeps only its first unit, so
 * `lower[i]` stays aligned with `text[i]` (a project named "Lumen İnsights" must not throw while ranking) and "insights" still finds it.
 */
export function foldCase(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const lower = ch.toLowerCase();
    out += lower.length === 1 ? lower : lower[0]!;
  }
  return out;
}

function isWordStart(original: string, lower: string, i: number): boolean {
  if (i === 0) return true;
  const prev = lower[i - 1]!;
  if (WORD_BREAK.test(prev)) return true;
  // camelCase / PascalCase boundary ("CarerHome" -> "H")
  const ch = original[i]!;
  return ch !== ch.toLowerCase() && original[i - 1] === original[i - 1]!.toLowerCase();
}

/**
 * Best subsequence score of one token in `text` (0 = no match). Dynamic programming over (token char, text position) so an early
 * mediocre match never hides a later word-start run.
 */
function tokenScore(token: string, original: string, lower: string): number {
  const n = lower.length;
  const m = token.length;
  if (m === 0) return 1;
  if (m > n) return 0;
  const NEG = -1;
  // prev[j] = best score with token[0..i-1] matched and token[i-1] at text[j]
  let prev = new Array<number>(n).fill(NEG);
  for (let j = 0; j < n; j++) {
    if (lower[j] === token[0]) prev[j] = 1 + (isWordStart(original, lower, j) ? 8 : 0) + (j === 0 ? 4 : 0);
  }
  for (let i = 1; i < m; i++) {
    const cur = new Array<number>(n).fill(NEG);
    let bestBefore = NEG;   // max prev[k] for k < j - 1 (non-consecutive)
    for (let j = 1; j < n; j++) {
      if (j - 2 >= 0 && prev[j - 2]! > bestBefore) bestBefore = prev[j - 2]!;
      if (lower[j] !== token[i]) continue;
      const wordStart = isWordStart(original, lower, j) ? 6 : 0;
      const consecutive = prev[j - 1]! > NEG ? prev[j - 1]! + 1 + 5 + wordStart : NEG;
      const gap = bestBefore > NEG ? bestBefore + 1 + wordStart : NEG;
      cur[j] = Math.max(consecutive, gap);
    }
    prev = cur;
  }
  let best = NEG;
  for (const v of prev) if (v > best) best = v;
  if (best <= NEG) return 0;
  const at = lower.indexOf(token);
  if (at >= 0) best += token.length * 2 + (at === 0 ? 12 : isWordStart(original, lower, at) ? 6 : 0);
  return best;
}

/**
 * Score `text` against `query` (0 = no match; higher is better). An empty query matches everything with score 1.
 * Shorter texts win ties (a small length penalty keeps the score positive).
 */
export function fuzzyScore(query: string, text: string): number {
  const folded = foldCase(query).trim();
  const tokens = folded.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;
  const lower = foldCase(text);
  let total = 0;
  for (const t of tokens) {
    const s = tokenScore(t, text, lower);
    if (s <= 0) return 0;
    total += s;
  }
  if (lower.startsWith(folded)) total += 10;
  return total + Math.max(0.1, 1 - lower.length / 200);
}

/** Best score over several fields; the first (primary label) counts fully, the rest at `secondaryWeight`. */
export function fuzzyScoreFields(query: string, fields: readonly (string | undefined)[], secondaryWeight = 0.6): number {
  let best = 0;
  fields.forEach((f, i) => {
    if (!f) return;
    const s = fuzzyScore(query, f) * (i === 0 ? 1 : secondaryWeight);
    if (s > best) best = s;
  });
  return best;
}
