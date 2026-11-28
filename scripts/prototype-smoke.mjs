#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'prototype', 'dist');
const artifacts = path.join(root, 'artifacts');
const chrome = process.env.CHROME_PATH || '/tmp/fnos-editor-chrome-v1/chrome-linux64/chrome';
const profile = path.join(root, '.cache', 'chrome-smoke-v2');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.map': 'application/json' };
fs.mkdirSync(artifacts, { recursive: true });
fs.mkdirSync(profile, { recursive: true });
if (!fs.existsSync(chrome)) throw new Error(`Chrome not found: ${chrome}`);
if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Run npm run build in prototype first');

const server = http.createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    let file = path.resolve(dist, `.${pathname}`);
    if (file !== dist && !file.startsWith(dist + path.sep)) { res.writeHead(403); res.end(); return; }
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(404); res.end('not found'); }
});
const port = await new Promise((resolve, reject) => {
  let candidate = 5480;
  const next = () => {
    if (candidate > 5489) { reject(new Error('No free port')); return; }
    server.once('error', () => { candidate += 1; next(); });
    server.listen(candidate, '127.0.0.1', () => resolve(candidate));
  };
  next();
});

const portFile = path.join(profile, 'DevToolsActivePort');
fs.rmSync(portFile, { force: true });
const child = spawn(chrome, [
  '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
  '--no-sandbox', '--disable-dev-shm-usage',
  '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--mute-audio', '--disable-gpu',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });
const cleanup = () => { try { child.kill(); } catch {} server.close(); };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

let ws;
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [], consoleErrors: [], externalRequests: [], status: 'running' };
const check = (name, condition = true) => {
  if (!condition) throw new Error(name);
  results.checks.push({ name, status: 'passed' });
  console.log(`PASS ${name}`);
};
const saveResults = () => fs.writeFileSync(path.join(artifacts, 'smoke-results.json'), JSON.stringify(results, null, 2));

