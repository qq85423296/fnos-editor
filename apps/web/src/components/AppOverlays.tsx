import { useEffect, useState } from 'react';
import { useWorkspace, hasUnsavedChanges } from '../stores/workspace';
import { Modal } from './Modal';
import { FileTypeIcon, Icon } from './Icon';
import { createFileSession, listDrafts, deleteDraftByPath, listRecoveries, restoreRecovery, checkUpdates, getSessionStatus, applySelfUpdate, triggerSelfUpdateRestart, prepareRootVariant, getSelfUpdateStatus, getCapabilities } from '../api/client';
import { closeHostApp } from '../fnos/bridge';
import type { FileSession, RecoveryItem, SaveRecovery, UpdateCheckResult } from '../types';
import { APP_VERSION, STORE_BUILD } from '../version';

export function AppOverlays() {
  const { overlay } = useWorkspace();
  if (overlay === 'quick-open') return <QuickOpen />;
  if (overlay === 'commands') return <QuickOpen commands />;
  if (overlay === 'settings') return <SettingsPanel />;
  if (overlay === 'updates') return <UpdatePanel />;
  if (overlay === 'new-file') return <NewEntryPanel initialType="file" />;
  if (overlay === 'new-folder') return <NewEntryPanel initialType="folder" />;
  if (overlay === 'file-info') return <FileInfoPanel />;
  if (overlay === 'conflict') return <ConflictPanel />;
  if (overlay === 'recovery') return <RecoveryPanel />;
  if (overlay === 'exit-confirm') return <ExitConfirmPanel />;
  return null;
}

function fuzzyMatch(query: string, text: string): boolean {
  const needle = query.toLowerCase();
  const haystack = text.toLowerCase();
  let index = 0;
  for (const char of needle) {
    index = haystack.indexOf(char, index);
    if (index < 0) return false;
    index += 1;
  }
  return true;
}

interface QuickItem {
  id: string;
  title: string;
  detail: string;
  kind: string;
  action: () => void | Promise<void>;
  keepOpen?: boolean;
}

function QuickOpen({ commands = false }: { commands?: boolean }) {
  const { roots, entries, currentRootId, selectRoot, loadEntries, openFile, setOverlay, tabs, activeTabId, saveTab, closeAllTabs, theme, setTheme } = useWorkspace();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const items: QuickItem[] = commands ? [
    { id: 'save', title: '保存当前文件', detail: activeTabId ? '保存当前活动文件' : '当前没有打开文件', kind: 'command', action: () => activeTabId ? saveTab(activeTabId) : undefined },
    { id: 'new', title: '新建文本文件', detail: '在当前授权目录创建文件', kind: 'command', action: () => setOverlay('new-file') },
    { id: 'settings', title: '打开编辑器设置', detail: '主题、字号、换行和缩进', kind: 'command', action: () => setOverlay('settings') },
    { id: 'theme', title: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题', detail: '保存主题偏好', kind: 'command', action: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
    { id: 'close-all', title: '关闭全部文件', detail: '关闭当前工作区的全部 Tab', kind: 'command', action: () => {
      if (tabs.some(hasUnsavedChanges) && !window.confirm('有未保存的文件，确定关闭全部吗？')) return;
      closeAllTabs();
    } },
  ].filter((item) => fuzzyMatch(query, `${item.title} ${item.detail}`)) : [
    ...(!query ? tabs.map((tab) => ({
      id: `recent:${tab.session.fileSessionId}`,
      title: tab.session.meta.name,
      detail: `最近打开 · ${tab.session.meta.displayPath}`,
      kind: 'recent',
      action: () => openFile(tab.session.rootId, tab.session.path),
    })) : []),
    ...(currentRootId
      ? entries.filter((entry) => fuzzyMatch(query, `${entry.name} ${entry.path}`)).map((entry) => ({
          id: entry.path,
          title: entry.name,
          detail: entry.path,
          kind: entry.kind,
          action: () => entry.kind === 'directory' ? loadEntries(currentRootId, entry.path) : openFile(currentRootId, entry.path),
          keepOpen: entry.kind === 'directory',
        }))
      : roots.map((root) => ({
          id: root.rootId,
          title: root.displayName,
          detail: root.displayPath,
          kind: root.kind,
          action: () => selectRoot(root.rootId),
        }))),
  ].filter((item) => commands || !query || item.kind !== 'recent' || fuzzyMatch(query, `${item.title} ${item.detail}`));

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, items.length - 1)));
  }, [query, items.length]);

  const runItem = async (item: QuickItem) => {
    await item.action();
    if (!item.keepOpen) setOverlay(null);
    else setQuery('');
  };

  return <Modal title={commands ? '命令面板' : '快速打开'} onClose={() => setOverlay(null)} size="palette">
    <div className="palette-search"><Icon name="search" size={19} /><input data-autofocus value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} onKeyDown={(event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => Math.min(Math.max(0, items.length - 1), index + 1)); }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => Math.max(0, index - 1)); }
      if (event.key === 'Home') { event.preventDefault(); setActiveIndex(0); }
      if (event.key === 'End') { event.preventDefault(); setActiveIndex(Math.max(0, items.length - 1)); }
      if (event.key === 'Enter' && items[activeIndex]) { event.preventDefault(); void runItem(items[activeIndex]); }
      if (event.key === 'Escape') { event.preventDefault(); setOverlay(null); }
    }} placeholder={commands ? '输入命令…' : '搜索文件、目录或最近打开…'} aria-label={commands ? '输入命令' : '搜索当前文件与目录'} /><kbd>ESC</kbd></div>
    <div className="palette-results" role="listbox" aria-label={commands ? '命令结果' : '文件结果'}>
      {items.map((item, index) => <button key={item.id} role="option" aria-selected={index === activeIndex} className={index === activeIndex ? 'active' : ''} onClick={() => void runItem(item)}>
        <FileTypeIcon language={item.title.split('.').pop() ?? 'text'} />
        <span><strong>{item.title}</strong><small>{item.detail || '当前目录'}</small></span>
      </button>)}
      {!items.length && <div className="palette-empty"><Icon name="search" size={22} /><strong>没有匹配结果</strong><span>请调整关键词，或先选择授权目录。</span></div>}
    </div>
  </Modal>;
}

