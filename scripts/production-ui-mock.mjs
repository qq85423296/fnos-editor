#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('apps/web/dist');
const gatewayAppName = process.env.POC_GATEWAY_APPNAME || 'fnos-editor';
const gatewayPrefix = `/app/${gatewayAppName}`;
const cgiBuild = process.env.POC_CGI_BUILD === '1';
const registeredAppName = process.env.POC_APP_NAME || 'com.qq85423296.fnos-editor';
const apiPrefix = cgiBuild ? `/cgi/ThirdParty/${registeredAppName}/api.cgi/api/v1/` : `${gatewayPrefix}/api/v1/`;
const entryPrefix = cgiBuild ? `/cgi/ThirdParty/${registeredAppName}/index.cgi/` : `${gatewayPrefix}/`;
const checks = [];
let dialogDecision = true;
let draftCalls = 0;
let conflictOnce = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cdpEndpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:37002';
const page = await (await fetch(`${cdpEndpoint}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const paused = new Map();
const errors = [];
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  } else if (message.method === 'Page.javascriptDialogOpening') {
    void send('Page.handleJavaScriptDialog', { accept: dialogDecision });
  } else if (message.method === 'Fetch.requestPaused') {
    paused.set(message.params.requestId, message.params);
  } else if (message.method === 'Runtime.consoleAPICalled') {
    const text = (message.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
    if (text.includes('drag-debug') || text.includes('pos-debug')) console.log('BROWSER', text);
  } else if (message.method === 'Runtime.exceptionThrown') {
    errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
  }
});
const send = (method, params = {}) => new Promise((resolve) => {
  const next = ++id;
  pending.set(next, resolve);
  ws.send(JSON.stringify({ id: next, method, params }));
});
const evaluate = async (expression) => {
  const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return { result: response.result?.result, exceptionDetails: response.exceptionDetails };
};
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
const host = process.env.POC_HOST || '127.0.0.1';
await send('Page.navigate', { url: `http://${host}:5666/` });
await sleep(100);
await evaluate(`
  localStorage.setItem('fnos-editor-theme','light');
  localStorage.setItem('fnos-editor-sidebar-width','248');
  localStorage.removeItem('fnos-editor-workspace-v1');
  localStorage.removeItem('fnos-editor-tree-view');
  localStorage.removeItem('fnos-editor-tree-expanded');
  localStorage.removeItem('fnos-editor-sidebar-collapsed');
`);
await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

const targetPath = `${process.env.POC_MOCK_ROOT || '/tmp/fnos-editor-poc-fixtures'}/${process.env.POC_MOCK_FILE || 'config.yaml'}`;
const fileName = targetPath.split('/').pop();
const rootKind = process.env.POC_MOCK_ROOT || 'directory';
const openPath = rootKind === 'directory' ? fileName : '';
const root = { rootId: 'root_assoc', kind: rootKind, displayName: rootKind === 'directory' ? 'poc-fixtures' : fileName, displayPath: rootKind === 'directory' ? targetPath.slice(0, targetPath.lastIndexOf('/')) : targetPath, absPath: rootKind === 'directory' ? targetPath.slice(0, targetPath.lastIndexOf('/')) : targetPath, readable: true, writable: true, snapshotReady: true };
const logContent = Array.from({ length: 600 }, (_, index) => `2026-11-27T10:00:${String(index % 60).padStart(2, '0')}Z ${index % 3 === 0 ? 'ERROR' : index % 3 === 1 ? 'WARN' : 'INFO'} request_id=${index + 1} 192.168.1.${(index % 250) + 1} "message ${index + 1}"`).join('\n') + '\n';
const session = {
  fileSessionId: 'fs_assoc', rootId: root.rootId, path: openPath,
  meta: { name: fileName, displayPath: targetPath, size: 15, modifiedAt: new Date().toISOString(), revision: 'rev_mock123', readable: true, writable: true, deletable: true, mode: 'edit', maxLineLength: 0 },
  format: { encoding: 'UTF-8', bom: false, eol: 'LF', finalNewline: true },
  content: fileName === 'app.log' ? logContent : fileName === 'crlf.txt' ? 'line1\r\nline2\r\n' : fileName.endsWith('.json') ? '{"enabled":false,"name":"示例"}\n' : 'enabled: false\n', draft: process.env.POC_DISMISS_NOTICE === '1' ? { draftId: 'draft_mock', fileSessionId: 'fs_assoc', baseRevision: 'rev_mock', clientRevision: 1, serverRevision: 1, format: { encoding: 'UTF-8', bom: false, eol: 'LF', finalNewline: true }, content: 'enabled: true\n', savedAt: new Date().toISOString() } : null, createdAt: new Date().toISOString(),
};
const createdEntries = [];
let staleRootPending = process.env.POC_STALE_ROOT === '1';
const api = (url, method, postData) => {
  if (url.includes('/session/status') && method === 'GET') return { authenticated: true, uid: 1000, checkedAt: new Date().toISOString() };
  if (url.includes('/updates/check') && method === 'GET') return process.env.POC_UPDATE_BADGE === '1'
    ? { currentVersion: '0.13.32', latest: { version: '9.9.9', releasedAt: '2026-12-06', notes: ['红点回归测试'], changelogUrl: 'https://github.com/qq85423296/fnos-editor/blob/main/docs/CHANGELOG.md', releaseUrl: 'https://github.com/qq85423296/fnos-editor/releases', packages: {} }, available: true, installSupported: true, installReason: '支持应用内一键更新', source: 'github-static-json', checkedAt: new Date().toISOString() }
    : { currentVersion: '0.13.22', latest: { version: '0.13.22', releasedAt: '2026-12-06', notes: ['目录授权改为系统授权核验，文件关联不再展开父目录'], changelogUrl: 'https://github.com/qq85423296/fnos-editor/blob/main/docs/CHANGELOG.md', releaseUrl: 'https://github.com/qq85423296/fnos-editor/releases', packages: {} }, available: false, installSupported: false, installReason: '自动安装需要签名 FPK、SHA256 校验及 fnOS 安装接口验收', source: 'github-static-json', checkedAt: new Date().toISOString() };
  if (url.endsWith('/platform/capabilities')) {
    if (process.env.POC_AUTH_EXPIRED === '1') return { __body: 'invalid token' };
    return { version: '0.2.1', thresholds: { editMax: 5242880, safeModeMax: 20971520 }, encodings: ['UTF-8'], features: { markdown: true, history: false, collaboration: false } };
  }
  // A previously granted directory root, as returned by the real backend after
  // the user authorized poc-fixtures through the host picker.
  if (url.endsWith('/roots') && method === 'GET') return { items: process.env.POC_FRESH_ASSOC === '1' ? [] : [root] };
  if (url.includes('/roots/') && method === 'DELETE') return { success: true };
  if (url.endsWith('/roots:resolve')) {
    const body = postData ? JSON.parse(postData) : {};
    // The current backend contract: a file target resolves to a strict
    // single-file root; directory targets keep the directory grant.
    if (body.path === targetPath) return { ...root, kind: 'single-file', displayName: fileName, displayPath: targetPath, absPath: targetPath };
    return root;
  }
  if (url.includes('/file-sessions') && method === 'POST') {
    const body = postData ? JSON.parse(postData) : {};
    if (body.path === 'binary.bin') return { __status: 415, __body: { error: { code: 'BINARY_FILE', message: '二进制文件不能以文本方式编辑', requestId: 'mock' } } };
    if (body.path === 'readonly.txt') return { ...session, fileSessionId: 'fs_readonly', path: body.path, meta: { ...session.meta, name: 'readonly.txt', writable: false }, content: 'read only\n' };
    if (body.path === 'offline.txt') return { __networkError: true };
    if (body.path === 'guide.md') return { ...session, fileSessionId: 'fs_markdown', path: body.path, meta: { ...session.meta, name: 'guide.md' }, content: '# 标题\n\n<script>alert(1)</script>\n\n![图](https://example.com/x.png)\n' };
    if (body.path === 'app.log') return { ...session, fileSessionId: 'fs_log', path: body.path, meta: { ...session.meta, name: 'app.log' }, content: logContent };
    if (body.path === 'sample.ts') return { ...session, fileSessionId: 'fs_sample_ts', path: body.path, meta: { ...session.meta, name: 'sample.ts' }, content: 'const value: number = 42;\n' };
    if (body.path === 'sample.py') return { ...session, fileSessionId: 'fs_sample_py', path: body.path, meta: { ...session.meta, name: 'sample.py' }, content: 'def value():\n    return 42\n' };
    if (body.path === 'sample.go') return { ...session, fileSessionId: 'fs_sample_go', path: body.path, meta: { ...session.meta, name: 'sample.go' }, content: 'package main\nfunc main() {}\n' };
    if (body.path && body.path !== openPath) {
      const name = body.path.split('/').pop();
      return { ...session, fileSessionId: `fs_${name.replace(/[^a-z0-9]/gi, '_')}`, path: body.path, meta: { ...session.meta, name, displayPath: `${root.displayPath}/${body.path}` }, content: '{"second":true}\n' };
    }
    return session;
  }
  if (url.includes('/file-sessions/') && method === 'GET') return session;
  if (url.endsWith('/recoveries') && method === 'GET') return { items: [] };
  if (url.includes('/recoveries/') && method === 'POST') return { operationId: 'recovery_mock', status: 'recovered', targetPath: openPath, updatedAt: new Date().toISOString() };
  if (url.includes('/drafts') && method === 'GET') return { items: draftCalls > 0 ? [{ rootId: root.rootId, path: openPath, draft: { draftId: 'draft_mock', fileSessionId: session.fileSessionId, baseRevision: session.meta.revision, clientRevision: draftCalls, serverRevision: draftCalls, format: session.format, content: session.content, savedAt: new Date().toISOString() } }] : [] };
  if (url.includes('/drafts') && method === 'DELETE') return { success: true };
  if (url.includes('/draft') && method === 'PUT') {
    draftCalls += 1;
    return { serverRevision: draftCalls, draftRevision: draftCalls };
  }
  if (url.includes('/content') && method === 'PUT') {
    if (conflictOnce) {
      conflictOnce = false;
      return { __status: 409, __body: { error: { code: 'REVISION_CONFLICT', message: '文件已被外部修改', requestId: 'mock' } } };
    }
    return { meta: { ...session.meta, revision: 'rev_mock456' }, committed: true };
  }
  if (url.includes('/entries')) {
    const requestedPath = new URL(url, 'http://mock').searchParams.get('path') || '';
    if (staleRootPending && !requestedPath) {
      staleRootPending = false;
      return { __status: 403, __body: { error: { code: 'AUTHORIZATION_REQUIRED', message: '授权根或文件路径已变化，请重新授权', requestId: 'mock' } } };
    }
    const baseItems = requestedPath ? [] : [
      { name: fileName, kind: 'file', path: openPath, size: 15, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'other.json', kind: 'file', path: 'other.json', size: 15, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'binary.bin', kind: 'file', path: 'binary.bin', size: 5, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'readonly.txt', kind: 'file', path: 'readonly.txt', size: 5, modifiedAt: session.meta.modifiedAt, readable: true, writable: false },
      { name: 'offline.txt', kind: 'file', path: 'offline.txt', size: 5, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'guide.md', kind: 'file', path: 'guide.md', size: 80, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'sample.ts', kind: 'file', path: 'sample.ts', size: 24, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'sample.py', kind: 'file', path: 'sample.py', size: 24, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'sample.go', kind: 'file', path: 'sample.go', size: 24, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      ...(fileName !== 'app.log' ? [{ name: 'app.log', kind: 'file', path: 'app.log', size: logContent.length, modifiedAt: session.meta.modifiedAt, readable: true, writable: true }] : []),
      { name: 'nested', kind: 'directory', path: 'nested', size: null, modifiedAt: session.meta.modifiedAt, readable: true, writable: true },
      { name: 'secret-folder', kind: 'directory', path: 'secret-folder', size: null, modifiedAt: session.meta.modifiedAt, readable: false, writable: false },
    ];
    const children = requestedPath
      ? createdEntries.filter((entry) => entry.path.startsWith(`${requestedPath}/`) && !entry.path.slice(requestedPath.length + 1).includes('/'))
      : [...baseItems, ...createdEntries.filter((entry) => !entry.path.includes('/'))];
    return { items: children, nextCursor: null };
  }
  if (url.endsWith('/files') && method === 'POST') {
    const body = postData ? JSON.parse(postData) : {};
    if (body.name === fileName) return { __status: 409, __body: { error: { code: 'TARGET_EXISTS', message: '文件已存在', requestId: 'mock' } } };
    const name = body.name || 'untitled.txt';
    const filePath = body.directoryPath ? `${body.directoryPath}/${name}` : name;
    createdEntries.push({ name, kind: 'file', path: filePath, size: 0, modifiedAt: session.meta.modifiedAt, readable: true, writable: true });
    return { ...session, fileSessionId: `fs_new_${Date.now()}`, path: filePath, meta: { ...session.meta, name, displayPath: `${root.displayPath}/${filePath}` }, content: body.content || '' };
  }
  if (url.endsWith('/directories') && method === 'POST') {
    const body = postData ? JSON.parse(postData) : {};
    const name = body.name || 'new-folder';
    const directoryPath = body.directoryPath ? `${body.directoryPath}/${name}` : name;
    createdEntries.push({ name, kind: 'directory', path: directoryPath, size: null, modifiedAt: session.meta.modifiedAt, readable: true, writable: true });
    return { path: directoryPath };
  }
  return {};
};
const contentType = (file) => file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
const interval = setInterval(async () => {
  for (const [requestId, request] of paused) {
    paused.delete(requestId);
    try {
      const url = new URL(request.request.url);
      let body;
      let type = 'application/json';
      if (url.pathname.startsWith(apiPrefix)) {
        const result = api(url.pathname + url.search, request.request.method, request.request.postData);
        if (result.__networkError) {
          await send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
          continue;
        }
        body = JSON.stringify(result.__body ?? { data: result });
        var responseStatus = result.__status || 200;
      } else if (url.pathname === entryPrefix || url.pathname === entryPrefix.slice(0, -1)) {
        body = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
        type = 'text/html';
      } else if (url.pathname.startsWith(entryPrefix)) {
        const file = path.join(dist, url.pathname.slice(entryPrefix.length));
        body = fs.readFileSync(file);
        type = contentType(file);
      } else {
        body = '';
        type = 'text/plain';
      }
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: responseStatus || 200, responseHeaders: [{ name: 'Content-Type', value: type }],
        body: Buffer.from(body).toString('base64'),
      });
    } catch (error) {
      await send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
    }
  }
}, 10);

await send('Page.navigate', { url: `http://${host}:5666${entryPrefix}?path=${encodeURIComponent(targetPath)}` });
await sleep(2500);
const initial = await evaluate(`({editor:document.querySelector('.cm-content')?.textContent||'',title:document.querySelector('.inline-tab.active .inline-tab-main')?.textContent||document.querySelector('.current-file')?.textContent||'',body:document.body.innerText})`);
if (process.env.POC_AUTH_EXPIRED === '1') {
  checks.push({ name: '登录失效处理', passed: initial.result.value.body.includes('重新登录') && initial.result.value.body.includes('打开飞牛登录'), details: initial.result.value.body });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
checks.push({ name: '文件关联自动打开', passed: initial.result.value.editor.includes(process.env.POC_DISMISS_NOTICE === '1' ? 'enabled: true' : fileName === 'app.log' ? 'ERROR' : fileName === 'crlf.txt' ? 'line1' : fileName.endsWith('.json') ? '"enabled":false' : 'enabled: false') && initial.result.value.title.includes(fileName), details: initial.result.value });
if (process.env.POC_MANAGE_ROOTS === '1') {
  await evaluate(`[...document.querySelectorAll('.sidebar-footer button')].find(b=>b.textContent.includes('管理授权目录'))?.click()`);
  await sleep(250);
  await evaluate(`document.querySelector('[aria-label^="移除授权目录"]')?.click()`);
  await sleep(600);
  const management = await evaluate(`({title:document.querySelector('.modal-heading h2')?.textContent||'',items:document.querySelectorAll('.root-manage-item').length,empty:document.querySelector('.root-manage-list')?.textContent||''})`);
  checks.push({ name: '删除授权目录后管理弹窗保持打开', passed: management.result.value.title === '管理授权目录' && management.result.value.items === 0 && management.result.value.empty.includes('继续添加'), details: management.result.value });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_UPDATE_BADGE === '1') {
  // The deep link (?path=) takes the bootstrap early-return path; the startup
  // update check must still run and show the sidebar badge.
  await sleep(2000);
  const badge = await evaluate(`(()=>{const b=document.querySelector('.sidebar-update-links button.has-update');return b?{text:b.innerText.trim(),dot:!!b.querySelector('.update-dot')}:null})()`);
  checks.push({ name: '启动自动检测红点（含工作区恢复路径）', passed: Boolean(badge?.result?.value || badge) && (badge?.result?.value || badge)?.text?.includes('9.9.9') && Boolean((badge?.result?.value || badge)?.dot), details: badge?.result?.value || badge });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_FRESH_ASSOC === '1') {
  // With no prior directory grant, the deep link must resolve to a strict
  // single-file root that shows exactly the associated file.
  const strict = await evaluate(`({files:document.querySelectorAll('.tree-file-name').length,editor:document.querySelector('.cm-content')?.textContent||'',treeText:document.querySelector('.file-tree')?.textContent||''})`);
  checks.push({ name: '无目录授权时文件关联为严格单文件根', passed: strict.result.value.files === 1 && strict.result.value.editor.includes('enabled: false') && !strict.result.value.treeText.includes('other.json'), details: strict.result.value });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_TAB_SCROLL === '1') {
  for (const name of ['other.json', 'guide.md', 'sample.ts', 'app.log']) {
    await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent.trim()===${JSON.stringify(name)})?.click()`);
    await sleep(450);
  }
  const active = await evaluate(`(()=>{const tab=document.querySelector('.inline-tab.active .inline-tab-main');const container=document.querySelector('.file-tabs-inline');if(!tab||!container)return null;const r=tab.getBoundingClientRect(),c=container.getBoundingClientRect();return {name:tab.textContent,left:r.left,right:r.right,containerLeft:c.left,containerRight:c.right};})()`);
  checks.push({ name: '新打开 Tab 自动定位到可见区域', passed: active.result.value && active.result.value.name.includes('app.log') && active.result.value.left >= active.result.value.containerLeft - 1 && active.result.value.right <= active.result.value.containerRight + 1, details: active.result.value });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_CLOSE_TABS === '1') {
  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: 'x' });
  dialogDecision = false;
  await evaluate(`document.querySelector('.inline-tab-close')?.click()`);
  const prompt = await evaluate(`({title:document.querySelector('.modal-heading h2')?.textContent||'',text:document.querySelector('.modal-panel')?.textContent||''})`);
  await evaluate(`[...document.querySelectorAll('.modal-panel button')].find(b=>b.textContent.includes('保留草稿并关闭'))?.click()`);
  const closed = await evaluate(`document.querySelector('.empty-workspace') !== null`);
  checks.push({ name: '多文件关闭使用应用内确认', passed: prompt.result.value.title === '关闭文件' && prompt.result.value.text.includes('保留草稿并关闭') && closed.result.value, details: { prompt: prompt.result.value, closed: closed.result.value } });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_CLEAN_EXIT === '1') {
  const clean = await evaluate(`({dirty:Boolean(document.querySelector('.dirty-dot')),saveDisabled:document.querySelector('.save-button')?.disabled})`);
  await evaluate(`window.onAppHeaderGoBack?.()`);
  const cleanClose = await evaluate(`document.querySelector('.modal-heading h2')?.textContent||''`);
  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: 'x' });
  await evaluate(`window.onAppHeaderGoBack?.()`);
  const dirtyClose = await evaluate(`({title:document.querySelector('.modal-heading h2')?.textContent||'',text:document.querySelector('.modal-panel')?.textContent||''})`);
  checks.push({ name: '无修改不误报与应用内关闭确认', passed: !clean.result.value.dirty && clean.result.value.saveDisabled && cleanClose.result.value !== '关闭前确认' && dirtyClose.result.value.title === '关闭前确认' && dirtyClose.result.value.text.includes('保存并关闭') && dirtyClose.result.value.text.includes('保留草稿并关闭'), details: { clean: clean.result.value, cleanClose: cleanClose.result.value, dirtyClose: dirtyClose.result.value } });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_ROOT_MANAGE === '1') {
  await evaluate(`[...document.querySelectorAll('.sidebar-footer button')].find(b=>b.textContent.includes('管理授权目录'))?.click()`);
  const manage = await evaluate(`document.querySelector('.root-manage-list')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label^="移除授权目录"]')?.click()`);
  dialogDecision = true;
  await sleep(300);
  const removed = await evaluate(`document.body.innerText.includes('尚未授权目录')`);
  checks.push({ name: '授权目录管理与移除', passed: manage.result.value.includes('poc-fixtures') && removed.result.value, details: { manage: manage.result.value, removed: removed.result.value } });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_DISMISS_NOTICE === '1') {
  const before = await evaluate(`document.querySelector('.notice.info')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="关闭草稿恢复提示"]')?.click()`);
  await sleep(300);
  const after = await evaluate(`({dismissed:!document.querySelector('[aria-label="关闭草稿恢复提示"]') && !document.querySelector('.notice.info'),draft:localStorage.getItem('fnos-editor-workspace-v1')?.includes('draft_mock')||false})`);
  checks.push({ name: '草稿恢复提示可关闭且保留数据', passed: before.result.value.includes('草稿') && after.result.value.dismissed && after.result.value.draft, details: { before: before.result.value, ...after.result.value } });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
if (process.env.POC_STALE_ROOT === '1') {
  await sleep(500);
  const stale = await evaluate(`document.querySelector('.tree-error-actions')?.textContent||''`);
  checks.push({ name: '授权路径变化显示重新授权', passed: stale.result.value.includes('重新授权') && stale.result.value.includes('重试'), details: stale.result.value });
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
await evaluate(`document.querySelector('.cm-content')?.focus()`);
await send('Input.insertText', { text: 'x' });
await sleep(650);
const editing = await evaluate(`({drafts:${draftCalls},cursor:document.querySelector('.cursor-position')?.textContent||'',name:document.querySelector('.cm-content')?.getAttribute('aria-label')||''})`);
checks.push({ name: '真实光标、编辑器名称与草稿保存', passed: editing.result.value.drafts > 0 && editing.result.value.cursor !== 'Ln 1, Col 1' && editing.result.value.name.includes(fileName), details: editing.result.value });
dialogDecision = false;
await evaluate(`document.querySelector('.inline-tab-close')?.click()`);
await sleep(150);
const closeCancelled = await evaluate(`document.querySelectorAll('.inline-tab').length`);
checks.push({ name: '取消关闭未保存文件', passed: closeCancelled.result.value === 1, details: closeCancelled.result.value });
dialogDecision = true;
const visual = await evaluate(`({highlight:document.querySelectorAll('.cm-line span').length,hasTabBar:Boolean(document.querySelector('.tab-bar')),gutter:getComputedStyle(document.querySelector('.cm-gutters')).color})`);
checks.push({ name: '语法高亮与单行文件栏', passed: visual.result.value.highlight > 0 && !visual.result.value.hasTabBar, details: visual.result.value });
const layout = await evaluate(`({toolbars:document.querySelectorAll('.file-toolbar').length,globalHeader:Boolean(document.querySelector('.app-header')),revisionRail:Boolean(document.querySelector('.revision-rail')),currentTab:document.querySelector('.sidebar-view-tabs button[aria-selected="true"]')?.textContent})`);
checks.push({ name: '单行顶部工具栏', passed: layout.result.value.toolbars === 1 && !layout.result.value.globalHeader && !layout.result.value.revisionRail && layout.result.value.currentTab === '已授权目录', details: layout.result.value });
const widthBefore = await evaluate(`document.querySelector('.file-sidebar').getBoundingClientRect().width`);
await evaluate(`document.querySelector('.sidebar-resize-handle')?.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,clientX:240})); document.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:300})); document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));`);
await sleep(150);
const widthAfter = await evaluate(`document.querySelector('.file-sidebar').getBoundingClientRect().width`);
checks.push({ name: '侧栏拖拽调宽', passed: widthAfter.result.value > widthBefore.result.value, details: { before: widthBefore.result.value, after: widthAfter.result.value } });
await evaluate(`document.querySelector('[aria-label="折叠目录"]')?.click()`);
await sleep(100);
const collapsedSidebar = await evaluate(`document.querySelector('.file-sidebar').classList.contains('is-collapsed')`);
await evaluate(`document.querySelector('[aria-label="展开目录"]')?.click()`);
await sleep(100);
const expandedSidebar = await evaluate(`!document.querySelector('.file-sidebar').classList.contains('is-collapsed')`);
checks.push({ name: '侧栏折叠与展开', passed: collapsedSidebar.result.value && expandedSidebar.result.value, details: { collapsed: collapsedSidebar.result.value, expanded: expandedSidebar.result.value } });
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('poc-fixtures'))?.click()`);
await sleep(150);
const collapsed = await evaluate(`document.querySelector('.tree-row[aria-expanded="false"]') !== null`);
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('poc-fixtures'))?.click()`);
await sleep(150);
const expanded = await evaluate(`document.querySelector('.tree-row[aria-expanded="true"]') !== null`);
checks.push({ name: '目录展开与收起', passed: collapsed.result.value && expanded.result.value, details: { collapsed: collapsed.result.value, expanded: expanded.result.value } });
const lockedEntry = await evaluate(`[...document.querySelectorAll('.tree-row')].some((row) => row.textContent.includes('secret-folder') && row.textContent.includes('无权限') && row.getAttribute('aria-disabled') === 'true')`);
await evaluate(`[...document.querySelectorAll('.tree-row')].find((row) => row.textContent.includes('secret-folder'))?.click()`);
await sleep(150);
const lockedFeedback = await evaluate(`document.querySelector('.error-toast')?.textContent.includes('读取权限')`);
checks.push({ name: '未授权目录可见但锁定', passed: lockedEntry.result.value && lockedFeedback.result.value, details: { visible: lockedEntry.result.value, feedback: lockedFeedback.result.value } });
await evaluate(`document.querySelector('.error-toast button')?.click()`);
await evaluate(`[...document.querySelectorAll('.tree-row')].find((row) => row.textContent.includes('secret-folder'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
const reauthorize = await evaluate(`document.querySelector('.context-menu')?.textContent.includes('重新申请授权')`);
checks.push({ name: '无权限目录可重新申请授权', passed: reauthorize.result.value, details: reauthorize.result.value });
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
await evaluate(`document.querySelector('.sidebar-view-tabs button:first-child')?.click()`);
await sleep(100);
const fnosTab = await evaluate(`document.querySelector('.sidebar-view-tabs button:first-child')?.getAttribute('aria-selected')`);
await evaluate(`document.querySelector('.sidebar-view-tabs button:last-child')?.click()`);
checks.push({ name: '目录视图 Tab 切换', passed: fnosTab.result.value === 'true', details: { fnosTab: fnosTab.result.value } });
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('nested'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
await sleep(150);
checks.push({ name: '文件夹右键菜单', passed: Boolean(await evaluate(`document.querySelector('.context-menu')?.textContent.includes('在此新建文件夹')`).then((r) => r.result.value)), details: null });
await evaluate(`[...document.querySelectorAll('.context-menu button')].find(b=>b.textContent.includes('在此新建文件夹'))?.click()`);
await sleep(150);
checks.push({ name: '右键文件夹新建定位', passed: Boolean(await evaluate(`document.querySelector('.modal-panel')?.textContent.includes('当前目录：nested')`).then((r) => r.result.value)), details: null });
await evaluate(`(()=>{const input=document.querySelector('.new-file-form input'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,'demo-folder'); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.includes('创建文件夹'))?.click()`);
await sleep(700);
checks.push({ name: '新建文件夹成功并刷新', passed: Boolean(await evaluate(`document.querySelector('.success-toast')?.textContent.includes('已创建文件夹') && document.body.innerText.includes('demo-folder')`).then((r) => r.result.value)), details: null });
if (process.env.POC_STOP_AFTER === 'folder') {
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('nested'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
await sleep(100);
await evaluate(`[...document.querySelectorAll('.context-menu button')].find(b=>b.textContent.includes('复制完整路径'))?.click()`);
await sleep(100);
checks.push({ name: '复制完整路径提示', passed: Boolean(await evaluate(`document.querySelector('.success-toast')?.textContent.includes('已复制完整路径') || document.querySelector('.error-toast')?.textContent.includes('无法访问剪贴板')`).then((r) => r.result.value)), details: null });
if (process.env.POC_STOP_AFTER === 'copy') {
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('nested'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
await sleep(100);
await evaluate(`[...document.querySelectorAll('.context-menu button')].find(b=>b.textContent.includes('在此新建文件'))?.click()`);
await sleep(100);
await evaluate(`(()=>{const input=document.querySelector('.new-file-form input'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,'demo.txt'); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.includes('创建文件'))?.click()`);
await sleep(700);
checks.push({ name: '新建文件成功并刷新', passed: Boolean(await evaluate(`document.querySelector('.success-toast')?.textContent.includes('已创建文件') && document.body.innerText.includes('demo.txt')`).then((r) => r.result.value)), details: null });
if (process.env.POC_STOP_AFTER === 'file') {
  console.log(JSON.stringify({ checks, errors }, null, 2));
  clearInterval(interval);
  ws.close();
  process.exit(checks.some((check) => !check.passed) || errors.length ? 1 : 0);
}
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('nested'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
await sleep(100);
await evaluate(`[...document.querySelectorAll('.context-menu button')].find(b=>b.textContent.includes('在此新建文件'))?.click()`);
await sleep(100);
await evaluate(`(()=>{const input=document.querySelector('.new-file-form input'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,${JSON.stringify(fileName)}); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.includes('创建文件'))?.click()`);
await sleep(300);
checks.push({ name: '新建重名失败提示', passed: Boolean(await evaluate(`document.querySelector('.error-toast')?.textContent.includes('文件已存在')`).then((r) => r.result.value)), details: null });
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('other.json'))?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:200}))`);
await sleep(100);
await evaluate(`[...document.querySelectorAll('.context-menu button')].find(b=>b.textContent.includes('文件管理器中删除'))?.click()`);
await sleep(100);
checks.push({ name: '文件管理器删除入口', passed: Boolean(await evaluate(`document.querySelector('.modal-panel')?.textContent.includes('在文件管理器中删除') && document.querySelector('.modal-panel')?.textContent.includes('打开文件管理器') && !document.querySelector('.modal-panel')?.textContent.includes('确认删除')`).then((r) => r.result.value)), details: null });
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent==='取消')?.click()`);
await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='other.json')?.click()`);
await sleep(600);
const multi = await evaluate(`({names:[...document.querySelectorAll('.inline-tab-main')].map(e=>e.textContent),active:document.querySelector('.inline-tab.active .inline-tab-main')?.textContent})`);
checks.push({ name: '多文件 Tab 不覆盖', passed: multi.result.value.names.length >= 2 && multi.result.value.active.includes('other.json'), details: multi.result.value });
await evaluate(`document.querySelector('.inline-tab.active')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:100}))`);
await sleep(100);
const tabMenu = await evaluate(`document.querySelector('.tab-context-menu')?.textContent||''`);
checks.push({ name: '文件 Tab 右键菜单', passed: ['关闭当前','关闭左侧','关闭右侧','关闭全部','复制完整路径'].every((text)=>tabMenu.result.value.includes(text)), details: tabMenu.result.value });
await evaluate(`[...document.querySelectorAll('.tab-context-menu button')].find(b=>b.textContent==='关闭左侧')?.click()`);
await sleep(200);
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent==='保留草稿并关闭')?.click()`);
await sleep(200);
const afterLeft = await evaluate(`document.querySelectorAll('.inline-tab').length`);
checks.push({ name: '关闭左侧 Tab', passed: afterLeft.result.value === 1, details: afterLeft.result.value });
await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(fileName)})?.click()`);
await sleep(400);
await evaluate(`document.querySelector('.inline-tab.active')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:100}))`);
await sleep(100);
await evaluate(`[...document.querySelectorAll('.tab-context-menu button')].find(b=>b.textContent==='关闭全部')?.click()`);
await sleep(200);
await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent==='保留草稿并关闭')?.click()`);
await sleep(200);
const afterAll = await evaluate(`document.querySelectorAll('.inline-tab').length`);
checks.push({ name: '关闭全部 Tab', passed: afterAll.result.value === 0, details: afterAll.result.value });
await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(fileName)})?.click()`);
await sleep(400);
await evaluate(`[...document.querySelectorAll('.inline-tab-main')].find(e=>e.textContent.includes(${JSON.stringify(fileName)}))?.click()`);
await sleep(300);
await evaluate(`document.querySelector('[aria-label="切换主题"]')?.click()`);
await sleep(200);
const dark = await evaluate(`({theme:document.documentElement.dataset.theme,gutter:getComputedStyle(document.querySelector('.cm-gutters')).color})`);
checks.push({ name: '深色行号主题', passed: dark.result.value.theme === 'dark' && dark.result.value.gutter !== visual.result.value.gutter, details: dark.result.value });
await evaluate(`document.querySelector('[aria-label="切换主题"]')?.click()`);
await sleep(600);
const light = await evaluate(`document.documentElement.dataset.theme`);
checks.push({ name: '浅色主题不被宿主覆盖', passed: light.result.value === 'light', details: light.result.value });
await evaluate(`document.querySelector('[aria-label="切换主题"]')?.click()`);
await sleep(200);
if (process.env.POC_SCREENSHOT) {
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(process.env.POC_SCREENSHOT, Buffer.from(shot.result.data, 'base64'));
}
await evaluate(`document.querySelector('[aria-label="快速打开文件"]')?.click()`);
await sleep(200);
checks.push({ name: '快速打开', passed: Boolean(await evaluate(`Boolean(document.querySelector('.palette-search'))`).then((r) => r.result.value)), details: null });
if (process.env.POC_QUICK_LAYOUT === '1') {
  const geometry = await evaluate(`(()=>{const row=document.querySelector('.palette-results > button');const icon=row?.querySelector('.file-type');const text=row?.querySelector('strong')?.parentElement;if(!row||!icon||!text)return null;const r=row.getBoundingClientRect(),i=icon.getBoundingClientRect(),t=text.getBoundingClientRect();return {rowWidth:r.width,iconWidth:i.width,gap:t.left-i.right};})()`);
  checks.push({ name: '搜索图标与文字正常对齐', passed: geometry.result.value && geometry.result.value.iconWidth <= 20 && geometry.result.value.gap >= 8 && geometry.result.value.gap <= 16, details: geometry.result.value });
}
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await evaluate(`document.querySelector('[aria-label="打开设置"]')?.click()`);
await sleep(200);
checks.push({ name: '设置弹层', passed: Boolean(await evaluate(`Boolean(document.querySelector('.settings-section'))`).then((r) => r.result.value)), details: null });
if (process.env.POC_STORE_BUILD === '1') {
  const rootHidden = await evaluate(`!document.querySelector('[aria-label="Root 兼容模式"]')`);
  checks.push({ name: '非 Root 上架设置隐藏 Root 开关', passed: rootHidden.result.value, details: rootHidden.result.value });
} else {
  await evaluate(`document.querySelector('[aria-label="Root 兼容模式"]')?.click()`);
  const rootDisabled = await evaluate(`document.querySelector('[aria-label="Root 兼容模式"]')?.getAttribute('aria-checked') === 'false' && localStorage.getItem('fnos-editor-root-mode') === '0'`);
  await evaluate(`document.querySelector('[aria-label="Root 兼容模式"]')?.click()`);
  const rootEnabled = await evaluate(`document.querySelector('[aria-label="Root 兼容模式"]')?.getAttribute('aria-checked') === 'true' && localStorage.getItem('fnos-editor-root-mode') === '1'`);
  checks.push({ name: 'Root 开关与本地持久化', passed: rootDisabled.result.value && rootEnabled.result.value, details: { disabled: rootDisabled.result.value, enabled: rootEnabled.result.value } });
}
if (process.env.POC_UPDATE === '1') {
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="左下角检查更新"]')?.click()`);
  const updateTitle = await evaluate(`document.querySelector('.modal-heading h2')?.textContent||''`);
  await evaluate(`[...document.querySelectorAll('.update-standalone button')].find(b=>b.textContent.includes('检查更新'))?.click()`);
  await sleep(250);
  const update = await evaluate(`({text:document.querySelector('.update-result')?.textContent||'',changelog:document.querySelector('.update-actions a')?.href||'',disabled:[...document.querySelectorAll('.update-actions button')].every(b=>b.disabled)})`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes('检查更新'))?.click()`);
  const updateEntry = await evaluate(`document.querySelector('.modal-heading h2')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="打开设置"]')?.click()`);
  const settingsHasUpdate = await evaluate(`Boolean(document.querySelector('.update-section'))`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  const sidebar = await evaluate(`({text:document.querySelector('.sidebar-update-links')?.textContent||'',repo:document.querySelector('.sidebar-update-links a')?.href||''})`);
  checks.push({ name: 'GitHub 更新检测与日志入口', passed: updateTitle.result.value === '应用更新' && updateEntry.result.value === '应用更新' && !settingsHasUpdate.result.value && sidebar.result.value.text.includes('检查更新') && sidebar.result.value.text.includes('GitHub') && sidebar.result.value.repo.includes('github.com/qq85423296/fnos-editor') && update.result.value.text.includes('最新版本') && update.result.value.text.includes('GitHub') && update.result.value.changelog.includes('github.com') && update.result.value.disabled, details: { ...update.result.value, title: updateTitle.result.value, entry: updateEntry.result.value, settingsHasUpdate: settingsHasUpdate.result.value, sidebar: sidebar.result.value } });
}
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await evaluate(`document.querySelector('[aria-label="查找与替换"]')?.click()`);
await evaluate(`(()=>{const input=document.querySelector('#find-query'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,'enabled'); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await sleep(400);
const findPanel = await evaluate(`({panel:document.querySelector('.find-replace-panel')?.textContent||'',count:document.querySelector('.find-count')?.textContent||'',replaceHidden:!document.querySelector('#replace-value')})`);
await evaluate(`document.querySelector('[aria-label="开启替换"]')?.click()`);
const replaceShown = await evaluate(`Boolean(document.querySelector('#replace-value') && document.querySelector('.find-panel-header')?.lastElementChild?.classList.contains('find-close'))`);
await evaluate(`(()=>{const input=document.querySelector('#replace-value'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,'disabled'); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await evaluate(`[...document.querySelectorAll('.find-replace-panel button')].find(b=>b.textContent==='全部替换')?.click()`);
await sleep(250);
const replaced = await evaluate(`/disabled\\s*:\\s*false/.test(document.querySelector('.cm-content')?.textContent||'')`);
await evaluate(`(()=>{const query=document.querySelector('#find-query');const replacement=document.querySelector('#replace-value');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(query,'disabled');query.dispatchEvent(new Event('input',{bubbles:true}));setter.call(replacement,'enabled');replacement.dispatchEvent(new Event('input',{bubbles:true}));})()`);
dialogDecision = false;
await evaluate(`[...document.querySelectorAll('.find-replace-panel button')].find(b=>b.textContent==='全部替换')?.click()`);
await sleep(200);
const replaceCancelled = await evaluate(`document.querySelector('.cm-content')?.textContent.includes('disabled') && !document.querySelector('.cm-content')?.textContent.includes('enabled')`);
dialogDecision = true;
checks.push({ name: '中文查找替换与全部替换', passed: findPanel.result.value.panel.includes('查找') && findPanel.result.value.count.includes('项匹配') && findPanel.result.value.replaceHidden && replaceShown.result.value && replaced.result.value && replaceCancelled.result.value, details: { ...findPanel.result.value, replaceShown: replaceShown.result.value, replaced: replaced.result.value, replaceCancelled: replaceCancelled.result.value } });
await evaluate(`document.querySelector('[aria-label="关闭查找替换"]')?.click()`);
await evaluate(`document.querySelector('[aria-label="自动换行"]')?.click()`);
checks.push({ name: '自动换行按钮', passed: Boolean(await evaluate(`document.querySelector('[aria-label="自动换行"]')?.classList.contains('active')`).then((r) => r.result.value)), details: null });
await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
if (process.env.POC_MENU_GROUPS === '1') {
  const collapsed = await evaluate(`!document.querySelector('.editor-menu-subgroup')?.open && [...document.querySelectorAll('.menu-group-label')].map(e=>e.textContent).join(',')`);
  await evaluate(`document.querySelector('.editor-menu-subgroup > summary')?.click()`);
  const expanded = await evaluate(`document.querySelector('.editor-menu-subgroup')?.open && [...document.querySelectorAll('.editor-menu-subgroup button')].some(b=>b.textContent.includes('删除当前行'))`);
  checks.push({ name: '更多菜单分类与折叠编辑组', passed: collapsed.result.value.includes('文件') && collapsed.result.value.includes('工作区') && collapsed.result.value.includes('导航') && expanded.result.value, details: { collapsed: collapsed.result.value, expanded: expanded.result.value } });
}
await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes('文件信息'))?.click()`);
await sleep(200);
checks.push({ name: '文件信息', passed: Boolean(await evaluate(`Boolean(document.querySelector('.file-info-list'))`).then((r) => r.result.value)), details: null });
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
await evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);
const outsideDismiss = await evaluate(`!document.querySelector('.editor-more-menu')?.open`);
await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
const escapeDismiss = await evaluate(`!document.querySelector('.editor-more-menu')?.open`);
checks.push({ name: '更多菜单点击外部与 Escape 关闭', passed: outsideDismiss.result.value && escapeDismiss.result.value, details: { outside: outsideDismiss.result.value, escape: escapeDismiss.result.value } });
await evaluate(`document.querySelector('[aria-label="新建文件夹"]')?.click()`);
await sleep(200);
checks.push({ name: '左侧新建文件夹模式', passed: Boolean(await evaluate(`document.querySelector('.modal-panel')?.textContent.includes('新建文件夹')`).then((r) => r.result.value)), details: null });
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await evaluate(`document.querySelector('[aria-label="新建文件"]')?.click()`);
await sleep(200);
checks.push({ name: '新建文件弹层', passed: Boolean(await evaluate(`Boolean(document.querySelector('.new-file-form'))`).then((r) => r.result.value)), details: null });
await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
await sleep(200);
await evaluate(`document.querySelector('[aria-label="打开目录"]')?.click()`);
await sleep(400);
const mobile = await evaluate(`({open:document.querySelector('.file-sidebar')?.classList.contains('mobile-open'),collapsed:document.querySelector('.file-sidebar')?.classList.contains('is-collapsed'),left:document.querySelector('.file-sidebar')?.getBoundingClientRect().left,touch:document.querySelector('.file-toolbar .icon-button')?.getBoundingClientRect().height,coarse:matchMedia('(pointer:coarse)').matches})`);
await evaluate(`document.querySelector('[aria-label="关闭目录"]')?.click()`);
await sleep(400);
const mobileClosed = await evaluate(`({visibility:getComputedStyle(document.querySelector('.file-sidebar')).visibility,shadow:getComputedStyle(document.querySelector('.file-sidebar')).boxShadow,scrim:document.querySelector('.mobile-scrim')?.classList.contains('visible'),expand:getComputedStyle(document.querySelector('.sidebar-expand-button')).display,collapse:getComputedStyle(document.querySelector('.desktop-collapse')).display})`);
checks.push({ name: '移动目录入口与触控目标', passed: mobile.result.value.open && !mobile.result.value.collapsed && mobile.result.value.left >= 0 && mobile.result.value.coarse && mobile.result.value.touch >= 44 && mobileClosed.result.value.visibility === 'hidden' && mobileClosed.result.value.shadow === 'none' && !mobileClosed.result.value.scrim && mobileClosed.result.value.expand === 'none' && mobileClosed.result.value.collapse === 'none', details: { mobile: mobile.result.value, closed: mobileClosed.result.value } });
if (process.env.POC_TOUCH_SELECT === '1') {
  const lineRect = await evaluate(`(()=>{const line=document.querySelector('.cm-line');const rect=line?.getBoundingClientRect();return rect?{x:rect.left+35,y:rect.top+8}:null;})()`);
  if (lineRect.result.value) {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: lineRect.result.value.x, y: lineRect.result.value.y }] });
    await sleep(650);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(250);
  }
  const selected = await evaluate(`({text:window.getSelection()?.toString()||'',handles:document.querySelectorAll('.selection-handle').length})`);
  const handle = await evaluate(`(()=>{const handle=document.querySelector('.selection-handle.end');const rect=handle?.getBoundingClientRect();return rect?{x:rect.left+rect.width/2,y:rect.top+rect.height/2}:null;})()`);
  if (handle.result.value) {
    const { x, y } = handle.result.value;
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 120, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(250);
  }
  const synthetic = await evaluate(`(()=>{const handle=document.querySelector('.selection-handle.end');if(!handle)return 'no-handle';const rect=handle.getBoundingClientRect();handle.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,clientX:rect.left+10,clientY:rect.top+10,bubbles:true}));handle.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,clientX:rect.left+140,clientY:rect.top+10,bubbles:true}));handle.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,clientX:rect.left+140,clientY:rect.top+10,bubbles:true}));return window.getSelection()?.toString()||'';})()`);
  const dragged = await evaluate(`window.getSelection()?.toString()||''`);
  checks.push({ name: '长按选择与左右手柄拖动', passed: selected.result.value.handles === 2 && selected.result.value.text.length > 0 && dragged.result.value !== selected.result.value.text, details: { selected: selected.result.value, synthetic: synthetic.result.value, dragged: dragged.result.value } });
}
if (process.env.POC_MOBILE_EDIT === '1') {
  const mobileAction = async (label) => {
    await evaluate(`document.querySelector('[aria-label="手机编辑操作"]')?.click()`);
    await evaluate(`[...document.querySelectorAll('.mobile-edit-menu button')].find(b=>b.textContent.includes(${JSON.stringify(label)}))?.click()`);
    await sleep(180);
  };
  await mobileAction('复制行');
  const duplicated = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length`);
  await mobileAction('撤销');
  const undone = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length`);
  await mobileAction('重做');
  const redone = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length`);
  checks.push({ name: '手机复制行与撤销重做', passed: duplicated.result.value === 2 && undone.result.value === 1 && redone.result.value === 2, details: { duplicated: duplicated.result.value, undone: undone.result.value, redone: redone.result.value } });
  await mobileAction('清空行');
  const cleared = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length`);
  await mobileAction('撤销');
  const restored = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length`);
  checks.push({ name: '手机清空行与撤销恢复', passed: cleared.result.value === 1 && restored.result.value === 2, details: { cleared: cleared.result.value, restored: restored.result.value } });
  await mobileAction('转为大写');
  const upper = await evaluate(`({upper:(document.querySelector('.cm-content')?.textContent.match(/DISABLED/g)||[]).length,lower:(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length})`);
  await mobileAction('转为小写');
  const lower = await evaluate(`({upper:(document.querySelector('.cm-content')?.textContent.match(/DISABLED/g)||[]).length,lower:(document.querySelector('.cm-content')?.textContent.match(/disabled/g)||[]).length})`);
  checks.push({ name: '手机大小写转换', passed: upper.result.value.upper === 1 && upper.result.value.lower === 1 && lower.result.value.upper === 0 && lower.result.value.lower === 2, details: { upper: upper.result.value, lower: lower.result.value } });
  await mobileAction('增加缩进');
  const indented = await evaluate(`/(^|\\n)[ \\t]+disabled/.test(document.querySelector('.cm-content')?.textContent||'')`);
  await mobileAction('减少缩进');
  const unindented = await evaluate(`!/(^|\\n)[ \\t]+disabled/.test(document.querySelector('.cm-content')?.textContent||'')`);
  checks.push({ name: '手机增减缩进', passed: indented.result.value && unindented.result.value, details: { indented: indented.result.value, unindented: unindented.result.value } });
  await evaluate(`window.__testClipboard=navigator.clipboard;Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true})`);
  const beforeCut = await evaluate(`document.querySelector('.cm-content')?.textContent||''`);
  await mobileAction('剪切行');
  const afterCut = await evaluate(`document.querySelector('.cm-content')?.textContent||''`);
  const cutError = await evaluate(`document.querySelector('.error-toast')?.textContent||''`);
  await evaluate(`Object.defineProperty(navigator,'clipboard',{value:window.__testClipboard,configurable:true});delete window.__testClipboard`);
  checks.push({ name: '剪切失败时保留原行', passed: afterCut.result.value === beforeCut.result.value && cutError.result.value.includes('剪贴板'), details: { unchanged: afterCut.result.value === beforeCut.result.value, error: cutError.result.value } });
  await evaluate(`document.querySelector('.error-toast button')?.click()`);
  await evaluate(`document.querySelector('[aria-label="打开设置"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="显示空白符"]')?.click()`);
  await sleep(250);
  const whitespace = await evaluate(`document.querySelectorAll('.cm-content .cm-highlightSpace, .cm-content .cm-highlightTab').length > 0`);
  checks.push({ name: '显示空白符设置', passed: whitespace.result.value, details: whitespace.result.value });
  await evaluate(`document.querySelector('[aria-label="显示空白符"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes('文件信息'))?.click()`);
  await sleep(200);
  const statistics = await evaluate(`document.querySelector('.file-info-list')?.textContent||''`);
  checks.push({ name: '文件行数单词字符统计', passed: statistics.result.value.includes('行数') && statistics.result.value.includes('单词数') && statistics.result.value.includes('字符数'), details: statistics.result.value });
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
}
await send('Emulation.clearDeviceMetricsOverride');
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='binary.bin')?.click()`);
await sleep(300);
const toast = await evaluate(`({text:document.querySelector('.error-toast')?.textContent||'',occupiesRow:Boolean(document.querySelector('.app-error'))})`);
await sleep(4800);
const toastGone = await evaluate(`!document.querySelector('.error-toast')`);
checks.push({ name: '错误 Toast 居中且自动消失', passed: toast.result.value.text.includes('二进制文件不能以文本方式编辑') && !toast.result.value.occupiesRow && toastGone.result.value, details: { toast: toast.result.value, gone: toastGone.result.value } });
if (process.env.POC_LOG === '1') {
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='app.log')?.click()`);
  await sleep(900);
  const logHighlight = await evaluate(`document.querySelectorAll('.cm-line span').length`);
  await evaluate(`(()=>{const scroller=document.querySelector('.cm-scroller'); if(scroller) scroller.scrollTop=scroller.scrollHeight;})()`);
  await sleep(350);
  const logScroll = await evaluate(`(()=>{const scroller=document.querySelector('.cm-scroller'); return {height:scroller?.clientHeight||0,scrollHeight:scroller?.scrollHeight||0,scrollTop:scroller?.scrollTop||0,last:document.querySelector('.cm-content')?.textContent.includes('request_id=600')||false};})()`);
  checks.push({ name: '日志高亮与滚动到底部', passed: logHighlight.result.value > 0 && logScroll.result.value.scrollHeight > logScroll.result.value.height && logScroll.result.value.scrollTop > 0 && logScroll.result.value.scrollTop + logScroll.result.value.height >= logScroll.result.value.scrollHeight - 3 && logScroll.result.value.last, details: { highlight: logHighlight.result.value, ...logScroll.result.value } });
  const languageResults = [];
  for (const name of ['sample.ts', 'sample.py', 'sample.go']) {
    await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(name)})?.click()`);
    await sleep(700);
    const highlighted = await evaluate(`document.querySelectorAll('.cm-line span').length`);
    languageResults.push({ name, highlighted: highlighted.result.value });
  }
  checks.push({ name: 'TypeScript、Python、Go 多后缀高亮', passed: languageResults.every((item) => item.highlighted > 0), details: languageResults });
}
if (process.env.POC_STAGE1 === '1') {
  const menuAction = async (label) => {
    await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
    await evaluate(`document.querySelector('.editor-menu-subgroup')?.setAttribute('open','')`);
    await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes(${JSON.stringify(label)}))?.click()`);
    await sleep(180);
  };
  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await evaluate(`document.querySelector('.editor-more-menu')?.removeAttribute('open')`);
  await evaluate(`document.querySelector('.inline-tab.active')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:100}))`);
  await evaluate(`[...document.querySelectorAll('.tab-context-menu button')].find(b=>b.textContent==='关闭全部')?.click()`);
  await sleep(250);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='other.json')?.click()`);
  await sleep(350);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(fileName)})?.click()`);
  await sleep(350);
  await evaluate(`[...document.querySelectorAll('.inline-tab')].find(e=>e.textContent.includes('other.json'))?.querySelector('.inline-tab-close')?.click()`);
  await sleep(250);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'t',ctrlKey:true,shiftKey:true,bubbles:true}))`);
  await sleep(500);
  const reopened = await evaluate(`({active:document.querySelector('.inline-tab.active')?.textContent||'',recent:localStorage.getItem('fnos-editor-workspace-v1')?.includes('recentlyClosed')})`);
  checks.push({ name: '重开最近关闭 Tab', passed: reopened.result.value.active.includes('other.json') && reopened.result.value.recent, details: reopened.result.value });

  await evaluate(`[...document.querySelectorAll('.inline-tab')].find(e=>e.textContent.includes('other.json'))?.querySelector('.inline-tab-pin')?.click()`);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(fileName)})?.click()`);
  await sleep(350);
  const dragData = await evaluate(`(()=>{const source=[...document.querySelectorAll('.inline-tab')].find(e=>e.textContent.includes(${JSON.stringify(fileName)}));const target=[...document.querySelectorAll('.inline-tab')].find(e=>e.textContent.includes('other.json'));if(!source||!target)return false;const transfer=new DataTransfer();source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));target.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));return [...document.querySelectorAll('.inline-tab-main')][0]?.textContent.includes('other.json');})()`);
  checks.push({ name: 'Tab 拖拽排序与固定优先', passed: dragData.result.value, details: dragData.result.value });
  await evaluate(`document.querySelector('.inline-tab.active')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:100}))`);
  await evaluate(`[...document.querySelectorAll('.tab-context-menu button')].find(b=>b.textContent==='关闭全部')?.click()`);
  await sleep(300);
  const pinned = await evaluate(`({tabs:document.querySelectorAll('.inline-tab').length,names:[...document.querySelectorAll('.inline-tab-main')].map(e=>e.textContent)})`);
  checks.push({ name: '固定 Tab 不被关闭全部关闭', passed: pinned.result.value.tabs === 1 && pinned.result.value.names[0].includes('other.json'), details: pinned.result.value });
  await evaluate(`document.querySelector('.inline-tab-pin')?.click()`);
  await evaluate(`document.querySelector('.inline-tab-close')?.click()`);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent===${JSON.stringify(fileName)})?.click()`);
  await sleep(350);

  await menuAction('跳转到行列');
  await evaluate(`(()=>{const line=document.querySelector('[aria-label="目标行号"]');const column=document.querySelector('[aria-label="目标列号"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(line,'1');line.dispatchEvent(new Event('input',{bubbles:true}));setter.call(column,'2');column.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`[...document.querySelectorAll('.goto-line-panel button')].find(b=>b.textContent==='跳转')?.click()`);
  await sleep(200);
  const gotoCursor = await evaluate(`document.querySelector('.cursor-position')?.textContent||''`);
  checks.push({ name: '跳转到行列', passed: gotoCursor.result.value.includes('Ln 1, Col 2'), details: gotoCursor.result.value });

  await menuAction('复制当前行');
  const duplicated = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/enabled/g)||[]).length`);
  await menuAction('删除当前行');
  const deleted = await evaluate(`(document.querySelector('.cm-content')?.textContent.match(/enabled/g)||[]).length`);
  checks.push({ name: '复制行与删除行', passed: duplicated.result.value === 2 && deleted.result.value === 1, details: { duplicated: duplicated.result.value, deleted: deleted.result.value } });
  await menuAction('跳转到行列');
  await evaluate(`(()=>{const line=document.querySelector('[aria-label="目标行号"]');const column=document.querySelector('[aria-label="目标列号"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(line,'1');line.dispatchEvent(new Event('input',{bubbles:true}));setter.call(column,'1');column.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`[...document.querySelectorAll('.goto-line-panel button')].find(b=>b.textContent==='跳转')?.click()`);
  await menuAction('复制当前行');
  await menuAction('跳转到行列');
  await evaluate(`(()=>{const line=document.querySelector('[aria-label="目标行号"]');const column=document.querySelector('[aria-label="目标列号"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(line,'1');line.dispatchEvent(new Event('input',{bubbles:true}));setter.call(column,'1');column.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`[...document.querySelectorAll('.goto-line-panel button')].find(b=>b.textContent==='跳转')?.click()`);
  await menuAction('下移当前行');
  const movedDown = await evaluate(`({cursor:document.querySelector('.cursor-position')?.textContent||'',content:document.querySelector('.cm-content')?.textContent||''})`);
  await menuAction('上移当前行');
  const movedUp = await evaluate(`({cursor:document.querySelector('.cursor-position')?.textContent||'',content:document.querySelector('.cm-content')?.textContent||''})`);
  checks.push({ name: '上下移动当前行', passed: movedDown.result.value.cursor.includes('Ln 2') && movedUp.result.value.cursor.includes('Ln 1'), details: { movedDown: movedDown.result.value, movedUp: movedUp.result.value } });
  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: '  ' });
  await menuAction('删除行尾空格');
  const trimmed = await evaluate(`!/[ \\t]+\\n/.test(document.querySelector('.cm-content')?.textContent||'')`);
  checks.push({ name: '删除行尾空格', passed: trimmed.result.value, details: trimmed.result.value });
  await menuAction('切换注释');
  const commented = await evaluate(`document.querySelector('.cm-content')?.textContent.includes('#')`);
  checks.push({ name: '切换注释', passed: commented.result.value, details: commented.result.value });

  await evaluate(`(()=>{const line=document.querySelector('.cm-line');if(!line)return false;const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);let node;while(node=walker.nextNode()){const start=node.data.indexOf('false');if(start>=0){const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+5);const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range);return true;}}return false;})()`);
  await evaluate(`document.querySelector('[aria-label="查找与替换"]')?.click()`);
  await evaluate(`(()=>{const input=document.querySelector('#find-query');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'enabled');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(300);
  await evaluate(`document.querySelector('[aria-label="开启替换"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="选区内查找"]')?.click()`);
  await sleep(300);
  const selectionCount = await evaluate(`document.querySelector('.find-count')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="选区内查找"]')?.click()`);
  await sleep(300);
  const fullCount = await evaluate(`document.querySelector('.find-count')?.textContent||''`);
  checks.push({ name: '选区内查找过滤', passed: selectionCount.result.value.includes('无匹配') && fullCount.result.value.includes('项匹配'), details: { selection: selectionCount.result.value, full: fullCount.result.value } });
  await evaluate(`document.querySelector('[aria-label="关闭查找替换"]')?.click()`);
  await evaluate(`(()=>{const content=document.querySelector('.cm-content');const range=document.createRange();range.selectNodeContents(content);const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range);})()`);
  await evaluate(`document.querySelector('[aria-label="查找与替换"]')?.click()`);
  await evaluate(`(()=>{const input=document.querySelector('#find-query');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'enabled');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(250);
  await evaluate(`document.querySelector('[aria-label="开启替换"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="选区内查找"]')?.click()`);
  await sleep(250);
  const fixedBefore = await evaluate(`document.querySelector('.find-count')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="下一个匹配"]')?.click()`);
  await sleep(250);
  const fixedAfter = await evaluate(`document.querySelector('.find-count')?.textContent||''`);
  checks.push({ name: '选区范围在移动匹配后固定', passed: fixedBefore.result.value.includes('2 项匹配') && fixedAfter.result.value === fixedBefore.result.value, details: { before: fixedBefore.result.value, after: fixedAfter.result.value } });
  await evaluate(`document.querySelector('[aria-label="关闭查找替换"]')?.click()`);
}
if (process.env.POC_MARKDOWN === '1') {
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='guide.md')?.click()`);
  await sleep(600);
  await evaluate(`document.querySelector('[aria-label="Markdown 预览"]')?.click()`);
  await sleep(400);
  const markdown = await evaluate(`({text:document.querySelector('.markdown-preview')?.textContent||'',scripts:document.querySelectorAll('.markdown-preview script').length,images:document.querySelectorAll('.markdown-preview img').length,placeholder:document.querySelectorAll('.markdown-image-placeholder').length})`);
  checks.push({ name: 'Markdown 安全预览', passed: markdown.result.value.text.includes('标题') && markdown.result.value.scripts === 0 && markdown.result.value.images === 0 && markdown.result.value.placeholder === 1, details: markdown.result.value });
  await evaluate(`document.querySelector('[aria-label="Markdown 预览"]')?.click()`);
  await sleep(250);
  const previewLayout = await evaluate(`(()=>{const preview=document.querySelector('.markdown-preview'); const pane=document.querySelector('.preview-pane.preview-full'); const style=preview?getComputedStyle(preview):null; return {full:Boolean(pane),width:preview?.getBoundingClientRect().width||0,paneWidth:pane?.getBoundingClientRect().width||0,left:parseFloat(style?.marginLeft||'0'),right:parseFloat(style?.marginRight||'0'),maxWidth:style?.maxWidth||''};})()`);
  checks.push({ name: 'Markdown 纯预览全宽布局', passed: previewLayout.result.value.full && previewLayout.result.value.left === 0 && previewLayout.result.value.right === 0 && previewLayout.result.value.maxWidth === 'none' && Math.abs(previewLayout.result.value.width - previewLayout.result.value.paneWidth) < 2, details: previewLayout.result.value });
}
if (process.env.POC_ADVANCED === '1') {
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='other.json')?.click()`);
  await sleep(400);
  await evaluate(`document.querySelector('.inline-tab-main')?.focus()`);
  await evaluate(`document.querySelector('.inline-tab-main')?.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`);
  await sleep(150);
  const tabKeyboard = await evaluate(`document.querySelector('.inline-tab.active .inline-tab-main')?.textContent||''`);
  checks.push({ name: 'Tab 方向键切换', passed: tabKeyboard.result.value.includes('other.json'), details: tabKeyboard.result.value });
  await evaluate(`[...document.querySelectorAll('.tree-row')].find(b=>b.textContent.includes('nested'))?.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}))`);
  await sleep(150);
  const keyboardMenu = await evaluate(`Boolean(document.querySelector('.context-menu'))`);
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  checks.push({ name: 'Shift+F10 目录菜单', passed: keyboardMenu.result.value, details: keyboardMenu.result.value });
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'p',ctrlKey:true,shiftKey:true,bubbles:true}))`);
  await sleep(150);
  const commands = await evaluate(`document.querySelector('.modal-panel')?.textContent.includes('命令面板')`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  checks.push({ name: 'Ctrl+Shift+P 命令面板', passed: commands.result.value, details: commands.result.value });
  await evaluate(`document.querySelector('[aria-label="新建文件"]')?.click()`);
  await sleep(200);
  const autofocus = await evaluate(`document.activeElement === document.querySelector('.new-file-form input')`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  checks.push({ name: '新建弹层自动聚焦名称', passed: autofocus.result.value, details: autofocus.result.value });
  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: '\nchanged' });
  conflictOnce = true;
  await sleep(100);
  await evaluate(`document.querySelector('.save-button')?.click()`);
  await sleep(400);
  await evaluate(`document.querySelector('.notice.warning button')?.click()`);
  await sleep(400);
  const conflict = await evaluate(`({modal:document.querySelector('.modal-panel')?.textContent||'',diff:document.querySelectorAll('.diff-line').length,copy:document.body.innerText.includes('other.local.json')})`);
  await evaluate(`[...document.querySelectorAll('.modal-footer button')].find(b=>b.textContent.includes('使用 NAS 版本'))?.click()`);
  await sleep(700);
  const copyPreserved = await evaluate(`document.body.innerText.includes('other.local.json')`);
  checks.push({ name: '冲突比较与本地副本保留', passed: conflict.result.value.diff > 0 && copyPreserved.result.value, details: { conflict: conflict.result.value, copyPreserved: copyPreserved.result.value } });
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='readonly.txt')?.click()`);
  await sleep(400);
  const readonly = await evaluate(`({body:document.body.innerText,editable:document.querySelector('.cm-content')?.getAttribute('contenteditable'),active:[...document.querySelectorAll('.tree-row.active .tree-file-name')].at(-1)?.textContent||''})`);
  checks.push({ name: '只读映射与当前文件高亮', passed: readonly.result.value.body.includes('只读') && readonly.result.value.editable === 'false' && readonly.result.value.active === 'readonly.txt', details: readonly.result.value });
  const readonlyContent = await evaluate(`document.querySelector('.cm-content')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await evaluate(`document.querySelector('.editor-menu-subgroup')?.setAttribute('open','')`);
  await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes('删除当前行'))?.click()`);
  const afterReadonlyDelete = await evaluate(`document.querySelector('.cm-content')?.textContent||''`);
  await evaluate(`document.querySelector('[aria-label="查找与替换"]')?.click()`);
  const readonlyReplace = await evaluate(`({disabled:document.querySelector('[aria-label="开启替换"]')?.disabled,note:document.querySelector('.readonly-note')?.textContent||''})`);
  checks.push({ name: '只读禁止替换与自定义行操作', passed: afterReadonlyDelete.result.value === readonlyContent.result.value && readonlyReplace.result.value.disabled && readonlyReplace.result.value.note.includes('只读'), details: { unchanged: afterReadonlyDelete.result.value === readonlyContent.result.value, ...readonlyReplace.result.value } });
  await evaluate(`document.querySelector('[aria-label="关闭查找替换"]')?.click()`);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='offline.txt')?.click()`);
  await sleep(400);
  const offline = await evaluate(`document.querySelector('.status-bar')?.textContent||''`);
  checks.push({ name: '断网状态反馈', passed: offline.result.value.includes('NAS 连接异常'), details: offline.result.value });
}
if (process.env.POC_RECOVERY === '1') {
  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find(b=>b.textContent.includes('恢复中心'))?.click()`);
  await sleep(300);
  const recovery = await evaluate(`document.querySelector('.modal-panel')?.textContent||''`);
  checks.push({ name: '恢复中心列出草稿', passed: recovery.result.value.includes('恢复中心') && recovery.result.value.includes('打开并恢复'), details: recovery.result.value });
  await evaluate(`[...document.querySelectorAll('.modal-panel button')].find(b=>b.textContent.includes('打开并恢复'))?.click()`);
  await sleep(300);
  checks.push({ name: '恢复中心打开文件', passed: Boolean(await evaluate(`!document.querySelector('.modal-panel')`).then((r) => r.result.value)), details: null });
}
if (process.env.POC_PERSISTENCE === '1') {
  await evaluate(`document.querySelector('[aria-label="打开设置"]')?.click()`);
  await sleep(100);
  await evaluate(`(()=>{const input=document.querySelector('.font-range'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,'16'); input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`document.querySelector('[aria-label="显示行号"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);
  await evaluate(`if (!document.querySelector('[aria-label="自动换行"]')?.classList.contains('active')) document.querySelector('[aria-label="自动换行"]')?.click()`);
  await evaluate(`if (document.documentElement.dataset.theme !== 'dark') document.querySelector('[aria-label="切换主题"]')?.click()`);
  await evaluate(`document.querySelector('[aria-label="折叠目录"]')?.click()`);
  await evaluate(`document.querySelector('.sidebar-view-tabs button:last-child')?.click()`);
  await evaluate(`[...document.querySelectorAll('.tree-file-name')].find(e=>e.textContent==='other.json')?.click()`);
  await sleep(400);
  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: '\n// draft' });
  await sleep(500);
  await send('Page.reload', { ignoreCache: true });
  await sleep(3000);
  await evaluate(`[...document.querySelectorAll('.inline-tab-main')].find(e=>e.textContent.includes('other.json'))?.click()`);
  await sleep(400);
  const restored = await evaluate(`({
    editor:document.querySelector('.cm-content')?.textContent||'',
    tabs:document.querySelectorAll('.inline-tab').length,
    theme:document.documentElement.dataset.theme,
    fontSize:document.querySelector('.cm-content') ? getComputedStyle(document.querySelector('.cm-content')).fontSize : '',
    wrap:document.querySelector('[aria-label="自动换行"]')?.classList.contains('active'),
    gutter:document.querySelector('.cm-gutters') ? getComputedStyle(document.querySelector('.cm-gutters')).display : '',
    collapsed:document.querySelector('.file-sidebar')?.classList.contains('is-collapsed'),
    view:document.querySelector('.sidebar-view-tabs button[aria-selected="true"]')?.textContent,
  })`);
  const value = restored.result.value;
  checks.push({
    name: '刷新后恢复工作区与设置',
    passed: value.editor.includes('// draft') && value.tabs >= 2 && value.theme === 'dark' && value.fontSize === '16px' && value.wrap && value.gutter === 'none' && value.collapsed && value.view === '当前文件目录',
    details: value,
  });
}
console.log(JSON.stringify({ checks, errors }, null, 2));
clearInterval(interval);
ws.close();
if (checks.some((check) => !check.passed) || errors.length) process.exitCode = 1;
