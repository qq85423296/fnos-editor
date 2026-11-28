# 审计问题修复记录

日期：2026-11-28  
对应报告：`AUDIT-2026-11-27.md`  
当前版本：0.13.0 未签名调试包

## 状态

P0/P1/P2 代码修复已完成，Go 和浏览器回归通过。真实 fnOS 复验当前被测试浏览器 `invalid token` 阻断，需恢复有效登录后继续；本记录不把模拟结果写成真实设备证明。

## P0 修复

### viewer 与下载

- 打开、恢复、重开、Root 重验统一派生 viewer 状态；可写 viewer 仍只读。
- 禁止 viewer 更新正文、保存、覆盖和草稿保存。
- 空 viewer 不再另存为 `.local` 副本。
- 下载大文件 viewer 时跳转系统文件管理器处理原文件，不再从空预览生成 0 字节文件。

### 保存／草稿竞态

- 保存绑定操作代次、内容快照、clientRevision、session revision 和 base revision。
- 保存期间产生的新输入保持 dirty，旧保存只更新其对应快照。
- 草稿响应只在代次、revision、clientRevision 和正文匹配时更新状态。
- 普通保存、明确覆盖、打开和重开均做 in-flight 去重。

### Root symlink 与旧会话

- 授权时绑定 canonical path、device、inode；根／子项 symlink 或 inode 替换均拒绝。
- 目录、会话、内容、保存、草稿统一重验路径；ACL 调用后再次检查。
- 删除 Root 会使会话失效；重启后旧 opaque session 不恢复。
- Root 兼容模式仍保留，但未授权根、越界路径和旧路径快照不因此放开。
- 旧版没有 inode 快照的 Root 安全失败，需要重新授权，不自动绑定新目标。

## P1 修复

- 撤销授权、删根、重启和旧 session 均不再绕过校验。
- `overwrite=true` 强制 revision 校验并进入同一备份＋日志保存事务，支持幂等重放。
- 普通创建使用 `O_EXCL`，拒绝现有文件和 symlink。
- 未知编码默认拒绝；异常空输出报错， intentional empty document 仍允许。
- 草稿检查、序号分配和持久化使用同一锁；旧保存只在草稿版本、正文、基线和格式匹配时清稿，否则保留新草稿并返回 `DRAFT_NEWER`。
- 保存写原文件前记录新旧 SHA-256、备份和 inode；失败尝试回滚并返回明确恢复信息。
- 启动扫描未决日志：完整新内容标记 committed，半写恢复备份，不安全情况保留 recovery-required。
- 新增 `GET /recoveries` 与 `POST /recoveries/{operationId}/restore`，恢复中心支持保存记录和显式恢复。
- 持久化覆盖 `draft-error/offline/recovery-required`，250ms 防抖始终读取最新状态，并在 `pagehide`、`beforeunload` 和页面隐藏时同步 flush。
- 后台恢复不覆盖更新或 dirty 的当前 Tab；重复打开和重开共享 in-flight Promise；重开精确删除捕获的历史对象。
- `reloadTab` 使用新 session id 并保留重载期间的新输入。
- Root 切换重验所有打开文件，保留 dirty 内容并更新只读／可写状态。
- 目录响应校验代次、rootId 和 path；FileTree 分页按 path 去重，重复 cursor 和双击不重复追加。
- 所有自定义行操作检查只读；只读查找仍可用，替换控件禁用。
- 全部替换需要确认；替换前同步提交当前输入，取消确认不写文档。

## P2 修复

- CSRF 比较有效 scheme、hostname、port；`Sec-Fetch-Site` 不能覆盖错误 Origin；写请求强制 JSON 和非空 `X-Request-Id`。
- Root 新建文件／目录继承父目录 UID/GID 与 mode，避免 root:root 破坏 SMB 用户权限。
- 选区模式固定启用时的范围，不随当前匹配漂移。
- 剪切行先等待剪贴板成功，失败保留正文并提示。
- 手机长按允许 10px 轻微抖动；离屏手柄不再回退到左上角。
- 查找上一个／下一个不再强制把焦点从查找输入框移到正文。
- 编辑器适配器方法对象使用 memo，减少不必要的效果重跑。
- 当前文件、Markdown 图标、快捷键、权限锁、Root 状态和侧栏说明提高对比度／字号。
- 当前行改为透明背景＋左侧强调线；编辑器外层移除无意义背景，机械检测最终 `[]`。

## 验证结果

- Go `go test -count=1 ./...`：通过；
- Go `go vet ./...`：通过；
- 工作区临时竞态回归：13/13 通过；
- 阶段 1：45 项通过；
- 高级交互（含只读／替换）：43 项通过；
- 手机编辑（含剪切失败）：42 项通过；
- 长按与手柄：36 项通过；
- 持久化：36 项通过；
- 普通浏览器回归：35 项通过；
- 界面机械检测：无剩余问题（`[]`）。

`go test -race` 未运行：环境没有 C 编译器且 `CGO_ENABLED=0`，不计为通过。

## 仍需真实设备／发布验证

1. 有效 fnOS 登录下的最新 0.13.0 网关 API 与 UI 回归；
2. 真实 ACL 撤销、Root 兼容开关、双用户、SMB 读写与父目录 setgid；
3. 共享目录上的 Root/子项 symlink 替换、重命名和并发竞态；
4. 磁盘满、写中断、进程崩溃和启动恢复；
5. HTTPS forwarded scheme/host/port 的 CSRF 实测；
6. 大文件 viewer 的刷新、重开、另存和文件管理器下载；
7. ARM、签名、升级后旧 Root 重新授权流程。

FPK：x86 5,697,910 bytes，ARM 5,390,400 bytes，均为未签名调试包。
