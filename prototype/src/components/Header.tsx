import { useRef } from 'react';
import { scenarioLabels } from '../data/fixtures';
import type { ScenarioId } from '../types';
import { Icon } from './Icon';

interface HeaderProps {
  scenario: ScenarioId;
  onScenario: (scenario: ScenarioId) => void;
  offline: boolean;
  dark: boolean;
  onToggleTheme: () => void;
  onQuickOpen: () => void;
  onOpenSettings: () => void;
  onOpenFiles: () => void;
}

export function Header({ scenario, onScenario, offline, dark, onToggleTheme, onQuickOpen, onOpenSettings, onOpenFiles }: HeaderProps) {
  const scenarioRef = useRef<HTMLDetailsElement>(null);
  return <header className="app-header">
    <div className="brand-area">
      <button className="icon-button mobile-only" aria-label="打开文件树" onClick={onOpenFiles}><Icon name="menu" /></button>
      <div className="brand-mark"><Icon name="code" size={19} /></div>
      <div className="brand-copy">
        <strong>飞牛编辑器</strong>
        <span>可靠保存每一份文件</span>
      </div>
    </div>
    <div className="workspace-path" title="/我的文件/docker">
      <Icon name="home" size={15} />
      <span>我的文件</span>
      <span className="path-separator">/</span>
      <span>docker</span>
    </div>
    <button className="quick-open-trigger" onClick={onQuickOpen} aria-label="快速打开文件或执行命令">
      <Icon name="search" size={16} />
      <span>快速打开文件或执行命令</span>
      <kbd>Ctrl P</kbd>
    </button>
    <div className="header-actions">
      <div className={`connection-state ${offline ? 'is-offline' : ''}`} title={offline ? '当前为模拟离线状态' : '当前为模拟 NAS 连接状态'}>
        <span className="status-dot" />
        <span>{offline ? '离线草稿' : 'NAS 已连接'}</span>
      </div>
      <button className="icon-button" onClick={onToggleTheme} aria-label={dark ? '切换到浅色主题' : '切换到深色主题'} title={dark ? '浅色主题' : '深色主题'}>
        <Icon name={dark ? 'sun' : 'moon'} />
      </button>
      <button className="icon-button" onClick={onOpenSettings} aria-label="打开编辑器设置" title="编辑器设置"><Icon name="settings" /></button>
      <details className="scenario-menu" ref={scenarioRef}>
        <summary className="scenario-trigger"><Icon name="command" size={16} /><span>原型场景</span><Icon name="arrowDown" size={13} /></summary>
        <div className="scenario-popover">
          <div className="popover-heading">
            <strong>切换交互场景</strong>
            <span>所有文件与操作均为模拟数据</span>
          </div>
          <div className="scenario-grid">
            {(Object.keys(scenarioLabels) as ScenarioId[]).map((id) => <button
              key={id}
              className={scenario === id ? 'scenario-option active' : 'scenario-option'}
              onClick={() => {
                onScenario(id);
                if (scenarioRef.current) scenarioRef.current.open = false;
              }}
            >
              <span>{scenarioLabels[id]}</span>
              {scenario === id && <Icon name="check" size={15} />}
            </button>)}
          </div>
        </div>
      </details>
    </div>
  </header>;
}
