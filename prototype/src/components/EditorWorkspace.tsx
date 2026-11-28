import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { languageLabels } from '../data/fixtures';
import type { EditorTab, ScenarioId, Settings } from '../types';
import { highlight } from '../utils/highlight';
import { MarkdownPreview } from '../utils/markdown';
import { findMatches, replaceMatches } from '../utils/search';
import type { SearchOptions } from '../utils/search';
import { FileTypeIcon, Icon } from './Icon';
import { FindWidget } from './FindWidget';

interface EditorWorkspaceProps {
  tab?: EditorTab;
  scenario: ScenarioId;
  settings: Settings;
  saving: boolean;
  preview: boolean;
  onPreviewChange: (value: boolean) => void;
  onChange: (content: string) => void;
  onSave: () => void;
  onSaveAs: () => void;
  onQuickOpen: () => void;
  onAuthorize: () => void;
  onConflict: () => void;
  onDraft: () => void;
  onRetry: () => void;
  onCancelLoad: () => void;
  onRetrySave: () => void;
  onRetryDraft: () => void;
  onExportDraft: () => void;
  onNotify: (message: string) => void;
  onCursor: (line: number, column: number) => void;
  onSettingsChange: (settings: Settings) => void;
}

export function EditorWorkspace({ tab, scenario, settings, saving, preview, onPreviewChange, onChange, onSave, onSaveAs, onQuickOpen, onAuthorize, onConflict, onDraft, onRetry, onCancelLoad, onRetrySave, onRetryDraft, onExportDraft, onNotify, onCursor, onSettingsChange }: EditorWorkspaceProps) {
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [findOpen, setFindOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [wrappedHeights, setWrappedHeights] = useState<number[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const codeViewportRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLPreElement>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const isReadOnly = Boolean(tab?.readOnly || scenario === 'readonly' || scenario === 'largeFile' || scenario === 'binary');
  const isBlocked = scenario === 'loading' || scenario === 'readError';
  const canReplace = !isReadOnly && !isBlocked && !saving;
  const canSaveAs = !isBlocked && scenario !== 'binary' && !saving;
  const isOffline = scenario === 'offline';
  const lineHeight = Math.round(settings.fontSize * 1.65);
  const lines = useMemo(() => (tab?.draftContent ?? '').split('\n'), [tab?.draftContent]);
  const highlighted = useMemo(() => tab ? highlight(tab.draftContent, tab.language) : '', [tab?.draftContent, tab?.language]);

  useEffect(() => {
    setFindOpen(scenario === 'search');
    setScroll({ top: 0, left: 0 });
    if (moreMenuRef.current) moreMenuRef.current.open = false;
  }, [scenario, tab?.id]);
  useEffect(() => {
    if (textareaRef.current) textareaRef.current.scrollTop = 0;
  }, [tab?.id]);
  useEffect(() => {
    const openFind = () => setFindOpen(true);
    window.addEventListener('editor-find', openFind);
    return () => window.removeEventListener('editor-find', openFind);
  }, []);
  useEffect(() => {
    const element = codeViewportRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setViewportWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [tab?.id, scenario]);
  useLayoutEffect(() => {
    if (!settings.wordWrap || !measureRef.current) {
      setWrappedHeights([]);
      return;
    }
    const heights = Array.from(measureRef.current.children).map((child) => Math.max(lineHeight, Math.round(child.getBoundingClientRect().height)));
    setWrappedHeights(heights);
  }, [settings.wordWrap, settings.fontSize, lineHeight, viewportWidth, lines, tab?.id]);

  if (!tab) return <section className="empty-workspace">
    <div className="empty-illustration"><Icon name="file" size={34} /><span><Icon name="code" size={18} /></span></div>
    <h1>从文件开始</h1>
    <p>打开一个文本、代码或 Markdown 文件。<br />保存、版本冲突与草稿状态会在这里同步显示。</p>
    <div className="empty-actions">
      <button className="button primary" onClick={onQuickOpen}><Icon name="search" size={16} />打开文件</button>
      <button className="button secondary" onClick={onAuthorize}><Icon name="shield" size={16} />选择授权目录</button>
    </div>
    <div className="empty-shortcuts"><span><kbd>Ctrl</kbd><kbd>P</kbd> 快速打开</span><span><kbd>Ctrl</kbd><kbd>S</kbd> 保存文件</span></div>
  </section>;

  const updateCursor = (element: HTMLTextAreaElement) => {
    const before = element.value.slice(0, element.selectionStart);
    const rows = before.split('\n');
    onCursor(rows.length, (rows.at(-1)?.length ?? 0) + 1);
  };
  const navigateMatch = (query: string, index: number, options: SearchOptions) => {
    const element = textareaRef.current;
    if (!element || !query) return;
    const { matches } = findMatches(tab.draftContent, query, options);
    const match = matches[index];
    if (!match) return;
    element.focus();
    element.setSelectionRange(match.start, match.end);
    const line = tab.draftContent.slice(0, match.start).split('\n').length;
    element.scrollTop = Math.max(0, (line - 4) * lineHeight);
    setScroll({ top: element.scrollTop, left: element.scrollLeft });
    updateCursor(element);
  };
  const replaceAll = (query: string, replacement: string, options: SearchOptions, index?: number) => {
    if (!query) return;
    if (!canReplace) {
      onNotify(isBlocked ? '文件尚未成功读取，不能替换或保存' : '只读文件不能替换，请另存为副本');
      return;
    }
    const { matches, error } = findMatches(tab.draftContent, query, options);
    if (error) {
      onNotify(error);
      return;
    }
    const result = replaceMatches(tab.draftContent, matches, replacement, index);
    if (!result.count) return;
    onChange(result.content);
    onNotify(index === undefined ? `已全部替换 ${result.count} 处“${query}”` : `已替换当前匹配“${query}”`);
  };
  const breadcrumb = tab.path.split('/').filter(Boolean);

  return <section className="editor-workspace">
    <div className="file-toolbar">
      <div className="file-breadcrumb" title={tab.path}>
        <FileTypeIcon language={tab.language} />
        {breadcrumb.slice(-3).map((part, index) => <span key={`${part}-${index}`}><span className={index === breadcrumb.slice(-3).length - 1 ? 'current-file' : ''}>{part}</span>{index < breadcrumb.slice(-3).length - 1 && <span className="breadcrumb-separator">/</span>}</span>)}
      </div>
      <div className="editor-actions">
        <button className={`icon-button ${findOpen ? 'active' : ''}`} onClick={() => setFindOpen((value) => !value)} disabled={isBlocked} aria-label="查找与替换" title="查找与替换 (Ctrl+F)"><Icon name="search" size={16} /></button>
        {tab.language === 'markdown' && <button className={`icon-button ${preview ? 'active' : ''}`} onClick={() => onPreviewChange(!preview)} aria-label={preview ? '关闭 Markdown 预览' : '打开 Markdown 预览'} title="Markdown 预览"><Icon name="columns" size={17} /></button>}
        <button className={`icon-button ${settings.wordWrap ? 'active' : ''}`} onClick={() => onSettingsChange({ ...settings, wordWrap: !settings.wordWrap })} aria-label="切换自动换行" title="自动换行"><Icon name="wrap" size={17} /></button>
        <details className="editor-more-menu" ref={moreMenuRef}>
          <summary className="icon-button" aria-label="更多文件操作"><Icon name="more" size={17} /></summary>
          <div>
            <button onClick={() => onSaveAs()} disabled={!canSaveAs} title={canSaveAs ? '另存为副本' : '当前状态没有可另存的已读取文本'}><Icon name="copy" size={15} />另存为副本</button>
            <button onClick={() => onNotify(`已请求下载 ${tab.name}（模拟）`)}><Icon name="download" size={15} />下载文件</button>
            <button onClick={() => onNotify(`${tab.encoding} · ${tab.eol} · ${tab.size} · ${tab.modified}`)}><Icon name="info" size={15} />文件信息</button>
          </div>
        </details>
        <button className="button save-button" onClick={onSave} disabled={!tab.dirty || saving || isReadOnly || isBlocked}>
          <Icon name={isOffline ? 'clock' : 'save'} size={15} />
          <span>{saving ? '保存中…' : isOffline ? '保留草稿' : '保存'}</span>
          {!saving && !isOffline && <kbd>Ctrl S</kbd>}
        </button>
      </div>
    </div>
    <div className={`revision-rail ${scenario === 'conflict' ? 'has-conflict' : ''}`}>
      <span className="revision-base">基线 <strong>r{tab.revision}</strong></span>
      <span className="revision-track" aria-hidden="true">{Array.from({ length: 8 }, (_, index) => <i key={index} />)}</span>
      {scenario === 'conflict' ? <button onClick={onConflict}><Icon name="alert" size={13} />NAS 已到 r{tab.revision + 1}，比较版本</button> : <span className={tab.dirty ? 'working-copy dirty' : 'working-copy'}>{isReadOnly ? '只读快照' : tab.dirty ? '工作副本 · 未保存' : `工作副本 · 已同步`}</span>}
    </div>
    <div className="editor-notices">
      {isOffline && <div className="notice warning"><Icon name="cloudOff" size={16} /><div><strong>连接已断开</strong><span>编辑会保留在草稿中，恢复连接后再保存到 NAS。</span></div></div>}
      {scenario === 'readonly' && <div className="notice info"><Icon name="lock" size={16} /><div><strong>你没有此文件的写入权限</strong><span>内容可正常查看，修改请使用副本。</span></div><button onClick={() => onSaveAs()}>另存为副本</button></div>}
      {scenario === 'largeFile' && <div className="notice info"><Icon name="info" size={16} /><div><strong>大文件安全模式</strong><span>{tab.size} · 只读 · 已加载前 {lines.length} 行（演示截取），语法高亮已关闭。</span></div><button onClick={() => {
        const element = textareaRef.current;
        if (element) {
          element.scrollTop = element.scrollHeight;
          setScroll({ top: element.scrollTop, left: 0 });
        }
      }}>跳转末尾</button></div>}
      {scenario === 'saveError' && <div className="notice error"><Icon name="alert" size={16} /><div><strong>保存失败：磁盘空间不足</strong><span>原文件未被修改，当前草稿已保留。</span><code>request 01J8M4</code></div><button onClick={onRetrySave}>重试保存</button><button onClick={onExportDraft}>导出草稿</button><button onClick={() => onSaveAs()}>另存副本</button></div>}
      {scenario === 'draftSaveError' && <div className="notice warning"><Icon name="cloudOff" size={16} /><div><strong>草稿保存失败</strong><span>仅当前标签持有修改，原文件尚未改变。</span><code>draft-request 01J8M7</code></div><button onClick={onRetryDraft}>重试草稿保存</button><button onClick={onExportDraft}>导出草稿</button></div>}
      {(scenario === 'draft' || scenario === 'draftConflict') && <div className="notice info"><Icon name="clock" size={16} /><div><strong>{scenario === 'draftConflict' ? '草稿与原文件已分叉' : '发现可恢复的草稿'}</strong><span>{scenario === 'draftConflict' ? '原文件已到 r8，恢复前必须比较。' : '今天 11:02 自动保留，关闭提示后仍可从这里恢复。'}</span></div><button onClick={onDraft}>{scenario === 'draftConflict' ? '比较草稿' : '查看草稿'}</button></div>}
    </div>
    <div className={`editor-content ${preview && tab.language === 'markdown' ? 'with-preview' : ''}`}>
      <div className="code-editor-shell">
        {findOpen && !isBlocked && <FindWidget content={tab.draftContent} initialQuery={scenario === 'search' ? 'ports:' : ''} readOnly={!canReplace} onClose={() => setFindOpen(false)} onNavigate={navigateMatch} onReplace={replaceAll} />}
        {scenario === 'loading' ? <div className="editor-skeleton" aria-busy="true" aria-label="正在读取文件">
          {Array.from({ length: 15 }, (_, index) => <div key={index} style={{ width: `${52 + ((index * 17) % 40)}%` }} />)}
          <span>正在从 NAS 读取 {tab.name}…</span>
          <button className="button secondary" onClick={onCancelLoad}>取消读取</button>
        </div> : scenario === 'readError' ? <div className="editor-error-state">
          <Icon name="alert" size={32} />
          <h2>无法读取 {tab.name}</h2>
          <p>NAS 在读取过程中返回了 I/O 错误。<br />原文件尚未打开，也没有进行任何修改。</p>
          <div><button className="button primary" onClick={onRetry}><Icon name="refresh" size={15} />重新读取</button><button className="button secondary" onClick={onAuthorize}>检查目录授权</button></div>
          <code>EIO: input/output error · request 01J8M4</code>
        </div> : scenario === 'binary' ? <div className="editor-error-state">
          <Icon name="file" size={34} />
          <h2>不支持以文本方式编辑二进制文件</h2>
          <p>{tab.name} 含有非文本数据。为避免损坏文件，编辑器不会解码或修改它。</p>
          <div><button className="button primary" onClick={() => onNotify(`已请求下载 ${tab.name}（模拟）`)}><Icon name="download" size={15} />下载原文件</button><button className="button secondary" onClick={onQuickOpen}>打开其他文件</button></div>
          <code>application/octet-stream · {tab.size}</code>
        </div> : <div className={`code-stage ${settings.lineNumbers ? '' : 'no-line-numbers'} ${settings.wordWrap ? 'is-wrapped' : ''}`}>
          {settings.lineNumbers && <div className="line-numbers" aria-hidden="true"><div style={{ transform: `translateY(-${scroll.top}px)`, paddingTop: 16 }}>
            {lines.map((_, index) => <span key={index} style={{ height: settings.wordWrap ? wrappedHeights[index] || lineHeight : lineHeight, lineHeight: `${lineHeight}px` }}>{index + 1}</span>)}
          </div></div>}
          <div className="code-scroll-shell" ref={codeViewportRef}>
            <pre className="code-highlight" aria-hidden="true" style={{
              fontSize: settings.fontSize,
              lineHeight: `${lineHeight}px`,
              transform: `translate(${-scroll.left}px, ${-scroll.top}px)`,
              whiteSpace: settings.wordWrap ? 'pre-wrap' : 'pre',
            }}><code dangerouslySetInnerHTML={{ __html: highlighted + '\n' }} /></pre>
            {settings.wordWrap && <pre ref={measureRef} className="code-highlight code-measure" aria-hidden="true" style={{ fontSize: settings.fontSize, lineHeight: `${lineHeight}px`, whiteSpace: 'pre-wrap' }}>{lines.map((line, index) => <div key={index}>{line || ' '}</div>)}</pre>}
            <textarea
              ref={textareaRef}
              className="code-input"
              value={tab.draftContent}
              readOnly={isReadOnly || saving}
              onChange={(event) => onChange(event.target.value)}
              onScroll={(event) => setScroll({ top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft })}
              onClick={(event) => updateCursor(event.currentTarget)}
              onKeyUp={(event) => updateCursor(event.currentTarget)}
              onSelect={(event) => updateCursor(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.currentTarget.blur();
                  document.querySelector<HTMLButtonElement>('.file-toolbar .icon-button')?.focus();
                  return;
                }
                if (event.key === 'Tab' && !event.shiftKey && !isReadOnly) {
                  event.preventDefault();
                  const element = event.currentTarget;
                  const start = element.selectionStart;
                  const end = element.selectionEnd;
                  const next = `${tab.draftContent.slice(0, start)}  ${tab.draftContent.slice(end)}`;
                  onChange(next);
                  requestAnimationFrame(() => element.setSelectionRange(start + 2, start + 2));
                }
              }}
              style={{
                fontSize: settings.fontSize,
                lineHeight: `${lineHeight}px`,
                whiteSpace: settings.wordWrap ? 'pre-wrap' : 'pre',
              }}
              wrap={settings.wordWrap ? 'soft' : 'off'}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={`编辑 ${tab.name}`}
            />
          </div>
        </div>}
      </div>
      {preview && tab.language === 'markdown' && <aside className="preview-pane" aria-label="Markdown 预览">
        <div className="preview-heading"><span>预览</span><button className="icon-button small" onClick={() => onPreviewChange(false)} aria-label="关闭预览"><Icon name="x" size={14} /></button></div>
        <MarkdownPreview content={tab.draftContent} />
      </aside>}
    </div>
    <div className="language-corner" title="当前语言模式">{languageLabels[tab.language]}</div>
  </section>;
}
