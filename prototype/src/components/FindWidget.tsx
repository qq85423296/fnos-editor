import { useEffect, useMemo, useRef, useState } from 'react';
import { findMatches } from '../utils/search';
import type { SearchOptions } from '../utils/search';
import { Icon } from './Icon';

interface FindWidgetProps {
  content: string;
  initialQuery?: string;
  readOnly?: boolean;
  onClose: () => void;
  onNavigate: (query: string, index: number, options: SearchOptions) => void;
  onReplace: (query: string, replacement: string, options: SearchOptions, index?: number) => void;
}

export function FindWidget({ content, initialQuery = '', readOnly = false, onClose, onNavigate, onReplace }: FindWidgetProps) {
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [current, setCurrent] = useState(0);
  const [options, setOptions] = useState<SearchOptions>({ caseSensitive: false, wholeWord: false, useRegex: false });
  const inputRef = useRef<HTMLInputElement>(null);
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const { matches, error } = useMemo(() => findMatches(content, query, options), [content, query, options]);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    setCurrent(0);
    setConfirmAll(false);
    if (query && matches.length) navigateRef.current(query, 0, options);
  }, [query, matches.length, options]);
  const goTo = (index: number) => {
    if (!matches.length) return;
    const next = (index + matches.length) % matches.length;
    setCurrent(next);
    onNavigate(query, next, options);
  };
  const toggleOption = (key: keyof SearchOptions) => setOptions((currentOptions) => ({ ...currentOptions, [key]: !currentOptions[key] }));
  return <section className="find-widget" aria-label="查找与替换">
    <div className="find-main-row">
      <button className={`icon-button small ${replaceOpen ? 'active' : ''}`} onClick={() => setReplaceOpen((value) => !value)} disabled={readOnly} aria-label={readOnly ? '只读文件不能替换' : replaceOpen ? '隐藏替换' : '显示替换'} title={readOnly ? '只读文件不能替换' : '替换'}><Icon name="chevron" size={13} className={replaceOpen ? 'tree-chevron open' : 'tree-chevron'} /></button>
      <div className="find-input-wrap">
        <Icon name="search" size={14} />
        <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          if (event.key === 'Enter') goTo(current + (event.shiftKey ? -1 : 1));
        }} placeholder="查找" aria-label="查找文件内容" />
      </div>
      <span className={`match-count ${query && !matches.length ? 'no-match' : ''}`}>{query ? `${matches.length ? current + 1 : 0} / ${matches.length}` : '查找'}</span>
      <button className="icon-button small" onClick={() => goTo(current - 1)} disabled={!matches.length} aria-label="上一个匹配"><Icon name="arrowUp" size={14} /></button>
      <button className="icon-button small" onClick={() => goTo(current + 1)} disabled={!matches.length} aria-label="下一个匹配"><Icon name="arrowDown" size={14} /></button>
      <button className="icon-button small" onClick={onClose} aria-label="关闭查找"><Icon name="x" size={14} /></button>
    </div>
    <div className="find-options" aria-label="查找选项">
      <button aria-pressed={options.caseSensitive} className={options.caseSensitive ? 'active' : ''} onClick={() => toggleOption('caseSensitive')} title="区分大小写">Aa</button>
      <button aria-pressed={options.wholeWord} className={options.wholeWord ? 'active' : ''} onClick={() => toggleOption('wholeWord')} title="全字匹配">\b</button>
      <button aria-pressed={options.useRegex} className={options.useRegex ? 'active' : ''} onClick={() => toggleOption('useRegex')} title="正则表达式">.*</button>
      {readOnly && <span>只读文件可查找，不能替换</span>}
    </div>
    {error && <p className="find-error" role="alert">{error}</p>}
    {replaceOpen && !readOnly && <div className="replace-row">
      <span className="replace-spacer" />
      <div className="find-input-wrap"><Icon name="replace" size={14} /><input value={replacement} onChange={(event) => setReplacement(event.target.value)} placeholder="替换为" aria-label="替换为" /></div>
      <button className="text-button compact" disabled={!matches.length} onClick={() => onReplace(query, replacement, options, current)}>替换</button>
      <button className="text-button compact" disabled={!matches.length} onClick={() => setConfirmAll(true)}>全部替换</button>
    </div>}
    {confirmAll && <div className="replace-confirm" role="alert">
      <span>确认将全部 {matches.length} 处替换为“{replacement || '空字符串'}”？</span>
      <div><button className="text-button compact" onClick={() => setConfirmAll(false)}>取消</button><button className="text-button compact" onClick={() => { onReplace(query, replacement, options); setConfirmAll(false); }}>确认替换</button></div>
    </div>}
  </section>;
}
