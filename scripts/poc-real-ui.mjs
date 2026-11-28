import fs from 'node:fs';

const BASE = process.env.POC_BASE || `http://${process.env.POC_HOST || '127.0.0.1'}:5666/app/fnos-editor/`;
const ROOT = process.env.POC_ROOT || '/tmp/fnos-editor-poc-fixtures';
const CDP = process.env.CDP_ENDPOINT || 'http://127.0.0.1:16002';
const results = [];
const errors = [];
const record = (name, passed, details = null) => {
  results.push({ name, passed: Boolean(passed), details });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`, details ? JSON.stringify(details) : '');
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const target = await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const requestId = ++id;
  const timer = setTimeout(() => {
    pending.delete(requestId);
    reject(new Error(`CDP timeout: ${method}`));
  }, 25000);
  pending.set(requestId, { resolve, reject, timer });
  ws.send(JSON.stringify({ id: requestId, method, params }));
});
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const item = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  }
  if (message.method === 'Page.javascriptDialogOpening') {
    void send('Page.handleJavaScriptDialog', { accept: true });
  }
  if (message.method === 'Runtime.exceptionThrown') {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });

async function evaluate(expression) {
  const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result.value;
}
async function waitFor(expression, timeout = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await evaluate(expression)) return;
    } catch {
      // Navigation can temporarily destroy the execution context.
    }
    await sleep(200);
  }
  throw new Error(`等待超时: ${expression}`);
}
async function navigate(file, expected) {
  const started = performance.now();
  await send('Page.navigate', { url: `${BASE}?path=${encodeURIComponent(`${ROOT}/${file}`)}` });
  await waitFor(`document.querySelector('.cm-content')?.textContent.includes(${JSON.stringify(expected)})`);
  return Math.round(performance.now() - started);
}

try {
  const startupMs = await navigate('config.yaml', 'enabled:');
  const initial = await evaluate(`({body:document.body.innerText,editor:document.querySelector('.cm-content')?.textContent||'',toolbars:document.querySelectorAll('.file-toolbar').length,tabs:document.querySelectorAll('.inline-tab').length})`);
  record('真实冷启动打开 YAML', initial.editor.includes('enabled:') && initial.toolbars === 1 && initial.tabs >= 1, { startupMs, tabs: initial.tabs });

  const logMs = await navigate('app.log', 'fnos-editor listening');
  const logHighlight = await evaluate(`document.querySelectorAll('.cm-line span').length`);
  await evaluate(`(()=>{const scroller=document.querySelector('.cm-scroller'); if(scroller) scroller.scrollTop=scroller.scrollHeight;})()`);
  await sleep(300);
  const logScroll = await evaluate(`(()=>{const scroller=document.querySelector('.cm-scroller'); return {height:scroller?.clientHeight||0,scrollHeight:scroller?.scrollHeight||0,scrollTop:scroller?.scrollTop||0};})()`);
  record('真实日志高亮与滚动到底部', logHighlight > 0 && logScroll.scrollHeight > logScroll.height && logScroll.scrollTop > 0 && logScroll.scrollTop + logScroll.height >= logScroll.scrollHeight - 3, { startupMs: logMs, highlight: logHighlight, ...logScroll });

  const markdownMs = await navigate('说明 文档.md', 'PoC 验证文档');
  await evaluate(`document.querySelector('[aria-label="Markdown 预览"]')?.click()`);
  await waitFor(`document.querySelector('.markdown-preview')?.textContent.includes('PoC 验证文档')`);
  const markdown = await evaluate(`({text:document.querySelector('.markdown-preview')?.textContent||'',scripts:document.querySelectorAll('.markdown-preview script').length,images:document.querySelectorAll('.markdown-preview img').length})`);
  record('真实 Markdown 安全预览', markdown.text.includes('PoC 验证文档') && markdown.scripts === 0 && markdown.images === 0, { startupMs: markdownMs });

  await evaluate(`document.querySelector('.cm-content')?.focus()`);
  await send('Input.insertText', { text: '\n本地恢复测试' });
  await sleep(1000);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.querySelector('.cm-content')?.textContent.includes('本地恢复测试')`);
  record('真实草稿刷新恢复', true);

  await evaluate(`document.querySelector('[aria-label="更多文件操作"]')?.click()`);
  await sleep(180);
  await evaluate(`[...document.querySelectorAll('.editor-more-menu button')].find((button) => button.textContent.includes('恢复中心'))?.click()`);
  await waitFor(`document.querySelector('.modal-panel')?.textContent.includes('恢复中心')`);
  await sleep(500);
  const recovery = await evaluate(`document.querySelector('.modal-panel')?.textContent||''`);
  const draftResponse = await evaluate(`fetch('/app/fnos-editor/api/v1/drafts',{credentials:'same-origin'}).then((response)=>response.text())`);
  const hasRecovery = recovery.includes('说明 文档.md') && recovery.includes('打开并恢复');
  record('真实恢复中心列出草稿', hasRecovery, { modal: recovery.slice(0, 500), drafts: draftResponse.slice(0, 1000) });
  if (hasRecovery) {
    await evaluate(`[...document.querySelectorAll('.recovery-item button')].find((button) => button.textContent.includes('删除草稿'))?.click()`);
    await waitFor(`!document.querySelector('.recovery-item')`);
    record('真实删除恢复草稿', true);
  } else {
    record('真实删除恢复草稿', false, '没有可删除的恢复记录');
  }
  await evaluate(`document.querySelector('[aria-label="关闭对话框"]')?.click()`);

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await evaluate(`document.querySelector('[aria-label="打开目录"]')?.click()`);
  await sleep(350);
  await evaluate(`document.querySelector('[aria-label="关闭目录"]')?.click()`);
  await sleep(350);
  const mobile = await evaluate(`({visibility:getComputedStyle(document.querySelector('.file-sidebar')).visibility,shadow:getComputedStyle(document.querySelector('.file-sidebar')).boxShadow,scrim:document.querySelector('.mobile-scrim')?.classList.contains('visible'),expand:getComputedStyle(document.querySelector('.sidebar-expand-button')).display,collapse:getComputedStyle(document.querySelector('.desktop-collapse')).display})`);
  record('真实移动侧栏关闭无背景残留', mobile.visibility === 'hidden' && mobile.shadow === 'none' && !mobile.scrim && mobile.expand === 'none' && mobile.collapse === 'none', mobile);
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });

  const resources = await evaluate(`performance.getEntriesByType('resource').map((entry) => ({name:new URL(entry.name).pathname,duration:Math.round(entry.duration),bytes:entry.transferSize||0}))`);
  record('真实资源性能采样', resources.length > 0, {
    requests: resources.length,
    totalDurationMs: resources.reduce((sum, entry) => sum + entry.duration, 0),
    slowest: [...resources].sort((a, b) => b.duration - a.duration).slice(0, 5),
  });
} catch (error) {
  record('真实 UI 执行异常', false, error.stack || error.message);
}

ws.close();
await fetch(`${CDP}/json/close/${target.id}`).catch(() => {});
const report = {
  at: new Date().toISOString(),
  passed: results.every((result) => result.passed) && errors.length === 0,
  results,
  errors,
};
fs.writeFileSync('artifacts/poc-real-ui-results.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ passed: report.passed, checks: results.length, errors }, null, 2));
if (!report.passed) process.exitCode = 1;
