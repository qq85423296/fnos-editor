import { useEffect, useRef, useCallback, useMemo } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Compartment, type Extension } from '@codemirror/state';
import { indentUnit } from '@codemirror/language';
import { loadLanguageExtension } from './languages';
import { oneDark } from '@codemirror/theme-one-dark';
import { keymap, highlightWhitespace } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, toggleComment, undo as undoCommand, redo as redoCommand, indentMore as indentMoreCommand, indentLess as indentLessCommand } from '@codemirror/commands';
import type { Command } from '@codemirror/view';
import { search, searchKeymap, SearchQuery, setSearchQuery, findNext, findPrevious, replaceNext, replaceAll, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { lintKeymap } from '@codemirror/lint';
import type { DocumentFormat } from '../types';

export interface EditorSelectionInfo {
  from: number;
  to: number;
  start: { x: number; y: number; visible: boolean };
  end: { x: number; y: number; visible: boolean };
}

function getSelectionInfo(view: EditorView): EditorSelectionInfo {
  const selection = view.state.selection.main;
  const start = view.coordsAtPos(selection.from);
  const end = view.coordsAtPos(selection.to);
  return {
    from: selection.from,
    to: selection.to,
    start: { x: start?.left ?? 0, y: start?.bottom ?? 0, visible: Boolean(start) },
    end: { x: end?.left ?? 0, y: end?.bottom ?? 0, visible: Boolean(end) },
  };
}

export interface FindOptions {
  search: string;
  replace?: string;
  caseSensitive?: boolean;
  regexp?: boolean;
  wholeWord?: boolean;
  selectionOnly?: boolean;
  selectionRange?: { from: number; to: number };
}

export interface EditorAdapterOptions {
  fileKey: string;
  fileName: string;
  content: string;
  format: DocumentFormat;
  theme: 'light' | 'dark';
  readOnly: boolean;
  fontSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
  showWhitespace: boolean;
  indentSize: number;
  onChange: (content: string) => void;
  onSave: () => void;
  onFind: () => void;
  onGoto: () => void;
  onCursorChange: (line: number, column: number) => void;
  onSelectionChange: (info: EditorSelectionInfo) => void;
  onError: (message: string) => void;
}

type Compartments = {
  readOnly: Compartment;
  fontSize: Compartment;
  wordWrap: Compartment;
  lineNumbers: Compartment;
  whitespace: Compartment;
  indentSize: Compartment;
  theme: Compartment;
};

const duplicateLine: Command = (view) => {
  if (view.state.readOnly) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const offset = view.state.selection.main.head - line.from;
  view.dispatch({
    changes: { from: line.to, insert: `\n${line.text}` },
    selection: { anchor: line.to + 1 + offset },
    userEvent: 'input.duplicate',
  });
  return true;
};

const deleteLine: Command = (view) => {
  if (view.state.readOnly) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  let from = line.from;
  let to = line.to;
  if (line.number < view.state.doc.lines) to += 1;
  else if (from > 0) from -= 1;
  view.dispatch({ changes: { from, to }, userEvent: 'delete.line' });
  return true;
};

const clearLine: Command = (view) => {
  if (view.state.readOnly) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (!line.text) return false;
  view.dispatch({ changes: { from: line.from, to: line.to, insert: '' }, userEvent: 'delete.line.content' });
  return true;
};

function transformSelection(view: EditorView, transform: (text: string) => string): boolean {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  const line = view.state.doc.lineAt(selection.head);
  const from = selection.empty ? line.from : selection.from;
  const to = selection.empty ? line.to : selection.to;
  const source = view.state.sliceDoc(from, to);
  const replacement = transform(source);
  if (!source || source === replacement) return false;
  view.dispatch({ changes: { from, to, insert: replacement }, userEvent: 'input.transform' });
  return true;
}

const moveLineUp: Command = (view) => {
  if (view.state.readOnly) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (line.number === 1) return false;
  const previous = view.state.doc.line(line.number - 1);
  const offset = view.state.selection.main.head - line.from;
  view.dispatch({
    changes: { from: previous.from, to: line.to, insert: `${line.text}\n${previous.text}` },
    selection: { anchor: previous.from + offset },
    userEvent: 'move.line.up',
  });
  return true;
};

const moveLineDown: Command = (view) => {
  if (view.state.readOnly) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (line.number === view.state.doc.lines) return false;
  const next = view.state.doc.line(line.number + 1);
  const offset = view.state.selection.main.head - line.from;
  view.dispatch({
    changes: { from: line.from, to: next.to, insert: `${next.text}\n${line.text}` },
    selection: { anchor: line.from + next.text.length + 1 + offset },
    userEvent: 'move.line.down',
  });
  return true;
};

const trimTrailingWhitespace: Command = (view) => {
  if (view.state.readOnly) return false;
  const source = view.state.doc.toString();
  const trimmed = source.replace(/[ \t]+(?=\r?\n|$)/gm, '');
  if (source === trimmed) return false;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: trimmed }, userEvent: 'input.trim' });
  return true;
};

