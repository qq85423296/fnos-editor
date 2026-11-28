
import { useWorkspace } from '../stores/workspace';
import { FileTypeIcon, Icon } from './Icon';

export function TabBar() {
  const { tabs, activeTabId, setActiveTab, closeTab, setOverlay } = useWorkspace();

  return (
    <div className="tab-bar" role="tablist" aria-label="打开的文件">
      <div className="tab-scroll">
        {tabs.map((tab) => (
          <div key={tab.session.fileSessionId} className={`editor-tab ${activeTabId === tab.session.fileSessionId ? 'active' : ''}`} role="presentation">
            <button className="tab-main" role="tab" aria-selected={activeTabId === tab.session.fileSessionId} onClick={() => setActiveTab(tab.session.fileSessionId)}>
              <FileTypeIcon language={getLanguage(tab.session.meta.name)} />
              <span>{tab.session.meta.name}</span>
              {tab.status === 'dirty' && <span className="dirty-dot" title="未保存" />}
            </button>
            <button className="tab-close" onClick={() => closeTab(tab.session.fileSessionId)} aria-label={`关闭 ${tab.session.meta.name}`}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
      </div>
      <button className="icon-button new-tab-button" onClick={() => setOverlay('new-file')} aria-label="新建文件" title="新建文件"><Icon name="plus" size={16} /></button>
    </div>
  );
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
