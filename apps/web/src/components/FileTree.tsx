import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useWorkspace } from '../stores/workspace';
import { FileTypeIcon, Icon } from './Icon';
import { pickAuthorizedDirectory, openFileManager, authorizeFile } from '../fnos/bridge';
import { listEntries } from '../api/client';
import { Modal } from './Modal';
import type { Entry, Root } from '../types';
import { APP_VERSION } from '../version';

type MenuTarget = { root: Root; entry?: Entry; x: number; y: number };
type DeleteTarget = { root: Root; entry?: Entry };
type ChildRequest = {
  cursor: string | null;
  generation: number;
  epoch: number;
  promise: Promise<void>;
};

async function writeClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    let timer: number | undefined;
    try {
      await Promise.race([
        navigator.clipboard.writeText(value),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error('clipboard timeout')), 800);
        }),
      ]);
      return;
    } catch {
      // Fall through to the legacy clipboard path.
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('copy failed');
}

export function FileTree() {
  const { roots, currentRootId, currentPath, activeTabId, tabs, openFile, resolveRoot, removeRoot, setError, error, setOverlay, setNewEntryTarget, setNotice, loadRoots, loadEntries, directoryVersion, updateAvailable } = useWorkspace();
  const [contextMenu, setContextMenu] = useState<MenuTarget | null>(null);
  const [manageRootsOpen, setManageRootsOpen] = useState(false);
  const [removingRootId, setRemovingRootId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem('fnos-editor-sidebar-width'));
    return Number.isFinite(saved) && saved >= 180 ? Math.min(480, saved) : 248;
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('fnos-editor-sidebar-collapsed') === 'true');
  const [mobileOpen, setMobileOpen] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;

  useEffect(() => {
    const toggle = () => setMobileOpen((current) => {
      const next = !current;
      if (next) setSidebarCollapsed(false);
      return next;
    });
    window.addEventListener('fnos-editor-toggle-sidebar', toggle);
    return () => window.removeEventListener('fnos-editor-toggle-sidebar', toggle);
  }, []);
  useEffect(() => {
    setMobileOpen(false);
  }, [activeTabId]);

  useEffect(() => {
    if (!contextMenu) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.context-menu button')?.focus());
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('keydown', close);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', close);
    };
  }, [contextMenu]);

  const startSidebarResize = (event: ReactMouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidthRef.current;
    const onMove = (moveEvent: MouseEvent) => {
      const next = Math.max(180, Math.min(480, startWidth + moveEvent.clientX - startX));
      setSidebarWidth(next);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      setSidebarWidth((current) => {
        localStorage.setItem('fnos-editor-sidebar-width', String(current));
        return current;
      });
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  const [view, setView] = useState<'fnos' | 'current'>(() => localStorage.getItem('fnos-editor-tree-view') === 'current' ? 'current' : 'fnos');
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('fnos-editor-tree-expanded') || '[]');
      return new Set(Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : []);
    } catch {
      return new Set();
    }
  });
  const [childrenMap, setChildrenMap] = useState<Record<string, Entry[]>>({});
  const [nextCursors, setNextCursors] = useState<Record<string, string | null>>({});
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
  const [treeErrors, setTreeErrors] = useState<Record<string, string>>({});
  const childrenMapRef = useRef(childrenMap);
  const nextCursorsRef = useRef(nextCursors);
  const childGenerations = useRef(new Map<string, number>());
  const childRequests = useRef(new Map<string, ChildRequest>());
  const treeEpoch = useRef(0);
  childrenMapRef.current = childrenMap;
  nextCursorsRef.current = nextCursors;

  const invalidateTreeRequests = () => {
    treeEpoch.current += 1;
    childRequests.current.clear();
    setLoadingKeys(new Set());
  };

  useEffect(() => () => {
    treeEpoch.current += 1;
    childRequests.current.clear();
  }, []);

  useEffect(() => {
    localStorage.setItem('fnos-editor-tree-view', view);
  }, [view]);
  useEffect(() => {
    localStorage.setItem('fnos-editor-tree-expanded', JSON.stringify([...expanded]));
  }, [expanded]);
  useEffect(() => {
    localStorage.setItem('fnos-editor-sidebar-collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  const authorize = async () => {
    try {
      // Authorize exactly what the user selected. The host picker has already
      // granted that directory; widening it to the user home root is both
      // rejected by the host and a scope expansion.
      const selectedPath = await pickAuthorizedDirectory();
      await resolveRoot(selectedPath, 'picker');
      // A fresh grant may change inherited permissions throughout the tree.
      // Never keep stale locked entries from before the host confirmation.
      invalidateTreeRequests();
      setChildrenMap({});
      setNextCursors({});
      setExpanded(new Set());
    } catch (err) {
      setError(String(err));
    }
  };

  const autoMigrateAttempts = useRef(new Set<string>());
  const autoMigrationQueue = useRef<Promise<void>>(Promise.resolve());

  const reauthorizeRoot = async (root: Root, automatic = false) => {
    try {
      if (!automatic) await authorizeFile(root.absPath);
      const refreshed = await resolveRoot(root.absPath, automatic ? 'authorization-callback' : 'picker');
      if (!refreshed) return;
      invalidateTreeRequests();
      setChildrenMap((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${root.rootId}:`))));
      setNextCursors((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${root.rootId}:`))));
      await loadRoots();
      if (!automatic || root.rootId === currentRootId) await loadEntries(refreshed.rootId, '');
      await loadChildren(refreshed.rootId, '', true);
      setError(null);
      setNotice(automatic ? '已自动恢复旧授权目录' : '已重新授权并刷新目录');
    } catch (err) {
      setError(String(err));
    }
  };

  const removeAuthorizedRoot = async (root: Root) => {
    if (removingRootId) return;
    if (!window.confirm(`确定移除“${root.displayName}”的授权吗？只移除应用授权，不删除文件。`)) return;
    setRemovingRootId(root.rootId);
    try {
      const removed = await removeRoot(root.rootId);
      if (!removed) return;
      invalidateTreeRequests();
      setChildrenMap({});
      setNextCursors({});
      setExpanded(new Set());
      setNotice('已移除授权目录，可继续管理其他目录');
    } finally {
      setRemovingRootId(null);
    }
  };

  useEffect(() => {
    for (const root of roots) {
      if (root.snapshotReady !== false || autoMigrateAttempts.current.has(root.rootId)) continue;
      autoMigrateAttempts.current.add(root.rootId);
      autoMigrationQueue.current = autoMigrationQueue.current.then(() => reauthorizeRoot(root, true));
    }
  }, [roots]);

  const loadChildren = async (rootId: string, path: string, force = false, cursor?: string): Promise<void> => {
    const key = `${rootId}:${path}`;
    if (!force && childrenMapRef.current[key]) return;
    const requestCursor = cursor ?? null;
    const existing = childRequests.current.get(key);
    if (existing) {
      // Double clicks and repeated render effects share the same request. A
      // page request also waits for an earlier page instead of appending twice.
      if (existing.cursor === requestCursor || requestCursor !== null || existing.cursor === null) {
        return existing.promise;
      }
    }

    let generation = childGenerations.current.get(key) ?? 0;
    if (requestCursor === null) {
      generation += 1;
      childGenerations.current.set(key, generation);
    } else {
      if (nextCursorsRef.current[key] !== requestCursor) return;
      if (generation === 0) {
        generation = 1;
        childGenerations.current.set(key, generation);
      }
    }
    const epoch = treeEpoch.current;
    setLoadingKeys((previous) => new Set(previous).add(key));
    const request = Promise.resolve().then(async () => {
      try {
        const { items, nextCursor } = await listEntries(rootId, path, requestCursor ?? undefined);
        const rootsNow = useWorkspace.getState().roots;
        if (epoch !== treeEpoch.current
          || childGenerations.current.get(key) !== generation
          || (rootsNow.length > 0 && !rootsNow.some((root) => root.rootId === rootId))) return;
        // Another response may already have consumed this cursor.
        if (requestCursor !== null && nextCursorsRef.current[key] !== requestCursor) return;
        setChildrenMap((previous) => {
          const base = requestCursor === null ? [] : previous[key] ?? [];
          const seen = new Set(base.map((entry) => entry.path));
          const additions = items.filter((entry) => {
            if (seen.has(entry.path)) return false;
            seen.add(entry.path);
            return true;
          });
          const next = { ...previous, [key]: [...base, ...additions] };
          childrenMapRef.current = next;
          return next;
        });
        setNextCursors((previous) => {
          const next = { ...previous, [key]: nextCursor };
          nextCursorsRef.current = next;
          return next;
        });
        setTreeErrors((previous) => {
          if (previous[key]?.includes('重新授权') && !force) return previous;
          const next = { ...previous };
          delete next[key];
          return next;
        });
      } catch (err) {
        const message = String(err);
        if (path === '' && message.includes('重新授权')) {
          setExpanded((previous) => new Set(previous).add(rootId));
        }
        const rootsNow = useWorkspace.getState().roots;
        if (epoch !== treeEpoch.current
          || childGenerations.current.get(key) !== generation
          || (rootsNow.length > 0 && !rootsNow.some((root) => root.rootId === rootId))) return;
        setTreeErrors((previous) => ({ ...previous, [key]: message }));
        setError(message);
      } finally {
        if (childRequests.current.get(key)?.promise === request) {
          childRequests.current.delete(key);
          setLoadingKeys((previous) => {
            const next = new Set(previous);
            next.delete(key);
            return next;
          });
        }
      }
    });
    childRequests.current.set(key, { cursor: requestCursor, generation, epoch, promise: request });
    return request;
  };

  const toggleDirectory = async (rootId: string, path: string) => {
    const key = `${rootId}:${path}`;
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    await Promise.all([
      loadChildren(rootId, path),
      loadEntries(rootId, path),
    ]);
  };

  const loadMore = async (rootId: string, path: string) => {
    const cursor = nextCursors[`${rootId}:${path}`];
    if (cursor) await loadChildren(rootId, path, true, cursor);
    else await loadChildren(rootId, path, true);
  };

  const openContextMenu = (event: ReactMouseEvent | ReactKeyboardEvent, root: Root, entry?: Entry) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = 'clientX' in event ? event.clientX : rect.left;
    const y = 'clientY' in event ? event.clientY : rect.bottom;
    setContextMenu({ root, entry, x, y });
  };

  const copyFullPath = async (target: MenuTarget) => {
    const value = target.entry?.fullPath || target.root.absPath;
    try {
      await writeClipboard(value);
      setContextMenu(null);
      setNotice('已复制完整路径');
    } catch {
      setError('无法访问剪贴板，请检查浏览器权限');
    }
  };

  const createInside = (target: MenuTarget, kind: 'file' | 'folder') => {
    const directoryPath = target.entry?.path ?? '';
    setExpanded((previous) => new Set(previous).add(`${target.root.rootId}:${directoryPath}`));
    setNewEntryTarget({ rootId: target.root.rootId, directoryPath });
    setOverlay(kind === 'folder' ? 'new-folder' : 'new-file');
    setContextMenu(null);
  };

  const openInFileManager = async () => {
    if (!deleteTarget) return;
    const { root, entry } = deleteTarget;
    const fullPath = entry?.fullPath || root.absPath;
    const targetDirectory = entry?.kind === 'file' || root.kind === 'single-file'
      ? fullPath.slice(0, Math.max(0, fullPath.lastIndexOf('/')))
      : fullPath;
    try {
      await openFileManager(targetDirectory || '/');
      setDeleteTarget(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const requestEntryAccess = async (target: MenuTarget) => {
    if (!target.entry) return;
    const { root, entry } = target;
    if (!entry.fullPath) {
      setError('无法确定该条目的完整路径');
      return;
    }
    setContextMenu(null);
    try {
      await authorizeFile(entry.fullPath);
      setNotice('授权申请已完成，正在刷新目录');
      const prefix = `${root.rootId}:${entry.path}`;
      invalidateTreeRequests();
      setChildrenMap((previous) => {
        const next = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== prefix && !key.startsWith(`${prefix}/`)));
        childrenMapRef.current = next;
        return next;
      });
      setNextCursors((previous) => {
        const next = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== prefix && !key.startsWith(`${prefix}/`)));
        nextCursorsRef.current = next;
        return next;
      });
      setExpanded((previous) => {
        const next = new Set(previous);
        for (const key of next) {
          if (key === prefix || key.startsWith(`${prefix}/`)) next.delete(key);
        }
        return next;
      });
      await loadRoots();
      const parentPath = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
      await loadChildren(root.rootId, parentPath, true);
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    if (!activeTabId) return;
    const tab = tabs.find((item) => item.session.fileSessionId === activeTabId);
    if (!tab) return;
    const rootId = tab.session.rootId;
    const path = tab.session.path;
    const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    void loadEntries(rootId, directory);
    setExpanded((previous) => {
      const next = new Set(previous);
      next.add(`${rootId}:`);
      const parts = directory.split('/').filter(Boolean);
      let current = '';
      for (const part of parts) {
        next.add(`${rootId}:${current}`);
        current = current ? `${current}/${part}` : part;
      }
      return next;
    });
    void loadChildren(rootId, directory);
  }, [activeTabId]);

  useEffect(() => {
    if (!error?.includes('重新授权') || !currentRootId) return;
    setExpanded((previous) => new Set(previous).add(currentRootId));
    setTreeErrors((previous) => ({ ...previous, [`${currentRootId}:`]: error }));
  }, [error, currentRootId]);

  useEffect(() => {
    if (directoryVersion === 0) return;
    invalidateTreeRequests();
    for (const key of Object.keys(childrenMapRef.current)) {
      const separator = key.indexOf(':');
      const rootId = key.slice(0, separator);
      const path = key.slice(separator + 1);
      void loadChildren(rootId, path, true);
    }
  }, [directoryVersion]);

  const manageRootsModal = manageRootsOpen ? <Modal title="管理授权目录" subtitle="只显示你明确授权的位置，可添加或移除" onClose={() => setManageRootsOpen(false)} size="small" footer={<button className="button secondary" onClick={() => { void authorize().then(() => setManageRootsOpen(false)); }}>添加授权目录</button>}>
    <div className="root-manage-list">{roots.length === 0 && <div className="tree-empty">暂无授权目录，可点击下方继续添加。</div>}{roots.map((root) => <div className="root-manage-item" key={root.rootId}>
      <div><strong>{root.displayName}</strong><span>{root.displayPath}</span></div>
      <button className="icon-button" onClick={() => { void removeAuthorizedRoot(root); }} disabled={removingRootId === root.rootId} aria-label={`移除授权目录 ${root.displayName}`} title="移除授权，不删除文件"><Icon name="trash" size={15} /></button>
    </div>)}</div>
  </Modal> : null;

  if (roots.length === 0) {
    return (
      <>
      <aside className="file-sidebar">
        <div className="authorization-pending">
          <Icon name="shield" size={26} />
          <strong>尚未授权目录</strong>
          <p>选择一个你允许访问的位置后，文件才会显示在这里。</p>
          <button className="button secondary" onClick={authorize}>选择授权目录</button>
        </div>
      </aside>
      {manageRootsModal}
      </>
    );
  }

  const activeFile = tabs.find((tab) => tab.session.fileSessionId === activeTabId);
  const visibleRoots = view === 'current' && currentRootId
    ? roots.filter((root) => root.rootId === currentRootId)
    : roots;

  return (
    <>
    <div className={`mobile-scrim ${mobileOpen ? 'visible' : ''}`} onClick={() => setMobileOpen(false)} aria-hidden="true" />
    <aside className={`file-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`} style={{ '--sidebar-current-width': `${sidebarCollapsed ? 0 : sidebarWidth}px` } as CSSProperties}>
      <div className="sidebar-heading">
        <strong>文件管理</strong>
        <div>
          <button className="icon-button small" onClick={() => setOverlay('new-file')} aria-label="新建文件" title="新建文件"><Icon name="filePlus" size={16} /></button>
          <button className="icon-button small" onClick={() => setOverlay('new-folder')} aria-label="新建文件夹" title="新建文件夹"><Icon name="folderPlus" size={16} /></button>
          <button className="icon-button small" onClick={() => {
            if (!currentRootId) return;
            void loadChildren(currentRootId, currentPath, true);
            void loadEntries(currentRootId, currentPath);
          }} aria-label="刷新" title="刷新"><Icon name="refresh" size={15} /></button>
          <button className="icon-button small mobile-close" onClick={() => setMobileOpen(false)} aria-label="关闭目录" title="关闭目录"><Icon name="x" size={15} /></button>
          <button className="icon-button small desktop-collapse" onClick={() => setSidebarCollapsed(true)} aria-label="折叠目录" title="折叠目录"><Icon name="arrowLeft" size={15} /></button>
        </div>
      </div>
      <div className="sidebar-view-tabs" role="tablist" aria-label="目录视图">
        <button role="tab" aria-selected={view === 'fnos'} className={view === 'fnos' ? 'active' : ''} onClick={() => setView('fnos')}>已授权目录</button>
        <button role="tab" aria-selected={view === 'current'} className={view === 'current' ? 'active' : ''} onClick={() => setView('current')}>当前文件目录</button>
      </div>
      <div className="tree-search">
        <Icon name="search" size={14} />
        <input placeholder="筛选目录" aria-label="筛选目录" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {filter && <button onClick={() => setFilter('')} aria-label="清除筛选" title="清除筛选"><Icon name="x" size={12} /></button>}
      </div>
      <nav className="file-tree" role="tree" aria-label={view === 'current' ? '当前文件目录树' : '已授权目录树'}>
        {visibleRoots.map((root) => <TreeBranch
          key={root.rootId}
          root={root}
          level={0}
          filter={filter}
          expanded={expanded}
          childrenMap={childrenMap}
          nextCursors={nextCursors}
          loadingKeys={loadingKeys}
          treeErrors={treeErrors}
          onLoadMore={loadMore}
          activeRootId={currentRootId}
          activePath={currentPath}
          activeFileRootId={activeFile?.session.rootId ?? null}
          activeFilePath={activeFile?.session.path ?? ''}
          onToggle={toggleDirectory}
          onOpen={openFile}
          onDenied={(name) => setError(`当前账号或应用没有“${name}”的读取权限`)}
          onReauthorize={reauthorizeRoot}
          onContextMenu={openContextMenu}
        />)}
        {visibleRoots.length === 0 && <div className="tree-empty">打开文件后，这里会显示它的归属目录。</div>}
      </nav>
      <div className="sidebar-footer">
        <button onClick={() => setManageRootsOpen(true)}><Icon name="shield" size={15} /><span>管理授权目录</span><Icon name="chevron" size={13} /></button>
        <div className="sidebar-update-links">
          <button onClick={() => setOverlay('updates')} aria-label={updateAvailable ? `有新版本 v${updateAvailable.latest.version}，点击查看` : '左下角检查更新'} title={updateAvailable ? `发现新版本 v${updateAvailable.latest.version}` : '检查 GitHub 更新'} className={updateAvailable ? 'has-update' : ''}>
            <Icon name={updateAvailable ? 'refresh' : 'download'} size={13} />
            <span>{updateAvailable ? `新版本 v${updateAvailable.latest.version}` : '检查更新'}</span>
            {updateAvailable && <i className="update-dot" aria-hidden="true" />}
          </button>
          <a href="https://github.com/qq85423296/fnos-editor" target="_blank" rel="noreferrer" aria-label="打开 GitHub 仓库" title="https://github.com/qq85423296/fnos-editor"><Icon name="external" size={13} /><span>GitHub</span></a>
          <span className="sidebar-version">v{APP_VERSION}</span>
        </div>
      </div>
      <div className="sidebar-resize-handle" onMouseDown={startSidebarResize} role="separator" aria-label="拖动调整目录宽度" aria-orientation="vertical" />
      <button className="sidebar-expand-button" onClick={() => setSidebarCollapsed(false)} aria-label="展开目录" title="展开目录"><Icon name="chevron" size={16} /></button>
    </aside>
    {contextMenu && <div className="context-menu-layer" onMouseDown={() => setContextMenu(null)}>
      <div className="context-menu" style={{ left: Math.min(contextMenu.x, window.innerWidth - 210), top: Math.min(contextMenu.y, window.innerHeight - 190) }} onMouseDown={(event) => event.stopPropagation()}>
        <button onClick={() => void copyFullPath(contextMenu)}><Icon name="copy" size={14} />复制完整路径</button>
        {!contextMenu.entry && <button onClick={() => { setContextMenu(null); void reauthorizeRoot(contextMenu.root); }}><Icon name="shield" size={14} />重新授权此目录</button>}
        {contextMenu.entry && !contextMenu.entry.readable && <button onClick={() => void requestEntryAccess(contextMenu)}><Icon name="shield" size={14} />重新申请授权</button>}
        {(contextMenu.entry?.readable ?? true) && (contextMenu.entry?.kind ?? (contextMenu.root.kind === 'directory' ? 'directory' : 'file')) === 'directory' && <>
          <button onClick={() => createInside(contextMenu, 'file')}><Icon name="filePlus" size={14} />在此新建文件</button>
          <button onClick={() => createInside(contextMenu, 'folder')}><Icon name="folder" size={14} />在此新建文件夹</button>
        </>}
        {(contextMenu.entry?.readable ?? true) && (contextMenu.entry || contextMenu.root.kind === 'single-file') && <button onClick={() => { setDeleteTarget({ root: contextMenu.root, entry: contextMenu.entry }); setContextMenu(null); }}><Icon name="external" size={14} />在文件管理器中删除</button>}
      </div>
    </div>}
    {manageRootsModal}
    {deleteTarget && <Modal title="在文件管理器中删除" subtitle="应用内不直接删除文件" onClose={() => setDeleteTarget(null)} size="small" footer={<><button className="button secondary" onClick={() => setDeleteTarget(null)}>取消</button><button className="button primary" onClick={() => void openInFileManager()}><Icon name="external" size={14} />打开文件管理器</button></>}>
      <div className="delete-confirm"><Icon name="info" size={22} /><p>当前 fnOS 开放能力不提供应用内删除。请在系统文件管理器中确认<strong>{deleteTarget.entry?.name ?? deleteTarget.root.displayName}</strong>的删除或回收站操作。</p><code>{deleteTarget.entry?.fullPath || deleteTarget.root.absPath}</code><p>未保存的草稿会保留在恢复中心。</p></div>
    </Modal>}
    </>
  );
}

