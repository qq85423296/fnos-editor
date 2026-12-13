# 商店审核修复记录

更新：2026-12-06。本文区分审核要求、代码修复、自动测试和尚未完成的设备验证，不把提交审核写成已经通过。

## 0. 官方规范自查（2026-12-06，版本 0.13.21）

对 0.13.20 完成了一轮按官方文档的独立审查与真机验证，修复以下问题：

| 项 | 修复 | 真机证据 |
|---|---|---|
| 目录授权核验 | `roots:resolve` 上架模式对目录目标调用 `trim.file.getUserAccessibleFolders`，未授权返回 412 | 无系统授权时 resolve=412；授权后 200；移除授权后再 resolve=412 |
| 文件关联范围 | 客户端 `source=file-association` 不再把单文件提升为父目录根 | resolve 返回 kind=single-file、absPath=该文件 |
| 覆盖写权限 | `POST /files` 覆盖分支校验目标文件自身 `writable` | 集成测试：父目录可写、目标只读 → 403 READ_ONLY，内容不变 |
| 授权撤销 | 删除授权根调用 `trim.file.delUserAccessibleFolder` | DELETE /roots 成功后系统授权被撤销 |
| token 轮换 | `TRIM_API_TOKEN` 每次调用读环境变量 | 单元测试：同一进程内两次调用使用不同 token |
| 路径转换契约 | `convertPath` 传 `language`、解析 `result[].semanticPath` | mock 断言请求与响应结构 |
| 展示/操作路径分离 | `Root/FileSession` 暴露 `absPath`，前端授权与路径匹配全部改用 | mock 回归 35 项通过 |
| 独立浏览器授权 | SDK `openAppAuth` + 同源 `callback.html` + state 校验 | 代码审查与类型检查；待真实独立浏览器手工复核 |
| 启动失败提示 | `cmd/main` 写入 `TRIM_TEMP_LOGFILE` 并清理未就绪进程 | 脚本审查 |
| manifest 更新说明 | 新增 `changelog` 字段 | 验包通过 |

真机（局域网 fnOS 测试主机（x86），数据卷 3）完整流程 16/16 通过：卸载重装、`signatureTrusted: true`、网关图标 200 `image/png`、系统注册图标 200、卷外 `/ /etc /tmp` 全部 403 `PATH_OUTSIDE_VOLUME`、目录列表、打开、创建（应用用户 uid 958 属主）、保存、重开核对、草稿保存。截图：`artifacts/device-verify/app-0.13.21-device.png`。

已知边界：

- 单文件授权无法通过 API 查询，依赖选择器/文件关联结果加 ACL 校验（官方契约如此）；
- `checkUserACL` 在真机上已会因应用未授权返回全 false，目录授权核验属于纵深防御；
- inode 身份跨重启的局限性维持 0.13.20 记录的说明；
- ARM 实机、真实移动 App 宿主与独立浏览器手工授权流仍待复核。

## 1. 0.13.18：图标 URL NOT FOUND

审核意见：统一网关公开路径中的 `.` 需要改为 `-`。

处理版本：0.13.19。

- 注册包名保持 `com.qq85423296.fnos-editor`，与开发者中心应用一致；
- 稳定入口 ID 保持 `com.qq85423296.fnos-editor.main`；
- `gatewayPrefix`、入口 `url`、前端 API、后端静态资源和恢复链接统一使用 `/app/com-qq85423296-fnos-editor`；
- 保留官方 `app/ui/images/icon_{0}.png`，同时提供网关静态资源副本；
- 不全局替换 `.url`、`.png`、`app.sock`、版本号或安装目录中的正常点号；
- x86 本地 Socket 实测图标、首页、JS 和 API 均为 200。

