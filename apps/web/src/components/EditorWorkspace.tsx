import { useRef, useState, useEffect } from 'react';
import { useWorkspace, hasUnsavedChanges, type FileTab } from '../stores/workspace';
import { useEditorAdapter, type EditorSelectionInfo } from '../editor/useEditorAdapter';
import { FileTypeIcon, Icon } from './Icon';
import { pickAuthorizedDirectory, openFileManager } from '../fnos/bridge';
import { MarkdownPreview } from './MarkdownPreview';
import { FindReplacePanel } from './FindReplacePanel';
import { Modal } from './Modal';
import { GotoLinePanel } from './GotoLinePanel';

export function EditorWorkspace() {
  const { tabs, recentlyClosed, activeTabId, fontSize, wordWrap, lineNumbers, showWhitespace, updateContent, saveTab, setOverlay, setWordWrap, createFile, setError, setNotice, resolveRoot, setActiveTab, closeTab, closeOtherTabs, closeTabsToLeft, closeTabsToRight, closeAllTabs, reopenClosedTab, moveTab, togglePinTab, theme, setTheme, setCursor, indentSize, saveDraft } = useWorkspace();
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!tabMenu) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.tab-context-menu button')?.focus());
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTabMenu(null);
    };
    document.addEventListener('keydown', close);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', close);
    };
  }, [tabMenu]);
  const activeTab = tabs.find((t) => t.session.fileSessionId === activeTabId);
  const containerRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const tabOverflowRef = useRef<HTMLDetailsElement>(null);
  const mobileEditRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      for (const ref of [moreMenuRef, tabOverflowRef, mobileEditRef]) {
        const element = ref.current;
        if (element?.open && !element.contains(event.target as Node)) element.open = false;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      for (const ref of [moreMenuRef, tabOverflowRef, mobileEditRef]) {
        const element = ref.current;
        if (element?.open) {
          element.open = false;
          element.querySelector('summary')?.focus();
          event.preventDefault();
          break;
        }
      }
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  const [previewMode, setPreviewMode] = useState<'off' | 'preview' | 'split'>('off');
  const [findOpen, setFindOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [closePrompt, setClosePrompt] = useState<{ ids: string[]; action: () => void } | null>(null);
  const [selectionInfo, setSelectionInfo] = useState<EditorSelectionInfo | null>(null);
  const [dismissedNotices, setDismissedNotices] = useState<Set<string>>(new Set());
  const dismissNotice = (tabId: string, key: string) => {
    setDismissedNotices((previous) => new Set(previous).add(`${tabId}:${key}`));
  };
  const longPressTimer = useRef<number | null>(null);
  const draggingSelectionSide = useRef<'start' | 'end' | null>(null);
  const touchStartPoint = useRef<{ x: number; y: number } | null>(null);
  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => clearLongPress, []);
  const isMarkdown = Boolean(activeTab?.session.meta.name.toLowerCase().endsWith('.md'));
  useEffect(() => {
    setPreviewMode('off');
    setFindOpen(false);
    setGotoOpen(false);
  }, [activeTab?.session.fileSessionId]);

  useEffect(() => {
    if (!activeTabId) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`tab-${activeTabId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTabId, tabs.length]);

  const adapter = useEditorAdapter(containerRef, {
    fileKey: activeTab?.session.fileSessionId ?? '',
    fileName: activeTab?.session.meta.name ?? '',
    theme,
    content: activeTab?.draftContent ?? '',
    format: activeTab?.session.format ?? { encoding: 'UTF-8', bom: false, eol: 'LF', finalNewline: true },
    readOnly: activeTab?.status === 'read-only' || activeTab?.status === 'saving',
    fontSize,
    wordWrap,
    lineNumbers,
    showWhitespace,
    indentSize,
    onChange: (content) => {
      if (activeTab) updateContent(activeTab.session.fileSessionId, content);
    },
    onSave: () => {
      if (activeTab) saveTab(activeTab.session.fileSessionId);
    },
    onFind: () => setFindOpen(true),
    onGoto: () => setGotoOpen(true),
    onCursorChange: (line, column) => setCursor(line, column),
    onSelectionChange: setSelectionInfo,
    onError: setError,
  });

  const handleEditorTouchStart = (event: React.TouchEvent) => {
    if ((event.target as HTMLElement).closest('.selection-handle')) return;
    clearLongPress();
    const touch = event.touches[0];
    if (!touch) return;
    touchStartPoint.current = { x: touch.clientX, y: touch.clientY };
    longPressTimer.current = window.setTimeout(() => {
      adapter.selectWordAt(touch.clientX, touch.clientY);
      longPressTimer.current = null;
    }, 500);
  };

  const handleEditorTouchMove = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    const start = touchStartPoint.current;
    if (!touch || !start) return;
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) {
      touchStartPoint.current = null;
      clearLongPress();
    }
  };

  const handleSelectionPointer = (side: 'start' | 'end', event: React.PointerEvent<HTMLButtonElement>, phase: 'down' | 'move' | 'up') => {
    event.preventDefault();
    event.stopPropagation();
    clearLongPress();
    if (phase === 'down') {
      draggingSelectionSide.current = side;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Some WebViews do not support capture on selection handles.
      }
      return;
    }
    if (phase === 'move' && draggingSelectionSide.current === side) {
      adapter.dragSelection(side, event.clientX, event.clientY);
      return;
    }
    if (phase === 'up') {
      draggingSelectionSide.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const saveCopy = async () => {
    if (!activeTab) return;
    const path = activeTab.session.path;
    if (!path) {
      setError('请先授权父目录后再另存副本');
      return;
    }
    const slash = path.lastIndexOf('/');
    const directory = slash >= 0 ? path.slice(0, slash) : '';
    const name = path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    const copyName = dot > 0 ? `${name.slice(0, dot)}.local${name.slice(dot)}` : `${name}.local`;
    await createFile(activeTab.session.rootId, directory, copyName, activeTab.draftContent);
  };

  const downloadCurrent = async () => {
    if (!activeTab) return;
    if (activeTab.session.meta.mode === 'viewer') {
      const fullPath = activeTab.session.meta.displayPath;
      const parent = fullPath.slice(0, Math.max(0, fullPath.lastIndexOf('/')));
      try {
        await openFileManager(parent || '/');
        setNotice('已打开系统文件管理器，请从原文件下载');
      } catch (err) {
        setError(String(err));
      }
      return;
    }
    const blob = new Blob([activeTab.draftContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = activeTab.session.meta.name;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const closeWithGuard = (ids: string[], action: () => void) => {
    const closableIds = ids.filter((id) => !tabs.find((tab) => tab.session.fileSessionId === id)?.pinned);
    if (!closableIds.length) {
      setTabMenu(null);
      return;
    }
    const hasDirty = tabs.some((tab) => closableIds.includes(tab.session.fileSessionId) && hasUnsavedChanges(tab));
    if (hasDirty) {
      setClosePrompt({ ids: closableIds, action });
      return;
    }
    action();
    setTabMenu(null);
  };
  const saveAndClose = async () => {
    if (!closePrompt) return;
    for (const tab of tabs.filter((item) => closePrompt.ids.includes(item.session.fileSessionId) && hasUnsavedChanges(item))) {
      await saveTab(tab.session.fileSessionId);
    }
    if (useWorkspace.getState().tabs.some(hasUnsavedChanges)) {
      setError('部分文件保存失败，请处理后再关闭');
      return;
    }
    closePrompt.action();
    setClosePrompt(null);
    setTabMenu(null);
  };

  const copyTabPath = async () => {
    if (!tabMenu) return;
    const tab = tabs.find((item) => item.session.fileSessionId === tabMenu.tabId);
    if (!tab) return;
    const value = tab.session.meta.displayPath;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setTabMenu(null);
    } catch {
      setError('无法访问剪贴板，请检查浏览器权限');
    }
  };

  const menuTab = tabMenu ? tabs.find((tab) => tab.session.fileSessionId === tabMenu.tabId) : undefined;
  const closePromptCount = closePrompt ? tabs.filter((tab) => closePrompt.ids.includes(tab.session.fileSessionId) && hasUnsavedChanges(tab)).length : 0;

  const focusTab = (tabId: string) => {
    setActiveTab(tabId);
    requestAnimationFrame(() => document.getElementById(`tab-${tabId}`)?.focus());
  };

  const handleTabKeyDown = (event: React.KeyboardEvent, tabId: string) => {
    const index = tabs.findIndex((tab) => tab.session.fileSessionId === tabId);
    if (index < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      event.preventDefault();
      focusTab(tabs[next].session.fileSessionId);
    }
  };

  return (
    <section className="editor-workspace">
      <div className="file-toolbar">
        <button className="mobile-menu-button icon-button" onClick={() => window.dispatchEvent(new Event('fnos-editor-toggle-sidebar'))} aria-label="打开目录" title="打开目录"><Icon name="menu" size={17} /></button>
        <div className="file-tabs-inline" role="tablist" aria-label="打开的文件">
          {tabs.length > 0 ? tabs.map((tab) => {
            const isActive = tab.session.fileSessionId === activeTabId;
            return <div key={tab.session.fileSessionId} className={`inline-tab ${isActive ? 'active' : ''} ${tab.pinned ? 'is-pinned' : ''}`} role="presentation" draggable={tabs.length > 1} onDragStart={(event) => {
              event.dataTransfer.setData('application/x-fnos-editor-tab', tab.session.fileSessionId);
              event.dataTransfer.effectAllowed = 'move';
            }} onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }} onDrop={(event) => {
              event.preventDefault();
              const source = event.dataTransfer.getData('application/x-fnos-editor-tab');
              if (source) moveTab(source, tab.session.fileSessionId);
            }} onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setTabMenu({ tabId: tab.session.fileSessionId, x: event.clientX, y: event.clientY });
            }}>
              <button id={`tab-${tab.session.fileSessionId}`} className="inline-tab-main" role="tab" aria-selected={isActive} aria-controls="editor-panel" tabIndex={isActive ? 0 : -1} onKeyDown={(event) => handleTabKeyDown(event, tab.session.fileSessionId)} onClick={() => setActiveTab(tab.session.fileSessionId)}>
                <FileTypeIcon language={getLanguage(tab.session.meta.name)} />
                <span>{tabLabel(tab, tabs)}</span>
                {tab.status === 'dirty' && <i className="dirty-dot" title="未保存" />}
              </button>
              <button className={`inline-tab-pin ${tab.pinned ? 'active' : ''}`} onClick={(event) => { event.stopPropagation(); togglePinTab(tab.session.fileSessionId); }} aria-label={tab.pinned ? `取消固定 ${tab.session.meta.name}` : `固定 ${tab.session.meta.name}`} title={tab.pinned ? '取消固定' : '固定文件'}><Icon name="pin" size={11} /></button>
              <button className="inline-tab-close" disabled={tab.pinned} onClick={() => closeWithGuard([tab.session.fileSessionId], () => closeTab(tab.session.fileSessionId))} aria-label={`关闭 ${tab.session.meta.name}`} title={tab.pinned ? '固定文件不可关闭' : '关闭文件'}><Icon name="x" size={12} /></button>
            </div>;
          }) : <span className="current-file">文档编辑器</span>}
        </div>
        {tabs.length > 3 && <details ref={tabOverflowRef} className="tab-overflow" onClick={(event) => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}>
          <summary className="icon-button" aria-label="查看全部文件"><Icon name="more" size={16} /></summary>
          <div>{tabs.map((tab) => <button key={tab.session.fileSessionId} onClick={() => { setActiveTab(tab.session.fileSessionId); (document.querySelector('.tab-overflow') as HTMLDetailsElement)?.removeAttribute('open'); }}>{tabLabel(tab, tabs)}</button>)}</div>
        </details>}
        <div className="editor-actions">
          <button className="icon-button mobile-optional" onClick={() => setOverlay('quick-open')} aria-label="快速打开文件" title="快速打开 (Ctrl+P)"><Icon name="fileSearch" size={16} /></button>
          {activeTab && <>
            <button className="icon-button" onClick={() => setFindOpen(true)} aria-label="查找与替换" title="查找与替换 (Ctrl+F)"><Icon name="search" size={16} /></button>
            <button className={`icon-button mobile-optional ${wordWrap ? 'active' : ''}`} onClick={() => setWordWrap(!wordWrap)} aria-label="自动换行" title="自动换行"><Icon name="wrap" size={17} /></button>
            {isMarkdown && <button className={`icon-button ${previewMode !== 'off' ? 'active' : ''}`} onClick={() => setPreviewMode(previewMode === 'off' ? 'split' : previewMode === 'split' ? 'preview' : 'off')} aria-label="Markdown 预览" title="Markdown 预览" aria-pressed={previewMode !== 'off'}><Icon name={previewMode === 'preview' ? 'eye' : 'columns'} size={17} /></button>}
            <details ref={mobileEditRef} className="editor-more-menu mobile-edit-menu" onClick={(event) => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}>
              <summary className="icon-button" aria-label="手机编辑操作" title="编辑操作"><Icon name="edit" size={16} /></summary>
              <div>
                <div className="menu-group-label">历史</div>
                <button onClick={() => adapter.undo()}><Icon name="undo" size={15} />撤销</button>
                <button onClick={() => adapter.redo()}><Icon name="redo" size={15} />重做</button>
                <div className="menu-group-label">行操作</div>
                <button onClick={() => adapter.duplicateLine()}><Icon name="copy" size={15} />复制行</button>
                <button onClick={() => adapter.cutLine()}><Icon name="copy" size={15} />剪切行</button>
                <button onClick={() => adapter.clearLine()}><Icon name="x" size={15} />清空行</button>
                <button onClick={() => adapter.deleteLine()}><Icon name="trash" size={15} />删除行</button>
                <div className="menu-group-label">格式</div>
                <button onClick={() => adapter.uppercaseSelection()}><Icon name="arrowUp" size={15} />转为大写</button>
                <button onClick={() => adapter.lowercaseSelection()}><Icon name="arrowDown" size={15} />转为小写</button>
                <button onClick={() => adapter.indentMore()}><Icon name="chevron" size={15} />增加缩进</button>
                <button onClick={() => adapter.indentLess()}><Icon name="arrowLeft" size={15} />减少缩进</button>
                <button onClick={() => adapter.toggleComment()}><Icon name="code" size={15} />切换注释</button>
              </div>
            </details>
            <details ref={moreMenuRef} className="editor-more-menu" onClick={(event) => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}>
              <summary className="icon-button" aria-label="更多文件操作"><Icon name="more" size={17} /></summary>
              <div>
                <div className="menu-group-label">文件</div>
                <button onClick={() => { void saveCopy(); }}><Icon name="copy" size={15} />另存为副本</button>
                <button onClick={downloadCurrent}><Icon name="download" size={15} />下载文件</button>
                <button onClick={() => setOverlay('file-info')}><Icon name="info" size={15} />文件信息</button>
                <div className="menu-group-label">工作区</div>
                <button onClick={() => setOverlay('recovery')}><Icon name="clock" size={15} />恢复中心</button>
                <button onClick={() => setOverlay('updates')}><Icon name="download" size={15} />检查更新</button>
                <button disabled={!recentlyClosed.length} onClick={() => { void reopenClosedTab(); }}><Icon name="refresh" size={15} />重开最近关闭</button>
                <div className="menu-group-label">导航</div>
                <button onClick={() => setGotoOpen(true)}><Icon name="arrowDown" size={15} />跳转到行列</button>
                <details className="editor-menu-subgroup">
                  <summary><Icon name="code" size={15} />行编辑与格式<Icon name="chevron" className="menu-subgroup-chevron" size={14} /></summary>
                  <div>
                    <button onClick={() => adapter.duplicateLine()}><Icon name="copy" size={15} />复制当前行</button>
                    <button onClick={() => adapter.deleteLine()}><Icon name="trash" size={15} />删除当前行</button>
                    <button onClick={() => adapter.moveLineUp()}><Icon name="arrowUp" size={15} />上移当前行</button>
                    <button onClick={() => adapter.moveLineDown()}><Icon name="arrowDown" size={15} />下移当前行</button>
                    <button onClick={() => adapter.trimTrailingWhitespace()}><Icon name="wrap" size={15} />删除行尾空格</button>
                    <button onClick={() => adapter.toggleComment()}><Icon name="code" size={15} />切换注释</button>
                    <button onClick={() => adapter.cutLine()}><Icon name="copy" size={15} />剪切当前行</button>
                    <button onClick={() => adapter.clearLine()}><Icon name="x" size={15} />清空当前行</button>
                    <button onClick={() => adapter.uppercaseSelection()}><Icon name="arrowUp" size={15} />转为大写</button>
                    <button onClick={() => adapter.lowercaseSelection()}><Icon name="arrowDown" size={15} />转为小写</button>
                    <button onClick={() => adapter.indentMore()}><Icon name="chevron" size={15} />增加缩进</button>
                    <button onClick={() => adapter.indentLess()}><Icon name="arrowLeft" size={15} />减少缩进</button>
                  </div>
                </details>
                <div className="menu-group-label mobile-only">应用</div>
                <button className="mobile-only" onClick={() => setOverlay('new-file')}><Icon name="filePlus" size={15} />新建文件</button>
                <button className="mobile-only" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />切换主题</button>
                <button className="mobile-only" onClick={() => setOverlay('settings')}><Icon name="settings" size={15} />编辑器设置</button>
              </div>
            </details>
          </>}
          <button className="icon-button desktop-secondary" onClick={() => setOverlay('new-file')} aria-label="新建文件" title="新建文件"><Icon name="plus" size={16} /></button>
          <button className="icon-button desktop-secondary" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="切换主题" title="切换主题"><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} /></button>
          <button className="icon-button desktop-secondary" onClick={() => setOverlay('settings')} aria-label="打开设置" title="编辑器设置"><Icon name="settings" size={16} /></button>
          {activeTab && <button className="button save-button" onClick={() => saveTab(activeTab.session.fileSessionId)} disabled={activeTab.status !== 'dirty'}>
            <Icon name="save" size={15} />
            <span>{activeTab.status === 'saving' ? '保存中…' : '保存'}</span>
            <kbd>Ctrl S</kbd>
          </button>}
        </div>
      </div>
      {activeTab ? <>
        <div className="editor-notices">
          {activeTab.status === 'recovery-required' && !dismissedNotices.has(`${activeTab.session.fileSessionId}:recovery`) && (
            <div className="notice info"><Icon name="refresh" size={16} /><div><strong>检测到未恢复草稿</strong><span>这是上次编辑留下的内容，请确认是否恢复。</span></div><button onClick={() => useWorkspace.setState((state) => ({ tabs: state.tabs.map((tab) => tab.session.fileSessionId === activeTab.session.fileSessionId ? { ...tab, status: 'dirty' } : tab) }))}>恢复草稿</button><button onClick={() => saveDraft(activeTab.session.fileSessionId, activeTab.draftContent)}>保存草稿</button><button className="notice-dismiss" onClick={() => dismissNotice(activeTab.session.fileSessionId, 'recovery')} aria-label="关闭草稿恢复提示" title="关闭提示，不删除草稿"><Icon name="x" size={14} /></button></div>
          )}
          {activeTab.status === 'degraded-large-file' && (
            <div className="notice info"><Icon name="alert" size={16} /><div><strong>大文件安全模式</strong><span>已降低高亮和编辑成本，建议使用分块查看。</span></div></div>
          )}
          {activeTab.status === 'draft-error' && (
            <div className="notice error"><Icon name="alert" size={16} /><div><strong>草稿保存失败</strong><span>{activeTab.error || '草稿暂未保存，请重试'}</span></div><button onClick={() => saveDraft(activeTab.session.fileSessionId, activeTab.draftContent)}>重试</button></div>
          )}
          {activeTab.session.meta.mode === 'viewer' && (
            <div className="notice info"><Icon name="info" size={16} /><div><strong>大文件只读预览</strong><span>文件超过安全编辑阈值，未加载完整正文；可使用分块读取或下载。</span></div></div>
          )}
          {activeTab.status === 'read-only' && activeTab.session.meta.mode !== 'viewer' && (
            <div className="notice info"><Icon name="lock" size={16} /><div><strong>你没有此文件的写入权限</strong><span>内容可正常查看，修改请使用副本。</span></div><button onClick={() => void saveCopy()}>另存为副本</button></div>
          )}
          {activeTab.status === 'save-error' && (
            <div className="notice error"><Icon name="alert" size={16} /><div><strong>保存失败</strong><span>{activeTab.error || '未知错误'}</span></div><button onClick={() => saveTab(activeTab.session.fileSessionId)}>重试保存</button></div>
          )}
          {activeTab.status === 'revision-conflict' && (
            <div className="notice warning"><Icon name="alert" size={16} /><div><strong>文件已被外部修改</strong><span>NAS 上的文件已更新，你的工作副本也包含修改。</span></div><button onClick={() => setOverlay('conflict')}>比较差异</button></div>
          )}
        </div>
        <div className={`editor-content ${previewMode === 'preview' ? 'preview-only' : ''}`} role="tabpanel" id="editor-panel" aria-labelledby={`tab-${activeTab.session.fileSessionId}`}>
          <div ref={containerRef} className={`code-editor-shell ${!lineNumbers ? 'no-line-numbers' : ''}`} onTouchStart={handleEditorTouchStart} onTouchMove={handleEditorTouchMove} onTouchEnd={clearLongPress} onTouchCancel={clearLongPress} onContextMenu={(event) => {
            if (window.matchMedia('(pointer:coarse)').matches && selectionInfo && selectionInfo.from !== selectionInfo.to) event.preventDefault();
          }}>
            {findOpen && <FindReplacePanel adapter={adapter} onClose={() => setFindOpen(false)} readOnly={Boolean(activeTab && (activeTab.status === 'read-only' || activeTab.session.meta.mode === 'viewer'))} />}
            {gotoOpen && <GotoLinePanel adapter={adapter} onClose={() => setGotoOpen(false)} />}
            {selectionInfo && selectionInfo.from !== selectionInfo.to && containerRef.current && (['start', 'end'] as const).map((side) => {
              const point = side === 'start' ? selectionInfo.start : selectionInfo.end;
              if (!point.visible) return null;
              const rect = containerRef.current!.getBoundingClientRect();
              return <button type="button" key={side} className={`selection-handle ${side}`} style={{ left: point.x - rect.left - 10, top: point.y - rect.top - 2 }} aria-label={side === 'start' ? '选区开始手柄' : '选区结束手柄'} onPointerDown={(event) => handleSelectionPointer(side, event, 'down')} onPointerMove={(event) => handleSelectionPointer(side, event, 'move')} onPointerUp={(event) => handleSelectionPointer(side, event, 'up')} onPointerCancel={(event) => handleSelectionPointer(side, event, 'up')} />;
            })}
          </div>
          {isMarkdown && previewMode !== 'off' && <aside className={`preview-pane ${previewMode === 'preview' ? 'preview-full' : ''}`} aria-label="Markdown 预览">
            <div className="preview-heading"><span>{previewMode === 'preview' ? '预览' : '源码＋预览'}</span><button onClick={() => setPreviewMode('off')}>关闭预览</button></div>
            <MarkdownPreview content={activeTab.draftContent} />
          </aside>}
        </div>
      </> : <section className="empty-workspace">
        <div className="empty-illustration"><Icon name="file" size={34} /><span><Icon name="code" size={18} /></span></div>
        <h1>从文件开始</h1>
        <p>打开一个文本、代码或 Markdown 文件。<br />保存、版本冲突与草稿状态会在这里同步显示。</p>
        <div className="empty-actions">
          <button className="button primary" onClick={() => setOverlay('quick-open')}><Icon name="search" size={16} />打开文件</button>
          <button className="button secondary" onClick={async () => {
            try {
              const path = await pickAuthorizedDirectory();
              await resolveRoot(path, 'picker');
            } catch (err) {
              setError(String(err));
            }
          }}><Icon name="shield" size={16} />选择授权目录</button>
        </div>
        <div className="empty-shortcuts">
          <span><kbd>Ctrl</kbd><kbd>P</kbd> 快速打开</span>
          <span><kbd>Ctrl</kbd><kbd>S</kbd> 保存文件</span>
        </div>
      </section>}
      {closePrompt && <Modal title="关闭文件" subtitle={`${closePromptCount} 个文件有未保存修改`} onClose={() => setClosePrompt(null)} size="small" footer={<><button className="button secondary" onClick={() => setClosePrompt(null)}>取消</button><button className="button secondary" onClick={() => { closePrompt.action(); setClosePrompt(null); setTabMenu(null); }}>保留草稿并关闭</button><button className="button primary" onClick={() => void saveAndClose()}>保存并关闭</button></>}>
        <p className="exit-confirm-copy">未保存的内容会保留在草稿和最近关闭历史中，不会因为关闭标签被直接删除。</p>
      </Modal>}
      {tabMenu && menuTab && <div className="context-menu-layer" onMouseDown={() => setTabMenu(null)}>
        <div className="context-menu tab-context-menu" style={{ left: Math.min(tabMenu.x, window.innerWidth - 210), top: Math.min(tabMenu.y, window.innerHeight - 300) }} onMouseDown={(event) => event.stopPropagation()}>
          <button onClick={() => { togglePinTab(menuTab.session.fileSessionId); setTabMenu(null); }}><Icon name="pin" size={14} />{menuTab.pinned ? '取消固定' : '固定文件'}</button>
          {menuTab.status === 'dirty' && <button onClick={() => { void saveTab(menuTab.session.fileSessionId); setTabMenu(null); }}><Icon name="save" size={14} />保存文件</button>}
          <button onClick={() => closeWithGuard([menuTab.session.fileSessionId], () => closeTab(menuTab.session.fileSessionId))}><Icon name="x" size={14} />关闭当前</button>
          <button onClick={() => closeWithGuard(tabs.filter((tab) => tab.session.fileSessionId !== menuTab.session.fileSessionId).map((tab) => tab.session.fileSessionId), () => closeOtherTabs(menuTab.session.fileSessionId))}><Icon name="x" size={14} />关闭其他</button>
          <button onClick={() => closeWithGuard(tabs.slice(0, tabs.findIndex((tab) => tab.session.fileSessionId === menuTab.session.fileSessionId)).map((tab) => tab.session.fileSessionId), () => closeTabsToLeft(menuTab.session.fileSessionId))}><Icon name="arrowLeft" size={14} />关闭左侧</button>
          <button onClick={() => closeWithGuard(tabs.slice(tabs.findIndex((tab) => tab.session.fileSessionId === menuTab.session.fileSessionId) + 1).map((tab) => tab.session.fileSessionId), () => closeTabsToRight(menuTab.session.fileSessionId))}><Icon name="chevron" size={14} />关闭右侧</button>
          <button onClick={() => closeWithGuard(tabs.map((tab) => tab.session.fileSessionId), closeAllTabs)}><Icon name="trash" size={14} />关闭全部</button>
          <button onClick={() => void copyTabPath()}><Icon name="copy" size={14} />复制完整路径</button>
          <button onClick={() => { setOverlay('file-info'); setTabMenu(null); }}><Icon name="info" size={14} />文件信息</button>
        </div>
      </div>}
    </section>
  );
}

function tabLabel(tab: FileTab, tabs: FileTab[]): string {
  const duplicates = tabs.filter((item) => item.session.meta.name === tab.session.meta.name).length > 1;
  if (!duplicates) return tab.session.meta.name;
  const path = tab.session.path;
  const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '根目录';
  return `${tab.session.meta.name} · ${parent}`;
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
