import { useEffect, useMemo, useState } from 'react';
import { defaultSettings, files } from '../data/fixtures';
import type { EditorTab, OverlayId, ScenarioId, Settings } from '../types';
import { FileTypeIcon, Icon } from './Icon';
import { Modal } from './Modal';

interface OverlaysProps {
  overlay: OverlayId;
  scenario: ScenarioId;
  activeTab?: EditorTab;
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  onClose: () => void;
  onScenario: (scenario: ScenarioId) => void;
  onOpenFile: (fileId: string) => void;
  onSave: () => void;
  onAuthorize: (path: string) => void;
  onRestoreDraft: (restore: boolean) => void;
  onConflictAction: (action: 'diff' | 'copy' | 'overwrite') => void;
  onDiffAction: (action: 'nas' | 'mine' | 'copy') => void;
  onCreateFile: (name: string, parent: string) => void;
  onCreateFolder?: (name: string, parent: string) => void;
  newEntryMode?: 'file' | 'folder';
  onCloseTab: (save: boolean) => void;
  onNotify: (message: string) => void;
  onToggleTheme: () => void;
}

function ToggleRow({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: () => void }) {
  return <div className="setting-row"><div><strong>{label}</strong><span>{description}</span></div><button className={`switch ${checked ? 'checked' : ''}`} role="switch" aria-checked={checked} aria-label={label} onClick={onChange}><span /></button></div>;
}

function SettingsPanel({ settings, onSettingsChange, onNotify, onToggleTheme }: Pick<OverlaysProps, 'settings' | 'onSettingsChange' | 'onNotify' | 'onToggleTheme'>) {
  const [tab, setTab] = useState<'editor' | 'files' | 'shortcuts'>('editor');
  return <>
    <div className="settings-tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'editor'} className={tab === 'editor' ? 'active' : ''} onClick={() => setTab('editor')}>编辑器</button>
      <button role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>文件与保存</button>
      <button role="tab" aria-selected={tab === 'shortcuts'} className={tab === 'shortcuts' ? 'active' : ''} onClick={() => setTab('shortcuts')}>快捷键</button>
    </div>
    {tab === 'editor' && <div className="settings-section">
      <ToggleRow label="深色主题" description="在低照度环境中使用蓝灰暗色界面" checked={settings.theme === 'dark'} onChange={onToggleTheme} />
      <div className="setting-row"><div><strong>代码字号</strong><span>仅影响编辑区，不改变界面文字</span></div><output>{settings.fontSize}px</output></div>
      <input className="font-range" type="range" min="12" max="18" step="1" value={settings.fontSize} aria-label="代码字号" onChange={(event) => onSettingsChange({ ...settings, fontSize: Number(event.target.value) })} />
      <ToggleRow label="自动换行" description="在可视区域内软换行，不修改文件换行符" checked={settings.wordWrap} onChange={() => onSettingsChange({ ...settings, wordWrap: !settings.wordWrap })} />
      <ToggleRow label="显示行号" description="显示逻辑行号；大文件模式自动优化" checked={settings.lineNumbers} onChange={() => onSettingsChange({ ...settings, lineNumbers: !settings.lineNumbers })} />
    </div>}
    {tab === 'files' && <div className="settings-section">
      <ToggleRow label="自动保留草稿" description="保存草稿不等于写入原文件" checked={settings.autoDraft} onChange={() => onSettingsChange({ ...settings, autoDraft: !settings.autoDraft })} />
      <ToggleRow label="保留历史版本" description="为普通文本保留有限的本地历史，配额在生产端限制" checked={settings.history} onChange={() => onSettingsChange({ ...settings, history: !settings.history })} />
      <div className="setting-note"><Icon name="info" size={16} /><p>原编码、BOM 和换行符默认保留。转换编码或换行符需要在生产版本中单独确认。</p></div>
      <button className="button secondary full-width" onClick={() => { onSettingsChange(defaultSettings); onNotify('已恢复默认设置（当前页面内）'); }}>恢复默认设置</button>
    </div>}
    {tab === 'shortcuts' && <ShortcutTable compact />}
  </>;
}

