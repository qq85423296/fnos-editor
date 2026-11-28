# 在线更新元数据

`latest.json` 是应用公开读取的版本元数据，地址：

```text
https://raw.githubusercontent.com/qq85423296/fnos-editor/main/update/latest.json
```

字段：

- `version`：最新版本号，不含 `v` 前缀；
- `releasedAt`：发布日期；
- `notes`：本次更新的简短说明；
- `changelogUrl`：完整更新日志；
- `releaseUrl`：GitHub Release 页面；
- `packages`：按 `x86`、`arm` 分类的下载地址、大小和 SHA256；
- `installSupported` / `installReason`：自动安装能力和当前限制。

## 发布流程

发布 GitHub Release 后，`.github/workflows/update-metadata.yml` 会根据 Release 信息更新此文件并提交到 `main`。

当前不允许自动安装：必须先提供签名 FPK、SHA256 校验，并完成 fnOS 安装接口验收。元数据中的 `installSupported` 不能手工用来绕过这些要求。
