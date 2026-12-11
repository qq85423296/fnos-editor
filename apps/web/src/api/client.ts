import type {
  CreateFileRequest,
  Draft,
  Entry,
  FileSession,
  PlatformCapabilities,
  ResolveRootRequest,
  RecoveryItem,
  SaveRecovery,
  UpdateCheckResult,
  Root,
  SaveRequest,
} from '../types';

const APP_NAME = import.meta.env.VITE_FNOS_EDITOR_APPNAME || 'fnos-editor';
const GATEWAY_APP_NAME = import.meta.env.VITE_FNOS_EDITOR_GATEWAY_APPNAME || APP_NAME.replaceAll('.', '-');
const CGI_BUILD = import.meta.env.VITE_FNOS_EDITOR_CGI === '1';
const BASE = CGI_BUILD
  ? `/cgi/ThirdParty/${APP_NAME}/api.cgi/api/v1`
  : `/app/${GATEWAY_APP_NAME}/api/v1`;

function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function reportConnection(online: boolean) {
  window.dispatchEvent(new CustomEvent('fnos-editor-connection', { detail: online ? 'online' : 'offline' }));
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Request-Id': generateRequestId(),
  };
  try {
    headers['X-Fnos-Editor-Root-Mode'] = localStorage.getItem('fnos-editor-root-mode') === '0' ? '0' : '1';
  } catch {
    headers['X-Fnos-Editor-Root-Mode'] = '1';
  }
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  init.signal = controller.signal;
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  let resp: Response;
  try {
    resp = await fetch(`${BASE}${path}`, init);
  } catch (error) {
    window.clearTimeout(timeout);
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new APIClientError('TIMEOUT', '请求超时，请检查 NAS 连接后重试', generateRequestId());
    }
    reportConnection(false);
    throw error;
  }
  window.clearTimeout(timeout);
  reportConnection(true);
  const text = await resp.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (data === 'invalid token' || resp.status === 401) {
    throw new APIClientError('AUTH_REQUIRED', '飞牛登录已失效，请重新登录', generateRequestId());
  }
  if (!resp.ok) {
    // Gateways and proxies may answer with plain-text or HTML error pages;
    // never assume the JSON error envelope is present.
    const envelope = data as { error?: { code?: string; message?: string; requestId?: string; details?: Record<string, string> } } | string | null;
    const apiError = envelope && typeof envelope === 'object' ? envelope.error : undefined;
    if (apiError?.code) {
      throw new APIClientError(apiError.code, apiError.message || '请求失败', apiError.requestId || generateRequestId(), apiError.details);
    }
    throw new APIClientError(`HTTP_${resp.status}`, `请求失败（HTTP ${resp.status}）`, generateRequestId());
  }
  return (data as { data: T }).data;
}

export class APIClientError extends Error {
  constructor(
    public code: string,
    message: string,
    public requestId: string,
    public details?: Record<string, string>,
  ) {
    super(message);
    this.name = 'APIClientError';
  }

  toString() {
    return this.message;
  }
}

// --- Platform ---

export async function getCapabilities(): Promise<PlatformCapabilities> {
  return request<PlatformCapabilities>('GET', '/platform/capabilities');
}

export async function getSessionStatus(): Promise<{ authenticated: boolean; uid: number; admin: boolean; checkedAt: string }> {
  return request('GET', '/session/status');
}

export async function applySelfUpdate(): Promise<{ started: boolean; version: string }> {
  return request('POST', '/updates/apply', { requestId: generateRequestId() });
}

export async function triggerSelfUpdateRestart(): Promise<{ triggered: boolean }> {
  return request('POST', '/updates/apply/restart', { requestId: generateRequestId() });
}

export async function prepareRootVariant(): Promise<{ path: string; version: string; size: number }> {
  return request('POST', '/updates/prepare-root', { requestId: generateRequestId() });
}

export async function getSelfUpdateStatus(): Promise<{ phase: string; version?: string; error?: string; downloaded?: number; total?: number }> {
  return request('GET', '/updates/apply/status');
}

// --- Roots ---

export async function listRoots(): Promise<{ items: Root[] }> {
  return request<{ items: Root[] }>('GET', '/roots');
}

export async function resolveRoot(body: ResolveRootRequest): Promise<Root> {
  return request<Root>('POST', '/roots:resolve', body);
}

export async function deleteRoot(rootId: string): Promise<{ success: boolean }> {
  return request<{ success: boolean }>('DELETE', `/roots/${rootId}`);
}

// --- Entries ---

export async function listEntries(
  rootId: string,
  path: string,
  cursor?: string,
  limit = 200,
): Promise<{ items: Entry[]; nextCursor: string | null }> {
  const params = new URLSearchParams({ rootId, path, limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  return request<{ items: Entry[]; nextCursor: string | null }>('GET', `/entries?${params}`);
}

// --- File Sessions ---

export async function createFileSession(rootId: string, path: string): Promise<FileSession> {
  return request<FileSession>('POST', '/file-sessions', { rootId, path });
}

export async function getFileSession(sessionId: string): Promise<FileSession> {
  return request<FileSession>('GET', `/file-sessions/${sessionId}`);
}

export async function getFileContent(
  sessionId: string,
  offset = 0,
  length = 1048576,
): Promise<{ data: string; offset: number; length: number; total: number; revision: string; eof: boolean }> {
  const params = new URLSearchParams({ offset: String(offset), length: String(length) });
  return request('GET', `/file-sessions/${sessionId}/content?${params}`);
}

export async function saveFileContent(sessionId: string, body: SaveRequest): Promise<{
  meta: FileSession['meta'];
  format: FileSession['format'];
  savedAt: string;
  draftDeleted: boolean;
  operationId: string;
}> {
  return request('PUT', `/file-sessions/${sessionId}/content`, body);
}

// --- Recovery center ---

export async function listDrafts(): Promise<{ items: RecoveryItem[] }> {
  return request('GET', '/drafts');
}

export async function deleteDraftByPath(rootId: string, path: string): Promise<{ success: boolean }> {
  const params = new URLSearchParams({ rootId, path });
  return request('DELETE', `/drafts?${params}`);
}

export async function checkUpdates(): Promise<UpdateCheckResult> {
  return request('GET', '/updates/check');
}

export async function listRecoveries(): Promise<{ items: SaveRecovery[] }> {
  return request('GET', '/recoveries');
}

export async function restoreRecovery(operationId: string): Promise<SaveRecovery> {
  return request('POST', `/recoveries/${encodeURIComponent(operationId)}/restore`, { requestId: generateRequestId() });
}

// --- Files ---

export async function createFile(body: CreateFileRequest): Promise<FileSession> {
  return request<FileSession>('POST', '/files', body);
}

export async function createDirectory(rootId: string, directoryPath: string, name: string): Promise<{ path: string }> {
  return request('POST', '/directories', {
    requestId: generateRequestId(), rootId, directoryPath, name,
  });
}

// --- Drafts ---

export async function saveDraft(
  sessionId: string,
  body: { baseRevision: string; clientRevision: number; format: FileSession['format']; content: string },
): Promise<Draft> {
  return request<Draft>('PUT', `/file-sessions/${sessionId}/draft`, body);
}

export async function getDraft(sessionId: string): Promise<Draft> {
  return request<Draft>('GET', `/file-sessions/${sessionId}/draft`);
}

export async function deleteDraft(sessionId: string): Promise<{ success: boolean }> {
  return request<{ success: boolean }>('DELETE', `/file-sessions/${sessionId}/draft`);
}