function ExitConfirmPanel() {
  const { tabs, setOverlay, saveTab, setError } = useWorkspace();
  const unsaved = tabs.filter(hasUnsavedChanges);
  const close = async () => {
    try {
      await closeHostApp();
    } catch (err) {
      setError(String(err));
    }
  };
  const saveAndClose = async () => {
    for (const tab of unsaved) await saveTab(tab.session.fileSessionId);
    if (useWorkspace.getState().tabs.some(hasUnsavedChanges)) {
      setError('部分文件保存失败，请处理后再关闭');
      return;
    }
    await close();
  };
  return <Modal title="关闭前确认" subtitle={unsaved.length ? `${unsaved.length} 个文件有未保存修改` : '没有未保存修改'} onClose={() => setOverlay(null)} size="small" footer={<><button className="button secondary" onClick={() => setOverlay(null)}>取消</button><button className="button secondary" onClick={() => void close()}>保留草稿并关闭</button><button className="button primary" onClick={() => void saveAndClose()}>保存并关闭</button></>}>
    <p className="exit-confirm-copy">{unsaved.length ? '请选择保存后关闭，或保留草稿后关闭。草稿不会因为这个选择被删除。' : '可以直接关闭应用。'}</p>
  </Modal>;
}

function SettingsPanel() {
  const { setOverlay, theme, setTheme, fontSize, setFontSize, wordWrap, setWordWrap, lineNumbers, setLineNumbers, showWhitespace, setShowWhitespace, indentSize, setIndentSize, rootMode, setRootMode, capabilities } = useWorkspace();
  const isRootRuntime = Boolean(capabilities?.rootMode);
  return <Modal title="编辑器设置" subtitle="设置在当前页面内立即生效" onClose={() => setOverlay(null)} size="drawer">
    <div className="settings-section">
      <div className="setting-row"><div><strong>运行模式</strong><span>{isRootRuntime ? 'Root 增强版：可编辑全部路径（手动安装的增强包）' : '标准版：仅访问 /volN 数据卷内已授权目录'}</span></div><span className="sidebar-version">{isRootRuntime ? 'Root' : '标准'}</span></div>
      {!STORE_BUILD && <Toggle label="Root 兼容模式" description="默认开启：授权目录内的子项可读写，不逐子目录检查 ACL；关闭后恢复 UID 权限检查" checked={rootMode} onChange={() => setRootMode(!rootMode)} />}
      <Toggle label="深色主题" description="跟随当前使用环境调整亮暗界面" checked={theme === 'dark'} onChange={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />
      <div className="setting-row"><div><strong>代码字号</strong><span>只影响代码和行号</span></div><output>{fontSize}px</output></div>
      <input className="font-range" type="range" min="12" max="18" value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} aria-label="代码字号" />
      <div className="setting-row"><div><strong>缩进空格</strong><span>影响 Tab 缩进和状态栏显示</span></div><select value={indentSize} onChange={(event) => setIndentSize(Number(event.target.value))} aria-label="缩进空格"><option value={2}>2 个空格</option><option value={4}>4 个空格</option><option value={8}>8 个空格</option></select></div>
      <Toggle label="自动换行" description="软换行不会修改文件原有换行符" checked={wordWrap} onChange={() => setWordWrap(!wordWrap)} />
      <Toggle label="显示行号" description="大文件安全模式会自动降低高成本能力" checked={lineNumbers} onChange={() => setLineNumbers(!lineNumbers)} />
      <Toggle label="显示空白符" description="空格显示为点，Tab 显示为箭头，便于检查缩进" checked={showWhitespace} onChange={() => setShowWhitespace(!showWhitespace)} />
      <button className="button secondary full-width" onClick={() => { setRootMode(true); setTheme('light'); setFontSize(14); setWordWrap(false); setLineNumbers(true); setShowWhitespace(false); }}>恢复默认设置</button>
    </div>
  </Modal>;
}

