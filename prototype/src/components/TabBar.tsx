import type { EditorTab } from '../types';
import { FileTypeIcon, Icon } from './Icon';

interface TabBarProps {
  tabs: EditorTab[];
  activeId?: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
}

export function TabBar({ tabs, activeId, onActivate, onClose, onNew }: TabBarProps) {
  return <div className="tab-bar" role="tablist" aria-label="打开的文件">
    <div className="tab-scroll">
      {tabs.map((tab) => <div className={`editor-tab ${activeId === tab.id ? 'active' : ''}`} key={tab.id} role="presentation">
        <button className="tab-main" role="tab" aria-selected={activeId === tab.id} onClick={() => onActivate(tab.id)} title={tab.path}>
          <FileTypeIcon language={tab.language} />
          <span>{tab.name}</span>
          {tab.dirty && <span className="dirty-dot" title="未保存" />}
        </button>
        <button className="tab-close" onClick={() => onClose(tab.id)} aria-label={`关闭 ${tab.name}`}><Icon name="x" size={12} /></button>
      </div>)}
    </div>
    <button className="icon-button new-tab-button" onClick={onNew} aria-label="新建文件" title="新建文件"><Icon name="plus" size={16} /></button>
  </div>;
}