function editorTheme(theme: 'light' | 'dark'): Extension[] {
  const appTheme = EditorView.theme({
    '&': { backgroundColor: 'transparent', color: 'var(--text-primary)' },
    '.cm-content': { caretColor: 'var(--text-primary)' },
    '.cm-cursor': { borderLeftColor: 'var(--text-primary)' },
    '.cm-gutters': {
      backgroundColor: 'var(--bg-subtle)',
      color: 'var(--text-muted)',
      borderRight: '1px solid var(--border)',
    },
    '.cm-activeLineGutter': { backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)' },
    '.cm-activeLine': { backgroundColor: 'transparent', boxShadow: 'inset 2px 0 0 var(--accent-action)' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--accent-selection)',
    },
    '.cm-panels': { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' },
    '.cm-searchMatch': { backgroundColor: 'var(--warning-soft)' },
  }, { dark: theme === 'dark' });
  return theme === 'dark' ? [oneDark, appTheme] : [appTheme];
}

function lineNumberVisibility(visible: boolean): Extension {
  return visible ? [] : EditorView.theme({ '.cm-gutters': { display: 'none' } });
}

export function useEditorAdapter(
  containerRef: React.RefObject<HTMLDivElement | null>,
  options: EditorAdapterOptions,
) {
  const viewRef = useRef<EditorView | null>(null);
  const programmaticChangeRef = useRef(false);
  const optionsRef = useRef(options);
  const compartmentsRef = useRef<Compartments | null>(null);
  optionsRef.current = options;

  const createExtensions = useCallback((language: Extension[] = []) => {
    const o = optionsRef.current;
    const compartments: Compartments = {
      readOnly: new Compartment(),
      fontSize: new Compartment(),
      wordWrap: new Compartment(),
      lineNumbers: new Compartment(),
      whitespace: new Compartment(),
      indentSize: new Compartment(),
      theme: new Compartment(),
    };
    compartmentsRef.current = compartments;
    return [
      basicSetup,
      search(),
      EditorView.contentAttributes.of({ 'aria-label': `${o.fileName || '文本'} 编辑器` }),
      ...language,
      history(),
      closeBrackets(),
      highlightSelectionMatches(),
      keymap.of([
        ...defaultKeymap,
        {
          key: 'Mod-f',
          preventDefault: true,
          run: () => {
            optionsRef.current.onFind();
            return true;
          },
        },
        {
          key: 'Mod-g',
          preventDefault: true,
          run: () => {
            optionsRef.current.onGoto();
            return true;
          },
        },
        { key: 'Mod-Shift-d', preventDefault: true, run: duplicateLine },
        { key: 'Mod-Shift-k', preventDefault: true, run: deleteLine },
        { key: 'Alt-ArrowUp', preventDefault: true, run: moveLineUp },
        { key: 'Alt-ArrowDown', preventDefault: true, run: moveLineDown },
        { key: 'Mod-/', preventDefault: true, run: toggleComment },
        ...historyKeymap,
        ...closeBracketsKeymap,
        ...searchKeymap,
        ...lintKeymap,
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            optionsRef.current.onSave();
            return true;
          },
        },
        {
          key: 'Escape',
          run: (view) => {
            const toolbar = view.dom.closest('.editor-workspace')?.querySelector<HTMLButtonElement>('.file-toolbar .icon-button');
            if (toolbar) {
              toolbar.focus();
              return true;
            }
            return false;
          },
        },
      ]),
      compartments.indentSize.of(indentUnit.of(' '.repeat(o.indentSize))),
      compartments.readOnly.of([
        EditorState.readOnly.of(o.readOnly),
        EditorView.editable.of(!o.readOnly),
      ]),
      compartments.fontSize.of(EditorView.theme({
        '.cm-content': { fontSize: `${o.fontSize}px` },
        '.cm-gutters': { fontSize: `${o.fontSize}px` },
      })),
      compartments.wordWrap.of(o.wordWrap ? EditorView.lineWrapping : []),
      compartments.lineNumbers.of(lineNumberVisibility(o.lineNumbers)),
      compartments.whitespace.of(o.showWhitespace ? highlightWhitespace() : []),
      compartments.theme.of(editorTheme(o.theme)),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          if (programmaticChangeRef.current) {
            programmaticChangeRef.current = false;
          } else {
            optionsRef.current.onChange(update.state.doc.toString());
          }
        }
        if (update.selectionSet || update.docChanged) {
          const pos = update.state.selection.main.head;
          const line = update.state.doc.lineAt(pos);
          optionsRef.current.onCursorChange(line.number, pos - line.from + 1);
        }
        if (update.selectionSet || update.docChanged || update.viewportChanged) {
          optionsRef.current.onSelectionChange(getSelectionInfo(update.view));
        }
      }),
    ];
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !options.fileKey) return;
    let disposed = false;

    const mount = async () => {
      let language: Extension[] = [];
      try {
        language = await loadLanguageExtension(options.fileName);
      } catch {
        // Plain text remains usable if an optional language chunk fails.
      }
      if (disposed) return;
      const state = EditorState.create({
        doc: optionsRef.current.content,
        extensions: createExtensions(language),
      });
      const view = new EditorView({ state, parent: container });
      viewRef.current = view;
      optionsRef.current.onSelectionChange(getSelectionInfo(view));
    };
    void mount();

    return () => {
      disposed = true;
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, [containerRef, createExtensions, options.fileKey, options.fileName]);

  useEffect(() => {
    const view = viewRef.current;
    const compartments = compartmentsRef.current;
    if (!view || !compartments) return;
    view.dispatch({
      effects: [
        compartments.readOnly.reconfigure([
          EditorState.readOnly.of(options.readOnly),
          EditorView.editable.of(!options.readOnly),
        ]),
        compartments.fontSize.reconfigure(EditorView.theme({
          '.cm-content': { fontSize: `${options.fontSize}px` },
          '.cm-gutters': { fontSize: `${options.fontSize}px` },
        })),
        compartments.wordWrap.reconfigure(options.wordWrap ? EditorView.lineWrapping : []),
        compartments.lineNumbers.reconfigure(lineNumberVisibility(options.lineNumbers)),
        compartments.whitespace.reconfigure(options.showWhitespace ? highlightWhitespace() : []),
        compartments.indentSize.reconfigure(indentUnit.of(' '.repeat(options.indentSize))),
        compartments.theme.reconfigure(editorTheme(options.theme)),
      ],
    });
  }, [options.readOnly, options.fontSize, options.wordWrap, options.lineNumbers, options.showWhitespace, options.indentSize, options.theme]);

  return useMemo(() => ({
    getView: () => viewRef.current,
    getContent: () => viewRef.current?.state.doc.toString() ?? '',
    setContent: (content: string) => {
      const view = viewRef.current;
      if (!view) return;
      programmaticChangeRef.current = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } });
    },
    focus: () => viewRef.current?.focus(),
    getSelectionInfo: () => {
      const view = viewRef.current;
      return view ? getSelectionInfo(view) : null;
    },
    selectWordAt: (x: number, y: number) => {
      const view = viewRef.current;
      if (!view) return;
      const position = view.posAtCoords({ x, y });
      if (position == null) return;
      const word = view.state.wordAt(position);
      if (!word) return;
      view.dispatch({ selection: { anchor: word.from, head: word.to } });
      view.focus();
    },
    dragSelection: (side: 'start' | 'end', x: number, y: number) => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.selection.main;
      const position = view.posAtCoords({ x, y }, false) ?? current.head;
      const from = side === 'start' ? Math.min(position, current.to) : current.from;
      const to = side === 'end' ? Math.max(position, current.from) : current.to;
      view.dispatch({ selection: { anchor: from, head: to } });
    },
    gotoLine: (lineNumber: number, column = 1) => {
      const view = viewRef.current;
      if (!view || lineNumber < 1 || lineNumber > view.state.doc.lines) return;
      const line = view.state.doc.line(lineNumber);
      const position = line.from + Math.min(Math.max(column - 1, 0), line.length);
      view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
      view.focus();
    },
    duplicateLine: () => {
      const view = viewRef.current;
      if (view) duplicateLine(view);
    },
    deleteLine: () => {
      const view = viewRef.current;
      if (view) deleteLine(view);
    },
    moveLineUp: () => {
      const view = viewRef.current;
      if (view) moveLineUp(view);
    },
    moveLineDown: () => {
      const view = viewRef.current;
      if (view) moveLineDown(view);
    },
    trimTrailingWhitespace: () => {
      const view = viewRef.current;
      if (view) trimTrailingWhitespace(view);
    },
    toggleComment: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) toggleComment(view);
    },
    undo: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) undoCommand(view);
    },
    redo: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) redoCommand(view);
    },
    cutLine: async () => {
      const view = viewRef.current;
      if (!view || view.state.readOnly) return;
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      if (!line.text) return;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(line.text);
        deleteLine(view);
      } catch {
        optionsRef.current.onError('剪贴板不可用，未剪切当前行');
      }
    },
    clearLine: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) clearLine(view);
    },
    uppercaseSelection: () => {
      const view = viewRef.current;
      if (view) transformSelection(view, (text) => text.toLocaleUpperCase());
    },
    lowercaseSelection: () => {
      const view = viewRef.current;
      if (view) transformSelection(view, (text) => text.toLocaleLowerCase());
    },
    indentMore: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) indentMoreCommand(view);
    },
    indentLess: () => {
      const view = viewRef.current;
      if (view && !view.state.readOnly) indentLessCommand(view);
    },
    setSearch: (options: FindOptions): { count: number; valid: boolean } => {
      const view = viewRef.current;
      if (!view) return { count: 0, valid: true };
      const selection = options.selectionRange ?? view.state.selection.main;
      const query = new SearchQuery({
        ...options,
        test: options.selectionOnly
          ? (_match, _state, from, to) => from >= selection.from && to <= selection.to
          : undefined,
      });
      view.dispatch({ effects: setSearchQuery.of(query) });
      if (!query.valid) return { count: 0, valid: false };
      let count = 0;
      const cursor = query.getCursor(view.state);
      let result = cursor.next();
      while (!result.done && count < 10000) {
        count += 1;
        result = cursor.next();
      }
      return { count, valid: true };
    },
    findNext: () => {
      const view = viewRef.current;
      if (view) findNext(view);
    },
    findPrevious: () => {
      const view = viewRef.current;
      if (view) findPrevious(view);
    },
    replaceNext: () => {
      const view = viewRef.current;
      if (view) replaceNext(view);
    },
    replaceAll: () => {
      const view = viewRef.current;
      if (view) replaceAll(view);
    },
    openSearch: () => {
      const view = viewRef.current;
      if (view) {
        openSearchPanel(view);
        view.focus();
      }
    },
  }), []);
}