try {
  let debugPort;
  for (let i = 0; i < 200 && !debugPort; i++) {
    await sleep(100);
    try { debugPort = parseInt(fs.readFileSync(portFile, 'utf8'), 10); } catch {}
  }
  if (!debugPort) throw new Error('Chrome did not expose DevTools');
  const version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    } else listeners.forEach((listener) => listener(message));
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const next = ++id;
    pending.set(next, { resolve, reject });
    ws.send(JSON.stringify({ id: next, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (method, params = {}) => send(method, params, sessionId);
  const ev = async (expression) => {
    const response = await S('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  listeners.push((message) => {
    if (message.method === 'Runtime.exceptionThrown') results.consoleErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') results.consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description).join(' '));
    if (message.method === 'Network.requestWillBeSent') {
      const url = message.params.request.url;
      if (/^https?:/.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) results.externalRequests.push(url);
    }
  });
  await S('Page.enable');
  await S('Runtime.enable');
  await S('Network.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await S('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
  await sleep(1000);

  const capture = async (name) => {
    await sleep(160);
    const { data } = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(artifacts, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    results.screenshots.push(path.relative(root, file));
  };
  const clickText = async (text, selector = 'button') => {
    const found = await ev(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => {
        const rect = e.getBoundingClientRect();
        const style = getComputedStyle(e);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !e.disabled && !e.closest('details:not([open])');
      });
      const exact = items.find(e => e.textContent.trim() === ${JSON.stringify(text)} || e.getAttribute('aria-label') === ${JSON.stringify(text)});
      const partial = items.find(e => e.textContent.includes(${JSON.stringify(text)}) || (e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)}));
      const el = exact || partial;
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!found) throw new Error(`Cannot click: ${text}`);
  };
  const scenario = async (label) => {
    await ev(`(() => { const el = document.querySelector('.scenario-menu'); if (el && !el.open) el.querySelector('summary').click(); return true; })()`);
    await clickText(label, '.scenario-option');
    await sleep(180);
  };
  const assertText = async (text) => {
    const found = await ev(`document.body.innerText.includes(${JSON.stringify(text)})`);
    check(`显示：${text}`, found);
  };
  const noOverflow = async (label) => {
    const value = await ev('document.documentElement.scrollWidth <= innerWidth + 1');
    check(`${label} 无页面级横向溢出`, value);
  };
  const contrast = async (foreground, background) => {
    const fg = await ev(foreground);
    const bg = background;
    const parse = (value) => {
      const hex = value.trim().startsWith('#');
      const values = hex ? [1, 3, 5].map((index) => parseInt(value.trim().slice(index, index + 2), 16)) : value.match(/[\d.]+/g).map(Number);
      return values.map((channel) => {
        const c = channel / 255;
        return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
      });
    };
    const luminance = (value) => {
      const [r, g, b] = parse(value);
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const a = luminance(fg), b = luminance(bg);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  };
  const token = (name) => `getComputedStyle(document.documentElement).getPropertyValue('${name}').trim()`;
  const key = async (keyValue, code, modifiers = 0) => {
    const specialCodes = { Enter: 13, Escape: 27 };
    const virtualCode = specialCodes[keyValue] || keyValue.toUpperCase().charCodeAt(0);
    await S('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyValue, code, modifiers, windowsVirtualKeyCode: virtualCode, nativeVirtualKeyCode: virtualCode });
    await S('Input.dispatchKeyEvent', { type: 'keyUp', key: keyValue, code, modifiers, windowsVirtualKeyCode: virtualCode, nativeVirtualKeyCode: virtualCode });
  };
  const setEditor = async (suffix) => {
    await ev(`(() => {
      const el = document.querySelector('.code-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, el.value + ${JSON.stringify(suffix)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  };

  await assertText('docker-compose.yml');
  await noOverflow('1440px');
  check('浅色次要文本对比度至少 4.5:1', await contrast(token('--text-muted'), '#edf2f7') >= 4.5);
  check('代码注释对比度至少 4.5:1', await contrast(token('--code-comment'), '#ffffff') >= 4.5);
  await capture('prototype-desktop-light');
  for (const [width, height, name] of [[1024, 768, 'prototype-tablet-1024'], [768, 1024, 'prototype-tablet-768']]) {
    await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(180);
    await noOverflow(`${width}px`);
    await capture(name);
  }
  await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await setEditor('\n# browser-smoke-test\n');
  await clickText('保存', '.save-button');
  await sleep(850);
  await assertText('已保存到 NAS · r19');
  check('保存后清除未保存状态', await ev(`!document.querySelector('.editor-tab .dirty-dot')`));
  await ev(`document.querySelector('.editor-tab.active .tab-close').click()`);
  await clickText('最近打开');
  await clickText('docker-compose.yml', '.recent-row');
  check('保存后关闭重开仍保留内容', await ev(`document.querySelector('.code-input').value.includes('browser-smoke-test')`));
  await setEditor('\n# draft-restore-after-close\n');
  await ev(`document.querySelector('.editor-tab.active .tab-close').click()`);
  await clickText('不保存关闭');
  await clickText('docker-compose.yml', '.recent-row');
  check('不保存关闭可恢复草稿', await ev(`document.querySelector('.code-input').value.includes('draft-restore-after-close') && !!document.querySelector('.editor-tab .dirty-dot')`));
  await ev(`document.querySelector('.editor-tab.active .tab-close').click()`);
  await clickText('保存并关闭');
  check('保存并关闭期间编辑器只读', await ev(`document.querySelector('.code-input').readOnly`));
  await setEditor('\n# must-not-overwrite-concurrent-edit\n');
  await clickText('README.md', '.tab-main');
  await sleep(850);
  check('保存关闭不覆盖其他标签或活动状态', await ev(`document.querySelector('.editor-tab.active').textContent.includes('README.md') && !document.querySelector('.code-input').value.includes('must-not-overwrite-concurrent-edit')`));
  await clickText('docker-compose.yml', '.recent-row');
  check('保存并关闭后重开为已保存状态', await ev(`document.querySelector('.code-input').value.includes('draft-restore-after-close') && !document.querySelector('.editor-tab .dirty-dot')`));
  await ev(`document.querySelector('.editor-more-menu').open = true`);
  await clickText('另存为副本', '.editor-more-menu button');
  check('工具栏另存保留文本且不传点击事件', await ev(`typeof document.querySelector('.code-input').value === 'string' && document.querySelector('.code-input').value.includes('draft-restore-after-close') && document.querySelector('.editor-tab.active').textContent.includes('.local.yml')`));

  await scenario('Markdown 分屏');
  check('Markdown 预览存在', await ev(`!!document.querySelector('.markdown-preview')`));
  await capture('prototype-markdown');

  await scenario('查找与替换');
  check('查找面板已打开', await ev(`!!document.querySelector('.find-widget')`));
  await clickText('显示替换');
  await ev(`(() => { const el = document.querySelector('.replace-row input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'listen:'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await clickText('全部替换');
  await clickText('确认替换');
  check('替换修改文件内容', await ev(`document.querySelector('.code-input').value.includes('listen:')`));
  await setEditor(`\n${'x'.repeat(420)}`);
  await clickText('切换自动换行');
  check('自动换行状态生效', await ev(`document.querySelector('.code-stage').classList.contains('is-wrapped')`));
  await sleep(180);
  check('长行折行后行号高度同步', await ev(`(() => { const rows = [...document.querySelectorAll('.line-numbers span')]; return rows.length > 1 && rows.at(-1).getBoundingClientRect().height > rows[0].getBoundingClientRect().height; })()`));
  check('高亮层与输入层换行宽度一致', await ev(`Math.abs(document.querySelector('.code-highlight').getBoundingClientRect().width - document.querySelector('.code-input').getBoundingClientRect().width) < 1`));
  await ev(`(() => { const el = document.querySelector('.code-input'); el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll', { bubbles: true })); return true; })()`);
  await capture('prototype-wrap-long');
  await clickText('切换自动换行');

  await scenario('外部修改冲突');
  await assertText('文件已被外部修改');
  await clickText('比较差异');
  await assertText('版本差异');
  await capture('prototype-conflict-diff');
  await clickText('两边都保留');
  await assertText('.local.yml');

  await scenario('草稿恢复');
  await key('Escape', 'Escape');
  await assertText('发现可恢复的草稿');
  await clickText('查看草稿');
  await clickText('恢复草稿');
  await assertText('草稿已恢复，尚未写入 NAS');
  check('草稿内容已恢复', await ev(`document.querySelector('.code-input').value.includes('GB18030')`));

  await scenario('草稿基线冲突');
  await clickText('比较并恢复');
  await clickText('使用 NAS 版本');
  check('草稿冲突使用 NAS 内容与界面一致', await ev(`document.querySelector('.code-input').value.includes('[x] 已验证 GB18030') && !document.querySelector('.editor-tab .dirty-dot') && document.querySelector('.status-bar').innerText.includes('基线 r8')`));

  await scenario('草稿基线冲突');
  await clickText('比较并恢复');
  await clickText('两边都保留');
  check('两边都保留创建包含草稿的副本', await ev(`document.querySelector('.code-input').value.includes('增加冲突比较与草稿恢复') && document.querySelector('.editor-tab.active').textContent.includes('README.local.md') && !!document.querySelector('.editor-tab .dirty-dot') && document.querySelector('.status-bar').innerText.includes('基线 r0')`));

  await scenario('草稿基线冲突');
  await clickText('比较并恢复');
  await assertText('NAS r8 对比草稿 r7');
  await clickText('保留我的修改');
  await assertText('已比较并恢复草稿，尚未写入 NAS');
  check('保留我的草稿内容与基线正确', await ev(`document.querySelector('.code-input').value.includes('验证 GB18030 与 CRLF 保真') && !!document.querySelector('.editor-tab .dirty-dot') && document.querySelector('.status-bar').innerText.includes('基线 r8')`));

  await scenario('只读权限');
  await assertText('你没有此文件的写入权限');
  check('只读时保存禁用', await ev(`document.querySelector('.save-button').disabled`));
  await clickText('查找与替换');
  check('只读替换入口禁用', await ev(`document.querySelector('button[aria-label="只读文件不能替换"]').disabled`));
  check('只读状态栏标记', await ev(`document.querySelector('.status-bar').innerText.includes('只读')`));
  await clickText('另存为副本', '.notice.info > button');
  check('只读直接另存保留文本', await ev(`typeof document.querySelector('.code-input').value === 'string' && document.querySelector('.code-input').value.includes('ports:') && document.querySelector('.editor-tab.active').textContent.includes('.local.yml')`));

  await scenario('离线编辑');
  await clickText('保留草稿', '.save-button');
  await assertText('尚未写入 NAS');
  check('离线时不清除修改状态', await ev(`!!document.querySelector('.editor-tab .dirty-dot')`));

  await scenario('大文件安全模式');
  await assertText('大文件安全模式');
  check('大文件编辑器只读', await ev(`document.querySelector('.code-input').readOnly`));

  await scenario('不支持二进制');
  await assertText('不支持以文本方式编辑二进制文件');
  await ev(`document.querySelector('.editor-more-menu').open = true`);
  check('二进制禁止另存为可编辑副本', await ev(`[...document.querySelectorAll('.editor-more-menu button')].find(e => e.textContent.includes('另存为副本')).disabled`));

  await scenario('保存失败');
  await clickText('保存', '.save-button');
  await assertText('保存失败：磁盘空间不足');
  check('保存失败后修改未丢失', await ev(`document.querySelector('.code-input').value.includes('尚未写入的新配置')`));
  await clickText('重试保存');
  await sleep(850);
  await assertText('已保存到 NAS · r19');

  await scenario('保存失败');
  await clickText('另存副本', '.notice.error > button:last-of-type');
  check('保存失败直接另存保留草稿文本', await ev(`typeof document.querySelector('.code-input').value === 'string' && document.querySelector('.code-input').value.includes('尚未写入的新配置') && document.querySelector('.editor-tab.active').textContent.includes('.local.yml')`));

  await scenario('草稿保存失败');
  await assertText('仅当前标签持有修改');
  check('草稿失败不显示成功保留状态', await ev(`document.querySelector('.status-bar').innerText.includes('仅当前标签持有修改') && !document.querySelector('.status-bar').innerText.includes('草稿已保留')`));
  await clickText('重试草稿保存');
  await assertText('草稿保存已恢复');

  await scenario('首次目录授权');
  await assertText('选择授权目录');
  await assertText('尚未授权目录');
  await capture('prototype-authorization');
  await clickText('授权并打开');
  await assertText('已授权 /我的文件（模拟）');

  await scenario('空工作区');
  await assertText('从文件开始');
  await capture('prototype-empty');
  await clickText('新建文件');
  await key('?', 'Slash', 8);
  check('输入框中的问号不触发快捷键指南', await ev(`document.querySelector('#modal-title').textContent === '新建文本文件'`));
  await clickText('创建文件');
  await assertText('untitled.txt');
  await ev(`document.querySelector('.editor-tab.active .tab-close').click()`);
  await assertText('关闭未保存的文件？');
  await clickText('不保存关闭');
  await assertText('从文件开始');
  await clickText('新建文件夹');
  check('新建入口可切换为文件夹', await ev(`document.querySelector('#modal-title').textContent === '新建文件夹'`));
  await clickText('创建文件夹');
  check('新文件夹出现在文件树', await ev(`[...document.querySelectorAll('.file-tree .tree-row')].some(e => e.textContent.trim() === '新文件夹')`));
  await clickText('新建文件夹');
  await clickText('创建文件夹');
  await assertText('同名文件夹已存在');

  await scenario('文件加载中');
  await assertText('正在从 NAS 读取');
  await clickText('取消读取');
  await assertText('从文件开始');
  await scenario('读取失败');
  await assertText('无法读取 docker-compose.yml');
  check('读取失败禁止查找替换', await ev(`document.querySelector('button[aria-label="查找与替换"]').disabled`));
  check('读取失败禁止保存', await ev(`document.querySelector('.save-button').disabled`));
  await ev(`document.querySelector('.editor-more-menu').open = true`);
  check('读取失败禁止另存隐藏旧内容', await ev(`[...document.querySelectorAll('.editor-more-menu button')].find(e => e.textContent.includes('另存为副本')).disabled`));
  await clickText('重新读取');
  check('读取失败可恢复', await ev(`!!document.querySelector('.code-input')`));

  await scenario('编辑器设置');
  await assertText('设置只在当前原型页面内生效');
  await clickText('深色主题', '[role="switch"]');
  check('深色主题已应用', await ev(`document.documentElement.dataset.theme === 'dark'`));
  check('深色主要按钮对比度至少 4.5:1', await contrast(token('--accent-action'), '#ffffff') >= 4.5);
  check('深色危险按钮对比度至少 4.5:1', await contrast(token('--danger-action'), '#ffffff') >= 4.5);
  await ev(`document.querySelector('.modal-heading .icon-button').click()`);
  await capture('prototype-desktop-dark');

  await key('k', 'KeyK', 2);
  check('Ctrl+K 打开命令面板', await ev(`document.querySelector('.palette-search input')?.placeholder.includes('搜索文件')`));
  check('命令面板具备可访问名称', await ev(`document.querySelector('#modal-title').textContent === '快速打开'`));
  await key('Escape', 'Escape');
  await key('p', 'KeyP', 2);
  check('Ctrl+P 打开命令面板', await ev(`document.querySelector('.palette-search input')?.placeholder.includes('搜索文件')`));
  await ev(`(() => { const el = document.querySelector('.palette-search input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'README'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await key('Enter', 'Enter');
  await assertText('README.md');
  await key('Escape', 'Escape');

  await scenario('标准编辑');
  await clickText('浅色主题');
  await S('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(220);
  await noOverflow('390px');
  check('移动端主要触控目标至少 44px', await ev(`document.querySelector('.save-button').getBoundingClientRect().height >= 44 && document.querySelector('button[aria-label="打开文件树"]').getBoundingClientRect().height >= 44`));
  await capture('prototype-mobile-light');
  await clickText('打开文件树');
  check('移动端文件抽屉打开', await ev(`document.querySelector('.file-sidebar').classList.contains('mobile-open')`));
  check('抽屉打开后焦点进入内部', await ev(`document.activeElement.closest('.file-sidebar') !== null`));
  await key('Tab', 'Tab');
  check('Tab 保持在抽屉焦点范围', await ev(`document.activeElement.closest('.file-sidebar') !== null`));
  await capture('prototype-mobile-files');
  await key('Escape', 'Escape');
  check('Escape 关闭抽屉并归还焦点', await ev(`!document.querySelector('.file-sidebar').classList.contains('mobile-open') && document.activeElement.getAttribute('aria-label') === '打开文件树'`));
  check('关闭抽屉后背景恢复交互', await ev(`!document.querySelector('.app-main').inert && !document.querySelector('.app-header').inert`));
  await scenario('外部修改冲突');
  await capture('prototype-mobile-conflict');
  await noOverflow('移动端冲突弹层');
  await key('Escape', 'Escape');

  check('无运行时控制台错误', results.consoleErrors.length === 0);
  check('无外部网络请求', results.externalRequests.length === 0);
  results.status = 'passed';
} catch (error) {
  results.status = 'failed';
  results.failure = error.stack || String(error);
  console.error(`FAIL ${error.message}`);
  process.exitCode = 1;
} finally {
  results.finishedAt = new Date().toISOString();
  saveResults();
  try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch {}
  cleanup();
  console.log(`结果：${results.status}，${results.checks.length} 项通过，截图 ${results.screenshots.length} 张`);
}
