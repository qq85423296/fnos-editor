export interface DocumentFormat {
  encoding: string;
  bom: boolean;
  eol: 'LF' | 'CRLF' | 'CR' | 'MIXED';
  finalNewline: boolean;
}

export interface FileMeta {
  name: string;
  displayPath: string;
  size: number;
  modifiedAt: string;
  revision: string;
  readable: boolean;
  writable: boolean;
  deletable: boolean;
  mode: 'edit' | 'safe-mode' | 'viewer' | 'binary';
  maxLineLength: number;
}

export interface FileSession {
  fileSessionId: string;
  rootId: string;
  path: string;
  absPath: string;
  meta: FileMeta;
  format: DocumentFormat;
  content: string;
  draft: Draft | null;
  createdAt: string;
}

export interface Root {
  rootId: string;
  kind: 'directory' | 'single-file';
  displayName: string;
  /** Human-readable label only; never use for filesystem operations. */
  displayPath: string;
  /** Operational path used for authorization and path matching. */
  absPath: string;
  readable: boolean;
  writable: boolean;
  snapshotReady?: boolean;
}

export interface Entry {
  name: string;
  kind: 'file' | 'directory';
  path: string;
  fullPath?: string;
  size: number | null;
  modifiedAt: string | null;
  readable: boolean;
  writable: boolean;
}

export interface Draft {
  draftId: string;
  fileSessionId: string;
  baseRevision: string;
  clientRevision: number;
  serverRevision: number;
  format: DocumentFormat;
  content: string;
  savedAt: string;
}

export interface RecoveryItem {
  draft: Draft;
  rootId: string;
  path: string;
}

export interface SaveRecovery {
  operationId: string;
  status: string;
  targetPath: string;
  originalHash: string;
  newHash: string;
  backupPath: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpdatePackage {
  url: string;
  size: number;
  sha256: string;
  manifestVersion?: string;
}

export interface UpdateMetadata {
  version: string;
  releasedAt: string;
  notes: string[];
  changelogUrl: string;
  releaseUrl: string;
  packages: Record<string, UpdatePackage>;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latest: UpdateMetadata;
  available: boolean;
  installSupported: boolean;
  installReason: string;
  source: string;
  checkedAt: string;
}

export interface SaveRequest {
  requestId: string;
  idempotencyKey: string;
  baseRevision: string;
  formatIntent: 'preserve' | 'convert';
  format: DocumentFormat | null;
  content: string;
  draftRevision: number;
}

export interface CreateFileRequest {
  requestId: string;
  idempotencyKey: string;
  rootId: string;
  directoryPath: string;
  name: string;
  overwrite: boolean;
  baseRevision: string | null;
  format: DocumentFormat;
  content: string;
}

export interface ResolveRootRequest {
  requestId: string;
  path: string;
  source: 'file-association' | 'picker' | 'authorization-callback';
}

export interface APIError {
  code: string;
  message: string;
  requestId: string;
  details?: Record<string, string>;
}

export interface APIResponse<T> {
  data: T;
}

export interface ErrorResponse {
  error: APIError;
}

export interface PlatformCapabilities {
  version: string;
  appName?: string;
  rootMode?: boolean;
  storeMode?: boolean;
  runtime?: { onDemand: boolean };
  encodings: string[];
  thresholds: { editMax: number; safeModeMax: number };
  features: { markdown: boolean; history: boolean; collaboration: boolean };
}
