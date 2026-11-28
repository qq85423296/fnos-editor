# 现有竞品：万能编辑器（all.editor）

> 日期：2026-11-24  
> 状态：调研基线（公开源码快照已核查；商店 2.1.5 待 FPK／真机复核）

## 1. 调研对象与证据边界

用户确认的现有软件为 qilinzhu 的 **万能编辑器 2.1.5**。本次公开源码核查对象为 [FNOSP/all.editor](https://github.com/FNOSP/all.editor)，固定提交为 [`3736e4a71997045859027c3e0d718e686145af18`](https://github.com/FNOSP/all.editor/commit/3736e4a71997045859027c3e0d718e686145af18)。

必须保留以下版本边界：

- 公开 `main` 的 [manifest](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/manifest#L1-L13) 为 `version=2.0.2`、`arch=x86_64`；
- 公开最新 Release/Tag 为 [v2.1.1](https://github.com/FNOSP/all.editor/releases/tag/v2.1.1)，其 manifest 同样未同步到 2.1.1；
- 商店信息来自用户提供的界面文字，本次没有取得商店 2.1.5 的 FPK 或独立公开商店 URL；
- 下文中的代码事实只代表公开快照，不能直接断言商店 2.1.5 的全部行为；
- 商店介绍提及上游 `document`，但公开仓库没有给出可核实的仓库 URL、submodule 或完整集成代码，不能将它等同于其他同名项目；
- 本次不独立证明“应用中心只有这一款相关应用”。

标记约定：

- **【公开快照】**：能在上述提交中直接核查；
- **【商店／文档声称】**：来自用户提供的商店介绍、README 或 Release；
- **【待复核】**：需要商店 FPK、fnOS 网关或真机行为才能判断。

## 2. 实现方式

### 2.1 fnOS 原生应用形态【公开快照】

该项目采用 fnOS 原生应用包结构，而非单纯 PWA：

- [manifest](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/manifest#L1-L13) 声明应用名、桌面入口、维护者和架构；
- [UI config](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/ui/config#L1-L56) 注册 `/cgi/ThirdParty/all.editor/index.cgi`、iframe、文件类型和 `allUsers:false`；
- [config/privilege](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/config/privilege#L1-L5) 声明 `run-as=root`；
- [config/resource](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/config/resource#L1-L14) 声明数据共享目录；
- [index.cgi](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/ui/index.cgi#L1-L18) 输出前端页面，[api.cgi](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/ui/api.cgi#L1-L3) 调用随包后端。

随包后端为 x86-64 Node/pkg 可执行文件，约 41.15 MiB。`cmd/main` 主要负责默认配置复制，实际请求经 CGI 触发。仓库中的 `backend/server.js` 是另一套可选 Express 服务，不能直接等同于生产 CGI 路径。

### 2.2 前端与编辑路径【公开快照】

公开版本存在两条编辑链路：

1. **简易文本路径**：[`displayText`](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/server/dist/index.html#L1726-L1796) 使用 `response.text()` 全量读取，正文转义后放入原生 `textarea`，提供行号、自动换行、撤销、全选和保存。
2. **React 富编辑路径**：随包压缩资源中含 React 与 CodeMirror 5，提供语言模式、只读／编辑切换、撤销重做、脏状态、快捷键和离开提醒。文件经 fnOS 下载接口取得，保存前查询权限，再通过系统上传接口写入。

包内还存在较大的 Monaco 资源，但默认 `textarea` 路径不是 Monaco，已核到的 React 富路径使用 CodeMirror；不能仅凭资源存在判断主内核。

### 2.3 文件管理、预览与配置【公开快照】

- 有内置目录列表、地址栏、面包屑和文件关联；
- PDF.js 与 Worker、图片、JS、CSS 均随包分发，可离线加载；
- 默认目录来自 [config.json](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/server/config.json#L1-L5)，README 要求管理员手工调整；
- PDF 预览包含缩放、移动页码等逻辑；
- 设置主要覆盖默认目录、语法模式和自动换行，未核到多用户独立服务端设置。

### 2.4 Office 与 `document`【声称，未形成代码闭环】

[README](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/README.md#L5-L8) 声称支持 Office 文件预览和编辑，商店介绍也提及 Office 与 `document`。但公开快照中未核到专门的 Office 解析、编辑或完整集成，公开文件关联列表也未覆盖这些后缀。

因此，**Office 的实际引擎、格式保真度、`document` 身份及商店 2.1.5 实现均待复核**。

## 3. 可借鉴的优点

1. **fnOS 集成真实存在**：文件关联、CGI、系统上传、权限查询和路径跳转均落到公开代码，而非只停留在宣传层。
2. **轻量／富编辑双路径务实**：简单文本可以避免富编辑器初始化成本，复杂文本仍有语法模式可用。
3. **离线资源完整**：符合 NAS 内网、弱外网和隐私场景。
4. **已有编辑体验细节**：语法模式、只读／编辑切换、撤销重做、自动换行、脏状态和未保存提醒值得保留为自研基线。
5. **富路径复用系统能力**：上传前检查权限，并使用 fnOS 上传机制，而不是完全自造一套鉴权。
6. **正文输出有转义意识**：简易正文写入 HTML 前进行了字符转义。

## 4. 缺点与风险

### 4.1 高优先级：权限、Web 安全与保存可靠性

| 问题 | 公开证据与边界 | 自研要求 |
|---|---|---|
| Root 权限过大 | 公开 privilege 为 `run-as=root`，会放大多类漏洞影响 | 常驻服务使用专用包用户，非 Root |
| 全根路径设计 | 公开 [`file.js`](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/backend/src/router/file.js#L3-L36) 等仅删除 `..` 后读取绝对路径，目录接口以 `/` 为根；与实际 pkg 重合度待核实 | 只允许授权根；每次按 UID 检查 ACL；处理符号链接与路径竞态 |
| 文件名 DOM XSS | [`renderFileList`](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/server/dist/index.html#L1067-L1125) 将 `file.name` 未转义拼入 `innerHTML` | 文件名、路径和 Markdown 全部按不可信输入处理，使用安全 DOM API 与上下文转义 |
| 冲突依据不足 | [简易保存](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/server/dist/index.html#L1989-L2003)只提交路径、正文和 UTF-8，没有原版本；系统上传是否原子由平台决定 | 打开时生成 revision，保存校验 baseRevision；冲突时比较、另存或明确覆盖 |
| 原子性未证明 | 公开源码不足以证明简易路径或系统上传具备完整的临时文件、fsync、原子替换和恢复契约 | 制定持久化与崩溃恢复策略，不能把“写入返回成功”当作持久化证明 |

### 4.2 编码、性能与维护性

- **编码／EOL 保真不足**：简易保存固定 UTF-8，未形成原编码、BOM、EOL 的闭环。富路径虽有编码选择，但保存时未看到原始格式元数据完整传递。公开 [Issue #1](https://github.com/FNOSP/all.editor/issues/1) 与乱码诉求相互印证。
- **大文件全量处理**：公开后端存在 `readFileSync`，简易前端一次性读取全文并逐行计算行号；[PDF](https://github.com/FNOSP/all.editor/blob/3736e4a71997045859027c3e0d718e686145af18/app/server/dist/index.html#L1490-L1516) 顺序渲染全部页面并保留 Canvas，存在内存与卡顿风险。
- **双路径行为不统一**：编码、保存、离开保护和快捷键等能力在简易／富路径之间并不完全一致。
- **可复现构建不足**：前端主要提供压缩产物，公开后端缺少与实际 `read/save` 对应的完整实现，锁文件与二进制内嵌依赖也不完全一致；不宜直接作为 Fork 基座。
- **UX 细节不完整**：默认目录需要手改内部配置；简易路径的新增行号更新、未保存离开保护、键盘语义和移动缩放支持有改进空间。
- **版本与许可需梳理**：Tag、manifest 与商店版本未对齐；根许可为 AGPL-3.0，而部分后端包元数据另标 MIT，复用任何代码前都应核对实际版权与许可范围。

## 5. 对自研项目的直接结论

1. 不以“再做一个万能编辑器”为目标，而以**可靠文本／代码编辑**建立核心口碑。
2. 保留其文件关联、离线资源、语法模式、离开提醒和只读模式等优点。
3. 优先解决权限最小化、文件名 XSS、编码／EOL、revision 冲突、崩溃恢复和大文件降级。
4. 不直接 Fork 当前公开快照作为生产基座；自研统一编辑链路，避免简易／富路径继续分裂。
5. 若要给出商店 2.1.5 的精确竞品报告，必须补充对应 FPK 的解包核查和真机测试。
