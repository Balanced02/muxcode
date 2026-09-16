// Lazy shiki highlighter for CodeBlock (and the Files tab). Returns tokens with dual-theme CSS variables (--shiki-dark /
// --shiki-light) so no HTML string is ever injected; globals.css-independent: the consumer picks the variable per theme.

import type { HighlighterGeneric, ThemedToken } from 'shiki';

export const SHIKI_THEMES = { dark: 'github-dark-default', light: 'github-light-default' } as const;

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', yml: 'yaml', md: 'markdown', py: 'python', rs: 'rust',
  rb: 'ruby', kt: 'kotlin', 'objective-c': 'objc', htm: 'html', jsonc: 'jsonc', text: 'text', txt: 'text', plaintext: 'text',
};

/** Normalise a fence/extension name to a shiki language id ('text' when empty). */
export function normalizeLanguage(lang: string | undefined): string {
  const l = (lang ?? '').trim().toLowerCase();
  if (!l) return 'text';
  return LANG_ALIASES[l] ?? l;
}

/** Language from a file path ("src/App.tsx" -> "tsx"). */
export function languageForPath(path: string): string {
  const base = path.split('/').at(-1) ?? '';
  if (/^dockerfile$/i.test(base)) return 'docker';
  const ext = base.includes('.') ? base.split('.').at(-1)! : '';
  return normalizeLanguage(ext);
}

type AnyHighlighter = HighlighterGeneric<string, string>;
let highlighterPromise: Promise<AnyHighlighter> | null = null;
const loadedLangs = new Set<string>(['text']);

async function getHighlighter(): Promise<AnyHighlighter> {
  highlighterPromise ??= import('shiki').then(({ createHighlighter }) =>
    createHighlighter({ themes: [SHIKI_THEMES.dark, SHIKI_THEMES.light], langs: [] }) as unknown as Promise<AnyHighlighter>);
  return highlighterPromise;
}

export interface HighlightedLine { tokens: { content: string; style: Record<string, string> }[] }

/** Tokenise `code`. Unknown languages fall back to plain text. Rejects only when shiki itself fails to load. */
export async function highlightCode(code: string, lang: string | undefined): Promise<HighlightedLine[]> {
  const h = await getHighlighter();
  let language = normalizeLanguage(lang);
  if (!loadedLangs.has(language)) {
    try {
      const { bundledLanguages } = await import('shiki');
      if (!(language in bundledLanguages)) throw new Error('unknown language');
      await h.loadLanguage(language as never);
      loadedLangs.add(language);
    } catch {
      language = 'text';
    }
  }
  const lines: ThemedToken[][] = h.codeToTokens(code, {
    lang: language,
    themes: { dark: SHIKI_THEMES.dark, light: SHIKI_THEMES.light },
    defaultColor: false,
  }).tokens;
  return lines.map((tokens) => ({
    tokens: tokens.map((t) => ({ content: t.content, style: (t.htmlStyle ?? {}) as Record<string, string> })),
  }));
}
