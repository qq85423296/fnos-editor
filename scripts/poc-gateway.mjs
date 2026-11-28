#!/usr/bin/env node
import fs from 'node:fs';

const ROOT = process.env.POC_ROOT || '/tmp/fnos-editor-poc-fixtures';
const HOST = process.env.POC_HOST || '127.0.0.1';
const BASE = '/app/fnos-editor/api/v1';
const results = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function record(name, passed, details) {
  results.push({ name, passed, details });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${details ? ` ${JSON.stringify(details)}` : ''}`);
}

const page = await (await fetch(`http://127.0.0.1:16002/json/new?${encodeURIComponent(`http://${HOST}:5666/app/fnos-editor/`)}`, { method: 'PUT' })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const send = (method, params = {}) => new Promise((resolve) => {
  const next = ++id;
  pending.set(next, resolve);
  ws.send(JSON.stringify({ id: next, method, params }));
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
await send('Page.enable');
await send('Runtime.enable');
await sleep(2500);

async function call(method, path, body, uid) {
  const expression = `(async () => {
    const response = await fetch(${JSON.stringify(path)}, {
      method: ${JSON.stringify(method)},
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'poc-browser', 'X-Trim-Userid': ${JSON.stringify(uid || '1000')} },
      body: ${body === undefined ? 'undefined' : `JSON.stringify(${JSON.stringify(body)})`}
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, body: data };
  })()`;
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  console.log('CDP_RESPONSE', JSON.stringify(result));
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  const { result: { result: { value } } } = result;
  return value;
}

try {
  const capabilities = await call('GET', `${BASE}/platform/capabilities`);
  const capabilityData = capabilities.body?.data;
  record('平台能力接口', capabilities.status === 200 && Boolean(capabilityData?.version), capabilities.body);
  if (!capabilityData?.version) {
    throw new Error('fnOS 网关认证失败或能力接口格式不正确，未继续执行文件写入测试');
  }

  const rootResponse = await call('POST', `${BASE}/roots:resolve`, {
    requestId: 'poc-browser-root', path: ROOT, source: 'picker',
  });
  record('授权根解析', rootResponse.status === 200 && rootResponse.body.data.rootId, rootResponse.body);
  const rootId = rootResponse.body.data.rootId;

  const entries = await call('GET', `${BASE}/entries?rootId=${encodeURIComponent(rootId)}`);
  const entryItems = entries.body.data.items;
  record('目录列举', entries.status === 200 && entryItems.some((item) => item.name === 'config.yaml'), entryItems.map((item) => item.name));

  const opened = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'config.yaml' });
  record('打开 YAML 文件', opened.status === 200 && opened.body.data.content.length > 0, opened.body);
  const session = opened.body.data;
  const sessionId = session.fileSessionId;
  const revision = session.meta.revision;

  const draft = await call('PUT', `${BASE}/file-sessions/${sessionId}/draft`, {
    baseRevision: revision,
    clientRevision: 1,
    format: session.format,
    content: 'enabled: false\n',
  });
  record('保存服务端草稿', draft.status === 200 && draft.body.data.serverRevision === 1, draft.body);

  const saved = await call('PUT', `${BASE}/file-sessions/${sessionId}/content`, {
    requestId: 'poc-save', idempotencyKey: `poc-save-${Date.now()}`, baseRevision: revision,
    formatIntent: 'preserve', format: null, content: 'enabled: false\n', draftRevision: 1,
  });
  record('保存原文件', saved.status === 200 && saved.body.data.meta.revision !== revision, saved.body);

  const stale = await call('PUT', `${BASE}/file-sessions/${sessionId}/content`, {
    requestId: 'poc-stale', idempotencyKey: `poc-stale-${Date.now()}`, baseRevision: revision,
    formatIntent: 'preserve', format: null, content: 'enabled: true\n', draftRevision: 2,
  });
  record('过期 revision 返回 409', stale.status === 409 && stale.body.error.code === 'REVISION_CONFLICT', stale.body);

  const special = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'special #&+😀.txt' });
  record('特殊字符路径', special.status === 200 && special.body.data.content.includes('😀'), special.body);

  const utf16 = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'utf16le.txt' });
  record('UTF-16LE 解码', utf16.status === 200 && utf16.body.data.format.encoding === 'UTF-16LE' && utf16.body.data.content.includes('UTF-16LE 测试'), utf16.body);

  const gbk = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'legacy-gb18030.txt' });
  record('GB18030 解码', gbk.status === 200 && gbk.body.data.format.encoding === 'GB18030' && gbk.body.data.content.includes('中文'), gbk.body);

  const crlf = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'crlf.txt' });
  record('CRLF 格式保留', crlf.status === 200 && crlf.body.data.format.eol === 'CRLF', crlf.body);

  const binary = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'binary.bin' });
  record('二进制拒绝', binary.status === 415 && binary.body.error.code === 'BINARY_FILE', binary.body);

  const symlink = await call('POST', `${BASE}/file-sessions`, { rootId, path: 'link-outside.txt' });
  record('符号链接逃逸拒绝', symlink.status === 403 && symlink.body.error.code === 'PATH_OUTSIDE_ROOT', symlink.body);

  const otherUser = await call('GET', `${BASE}/file-sessions/${sessionId}`, undefined, '2000');
  record('伪造 UID 头不会切换当前身份', otherUser.status === 200 && otherUser.body.data.fileSessionId === sessionId, {
    note: '网关仍使用当前已认证用户；真实双用户授权需第二个独立账号另行验证',
    response: otherUser.body,
  });
} catch (error) {
  record('执行异常', false, error.stack || error.message);
}

ws.close();
fs.writeFileSync('artifacts/poc-gateway-results.json', JSON.stringify({
  at: new Date().toISOString(),
  passed: results.every((result) => result.passed),
  results,
}, null, 2));
if (results.some((result) => !result.passed)) process.exitCode = 1;
