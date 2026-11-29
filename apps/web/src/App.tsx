
import { FileTree } from './components/FileTree';
import { EditorWorkspace } from './components/EditorWorkspace';
import { StatusBar } from './components/StatusBar';
import { AppOverlays } from './components/AppOverlays';
import { syncHostState, getHostTheme, closeHostApp, refreshHostToken } from './fnos/bridge';
import { getSessionStatus } from './api/client';
import { useWorkspace, hasUnsavedChanges } from './stores/workspace';
import { useEffect } from 'react';

export default function App() {
  const { status, theme, bootstrap, error, setOverlay, tabs, setTheme, setError, notice, setNotice, setConnection, reopenClosedTab } = useWorkspace();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 4500);
    return () => window.clearTimeout(timer);
  }, [error, setError]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice, setNotice]);

  useEffect(() => {
    const handler = (event: Event) => setConnection((event as CustomEvent<string>).detail === 'online');
    window.addEventListener('fnos-editor-connection', handler);
    return () => window.removeEventListener('fnos-editor-connection', handler);
  }, [setConnection]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        void reopenClosedTab();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setOverlay('commands');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'p' || event.key.toLowerCase() === 'k')) {
        event.preventDefault();
        setOverlay('quick-open');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setOverlay, reopenClosedTab]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (tabs.some(hasUnsavedChanges)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [tabs]);

  useEffect(() => {
    try {
      if (localStorage.getItem('fnos-editor-theme')) return;
    } catch {
      // Continue with host default when storage is unavailable.
    }
    void getHostTheme().then((hostTheme) => {
      if (hostTheme) setTheme(hostTheme);
    });
  }, [setTheme]);

  const hasUnsaved = tabs.some(hasUnsavedChanges);
  useEffect(() => {
    void syncHostState(hasUnsaved);
  }, [hasUnsaved]);

  useEffect(() => {
    const previous = window.onAppHeaderGoBack;
    window.onAppHeaderGoBack = () => {
      if (tabs.some(hasUnsavedChanges)) {
        setOverlay('exit-confirm');
      } else {
        void closeHostApp().catch(() => {});
      }
      return true;
    };
    return () => {
      window.onAppHeaderGoBack = previous;
    };
  }, [tabs, setOverlay]);

  useEffect(() => {
    const checkSession = async () => {
      try {
        await refreshHostToken();
        const session = await getSessionStatus();
        if (!session.authenticated) throw new Error('飞牛登录已失效，请重新登录');
        setConnection(true);
      } catch (err) {
        setConnection(false);
        if (String(err).includes('登录')) setError('飞牛登录已失效，请重新登录');
      }
    };
    const timer = window.setInterval(() => void checkSession(), 2 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [setConnection, setError]);

  if (status === 'bootstrapping') {
    return (
      <div className="app-shell">
        <div className="boot-loading">
          <div className="spinner" />
          <span>正在初始化编辑器…</span>
        </div>
      </div>
    );
  }

  if (status === 'fatal-error') {
    return (
      <div className="app-shell">
        <div className="fatal-error">
          <h2>编辑器初始化失败</h2>
          <p>{error || '请检查网络连接和 fnOS 网关状态。'}</p>
          {error?.includes('登录') && <button className="button secondary" onClick={() => window.open('/signin', '_blank')}>打开飞牛登录</button>}
          <button className="button primary" onClick={() => bootstrap()}>重新初始化</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-editor">跳到编辑区</a>
      {error && <div className="error-toast" role="alert"><span>{error}</span>{error.includes('登录') && <button className="button secondary" onClick={() => window.open('/signin', '_blank')}>重新登录</button>}<button onClick={() => setError(null)} aria-label="关闭错误提示">×</button></div>}
      {notice && <div className="success-toast" role="status" aria-live="polite"><span>{notice}</span><button onClick={() => setNotice(null)} aria-label="关闭成功提示">×</button></div>}
      <div className="app-body">
        <FileTree />
        <main className="app-main" id="main-editor">
          <EditorWorkspace />
        </main>
      </div>
      <StatusBar />
      <AppOverlays />
    </div>
  );
}
