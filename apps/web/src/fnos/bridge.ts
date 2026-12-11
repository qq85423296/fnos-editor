import TrimApp from '@trimjs/web-app';

export const trimApp = new TrimApp();

const APP_NAME = import.meta.env.VITE_FNOS_EDITOR_APPNAME || 'fnos-editor';
const GATEWAY_APP_NAME = import.meta.env.VITE_FNOS_EDITOR_GATEWAY_APPNAME || APP_NAME.replaceAll('.', '-');
const CGI_BUILD = import.meta.env.VITE_FNOS_EDITOR_CGI === '1';
const AUTH_CALLBACK_URL = CGI_BUILD
  ? `/cgi/ThirdParty/${APP_NAME}/index.cgi/callback.html`
  : `/app/${GATEWAY_APP_NAME}/callback.html`;
const AUTH_STATE_KEY = 'fnos-editor-auth-state';
const AUTH_MESSAGE_TYPE = 'fnos-editor:auth-result';

interface PendingAuthorization {
  resolve: (paths: string[]) => void;
  reject: (error: Error) => void;
}
let pendingAuthorization: PendingAuthorization | null = null;

function randomState(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `auth-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function rememberState(state: string): void {
  try { sessionStorage.setItem(AUTH_STATE_KEY, state); } catch { /* storage unavailable */ }
}

function recallState(): string {
  try { return sessionStorage.getItem(AUTH_STATE_KEY) || ''; } catch { return ''; }
}

function clearState(): void {
  try { sessionStorage.removeItem(AUTH_STATE_KEY); } catch { /* storage unavailable */ }
}

function parseCallbackPaths(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string')) return parsed;
  } catch { /* malformed path payload */ }
  return [];
}

// Completes a pending authorization from either a popup postMessage or this
// page being loaded as the redirect target. The business state must match the
// one stored before navigation, otherwise the callback is ignored.
function completeAuthorization(query: URLSearchParams): boolean {
  const state = query.get('state') || '';
  if (!state || state !== recallState()) return false;
  const paths = parseCallbackPaths(query.get('path'));
  const status = query.get('status');
  const error = query.get('error');
  clearState();
  const pending = pendingAuthorization;
  pendingAuthorization = null;
  window.dispatchEvent(new CustomEvent('fnos-editor-authorization-completed', { detail: { status, paths } }));
  if (status === 'success' && paths.length) {
    pending?.resolve(paths);
    return true;
  }
  pending?.reject(new Error(error || '授权未完成'));
  return true;
}

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  const data = event.data as { type?: string; query?: string } | null;
  if (!data || data.type !== AUTH_MESSAGE_TYPE || typeof data.query !== 'string') return;
  completeAuthorization(new URLSearchParams(data.query));
});

// This page itself may be the redirect target (target=_self or a reopened tab).
(() => {
  const query = new URLSearchParams(window.location.search);
  if (query.has('state') && completeAuthorization(query)) {
    // Remove the consumed callback parameters so a page refresh or a shared
    // link does not replay authorization state.
    history.replaceState(null, '', window.location.pathname);
  }
})();

async function openStandaloneAuth(method: 'pickUserFile' | 'authorizeUserFile', params: Record<string, unknown>): Promise<string[]> {
  const state = randomState();
  rememberState(state);
  return new Promise<string[]>((resolve, reject) => {
    pendingAuthorization = { resolve, reject };
    void trimApp.openAppAuth(method, {
      appName: APP_NAME,
      redirectUri: AUTH_CALLBACK_URL,
      state,
      ...params,
    }, { target: '_blank', features: 'width=750,height=630' }).catch((error: unknown) => {
      pendingAuthorization = null;
      clearState();
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

export async function pickAuthorizedDirectory(): Promise<string> {
  await trimApp.ready();
  if (trimApp.isStandaloneWeb) {
    const paths = await openStandaloneAuth('pickUserFile', {
      directory: true,
      sidebarGroup: ['myFiles', 'otherShare', 'external', 'favorites'],
    });
    if (!paths[0]) throw new Error('未选择授权目录');
    return paths[0];
  }
  const result = await trimApp.pickUserFile({
    directory: true,
    title: '选择授权目录',
    okText: '确认授权',
    sidebarGroup: ['myFiles', 'otherShare', 'external', 'favorites'],
  });
  if (!result || result.code !== 0 || !result.data?.[0]) {
    throw new Error(result?.msg || '未选择授权目录');
  }
  return result.data[0];
}

export async function authorizeFile(path: string): Promise<void> {
  await trimApp.ready();
  if (trimApp.isStandaloneWeb) {
    await openStandaloneAuth('authorizeUserFile', { path });
    return;
  }
  const result = await trimApp.authorizeUserFile(path);
  if (!result) {
    // A host that returns nothing has not confirmed the authorization; surface
    // it so callers fall back to their authorization-required UI.
    throw new Error('宿主未返回授权结果');
  }
  if (result.code !== 0) {
    throw new Error(result.msg || '文件授权失败');
  }
}

export async function openFileManager(path: string): Promise<void> {
  await trimApp.ready();
  await trimApp.openFileManager(path);
}

export async function syncHostState(_dirty: boolean): Promise<void> {
  try {
    await trimApp.ready();
    // Unsaved changes are handled by our in-app close dialog, not a second
    // native exit prompt. The parameter remains for callers and host versions.
    await trimApp.setExitPageTips(undefined);
  } catch {
    // Standalone web and unsupported hosts keep their own local state.
  }
}

export async function closeHostApp(): Promise<void> {
  await trimApp.ready();
  await trimApp.close();
}

export async function refreshHostToken(): Promise<void> {
  await trimApp.ready();
  await trimApp.refreshToken();
}

export async function getHostTheme(): Promise<'light' | 'dark' | undefined> {
  try {
    await trimApp.ready();
    const config = await trimApp.getPlatformConfig();
    return config.theme;
  } catch {
    return undefined;
  }
}