interface TreeBranchProps {
  root: Root;
  entry?: Entry;
  level: number;
  filter: string;
  expanded: Set<string>;
  childrenMap: Record<string, Entry[]>;
  nextCursors: Record<string, string | null>;
  loadingKeys: Set<string>;
  treeErrors: Record<string, string>;
  onLoadMore: (rootId: string, path: string) => Promise<void>;
  activeRootId: string | null;
  activePath: string;
  activeFileRootId: string | null;
  activeFilePath: string;
  onToggle: (rootId: string, path: string) => Promise<void>;
  onOpen: (rootId: string, path: string) => Promise<void>;
  onDenied: (name: string) => void;
  onReauthorize: (root: Root) => Promise<void>;
  onContextMenu: (event: ReactMouseEvent | ReactKeyboardEvent, root: Root, entry?: Entry) => void;
}

function TreeBranch({ root, entry, level, filter, expanded, childrenMap, nextCursors, loadingKeys, treeErrors, onLoadMore, activeRootId, activePath, activeFileRootId, activeFilePath, onToggle, onOpen, onDenied, onReauthorize, onContextMenu }: TreeBranchProps) {
  const isRoot = !entry;
  const kind = entry?.kind ?? (root.kind === 'directory' ? 'directory' : 'file');
  const name = entry?.name ?? root.displayName;
  const nodePath = entry?.path ?? '';
  const key = `${root.rootId}:${nodePath}`;
  const isDirectory = kind === 'directory';
  const readable = entry?.readable ?? root.readable;
  const isExpanded = expanded.has(key);
  const matches = !filter || name.toLowerCase().includes(filter.toLowerCase()) || isDirectory;
  if (!matches) return null;
  const children = (isDirectory && isExpanded ? childrenMap[key] ?? [] : []).filter((child) => child.path !== nodePath);
  const active = isDirectory
    ? activeRootId === root.rootId && activePath === nodePath
    : activeFileRootId === root.rootId && activeFilePath === nodePath;
  const style = { '--depth': level } as CSSProperties;
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.shiftKey && event.key === 'F10') {
      onContextMenu(event, root, entry);
      return;
    }
    if (!readable || !isDirectory) return;
    if (event.key === 'ArrowRight' && !isExpanded) {
      event.preventDefault();
      void onToggle(root.rootId, nodePath);
    }
    if (event.key === 'ArrowLeft' && isExpanded) {
      event.preventDefault();
      void onToggle(root.rootId, nodePath);
    }
  };
  return <>
    <button
      className={`tree-row ${isDirectory ? 'tree-directory' : 'tree-file'} ${active ? 'active' : ''} ${isRoot ? 'root-row' : ''} ${!readable ? 'is-unreadable' : ''}`}
      style={style}
      role="treeitem"
      aria-level={level + 1}
      aria-expanded={isDirectory && readable ? isExpanded : undefined}
      aria-disabled={!readable}
      onKeyDown={handleKeyDown}
      onClick={() => {
        if (!readable) {
          onDenied(name);
          return;
        }
        if (isDirectory) void onToggle(root.rootId, nodePath);
        else void onOpen(root.rootId, nodePath);
      }}
      onContextMenu={(event) => onContextMenu(event, root, entry)}
    >
      <Icon name="chevron" size={13} className={`tree-chevron ${isExpanded ? 'open' : ''} ${!isDirectory ? 'is-file' : ''}`} />
      {!readable ? <Icon name="lock" size={16} className="folder-icon" /> : isDirectory ? <Icon name="folder" size={17} className="folder-icon" /> : <FileTypeIcon language={getLanguage(name)} />}
      <span className="tree-file-name">{name}</span>
      {!readable && <span className="tree-entry-lock">无权限</span>}
    </button>
    {children.map((child) => <TreeBranch
      key={`${root.rootId}:${child.path}`}
      root={root}
      entry={child}
      level={level + 1}
      filter={filter}
      expanded={expanded}
      childrenMap={childrenMap}
      nextCursors={nextCursors}
      loadingKeys={loadingKeys}
      treeErrors={treeErrors}
      onLoadMore={onLoadMore}
      activeRootId={activeRootId}
      activePath={activePath}
      activeFileRootId={activeFileRootId}
      activeFilePath={activeFilePath}
      onToggle={onToggle}
      onOpen={onOpen}
      onDenied={onDenied}
      onReauthorize={onReauthorize}
      onContextMenu={onContextMenu}
    />)}
    {isDirectory && isExpanded && loadingKeys.has(key) && <div className="tree-loading" style={style}>加载中…</div>}
    {isDirectory && isExpanded && treeErrors[key] && <div className="tree-error-actions" style={style}><span>加载失败</span>{treeErrors[key].includes('重新授权') && <button onClick={() => void onReauthorize(root)}>重新授权</button>}<button onClick={() => void onLoadMore(root.rootId, nodePath)}>重试</button></div>}
    {isDirectory && isExpanded && nextCursors[key] && <button className="tree-more" style={style} onClick={() => void onLoadMore(root.rootId, nodePath)}>继续加载…</button>}
  </>;
}

function getLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'md': return 'markdown';
    case 'yml': case 'yaml': return 'yaml';
    case 'json': return 'json';
    case 'conf': return 'nginx';
    case 'log': return 'log';
    default: return 'text';
  }
}
