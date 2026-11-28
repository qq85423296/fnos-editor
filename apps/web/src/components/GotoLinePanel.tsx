import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import type { useEditorAdapter } from '../editor/useEditorAdapter';

export function GotoLinePanel({ adapter, onClose }: { adapter: ReturnType<typeof useEditorAdapter> | null; onClose: () => void }) {
  const [line, setLine] = useState(1);
  const [column, setColumn] = useState(1);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const submit = () => {
    adapter?.gotoLine(Math.max(1, line), Math.max(1, column));
    onClose();
  };
  return <form className="goto-line-panel" role="dialog" aria-label="跳转到行列" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <button type="button" className="icon-button goto-close" onClick={onClose} aria-label="关闭跳转" title="关闭"><Icon name="x" size={15} /></button>
    <label>行<input ref={inputRef} type="number" min={1} value={line} onChange={(event) => setLine(Number(event.target.value))} aria-label="目标行号" /></label>
    <span>:</span>
    <label>列<input type="number" min={1} value={column} onChange={(event) => setColumn(Number(event.target.value))} aria-label="目标列号" /></label>
    <button className="button primary" type="submit">跳转</button>
  </form>;
}
