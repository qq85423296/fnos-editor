# 生产应用目录

- `web/`：React + TypeScript + CodeMirror 6 正式前端，继承原型设计令牌和状态契约。
- `server/`：Go 非 Root 文件服务，负责 fnOS 开放 API、UID ACL、路径约束、文件读写、编码、revision、草稿与恢复。

当前工程骨架、构建脚本和本机 mock 集成测试已实现。真实 fnOS 阶段 0 PoC 尚未开始；详见 `docs/ROADMAP.md`、`docs/VERIFICATION.md` 及各子项目 README。
