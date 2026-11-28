# fnOS 文件编辑器交互原型

> 日期：2026-11-24  
> 状态：TypeScript／Vite 构建与 85 项浏览器检查通过；独立评审超时未裁决

## 1. 用途与边界

本目录用于评审 **fnOS 官方应用外壳＋VS Code 编辑习惯** 的界面、交互和关键状态。

**所有文件、目录、日志、配置、revision、冲突、离线、草稿和保存结果均为模拟数据或模拟行为。原型不连接真实 NAS，不执行真实 NAS 文件读取、写入、删除、授权或 ACL 检查。**

因此：

- “保存成功”场景不证明原文件已经持久化；
- “大文件”场景不证明性能或内存能力；
- “授权／只读”场景不证明 fnOS 权限正确；
- 浏览器本地状态即使被保存，也不等于服务端草稿或 NAS 原文件已保存；
- 原型不是可安装的 fnOS FPK，也不应暴露到公共网络。

## 2. 技术形态

- React；
- TypeScript；
- Vite；
- 合成 fixtures 与场景切换；
- 演示级语法高亮和 Markdown 展示。

当前依赖清单未包含 CodeMirror。演示高亮与 Markdown 组件只服务于视觉和布局评审，不能视为生产语法解析、CommonMark 兼容或 XSS 防护方案。

## 3. 本地命令

准备可用的 Node.js 与 npm 环境。具体 Node.js 版本兼容结果尚待验证，本说明不虚构最低版本。

```bash
cd prototype
npm install
npm run dev
```

开发脚本为 `vite --host 127.0.0.1`，配置端口为 `37300`（与 DSH 任务端口段一致）。启动后按终端实际输出访问，默认目标为 `http://127.0.0.1:37300`；本次文档任务没有启动该服务。

类型检查与生产构建：

```bash
npm run build
```

该脚本依次执行 `tsc --noEmit` 和 `vite build`。

预览构建产物：

```bash
npm run preview
```

预览脚本为 `vite preview --host 127.0.0.1`，配置端口为 `37301`。应先成功构建，再按终端输出访问，默认目标为 `http://127.0.0.1:37301`。

只需要 TypeScript 检查时可执行：

```bash
npm run typecheck
```

构建后运行全场景浏览器检查（需要可用的 Chromium／Chrome headless-shell）：

```bash
CHROME_PATH=/absolute/path/to/chrome-headless-shell npm run test:browser
```

该脚本覆盖 85 项操作与断言，并在 `artifacts/` 输出 12 张截图和 `smoke-results.json`；它从任意工作目录定位项目根目录。交付截图可用以下命令复核：

```bash
cd prototype
node ../scripts/check-artifacts.mjs
```

以上命令均需要实际执行并记录结果；README 中存在命令不代表已经通过。

## 4. 模拟场景

原型场景模型覆盖：

| 类别 | 场景 |
|---|---|
| 基础 | 标准编辑、空工作区、文件加载中 |
| 授权与权限 | 首次目录授权、只读权限 |
| 错误 | 读取失败、保存失败 |
| 可靠性 | 离线编辑、草稿恢复、外部修改冲突 |
| 文件能力 | 新建文件、新建文件夹、大文件安全模式、Markdown 分屏 |
| 工具 | 查找与替换、编辑器设置、快捷键指南 |

响应式范围还包括桌面／移动布局、亮暗主题、文件树抽屉、冲突处理、保存状态和键盘操作。完整契约见[UI 状态与生产验证矩阵](../docs/design/02-ui-state-matrix.md)。

## 5. 合成数据说明

主要模拟内容位于 [`src/data/fixtures.ts`](src/data/fixtures.ts)，类型位于 [`src/types.ts`](src/types.ts)。

| 模拟文件 | 用途 |
|---|---|
| `docker-compose.yml` | YAML 编辑与常规保存场景 |
| `README.md` | Markdown 源码／预览 |
| `nginx.conf` | NGINX 配置与统一网关示例文本 |
| `settings.json` | JSON 配置编辑 |
| `.env.example` | 环境变量样式；明确为合成占位，不含真实凭据 |
| `media-server.log` | 大日志、只读和外部更新场景 |

