// Shell rc CLAUDE_CONFIG_DIR discovery (docs/ARCHITECTURE.md §5.6, TF 2 step 1b; fixes the earlier-menu-bar-app bugs listed in TF 2 / 7.2).
//
// A small quote-aware tokenizer (zsh/bash or fish rules, picked from the file name) finds every place that sets CLAUDE_CONFIG_DIR:
//   alias n='CLAUDE_CONFIG_DIR=X …' / alias n="…"      the alias body is re-parsed, as the shell does when the alias runs
//   export|typeset|declare|local|readonly CLAUDE_CONFIG_DIR=X
//   CLAUDE_CONFIG_DIR=X cmd, env [opts] CLAUDE_CONFIG_DIR=X cmd, a bare CLAUDE_CONFIG_DIR=X
//   function bodies: name() { … }, function name { … }, fish function name … end (the function name becomes aliasName)
//   fish: set -gx CLAUDE_CONFIG_DIR X, alias n 'env CLAUDE_CONFIG_DIR=X claude', abbr -a n 'env CLAUDE_CONFIG_DIR=X claude'
// Comments start at an unquoted '#' at the start of a word (so `… # note` is ignored, `a#b` is not). A value ends at its closing
// quote or at unquoted whitespace / ; & | ( ).
//
// Expansion follows the shell at run time (verified with zsh -f and bash --norc; fish rules are unverified):
//   - `$HOME` / `${HOME}` expand unquoted and inside double quotes, never inside single quotes;
//   - `~` expands at the start of an assignment value (`X=~/…`, `export X=~/…`), not when quoted (`X='~/…'` keeps a literal `~`);
//     for `env X=~/…` bash expands it and zsh / fish do not; fish `set -gx X ~/…` expands it;
//   - any other variable or command substitution makes the value unresolvable (no hit).
// `configDir` is the string the shell passes at run time: normally an absolute path, but it keeps a literal `~` when the shell does
// (the scanner warns about those instead of importing them). `literal` is the value after quote removal, before expansion;
// `rawValue` is the value as written (quotes included).

export interface RcHit { file: string; line: number; aliasName?: string; rawValue: string; configDir: string /* expanded absolute */; literal: string }

/** rc files scanned in order, as paths RELATIVE TO HOME: ~/.zshrc ~/.zprofile ~/.zshenv ~/.bashrc ~/.bash_profile ~/.profile ~/.config/fish/config.fish */
export const RC_FILES: string[] = [
  '.zshrc',
  '.zprofile',
  '.zshenv',
  '.bashrc',
  '.bash_profile',
  '.profile',
  '.config/fish/config.fish',
];

export type RcDialect = 'zsh' | 'bash' | 'fish';

const VAR_NAME = 'CLAUDE_CONFIG_DIR';

/** Shell rules for a file: *.fish -> fish; .zshrc/.zprofile/.zshenv/.zlogin -> zsh; .bashrc/.bash_profile/.profile/.bash_login -> bash; else zsh. */
export function rcDialect(file: string): RcDialect {
  const base = file.split('/').pop() ?? file;
  if (base.endsWith('.fish')) return 'fish';
  if (/^\.?(bashrc|bash_profile|bash_login|profile)$/.test(base)) return 'bash';
  return 'zsh';
}

// ---- tokenizer ----

type Quote = 'none' | 'quoted' | 'double';
type Seg =
  | { t: 'lit'; s: string; q: Quote }                  // text after quote removal; 'quoted' = single quotes / escapes (never expanded)
  | { t: 'var'; name: string; raw: string; q: Quote }  // $NAME, ${NAME}
  | { t: 'dyn'; raw: string; q: Quote };              // command substitution, ${…} with operators, $1, $?, …

interface Word { segs: Seg[]; raw: string; line: number }
type Tok = { k: 'word'; w: Word } | { k: 'op'; op: string; line: number } | { k: 'nl'; line: number };

function isNameStart(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z_]/.test(c);
}
function isNameChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c);
}

/** Index just past the `close` that balances the `open` at `start` (quote-aware, nested). src.length when unbalanced. */
function matchClose(src: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (c === "'") { const j = src.indexOf("'", i + 1); i = j < 0 ? src.length : j; continue; }
    if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
  }
  return src.length;
}

