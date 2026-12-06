import { create } from 'zustand';
import type { FileSession, Root, Entry, PlatformCapabilities, UpdateCheckResult } from '../types';
import * as api from '../api/client';
import { authorizeFile } from '../fnos/bridge';

interface PersistedTab {
  session: FileSession;
  draftContent: string;
  dirty: boolean;
  clientRevision: number;
  status?: FileStatus;
  pinned?: boolean;
}

interface PersistedWorkspace {
  version: 1;
  theme: 'light' | 'dark';
  fontSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
  showWhitespace?: boolean;
  indentSize: number;
  cursor: { line: number; column: number };
  connection: 'online' | 'offline';
  currentRootId: string | null;
  currentPath: string;
  activeTabKey: string | null;
  tabs: PersistedTab[];
  recentlyClosed?: PersistedTab[];
}

const WORKSPACE_STORAGE_KEY = 'fnos-editor-workspace-v1';

function readPersistedWorkspace(): PersistedWorkspace | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as PersistedWorkspace;
    if (value.version !== 1 || !Array.isArray(value.tabs)) return null;
    return value;
  } catch {
    return null;
  }
}

const persistedWorkspace = readPersistedWorkspace();

function tabKey(rootId: string, path: string): string {
  return `${rootId}:${path}`;
}