function ShortcutTable({ compact = false }: { compact?: boolean }) {
  const rows = [
    ['保存当前文件', 'Ctrl + S', '⌘ + S'],
    ['快速打开', 'Ctrl + P', '⌘ + P'],
    ['查找', 'Ctrl + F', '⌘ + F'],
    ['关闭查找或弹层', 'Esc', 'Esc'],
    ['缩进两个空格', 'Tab', 'Tab'],
    ['关闭当前标签', 'Ctrl + W', '⌘ + W'],
    ['快捷键指南', 'Shift + ?', 'Shift + ?'],
  ];
  return <table className={`shortcut-table ${compact ? 'compact' : ''}`}><thead><tr><th>操作</th><th>Windows / Linux</th><th>macOS</th></tr></thead><tbody>{rows.map((row) => <tr key={row[0]}><td>{row[0]}</td><td><kbd>{row[1]}</kbd></td><td><kbd>{row[2]}</kbd></td></tr>)}</tbody></table>;
}

export function Overlays(props: OverlaysProps) {
  const { overlay, scenario, activeTab, settings, onSettingsChange, onClose, onScenario, onOpenFile, onSave, onAuthorize, onRestoreDraft, onConflictAction, onDiffAction, onCreateFile, onCreateFolder, newEntryMode = 'file', onCloseTab, onNotify, onToggleTheme } = props;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [rootPath, setRootPath] = useState('/我的文件');
  const [newFileName, setNewFileName] = useState('untitled.txt');
  const [newFolderName, setNewFolderName] = useState('新文件夹');
  const [entryType, setEntryType] = useState<'file' | 'folder'>(newEntryMode);
  const [newFileParent, setNewFileParent] = useState('/我的文件');
  const [formError, setFormError] = useState('');
  useEffect(() => {
    if (overlay === 'newFile') {
      setEntryType(newEntryMode);
      setFormError('');
    }
  }, [overlay, newEntryMode]);
  const quickItems = useMemo(() => {
    const fileItems = Object.values(files).filter((file) => !file.large).map((file) => ({
      id: `file-${file.id}`,
      title: file.name,
      detail: file.path,
      icon: <FileTypeIcon language={file.language} />,
      action: () => onOpenFile(file.id),
    }));
    const commands = [
      { id: 'save', title: '保存当前文件', detail: '将当前修改写入 NAS（模拟）', icon: <Icon name="save" size={17} />, action: onSave },
      { id: 'theme', title: '切换亮暗主题', detail: '跟随你的使用环境', icon: <Icon name="sun" size={17} />, action: onToggleTheme },
      { id: 'settings', title: '打开编辑器设置', detail: '字号、换行、草稿与历史', icon: <Icon name="settings" size={17} />, action: () => onScenario('settings') },
      { id: 'shortcuts', title: '查看快捷键指南', detail: '键盘操作与 macOS 对照', icon: <Icon name="keyboard" size={17} />, action: () => onScenario('shortcuts') },
      { id: 'conflict', title: '演示：模拟外部修改', detail: '打开版本冲突与差异比较', icon: <Icon name="compare" size={17} />, action: () => onScenario('conflict') },
    ];
    return [...fileItems, ...commands].filter((item) => `${item.title} ${item.detail}`.toLowerCase().includes(query.toLowerCase()));
  }, [query, onOpenFile, onSave, onNotify, onScenario, onToggleTheme]);
  if (!overlay) return null;

  if (overlay === 'settings') return <Modal title="编辑器设置" subtitle="设置只在当前原型页面内生效" onClose={onClose} size="drawer">
    <SettingsPanel settings={settings} onSettingsChange={onSettingsChange} onNotify={onNotify} onToggleTheme={onToggleTheme} />
  </Modal>;

  if (overlay === 'shortcuts') return <Modal title="快捷键指南" subtitle="保持双手在键盘上完成常用操作" onClose={onClose} size="large" footer={<button className="button primary" onClick={onClose}>开始使用</button>}>
    <ShortcutTable />
    <div className="shortcut-note"><Icon name="info" size={16} /><span>macOS 中将 Ctrl 替换为 ⌘。浏览器或 fnOS 宿主已占用的快捷键需要真机复核。</span></div>
  </Modal>;

  if (overlay === 'authorize') return <Modal title="选择授权目录" subtitle="应用只能访问你明确授权的文件与目录" onClose={onClose} size="medium" footer={<><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" onClick={() => onAuthorize(rootPath)}><Icon name="shield" size={16} />授权并打开</button></>}>
    <div className="authorization-options" role="radiogroup" aria-label="授权目录">
      {[
        ['/我的文件', '个人文件', '读取与写入 · 仅当前用户'],
        ['/共享/开发资料', '团队共享', '按当前用户 ACL 继承权限'],
        ['/外接存储/备份', '外接存储', '连接可用时可访问'],
      ].map(([path, title, detail]) => <label className={`authorization-option ${rootPath === path ? 'selected' : ''}`} key={path}>
        <input type="radio" name="root-path" value={path} checked={rootPath === path} onChange={() => setRootPath(path)} />
        <Icon name="folder" size={22} />
        <span><strong>{title}</strong><code>{path}</code><small>{detail}</small></span>
        <span className="radio-indicator">{rootPath === path && <Icon name="check" size={14} />}</span>
      </label>)}
    </div>
    <div className="permission-summary"><Icon name="lock" size={16} /><p>授权不会提升当前用户自身的文件权限。生产版本会在每次读取和保存前，分别检查应用授权与用户 ACL。</p></div>
  </Modal>;

  if (overlay === 'quickOpen') return <Modal title="快速打开" onClose={onClose} size="palette">
    <div className="palette-search"><Icon name="search" size={19} /><input data-autofocus value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} onKeyDown={(event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => Math.min(index + 1, quickItems.length - 1)); }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => Math.max(index - 1, 0)); }
      if (event.key === 'Enter' && quickItems[activeIndex]) quickItems[activeIndex].action();
    }} placeholder="搜索文件，或输入命令…" aria-label="搜索文件或命令" /><kbd>ESC</kbd></div>
    <div className="palette-results">
      {quickItems.map((item, index) => <button key={item.id} className={index === activeIndex ? 'active' : ''} onMouseEnter={() => setActiveIndex(index)} onClick={item.action}>
        {item.icon}<span><strong>{item.title}</strong><small>{item.detail}</small></span>{index === activeIndex && <kbd>Enter</kbd>}
      </button>)}
      {!quickItems.length && <div className="palette-empty"><Icon name="search" size={22} /><strong>没有匹配结果</strong><span>尝试文件名、目录或“主题”“设置”。</span></div>}
    </div>
    <div className="palette-footer"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span>文件与命令</span></div>
  </Modal>;

  if (overlay === 'draft') return <Modal title={scenario === 'draftConflict' ? '草稿需要比较' : '发现未保存草稿'} subtitle={`README.md · 今天 11:02 自动保留${scenario === 'draftConflict' ? ' · 原文件已到 r8' : ''}`} onClose={onClose} size="medium" footer={<><button className="button ghost danger-text" onClick={() => onRestoreDraft(false)}>放弃草稿</button><span className="footer-spacer" /><button className="button secondary" onClick={onClose}>稍后处理</button><button className="button primary" onClick={() => onRestoreDraft(true)}><Icon name={scenario === 'draftConflict' ? 'compare' : 'clock'} size={16} />{scenario === 'draftConflict' ? '比较并恢复' : '恢复草稿'}</button></>}>
    <div className="draft-metadata"><span>草稿基线 <strong>r7</strong></span><span>当前文件 <strong>{scenario === 'draftConflict' ? 'r8' : 'r7'}</strong></span><span>大小 <strong>1.4 KiB</strong></span></div>
    <div className="draft-diff-preview"><p>## 本次迭代</p><p className="added">+ [ ] 增加冲突比较与草稿恢复</p><p className="added">+ [ ] 验证 GB18030 与 CRLF 保真</p><p>- [ ] 历史版本与差异比较</p></div>
    <div className="setting-note"><Icon name="info" size={16} /><p>{scenario === 'draftConflict' ? '原文件已经变化，不能直接恢复覆盖。必须比较 NAS 当前内容与草稿后，再决定保留哪一边。' : '草稿尚未写入原文件。恢复后仍需你明确保存；如果基线已变化，会先要求比较。'}</p></div>
  </Modal>;

  if (overlay === 'conflict' && activeTab) return <Modal title="文件已被外部修改" subtitle={`${activeTab.name} · 保存前版本检查未通过`} onClose={onClose} size="medium" footer={<><button className="button secondary" onClick={() => onConflictAction('copy')}><Icon name="copy" size={15} />另存为副本</button><span className="footer-spacer" /><button className="button secondary" onClick={() => onConflictAction('diff')}><Icon name="compare" size={16} />比较差异</button><button className="button danger" onClick={() => onConflictAction('overwrite')}>明确覆盖</button></>}>
    <div className="conflict-warning"><Icon name="alert" size={20} /><p>NAS 上的文件已从 r{activeTab.revision} 更新到 r{activeTab.revision + 1}。你的工作副本也包含修改，直接覆盖可能丢失其中一方的内容。</p></div>
    <div className="revision-comparison"><div><span>你打开时</span><strong>r{activeTab.revision}</strong><small>{activeTab.modified}</small></div><Icon name="compare" size={22} /><div><span>NAS 当前</span><strong>r{activeTab.revision + 1}</strong><small>刚刚 · 外部客户端</small></div></div>
    <p className="modal-guidance">推荐先比较差异。只有确认放弃 NAS 上的新修改时，才选择“明确覆盖”。</p>
  </Modal>;

  if (overlay === 'diff' && activeTab) return <Modal title="版本差异" subtitle={scenario === 'draftConflict' ? `${activeTab.name} · NAS r8 对比草稿 r7` : `${activeTab.name} · NAS r${activeTab.revision + 1} 对比工作副本 r${activeTab.revision}+草稿`} onClose={onClose} size="large" footer={<><button className="button secondary" onClick={() => onDiffAction('copy')}><Icon name="copy" size={15} />两边都保留</button><span className="footer-spacer" /><button className="button secondary" onClick={() => onDiffAction('nas')}>使用 NAS 版本</button><button className="button primary" onClick={() => onDiffAction('mine')}>保留我的修改</button></>}>
    {scenario === 'draftConflict' ? <div className="diff-grid">
      <div className="diff-column"><header><span>NAS 当前版本</span><strong>r8</strong></header><pre><span className="diff-context">## 本次迭代</span>{'\n'}<span className="diff-context">- [x] 文件关联与授权目录</span>{'\n'}<span className="diff-added">+ [x] 已验证 GB18030</span>{'\n'}<span className="diff-context">- [ ] 历史版本与差异比较</span></pre></div>
      <div className="diff-column"><header><span>待恢复草稿</span><strong>r7</strong></header><pre><span className="diff-context">## 本次迭代</span>{'\n'}<span className="diff-context">- [x] 文件关联与授权目录</span>{'\n'}<span className="diff-removed">- [ ] 增加冲突比较与草稿恢复</span>{'\n'}<span className="diff-removed">- [ ] 验证 GB18030 与 CRLF 保真</span></pre></div>
    </div> : <div className="diff-grid">
      <div className="diff-column"><header><span>NAS 当前版本</span><strong>r{activeTab.revision + 1}</strong></header><pre><span className="diff-context">  restart: unless-stopped</span>{'\n'}<span className="diff-added">+ ports:</span>{'\n'}<span className="diff-added">+   - "8096:8096"</span>{'\n'}<span className="diff-added">+   - "9000:9000"</span>{'\n'}<span className="diff-context">  environment:</span>{'\n'}<span className="diff-added">+   - TZ=UTC</span></pre></div>
      <div className="diff-column"><header><span>我的工作副本</span><strong>r{activeTab.revision}+草稿</strong></header><pre><span className="diff-context">  restart: unless-stopped</span>{'\n'}<span className="diff-context">  ports:</span>{'\n'}<span className="diff-context">    - "8096:8096"</span>{'\n'}<span className="diff-removed">-   - "8080:8080"</span>{'\n'}<span className="diff-context">  environment:</span>{'\n'}<span className="diff-removed">-   - TZ=Asia/Shanghai</span></pre></div>
    </div>}
    <div className="diff-legend"><span><i className="added-dot" />NAS 新增</span><span><i className="removed-dot" />我的修改</span><span>{scenario === 'draftConflict' ? '2 处差异' : '3 处差异'} · 需要人工确认</span></div>
  </Modal>;

  if (overlay === 'newFile') return <Modal title={entryType === 'folder' ? '新建文件夹' : '新建文本文件'} subtitle={entryType === 'folder' ? '文件夹将在你确认后立即显示在文件树（原型内存中）' : '文件只会在你明确保存后创建'} onClose={onClose} size="small" footer={<><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" onClick={() => {
    if (entryType === 'folder') {
      if (!newFolderName.trim() || /[\\/]/.test(newFolderName)) { setFormError('请输入文件夹名，不要包含路径分隔符。'); return; }
      onCreateFolder?.(newFolderName.trim(), newFileParent);
      return;
    }
    if (!newFileName.trim() || /[\\/]/.test(newFileName)) { setFormError('请输入文件名，不要包含路径分隔符。'); return; }
    onCreateFile(newFileName.trim(), newFileParent);
  }}><Icon name={entryType === 'folder' ? 'folder' : 'filePlus'} size={16} />{entryType === 'folder' ? '创建文件夹' : '创建文件'}</button></>}>
    <form className="new-file-form" onSubmit={(event) => event.preventDefault()}>
      <div className="entry-type-switch" role="radiogroup" aria-label="创建类型">
        <button type="button" role="radio" aria-checked={entryType === 'file'} className={entryType === 'file' ? 'active' : ''} onClick={() => { setEntryType('file'); setFormError(''); }}><Icon name="filePlus" size={15} />文本文件</button>
        <button type="button" role="radio" aria-checked={entryType === 'folder'} className={entryType === 'folder' ? 'active' : ''} onClick={() => { setEntryType('folder'); setFormError(''); }}><Icon name="folder" size={15} />文件夹</button>
      </div>
      <label>保存位置<select value={newFileParent} onChange={(event) => setNewFileParent(event.target.value)}><option>/我的文件</option><option>/我的文件/docker</option><option>/我的文件/文档</option></select></label>
      {entryType === 'file' ? <label>文件名<input data-autofocus value={newFileName} onChange={(event) => { setNewFileName(event.target.value); setFormError(''); }} aria-invalid={Boolean(formError)} /></label> : <label>文件夹名<input data-autofocus value={newFolderName} onChange={(event) => { setNewFolderName(event.target.value); setFormError(''); }} aria-invalid={Boolean(formError)} /></label>}
      {formError && <p className="form-error" role="alert">{formError}</p>}
      <p className="field-help">{entryType === 'folder' ? '生产版本会按当前用户权限在目标目录创建文件夹。' : '将根据扩展名选择语言模式；没有扩展名时使用 Plain Text。'}</p>
    </form>
  </Modal>;

  if (overlay === 'closeConfirm' && activeTab) return <Modal title="关闭未保存的文件？" subtitle={`${activeTab.name} 包含尚未写入 NAS 的修改`} onClose={onClose} size="small" footer={<><button className="button secondary" onClick={onClose}>继续编辑</button><button className="button ghost danger-text" onClick={() => onCloseTab(false)}>不保存关闭</button><button className="button primary" onClick={() => onCloseTab(true)}>保存并关闭</button></>}>
    <div className="setting-note"><Icon name="clock" size={16} /><p>不保存关闭仍会保留本轮草稿。生产版本可以在下次打开时恢复，除非你明确放弃草稿。</p></div>
  </Modal>;

  return null;
}