function tokenize(src: string, dialect: RcDialect): Tok[] {
  const fish = dialect === 'fish';
  const toks: Tok[] = [];
  let line = 1;
  let i = 0;
  let cur: { segs: Seg[]; start: number; line: number } | null = null;

  const begin = () => { cur ??= { segs: [], start: i, line }; return cur; };
  const lit = (s: string, q: Quote) => {
    const w = begin();
    const last = w.segs[w.segs.length - 1];
    if (last && last.t === 'lit' && last.q === q) last.s += s;
    else w.segs.push({ t: 'lit', s, q });
  };
  const end = (at: number) => {
    if (!cur) return;
    toks.push({ k: 'word', w: { segs: cur.segs, raw: src.slice(cur.start, at), line: cur.line } });
    cur = null;
  };
  const countLines = (from: number, to: number) => {
    for (let k = from; k < to && k < src.length; k++) if (src[k] === '\n') line++;
  };

  /** `$…` at i (sh or fish). Pushes a seg and returns the next index. */
  const dollar = (q: Quote): number => {
    const next = src[i + 1];
    if (!fish && next === '(') {
      const stop = matchClose(src, i + 1, '(', ')');
      begin().segs.push({ t: 'dyn', raw: src.slice(i, stop), q });
      countLines(i, stop);
      return stop;
    }
    if (fish && next === '(') {
      const stop = matchClose(src, i + 1, '(', ')');
      begin().segs.push({ t: 'dyn', raw: src.slice(i, stop), q });
      countLines(i, stop);
      return stop;
    }
    if (!fish && next === '{') {
      const stop = matchClose(src, i + 1, '{', '}');
      const raw = src.slice(i, stop);
      const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw);
      begin().segs.push(m ? { t: 'var', name: m[1], raw, q } : { t: 'dyn', raw, q });
      countLines(i, stop);
      return stop;
    }
    if (isNameStart(next)) {
      let j = i + 1;
      while (isNameChar(src[j])) j++;
      begin().segs.push({ t: 'var', name: src.slice(i + 1, j), raw: src.slice(i, j), q });
      return j;
    }
    if (!fish && next !== undefined && /[0-9#?@*$!\-]/.test(next)) {
      begin().segs.push({ t: 'dyn', raw: src.slice(i, i + 2), q });
      return i + 2;
    }
    lit('$', q === 'none' ? 'quoted' : q);   // a lone '$' is literal
    return i + 1;
  };

  // Here-documents (sh only): the body is text, not code, and an apostrophe in it must not open a quote that swallows later lines.
  const heredocs: { delim: string; strip: boolean }[] = [];
  const skipHeredocBodies = () => {
    for (const hd of heredocs.splice(0)) {
      // Skip only when the terminator exists (so `(( x << 2 ))` and friends never swallow the rest of the file).
      let j = i;
      let lines = 0;
      let found = false;
      while (j < src.length) {
        const nl = src.indexOf('\n', j);
        const stop = nl < 0 ? src.length : nl;
        let text = src.slice(j, stop).replace(/\r$/, '');
        if (hd.strip) text = text.replace(/^\t+/, '');
        j = nl < 0 ? src.length : nl + 1;
        if (nl >= 0) lines++;
        if (text === hd.delim) { found = true; break; }
      }
      if (!found) return;
      i = j;
      line += lines;
    }
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      end(i); toks.push({ k: 'nl', line }); line++; i++;
      if (heredocs.length > 0) skipHeredocBodies();
      continue;
    }
    if (!fish && c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      end(i);
      toks.push({ k: 'op', op: '<<', line });
      let j = i + 2;
      const strip = src[j] === '-';
      if (strip) j++;
      while (src[j] === ' ' || src[j] === '\t') j++;
      let delim = '';
      let k = j;
      while (k < src.length && !/[\s;&|()<>]/.test(src[k])) {
        const ch = src[k];
        if (ch === "'") {
          const e = src.indexOf("'", k + 1);
          const stop = e < 0 ? src.length : e;
          delim += src.slice(k + 1, stop);
          k = stop + 1;
        } else if (ch === '"') {
          let e = k + 1;
          for (; e < src.length && src[e] !== '"'; e++) {
            if (src[e] === '\\' && e + 1 < src.length) e++;
            delim += src[e];
          }
          k = e + 1;
        } else if (ch === '\\' && k + 1 < src.length) {
          delim += src[k + 1];
          k += 2;
        } else {
          delim += ch;
          k++;
        }
      }
      if (delim !== '') {
        heredocs.push({ delim, strip });
        toks.push({ k: 'word', w: { segs: [{ t: 'lit', s: delim, q: 'quoted' }], raw: src.slice(j, k), line } });   // the redirection target
      }
      i = Math.min(k, src.length);
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { end(i); i++; continue; }
    if (c === '#' && !cur) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\\') {
      if (src[i + 1] === '\n') { line++; i += 2; continue; }        // line continuation
      if (i + 1 < src.length) { lit(src[i + 1], 'quoted'); i += 2; continue; }
      i++;
      continue;
    }
    if (c === "'") {
      begin();
      let j = i + 1;
      let s = '';
      for (; j < src.length && src[j] !== "'"; j++) {
        if (fish && src[j] === '\\' && (src[j + 1] === "'" || src[j + 1] === '\\')) { s += src[j + 1]; j++; continue; }
        if (src[j] === '\n') line++;
        s += src[j];
      }
      lit(s, 'quoted');
      i = Math.min(j + 1, src.length);
      continue;
    }
    if (!fish && c === '$' && src[i + 1] === "'") {             // $'…' (ANSI-C quoting)
      begin();
      let j = i + 2;
      let s = '';
      for (; j < src.length && src[j] !== "'"; j++) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const e = src[++j];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
          continue;
        }
        if (src[j] === '\n') line++;
        s += src[j];
      }
      lit(s, 'quoted');
      i = Math.min(j + 1, src.length);
      continue;
    }
    if (c === '"') {
      begin();
      i++;
      while (i < src.length && src[i] !== '"') {
        const d = src[i];
        if (d === '\\') {
          const e = src[i + 1];
          if (e === '\n') { line++; i += 2; continue; }
          if (e !== undefined && (fish ? '"$\\' : '"$\\`').includes(e)) { lit(e, 'quoted'); i += 2; continue; }
          lit('\\', 'double');
          i++;
          continue;
        }
        if (d === '$') { i = dollar('double'); continue; }
        if (!fish && d === '`') {
          const j = src.indexOf('`', i + 1);
          const stop = j < 0 ? src.length : j + 1;
          begin().segs.push({ t: 'dyn', raw: src.slice(i, stop), q: 'double' });
          countLines(i, stop);
          i = stop;
          continue;
        }
        if (d === '\n') line++;
        lit(d, 'double');
        i++;
      }
      i++;   // closing quote
      continue;
    }
    if (c === '$') { i = dollar('none'); continue; }
    if (!fish && c === '`') {
      const j = src.indexOf('`', i + 1);
      const stop = j < 0 ? src.length : j + 1;
      begin().segs.push({ t: 'dyn', raw: src.slice(i, stop), q: 'none' });
      countLines(i, stop);
      i = stop;
      continue;
    }
    if (fish && c === '(') {                                      // fish command substitution
      const stop = matchClose(src, i, '(', ')');
      begin().segs.push({ t: 'dyn', raw: src.slice(i, stop), q: 'none' });
      countLines(i, stop);
      i = stop;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '<' || c === '>') {
      end(i);
      const two = src.slice(i, i + 2);
      const op = ['&&', '||', ';;', '|&', '>>', '<<', '&>'].includes(two) ? two : c;
      toks.push({ k: 'op', op, line });
      i += op.length;
      continue;
    }
    lit(c, 'none');
    i++;
  }
  end(src.length);
  return toks;
}

