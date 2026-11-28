import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import type { useEditorAdapter } from '../editor/useEditorAdapter';

interface FindReplacePanelProps {
  adapter: ReturnType<typeof useEditorAdapter> | null;
  onClose: () => void;
  readOnly: boolean;
}

export function FindReplacePanel({ adapter, onClose, readOnly }: FindReplacePanelProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [replaceExpanded, setReplaceExpanded] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regexp, setRegexp] = useState(false);
  const [selectionOnly, setSelectionOnly] = useState(false);
  const selectionRangeRef = useRef<{ from: number; to: number } | null>(null);
  const [count, setCount] = useState(0);
  const [valid, setValid] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!adapter) return;
      const result = adapter.setSearch({ search: query, replace: replacement, caseSensitive, wholeWord, regexp, selectionOnly });
      setCount(result.count);
      setValid(result.valid);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [adapter, query, replacement, caseSensitive, wholeWord, regexp, selectionOnly]);

  const close = () => {
    adapter?.setSearch({ search: '' });
    onClose();
  };
  const commitSearch = () => adapter?.setSearch({ search: query, replace: replacement, caseSensitive, wholeWord, regexp, selectionOnly, selectionRange: selectionOnly ? selectionRangeRef.current ?? undefined : undefined });
  const next = () => {
    commitSearch();
    adapter?.findNext();
  };
  const previous = () => {
    commitSearch();
    adapter?.findPrevious();
  };
  const replaceCurrent = () => {
    if (readOnly) return;
    commitSearch();
    adapter?.replaceNext();
  };
  const replaceEverything = () => {
    if (readOnly) return;
    if (!window.confirm(`确认替换全部 ${count} 项吗？此操作可通过撤销恢复。`)) return;
    commitSearch();
    adapter?.replaceAll();
  };
  const toggleSelectionOnly = (enabled: boolean) => {
    if (enabled) {
      const info = adapter?.getSelectionInfo();
      selectionRangeRef.current = info ? { from: info.from, to: info.to } : null;
    } else {
      selectionRangeRef.current = null;
    }
    setSelectionOnly(enabled);
  };
  const countLabel = !query ? '' : !valid ? '正则错误' : count > 0 ? `${count} 项匹配` : '无匹配';

  return <section className={`find-replace-panel ${replaceExpanded ? 'is-expanded' : ''}`} role="search" aria-label="查找与替换">
    <header className="find-panel-header"><strong>查找和替换</strong><button type="button" className="icon-button find-close" onClick={close} aria-label="关闭查找替换" title="关闭（Escape）"><Icon name="x" size={16} /></button></header>
    <div className="find-replace-row find-main-row">
      <label htmlFor="find-query">查找：</label>
      <input ref={inputRef} id="find-query" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (event.shiftKey) previous();
          else next();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }} placeholder="输入查找内容" aria-label="查找输入" />
      <span className={`find-count ${!valid ? 'invalid' : ''}`} aria-live="polite">{countLabel}</span>
      <button type="button" className="icon-button" onClick={previous} disabled={!query || !valid} aria-label="上一个匹配" title="上一个（Shift+Enter）"><Icon name="arrowUp" size={16} /></button>
      <button type="button" className="icon-button" onClick={next} disabled={!query || !valid} aria-label="下一个匹配" title="下一个（Enter）"><Icon name="arrowDown" size={16} /></button>
    </div>
    <label className="find-replace-toggle"><input type="checkbox" checked={replaceExpanded} disabled={readOnly} onChange={(event) => setReplaceExpanded(event.target.checked)} aria-label="开启替换" />开启替换</label>
    {readOnly && <span className="readonly-note">只读文件仅支持查找</span>}
    {replaceExpanded && <div className="find-replace-details">
      <div className="find-replace-row replace-row">
        <label htmlFor="replace-value">替换为：</label>
        <input id="replace-value" value={replacement} disabled={readOnly} onChange={(event) => setReplacement(event.target.value)} placeholder="替换为" aria-label="替换输入" />
      </div>
      <div className="find-check-options" aria-label="查找选项">
        <label><input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} aria-label="Aa 区分大小写" />Aa 区分大小写</label>
        <label><input type="checkbox" checked={wholeWord} onChange={(event) => setWholeWord(event.target.checked)} aria-label="全字匹配" />全字匹配</label>
        <label><input type="checkbox" checked={regexp} onChange={(event) => setRegexp(event.target.checked)} aria-label="正则表达式" />.* 正则</label>
        <label><input type="checkbox" checked={selectionOnly} onChange={(event) => toggleSelectionOnly(event.target.checked)} aria-label="选区内查找" />选区内查找</label>
      </div>
      <div className="find-replace-actions"><button type="button" className="button secondary" onClick={replaceCurrent} disabled={!query || !valid || readOnly}>替换</button><button type="button" className="button primary" onClick={replaceEverything} disabled={!query || !valid || readOnly}>全部替换</button></div>
    </div>}
  </section>;
}
