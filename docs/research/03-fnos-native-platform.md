# fnOS 原生应用平台能力与约束

> 日期：2026-11-24  
> 状态：调研基线（官方文档已核查；关键组合与生命周期行为待 PoC）

## 1. 原生应用的定义与可行性

fnOS 官方将 Native 应用定义为**在飞牛 fnOS 上运行的进程**，可以提供 Web UI、后台服务、CLI 或组合能力。`.fpk` 只是应用包形态，也可能用于 Docker Compose，不能仅凭 FPK 或桌面图标认定为原生进程。

官方 [Native Notepad 示例](https://developer.fnnas.com/docs/examples/native/) 已给出 React、Node/Express、统一网关 `/app/notepad`、Unix Socket、`cmd/main` 和数据目录的完整路径，证明本项目可以采用原生进程＋Web UI。自研方案选择 Go 后端属于工程决策，不改变该平台模型。

## 2. 包结构、目录与生命周期

### 2.1 应用包与安装目录

官方 [应用框架](https://developer.fnnas.com/docs/core-concepts/framework/) 和 [fnpack](https://developer.fnnas.com/docs/cli/fnpack/) 给出的核心内容包括：

- 根目录 `manifest`、图标、`app/`、`cmd/`、`config/privilege`、`config/resource` 和可选 `wizard/`；
- 安装根目录 `/var/apps/{appname}`；
- `target` 为应用文件，`etc` 为配置，`var` 为重启后需保留的数据，`tmp` 为临时数据，`home` 为应用用户数据；
- 使用 `TRIM_APPDEST`、`TRIM_PKGETC`、`TRIM_PKGVAR`、`TRIM_PKGTMP`、`TRIM_PKGHOME` 等环境变量，不硬编码存储空间路径。

### 2.2 生命周期

`cmd/` 支持安装、启动／停止／状态、升级、卸载和配置变更脚本。`main` 处理 `start/stop/status`，状态退出码 `0` 表示运行、`3` 表示未运行。脚本应尽量幂等；升级脚本负责兼容检查和数据迁移，卸载可通过向导决定保留或删除数据。

公开文档没有完整保证升级、卸载、失败回滚和降级时的数据行为，必须通过目标版本 PoC 验证，不能把“重启保留”扩大解释为“所有场景自动备份”。

## 3. Manifest 与架构

[Manifest](https://developer.fnnas.com/docs/core-concepts/manifest/) 的关键约束：

- 应用身份：`appname`、`version`、`display_name`、`source=thirdparty`；
- 兼容：`platform=x86/arm/all`、`os_min_version/os_max_version`；
- 桌面：`desktop_uidir`、`desktop_applaunchname`；
- 授权设置：`disable_authorization_path`；
- 服务：`service_port`、`checkport`、`ctl_stop`；
- 使用 JS SDK 时另需 `micro_app=true`，见[调用方式](https://developer.fnnas.com/api/calling/)。

`platform=all` 只适合不含架构相关二进制的包。自研 Go 后端包含架构二进制，因此必须分别构建和验证 x86／ARM 包，不能为了省事声明 `all`。

## 4. 访问模型与身份

### 4.1 统一网关是首选

[统一网关](https://developer.fnnas.com/docs/core-concepts/gateway-registration/) 的工作方式：

1. 入口声明 `gatewayPrefix=/app/<url-safe-appname>` 和 `gatewaySocket=app.sock`；公开路径避免点号，带点注册包名需使用独立的连字符网关标识；
2. fnOS 校验 NAS 会话后，将请求转发至应用 Unix Socket；
3. 网关提供 `X-Trim-Userid`、`X-Trim-Isadmin`、`X-Trim-Username`；
4. HTTP 与 WebSocket 均留在声明的 prefix 下；
5. 应用仍负责业务鉴权、路径校验和逐用户授权。

与 CGI 和独立端口相比：

- CGI 更适合简单静态页面和轻量请求，不适合复杂常驻文件服务与 WebSocket；
- 独立端口与 NAS 登录态无关，需要自造认证，不作为本项目默认方案；
- 统一网关能复用系统域名、登录态和 Unix Socket，适合编辑器。

网关身份头可作为可信上下文，但前端消息中的 UID 不可信。WebSocket 建立时也必须绑定 UID。

### 4.2 最小权限

[应用权限](https://developer.fnnas.com/docs/core-concepts/privilege/) 推荐 `run-as=package` 专用应用用户。应用默认没有广泛访问用户文件的权限，长期面向用户的进程不应使用 Root。

本项目只申请实际需要的 Scope：

- `trim.file.userAccess`：用户个人目录／文件授权；
- `trim.file.userAcl`：按 UID 检查读、写、删除权限；
- `trim.file.path`：需要时转换用户可读路径；
- `trim.file.sharedAccess` 仅在管理员固定共享目录功能启用时增加。

## 5. 文件授权与读写边界

### 5.1 两层权限不能混淆

官方 [授权与文件概览](https://developer.fnnas.com/api/authorization/overview/) 明确区分：

1. 授权使**应用用户**获得目标路径的 ACL；
2. 当前 NAS 用户是否可读／写／删除，仍需由后端用其 UID 调用 [`trim.file.checkUserACL`](https://developer.fnnas.com/api/authorization/file-acl/) 检查。

因此，不能把“应用可以访问”当成“所有登录用户都可以访问”。列表、预览、读取、保存和删除均需按当前用户重新判断。

### 5.2 用户个人授权

[用户个人授权](https://developer.fnnas.com/api/authorization/user-access/) 提供：

- `pickUserFile({directory:true})`：目录授权，目录选择只支持单选；
- `pickUserFile({directory:false})`：文件授权，可按扩展名过滤；
- `authorizeUserFile(path)`：对已知路径重新申请授权；
- `trim.file.getUserAccessibleFolders`：按 UID 查询已授权目录。

**单文件授权结果不会出现在目录授权列表中**，必须直接使用选择器或回调返回的路径。独立浏览器使用 `openAppAuth` 和同域 `redirectUri`，校验业务 `state`，并保留手动刷新授权状态能力。

### 5.3 文件内容仍需应用自有后端

当前开放 API 提供选择、授权、ACL 和路径转换，但没有通用的 `readFile`、`writeFile` 或目录列举接口。官方 Notepad 同样由自己的后端执行文件读写。

因此浏览器 JS SDK 不能替代文件服务；Go 后端必须在授权范围内完成实际 I/O，并把 `TRIM_API_TOKEN` 仅保留在服务端环境变量中。后端 API 经 `/var/run/trim_open_gateway_apiscope.socket` 调用，token 不下发浏览器、不持久化、不写日志。

## 6. 文件关联与宿主页面

[应用入口](https://developer.fnnas.com/docs/core-concepts/app-entry/) 支持：

- `type=iframe` 或 `url`；
- `fileTypes` 注册双击／右键打开方式；
- `noDisplay` 隐藏桌面入口但保留文件操作入口；
- 文件打开时系统在 URL 后追加 `path` 查询参数。

`path` 必须视为不可信输入。下列组合公开文档没有完整示例，列为 P0 PoC：

1. `fileTypes + gatewayPrefix + micro_app`；
2. 右键打开是否自动授予应用 ACL，若否，`authorizeUserFile` 能否补齐；
3. 中文、空格、`#`、`&`、`+`、Emoji 的编码与回调；
4. iframe、独立浏览器和移动 App WebView 的一致性。

页面 SDK 还可用于标题、未保存离开提示、主题与语言。主题／语言 `$on` 监听只适用于 Web 宿主，独立浏览器和移动内嵌页需要降级策略。

## 7. 构建、签名与上架

- [运行时环境](https://developer.fnnas.com/docs/core-concepts/runtime/) 提供 Python、Node、Java 等可选运行时；Go 静态后端方案不依赖这些运行时。
- 官方 [更新日志](https://developer.fnnas.com/docs/update-log/) 记录 2026-11-19 `fnpack V1.3.3` 支持打包签名，但签名参数、密钥格式、篡改包行为和同／异键升级规则仍需实测。
- 当前 [上架流程](https://developer.fnnas.com/docs/quick-started/publish-application/) 要求准备最终 FPK、图标、真实截图和准确 manifest，并在计划支持的系统与架构上完成测试。
- 文档存在需 PoC 的细节差异：Manifest 页的 `changelog` 与更新日志中的 `change_log`，以及部分 `share/shares` 路径写法；不得凭猜测硬编码。

## 8. 阶段 0 必须验证的平台问题

| 优先级 | 验证项 | 通过标准 |
|---|---|---|
| P0 | 文件关联＋网关＋微应用 | 特殊字符路径可打开，未授权路径不泄露 |
| P0 | 双用户授权与 ACL | 用户 A 可编辑自己的文件，用户 B 无法读取或覆盖 |
| P0 | 路径与符号链接 | 不能通过 `..`、编码变体或 symlink 逃逸授权根 |
| P0 | 非 Root 保存元数据 | 明确所有者、模式、ACL/xattr 的保留能力及备选策略 |
| P0 | 生命周期 | 安装、升级、失败恢复、卸载保留／删除符合设计 |
| P0 | 签名与包字段 | 明确签名、篡改拒绝、升级身份和实际字段识别 |
| P1 | x86／ARM | 各目标架构可安装、启动、编辑、保存和升级 |
| P1 | 宿主矩阵 | iframe、独立浏览器、移动宿主的授权、主题、离开提示可用 |
| P1 | 长运行 | token 更新、进程崩溃、PID/Socket 残留、日志轮转可恢复 |

结论：公开平台能力足以实施真正的 Native 编辑器，但**非 Root 文件保存、文件关联授权、双用户 ACL 和生命周期行为必须先于完整功能开发验证**。
