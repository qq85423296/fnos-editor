# 主流开源编辑器与技术借鉴

> 日期：2026-11-24  
> 状态：调研基线（官方文档／仓库已核查；性能结论待实机验证）

## 1. 调研范围与分类

“文件编辑软件”至少包含四类不同产品，不能用单一内核覆盖：

1. **浏览器文本／代码内核**：CodeMirror、Monaco、Ace；
2. **完整编辑器或远程 IDE**：VS Code、code-server、OpenVSCode Server；
3. **Office 文档套件**：ONLYOFFICE、Collabora；
4. **原生桌面编辑器**：Scintilla/Notepad++、Neovim、Zed，可借鉴架构但不是 Web 内核候选。

本调研不比较未实测的包体、内存或最大可编辑文件，也不将官方演示当作性能 SLA。

## 2. 可嵌入文本／代码内核

### 2.1 CodeMirror 6

- **定位／许可**：面向 Web 的模块化编辑器组件，MIT。
- **核心实现**：不可变文档与 EditorState、Transaction/ChangeSet、StateField/Facet/ViewPlugin 扩展模型；[Lezer](https://lezer.codemirror.net/docs/guide/) 提供增量解析与语法树；只渲染视口及周边内容。
- **官方依据**：[系统指南](https://codemirror.net/docs/guide/)、[官网](https://codemirror.net/)、[许可](https://code.haverbeke.berlin/codemirror/view/src/branch/main/LICENSE)。
- **可借鉴点**：事务驱动草稿和冲突处理、语言模块懒加载、解析预算、可完全自研的 fnOS 主题和移动交互。
- **边界**：文件持久化、编码、权限、版本冲突、协同服务和扩展沙箱都不是内核自动提供的能力；协同示例也不等于完整协同产品。

### 2.2 Monaco

- **定位／许可**：从 VS Code 源码生成的浏览器编辑内核，MIT。
- **核心实现**：Model/Editor 分离、Monarch tokenizer、Provider 智能能力、Web Worker。
- **官方依据**：[README](https://github.com/microsoft/monaco-editor)、[FAQ](https://github.com/microsoft/monaco-editor#faq)、[许可](https://github.com/microsoft/monaco-editor/blob/main/LICENSE.txt)。
- **可借鉴点**：URI 文档模型、Provider、Worker 卸载语言计算、Diff 编辑器、明确释放模型。
- **边界**：不能直接运行 VS Code 扩展，不直接支持 TextMate grammars；官方 FAQ 明确不支持移动浏览器或移动 Web App 框架。

### 2.3 Ace

- **定位／许可**：成熟的 JavaScript/DOM 代码编辑器，BSD-3-Clause。
- **核心实现**：Editor/EditSession、正则状态机 Mode、主题与 Worker。
- **官方依据**：[README](https://github.com/ajaxorg/ace/blob/master/Readme.md)、[使用指南](https://ace.c9.io/#nav=howto)、[许可](https://github.com/ajaxorg/ace/blob/master/LICENSE)。
- **可借鉴点**：Session 多标签、快捷键、简单嵌入、Mode/Theme 分离。
- **边界**：较完整的语言智能能力依赖外部组件，不具备与 CodeMirror 6 相同的统一增量语法树体系；官网的大文件经验描述不能作为本项目验收依据。

## 3. 完整编辑器与远程 IDE

### 3.1 VS Code / Code-OSS

- TypeScript/Electron 桌面体系，Monaco 编辑内核，文本缓冲使用 piece tree，支持 TextMate 词法高亮、语义令牌、LSP 与独立扩展宿主。
- 可学习 Model/View 分层、命令面板、语言功能延迟激活、扩展隔离和词法先行／语义渐进增强。
- 不宜引入完整 Workbench、终端、调试器和任意扩展，避免资源与 NAS 权限攻击面膨胀。
- **许可边界**：[源码](https://github.com/microsoft/vscode/blob/main/LICENSE.txt)为 MIT，但微软发行版、品牌与 Marketplace 不是同一许可；[官方 FAQ](https://code.visualstudio.com/docs/supporting/faq#_licensing) 不能忽略。

### 3.2 code-server 与 OpenVSCode Server

- 两者都把远端 VS Code 能力带到浏览器，技术体系涉及 Node、浏览器和 WebSocket。
- [code-server](https://coder.com/docs/code-server) 可借鉴回环监听、认证限流、反向代理和远程部署安全；[OpenVSCode Server](https://github.com/gitpod-io/openvscode-server) 可借鉴尽量减少上游修改的边界。
- 它们属于完整远程开发环境，终端与扩展可能控制主机，不是轻量文本编辑组件。本项目不以它们为底座。

## 4. Office 文档套件

| 项目 | 定位与实现边界 | 许可与自研关系 |
|---|---|---|
| [ONLYOFFICE Docs / DocumentServer](https://github.com/ONLYOFFICE/DocumentServer) | 文字文档、表格、演示、表单、PDF 与协同，处理 OOXML 对象模型和版式，不是文本编辑内核 | DocumentServer 为 AGPL-3.0；如采用，独立部署并单独审查许可、品牌和集成方式 |
| [Collabora Online / CODE](https://github.com/CollaboraOnline/online.mirror) | LibreOffice 文档能力、Web 服务与浏览器协同，可通过 WOPI／postMessage 集成 | 主要采用 MPL-2.0，部分代码另有许可；作为独立 Office 服务评估 |

结论：文本／代码与 Office 可以共用 fnOS 外壳、身份、文件入口和审计，但**不能强求统一文档模型，也不能让两个引擎无协调地写同一文件**。

## 5. 原生项目的架构借鉴

| 项目 | 可借鉴点 | 不直接进入 Web 内核候选的原因 |
|---|---|---|
| [Scintilla / Notepad++](https://www.scintilla.org/Design.html) | 保存点与 dirty 状态；高亮样式是可重建派生数据，不应进入撤销栈或置脏文件 | C++ 原生 GUI 组件，不是浏览器 DOM/JavaScript 内核 |
| [Neovim](https://neovim.io/doc/user/api/) | 编辑核心与 UI 解耦、细粒度 buffer 更新、Tree-sitter 增量解析、进程化 UI | 需要 Neovim 核心进程；开放 RPC 会扩大执行权限面 |
| [Zed](https://zed.dev/docs/remote-development) | 本地响应式 UI／草稿与远端文件、语言服务、任务的职责划分 | Rust 原生桌面及远端服务体系，官方 Web 尚不可用 |

这些项目只用于提炼交互和架构经验，不改变浏览器内核选型。

## 6. 选型结论

**唯一推荐：CodeMirror 6 + Lezer，由项目自研文件服务、状态管理和 fnOS 界面。**

| 维度 | CodeMirror 6 | Monaco | Ace |
|---|---|---|---|
| 产品形态 | 自研原生文件编辑器 | 桌面型 IDE 内核 | 快速嵌入代码编辑框 |
| 解析与扩展 | Lezer 增量语法树、模块化扩展 | Monarch＋Provider | 正则 Mode＋外部语言组件 |
| 移动端 | 官方明确支持移动选择与编辑 | 官方不支持移动浏览器 | 未形成同等明确优势 |
| 大文件机制 | 视口与解析预算，仍需实测 | 文档模型与 Worker，仍需实测 | 官网经验值，仍需实测 |
| 本项目结论 | **采用** | 不采用：形态偏重且移动边界不符 | 不采用：长期架构不如前两者契合 |

### 6.1 不采用完整 IDE 的原因

- 首版目标是编辑 NAS 文件，不是提供终端、调试和任意代码执行；
- 完整 IDE 的升级、权限和资源成本会掩盖文件可靠性这一核心目标；
- 自研外壳可以更自然地接入 fnOS 授权、主题、宿主状态和移动端。

### 6.2 使用边界

- CodeMirror 扩展属于应用受信代码，不开放用户任意安装；
- 语言包按常用格式逐步启用并锁定兼容版本；
- 大文件采用应用层分级策略，不能将百万行演示外推为 GB 文件编辑能力；
- 协同、LSP 和 Office 均作为后续独立能力，不影响首版稳定交付。
