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
- 仍需在开发者中心上传 CSR、下载签发证书，再生成正式签名 FPK。
- 注册包名与 manifest `appname` 必须在最终签名前统一，不能仅修改显示名称。
