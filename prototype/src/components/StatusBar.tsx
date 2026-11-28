import { languageLabels } from '../data/fixtures';
import type { EditorTab, Settings } from '../types';
import { Icon } from './Icon';

interface StatusBarProps {
  tab?: EditorTab;
  settings: Settings;
  line: number;
  column: number;
  offline: boolean;
  readOnly?: boolean;
  draftFailed?: boolean;
  saving: boolean;
  onEncoding: () => void;
}

export function StatusBar({ tab, settings, line, column, offline, readOnly = false, draftFailed = false, saving, onEncoding }: StatusBarProps) {
  return <footer className="status-bar">
    <div className="status-left">
      <span title="当前目录已授权"><Icon name="shield" size={12} />我的文件</span>
      {tab && <span className="revision-status">基线 r{tab.revision}</span>}
      {draftFailed && tab?.dirty && <span className="draft-error"><Icon name="alert" size={12} />仅当前标签持有修改</span>}
      {!draftFailed && settings.autoDraft && tab?.dirty && <span className="draft-status"><Icon name="check" size={12} />草稿已保留</span>}
      {offline && <span className="offline-status"><Icon name="cloudOff" size={12} />离线</span>}
    </div>
    <div className="status-right">
      {saving && <span>正在保存…</span>}
      {(readOnly || tab?.readOnly) && <span><Icon name="lock" size={12} />只读</span>}
      {tab && <>
        <button onClick={onEncoding} title="查看编码与换行设置">{tab.encoding}</button>
        <button onClick={onEncoding} title="查看编码与换行设置">{tab.eol}</button>
        <span className="status-wide">空格: 2</span>
        <span>{languageLabels[tab.language]}</span>
        <span className="cursor-position">Ln {line}, Col {column}</span>
      </>}
      {!tab && <span>未打开文件</span>}
    </div>
  </footer>;
}