// ---- values ----

const plain = (w: Word): string | undefined =>
  w.segs.every((s) => s.t === 'lit') ? w.segs.map((s) => (s as { s: string }).s).join('') : undefined;

/** Literal text of a word (quote removal, no expansion). */
function literalOf(segs: Seg[]): string {
  return segs.map((s) => (s.t === 'lit' ? s.s : s.raw)).join('');
}

const VARIABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Alias names may hold '-', '.', ':' … (`alias claude-work=…`); anything but whitespace, quotes and '='. */
const ALIAS_NAME_RE = /^[^\s='"]+$/;

/** Splits `NAME=value` (NAME unquoted; a variable name unless `nameRe` says otherwise). */
function splitAssignment(w: Word, nameRe: RegExp = VARIABLE_NAME_RE): { name: string; value: Seg[]; rawValue: string } | undefined {
  const first = w.segs[0];
  if (!first || first.t !== 'lit' || first.q !== 'none') return undefined;
  const eq = first.s.indexOf('=');
  if (eq <= 0) return undefined;
  const name = first.s.slice(0, eq);
  if (!nameRe.test(name)) return undefined;
  const rest = first.s.slice(eq + 1);
  const value: Seg[] = rest ? [{ t: 'lit', s: rest, q: 'none' }, ...w.segs.slice(1)] : w.segs.slice(1);
  const rawEq = w.raw.indexOf('=');
  return { name, value, rawValue: w.raw.slice(rawEq + 1) };
}

/** Run-time value of an argument / assignment value. null = unresolvable. */
function expandValue(segs: Seg[], home: string, dialect: RcDialect, tilde: boolean): string | null {
  let out = '';
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    if (s.t === 'dyn') return null;
    if (s.t === 'var') {
      if (s.name !== 'HOME' || s.q === 'quoted') return null;
      out += home;
      continue;
    }
    let text = s.s;
    if (k === 0 && tilde && s.q === 'none' && text.startsWith('~')) {
      const next = segs[1];
      const nextStartsSlash = next !== undefined && next.t === 'lit' && next.s.startsWith('/');
      if (text.startsWith('~/')) text = home + text.slice(1);
      else if (text === '~' && (next === undefined || (dialect === 'zsh' && nextStartsSlash))) text = home;
      else return null;                                              // ~user, ~+, …: not resolvable here
    }
    out += text;
  }
  return out;
}