`media-server.log` 的可见“大文件”属性是合成场景标记，当前 fixture 生成的是有限演示行数，**不能把其标称大小当作真实性能测试数据**。生产大文件验收必须使用[共享测试数据规划](../docs/STRUCTURE.md)中定义的可重复样本。

原型中的 `/我的文件/...` 路径、修订号、修改时间、文件大小、权限和日志内容均为虚构。示例配置文本也不应复制为生产 fnOS 配置依据。

## 6. 未来迁移到 CodeMirror 6 的注意事项

### 6.1 保持原型与生产内核边界

- 视觉设计、状态矩阵和可访问性契约可以复用；
- 演示级正则高亮和 Markdown 组件不能直接作为生产解析／安全边界；
- 模拟保存、模拟冲突和 fixtures 不应进入 `apps/web` 的正式请求路径；
- 生产内核按 [ADR-001](../docs/decisions/ADR-001-codemirror.md) 使用 CodeMirror 6＋Lezer。

### 6.2 文档模型与 revision

原型 `FileItem.revision` 是简单数字，生产 API 的 revision 是服务端不透明字符串。迁移时不能直接沿用数字比较：

1. 使用正式 `fileSessionId`、baseRevision、DocumentFormat 和文件元数据；
2. 编辑正文由 CodeMirror EditorState／Transaction 管理；
3. 保存成功后以服务端返回的新 revision 为准；
4. 高亮、滚动、光标和面板状态不应置脏文件；
5. 草稿另用 clientRevision，不与原文件 revision 混用。

相关字段以[API 合约](../docs/architecture/03-api-contract.md)为准。

### 6.3 编辑器适配层

- 使用统一 Adapter 创建、更新和销毁 EditorView，标签切换时正确释放资源；
- 语言包按需加载，主题、自动换行、行号等使用可重配置扩展；
- 所有正文变更通过事务进入 dirty／草稿流程，避免 DOM 与 EditorState 双写；
- 快捷键、中文输入法、Emoji、组合字符、多光标、撤销和查找必须单独回归；
- 大文件先进入安全模式或只读分块查看，不把整个文件交给编辑器后再测试是否卡死。

### 6.4 草稿、冲突与保存

- 草稿防抖写服务端，按 UID 和文件会话隔离；
- 离线时区分本地未同步、草稿已接收和原文件已保存；
- 冲突使用 baseRevision 和当前版本 Diff，禁止用原型中的简单切换代替真实冲突协议；
- 保存重试使用 idempotencyKey，不能因超时直接重复覆盖；
- 只有服务端完成保存契约后才清除 dirty 和离开提示。

### 6.5 Markdown 与安全

- 生产预览默认禁用原始 HTML，采用经评审的安全渲染与链接策略；
- 图片和相对资源必须经同 UID ACL 的文件服务；
- 文件名、路径、Markdown 和错误文本按不可信输入处理；
- 必须执行脚本、事件属性、危险 SVG／链接和跨用户资源测试，不能沿用“演示页面没出问题”作为安全结论。

## 7. 当前验证结果与剩余边界

已于 2026-11-24 实际执行：

- [x] 安装 React／Vite 必要依赖，使用独立 npm 缓存，不修改系统权限；
- [x] `npm run typecheck`；
- [x] `npm run build`；
- [x] 通过本地静态服务在 Chromium 中检查生产构建；
- [x] 85 项浏览器操作与断言，结果见 `artifacts/smoke-results.json`；
- [x] 1440、1024、768、390 四种宽度及 12 张真实渲染截图；
- [x] 亮暗主题、移动端文件抽屉、Ctrl+P／Ctrl+K／Escape、保存、冲突、草稿、查找替换、新建与关闭文件；
- [x] 无运行时控制台错误、无外部网络请求、无页面级横向溢出；
- [x] 桌面／移动性能检查 0 FAIL，只有宿主 CPU 高负载 WARN。

仍需后续验证：

- [ ] `npm run dev` 与 `npm run preview` 的长期运行状态；
- [ ] 中文输入法、屏幕阅读器、完整 Tab 顺序及真实辅助技术；
- [ ] fnOS App WebView、独立浏览器与 iframe 宿主；
- [ ] CodeMirror 6 迁移与真实 NAS、文件权限、编码、revision 和恢复 PoC；
- [ ] x86／ARM FPK、签名、安装、升级与卸载。

详细结果持续记录在[验证记录](../docs/VERIFICATION.md)。
