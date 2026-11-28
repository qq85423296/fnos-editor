
import { useWorkspace } from '../stores/workspace';
import { STORE_BUILD } from '../version';
import { Icon } from './Icon';

export function StatusBar() {
  const { tabs, activeTabId, status, cursor, connection, indentSize, currentRootId, roots, rootMode } = useWorkspace();
  const activeTab = tabs.find((t) => t.session.fileSessionId === activeTabId);
  const currentRoot = roots.find((root) => root.rootId === currentRootId);

  return (
    <footer className="status-bar">
      <div className="status-left">
        <span className={`connection-state ${connection === 'offline' ? 'is-offline' : ''}`}><i className="status-dot" />{connection === 'offline' ? 'NAS 连接异常' : status === 'fatal-error' ? '连接异常' : 'NAS 已连接'}</span>
        <span title={currentRoot?.displayPath || '当前授权目录'}><Icon name="shield" size={12} />{currentRoot?.displayName || '已授权目录'}</span>
        {!STORE_BUILD && rootMode && <span className="root-mode-status" title="Root 兼容模式：授权目录内的子项可读写">Root</span>}
        {activeTab && <span className={activeTab.status === 'dirty' ? 'draft-status is-dirty' : 'draft-status'}>{saveStateLabel(activeTab.status)}</span>}
      </div>
      <div className="status-right">
        {activeTab && (
          <>
            <span title="编码">{activeTab.session.format.encoding}</span>
            <span title="换行符">{activeTab.session.format.eol}</span>
            <span className="status-wide">空格: {indentSize}</span>
            <span>{modeLabel(activeTab.session.meta.mode)}</span>
            <span className="cursor-position">Ln {cursor.line}, Col {cursor.column}</span>
          </>
        )}
        {!activeTab && <span>未打开文件</span>}
      </div>
    </footer>
  );
}

function saveStateLabel(status: string): string {
  switch (status) {
    case 'dirty': return '未保存';
    case 'draft-saving': return '草稿保存中…';
    case 'saving': return '保存中…';
    case 'save-error': return '保存失败';
    case 'draft-error': return '草稿保存失败';
    case 'revision-conflict': return '文件有冲突';
    case 'offline': return '离线·未同步';
    case 'read-only': return '只读';
    case 'loading': return '读取中…';
    default: return '已同步';
  }
}

function modeLabel(mode: string): string {
  switch (mode) {
    case 'safe-mode': return '安全模式';
    case 'viewer': return '只读预览';
    case 'binary': return '二进制';
    default: return '编辑';
  }
}
