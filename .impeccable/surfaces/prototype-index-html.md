---
version: 1
slug: "prototype-index-html"
primary_target: "prototype/index.html"
related_targets: []
---

# 编辑器原型界面契约

## Scope and visitor mode

Operate。用户需要完成授权、打开、编辑、保存、冲突处理与恢复，不浏览营销内容。目标是 React + TypeScript + Vite 的高保真可交互原型，全部数据为合成 fixtures，不连接真实 NAS。

## Audience, job, action, proof and constraints

面向 fnOS 用户与自托管开发者。首要动作是保存当前文件，次要动作是快速打开与比较冲突。原型必须覆盖桌面、移动端、亮暗主题、空状态、读取失败、只读、离线、冲突、草稿、大文件、Markdown、查找、设置和快捷键。保持 fnOS 官方应用观感，同时参考 VS Code 的编辑习惯；不使用飞牛商标，不做视觉风格实验。

## Direction contract

THESIS: fnOS 原生应用外壳与成熟代码编辑器的结合；让可靠保存、版本变化和恢复路径在原位清楚可见，而不是用独特造型证明设计存在。

OWN-WORLD: 明亮 fnOS 蓝作为唯一品牌动作色，白色内容面、冷浅灰侧栏、细分隔线和 6–10px 圆角；中文系统无衬线用于 UI，等宽字体只用于代码、修订号和偏移。暗色使用低饱和蓝灰而非纯黑。保存、警告、错误使用语义色并同时配文字与图标。签名动作是“版本状态在原位更新并持续保留，用户可一键进入差异比较”。

STORY: 用户授权目录，从文件树或快速打开进入文件；编辑时标签与状态栏同步显示未保存，保存后显示新修订；外部修改触发持续提示，用户在同一工作区比较、另存或明确覆盖；断网与崩溃草稿提供明确恢复路径。

FIRST VIEWPORT: 48px 顶栏包含产品名、工作区路径、快速打开、连接状态、主题和设置；左侧 248px 授权文件树；右侧为 38px 标签栏、40px 文件工具栏、24px 版本状态尺和自适应编辑区；保存按钮位于文件工具栏右侧。底部 26px 状态栏展示行列、缩进、UTF-8、LF、语言和只读状态。Markdown 时右侧平滑切换为预览，移动端文件树变抽屉、次要动作进入溢出菜单。

FORM: 用户明确选择的成熟类别标准，fnOS 官方桌面/文件管理器 + VS Code 编辑习惯；seed:ade4a6225e4ebd2f。

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