function localCopyName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}.local${name.slice(dot)}` : `${name}.local`;
}

function persistWorkspace(state: WorkspaceState): void {
  try {
    const active = state.tabs.find((tab) => tab.session.fileSessionId === state.activeTabId);
    const value: PersistedWorkspace = {
      version: 1,
      theme: state.theme,
      fontSize: state.fontSize,
      wordWrap: state.wordWrap,
      lineNumbers: state.lineNumbers,
      showWhitespace: state.showWhitespace,
      indentSize: state.indentSize,
      cursor: state.cursor,
      connection: state.connection,
      currentRootId: state.currentRootId,
      currentPath: state.currentPath,
      activeTabKey: active ? tabKey(active.session.rootId, active.session.path) : null,
      recentlyClosed: state.recentlyClosed,
      tabs: state.tabs.map((tab) => ({
        session: tab.session,
        draftContent: tab.draftContent,
        dirty: hasUnsavedChanges(tab),
        clientRevision: tab.clientRevision,
        status: tab.status,
        pinned: tab.pinned,
      })),
    };
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // A full or unavailable local store must not block editing.
  }
}

let workspacePersistTimer: number | undefined;
function scheduleWorkspacePersist(): void {
  if (workspacePersistTimer !== undefined) window.clearTimeout(workspacePersistTimer);
  workspacePersistTimer = window.setTimeout(() => {
    workspacePersistTimer = undefined;
    persistWorkspace(useWorkspace.getState());
  }, 250);
}

function flushWorkspacePersist(): void {
  if (workspacePersistTimer !== undefined) {
    window.clearTimeout(workspacePersistTimer);
    workspacePersistTimer = undefined;
  }
  persistWorkspace(useWorkspace.getState());
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem('fnos-editor-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Storage may be unavailable in an embedded host.
  }
  return 'light';
}

function getInitialRootMode(): boolean {
  try {
    return localStorage.getItem('fnos-editor-root-mode') !== '0';
  } catch {
    return true;
  }
}

export type OverlayKind = 'quick-open' | 'commands' | 'settings' | 'updates' | 'new-file' | 'new-folder' | 'file-info' | 'conflict' | 'recovery' | 'exit-confirm' | null;

export type WorkspaceStatus =
  | 'bootstrapping'
  | 'authorization-required'
  | 'workspace-empty'
  | 'ready'
  | 'fatal-error';

export type FileStatus =
  | 'loading'
  | 'ready-clean'
  | 'dirty'
  | 'draft-saving'
  | 'saving'
  | 'saved'
  | 'save-error'
  | 'draft-error'
  | 'revision-conflict'
  | 'external-change'
  | 'offline'
  | 'read-only'
  | 'degraded-large-file'
  | 'unsupported-binary'
  | 'recovery-required';

export interface FileTab {
  session: FileSession;
  draftContent: string;
  status: FileStatus;
  error?: string;
  clientRevision: number;
  pinned?: boolean;
}

function isViewerSession(session: FileSession): boolean {
  return session.meta.mode === 'viewer';
}

function isReadOnlySession(session: FileSession): boolean {
  return isViewerSession(session) || !session.meta.writable;
}

function isUnsavedStatus(status: FileStatus | undefined): boolean {
  return Boolean(status && ['dirty', 'save-error', 'draft-error', 'revision-conflict', 'draft-saving', 'saving', 'offline', 'recovery-required'].includes(status));
}

export function hasUnsavedChanges(tab: FileTab): boolean {
  return isUnsavedStatus(tab.status)
    || (tab.clientRevision > 0 && tab.draftContent !== tab.session.content);
}

function statusForSession(session: FileSession, recoveryRequired = false): FileStatus {
  // A viewer never contains the complete file. It must stay read-only even
  // when the NAS reports the underlying file as writable or a draft exists.
  if (isReadOnlySession(session)) return 'read-only';
  if (recoveryRequired) return 'recovery-required';
  return session.meta.mode === 'safe-mode' ? 'degraded-large-file' : 'ready-clean';
}

function tabFromSession(session: FileSession): FileTab {
  const hasDraft = Boolean(session.draft && session.draft.content !== session.content);
  return {
    session,
    draftContent: hasDraft ? session.draft!.content : session.content,
    status: statusForSession(session, hasDraft),
    clientRevision: hasDraft ? Math.max(1, session.draft!.clientRevision) : 0,
  };
}

interface WorkspaceState {
  status: WorkspaceStatus;
  capabilities: PlatformCapabilities | null;
  roots: Root[];
  entries: Entry[];
  currentRootId: string | null;
  currentPath: string;
  tabs: FileTab[];
  recentlyClosed: PersistedTab[];
  activeTabId: string | null;
  theme: 'light' | 'dark';
  fontSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
  showWhitespace: boolean;
  indentSize: number;
  rootMode: boolean;
  cursor: { line: number; column: number };
  connection: 'online' | 'offline';
  error: string | null;
  notice: string | null;
  updateAvailable: UpdateCheckResult | null;
  overlay: OverlayKind;
  newEntryTarget: { rootId: string; directoryPath: string } | null;
  directoryVersion: number;
}

interface WorkspaceActions {
  bootstrap: () => Promise<void>;
  restoreWorkspace: (snapshot: PersistedWorkspace) => Promise<void>;
  loadRoots: () => Promise<void>;
  resolveRoot: (path: string, source: string) => Promise<Root | null>;
  openAbsolutePath: (path: string) => Promise<void>;
  setOverlay: (overlay: OverlayKind) => void;
  setNewEntryTarget: (target: { rootId: string; directoryPath: string } | null) => void;
  selectRoot: (rootId: string) => Promise<void>;
  removeRoot: (rootId: string) => Promise<boolean>;
  loadEntries: (rootId: string, path: string) => Promise<void>;
  openFile: (rootId: string, path: string) => Promise<void>;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeTabsToLeft: (tabId: string) => void;
  closeTabsToRight: (tabId: string) => void;
  closeAllTabs: () => void;
  reopenClosedTab: () => Promise<void>;
  moveTab: (tabId: string, targetId: string) => void;
  togglePinTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;
  updateContent: (tabId: string, content: string) => void;
  saveTab: (tabId: string) => Promise<void>;
  createFile: (rootId: string, directoryPath: string, name: string, content: string) => Promise<boolean>;
  createDirectory: (rootId: string, directoryPath: string, name: string) => Promise<void>;
  reloadTab: (tabId: string) => Promise<void>;
  overwriteTab: (tabId: string, currentRevision: string) => Promise<void>;
  setTheme: (theme: 'light' | 'dark') => void;
  setFontSize: (size: number) => void;
  setWordWrap: (wrap: boolean) => void;
  setLineNumbers: (show: boolean) => void;
  setShowWhitespace: (show: boolean) => void;
  setIndentSize: (size: number) => void;
  setRootMode: (enabled: boolean) => void;
  revalidateOpenTabs: () => Promise<void>;
  setCursor: (line: number, column: number) => void;
  setConnection: (online: boolean) => void;
  saveDraft: (tabId: string, content: string) => Promise<void>;
  scheduleDraft: (tabId: string, content: string) => void;
  setError: (error: string | null) => void;
  setNotice: (message: string | null) => void;
  refreshUpdateStatus: () => Promise<void>;
}

function restoredTabFromFresh(saved: PersistedTab, fresh: FileSession): FileTab {
  const savedHasChanges = saved.dirty || isUnsavedStatus(saved.status);
  const localDiffers = savedHasChanges && saved.draftContent !== fresh.content;
  const serverDraft = !savedHasChanges && fresh.draft && fresh.draft.content !== fresh.content
    ? fresh.draft
    : null;
  const hasRecoveredChanges = localDiffers || Boolean(serverDraft);
  const baseRevision = savedHasChanges ? saved.session.meta.revision : serverDraft?.baseRevision;
  const conflict = hasRecoveredChanges && Boolean(baseRevision && baseRevision !== fresh.meta.revision);
  let status = statusForSession(fresh, hasRecoveredChanges);
  if (!isReadOnlySession(fresh) && hasRecoveredChanges) {
    if (conflict) status = 'revision-conflict';
    else if (saved.status === 'draft-error') status = 'draft-error';
    else if (saved.status === 'save-error') status = 'save-error';
    else if (saved.status === 'recovery-required' || serverDraft) status = 'recovery-required';
    else status = 'dirty';
  }
  return {
    session: fresh,
    draftContent: savedHasChanges ? saved.draftContent : serverDraft ? serverDraft.content : fresh.content,
    status,
    clientRevision: savedHasChanges
      ? Math.max(1, saved.clientRevision)
      : serverDraft
        ? Math.max(1, serverDraft.clientRevision)
        : 0,
    pinned: saved.pinned,
  };
}

async function restoreSavedTab(saved: PersistedTab): Promise<FileTab> {
  try {
    const fresh = await api.createFileSession(saved.session.rootId, saved.session.path);
    return restoredTabFromFresh(saved, fresh);
  } catch {
    return {
      session: saved.session,
      draftContent: saved.draftContent,
      status: isReadOnlySession(saved.session) ? 'read-only' : 'offline',
      clientRevision: saved.clientRevision,
      pinned: saved.pinned,
    };
  }
}

function shouldKeepCurrentTab(current: FileTab, restored: FileTab): boolean {
  if (hasUnsavedChanges(current) || current.clientRevision > restored.clientRevision) return true;
  const currentCreatedAt = Date.parse(current.session.createdAt);
  const restoredCreatedAt = Date.parse(restored.session.createdAt);
  return Number.isFinite(currentCreatedAt) && Number.isFinite(restoredCreatedAt) && currentCreatedAt > restoredCreatedAt;
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function toPersistedTab(tab: FileTab): PersistedTab {
  return {
    session: tab.session,
    draftContent: tab.draftContent,
    dirty: hasUnsavedChanges(tab),
    clientRevision: tab.clientRevision,
    status: tab.status,
    pinned: tab.pinned,
  };
}

function appendRecentlyClosed(state: WorkspaceState, closing: FileTab[]): Pick<WorkspaceState, 'recentlyClosed'> {
  if (!closing.length) return { recentlyClosed: state.recentlyClosed };
  const incoming = closing.map(toPersistedTab);
  const keys = new Set(incoming.map((tab) => tabKey(tab.session.rootId, tab.session.path)));
  return {
    recentlyClosed: [
      ...incoming,
      ...state.recentlyClosed.filter((tab) => !keys.has(tabKey(tab.session.rootId, tab.session.path))),
    ].slice(0, 20),
  };
}

let restoreGeneration = 0;
let directoryGeneration = 0;
let rootModeGeneration = 0;
let operationGeneration = 0;

const draftTimers = new Map<string, number>();
const entryRequests = new Map<string, Promise<void>>();
const openRequests = new Map<string, Promise<void>>();
const reopenRequests = new Map<string, Promise<void>>();
const saveRequests = new Map<string, Promise<void>>();
const saveGenerations = new Map<string, number>();
const draftGenerations = new Map<string, number>();

function nextGeneration(generations: Map<string, number>, tabId: string): number {
  const generation = ++operationGeneration;
  generations.set(tabId, generation);
  return generation;
}

function isCurrentGeneration(generations: Map<string, number>, tabId: string, generation: number): boolean {
  return generations.get(tabId) === generation;
}

function cancelScheduledDraft(tabId: string): void {
  const timer = draftTimers.get(tabId);
  if (timer !== undefined) window.clearTimeout(timer);
  draftTimers.delete(tabId);
}

interface SaveSnapshot {
  generation: number;
  content: string;
  clientRevision: number;
  sessionRevision: string;
  baseRevision: string;
}

type SaveResult = Awaited<ReturnType<typeof api.saveFileContent>>;

function applySaveSuccess(tab: FileTab, snapshot: SaveSnapshot, result: SaveResult): FileTab {
  if (tab.session.meta.revision !== snapshot.sessionRevision) return tab;
  const unchanged = tab.clientRevision === snapshot.clientRevision && tab.draftContent === snapshot.content;
  const session = { ...tab.session, meta: result.meta, format: result.format, content: snapshot.content };
  return {
    ...tab,
    // The saved snapshot becomes the new base even when newer local edits
    // exist. Those edits remain dirty and must be saved separately.
    session,
    status: unchanged && !isReadOnlySession(session) ? 'saved' : isReadOnlySession(session) ? 'read-only' : 'dirty',
    error: unchanged ? undefined : tab.error,
  };
}

export const useWorkspace = create<WorkspaceState & WorkspaceActions>((set, get) => ({
  status: 'bootstrapping',
  capabilities: null,
  roots: [],
  entries: [],
  currentRootId: persistedWorkspace?.currentRootId ?? null,
  currentPath: persistedWorkspace?.currentPath ?? '',
  tabs: [],
  recentlyClosed: persistedWorkspace?.recentlyClosed ?? [],
  activeTabId: null,
  theme: persistedWorkspace?.theme ?? getInitialTheme(),
  fontSize: persistedWorkspace?.fontSize ?? 14,
  wordWrap: persistedWorkspace?.wordWrap ?? false,
  lineNumbers: persistedWorkspace?.lineNumbers ?? true,
  showWhitespace: persistedWorkspace?.showWhitespace ?? false,
  indentSize: persistedWorkspace?.indentSize ?? 2,
  rootMode: getInitialRootMode(),
  cursor: persistedWorkspace?.cursor ?? { line: 1, column: 1 },
  connection: persistedWorkspace?.connection ?? 'online',
  error: null,
  notice: null,
  updateAvailable: null,
  overlay: null,
  newEntryTarget: null,
  directoryVersion: 0,

  bootstrap: async () => {
    set({ status: 'bootstrapping', error: null });
    // A self-update reloads the page when it finishes; surface the result.
    try {
      const updatedTo = sessionStorage.getItem('fnos-editor-updated-to');
      if (updatedTo) {
        sessionStorage.removeItem('fnos-editor-updated-to');
        set({ notice: `已成功更新到 v${updatedTo}` });
      }
    } catch { /* storage unavailable */ }
    // Detect new releases on every startup without blocking the editor. This
    // must run before any early return below so a restored workspace or an
    // associated file never skips the update notification.
    void get().refreshUpdateStatus();
    try {
      const caps = await api.getCapabilities();
      set({ capabilities: caps });
      await get().loadRoots();
      const roots = get().roots;
      const associatedPath = new URLSearchParams(window.location.search).get('path');
      if (associatedPath) {
        if (persistedWorkspace) await get().restoreWorkspace(persistedWorkspace);
        set({ status: 'workspace-empty' });
        await get().openAbsolutePath(associatedPath);
        return;
      }
      if (persistedWorkspace) {
        await get().restoreWorkspace(persistedWorkspace);
        return;
      }
      if (roots.length === 0) {
        set({ status: 'authorization-required' });
      } else {
        set({ status: 'workspace-empty' });
      }
    } catch (err) {
      set({ status: 'fatal-error', error: String(err) });
    }
  },

  loadRoots: async () => {
    const { items } = await api.listRoots();
    const unique = new Map<string, Root>();
    for (const root of items) unique.set(`${root.kind}:${root.absPath}`, root);
    set({ roots: [...unique.values()] });
  },

  restoreWorkspace: async (snapshot: PersistedWorkspace) => {
    const generation = ++restoreGeneration;
    const ordered = [...snapshot.tabs].sort((a, b) => {
      const aActive = tabKey(a.session.rootId, a.session.path) === snapshot.activeTabKey;
      const bActive = tabKey(b.session.rootId, b.session.path) === snapshot.activeTabKey;
      return Number(bActive) - Number(aActive);
    });
    const first = ordered.shift();
    if (!first) {
      set({
        tabs: [],
        activeTabId: null,
        currentRootId: snapshot.currentRootId,
        currentPath: snapshot.currentPath,
        status: get().roots.length ? 'workspace-empty' : 'authorization-required',
      });
      if (snapshot.currentRootId) void get().loadEntries(snapshot.currentRootId, snapshot.currentPath);
      return;
    }

    const firstTab = await restoreSavedTab(first);
    if (generation !== restoreGeneration) return;
    const rootId = snapshot.currentRootId ?? firstTab.session.rootId;
    const currentPath = snapshot.currentPath || (firstTab.session.path.includes('/') ? firstTab.session.path.slice(0, firstTab.session.path.lastIndexOf('/')) : '');
    set((state) => {
      const tabs = [...state.tabs];
      const index = tabs.findIndex((item) => item.session.rootId === firstTab.session.rootId && item.session.path === firstTab.session.path);
      if (index < 0) tabs.push(firstTab);
      else if (!shouldKeepCurrentTab(tabs[index], firstTab)) tabs[index] = firstTab;
      const restoredActive = tabs.find((item) => item.session.rootId === firstTab.session.rootId && item.session.path === firstTab.session.path) ?? firstTab;
      const activeTabId = state.activeTabId && tabs.some((item) => item.session.fileSessionId === state.activeTabId)
        ? state.activeTabId
        : restoredActive.session.fileSessionId;
      return {
        tabs,
        activeTabId,
        currentRootId: rootId,
        currentPath,
        status: 'ready',
      };
    });
    if (rootId) void get().loadEntries(rootId, currentPath);

    // Restore the remaining tabs in the background without blocking the
    // active editor. New tabs opened meanwhile are merged, never replaced.
    void mapWithConcurrency(ordered, 3, restoreSavedTab).then((others) => {
      if (generation !== restoreGeneration) return;
      set((state) => {
        const merged = [...state.tabs];
        for (const tab of others) {
          const index = merged.findIndex((item) => item.session.rootId === tab.session.rootId && item.session.path === tab.session.path);
          if (index < 0) merged.push(tab);
          else if (!shouldKeepCurrentTab(merged[index], tab)) merged[index] = tab;
        }
        return { tabs: merged };
      });
    });
  },

  resolveRoot: async (path: string, source: string) => {
    try {
      const root = await api.resolveRoot({
        requestId: `req_${Date.now()}`,
        path,
        source: source as 'file-association' | 'picker' | 'authorization-callback',
      });
      set((state) => ({
        roots: [...state.roots.filter((item) => item.absPath !== root.absPath || item.kind !== root.kind), root],
        status: 'workspace-empty',
        error: null,
      }));
      return root;
    } catch (err) {
      if (err instanceof api.APIClientError && err.code === 'AUTHORIZATION_REQUIRED') {
        set({ status: 'authorization-required', error: '请先完成该文件或目录授权' });
      } else {
        set({ error: String(err) });
      }
      return null;
    }
  },

  openAbsolutePath: async (path: string) => {
    // Reuse an already authorized root before asking the gateway or host again.
    // This also makes direct browser links work after a host session was granted.
    const existing = get().roots
      .filter((item) => item.kind === 'single-file' ? item.absPath === path : path === item.absPath || path.startsWith(`${item.absPath}/`))
      .sort((a, b) => b.absPath.length - a.absPath.length)[0];
    if (existing) {
      if (existing.kind === 'single-file') {
        await get().openFile(existing.rootId, '');
        return;
      }
      await get().selectRoot(existing.rootId);
      const relative = path === existing.absPath ? '' : path.slice(existing.absPath.length + 1);
      if (relative) await get().openFile(existing.rootId, relative);
      return;
    }
    let root = await get().resolveRoot(path, 'file-association');
    if (!root && get().status === 'authorization-required') {
      try {
        await authorizeFile(path);
      } catch {
        // Standalone browsers cannot invoke the host authorization bridge.
        // Keep the authorization UI usable instead of failing the whole app.
        set({ status: 'authorization-required', error: '请先在 fnOS 应用内授权该文件或目录' });
        return;
      }
      root = await get().resolveRoot(path, 'authorization-callback');
    }
    if (!root) return;
    if (root.kind === 'single-file') {
      await get().openFile(root.rootId, '');
      return;
    }
    await get().selectRoot(root.rootId);
  },

  setOverlay: (overlay: OverlayKind) => set({ overlay, ...(overlay === null ? { newEntryTarget: null } : {}) }),
  setNewEntryTarget: (newEntryTarget) => set({ newEntryTarget }),

  selectRoot: async (rootId: string) => {
    await get().loadEntries(rootId, '');
  },

  removeRoot: async (rootId: string) => {
    const rootTabs = get().tabs.filter((tab) => tab.session.rootId === rootId);
    if (rootTabs.some(hasUnsavedChanges)) {
      set({ error: '该目录有未保存文件，请先保存后再移除授权' });
      return false;
    }
    try {
      await api.deleteRoot(rootId);
      set((state) => {
        const roots = state.roots.filter((root) => root.rootId !== rootId);
        const tabs = state.tabs.filter((tab) => tab.session.rootId !== rootId);
        const activeTabId = tabs.some((tab) => tab.session.fileSessionId === state.activeTabId) ? state.activeTabId : tabs[0]?.session.fileSessionId ?? null;
        const currentRootId = state.currentRootId === rootId ? roots[0]?.rootId ?? null : state.currentRootId;
        return {
          roots,
          tabs,
          activeTabId,
          currentRootId,
          currentPath: state.currentRootId === rootId ? '' : state.currentPath,
          entries: state.currentRootId === rootId ? [] : state.entries,
          status: roots.length ? 'workspace-empty' : 'authorization-required',
        };
      });
      return true;
    } catch (err) {
      set({ error: String(err) });
      return false;
    }
  },

  loadEntries: async (rootId: string, path: string) => {
    const key = `${rootId}:${path}`;
    const existing = entryRequests.get(key);
    const current = get();
    if (existing && current.currentRootId === rootId && current.currentPath === path) return existing;

    const generation = ++directoryGeneration;
    set((state) => ({
      currentRootId: rootId,
      currentPath: path,
      entries: state.currentRootId === rootId && state.currentPath === path ? state.entries : [],
    }));
    const request = Promise.resolve().then(async () => {
      try {
        const { items } = await api.listEntries(rootId, path);
        const state = get();
        if (generation !== directoryGeneration || state.currentRootId !== rootId || state.currentPath !== path) return;
        set({ entries: items });
      } catch (err) {
        const state = get();
        if (generation === directoryGeneration && state.currentRootId === rootId && state.currentPath === path) {
          set({ error: String(err) });
        }
      } finally {
        if (entryRequests.get(key) === request) entryRequests.delete(key);
      }
    });
    entryRequests.set(key, request);
    return request;
  },

  openFile: async (rootId: string, path: string) => {
    const key = tabKey(rootId, path);
    const existing = get().tabs.find((t) => t.session.rootId === rootId && t.session.path === path);
    if (existing) {
      set({ activeTabId: existing.session.fileSessionId });
      return;
    }
    const inFlight = openRequests.get(key);
    if (inFlight) {
      await inFlight;
      const opened = get().tabs.find((t) => t.session.rootId === rootId && t.session.path === path);
      if (opened) set({ activeTabId: opened.session.fileSessionId });
      return;
    }

    const request = Promise.resolve().then(async () => {
      try {
        const session = await api.createFileSession(rootId, path);
        const tab = tabFromSession(session);
        set((state) => {
          const current = state.tabs.find((item) => item.session.rootId === rootId && item.session.path === path);
          if (current) {
            return { activeTabId: current.session.fileSessionId, status: 'ready' as const, overlay: null };
          }
          return {
            tabs: [...state.tabs, tab],
            activeTabId: session.fileSessionId,
            status: 'ready' as const,
            overlay: null,
          };
        });
      } catch (err) {
        set({ error: String(err) });
      } finally {
        if (openRequests.get(key) === request) openRequests.delete(key);
      }
    });
    openRequests.set(key, request);
    return request;
  },

  closeTab: (tabId: string) => {
    set((state) => {
      const target = state.tabs.find((tab) => tab.session.fileSessionId === tabId);
      if (target?.pinned) return state;
      const remaining = state.tabs.filter((t) => t.session.fileSessionId !== tabId);
      const newActiveId = state.activeTabId === tabId
        ? remaining[0]?.session.fileSessionId ?? null
        : state.activeTabId;
      return {
        ...appendRecentlyClosed(state, target ? [target] : []),
        tabs: remaining,
        activeTabId: newActiveId,
        status: remaining.length === 0 ? 'workspace-empty' : 'ready',
      };
    });
  },

  closeOtherTabs: (tabId: string) => {
    set((state) => {
      const closing = state.tabs.filter((tab) => tab.session.fileSessionId !== tabId && !tab.pinned);
      const remaining = state.tabs.filter((tab) => tab.session.fileSessionId === tabId || tab.pinned);
      return {
        ...appendRecentlyClosed(state, closing),
        tabs: remaining,
        activeTabId: remaining.some((tab) => tab.session.fileSessionId === tabId) ? tabId : remaining[0]?.session.fileSessionId ?? null,
        status: remaining.length ? 'ready' : 'workspace-empty',
      };
    });
  },

  closeTabsToLeft: (tabId: string) => {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.session.fileSessionId === tabId);
      if (index < 0) return state;
      const closing = state.tabs.slice(0, index).filter((tab) => !tab.pinned);
      const closingIds = new Set(closing.map((tab) => tab.session.fileSessionId));
      const remaining = state.tabs.filter((tab) => !closingIds.has(tab.session.fileSessionId));
      return {
        ...appendRecentlyClosed(state, closing),
        tabs: remaining,
        activeTabId: remaining.some((tab) => tab.session.fileSessionId === tabId) ? tabId : remaining[0]?.session.fileSessionId ?? null,
        status: remaining.length ? 'ready' : 'workspace-empty',
      };
    });
  },

  closeTabsToRight: (tabId: string) => {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.session.fileSessionId === tabId);
      if (index < 0) return state;
      const closing = state.tabs.slice(index + 1).filter((tab) => !tab.pinned);
      const closingIds = new Set(closing.map((tab) => tab.session.fileSessionId));
      const remaining = state.tabs.filter((tab) => !closingIds.has(tab.session.fileSessionId));
      return {
        ...appendRecentlyClosed(state, closing),
        tabs: remaining,
        activeTabId: remaining.some((tab) => tab.session.fileSessionId === tabId) ? tabId : remaining[0]?.session.fileSessionId ?? null,
        status: remaining.length ? 'ready' : 'workspace-empty',
      };
    });
  },

  closeAllTabs: () => {
    set((state) => {
      const closing = state.tabs.filter((tab) => !tab.pinned);
      const remaining = state.tabs.filter((tab) => tab.pinned);
      return {
        ...appendRecentlyClosed(state, closing),
        tabs: remaining,
        activeTabId: remaining.find((tab) => tab.session.fileSessionId === state.activeTabId)?.session.fileSessionId ?? remaining[0]?.session.fileSessionId ?? null,
        status: remaining.length ? 'ready' : 'workspace-empty',
      };
    });
  },

  reopenClosedTab: async () => {
    const saved = get().recentlyClosed[0];
    if (!saved) return;
    const { rootId, path } = saved.session;
    const key = tabKey(rootId, path);
    const existing = get().tabs.find((tab) => tab.session.rootId === rootId && tab.session.path === path);
    if (existing) {
      set((state) => ({
        recentlyClosed: state.recentlyClosed.filter((item) => item !== saved),
        activeTabId: existing.session.fileSessionId,
      }));
      return;
    }
    const inFlight = reopenRequests.get(key);
    if (inFlight) {
      await inFlight;
      const opened = get().tabs.find((tab) => tab.session.rootId === rootId && tab.session.path === path);
      if (opened) set({ activeTabId: opened.session.fileSessionId });
      return;
    }

    const request = Promise.resolve().then(async () => {
      try {
        const fresh = await api.createFileSession(rootId, path);
        const tab = restoredTabFromFresh(saved, fresh);
        set((state) => {
          const current = state.tabs.find((item) => item.session.rootId === rootId && item.session.path === path);
          return {
            // Remove only the history entry captured by this request. A newer
            // close of the same path may have inserted a different snapshot.
            recentlyClosed: state.recentlyClosed.filter((item) => item !== saved),
            tabs: current ? state.tabs : [...state.tabs, tab],
            activeTabId: current?.session.fileSessionId ?? tab.session.fileSessionId,
            status: 'ready',
          };
        });
      } catch (err) {
        set({ error: String(err) });
      } finally {
        if (reopenRequests.get(key) === request) reopenRequests.delete(key);
      }
    });
    reopenRequests.set(key, request);
    return request;
  },

  moveTab: (tabId: string, targetId: string) => {
    set((state) => {
      if (tabId === targetId) return state;
      const from = state.tabs.findIndex((tab) => tab.session.fileSessionId === tabId);
      const to = state.tabs.findIndex((tab) => tab.session.fileSessionId === targetId);
      if (from < 0 || to < 0) return state;
      const tabs = [...state.tabs];
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      tabs.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      return { tabs };
    });
  },

  togglePinTab: (tabId: string) => {
    set((state) => ({
      tabs: state.tabs
        .map((tab) => tab.session.fileSessionId === tabId ? { ...tab, pinned: !tab.pinned } : tab)
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    }));
  },

  setActiveTab: (tabId: string) => {
    set({ activeTabId: tabId });
  },

  updateContent: (tabId: string, content: string) => {
    const tab = get().tabs.find((item) => item.session.fileSessionId === tabId);
    if (!tab || tab.status === 'read-only' || isReadOnlySession(tab.session)) return;
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.session.fileSessionId === tabId
          ? { ...t, draftContent: content, status: t.status === 'revision-conflict' ? 'revision-conflict' : 'dirty', clientRevision: t.clientRevision + 1 }
          : t,
      ),
    }));
    get().scheduleDraft(tabId, content);
  },

  saveDraft: async (tabId: string, content: string) => {
    const tab = get().tabs.find((item) => item.session.fileSessionId === tabId);
    if (!tab || tab.status === 'read-only' || isReadOnlySession(tab.session)) return;
    const generation = nextGeneration(draftGenerations, tabId);
    const clientRevision = tab.clientRevision;
    const baseRevision = tab.session.meta.revision;
    const format = tab.session.format;
    const wasConflict = tab.status === 'revision-conflict';
    set((state) => ({
      tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
        && item.session.meta.revision === baseRevision
        && item.clientRevision === clientRevision
        && item.draftContent === content
        && item.status !== 'saving'
        && !isReadOnlySession(item.session)
        ? { ...item, status: wasConflict ? 'revision-conflict' : 'draft-saving' }
        : item),
    }));
    try {
      await api.saveDraft(tabId, { baseRevision, clientRevision, format, content });
      if (!isCurrentGeneration(draftGenerations, tabId, generation)) return;
      set((state) => ({
        tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
          && item.session.meta.revision === baseRevision
          && item.clientRevision === clientRevision
          && item.draftContent === content
          && item.status !== 'saving'
          && item.status !== 'saved'
          && !isReadOnlySession(item.session)
          ? { ...item, status: wasConflict ? 'revision-conflict' : 'dirty', error: undefined }
          : item),
      }));
    } catch (err) {
      if (!isCurrentGeneration(draftGenerations, tabId, generation)) return;
      set((state) => ({
        tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
          && item.session.meta.revision === baseRevision
          && item.clientRevision === clientRevision
          && item.draftContent === content
          && item.status !== 'saving'
          && item.status !== 'saved'
          && !isReadOnlySession(item.session)
          ? { ...item, status: wasConflict ? 'revision-conflict' : 'draft-error', error: String(err) }
          : item),
      }));
    }
  },

  scheduleDraft: (tabId: string, content: string) => {
    cancelScheduledDraft(tabId);
    draftTimers.set(tabId, window.setTimeout(() => {
      draftTimers.delete(tabId);
      void get().saveDraft(tabId, content);
    }, 400));
  },

  saveTab: async (tabId: string) => {
    const inFlight = saveRequests.get(tabId);
    if (inFlight) return inFlight;
    const tab = get().tabs.find((t) => t.session.fileSessionId === tabId);
    if (!tab || tab.status === 'read-only' || isReadOnlySession(tab.session)) return;

    cancelScheduledDraft(tabId);
    // Draft completions from before this save must not change its status.
    nextGeneration(draftGenerations, tabId);
    const snapshot: SaveSnapshot = {
      generation: nextGeneration(saveGenerations, tabId),
      content: tab.draftContent,
      clientRevision: tab.clientRevision,
      sessionRevision: tab.session.meta.revision,
      baseRevision: tab.session.meta.revision,
    };
    const request = Promise.resolve().then(async () => {
      set((state) => ({
        tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
          && item.session.meta.revision === snapshot.baseRevision
          && item.clientRevision === snapshot.clientRevision
          && item.draftContent === snapshot.content
          && !isReadOnlySession(item.session)
          ? { ...item, status: 'saving' }
          : item),
      }));
      try {
        const result = await api.saveFileContent(tabId, {
          requestId: `req_${Date.now()}_${snapshot.generation}`,
          idempotencyKey: `save_${Date.now()}_${tabId}_${snapshot.generation}`,
          baseRevision: snapshot.baseRevision,
          formatIntent: 'preserve',
          format: null,
          content: snapshot.content,
          draftRevision: snapshot.clientRevision,
        });
        if (!isCurrentGeneration(saveGenerations, tabId, snapshot.generation)) return;
        set((state) => ({
          tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
            ? applySaveSuccess(item, snapshot, result)
            : item),
        }));
      } catch (err) {
        if (!isCurrentGeneration(saveGenerations, tabId, snapshot.generation)) return;
        const conflict = err instanceof api.APIClientError && err.code === 'REVISION_CONFLICT';
        set((state) => ({
          tabs: state.tabs.map((item) => {
            if (item.session.fileSessionId !== tabId || item.session.meta.revision !== snapshot.baseRevision) return item;
            const unchanged = item.clientRevision === snapshot.clientRevision && item.draftContent === snapshot.content;
            const status: FileStatus = isReadOnlySession(item.session)
              ? 'read-only'
              : conflict
                ? 'revision-conflict'
                : unchanged
                  ? 'save-error'
                  : 'dirty';
            return { ...item, status, error: String(err) };
          }),
        }));
      } finally {
        if (saveRequests.get(tabId) === request) saveRequests.delete(tabId);
      }
    });
    saveRequests.set(tabId, request);
    return request;
  },

  createFile: async (rootId: string, directoryPath: string, name: string, content: string) => {
    const active = get().tabs.find((tab) => tab.session.fileSessionId === get().activeTabId);
    if (active && isViewerSession(active.session) && active.draftContent === '' && content === '') {
      const slash = active.session.path.lastIndexOf('/');
      const sourceDirectory = slash >= 0 ? active.session.path.slice(0, slash) : '';
      if (active.session.rootId === rootId && sourceDirectory === directoryPath && name === localCopyName(active.session.path)) {
        set({ error: '大文件预览未加载完整正文，不能另存为空文件' });
        return false;
      }
    }
    try {
      const session = await api.createFile({
        requestId: `req_${Date.now()}`,
        idempotencyKey: `create_${Date.now()}`,
        rootId,
        directoryPath,
        name,
        overwrite: false,
        baseRevision: null,
        format: { encoding: 'UTF-8', bom: false, eol: 'LF', finalNewline: true },
        content,
      });
      const tab = tabFromSession(session);
      set((state) => ({
        tabs: [...state.tabs, tab],
        activeTabId: session.fileSessionId,
        status: 'ready',
        overlay: null,
        newEntryTarget: null,
        directoryVersion: state.directoryVersion + 1,
      }));
      get().setNotice(`已创建文件“${name}”`);
      await get().loadEntries(rootId, directoryPath);
      return true;
    } catch (err) {
      set({ error: String(err) });
      return false;
    }
  },

  createDirectory: async (rootId: string, directoryPath: string, name: string) => {
    try {
      await api.createDirectory(rootId, directoryPath, name);
      get().setNotice(`已创建文件夹“${name}”`);
      await get().loadEntries(rootId, directoryPath);
      set((state) => ({ overlay: null, newEntryTarget: null, directoryVersion: state.directoryVersion + 1 }));
    } catch (err) {
      set({ error: String(err) });
    }
  },

  reloadTab: async (tabId: string) => {
    const tab = get().tabs.find((item) => item.session.fileSessionId === tabId);
    if (!tab) return;
    const snapshot = {
      content: tab.draftContent,
      clientRevision: tab.clientRevision,
      baseRevision: tab.session.meta.revision,
      rootId: tab.session.rootId,
      path: tab.session.path,
    };
    // Never turn an empty, partial viewer into a seemingly valid local copy.
    if (hasUnsavedChanges(tab) && !(isViewerSession(tab.session) && tab.draftContent === '')) {
      if (!window.confirm('将先保留当前工作副本，再使用 NAS 版本，是否继续？')) return;
      const path = tab.session.path;
      if (!path) {
        set({ error: '请先授权父目录，保留副本后再使用 NAS 版本' });
        return;
      }
      const slash = path.lastIndexOf('/');
      const directory = slash >= 0 ? path.slice(0, slash) : '';
      const copyName = localCopyName(path);
      const copied = await get().createFile(tab.session.rootId, directory, copyName, tab.draftContent);
      if (!copied) return;
    }
    try {
      const fresh = await api.createFileSession(snapshot.rootId, snapshot.path);
      const latest = get().tabs.find((item) => item.session.fileSessionId === tabId);
      if (!latest
        || latest.draftContent !== snapshot.content
        || latest.clientRevision !== snapshot.clientRevision
        || latest.session.meta.revision !== snapshot.baseRevision) return;
      cancelScheduledDraft(tabId);
      nextGeneration(draftGenerations, tabId);
      nextGeneration(saveGenerations, tabId);
      set((state) => {
        const current = state.tabs.find((item) => item.session.fileSessionId === tabId);
        if (!current) return state;
        // Do not discard edits made while the copy or fresh session was loading.
        if (current.draftContent !== snapshot.content
          || current.clientRevision !== snapshot.clientRevision
          || current.session.meta.revision !== snapshot.baseRevision) return state;
        return {
          tabs: state.tabs.map((item) => item.session.fileSessionId === tabId ? {
            ...item,
            session: fresh,
            draftContent: fresh.content,
            status: statusForSession(fresh),
            clientRevision: 0,
            error: undefined,
          } : item),
          activeTabId: fresh.fileSessionId,
          overlay: null,
        };
      });
    } catch (err) {
      set({ error: String(err) });
    }
  },

  overwriteTab: async (tabId: string, currentRevision: string) => {
    const inFlight = saveRequests.get(tabId);
    if (inFlight) return inFlight;
    const tab = get().tabs.find((item) => item.session.fileSessionId === tabId);
    if (!tab || tab.status === 'read-only' || isReadOnlySession(tab.session)) return;
    cancelScheduledDraft(tabId);
    nextGeneration(draftGenerations, tabId);
    const snapshot: SaveSnapshot = {
      generation: nextGeneration(saveGenerations, tabId),
      content: tab.draftContent,
      clientRevision: tab.clientRevision,
      sessionRevision: tab.session.meta.revision,
      baseRevision: currentRevision,
    };
    const request = Promise.resolve().then(async () => {
      set((state) => ({
        tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
          && item.session.meta.revision === snapshot.sessionRevision
          && item.clientRevision === snapshot.clientRevision
          && item.draftContent === snapshot.content
          && !isReadOnlySession(item.session)
          ? { ...item, status: 'saving' }
          : item),
      }));
      try {
        const result = await api.saveFileContent(tabId, {
          requestId: `req_${Date.now()}_${snapshot.generation}`,
          idempotencyKey: `overwrite_${Date.now()}_${tabId}_${snapshot.generation}`,
          baseRevision: snapshot.baseRevision,
          formatIntent: 'preserve',
          format: null,
          content: snapshot.content,
          draftRevision: snapshot.clientRevision,
        });
        if (!isCurrentGeneration(saveGenerations, tabId, snapshot.generation)) return;
        set((state) => ({
          tabs: state.tabs.map((item) => item.session.fileSessionId === tabId
            ? applySaveSuccess(item, snapshot, result)
            : item),
          overlay: null,
        }));
      } catch (err) {
        if (!isCurrentGeneration(saveGenerations, tabId, snapshot.generation)) return;
        const conflict = err instanceof api.APIClientError && err.code === 'REVISION_CONFLICT';
        set((state) => ({
          tabs: state.tabs.map((item) => {
            if (item.session.fileSessionId !== tabId || item.session.meta.revision !== snapshot.sessionRevision) return item;
            const unchanged = item.clientRevision === snapshot.clientRevision && item.draftContent === snapshot.content;
            const status: FileStatus = isReadOnlySession(item.session)
              ? 'read-only'
              : conflict
                ? 'revision-conflict'
                : unchanged
                  ? 'save-error'
                  : 'dirty';
            return { ...item, status, error: String(err) };
          }),
        }));
      } finally {
        if (saveRequests.get(tabId) === request) saveRequests.delete(tabId);
      }
    });
    saveRequests.set(tabId, request);
    return request;
  },

  setTheme: (theme) => {
    try { localStorage.setItem('fnos-editor-theme', theme); } catch { /* optional storage */ }
    set({ theme });
  },
  setFontSize: (fontSize) => set({ fontSize }),
  setWordWrap: (wordWrap) => set({ wordWrap }),
  setLineNumbers: (lineNumbers) => set({ lineNumbers }),
  setShowWhitespace: (showWhitespace) => set({ showWhitespace }),
  setIndentSize: (indentSize) => set({ indentSize }),
  setRootMode: (rootMode) => {
    try { localStorage.setItem('fnos-editor-root-mode', rootMode ? '1' : '0'); } catch { /* optional storage */ }
    set((state) => ({ rootMode, directoryVersion: state.directoryVersion + 1 }));
    void get().revalidateOpenTabs();
  },
  revalidateOpenTabs: async () => {
    const generation = ++rootModeGeneration;
    const snapshots = get().tabs.map((tab) => ({
      tabId: tab.session.fileSessionId,
      rootId: tab.session.rootId,
      path: tab.session.path,
      content: tab.draftContent,
      clientRevision: tab.clientRevision,
      sessionRevision: tab.session.meta.revision,
    }));
    if (!snapshots.length) return;
    const results = await mapWithConcurrency(snapshots, 3, async (snapshot) => {
      try {
        const fresh = await api.createFileSession(snapshot.rootId, snapshot.path);
        return { snapshot, fresh, error: null };
      } catch (err) {
        return { snapshot, fresh: null, error: String(err) };
      }
    });
    if (generation !== rootModeGeneration) return;

    const replacedIds = new Map<string, string>();
    set((state) => {
      const tabs = [...state.tabs];
      for (const { snapshot, fresh } of results) {
        if (!fresh) continue;
        const index = tabs.findIndex((item) => item.session.fileSessionId === snapshot.tabId);
        if (index < 0) continue;
        const current = tabs[index];
        // A save/reload completed after revalidation started; its newer session
        // must not be replaced by this older permission probe.
        if (current.session.meta.revision !== snapshot.sessionRevision) continue;
        const preserveLocal = hasUnsavedChanges(current)
          || current.draftContent !== snapshot.content
          || current.clientRevision !== snapshot.clientRevision;
        let next: FileTab;
        if (preserveLocal) {
          const externalChange = current.session.meta.revision !== fresh.meta.revision;
          let status: FileStatus;
          if (isReadOnlySession(fresh)) status = 'read-only';
          else if (externalChange || current.status === 'revision-conflict') status = 'revision-conflict';
          else if (current.status === 'draft-error') status = 'draft-error';
          else if (current.status === 'save-error') status = 'save-error';
          else if (current.status === 'recovery-required') status = 'recovery-required';
          else status = 'dirty';
          next = { ...current, session: fresh, status };
        } else {
          next = { ...tabFromSession(fresh), pinned: current.pinned };
        }
        tabs[index] = next;
        replacedIds.set(snapshot.tabId, next.session.fileSessionId);
      }
      return {
        tabs,
        activeTabId: state.activeTabId ? replacedIds.get(state.activeTabId) ?? state.activeTabId : null,
      };
    });
    for (const oldId of replacedIds.keys()) {
      cancelScheduledDraft(oldId);
      nextGeneration(draftGenerations, oldId);
      nextGeneration(saveGenerations, oldId);
    }
    const failed = results.find((result) => result.error);
    if (failed && generation === rootModeGeneration) set({ error: failed.error });
  },
  setCursor: (line, column) => set({ cursor: { line, column } }),
  setConnection: (online) => set({ connection: online ? 'online' : 'offline' }),
  setError: (error) => set({ error, ...(error ? { notice: null } : {}) }),
  setNotice: (notice) => set({ notice, error: null }),
  refreshUpdateStatus: async () => {
    // Startup update detection is best-effort; failures keep the badge hidden.
    try {
      const result = await api.checkUpdates();
      set({ updateAvailable: result.available ? result : null });
    } catch {
      // Offline or rate-limited: the manual check button remains available.
    }
  },
}));

useWorkspace.subscribe((state, previous) => {
  if (
    state.tabs !== previous.tabs ||
    state.recentlyClosed !== previous.recentlyClosed ||
    state.currentRootId !== previous.currentRootId ||
    state.currentPath !== previous.currentPath ||
    state.activeTabId !== previous.activeTabId ||
    state.theme !== previous.theme ||
    state.fontSize !== previous.fontSize ||
    state.wordWrap !== previous.wordWrap ||
    state.lineNumbers !== previous.lineNumbers ||
    state.showWhitespace !== previous.showWhitespace ||
    state.indentSize !== previous.indentSize ||
    state.cursor !== previous.cursor ||
    state.connection !== previous.connection
  ) {
    scheduleWorkspacePersist();
  }
});

window.addEventListener('pagehide', flushWorkspacePersist);
window.addEventListener('beforeunload', flushWorkspacePersist);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushWorkspacePersist();
});

// A standalone-browser authorization may complete while no direct caller is
// awaiting it (page reloaded as the redirect target). Refresh the root list so
// the newly authorized directory appears without a manual reload.
window.addEventListener('fnos-editor-authorization-completed', () => {
  void useWorkspace.getState().loadRoots();
});
