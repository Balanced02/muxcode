// @-mentions in prompts (DESIGN §6.1 "user attachments and @-mentions render as file chips under the message"; §4 composer).
// The composer appends its file chips as a trailing line of `@path` tokens, the form the CLI reads; the transcript turns that
// line back into chips. A path with whitespace is quoted: @"docs/release notes.md". Pure TS: no node/electron imports.
//
// Extracted out of the renderer so the phone's composer reads the same tokens the desktop's writes (docs/REMOTE.md §7: the
// clients must not diverge). The renderer re-exports every name from its old path, so its own call sites are unchanged.

export interface ParsedPrompt {
  /** Text without the trailing mention-only lines. */
  text: string;
  /** Mentioned paths in order, without duplicates. */
  mentions: string[];
}

/**
 * One `@path` token: `@"quoted path"`, or `@` followed by non-whitespace (the CLI reads the same form, so paths such as
 * `app/(tabs)/index.tsx` or `src/@types/env.d.ts` stay one token). An unquoted token only counts as a file when it contains a
 * `/` or a `.` (so "@alex" alone is not a file).
 */
const TOKEN_RE = /@"([^"\n]+)"|@([^\s"]+)/g;
const looksLikePath = (p: string) => /[/.]/.test(p) && !/^\.+$/.test(p);

export function formatMention(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/** The prompt the composer sends: text, then a blank line and the chips as mentions. */
export function composePrompt(text: string, paths: string[]): string {
  const body = text.trim();
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return body;
  const line = unique.map(formatMention).join(' ');
  return body ? `${body}\n\n${line}` : line;
}

/** Trailing sentence punctuation after an unquoted mention ("see @src/a.ts."), and a `)` that closes text around it. */
function trimToken(raw: string): string {
  let p = raw.replace(/[.,;:!?]+$/, '');
  while (p.endsWith(')') && (p.match(/\(/g)?.length ?? 0) < (p.match(/\)/g)?.length ?? 0)) p = p.slice(0, -1).replace(/[.,;:!?]+$/, '');
  return p;
}

interface Token { path: string | null; start: number; end: number }

/** Every `@` token in `text` with the file path it names (null when it is not a mention: an email, a handle, "@"). */
function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (start > 0 && !/[\s(\[]/.test(text[start - 1]!)) {
      out.push({ path: null, start, end });   // "alex@example.com" is not a mention
      continue;
    }
    if (m[1] !== undefined) {
      out.push({ path: m[1], start, end });
      continue;
    }
    const path = trimToken(m[2] ?? '');
    out.push({ path: path && looksLikePath(path) ? path : null, start, end });
  }
  return out;
}

/** Mentions anywhere in `text`, in order (inline ones stay in the text; see parsePrompt). */
export function findMentions(text: string): string[] {
  const out: string[] = [];
  for (const t of tokens(text)) if (t.path && !out.includes(t.path)) out.push(t.path);
  return out;
}

/** The extensions of the pictures a mention hands the agent as an image (a composer's image chip, a pasted screenshot). */
export const IMAGE_MENTION_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff']);

/** Whether a path (or a file name) names an image by its extension (any case): how a composer and the Grok driver tell an image mention. */
export function isImagePath(p: string): boolean {
  return IMAGE_MENTION_EXTENSIONS.has(/\.([^./]+)$/.exec(typeof p === 'string' ? p : '')?.[1]?.toLowerCase() ?? '');
}

/** The mentions in `text` that name an image by their extension (any case), in order. */
export function imageMentions(text: string): string[] {
  return findMentions(text).filter(isImagePath);
}

/** The mentions of a line made only of mentions, else null. */
function mentionLine(line: string): string[] | null {
  const found = tokens(line);
  if (found.length === 0 || found.some((t) => t.path === null)) return null;
  let rest = '';
  let at = 0;
  for (const t of found) {
    rest += line.slice(at, t.start);
    at = t.end;
  }
  rest += line.slice(at);
  return rest.trim() === '' ? found.map((t) => t.path!) : null;
}

/** Split a user prompt into display text and file chips: trailing lines made only of mentions become chips. */
export function parsePrompt(raw: string): ParsedPrompt {
  const lines = raw.replace(/\s+$/, '').split('\n');
  const trailing: string[] = [];
  while (lines.length > 0) {
    const line = lines.at(-1)!.trim();
    if (line === '') {
      if (trailing.length === 0) break;
      lines.pop();
      continue;
    }
    const mentions = mentionLine(line);
    if (!mentions) break;
    trailing.unshift(...mentions);
    lines.pop();
  }
  const text = lines.join('\n').replace(/\s+$/, '');
  return { text, mentions: [...new Set(trailing)] };
}

/**
 * The mention being typed: text before the caret ends in `@query`, so a file picker can open on it. `start` is the index of the
 * `@` itself, which is what a pick replaces.
 *
 * Deliberately looser than `TOKEN_RE`: this runs on a half-typed path, where `@sr` is a mention in progress and not yet
 * something `looksLikePath` would accept.
 */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@"]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

export function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').at(-1) || path;
}
