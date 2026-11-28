import { useEffect, useMemo, useRef, useState } from 'react';
import { fileTree, files } from '../data/fixtures';
import type { EditorTab, FileTreeNode } from '../types';
import { FileTypeIcon, Icon } from './Icon';

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector))
    .filter((element) => element.getClientRects().length > 0 && !element.closest('[inert]'));
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia(query);
    const updateMatch = () => setMatches(mediaQuery.matches);
    updateMatch();
    mediaQuery.addEventListener('change', updateMatch);
    return () => mediaQuery.removeEventListener('change', updateMatch);
  }, [query]);
  return matches;
}

interface FileTreeProps {
  activePath?: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenFile: (fileId: string) => void;
  onNewFile: () => void;
  onAuthorize: () => void;
  onNotify: (message: string) => void;
  authorizationPending?: boolean;
  recentTabs?: EditorTab[];
  extraFolders?: string[];
  onNewFolder?: () => void;
}

function mergeFolders(base: FileTreeNode[], extraPaths: string[]): FileTreeNode[] {
  const root = structuredClone(base);
  for (const path of extraPaths) {
    const segments = path.split('/').filter(Boolean);
    if (segments.length < 2) continue;
    const name = segments.at(-1)!;
    const parentPath = `/${segments.slice(0, -1).join('/')}`;
    if (parentPath === '/我的文件') {
      if (!root.some((node) => node.path === path)) {
        root.push({ id: `folder-${path}`, name, path, type: 'folder', children: [] });
      }
      continue;
    }
    const insert = (nodes: FileTreeNode[]): boolean => {
      for (const node of nodes) {
        if (node.type === 'folder' && node.path === parentPath) {
          if (!node.children) node.children = [];
          if (!node.children.some((child) => child.path === path)) {
            node.children.push({ id: `folder-${path}`, name, path, type: 'folder', children: [] });
          }
          return true;
        }
        if (node.children && insert(node.children)) return true;
      }
      return false;
    };
    insert(root);
  }
  return root;
}

