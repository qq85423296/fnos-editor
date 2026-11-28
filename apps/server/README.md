# Go 文件服务

## 命令

在项目根目录执行：

```bash
export PATH="$PWD/.cache/go/go/bin:$PATH"
export GOCACHE="$PWD/.cache/go-build"
export GOPATH="$PWD/.cache/go-path"
export GOPROXY=https://goproxy.cn,direct

cd apps/server
go test ./...
go build -o bin/server ./cmd/server
```

## 结构

- `internal/middleware`：网关 UID、管理员和 CSRF；
- `internal/fnosapi`：经 fnOS Unix Socket 调用开放 API；
- `internal/pathguard`：路径与文件名校验；
- `internal/encoding`：原始编码、BOM、EOL；
- `internal/revision`：强 revision；
- `internal/save`：默认备份＋日志保存；原子 rename 仅显式 PoC 开启；
- `internal/api`：REST API、静态前端与集成测试。

## 验证边界

集成测试使用 mock fnOS OpenAPI 和临时目录，不是真机权限或文件系统证明。符号链接约束解析、恢复日志重入、真实 ACL/xattr 和故障注入仍需后续实现与验证。