依据：[统一网关](https://developer.fnnas.com/docs/core-concepts/gateway-registration/)明确要求公开路径使用简单、URL 安全名称并避免点号；[应用入口](https://developer.fnnas.com/docs/core-concepts/app-entry/)要求入口 ID 稳定并使用 appname 前缀。

## 2. 0.13.19：文件接口必须限制 realpath 后的卷路径

审核意见：文件接口 realpath 后限制 `/vol*`，拒绝 `/`、`/etc`、`/tmp`。

处理版本：0.13.20。此项是管理员审核要求，不冒充公开文档中逐字存在的规则。

### 2.1 上架模式路径策略

`FNOS_EDITOR_STORE=1` 时，用户文件的 canonical path 必须匹配：

```text
^/vol[0-9]+(?:/.*)?$
```

因此：

- 允许 `/vol1`、`/vol2/Users/...` 等真实数字卷及子路径；
- 拒绝 `/`、`/etc`、`/tmp`、`/var`、`/home`；
- 拒绝 `/vol`、`/volume`、`/vol1suffix` 等伪装前缀；
- 拒绝 `/vol1/../etc` 等词法穿越；
- 对符号链接先 `EvalSymlinks`，再检查实际目标；
- 即使目标仍位于另一个 `/volN`，也不能越过原来的授权根 containment。

该白名单只在上架模式增加，通用 Root 身份、inode、UID ACL、单文件限制、路径穿越和 symlink containment 在所有模式仍有效。前端标志或 Root-Mode 请求头不能关闭后端策略。

### 2.2 覆盖的访问链路

| 链路 | 强制检查 |
|---|---|
| 新授权与文件关联 | 先 realpath 和卷检查，再查询 ACL；文件关联提升为父目录后再次检查 |
| 旧 roots.json | 卷外根不返回前端、不触发自动迁移；直接调用旧 rootId 仍返回 403 |
| 目录列表、打开、已有会话、分段读取 | 每次重新校验授权根、realpath、UID ACL 和卷路径 |
| 保存、覆盖、新建文件／目录 | 首次及写锁内再次校验，随后才进入文件写入 |
| 删除入口 | 根、父路径和最终 symlink 目标均检查；当前应用内删除仍返回 `TRASH_UNAVAILABLE` |
| 会话草稿 | 读写删除前均验证现有会话和卷边界 |
| 恢复中心草稿 | 卷外旧草稿不返回正文；文件存在时继续检查子项 ACL，文件已删除时保留有效卷根下的草稿恢复能力 |
| 保存恢复列表与主动恢复 | 当前 UID、授权根、realpath、卷路径、inode 和备份哈希共同校验 |
| 启动自动恢复 | 目标策略在读取或写入恢复目标前执行；被拒绝的 `writing` 日志保持原状态和目标内容 |

### 2.3 内部应用状态不被错误拦截

`roots.json`、草稿、日志、恢复备份、Socket 和静态 UI 属于应用内部状态，正常位置可能是 `/var/apps/...` 或应用数据目录。它们不是用户授权文件接口，不应套用 `/volN` 导致应用无法启动。

“按身份删除草稿”只删除当前 UID 目录下由哈希定位的私有 JSON，不读取、不恢复、不删除原文件。因此用户仍可清理已经被隐藏的卷外旧草稿。

### 2.4 验证证据

- Go 全量测试与 `go vet` 通过；新增直接路径、伪装路径、symlink、旧会话、重启旧根、旧草稿、主动恢复和启动恢复测试；
- 修正旧的绝对路径／穿越／NUL 测试，使用真实存在的临时授权根，避免因为根不存在而假通过；
- 包内 x86 后端实际 HTTP 请求：`/`、`/etc`、`/tmp` 均为 403 `PATH_OUTSIDE_VOLUME`；真实 `/vol3` 合成样本授权和打开均为 200，内容正确；
- 正式前端 35 项浏览器回归通过；
- x86／ARM 最终 FPK 均通过签名、16 项 SHA256、架构、权限、入口、图标和无点网关检查；
- 校验值记录在 `build/store/SHA256SUMS`。

### 2.5 尚未完成的验证与残余边界

- 最终 0.13.20 签名包的 fnOS 安装、真实桌面图标、真实宿主 ACL、升级／卸载及 ARM 实机仍待设备端复核；
- 当前防护采用 realpath、身份快照和写锁内重复校验，不是 `openat2(RESOLVE_BENEATH)` 或逐级 `openat/O_NOFOLLOW` 实现；不能声称已经消除本地攻击者在最后校验与 I/O 之间替换路径的全部 TOCTOU 竞态；
- 路径字符串不能识别所有 bind mount 或硬链接来源。若审核威胁模型包含这些本地攻击，需要单独的内核级句柄方案与专项测试；
- 审核未通过时不声称已发布；重新提交后仍需等待审核，通过后还需单独执行“发布上线”。

## 3. 1.0.2：保存接口 RECOVERY_REQUIRED

审核意见：x86 与 ARM 均可打开已授权文件，但保存返回 500 `RECOVERY_REQUIRED`，重新打开仍为原内容；为测试目录和文件授予应用用户写权限后仍失败。

处理版本：1.0.2。

- 失败链路定位为“写入后同步”与“备份恢复时再次同步”的兼容性：部分 NAS 卷会以 `ENOSYS`、`ENOTSUP` 或 `EINVAL` 拒绝 `fsync`，导致有效写入被回滚且恢复再次失败；
- 对明确不支持同步的卷不再重复回滚，其他真实 I/O 错误仍走备份恢复，避免把可读取的新内容误判为损坏；
- 原文件未修改的错误不再误标为恢复必需，新增 `SAVE_FAILED_UNCHANGED`；`failed` 日志不进入自动恢复；
- 错误响应包含具体保存／恢复原因，不再只有笼统 500；
- 新增三类同步错误、恢复目录创建失败、未修改错误分类与 API 错误响应测试，Go 全量测试及 vet 通过；
- 主应用商店模式已复测：新建文件、已有文件、中文文件名和中文内容均保存成功，重开内容一致；仍需以商城复审结果为准，不提前声称审核通过。