/** Definition-time text of an alias body: quote removal + $HOME; anything unresolvable is kept verbatim for the re-parse. */
function definitionText(segs: Seg[], home: string): string {
  return segs.map((s) => {
    if (s.t === 'lit') return s.s;
    if (s.t === 'var' && s.name === 'HOME' && s.q !== 'quoted') return home;
    return s.raw;
  }).join('');
}

// ---- commands ----

interface Ctx { file: string; home: string; dialect: RcDialect; lineOffset: number; aliasName?: string; depth: number; hits: RcHit[] }

type AssignKind = 'assign' | 'declare' | 'env' | 'set';

function pushHit(ctx: Ctx, w: Word, fnName: string | undefined, kind: AssignKind, value: Seg[], rawValue: string): void {
  const tilde = kind === 'assign' || kind === 'declare' || kind === 'set' || (kind === 'env' && ctx.dialect === 'bash');
  const configDir = expandValue(value, ctx.home, ctx.dialect, tilde);
  if (configDir === null || configDir === '') return;
  const hit: RcHit = { file: ctx.file, line: w.line + ctx.lineOffset, rawValue, configDir, literal: literalOf(value) };
  const aliasName = ctx.aliasName ?? fnName;
  if (aliasName !== undefined) hit.aliasName = aliasName;
  ctx.hits.push(hit);
}

function checkAssignment(ctx: Ctx, w: Word, fnName: string | undefined, kind: AssignKind): boolean {
  const a = splitAssignment(w);
  if (!a) return false;
  if (a.name === VAR_NAME) pushHit(ctx, w, fnName, kind, a.value, a.rawValue);
  return true;
}

function reparse(ctx: Ctx, body: string, aliasName: string, at: Word): void {
  if (ctx.depth >= 3) return;
  scan(body, { ...ctx, aliasName, lineOffset: ctx.lineOffset + at.line - 1, depth: ctx.depth + 1 });
}

