
import { useWorkspace } from '../stores/workspace';
import { Icon } from './Icon';

export function Header() {
  const { status, theme, setTheme, setOverlay } = useWorkspace();
  return (
    <header className="app-header">
      <div className="brand-area">
        <div className="brand-mark"><Icon name="code" size={19} /></div>
        <div className="brand-copy">
          <strong>飞牛编辑器</strong>
          <span>可靠保存每一份文件</span>
        </div>
      </div>
      <button className="quick-open-trigger" onClick={() => setOverlay('quick-open')} aria-label="快速打开文件">
        <Icon name="search" size={16} />
        <span>快速打开文件</span>
        <kbd>Ctrl P</kbd>
      </button>
      <div className="header-actions">
        <div className={`connection-state ${status === 'fatal-error' ? 'is-offline' : ''}`}>
          <span className="status-dot" />
          <span>{status === 'fatal-error' ? '连接失败' : 'NAS 已连接'}</span>
        </div>
        <button className="icon-button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="切换主题">
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <button className="icon-button" onClick={() => setOverlay('settings')} aria-label="打开设置" title="编辑器设置">
          <Icon name="settings" />
        </button>
      </div>
    </header>
  );
}
