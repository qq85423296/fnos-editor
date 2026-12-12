# ADR-007：Root 本地版采用 CGI 按需执行

> 日期：2026-12-12  
> 状态：用户已选择“本机 CGI，商店单实例”；Root CGI 真机验收通过

## 背景

用户反馈编辑器常驻后台占内存。修复多实例残留后，用户进一步要求关闭软件后不再保留应用进程。万能编辑器的真机包证明 fnOS 支持 `/cgi/ThirdParty/<appname>/index.cgi` 按需执行。

## 平台边界

- Unix Socket 模式下，系统向应用后端注入 `TRIM_API_TOKEN`，可执行 `trim.file.checkUserACL` 和授权目录复核。
- 真机 CGI 布尔诊断证明 CGI 进程没有收到 `TRIM_API_TOKEN`。不能把它写入文件、交给浏览器，或删除商店审核要求的授权复核。
- 因此商店版继续使用一个非 Root Socket 实例；Root 本地版在已有授权根、UID 隔离和路径校验下使用 CGI。

## 决策

同一份 Go 业务代码支持两种入口：

1. 默认入口监听 Unix Socket，保留单实例锁和历史进程清理。
2. `-cgi api`／`-cgi ui` 每次处理一个请求后退出，不监听端口或 Socket。

Root CGI 包使用独立 UI config 与 `cmd/main.cgi` 模板；商店构建会移除 CGI 脚本和模板。`ctl_stop=true` 用于保留桌面和应用中心入口，但启动脚本只清理旧实例，绝不启动常驻服务。

## 跨进程一致性

- 文件会话与幂等结果以私有 `0600` 文件原子保存；目录授权和草稿在每个写请求前重新加载；
- 所有非更新写请求通过 `$TRIM_PKGVAR/cgi-mutation.lock` 的 flock 串行化，避免不同 CGI 进程交叉覆盖；
- CGI 静态资源使用 `PATH_INFO`；兼容 fnOS 返回 `/api.cgi/api/v1/...` 和 `/index.cgi/...` 的路径形态；
- 删除仍跳转系统文件管理器，不增加永久递归删除。

## 在线更新

CGI 更新由短期 `-self-update-job` 进程执行。它继承 job flock、把阶段和下载字节写入私有进度文件，安装完成后退出，不重启服务。Root 包选择 `root-<arch>` 前端；`manifestVersion` 允许手动 Root FPK 的清单版本高于共享运行版本，避免下载成 Socket 前端。

## 真机证据

- fnOS 将伪造的 `X-Trim-Userid: 2000` 覆盖为真实 UID 1000，身份边界未被 CGI 削弱；
- Root CGI 页面、版本、授权记录读取正常；创建、草稿、保存、幂等重试、重开内容一致；
- 请求结束和完整文件操作后均无应用进程；
- 卸载独立测试应用后 `target` 被移除而 `@appdata` 保留，主应用据此完成 Root CGI 迁移，原授权记录仍可读取；
- 真实临时更新任务在本地 CGI 链路完成安装并退出，无更新进程残留。

## 代价

- 每次请求都有 Go 进程启动成本；系统 CGI 服务仍是共享常驻组件；
- 写操作串行化以优先保证可靠性；
- 商店版不能因为本机 CGI 简化而移除其授权核验。