const SH_PREFIX_WORDS = new Set(['then', 'else', 'do', '!', 'if', 'elif', 'while', 'until', 'time', 'builtin', 'command', 'exec', 'nohup', 'noglob', 'nocorrect']);
const FISH_PREFIX_WORDS = new Set(['and', 'or', 'not', 'builtin', 'command', 'exec', 'if', 'while', 'else']);
const DECLARE_WORDS = new Set(['export', 'typeset', 'declare', 'local', 'readonly', 'integer']);

function analyze(ctx: Ctx, words: Word[], fnName: string | undefined): void {
  const fish = ctx.dialect === 'fish';
  const prefix = fish ? FISH_PREFIX_WORDS : SH_PREFIX_WORDS;
  let i = 0;
  for (;;) {
    while (i < words.length && prefix.has(plain(words[i]) ?? '')) i++;
    let assigned = false;
    while (i < words.length && checkAssignment(ctx, words[i], fnName, 'assign')) { i++; assigned = true; }
    if (!assigned || i >= words.length || !prefix.has(plain(words[i]) ?? '')) break;
  }
  if (i >= words.length) return;
  const cmd = plain(words[i]) ?? '';
  const args = words.slice(i + 1);

  if (cmd === 'env' || cmd === '/usr/bin/env') {
    let k = 0;
    while (k < args.length) {
      const a = plain(args[k]) ?? '';
      if (a === '-u' || a === '-P' || a === '-C' || a === '-S' || a === '--unset' || a === '--chdir') { k += 2; continue; }
      if (a.startsWith('-')) { k++; continue; }
      if (!checkAssignment(ctx, args[k], fnName, 'env')) break;
      k++;
    }
    return;
  }

  if (!fish && DECLARE_WORDS.has(cmd)) {
    for (const a of args) {
      const p = plain(a);
      if (p !== undefined && (p.startsWith('-') || p.startsWith('+'))) continue;
      checkAssignment(ctx, a, fnName, 'declare');
    }
    return;
  }

  if (!fish && cmd === 'alias') {
    let k = 0;
    for (; k < args.length; k++) {
      const p = plain(args[k]);
      if (p === '--') { k++; break; }
      if (p === undefined || !p.startsWith('-')) break;
      if (p.includes('s')) return;                                  // zsh suffix aliases
    }
    for (; k < args.length; k++) {
      const a = splitAssignment(args[k], ALIAS_NAME_RE);
      if (a) reparse(ctx, definitionText(a.value, ctx.home), a.name, args[k]);
    }
    return;
  }

  if (fish && (cmd === 'alias' || cmd === 'abbr')) {
    const rest: Word[] = [];
    for (let k = 0; k < args.length; k++) {
      const p = plain(args[k]);
      if (p !== undefined && /^(-d|--description|-p|--position|-f|--function|-r|--regex|--set-cursor|-c|--command)$/.test(p)) { k++; continue; }
      if (p !== undefined && p.startsWith('-')) continue;
      rest.push(args[k]);
    }
    if (rest.length === 0) return;
    const first = plain(rest[0]) ?? literalOf(rest[0].segs);
    const eq = first.indexOf('=');
    if (cmd === 'alias' && eq > 0 && rest.length === 1) {
      const a = splitAssignment(rest[0], ALIAS_NAME_RE);
      if (a) reparse(ctx, definitionText(a.value, ctx.home), a.name, rest[0]);
      return;
    }
    if (rest.length < 2) return;
    const body = rest.slice(1).map((w) => definitionText(w.segs, ctx.home)).join(' ');
    reparse(ctx, body, first, rest[1]);
    return;
  }

  if (fish && cmd === 'set') {
    let exported = false;
    let k = 0;
    for (; k < args.length; k++) {
      const p = plain(args[k]);
      if (p === undefined || !p.startsWith('-')) break;
      if (/^--(erase|query|show|names)$/.test(p) || /^-[a-zA-Z]*[eqnS]/.test(p) && !p.startsWith('--')) return;
      if (p === '--export' || (!p.startsWith('--') && p.includes('x'))) exported = true;
    }
    if (!exported || k + 1 >= args.length || plain(args[k]) !== VAR_NAME) return;
    const valueWord = args[k + 1];
    pushHit(ctx, valueWord, fnName, 'set', valueWord.segs, valueWord.raw);
  }
}

