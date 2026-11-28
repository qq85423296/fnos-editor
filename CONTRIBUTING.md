# 贡献指南

感谢参与飞牛编辑器。项目优先保证文件安全、可恢复性和 fnOS 实际可用性，不以功能数量或完整 IDE 为目标。

## 开始之前

- 使用 Issue 说明问题、复现步骤、fnOS 版本、设备架构和期望行为；
- 不要在 Issue、日志或截图中提交 Token、私钥、密码、用户正文和未脱敏的真实路径；
- 涉及 Root、授权、保存、删除、编码转换或恢复流程的变更，请先讨论设计；
- 不引入公共端口、任意扩展、完整 IDE、静默递归删除或默认远程资源加载。

## 开发流程

1. Fork 并创建分支；
2. 安装 Node.js 22+、Go 1.22+；
3. 运行前端与后端检查；
4. 提交小而完整的修改，并补充对应回归；
5. 更新 `docs/CHANGELOG.md` 和 `docs/VERIFICATION.md`，只记录实际执行的验证；
6. 提交 Pull Request，说明测试环境、未验证边界和发布影响。

## 必需检查

```bash
node scripts/check-public.mjs

cd apps/server
go test ./...
go vet ./...

cd ../web
npm ci
npm run typecheck
npm run build
```

构建 FPK 还需要 `fnpack`：

```bash
export FNPACK=/path/to/fnpack
bash scripts/build-fpk.sh
```

## 真实 fnOS 验证

真实设备验证使用专用合成目录，并通过环境变量指定地址：

```bash
export POC_HOST=192.0.2.10
export POC_ROOT=/path/to/test-fixtures
export POC_TRASH_ROOT=/path/to/test-fixtures
node scripts/poc-gateway.mjs
node scripts/poc-real-ui.mjs
```

不得对用户文件执行覆盖、恢复或删除测试。Mock、原型和历史验证记录不能替代当前版本的真实设备验收。

## 提交约定

- 修改文件安全逻辑时，同时更新或添加 ADR；
- 修改界面时，保持当前设计系统、键盘操作、手机布局和可访问性；
- 不提交 `node_modules`、`build`、`artifacts`、`.cache`、FPK、密钥或本地环境文件；
- 不为了通过测试而削弱 revision、UID、授权根、草稿版本或路径校验；
- 提交信息使用清晰的动词，例如 `fix: preserve dirty state during delayed save`。
