# fnOS 开发者证书与正式上架规则

整理日期：2026-12-03。

来源：
- [官方开发指南](https://developer.fnnas.com/docs/guide/)
- [应用签名](https://developer.fnnas.com/docs/quick-started/app-signing/)
- [上架应用](https://developer.fnnas.com/docs/quick-started/publish-application/)
- [Manifest](https://developer.fnnas.com/docs/core-concepts/manifest/)

## 证书与私钥

- 正式提交必须使用当前开发者有效证书签名；`--nosign` 只能用于本地调试。
- 使用 OpenSSL 一次生成 RSA 2048 私钥和 CSR：
  `openssl req -new -newkey rsa:2048 -nodes -keyout developer.key -out developer.csr -subj "/CN=fnOS Development/O=fnOS/OU=P1"`
- 只上传 `developer.csr`，不上传私钥，不把私钥放进项目、Git 仓库或 FPK。
- 私钥应限制为仅当前用户可读写（`chmod 600`），并妥善备份。
- 一个开发者同时最多一张有效证书；证书必须与生成该 CSR 的私钥配套。
- 证书泄露或注销后不能继续用于新版本上架，应在新目录生成新的私钥和 CSR。

## 导入与签名

```bash
fnpack cert import -key ./developer.key -crt ./developer.crt
fnpack cert status
fnpack build
```

也可显式指定：

```bash
fnpack build --key /path/to/developer.key --cert /path/to/developer.crt
```

签名后由 fnpack 生成 `META-INF/signature.json`、`META-INF/checksums.json` 和 `META-INF/developer.crt`，不要手工修改。

## 正式上架检查

- 包名与当前应用一致，版本、平台、系统要求与 manifest 一致。
- 最终签名包重新完成安装、升级、卸载和主要流程测试。
- 商店介绍、真实应用截图和更新说明与实际功能一致。
- 缺少可信签名、证书无效或注销、证书不属于当前开发者，均不能进入审核。
- 审核通过不等于已经发布；仍需在开发者中心执行发布上线。

## 本项目当前状态

- 非 Root 测试包可以构建和安装，但不是正式上架包。
- CSR 已按官方命令生成并通过自签名校验；私钥保留在本机独立目录。
- 官方签发证书已下载，并验证与 CSR 对应私钥匹配；有效期为 2026-12-03 至 2027-12-03。
- 证书已导入当前用户的 fnpack 全局配置，可用于该开发者账号下的其他应用，不是永久有效，也不能脱离私钥使用。
- 上架构建默认注册包名为 `com.qq85423296.fnos-editor`，入口 ID 保持 `com.qq85423296.fnos-editor.main`；现有 `fnos-editor` 本地测试应用不受影响。
- 官方[统一网关规范](https://developer.fnnas.com/docs/core-concepts/gateway-registration/)要求公开路径使用简单、URL 安全名称并避免点号。根据 0.13.18 审核驳回意见，0.13.19 将 `gatewayPrefix`、入口 `url`、前端 API、后端静态资源和恢复链接统一为 `/app/com-qq85423296-fnos-editor`；不得全局替换入口 ID、文件扩展名、版本号或安装目录中的正常点号。
- 包根及入口图标保留官方路径，另提供 `ui/dist/ui/images` 作为网关静态资源副本。`scripts/verify-store-fpk.py` 对最终 FPK 自动检查架构、权限、入口、图标、路径、敏感文件、checksums 和签名元数据。
- 正式签名包包含 `META-INF/signature.json`、`META-INF/checksums.json` 和 `META-INF/developer.crt`，证书指纹与签发证书一致。
- 0.13.19 最终签名包已完成双架构静态验包；x86 包内后端经 Unix Socket 实测图标、首页、JS 和 API 均为 200。最终签名包的设备安装、真实桌面图标请求和 ARM 实机仍需有效设备登录后复核，不把构建或本地请求等同于设备安装通过。
- 0.13.20 根据第二次审核意见新增上架文件接口 `/volN` 白名单：用户文件在 realpath 后必须位于真实数字卷路径，根目录、`/etc`、`/tmp`、伪装前缀、旧根、旧会话及恢复目标均拒绝。详细边界与验证见 `docs/STORE-REVIEW.md`。