function scan(src: string, ctx: Ctx): void {
  const toks = tokenize(src, ctx.dialect);
  const fish = ctx.dialect === 'fish';
  let words: Word[] = [];
  let depth = 0;
  const frames: { name: string; depth: number }[] = [];
  let pendingFn: string | null = null;
  let expectFnName = false;
  const fnName = () => frames[frames.length - 1]?.name;

  const open = () => {
    depth++;
    if (pendingFn !== null) { frames.push({ name: pendingFn, depth }); pendingFn = null; }
  };
  const close = () => {
    if (depth === 0) return;
    if (frames.length && frames[frames.length - 1].depth === depth) frames.pop();
    depth--;
  };
  const flush = () => {
    if (words.length === 0) return;
    let closing = false;
    if (!fish && depth > 0 && words.length > 1 && plain(words[words.length - 1]) === '}') { words.pop(); closing = true; }
    if (fish) {
      const first = plain(words[0]);
      if (first === 'function' && words.length >= 2) {
        depth++;
        frames.push({ name: plain(words[1]) ?? literalOf(words[1].segs), depth });
        words = [];
        return;
      }
      if (first === 'end') { close(); words = []; return; }
      if (first === 'begin' || first === 'for' || first === 'switch' || ((first === 'if' || first === 'while') && words.length > 0)) {
        depth++;
        if (first === 'begin' && words.length > 1) analyze(ctx, words.slice(1), fnName());
        else if (first === 'if' || first === 'while') analyze(ctx, words.slice(1), fnName());
        words = [];
        return;
      }
    }
    if (pendingFn !== null) {                                        // one-command body: `name() cmd`
      const name = pendingFn;
      pendingFn = null;
      analyze(ctx, words, name);
    } else {
      analyze(ctx, words, fnName());
    }
    words = [];
    if (closing) close();
  };

  for (let t = 0; t < toks.length; t++) {
    const tok = toks[t];
    if (tok.k === 'nl') {
      if (expectFnName) expectFnName = false;
      flush();
      continue;
    }
    if (tok.k === 'op') {
      if (!fish && tok.op === '(') {
        const next = toks[t + 1];
        if (words.length === 1 && next?.k === 'op' && next.op === ')') {   // name() header
          pendingFn = plain(words[0]) ?? literalOf(words[0].segs);
          words = [];
          t++;
          continue;
        }
        if (expectFnName && pendingFn !== null && next?.k === 'op' && next.op === ')') { t++; expectFnName = false; continue; }
        flush();
        open();
        continue;
      }
      if (!fish && tok.op === ')') { flush(); close(); continue; }
      if (['<', '>', '>>', '<<', '&>'].includes(tok.op)) { t++; continue; }   // skip the redirection target word
      flush();
      continue;
    }
    const w = tok.w;
    const p = plain(w);
    if (!fish && words.length === 0) {
      if (expectFnName) { pendingFn = p ?? literalOf(w.segs); expectFnName = false; continue; }
      if (p === 'function') { expectFnName = true; continue; }
      if (p === '{') { open(); continue; }
      if (p === '}') { close(); continue; }
    }
    words.push(w);
  }
  flush();
}

export function parseRcContent(content: string, file: string, home: string): RcHit[] {
  if (typeof content !== 'string' || !content.includes(VAR_NAME)) return [];
  const ctx: Ctx = { file, home: home.length > 1 ? home.replace(/\/+$/, '') : home, dialect: rcDialect(file), lineOffset: 0, depth: 0, hits: [] };
  scan(content, ctx);
  return ctx.hits;
}

/**
 * The directory a hit was meant to select: `configDir` when absolute, else its literal with a leading `~`, `$HOME` or `${HOME}`
 * expanded (for hits where the shell passes a literal `~`). undefined when no absolute path can be derived.
 */
export function intendedDir(hit: RcHit, home: string): string | undefined {
  if (hit.configDir.startsWith('/')) return hit.configDir;
  const h = home.replace(/\/+$/, '');
  const m = /^(?:~|\$HOME|\$\{HOME\})(\/.*)?$/.exec(hit.literal);
  return m ? h + (m[1] ?? '') : undefined;
}
