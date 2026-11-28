export type Language = 'yaml' | 'markdown' | 'nginx' | 'json' | 'log' | 'text';

export interface FileItem {
  id: string;
  name: string;
  path: string;
  language: Language;
  content: string;
  encoding: string;
  eol: 'LF' | 'CRLF';
  revision: number;
  size: string;
  modified: string;
  readOnly?: boolean;
  large?: boolean;
}

export interface EditorTab extends FileItem {
  draftContent: string;
  dirty: boolean;
}

export interface FileTreeNode {
  id: string;
  name: string;
  path: string;
  type: 'folder' | 'file';
  fileId?: string;
  children?: FileTreeNode[];
}

export type ScenarioId =
  | 'normal'
  | 'firstRun'
  | 'empty'
  | 'loading'
  | 'readError'
  | 'readonly'
  | 'offline'
  | 'draft'
  | 'conflict'
  | 'largeFile'
  | 'saveError'
  | 'draftSaveError'
  | 'draftConflict'
  | 'binary'
  | 'markdown'
  | 'search'
  | 'settings'
  | 'shortcuts';

export type OverlayId =
  | 'authorize'
  | 'quickOpen'
  | 'settings'
  | 'shortcuts'
  | 'draft'
  | 'conflict'
  | 'diff'
  | 'newFile'
  | 'closeConfirm'
  | null;

export interface Settings {
  theme: 'light' | 'dark';
  fontSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
  autoDraft: boolean;
  history: boolean;
}

export interface ToastMessage {
  id: number;
  title: string;
  detail?: string;
  tone: 'success' | 'info' | 'warning' | 'error';
}
