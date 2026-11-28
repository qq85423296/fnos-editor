# React 生产前端

## 命令

```bash
cd apps/web
npm install
npm run typecheck
npm run build
npm run dev
```

开发服务默认监听 `127.0.0.1:37000`，构建预览为 `127.0.0.1:37001`。

## 当前范围

- CodeMirror 6 适配层与 React 文件会话状态；
- fnOS REST API 客户端；
- 文件树、标签、编辑区、保存状态和基础错误界面；
- 本地静态资源，构建产物由 Go 后端经统一网关托管。

语言包懒加载、完整查找界面、Markdown 安全预览、冲突 Diff、fnOS JS SDK 和移动宿主仍待完善。当前构建存在单 chunk 超过 500 kB 的警告，需后续代码分割。当前成果不等于 fnOS 真机兼容或生产能力验收。
