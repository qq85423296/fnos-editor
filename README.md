# 文档编辑器（fnOS Editor）

面向飞牛 fnOS 的原生文本、代码与 Markdown 编辑器。前端使用 React、TypeScript 和 CodeMirror 6，后端使用 Go；商店版通过统一网关与 Unix Socket 提供单实例文件服务，Root 本地版通过 CGI 按需执行、请求后退出。

[![CI](https://github.com/qq85423296/fnos-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/qq85423296/fnos-editor/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

## 功能

- 文件树、多标签、固定与拖拽排序、最近关闭恢复；
- 中文查找替换、选区内查找、跳转行列、常用行编辑；
- 手机目录抽屉、长按选词、左右选区手柄、撤销／重做与格式操作；
- Markdown 安全预览、语法高亮、空白符显示、文档统计；
- UTF-8、UTF-16、GB18030 编码识别，BOM、EOL 和末尾换行保留；
- revision 冲突检测、备份与保存日志、草稿恢复和保存恢复；
- UID 隔离、授权根与 canonical path/device/inode 校验、symlink 防护；
- Root 兼容模式：默认开启、可关闭，仅用于已授权根内访问；
- x86 与 ARM64 的 FPK 构建流程。

## 当前状态

当前源码处于 **0.13.x 调试阶段**。本地构建脚本可以生成未签名 FPK，但**未签名调试包不等于正式发行版**。

- Go 测试、前端类型检查、生产构建和浏览器 Mock 回归是主要自动化验证；
- 真实 fnOS 验证需要独立设备、有效登录和明确的测试目录；
- ARM64、双用户、真实 ACL 撤销、SMB 权限、磁盘满与断电恢复仍需设备验收；
- 不把原型、Mock 或合成 fixtures 当作真实 NAS 安全证明。

## 环境要求

- Node.js 22+
- Go 1.22+
- npm 10+
- 构建 FPK 时需要 `fnpack`，可通过 `FNPACK` 指定路径

## 本地开发

```bash
# 前端
cd apps/web
npm ci
npm run dev

# 类型检查与生产构建
npm run typecheck
npm run build

# 后端测试
cd ../server
go test ./...
go vet ./...
```

前端开发端口遵循本项目的 `37000–37999` 约定。真实 fnOS 联调需要使用已安装应用和有效登录，不建议用独立开发端口替代网关验证。

## 构建 FPK

先准备 `fnpack`，然后执行：

```bash
# 可选：指定 fnpack 和 Go 临时目录
export FNPACK=/path/to/fnpack
export TMPDIR=/dev/shm
export GOTMPDIR=/dev/shm

bash scripts/build-fpk.sh
```

输出目录：

```text
build/x86/fnos-editor.fpk
build/arm/fnos-editor.fpk
```

默认生成 **未签名本地调试包**。正式分发需要开发者密钥和证书，不能把调试包当作签名正式版本发布。

## 真实设备验证

真实验证脚本使用环境变量，不在仓库中保存 NAS 地址、用户路径或凭据：

```bash
export POC_HOST=192.0.2.10
export POC_ROOT=/path/to/test-fixtures
export POC_MOCK_ROOT=/path/to/test-fixtures
export POC_TRASH_ROOT=/path/to/test-fixtures
export CDP_ENDPOINT=http://127.0.0.1:16002

node scripts/poc-gateway.mjs
node scripts/poc-real-ui.mjs
node scripts/poc-trash.mjs
```

`192.0.2.10` 是文档示例地址，请替换成测试 NAS。只使用专门创建的合成测试目录，不要对用户文件执行覆盖、恢复或删除测试。

浏览器 Mock 回归：

```bash
node scripts/production-ui-mock.mjs
POC_STAGE1=1 node scripts/production-ui-mock.mjs
POC_MOBILE_EDIT=1 node scripts/production-ui-mock.mjs
POC_TOUCH_SELECT=1 node scripts/production-ui-mock.mjs
POC_PERSISTENCE=1 node scripts/production-ui-mock.mjs
```

这些脚本需要可用的 CDP 浏览器环境，不作为普通 CI 的强制依赖。

## 上架合规构建

上架版本不使用 Root 进程，应用名称为“文档编辑器”，默认注册包名为 `com.qq85423296.fnos-editor`，并隐藏 Root 兼容开关。注册包名和入口 ID 保留点号；公开网关、前端 API 与图标 URL 使用独立的无点标识 `com-qq85423296-fnos-editor`。

本地非 Root 调试构建（`--nosign`，不得上架）：

```bash
bash scripts/build-store-fpk.sh
```

输出目录：

```text
build/store/x86/fnos-editor.fpk
build/store/arm/fnos-editor.fpk
build/store/SHA256SUMS
```

正式签名上架构建：

```bash
FNOS_EDITOR_KEY=/secure/developer.key \
FNOS_EDITOR_CERT=/secure/developer.crt \
bash scripts/build-signed-store.sh
```

每次构建都会运行 `scripts/verify-store-fpk.py`，直接检查最终 FPK 的架构、权限、入口、无点路由、图标静态资源、checksums 和签名元数据。调试构建必须显式允许无签名，不能仅凭脚本执行成功就作为正式包提交。

`run-as=package`、UID ACL、授权根、路径身份和保存安全仍保留。Root 调试包是另一套构建产物，不与上架包混用。上架版用户文件接口在 realpath 后仅允许 `/volN` 数据卷，明确拒绝根目录、`/etc`、`/tmp` 和符号链接逃逸；内部应用草稿、日志与恢复备份仍保存在应用私有目录。两次审核修复与验证边界见 [商店审核记录](docs/STORE-REVIEW.md)。

## 在线更新与更新日志

### 两种运行模式

- **商店版**：`run-as=package`，一个 Socket 后端实例，保留系统授权目录和 UID ACL 复核；
- **Root 本地版**：fnOS CGI 按需启动，每个请求完成后退出，无应用专属常驻进程；会话、草稿和幂等状态使用私有文件与跨进程锁保存。

CGI 不注入 `TRIM_API_TOKEN`，因此不能把需要后端 token 的商店授权链路直接搬入 CGI。方案边界见 [ADR-007](docs/decisions/ADR-007-cgi-on-demand.md)。

应用支持两种更新方式：

**应用内一键更新（推荐，管理员）**：左下角“检查更新”发现新版本后，直接点击“立即更新”。应用自动完成下载（优先 Gitee，备用 jsDelivr CDN）→ 校验（SHA256／应用名／架构／签名信息）→ 安装。Socket 版自动重启；CGI 版使用短期更新任务，完成后任务退出，无需重启服务。更新包发布在仓库 `update/packages/`，元数据由 `update/latest.json` 描述：

```text
https://raw.githubusercontent.com/qq85423296/fnos-editor/main/update/latest.json
```

**发布新版本流程**（开发者）：

```bash
# 1. 修改版本号后构建签名 Socket 商店包
bash scripts/build-signed-store.sh
# 2. 构建签名 CGI Root 包
FNOS_EDITOR_SIGN=1 FNOS_EDITOR_KEY=/secure/developer.key FNOS_EDITOR_CERT=/secure/developer.crt bash scripts/build-root-fpk.sh
# 3. 复制标准和 Root 双架构包到分发目录
cp build/store/x86/fnos-editor.fpk update/packages/fnos-editor-x86.fpk
cp build/store/arm/fnos-editor.fpk update/packages/fnos-editor-arm.fpk
cp build/root/x86/fnos-editor-root.fpk update/packages/fnos-editor-root-x86.fpk
cp build/root/arm/fnos-editor-root.fpk update/packages/fnos-editor-root-arm.fpk
# 4. 更新 latest.json（version、sha256、双平台 tag URL；Root 包带 manifestVersion）
# 5. 提交并打 tag（tag 必须包含包文件），用 scripts/push-both.sh 同步 GitHub 与 Gitee
git add update/ && git commit -m 'chore: release <version>'
git tag v<version>
bash scripts/push-both.sh main
bash scripts/push-both.sh v<version>
```

安全边界：更新源仅允许 HTTPS（loopback HTTP 仅测试）；下载包强制 SHA256 比对；解包后校验 manifest 应用名／版本／架构与签名信息，拒绝路径穿越；执行安装要求管理员会话。

## 目录

```text
apps/web/                 React + CodeMirror 前端
apps/server/              Go 文件服务与 API
packaging/fnos/           fnOS FPK 清单、权限和生命周期脚本
scripts/                  构建、验证和公开发布检查
prototype/                早期交互原型，非生产实现
docs/                     架构、ADR、验证与迭代记录
tests/fixtures/           合成测试样本
.github/workflows/        CI
```

## 安全边界

- 不信任客户端提交的 UID、rootId、sessionId 或 revision；
- 授权根、子路径、symlink、旧会话和草稿均需在服务端校验；
- Root 兼容模式不授权任意新根，也不应绕过真实路径身份校验；
- CSRF 保留明确跨站与不同主机 Origin 拦截，并兼容同主机的网关协议／端口差异；
- 应用内不提供静默递归删除；当前删除流程跳转系统文件管理器；
- 不在仓库、Issue 或 CI 日志中写入 Token、私钥、用户正文和真实测试凭据。

详见 [SECURITY.md](SECURITY.md)。

## 贡献与许可证

欢迎 Issue 和 Pull Request，请先阅读 [贡献指南](CONTRIBUTING.md)。

本项目采用 [Apache License 2.0](LICENSE)。第三方组件的说明见 [NOTICE](NOTICE)。

提交前运行：

```bash
node scripts/check-public.mjs
cd apps/server && go test ./... && go vet ./...
cd ../web && npm ci && npm run typecheck && npm run build
```
