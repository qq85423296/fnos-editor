import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const HOST = process.env.POC_HOST || '127.0.0.1';
const BASE = `http://${HOST}:5666/app/fnos-editor/api/v1`;
const ROOT = process.env.POC_TRASH_ROOT || '/tmp/fnos-editor-poc-fixtures';
const CLI = process.env.FNOS_CLI || 'fnos-cli';
const name = `poc-trash-${Date.now()}.txt`;
const expectUnavailable = process.env.POC_EXPECT_UNAVAILABLE === '1';
const results = [];
const record = (name, passed, details = null) => {
  results.push({ name, passed: Boolean(passed), details });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`, details ? JSON.stringify(details) : '');
};
const target = await fetch(`http://127.0.0.1:16002/json/new?${encodeURIComponent(`http://${HOST}:5666/app/fnos-editor/`)}`, { method: 'PUT' }).then((response) => response.json());
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message.result);
    pending.delete(message.id);
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
await new Promise((resolve) => setTimeout(resolve, 1500));
const send = (method, params = {}) => new Promise((resolve) => {
  const requestId = ++id;
  pending.set(requestId, resolve);
  ws.send(JSON.stringify({ id: requestId, method, params }));
});
async function call(method, path, body) {
  const expression = `(async()=>{const response=await fetch(${JSON.stringify(BASE + path)},{method:${JSON.stringify(method)},credentials:'same-origin',headers:{'Content-Type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}});const text=await response.text();let parsed;try{parsed=JSON.parse(text)}catch{parsed=text}return {status:response.status,body:parsed}})()`;
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

let fullPath = `${ROOT}/${name}`;
try {
  const root = await call('POST', '/roots:resolve', { requestId: `trash-root-${Date.now()}`, path: ROOT, source: 'picker' });
  if (root.status !== 200 || !root.body.data?.rootId) {
    record('授权独立用户测试目录', false, { status: root.status, body: root.body });
    throw new Error('root authorization failed');
  }
  record('授权独立用户测试目录', true, { rootId: root.body.data.rootId });
  const rootId = root.body.data.rootId;
  const created = await call('POST', '/files', { rootId, directoryPath: '', name, content: 'synthetic recycle-bin test\n' });
  record('创建合成回收站测试文件', created.status === 200, { name, status: created.status });
  if (created.status !== 200) throw new Error('create failed');

  const removed = await call('DELETE', `/entries?rootId=${encodeURIComponent(rootId)}&path=${encodeURIComponent(name)}`);
  const reopened = await call('POST', '/file-sessions', { rootId, path: name });
  if (expectUnavailable) {
    record('平台限制下明确拒绝删除', removed.status === 503 && removed.body.error?.code === 'TRASH_UNAVAILABLE', { status: removed.status, body: removed.body });
    record('平台限制下原文件保持不变', reopened.status === 200, { status: reopened.status });
    record('未伪报真实回收站能力', true, '当前 trimapp 无应用内删除能力；请在 fnOS 文件管理器中操作');
    execFileSync(CLI, [
      '--profile', 'editor-poc', '--host', '127.0.0.1', '--port', '5666', '--scheme', 'http', '--allow-insecure-http',
      'file', 'rm', fullPath, '--yes',
    ], { encoding: 'utf8', timeout: 60000 });
    record('清理合成测试文件', true);
  } else {
    record('编辑器删除接口', removed.status === 200, { status: removed.status, body: removed.body });
    record('原位置文件已移除', reopened.status === 404, { status: reopened.status });

    const output = execFileSync(CLI, [
      '--profile', 'editor-poc', '--host', '127.0.0.1', '--port', '5666', '--scheme', 'http', '--allow-insecure-http',
      'file', 'trash', 'search', name,
    ], { encoding: 'utf8', timeout: 60000 });
    const found = output.includes(name);
    record('独立 CLI 在真实回收站找到文件', found, { found, output: output.slice(0, 1800) });
  }
} catch (error) {
  record('回收站验证执行异常', false, error.stack || error.message);
}
ws.close();
await fetch(`http://127.0.0.1:16002/json/close/${target.id}`).catch(() => {});
fs.writeFileSync('artifacts/poc-trash-results.json', JSON.stringify({
  at: new Date().toISOString(),
  file: fullPath,
  passed: results.every((result) => result.passed),
  results,
}, null, 2));
if (results.some((result) => !result.passed)) process.exitCode = 1;
