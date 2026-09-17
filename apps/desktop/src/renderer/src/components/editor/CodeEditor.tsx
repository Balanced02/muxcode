// The Files tab's code editor (ARCHITECTURE §6 Files tab · DESIGN §6.1 Files): one Monaco editor showing the active tab's model. Each open
// file keeps its own model (its text, undo history and dirty state) as an editor buffer (lib/editorBuffers), so switching tabs, tabs of the
// session or sessions never loses edits; closing the tab disposes it. ⌘S saves; the cursor, indentation and line endings go to the status bar.

import { useEffect, useRef } from 'react';
import { bufferFor, setBuffer, type EditorBuffer } from '../../lib/editorBuffers';
import { applyMonacoTheme, languageForFile, languageLabel, monaco } from '../../lib/monaco';
import { useAppStore } from '../../state/appStore';
import { useEditorStore, type EditorTab } from '../../state/editorStore';

export interface CursorInfo {
  path: string;
  line: number;
  column: number;
  /** Characters selected (0 without a selection). */
  selected: number;
  tabSize: number;
  insertSpaces: boolean;
  eol: 'LF' | 'CRLF';
  language: string;
}

export interface CodeEditorProps {
  cwd: string;
  /** The active tab: ready, with an editable file. */
  tab: EditorTab;
  onSave(): void;
  onCursor(info: CursorInfo): void;
}

const MODEL_KEY = (cwd: string, path: string) => JSON.stringify([cwd, path]);
/** The models of open files, by folder and path (their buffers dispose them). */
const models = new Map<string, monaco.editor.ITextModel>();

/** The tab's model, created (with its buffer) the first time the tab is shown. */
function modelFor(cwd: string, tab: EditorTab): monaco.editor.ITextModel | undefined {
  const file = tab.file;
  if (!file || file.binary || file.tooLarge) return undefined;
  const key = MODEL_KEY(cwd, tab.path);
  const existing = models.get(key);
  if (existing && !existing.isDisposed() && bufferFor(cwd, tab.path)) return existing;

  const uri = monaco.Uri.file(`${cwd.replace(/\/+$/, '')}/${tab.path}`);
  monaco.editor.getModel(uri)?.dispose();
  const model = monaco.editor.createModel(file.content, languageForFile(tab.path), uri);
  model.setEOL(file.eol === 'crlf' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
  let path = tab.path;
  let saved = model.getAlternativeVersionId();
  const changes = model.onDidChangeContent(() => {
    useEditorStore.getState().setDirty(cwd, path, model.getAlternativeVersionId() !== saved);
  });
  const buffer: EditorBuffer = {
    getText: () => model.getValue(),
    setText(text, eol) {
      if (eol) model.setEOL(eol === 'crlf' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      if (model.getValue() !== text) {
        // One undoable edit, so a reload after a change on disk can be undone.
        model.pushStackElement();
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
        model.pushStackElement();
      }
      saved = model.getAlternativeVersionId();
      useEditorStore.getState().setDirty(cwd, path, false);
    },
    markSaved() {
      saved = model.getAlternativeVersionId();
    },
    rename(next) {
      path = next;
      monaco.editor.setModelLanguage(model, languageForFile(next));
      models.delete(key);
      models.set(MODEL_KEY(cwd, next), model);
    },
    dispose() {
      changes.dispose();
      models.delete(MODEL_KEY(cwd, path));
      model.dispose();
    },
  };
  models.set(key, model);
  setBuffer(cwd, tab.path, buffer);
  return model;
}

export default function CodeEditor({ cwd, tab, onSave, onCursor }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const shown = useRef<string | undefined>(undefined);
  const viewStates = useRef(new Map<string, monaco.editor.ICodeEditorViewState | null>());
  const save = useRef(onSave);
  save.current = onSave;
  const cursor = useRef(onCursor);
  cursor.current = onCursor;
  const theme = useAppStore((s) => s.theme);
  const reportCursor = useRef<() => void>(() => undefined);

  // One editor for the lifetime of the Files tab.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const editor = monaco.editor.create(el, {
      model: null,
      automaticLayout: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 19,
      padding: { top: 8, bottom: 8 },
      minimap: { enabled: true, renderCharacters: false, maxColumn: 80 },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      fixedOverflowWidgets: true,
      renderLineHighlight: 'all',
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      stickyScroll: { enabled: true },
      detectIndentation: true,
      tabSize: 2,
      wordWrap: 'off',
      'semanticHighlighting.enabled': false,
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save.current());
    const report = () => {
      const model = editor.getModel();
      const position = editor.getPosition();
      if (!model || !position || !shown.current) return;
      const selection = editor.getSelection();
      const options = model.getOptions();
      cursor.current({
        path: shown.current,
        line: position.lineNumber,
        column: position.column,
        selected: selection ? model.getValueLengthInRange(selection) : 0,
        tabSize: options.tabSize,
        insertSpaces: options.insertSpaces,
        eol: model.getEOL() === '\r\n' ? 'CRLF' : 'LF',
        language: languageLabel(model.getLanguageId()),
      });
    };
    reportCursor.current = report;
    const subscriptions = [
      editor.onDidChangeCursorSelection(report), editor.onDidChangeModel(report), editor.onDidChangeModelOptions(report),
      editor.onDidChangeModelLanguage(report),
    ];
    editorRef.current = editor;
    // Geist Mono loads after the first layout: measure again so the cursor lines up.
    void document.fonts?.ready.then(() => monaco.editor.remeasureFonts());
    return () => {
      if (shown.current) viewStates.current.set(shown.current, editor.saveViewState());
      for (const s of subscriptions) s.dispose();
      editor.setModel(null);
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    applyMonacoTheme(theme === 'light' ? 'light' : 'dark');
  }, [theme]);

  // Show the active tab's model, with the scroll position and selection it had.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = modelFor(cwd, tab);
    if (!model) return;
    if (editor.getModel() !== model) {
      if (shown.current && editor.getModel()) viewStates.current.set(shown.current, editor.saveViewState());
      shown.current = tab.path;   // before setModel: its change event reports the cursor for this file
      editor.setModel(model);
      const state = viewStates.current.get(tab.path);
      if (state) editor.restoreViewState(state);
    }
    if (shown.current !== tab.path) {
      shown.current = tab.path;   // the same model under a new name (a rename)
      reportCursor.current();
    }
    editor.updateOptions({ readOnly: !!tab.file?.readOnly });
  }, [cwd, tab]);

  return <div ref={host} className="min-h-0 flex-1" data-testid="code-editor" data-path={tab.path} />;
}