function UpdatePanel() {
  const { setOverlay, updateAvailable, capabilities } = useWorkspace();
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(updateAvailable);
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const [applyPhase, setApplyPhase] = useState<'idle' | 'running' | 'restarting'>('idle');
  const [applyMessage, setApplyMessage] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [switchBusy, setSwitchBusy] = useState('');
  const isRootRuntime = Boolean(capabilities?.rootMode);
  useEffect(() => {
    let cancelled = false;
    void getSessionStatus().then((status) => { if (!cancelled) setIsAdmin(Boolean(status.admin)); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const switchToRoot = async () => {
    if (!capabilities?.appName || !window.confirm('切换到 Root 增强模式后应用可以编辑所有路径（包括系统文件）。确定继续？')) return;
    setSwitchBusy('正在下载 Root 增强版安装包…');
    try {
      const pkg = await prepareRootVariant();
      setSwitchBusy('正在通过应用中心安装，请稍候…');
      const resp = await fetch('/app-center/v1/download/task', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageSourceType: 'file', path: pkg.path, appName: capabilities.appName, volumeId: 3 }),
      });
      if (!resp.ok) {
        // Older app-center versions may not expose the download endpoint; guide the user.
        setSwitchBusy('');
        setUpdateError(`Root 包已下载到 ${pkg.path}。请到应用中心 → 手动安装 → 选择该文件完成安装。`);
        return;
      }
      await resp.json();
      setSwitchBusy('已提交安装任务，应用将自动重启进入 Root 模式…');
      // Poll for restart: when capabilities change to rootMode, reload.
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        try {
          const caps = await getCapabilities();
          if (caps.rootMode) {
            window.location.reload();
            return;
          }
        } catch { /* still restarting */ }
      }
      setSwitchBusy('');
      setUpdateError('安装超时：请到应用中心确认 Root 增强版的安装状态');
    } catch (err) {
      setSwitchBusy('');
      setUpdateError(String(err));
    }
  };
  const runUpdateCheck = async () => {
    setUpdateLoading(true);
    setUpdateError('');
    try {
      setUpdateResult(await checkUpdates());
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setUpdateLoading(false);
    }
  };
  const phaseText = (phase: string) => {
    switch (phase) {
      case 'downloading': return '正在下载更新包…';
      case 'verifying': return '正在校验更新包（SHA256／签名／架构）…';
      case 'installing': return '正在安装新版本…';
      case 'restarting': return '正在重启服务…';
      case 'done': return '更新完成';
      case 'failed': return '更新失败';
      default: return phase;
    }
  };
  const waitForRestart = async (previousVersion: string) => {
    setApplyPhase('restarting');
    setApplyMessage('等待服务重启完成…');
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const caps = await getCapabilities();
        if (caps.version !== previousVersion) {
          // Any version change means the update was installed; the metadata
          // cache may have served a slightly older release than expected.
          const installed = caps.version;
          setApplyMessage(`已更新到 ${installed}，正在刷新页面…`);
          try { sessionStorage.setItem('fnos-editor-updated-to', installed); } catch { /* storage unavailable */ }
          await new Promise((resolve) => setTimeout(resolve, 800));
          window.location.reload();
          return;
        }
      } catch {
        // The service is restarting; keep waiting.
      }
    }
    setApplyMessage('服务重启超时，请在应用中心手动启动后刷新页面');
  };
  const runApplyUpdate = async () => {
    if (!updateResult?.available) return;
    setApplyPhase('running');
    setApplyMessage('正在开始更新…');
    setUpdateError('');
    try {
      const started = await applySelfUpdate();
      setApplyMessage(`正在更新到 ${started.version}…`);
      const fmtMB = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
      const fmtSpeed = (bytesPerSecond: number) => `${Math.max(1, Math.round(bytesPerSecond / 1024))}KB/s`;
      let lastBytes = 0;
      let lastTime = Date.now();
      let speed = 0;
      let consecutiveFailures = 0;
      const deadline = Date.now() + 10 * 60_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        let status;
        try {
          status = await getSelfUpdateStatus();
          consecutiveFailures = 0;
        } catch {
          // The backend becomes unreachable while it restarts; tolerate the
          // window instead of surfacing a transport error as a failure.
          consecutiveFailures += 1;
          if (consecutiveFailures >= 3) {
            await waitForRestart(APP_VERSION);
            return;
          }
          continue;
        }
        if (!status.phase || status.phase === 'idle') {
          // A fresh backend state means the service already restarted.
          await waitForRestart(APP_VERSION);
          return;
        }
        if (status.phase === 'downloading' && status.total) {
          const now = Date.now();
          const downloaded = status.downloaded ?? 0;
          if (downloaded > lastBytes && now > lastTime) {
            speed = (downloaded - lastBytes) / ((now - lastTime) / 1000);
            lastBytes = downloaded;
            lastTime = now;
          }
          const percent = Math.min(100, Math.round((downloaded / status.total) * 100));
          const detail = [` ${percent}%（${fmtMB(downloaded)}/${fmtMB(status.total)}`];
          if (speed > 0) detail.push(`，${fmtSpeed(speed)}`);
          setApplyMessage(`正在下载更新包${detail.join('')}）`);
        } else {
          setApplyMessage(phaseText(status.phase) + (status.error ? `：${status.error}` : ''));
        }
        if (status.phase === 'failed') {
          setApplyPhase('idle');
          setUpdateError(status.error || '更新失败');
          return;
        }
        if (status.phase === 'installed') {
          // Prefer the app center's own restart so its status tracking stays
          // consistent (self-managed restarts look "stopped" to the app center).
          setApplyMessage('安装完成，正在通过应用中心重启…');
          let restarted = false;
          try {
            const appName = (await getCapabilities()).appName;
            if (appName) {
              const resp = await fetch('/app-center/v1/restart', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ appName }),
              });
              restarted = resp.ok;
            }
          } catch { /* fall through to the backend trigger */ }
          if (!restarted) {
            try { await triggerSelfUpdateRestart(); } catch { /* helper fallback timer covers this */ }
          }
          await waitForRestart(APP_VERSION);
          return;
        }
        if (status.phase === 'restarting' || status.phase === 'done') {
          await waitForRestart(APP_VERSION);
          return;
        }
      }
      setApplyPhase('idle');
      setUpdateError('更新超时');
    } catch (err) {
      setApplyPhase('idle');
      setUpdateError(String(err));
    }
  };
  const applying = applyPhase !== 'idle';
  return <Modal title="应用更新" subtitle={`当前版本 ${APP_VERSION} · 在线检查与一键更新`} onClose={() => { if (!applying) setOverlay(null); }} size="small">
    <div className="update-standalone">
      <div className="setting-row"><div><strong>当前版本 {APP_VERSION}</strong><span>检查 GitHub 最新版本</span></div><button className="button primary" onClick={() => void runUpdateCheck()} disabled={updateLoading || applying}>{updateLoading ? '检查中…' : '检查更新'}</button></div>
      {updateError && <p className="update-error" role="alert">{updateError}</p>}
      {applying && <div className="update-result"><div className="update-summary"><strong>{applyMessage || '更新进行中…'}</strong></div></div>}
      {updateResult && !applying && <div className="update-result">
        <div className="update-summary"><strong>{updateResult.available ? `发现新版本 ${updateResult.latest.version}` : `当前已是最新版本 ${updateResult.latest.version}`}</strong><span>{updateResult.latest.releasedAt}</span></div>
        {updateResult.available && updateResult.latest.notes.length > 0 && <ul>{updateResult.latest.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
        <div className="update-actions">
          {updateResult.available && isAdmin && updateResult.installSupported && <button className="button primary" onClick={() => void runApplyUpdate()}>立即更新</button>}
          {updateResult.available && !isAdmin && <button className="button primary" disabled title="需要管理员账号执行更新">立即更新</button>}
          {updateResult.available && <a className="button secondary" href={updateResult.latest.changelogUrl} target="_blank" rel="noreferrer">查看更新日志</a>}
          {updateResult.available && updateResult.latest.releaseUrl && <a className="button secondary" href={updateResult.latest.releaseUrl} target="_blank" rel="noreferrer">下载页面</a>}
        </div>
        {updateResult.available && !isAdmin && <small>在线更新需要管理员账号</small>}
        {updateResult.available && <small>{capabilities?.runtime?.onDemand ? '更新完成后自动刷新页面；CGI 按需模式不会启动常驻服务' : '更新完成后应用会自动重启；如未自动启动，请到飞牛应用中心点击启动'}</small>}
      </div>}
      {!STORE_BUILD && !applying && <div className="root-mode-section" style={{ borderTop: '1px solid var(--border)', marginTop: 14, paddingTop: 12 }}>
        <div className="setting-row" style={{ border: 'none', padding: 0 }}>
          <div>
            <strong>运行模式：{isRootRuntime ? 'Root 增强' : '标准'}</strong>
            <span>{isRootRuntime ? '可编辑全部路径，已启用 Root 权限' : '仅可访问 /volN 数据卷内已授权目录'}</span>
          </div>
          {!isRootRuntime && isAdmin && <button className="button secondary" onClick={() => void switchToRoot()} disabled={Boolean(switchBusy)}>切换 Root 模式</button>}
          {!isRootRuntime && !isAdmin && <button className="button secondary" disabled title="需要管理员账号">切换 Root 模式</button>}
        </div>
        {switchBusy && <small style={{ display: 'block', marginTop: 6, color: 'var(--accent)' }}>{switchBusy}</small>}
        {!isRootRuntime && <small style={{ display: 'block', marginTop: 4 }}>切换需下载 Root 增强版安装包并通过应用中心安装，数据与授权完全保留</small>}
      </div>}
    </div>
  </Modal>;
}

function Toggle({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: () => void }) {
  return <div className="setting-row"><div><strong>{label}</strong><span>{description}</span></div><button className={`switch ${checked ? 'checked' : ''}`} role="switch" aria-checked={checked} aria-label={label} onClick={onChange}><span /></button></div>;
}

function NewEntryPanel({ initialType = 'file' }: { initialType?: 'file' | 'folder' }) {
  const { currentRootId, currentPath, newEntryTarget, createFile, createDirectory, setOverlay, setError } = useWorkspace();
  const [entryType, setEntryType] = useState<'file' | 'folder'>(initialType);
  const [name, setName] = useState(initialType === 'folder' ? '新文件夹' : 'untitled.txt');
  const [error, setLocalError] = useState('');
  const targetRootId = newEntryTarget?.rootId ?? currentRootId;
  const targetPath = newEntryTarget?.directoryPath ?? currentPath;
  const submit = async () => {
    if (!targetRootId) {
      setLocalError('请先选择授权目录');
      return;
    }
    if (!name.trim() || /[\\/]/.test(name)) {
      setLocalError('请输入名称，不要包含路径分隔符。');
      return;
    }
    if (entryType === 'file') await createFile(targetRootId, targetPath, name.trim(), '');
    else await createDirectory(targetRootId, targetPath, name.trim());
  };
  return <Modal title={entryType === 'folder' ? '新建文件夹' : '新建文本文件'} subtitle={targetPath ? `当前目录：${targetPath}` : '当前目录：授权根目录'} onClose={() => setOverlay(null)} size="small" footer={<><button className="button secondary" onClick={() => setOverlay(null)}>取消</button><button className="button primary" onClick={submit}><Icon name={entryType === 'folder' ? 'folderPlus' : 'filePlus'} size={16} />{entryType === 'folder' ? '创建文件夹' : '创建文件'}</button></>}>
    <form className="new-file-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="entry-type-switch" role="radiogroup" aria-label="创建类型">
        <button type="button" role="radio" aria-checked={entryType === 'file'} className={entryType === 'file' ? 'active' : ''} onClick={() => { setEntryType('file'); setName('untitled.txt'); setLocalError(''); }}><Icon name="filePlus" size={15} />文本文件</button>
        <button type="button" role="radio" aria-checked={entryType === 'folder'} className={entryType === 'folder' ? 'active' : ''} onClick={() => { setEntryType('folder'); setName('新文件夹'); setLocalError(''); }}><Icon name="folder" size={15} />文件夹</button>
      </div>
      <label>名称<input data-autofocus value={name} onChange={(event) => { setName(event.target.value); setLocalError(''); }} aria-invalid={Boolean(error)} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="field-help">{entryType === 'file' ? '文件按扩展名选择语言模式，创建后立即可编辑。' : '文件夹创建需要当前用户对目标目录的写权限。'}</p>
      {!targetRootId && <button type="button" className="button secondary" onClick={() => setError('请先选择授权目录')}>检查授权目录</button>}
    </form>
  </Modal>;
}

function FileInfoPanel() {
  const { tabs, activeTabId, setOverlay } = useWorkspace();
  const tab = tabs.find((item) => item.session.fileSessionId === activeTabId);
  if (!tab) return null;
  const meta = tab.session.meta;
  return <Modal title="文件信息" subtitle={meta.name} onClose={() => setOverlay(null)} size="small" footer={<button className="button primary" onClick={() => setOverlay(null)}>关闭</button>}>
    <dl className="file-info-list">
      <div><dt>路径</dt><dd>{meta.displayPath}</dd></div>
      <div><dt>大小</dt><dd>{meta.size} B</dd></div>
      <div><dt>修改时间</dt><dd>{meta.modifiedAt}</dd></div>
      <div><dt>revision</dt><dd>{meta.revision}</dd></div>
      <div><dt>编码／换行</dt><dd>{tab.session.format.encoding} · {tab.session.format.eol}</dd></div>
      <div><dt>行数</dt><dd>{tab.draftContent ? tab.draftContent.split('\n').length : 0}</dd></div>
      <div><dt>单词数</dt><dd>{tab.draftContent.trim() ? tab.draftContent.trim().split(/\s+/).length : 0}</dd></div>
      <div><dt>字符数</dt><dd>{tab.draftContent.length}</dd></div>
      <div><dt>权限</dt><dd>{meta.writable ? '可读写' : '只读'}</dd></div>
    </dl>
  </Modal>;
}

function diffLines(before: string, after: string): Array<{ type: 'same' | 'added' | 'removed'; text: string }> {
  const a = before.split('\n');
  const b = after.split('\n');
  const rows: Array<{ type: 'same' | 'added' | 'removed'; text: string }> = [];
  const max = 400;
  if (a.length > max || b.length > max) {
    return [{ type: 'same', text: '文件较大，请使用下载后比较。' }];
  }
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      rows.push({ type: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ type: 'removed', text: a[i] });
      i += 1;
    } else {
      rows.push({ type: 'added', text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) rows.push({ type: 'removed', text: a[i++] });
  while (j < b.length) rows.push({ type: 'added', text: b[j++] });
  return rows;
}

function ConflictPanel() {
  const { tabs, activeTabId, setOverlay, reloadTab, overwriteTab, createFile, setError } = useWorkspace();
  const tab = tabs.find((item) => item.session.fileSessionId === activeTabId);
  const [current, setCurrent] = useState<FileSession | null>(null);
  useEffect(() => {
    if (!tab) return;
    void createFileSession(tab.session.rootId, tab.session.path).then(setCurrent).catch((err) => setError(String(err)));
  }, [tab?.session.fileSessionId]);
  if (!tab) return null;
  const saveCopy = async () => {
    const path = tab.session.path;
    if (!path) {
      setError('请先授权父目录后再另存副本');
      return;
    }
    const slash = path.lastIndexOf('/');
    const directory = slash >= 0 ? path.slice(0, slash) : '';
    const name = path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    const copyName = dot > 0 ? `${name.slice(0, dot)}.local${name.slice(dot)}` : `${name}.local`;
    await createFile(tab.session.rootId, directory, copyName, tab.draftContent);
    setOverlay(null);
  };
  const diff = diffLines(current?.content ?? '', tab.draftContent);
  return <Modal title="文件已被外部修改" subtitle={`${tab.session.meta.name} · 当前 revision ${current?.meta.revision ?? '读取中'}`} onClose={() => setOverlay(null)} size="large" footer={<><button className="button secondary" onClick={saveCopy}>另存为副本</button><span className="footer-spacer" /><button className="button secondary" onClick={() => void reloadTab(tab.session.fileSessionId)}>使用 NAS 版本</button><button className="button danger" disabled={!current} onClick={() => current && void overwriteTab(tab.session.fileSessionId, current.meta.revision)}>明确覆盖</button></>}>
    <div className="conflict-warning"><Icon name="alert" size={20} /><p>NAS 当前文件与工作副本不同。推荐先比较差异，只有确认放弃 NAS 新修改时才选择覆盖。</p></div>
    <div className="diff-grid">
      <div className="diff-column"><header><span>NAS 当前版本</span><strong>{current ? `r${current.meta.revision.slice(-6)}` : '读取中'}</strong></header><div className="diff-lines">{!current ? <div className="diff-loading">正在读取当前文件…</div> : diff.filter((row) => row.type !== 'added').map((row, index) => <div key={index} className={`diff-line ${row.type}`}>{row.text || ' '}</div>)}</div></div>
      <div className="diff-column"><header><span>我的工作副本</span><strong>r{tab.session.meta.revision.slice(-6)}+草稿</strong></header><div className="diff-lines">{diff.filter((row) => row.type !== 'removed').map((row, index) => <div key={index} className={`diff-line ${row.type}`}>{row.text || ' '}</div>)}</div></div>
    </div>
  </Modal>;
}

function RecoveryPanel() {
  const { setOverlay, openFile, setError, setNotice } = useWorkspace();
  const [items, setItems] = useState<RecoveryItem[]>([]);
  const [recoveries, setRecoveries] = useState<SaveRecovery[]>([]);
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try {
      const [draftResponse, recoveryResponse] = await Promise.all([listDrafts(), listRecoveries()]);
      setItems(draftResponse.items);
      setRecoveries(recoveryResponse.items);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);
  return <Modal title="恢复中心" subtitle="仅显示当前账号的草稿和恢复记录" onClose={() => setOverlay(null)} size="drawer">
    <div className="recovery-list">
      {loading && <div className="tree-loading">正在读取恢复记录…</div>}
      {!loading && items.length === 0 && recoveries.length === 0 && <div className="palette-empty"><Icon name="check" size={22} /><strong>暂无待恢复草稿</strong><span>当前账号没有需要恢复的文件。</span></div>}
      {items.map((item) => <div className="recovery-item" key={`${item.rootId}:${item.path}:${item.draft.serverRevision}`}>
        <div><strong>{item.path || '单文件授权文件'}</strong><span>草稿 r{item.draft.serverRevision} · {new Date(item.draft.savedAt).toLocaleString()}</span></div>
        <button className="button primary" onClick={async () => { await openFile(item.rootId, item.path); setOverlay(null); }}>打开并恢复</button>
        <button className="button secondary" onClick={async () => {
          if (!window.confirm('确定删除这份恢复草稿吗？此操作只删除草稿，不删除原文件。')) return;
          try {
            await deleteDraftByPath(item.rootId, item.path);
            setNotice('已删除恢复草稿');
            await load();
          } catch (err) {
            setError(String(err));
          }
        }}>删除草稿</button>
      </div>)}
      {recoveries.length > 0 && <div className="save-recovery-section"><h3>保存恢复</h3>{recoveries.map((item) => <div className="recovery-item" key={item.operationId}>
        <div><strong>{item.targetPath}</strong><span>{item.status} · {new Date(item.updatedAt).toLocaleString()}</span></div>
        <button className="button secondary" onClick={async () => {
          if (!window.confirm('确认恢复该文件吗？将使用保存日志中的备份恢复，请先确认当前文件内容。')) return;
          try {
            await restoreRecovery(item.operationId);
            setNotice('已执行保存恢复');
            await load();
          } catch (err) {
            setError(String(err));
          }
        }}>恢复原文件</button>
      </div>)}</div>}
    </div>
  </Modal>;
}
