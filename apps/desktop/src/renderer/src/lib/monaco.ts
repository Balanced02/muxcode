// Monaco for the Files tab editor (ARCHITECTURE §6 Files tab): loaded on first use (components/editor/CodeEditor is a lazy chunk), its web
// workers bundled by Vite, MuxCode's dark and light themes read from the app's colour tokens, and the TypeScript / JavaScript services limited
// to what one file can know — syntax errors and completions, without "cannot find module" noise for a project whose types it can't see.

import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

export { monaco };

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

const ts = monaco.typescript;
for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true, noSyntaxValidation: false });
  defaults.setCompilerOptions({
    ...defaults.getCompilerOptions(),
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    allowNonTsExtensions: true,
    esModuleInterop: true,
  });
}
monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, trailingCommas: 'ignore', enableSchemaRequest: false });

export const MONACO_THEMES = { dark: 'muxcode-dark', light: 'muxcode-light' } as const;

/** A CSS colour (a token like var(--mux-text), color-mix() included) as #rrggbb[aa], resolved by drawing it. */
function resolveColor(css: string, fallback: string): string {
  try {
    const probe = document.createElement('span');
    probe.style.color = css;
    document.body.appendChild(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || !computed) return fallback;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = computed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    return `#${hex(r!)}${hex(g!)}${hex(b!)}${a === 255 ? '' : hex(a!)}`;
  } catch {
    return fallback;
  }
}

/** GitHub Default token colours, like the transcript's shiki themes (lib/highlight SHIKI_THEMES). */
const TOKENS = {
  dark: { comment: '8b949e', keyword: 'ff7b72', string: 'a5d6ff', number: '79c0ff', regexp: '7ee787', type: 'ffa657', tag: '7ee787', attribute: '79c0ff', delimiter: 'c9d1d9' },
  light: { comment: '6e7781', keyword: 'cf222e', string: '0a3069', number: '0550ae', regexp: '116329', type: '953800', tag: '116329', attribute: '0550ae', delimiter: '24292f' },
};

/** (Re)defines the theme for the app's current light / dark tokens and applies it. */
export function applyMonacoTheme(mode: 'dark' | 'light'): string {
  const c = (token: string, fallback: string) => resolveColor(`var(${token})`, fallback);
  const t = TOKENS[mode];
  const name = MONACO_THEMES[mode];
  const background = c('--mux-terminal', mode === 'dark' ? '#101216' : '#fbfbfa');
  const text = c('--mux-text', mode === 'dark' ? '#e3e3e2' : '#1f1f1e');
  const primary = c('--mux-primary', '#d97757');
  monaco.editor.defineTheme(name, {
    base: mode === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: t.comment, fontStyle: 'italic' },
      { token: 'keyword', foreground: t.keyword },
      { token: 'string', foreground: t.string },
      { token: 'string.escape', foreground: t.number },
      { token: 'number', foreground: t.number },
      { token: 'regexp', foreground: t.regexp },
      { token: 'type', foreground: t.type },
      { token: 'type.identifier', foreground: t.type },
      { token: 'tag', foreground: t.tag },
      { token: 'attribute.name', foreground: t.attribute },
      { token: 'attribute.value', foreground: t.string },
      { token: 'delimiter', foreground: t.delimiter },
      { token: 'key', foreground: t.attribute },
      { token: 'string.key.json', foreground: t.attribute },
      { token: 'string.value.json', foreground: t.string },
    ],
    colors: {
      'editor.background': background,
      'editor.foreground': text,
      'editorLineNumber.foreground': c('--mux-diff-gutter', mode === 'dark' ? '#7b7e84' : '#a9aaa6'),
      'editorLineNumber.activeForeground': c('--mux-text-2', mode === 'dark' ? '#afb1b6' : '#4b4b48'),
      'editorCursor.foreground': primary,
      'editor.lineHighlightBackground': c('--mux-surface-2', mode === 'dark' ? '#26282d' : '#f2f2f0'),
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': resolveColor(`color-mix(in srgb, var(--mux-primary) 28%, transparent)`, '#d9775747'),
      'editor.inactiveSelectionBackground': resolveColor(`color-mix(in srgb, var(--mux-primary) 16%, transparent)`, '#d9775729'),
      'editorWidget.background': c('--mux-elevated', mode === 'dark' ? '#24262b' : '#ffffff'),
      'editorWidget.border': c('--mux-border-strong', mode === 'dark' ? '#64676d' : '#dcdcd8'),
      'editorSuggestWidget.background': c('--mux-elevated', mode === 'dark' ? '#24262b' : '#ffffff'),
      'editorSuggestWidget.selectedBackground': c('--mux-surface-hover', mode === 'dark' ? '#2e3036' : '#ececea'),
      'input.background': c('--mux-surface-2', mode === 'dark' ? '#26282d' : '#f2f2f0'),
      'focusBorder': primary,
      'scrollbarSlider.background': resolveColor('color-mix(in srgb, var(--mux-text-3) 22%, transparent)', '#80808038'),
      'scrollbarSlider.hoverBackground': resolveColor('color-mix(in srgb, var(--mux-text-3) 34%, transparent)', '#80808057'),
      'minimap.background': background,
    },
  });
  monaco.editor.setTheme(name);
  return name;
}

/** The language Monaco uses for a file name (by extension or whole name), else plain text. */
export function languageForFile(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.')) : '';
  const language = monaco.languages.getLanguages().find((l) =>
    l.filenames?.some((f) => f.toLowerCase() === base) || (ext && l.extensions?.some((e) => e.toLowerCase() === ext)));
  return language?.id ?? 'plaintext';
}

/** "TypeScript" for 'typescript'. */
export function languageLabel(id: string): string {
  return monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id;
}