export function FileTree({ activePath, mobileOpen, onCloseMobile, onOpenFile, onNewFile, onAuthorize, onNotify, authorizationPending = false, recentTabs = [], extraFolders = [], onNewFolder }: FileTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root', 'docker', 'docs', 'config', 'logs']));
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'files' | 'recent'>('files');
  const recent = useMemo(() => recentTabs.length ? recentTabs : [files.compose, files.notes, files.nginx, files.settings], [recentTabs]);
  const isMobile = useMediaQuery('(max-width: 960px)');
  const sidebarRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeMobileRef = useRef(onCloseMobile);
  const drawerOpen = isMobile && mobileOpen;
  closeMobileRef.current = onCloseMobile;
  useEffect(() => {
    if (!drawerOpen) return;
    const panel = sidebarRef.current;
    if (!panel) return;
    returnFocusRef.current = document.querySelector<HTMLElement>('.app-header button[aria-label="打开文件树"]');
    const backgroundStates = Array.from(document.querySelectorAll<HTMLElement>('.app-header, .app-main, .status-bar')).map((element) => {
      const wasInert = element.inert;
      element.inert = true;
      return { element, wasInert };
    });
    getFocusableElements(panel)[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMobileRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = getFocusableElements(panel);
      if (!elements.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const firstElement = elements[0];
      const lastElement = elements.at(-1)!;
      const activeElement = document.activeElement;
      if (activeElement === panel || !panel.contains(activeElement)) {
        event.preventDefault();
        (event.shiftKey ? lastElement : firstElement).focus();
      } else if (event.shiftKey && activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    };
    panel.addEventListener('keydown', onKeyDown);
    return () => {
      panel.removeEventListener('keydown', onKeyDown);
      backgroundStates.forEach(({ element, wasInert }) => { element.inert = wasInert; });
      const returnFocus = returnFocusRef.current;
      if (window.matchMedia('(max-width: 960px)').matches && returnFocus?.isConnected) returnFocus.focus();
      returnFocusRef.current = null;
    };
  }, [drawerOpen]);
  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const renderNode = (node: FileTreeNode, depth = 0): React.ReactNode => {
    const matches = !filter || node.name.toLowerCase().includes(filter.toLowerCase());
    if (node.type === 'folder') {
      const isOpen = expanded.has(node.id) || Boolean(filter);
      const childNodes = node.children?.map((child) => renderNode(child, depth + 1));
      return <div key={node.id}>
        <button className="tree-row folder-row" style={{ '--depth': depth } as React.CSSProperties} onClick={() => toggle(node.id)} aria-expanded={isOpen}>
          <Icon name="chevron" size={13} className={isOpen ? 'tree-chevron open' : 'tree-chevron'} />
          <Icon name="folder" size={17} className="folder-icon" />
          <span>{node.name}</span>
        </button>
        {isOpen && <div>{childNodes}</div>}
      </div>;
    }
    if (!matches && filter) return null;
    const file = node.fileId ? files[node.fileId] : undefined;
    return <button
      key={node.id}
      className={`tree-row file-row ${activePath === node.path ? 'active' : ''}`}
      style={{ '--depth': depth } as React.CSSProperties}
      onClick={() => node.fileId && onOpenFile(node.fileId)}
      title={node.path}
    >
      <span className="tree-indent" />
      {file ? <FileTypeIcon language={file.language} /> : <Icon name="file" size={16} />}
      <span className="tree-file-name">{node.name}</span>
      {activePath === node.path && <span className="active-file-mark" />}
    </button>;
  };
  const mergedTree = useMemo(() => mergeFolders(fileTree, extraFolders), [extraFolders]);
  return <>
    {mobileOpen && <button className="mobile-scrim" aria-label="关闭文件树" onClick={onCloseMobile} />}
    <aside
      ref={sidebarRef}
      className={`file-sidebar ${mobileOpen ? 'mobile-open' : ''}`}
      aria-label="授权文件树"
      aria-hidden={isMobile && !drawerOpen ? true : undefined}
      aria-modal={drawerOpen ? true : undefined}
      inert={isMobile && !drawerOpen ? true : undefined}
      role={drawerOpen ? 'dialog' : undefined}
      tabIndex={drawerOpen ? -1 : undefined}
    >
      <div className="sidebar-heading">
        <strong>资源管理器</strong>
        <div>
          <button className="icon-button small" onClick={onNewFile} aria-label="新建文件" title="新建文件"><Icon name="filePlus" size={16} /></button>
          {onNewFolder && <button className="icon-button small" onClick={onNewFolder} aria-label="新建文件夹" title="新建文件夹"><Icon name="folder" size={16} /></button>}
          <button className="icon-button small" onClick={() => onNotify('文件列表已刷新（模拟）')} aria-label="刷新文件列表" title="刷新"><Icon name="refresh" size={15} /></button>
          <button className="icon-button small mobile-only" onClick={onCloseMobile} aria-label="关闭文件树"><Icon name="x" size={17} /></button>
        </div>
      </div>
      {authorizationPending ? <div className="authorization-pending">
        <Icon name="shield" size={26} />
        <strong>尚未授权目录</strong>
        <p>选择一个你允许访问的位置后，文件才会显示在这里。</p>
        <button className="button secondary" onClick={onAuthorize}>选择授权目录</button>
      </div> : <>
        <div className="sidebar-view-tabs" role="tablist" aria-label="文件视图">
        <button role="tab" aria-selected={view === 'files'} className={view === 'files' ? 'active' : ''} onClick={() => setView('files')}>文件</button>
        <button role="tab" aria-selected={view === 'recent'} className={view === 'recent' ? 'active' : ''} onClick={() => setView('recent')}>最近打开</button>
      </div>
      {view === 'files' ? <>
        <div className="tree-search">
          <Icon name="search" size={14} />
          <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选当前目录" aria-label="筛选当前目录" />
          {filter && <button onClick={() => setFilter('')} aria-label="清空筛选"><Icon name="x" size={12} /></button>}
        </div>
        <nav className="file-tree">
          <button className="tree-row root-row" onClick={() => toggle('root')} aria-expanded={expanded.has('root')}>
            <Icon name="chevron" size={13} className={expanded.has('root') ? 'tree-chevron open' : 'tree-chevron'} />
            <Icon name="home" size={17} />
            <strong>我的文件</strong>
            <span className="authorized-mark" title="已授权目录"><Icon name="shield" size={13} /></span>
          </button>
          {expanded.has('root') && <div>{mergedTree.map((node) => renderNode(node, 1))}</div>}
          {filter && !mergedTree.some((node) => node.children?.some((child) => child.name.toLowerCase().includes(filter.toLowerCase()))) && <div className="tree-empty">没有匹配的文件</div>}
        </nav>
      </> : <div className="recent-list">
        {recent.map((file) => <button key={file.id} className="recent-row" onClick={() => onOpenFile(file.id)}>
          <FileTypeIcon language={file.language} />
          <span><strong>{file.name}</strong><small>{file.path}</small></span>
          <time>{file.modified}</time>
        </button>)}
      </div>}
      </>}
      <div className="sidebar-footer">
        <button onClick={onAuthorize}><Icon name="shield" size={15} /><span>管理授权目录</span><Icon name="chevron" size={13} /></button>
        <p>仅能访问你明确授权的位置</p>
      </div>
    </aside>
  </>;
}
