# fnOS 应用包

`packaging/fnos/` 保存 FPK 元数据、权限、API Scope、统一网关入口、生命周期脚本与图标。生产代码来自 `apps/server` 与 `apps/web`，不使用 `prototype/` 作为应用包。

## 构建

```bash
bash scripts/build-fpk.sh
```

需要项目缓存中的 Go 工具链和官方 `fnpack 1.3.3`。可通过 `FNPACK=/absolute/path/to/fnpack` 指定。

产物：

- `build/x86/fnos-editor.fpk`
- `build/arm/fnos-editor.fpk`

默认使用 `fnpack --nosign`，**仅用于本机调试，不得分发或上架**。正式签名构建：

```bash
FNOS_EDITOR_SIGN=1 \
FNOS_EDITOR_KEY=/secure/developer.key \
FNOS_EDITOR_CERT=/secure/developer.crt \
bash scripts/build-fpk.sh
```

## 验证边界

FPK 已由官方 fnpack 生成，但真实 fnOS 安装、统一网关、UID ACL、文件关联、升级、卸载、签名和 x86／ARM 设备兼容性仍需真机 PoC。
