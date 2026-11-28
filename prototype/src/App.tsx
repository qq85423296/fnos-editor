import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from './components/Header';
import { FileTree } from './components/FileTree';
import { TabBar } from './components/TabBar';
import { EditorWorkspace } from './components/EditorWorkspace';
import { StatusBar } from './components/StatusBar';
import { Overlays } from './components/Overlays';
import { defaultSettings, files } from './data/fixtures';
import type { EditorTab, FileItem, Language, OverlayId, ScenarioId, Settings, ToastMessage } from './types';
import { Icon } from './components/Icon';

function makeTab(file: FileItem, dirty = false): EditorTab {
  return { ...file, draftContent: file.content, dirty };
}

function initialTabs() {
  return [makeTab(files.compose), makeTab(files.notes)];
}

const draftConflictLocalContent = `${files.notes.content}\n- [ ] 增加冲突比较与草稿恢复\n- [ ] 验证 GB18030 与 CRLF 保真\n`;
const draftConflictNasContent = files.notes.content.replace('- [ ] 历史版本与差异比较', '- [x] 已验证 GB18030');

function languageForName(name: string): Language {
  const lower = name.toLowerCase();
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.conf')) return 'nginx';
  if (lower.endsWith('.log')) return 'log';
  return 'text';
}

export default function App() {
  const [scenario, setScenario] = useState<ScenarioId>('normal');
  const [tabs, setTabs] = useState<EditorTab[]>(initialTabs);
  const [sessionArchive, setSessionArchive] = useState<Record<string, EditorTab>>({});
  const [customFolders, setCustomFolders] = useState<string[]>([]);
  const [activeId, setActiveId] = useState('compose');
  const [closingId, setClosingId] = useState<string>();
  const [overlay, setOverlay] = useState<OverlayId>(null);
  const [newEntryMode, setNewEntryMode] = useState<'file' | 'folder'>('file');
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mobileFilesOpen, setMobileFilesOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage>();
  const [line, setLine] = useState(1);
  const [column, setColumn] = useState(1);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyCounter = useRef(0);
  const activeTab = tabs.find((tab) => tab.id === activeId);
  const closingTab = tabs.find((tab) => tab.id === closingId);
  const recentTabs = useMemo(() => Object.values(sessionArchive).sort((a, b) => Number(b.dirty) - Number(a.dirty)), [sessionArchive]);
  const offline = scenario === 'offline';

  const notify = useCallback((title: string, tone: ToastMessage['tone'] = 'info', detail?: string) => {
    setToast({ id: Date.now(), title, tone, detail });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', settings.theme === 'dark' ? '#111923' : '#f4f7fb');
  }, [settings.theme]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((current) => current?.id === toast.id ? undefined : current), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setSessionArchive((current) => {
      const next = { ...current };
      tabs.forEach((tab) => { next[tab.id] = tab; });
      return next;
    });
  }, [tabs]);

  useEffect(() => {
    if (activeId && !tabs.some((tab) => tab.id === activeId)) setActiveId(tabs[0]?.id ?? '');
  }, [tabs, activeId]);

  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
  }, []);

  const applyScenario = useCallback((next: ScenarioId) => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    setToast(undefined);
    setSessionArchive({});
    setScenario(next);
    setOverlay(null);
    setSaving(false);
    setMobileFilesOpen(false);
    setClosingId(undefined);
    setPreview(next === 'markdown');
    setLine(1);
    setColumn(1);
    const base = initialTabs();
    if (next === 'firstRun') {
      setTabs([]);
      setActiveId('');
      setOverlay('authorize');
    } else if (next === 'empty') {
      setTabs([]);
      setActiveId('');
    } else if (['loading', 'readError', 'readonly', 'search'].includes(next)) {
      setTabs([makeTab(files.compose)]);
      setActiveId('compose');
    } else if (next === 'offline') {
      const dirty = makeTab(files.compose);
      dirty.draftContent += '\n# 离线时的未保存修改\n';
      dirty.dirty = true;
      setTabs([dirty, base[1]]);
      setActiveId('compose');
    } else if (next === 'draft') {
      setTabs([makeTab(files.notes)]);
      setActiveId('notes');
      setOverlay('draft');
    } else if (next === 'conflict') {
      const dirty = makeTab(files.compose);
      dirty.draftContent = dirty.draftContent.replace('"8096:8096"', '"8096:8096"\n      - "8080:8080"');
      dirty.dirty = true;
      setTabs([dirty]);
      setActiveId('compose');
      setOverlay('conflict');
    } else if (next === 'largeFile') {
      setTabs([makeTab(files.log)]);
      setActiveId('log');
    } else if (next === 'saveError') {
      const dirty = makeTab(files.compose);
      dirty.draftContent += '\n# 尚未写入的新配置\n';
      dirty.dirty = true;
      setTabs([dirty]);
      setActiveId('compose');
    } else if (next === 'markdown') {
      setTabs([makeTab(files.notes)]);
      setActiveId('notes');
    } else if (next === 'draftSaveError') {
      const dirty = makeTab(files.compose);
      dirty.draftContent += '\n# 仅存在当前标签的草稿\n';
      dirty.dirty = true;
      setTabs([dirty]);
      setActiveId('compose');
    } else if (next === 'draftConflict') {
      setTabs([makeTab(files.notes)]);
      setActiveId('notes');
      setOverlay('draft');
    } else if (next === 'binary') {
      setTabs([makeTab(files.binary)]);
      setActiveId('binary');
    } else if (next === 'settings') {
      setTabs(base);
      setActiveId('compose');
      setOverlay('settings');
    } else if (next === 'shortcuts') {
      setTabs(base);
      setActiveId('compose');
      setOverlay('shortcuts');
    } else {
      setTabs(base);
      setActiveId('compose');
    }
  }, []);

  const openFile = useCallback((fileId: string) => {
    const archived = sessionArchive[fileId];
    const file = archived || files[fileId];
    if (!file) return;
    setTabs((current) => {
      if (current.some((tab) => tab.id === fileId)) return current;
      return [...current, archived ? { ...archived } : makeTab(file)];
    });
    setActiveId(fileId);
    setScenario(file.large ? 'largeFile' : file.id === 'binary' ? 'binary' : 'normal');
    setPreview(file.language === 'markdown');
    setOverlay(null);
    setMobileFilesOpen(false);
    setLine(1);
    setColumn(1);
  }, [sessionArchive]);

  const canEditActive = Boolean(!saving && activeTab && !activeTab.readOnly && !['readonly', 'largeFile', 'binary', 'loading', 'readError'].includes(scenario));
  const updateContent = (content: string) => {
    if (!activeTab || !canEditActive) return;
    const nextTab = { ...activeTab, draftContent: content, dirty: content !== activeTab.content };
    setSessionArchive((archive) => ({ ...archive, [activeTab.id]: nextTab }));
    setTabs((current) => current.map((tab) => tab.id === activeTab.id ? nextTab : tab));
  };

  const persistActive = useCallback((revisionDelta = 1) => {
    const current = tabs.find((tab) => tab.id === activeId);
    if (!current) return;
    setSaving(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const savedRevision = current.revision + revisionDelta;
      setSessionArchive((archive) => ({ ...archive, [current.id]: { ...current, content: current.draftContent, revision: savedRevision, dirty: false } }));
      setTabs((items) => items.map((tab) => tab.id === current.id ? {
        ...tab,
        content: tab.draftContent,
        revision: tab.revision + revisionDelta,
        dirty: false,
      } : tab));
      setSaving(false);
      notify(`已保存到 NAS · r${current.revision + revisionDelta}`, 'success', current.name);
    }, 650);
  }, [tabs, activeId, notify]);

  const saveActive = useCallback(() => {
    const current = tabs.find((tab) => tab.id === activeId);
    setOverlay(null);
    if (!current) return;
    if (saving) {
      notify('正在保存，请稍候', 'info');
      return;
    }
    if (scenario === 'loading' || scenario === 'readError') {
      notify('文件尚未成功读取，不能保存', 'warning');
      return;
    }
    if (current.readOnly || scenario === 'readonly' || scenario === 'largeFile' || scenario === 'binary') {
      notify('当前文件为只读，请另存为副本', 'warning');
      return;
    }
    if (!current.dirty) {
      notify('没有需要保存的修改', 'info');
      return;
    }
    if (scenario === 'conflict') {
      setOverlay('conflict');
      return;
    }
    if (scenario === 'saveError') {
      notify('保存失败：磁盘空间不足，草稿已保留', 'error');
      return;
    }
    if (scenario === 'offline') {
      notify('已保留离线草稿，尚未写入 NAS', 'warning', '恢复连接后请再次保存');
      return;
    }
    persistActive();
  }, [tabs, activeId, scenario, saving, notify, persistActive]);

  const saveAs = (contentOverride?: string) => {
    if (!activeTab) return;
    if (saving) {
      notify('正在保存，请等待当前操作完成', 'warning');
      return;
    }
    if (scenario === 'loading' || scenario === 'readError' || scenario === 'binary' || activeTab.id === 'binary') {
      notify('当前状态没有可另存的已读取文本内容', 'warning');
      return;
    }
    copyCounter.current += 1;
    const extension = activeTab.name.includes('.') ? activeTab.name.split('.').pop() : 'txt';
    const basename = activeTab.name.replace(/\.[^.]+$/, '');
    const id = `${activeTab.id}-copy-${copyCounter.current}`;
    const copy: EditorTab = {
      ...activeTab,
      id,
      name: `${basename}.local.${extension}`,
      path: `${activeTab.path}.local.${extension}`,
      content: '',
      draftContent: typeof contentOverride === 'string' ? contentOverride : activeTab.draftContent,
      revision: 0,
      readOnly: false,
      large: false,
      dirty: true,
      size: '未保存',
      modified: '刚刚',
    };
    setTabs((current) => [...current, copy]);
    setActiveId(id);
    setScenario('normal');
    setOverlay(null);
    notify('已创建副本，内容尚未保存', 'success', copy.name);
  };

  const removeTab = (id: string) => {
    setTabs((current) => current.filter((tab) => tab.id !== id));
    setOverlay(null);
    setClosingId(undefined);
  };

  const closeTab = (id: string, save = false) => {
    const target = tabs.find((tab) => tab.id === id);
    if (!target) return;
    if (save && saving) {
      setOverlay(null);
      notify('正在保存，请等待完成后再关闭', 'warning');
      return;
    }
    if (save && target.dirty) {
      const blocked = target.readOnly || ['offline', 'saveError', 'conflict', 'loading', 'readError', 'readonly', 'largeFile', 'binary'].includes(scenario);
      if (blocked) {
        setOverlay(null);
        notify('当前状态无法保存，标签仍保持打开', 'warning');
        return;
      }
      setSaving(true);
      saveTimer.current = setTimeout(() => {
        const saved = { ...target, content: target.draftContent, revision: target.revision + 1, dirty: false };
        setSessionArchive((archive) => ({ ...archive, [id]: saved }));
        setSaving(false);
        removeTab(id);
        notify(`已保存并关闭 ${target.name}`, 'success');
      }, 650);
      return;
    }
    removeTab(id);
    if (!save) notify('标签已关闭，可从最近打开恢复草稿', 'info');
  };

  const requestClose = (id: string) => {
    const target = tabs.find((tab) => tab.id === id);
    if (!target) return;
    if (target.dirty) {
      setClosingId(id);
      setOverlay('closeConfirm');
    } else closeTab(id);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      if (overlay) return;
      const target = event.target as HTMLElement | null;
      const isTyping = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      if (command && event.key.toLowerCase() === 's') {
        event.preventDefault();
        saveActive();
      } else if (command && (event.key.toLowerCase() === 'p' || event.key.toLowerCase() === 'k')) {
        event.preventDefault();
        setOverlay('quickOpen');
      } else if (command && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        window.dispatchEvent(new Event('editor-find'));
      } else if (command && event.key.toLowerCase() === 'w') {
        event.preventDefault();
        if (activeId) requestClose(activeId);
      } else if (event.key === '?' && !command && !isTyping) {
        setOverlay('shortcuts');
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (tabs.some((tab) => tab.dirty)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [saveActive, activeId, tabs, overlay]);

  const restoreDraft = (restore: boolean) => {
    if (restore && scenario === 'draftConflict') {
      setOverlay('diff');
      return;
    }
    if (restore) {
      setTabs((current) => current.map((tab) => tab.id === 'notes' ? {
        ...tab,
        draftContent: draftConflictLocalContent,
        dirty: true,
      } : tab));
      setScenario('normal');
      setOverlay(null);
      notify('草稿已恢复，尚未写入 NAS', 'success');
    } else {
      setScenario('normal');
      setOverlay(null);
      notify('草稿已放弃', 'info');
    }
  };

  const conflictAction = (action: 'diff' | 'copy' | 'overwrite') => {
    if (action === 'diff') setOverlay('diff');
    if (action === 'copy') saveAs();
    if (action === 'overwrite') {
      setScenario('normal');
      setOverlay(null);
      persistActive(2);
    }
  };

  const diffAction = (action: 'nas' | 'mine' | 'copy') => {
    if (action === 'copy') {
      saveAs(scenario === 'draftConflict' ? draftConflictLocalContent : undefined);
      return;
    }
    if (scenario === 'draftConflict') {
      if (action === 'mine') {
        setTabs((current) => current.map((tab) => tab.id === 'notes' ? { ...tab, draftContent: draftConflictLocalContent, revision: tab.revision + 1, dirty: true } : tab));
        setScenario('normal');
        setOverlay(null);
        notify('已比较并恢复草稿，尚未写入 NAS', 'success');
      } else {
        setTabs((current) => current.map((tab) => tab.id === 'notes' ? { ...tab, content: draftConflictNasContent, draftContent: draftConflictNasContent, revision: tab.revision + 1, dirty: false } : tab));
        setScenario('normal');
        setOverlay(null);
        notify('已放弃草稿并使用 NAS 当前版本', 'info');
      }
      return;
    }
    if (action === 'mine') {
      setTabs((current) => current.map((tab) => tab.id === activeId ? { ...tab, revision: tab.revision + 1 } : tab));
      setScenario('normal');
      setOverlay(null);
      notify('已更新到最新基线，保存前将再次检查', 'warning');
      return;
    }
    const nasContent = files.compose.content
      .replace('"8096:8096"', '"8096:8096"\n      - "9000:9000"')
      .replace('TZ=Asia/Shanghai', 'TZ=UTC');
    setTabs((current) => current.map((tab) => tab.id === activeId ? { ...tab, content: nasContent, draftContent: nasContent, revision: tab.revision + 1, dirty: false } : tab));
    setScenario('normal');
    setOverlay(null);
    notify('已载入 NAS 当前版本，本地修改已放弃', 'success');
  };

  const exportDraft = () => {
    if (!activeTab) return;
    const blob = new Blob([activeTab.draftContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${activeTab.name}.draft.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
    notify('已生成草稿下载文件', 'success', anchor.download);
  };

  const createFolder = (name: string, parent: string) => {
    const path = `${parent}/${name}`;
    if (customFolders.includes(path)) {
      notify('同名文件夹已存在', 'warning', path);
      return;
    }
    setCustomFolders((current) => [...current, path]);
    setOverlay(null);
    notify('文件夹已创建（原型内存中）', 'success', path);
  };

  return <div className="app-shell">
    <a className="skip-link" href="#main-editor">跳到编辑区</a>
    <Header
      scenario={scenario}
      onScenario={applyScenario}
      offline={offline}
      dark={settings.theme === 'dark'}
      onToggleTheme={() => setSettings((current) => ({ ...current, theme: current.theme === 'dark' ? 'light' : 'dark' }))}
      onQuickOpen={() => setOverlay('quickOpen')}
      onOpenSettings={() => setOverlay('settings')}
      onOpenFiles={() => setMobileFilesOpen(true)}
    />
    <div className="app-body">
      <FileTree
        key={`file-tree-${scenario}`}
        activePath={activeTab?.path}
        mobileOpen={mobileFilesOpen}
        onCloseMobile={() => setMobileFilesOpen(false)}
        onOpenFile={openFile}
        onNewFile={() => { setNewEntryMode('file'); setOverlay('newFile'); }}
        onAuthorize={() => setOverlay('authorize')}
        onNotify={(message) => notify(message)}
        authorizationPending={scenario === 'firstRun'}
        recentTabs={recentTabs}
        extraFolders={customFolders}
        onNewFolder={() => { setNewEntryMode('folder'); setOverlay('newFile'); }}
      />
      <main className="app-main" id="main-editor">
        <TabBar tabs={tabs} activeId={activeId} onActivate={(id) => {
          setActiveId(id);
          const next = tabs.find((tab) => tab.id === id);
          setPreview(next?.language === 'markdown' && next.id === 'notes' && scenario === 'markdown');
          setLine(1);
          setColumn(1);
        }} onClose={requestClose} onNew={() => { setNewEntryMode('file'); setOverlay('newFile'); }} />
        <EditorWorkspace
          tab={activeTab}
          scenario={scenario}
          settings={settings}
          saving={saving}
          preview={preview}
          onPreviewChange={setPreview}
          onChange={updateContent}
          onSave={saveActive}
          onSaveAs={saveAs}
          onQuickOpen={() => setOverlay('quickOpen')}
          onAuthorize={() => setOverlay('authorize')}
          onConflict={() => setOverlay('conflict')}
          onDraft={() => setOverlay('draft')}
          onRetry={() => applyScenario('normal')}
          onCancelLoad={() => applyScenario('empty')}
          onRetrySave={() => { setScenario('normal'); persistActive(); }}
          onRetryDraft={() => { setScenario('normal'); notify('草稿保存已恢复（模拟）', 'success'); }}
          onExportDraft={exportDraft}
          onNotify={(message) => notify(message)}
          onCursor={(nextLine, nextColumn) => { setLine(nextLine); setColumn(nextColumn); }}
          onSettingsChange={setSettings}
        />
      </main>
    </div>
    <StatusBar tab={activeTab} settings={settings} line={line} column={column} offline={offline} readOnly={scenario === 'readonly' || scenario === 'largeFile' || scenario === 'binary' || Boolean(activeTab?.readOnly)} draftFailed={scenario === 'draftSaveError'} saving={saving} onEncoding={() => notify(`${activeTab?.encoding ?? 'UTF-8'} · ${activeTab?.eol ?? 'LF'}：生产版默认保留，转换需单独确认`, 'info')} />
    <Overlays
      overlay={overlay}
      scenario={scenario}
      activeTab={overlay === 'closeConfirm' ? closingTab : activeTab}
      settings={settings}
      onSettingsChange={setSettings}
      onClose={() => { setOverlay(null); setClosingId(undefined); }}
      onScenario={applyScenario}
      onOpenFile={openFile}
      onSave={saveActive}
      onAuthorize={(path) => {
        setTabs(initialTabs());
        setActiveId('compose');
        setScenario('normal');
        setOverlay(null);
        notify(`已授权 ${path}（模拟）`, 'success');
      }}
      onRestoreDraft={restoreDraft}
      onConflictAction={conflictAction}
      onDiffAction={diffAction}
      onCreateFolder={createFolder}
      newEntryMode={newEntryMode}
      onCreateFile={(name, parent) => {
        const id = `new-${Date.now()}`;
        const tab: EditorTab = {
          id,
          name,
          path: `${parent}/${name}`,
          language: languageForName(name),
          content: '',
          draftContent: '',
          encoding: 'UTF-8',
          eol: 'LF',
          revision: 0,
          size: '0 B',
          modified: '刚刚',
          dirty: true,
        };
        setTabs((current) => [...current, tab]);
        setActiveId(id);
        setScenario('normal');
        setOverlay(null);
        notify('文件已创建，输入内容后保存', 'success', name);
      }}
      onCloseTab={(save) => closingId && closeTab(closingId, save)}
      onNotify={(message) => notify(message)}
      onToggleTheme={() => setSettings((current) => ({ ...current, theme: current.theme === 'dark' ? 'light' : 'dark' }))}
    />
    {toast && <div className={`toast toast-${toast.tone}`} role="status" key={toast.id}>
      <span className="toast-icon"><Icon name={toast.tone === 'success' ? 'check' : toast.tone === 'error' || toast.tone === 'warning' ? 'alert' : 'info'} size={17} /></span>
      <div><strong>{toast.title}</strong>{toast.detail && <span>{toast.detail}</span>}</div>
      <button onClick={() => setToast(undefined)} aria-label="关闭通知"><Icon name="x" size={14} /></button>
    </div>}
  </div>;
}
